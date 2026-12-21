import { BodyTooLargeError, getPublicBaseUrl, readTextWithLimit } from "./http";
import { logError } from "./log";
import { dispatchTool, MCP_TOOLS, TOOLS_BY_NAME, ToolValidationError } from "./mcp_tools";
import {
  buildWwwAuthenticateHeader,
  OAuthAuthError,
  verifyOAuthBearer,
} from "./oauth";
import type { AuthContext } from "./types";

const MCP_SERVER_NAME = "macrosync";
const MCP_SERVER_TITLE = "MacroSync";
const MCP_SERVER_VERSION = "1.0.0";
const MCP_SERVER_DESCRIPTION =
  "Nutrition, macro targets, expenditure (TDEE), and weight tracking synced between MacroFactor, Health Connect, and Gemini.";

const MODERN_VERSIONS = ["2026-07-28"] as const;
const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS] as const;
const META_VERSION = "io.modelcontextprotocol/protocolVersion";

const MAX_BODY_BYTES = 64 * 1024;

const RPC_PARSE_ERROR = -32700;
const RPC_INVALID_REQUEST = -32600;
const RPC_METHOD_NOT_FOUND = -32601;
const RPC_INVALID_PARAMS = -32602;
const RPC_INTERNAL_ERROR = -32603;
const RPC_FORBIDDEN = -32003;
const RPC_HEADER_MISMATCH = -32020;
const RPC_UNSUPPORTED_VERSION = -32022;

const SERVER_CAPABILITIES = { tools: { listChanged: false } };

const SERVER_INSTRUCTIONS = [
  "Macro-Sync connects Gemini to the user's MacroFactor & Health Connect nutrition, expenditure, and weight data.",
  "1. Start with `get_today_summary` to inspect today's consumed macros (including pending queued entries), remaining targets, latest TDEE, and latest weight.",
  "2. Use `get_food_log`, `get_nutrition_history`, `search_food_history`, `get_targets_and_expenditure`, and `get_weight_history` for detailed historical analysis (use `search_food_history` for all-time food frequency, keyword search, and top macro-driver questions).",
  "3. Only call write tools (`log_food`, `log_weight`, `update_targets_and_expenditure`) when the user explicitly asks to log food/weight or update their macro targets/expenditure.",
  "4. Food and weight entries logged via Gemini are queued for the Android companion app to sync into Health Connect (so MacroFactor imports them automatically), and immediately count toward today's totals.",
  "5. When calling `log_food`, `edit_food`, or `save_meal`, put restaurant or brand names into `brand`, portion descriptions into `servingLabel` (e.g., '1 burger', '2 cookies', '70% order'), and portion weight into `weightGrams` instead of stuffing brand/weight into `name`.",
].join("\n");

const BASE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
};

const MCP_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "Retry-After, Mcp-Session-Id, WWW-Authenticate",
};

const MCP_ALLOW_HEADERS =
  "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Last-Event-ID";

function mcpJsonResponse(
  body: Record<string, unknown>,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...BASE_HEADERS,
      ...MCP_CORS_HEADERS,
      ...(headers ?? {}),
    },
  });
}

function rpcError(
  rid: string | number | null,
  code: number,
  message: string,
  opts?: {
    data?: unknown;
    status?: number;
    headers?: Record<string, string>;
    withId?: boolean;
  },
): Response {
  const err: Record<string, unknown> = { code, message };
  if (opts?.data !== undefined) {
    err.data = opts.data;
  }
  const withId = opts?.withId ?? true;
  const body: Record<string, unknown> = withId
    ? { jsonrpc: "2.0", id: rid, error: err }
    : { jsonrpc: "2.0", error: err };
  return mcpJsonResponse(body, opts?.status ?? 200, opts?.headers);
}

function acceptedResponse(): Response {
  return new Response(null, {
    status: 202,
    headers: { ...BASE_HEADERS, ...MCP_CORS_HEADERS },
  });
}

function acceptsJson(accept: string | null): boolean {
  if (!accept) return true;
  for (const part of accept.split(",")) {
    const media = (part.split(";")[0] ?? "").trim().toLowerCase();
    if (media === "application/json" || media === "application/*" || media === "*/*") {
      return true;
    }
  }
  return false;
}

function decodeMirroredHeader(raw: string | null): string | null {
  if (raw === null) return null;
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(raw);
  if (!m) return raw;
  try {
    const binary = atob(m[1]!);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return raw;
  }
}

function mcpToolView(t: (typeof MCP_TOOLS)[number]): Record<string, unknown> {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    ...(t.annotations ? { annotations: t.annotations } : {}),
  };
}

function serverIcons(publicBaseUrl: string): Array<Record<string, unknown>> {
  return [
    { src: `${publicBaseUrl}/icon-512.png`, mimeType: "image/png", sizes: ["512x512"] },
    { src: `${publicBaseUrl}/icon-192.png`, mimeType: "image/png", sizes: ["192x192"] },
  ];
}

function serverInfo(publicBaseUrl: string): Record<string, unknown> {
  return {
    name: MCP_SERVER_NAME,
    title: MCP_SERVER_TITLE,
    version: MCP_SERVER_VERSION,
    description: MCP_SERVER_DESCRIPTION,
    websiteUrl: publicBaseUrl,
    icons: serverIcons(publicBaseUrl),
  };
}

export function handleMcpServerCard(request: Request, env: Env): Response {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...BASE_HEADERS,
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      },
    });
  }
  const publicBaseUrl = getPublicBaseUrl(request, env);
  return mcpJsonResponse({
    serverInfo: serverInfo(publicBaseUrl),
    icons: serverIcons(publicBaseUrl),
    transport: {
      type: "streamable-http",
      endpoint: `${publicBaseUrl}/mcp`,
    },
    authentication: {
      type: "oauth2",
      protectedResourceMetadata: `${publicBaseUrl}/.well-known/oauth-protected-resource/mcp`,
      scopes: ["macros:read", "macros:write"],
    },
    capabilities: SERVER_CAPABILITIES,
    tools: MCP_TOOLS.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      scope: t.scope,
    })),
  });
}

async function handleMcpMessage(
  msg: unknown,
  request: Request,
  env: Env,
  authCtx: AuthContext,
): Promise<Response> {
  const publicBaseUrl = getPublicBaseUrl(request, env);

  if (Array.isArray(msg)) {
    return rpcError(
      null,
      RPC_INVALID_REQUEST,
      "Batches are not supported: send one JSON-RPC message per request.",
      { status: 400 },
    );
  }
  if (!msg || typeof msg !== "object") {
    return rpcError(
      null,
      RPC_INVALID_REQUEST,
      "Invalid request: expected a JSON-RPC 2.0 object.",
      { status: 400 },
    );
  }

  const record = msg as Record<string, unknown>;
  const hasId = "id" in record;
  const rawId = record.id;
  const rid: string | number | null =
    hasId && (typeof rawId === "string" || typeof rawId === "number") ? rawId : null;

  if (record.jsonrpc !== "2.0") {
    return rpcError(rid, RPC_INVALID_REQUEST, 'Invalid request: "jsonrpc" must be "2.0".', {
      status: 400,
    });
  }

  const method = record.method;
  if (typeof method !== "string" && hasId && ("result" in record || "error" in record)) {
    return acceptedResponse();
  }
  if (typeof method !== "string") {
    return rpcError(rid, RPC_INVALID_REQUEST, 'Invalid request: "method" must be a string.', {
      status: 400,
    });
  }
  if (hasId && rid === null) {
    return rpcError(null, RPC_INVALID_REQUEST, 'Invalid request: "id" must be a string or number.', {
      status: 400,
    });
  }

  let params: Record<string, unknown> = {};
  if ("params" in record) {
    if (!record.params || typeof record.params !== "object" || Array.isArray(record.params)) {
      return rpcError(rid, RPC_INVALID_PARAMS, 'Invalid params: "params" must be an object.', {
        status: hasId ? 200 : 400,
      });
    }
    params = record.params as Record<string, unknown>;
  }

  // Notifications have no `id`
  if (!hasId) {
    return acceptedResponse();
  }

  // Legacy handshake
  if (method === "initialize") {
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const version = (LEGACY_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : LEGACY_VERSIONS[0];
    return mcpJsonResponse({
      jsonrpc: "2.0",
      id: rid,
      result: {
        protocolVersion: version,
        capabilities: SERVER_CAPABILITIES,
        serverInfo: serverInfo(publicBaseUrl),
        instructions: SERVER_INSTRUCTIONS,
      },
    });
  }

  const meta =
    params._meta && typeof params._meta === "object" && !Array.isArray(params._meta)
      ? (params._meta as Record<string, unknown>)
      : {};
  const metaVersion = meta[META_VERSION];
  const headerVersion = request.headers.get("MCP-Protocol-Version");
  let modern = false;

  if (metaVersion !== undefined) {
    if (
      typeof metaVersion !== "string" ||
      !(MODERN_VERSIONS as readonly string[]).includes(metaVersion)
    ) {
      return rpcError(rid, RPC_UNSUPPORTED_VERSION, "Unsupported protocol version", {
        data: { supported: [...MODERN_VERSIONS], requested: metaVersion },
        status: 400,
      });
    }
    if (headerVersion !== metaVersion) {
      const got = headerVersion === null ? "is missing" : `'${headerVersion}'`;
      return rpcError(
        rid,
        RPC_HEADER_MISMATCH,
        `Header mismatch: MCP-Protocol-Version ${got} but the body says '${metaVersion}'.`,
        { status: 400 },
      );
    }
    const headerMethod = request.headers.get("Mcp-Method");
    if (headerMethod !== method) {
      const got = headerMethod === null ? "is missing" : `'${headerMethod}'`;
      return rpcError(
        rid,
        RPC_HEADER_MISMATCH,
        `Header mismatch: Mcp-Method ${got} but the body method is '${method}'.`,
        { status: 400 },
      );
    }
    if (method === "tools/call") {
      const headerName = decodeMirroredHeader(request.headers.get("Mcp-Name"));
      const bodyName = typeof params.name === "string" ? params.name : undefined;
      if (headerName !== bodyName) {
        const got = headerName === null ? "is missing" : `'${headerName}'`;
        return rpcError(
          rid,
          RPC_HEADER_MISMATCH,
          `Header mismatch: Mcp-Name ${got} but the body name is '${String(bodyName)}'.`,
          { status: 400 },
        );
      }
    }
    modern = true;
  } else if (headerVersion !== null) {
    if ((MODERN_VERSIONS as readonly string[]).includes(headerVersion)) {
      return rpcError(
        rid,
        RPC_HEADER_MISMATCH,
        `Header mismatch: MCP-Protocol-Version is '${headerVersion}' but the body has no _meta["${META_VERSION}"].`,
        { status: 400 },
      );
    }
    if (!(LEGACY_VERSIONS as readonly string[]).includes(headerVersion)) {
      return rpcError(
        rid,
        RPC_INVALID_REQUEST,
        `Unsupported MCP-Protocol-Version '${headerVersion.slice(0, 40)}'.`,
        { data: { supported: [...SUPPORTED_VERSIONS] }, status: 400 },
      );
    }
  }

  const done = (result: Record<string, unknown>): Response =>
    mcpJsonResponse({
      jsonrpc: "2.0",
      id: rid,
      result: modern ? { resultType: "complete", ...result } : result,
    });

  if (method === "ping") {
    return done({});
  }

  if (method === "server/discover") {
    return done({
      supportedVersions: [...SUPPORTED_VERSIONS],
      capabilities: SERVER_CAPABILITIES,
      _meta: { "io.modelcontextprotocol/serverInfo": serverInfo(publicBaseUrl) },
      instructions: SERVER_INSTRUCTIONS,
    });
  }

  if (method === "tools/list") {
    return done({ tools: MCP_TOOLS.map(mcpToolView) });
  }

  if (method === "tools/call") {
    const name = params.name;
    if (typeof name !== "string" || !name) {
      return rpcError(rid, RPC_INVALID_PARAMS, 'Invalid params: "name" (the tool name) is required.');
    }
    const tool = TOOLS_BY_NAME.get(name);
    if (!tool) {
      return rpcError(
        rid,
        RPC_INVALID_PARAMS,
        `Unknown tool: ${name.slice(0, 60)}. Tools: ${Array.from(TOOLS_BY_NAME.keys()).join(", ")}.`,
      );
    }

    const rawArgs = params.arguments ?? {};
    if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
      return rpcError(rid, RPC_INVALID_PARAMS, 'Invalid params: "arguments" must be an object.');
    }

    if (!authCtx.scopes.has(tool.scope)) {
      const wwwAuth = buildWwwAuthenticateHeader(
        publicBaseUrl,
        "insufficient_scope",
        `Tool '${name}' requires scope '${tool.scope}'.`,
        tool.scope,
      );
      return rpcError(
        rid,
        RPC_FORBIDDEN,
        `Insufficient scope: tool '${name}' requires '${tool.scope}'.`,
        {
          data: { required_scope: tool.scope },
          status: 403,
          headers: { "WWW-Authenticate": wwwAuth },
        },
      );
    }

    try {
      const data = await dispatchTool(name, rawArgs as Record<string, unknown>, env, authCtx.userId);
      return done({
        content: [{ type: "text", text: JSON.stringify(data) }],
        structuredContent: data,
        isError: false,
      });
    } catch (err) {
      if (err instanceof ToolValidationError) {
        return done({
          content: [{ type: "text", text: err.message }],
          structuredContent: { error: err.message },
          isError: true,
        });
      }
      logError("mcp_tool_error", {
        tool: name,
        error: err instanceof Error ? err.message : String(err),
      });
      return rpcError(rid, RPC_INTERNAL_ERROR, "Internal error: the tool failed. Try again shortly.");
    }
  }

  return rpcError(rid, RPC_METHOD_NOT_FOUND, `Method not found: ${method.slice(0, 60)}`, {
    status: modern ? 404 : 200,
  });
}

export async function handleMcpEndpoint(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...BASE_HEADERS,
        ...MCP_CORS_HEADERS,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": MCP_ALLOW_HEADERS,
        "Access-Control-Max-Age": "86400",
      },
    });
  }

  if (request.method !== "POST") {
    return rpcError(
      null,
      RPC_INVALID_REQUEST,
      "Method not allowed: send JSON-RPC messages with POST. This server has no SSE stream and no sessions.",
      { status: 405, headers: { Allow: "POST, OPTIONS" }, withId: false },
    );
  }

  let authCtx: AuthContext;
  try {
    authCtx = await verifyOAuthBearer(request, env, "macros:read");
  } catch (err) {
    if (err instanceof OAuthAuthError) {
      return mcpJsonResponse(
        { error: err.error, error_description: err.description },
        err.statusCode,
        { "WWW-Authenticate": err.wwwAuthenticate },
      );
    }
    throw err;
  }

  const ctype = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (ctype !== "application/json") {
    return rpcError(null, RPC_INVALID_REQUEST, "Content-Type must be application/json.", {
      status: 415,
      withId: false,
    });
  }

  if (!acceptsJson(request.headers.get("Accept"))) {
    return rpcError(
      null,
      RPC_INVALID_REQUEST,
      "This server answers with application/json: include it in Accept.",
      { status: 406, withId: false },
    );
  }

  let rawBody: string;
  try {
    rawBody = await readTextWithLimit(request, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return rpcError(null, RPC_INVALID_REQUEST, "Request too large (at most 64 KB).", {
        status: 413,
        withId: false,
      });
    }
    throw err;
  }

  let msg: unknown;
  try {
    msg = JSON.parse(rawBody);
  } catch {
    return rpcError(null, RPC_PARSE_ERROR, "Parse error: the body is not valid JSON.", {
      status: 400,
    });
  }

  return handleMcpMessage(msg, request, env, authCtx);
}
