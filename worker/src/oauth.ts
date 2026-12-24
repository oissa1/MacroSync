import {
  assertValidJwtSecret,
  pkceS256Challenge,
  randomBase64Url,
  randomHex,
  sha256Hex,
  signHs256Jwt,
  timingSafeEqualStrings,
  verifyHs256Jwt,
} from "./crypto";
import { getWebSession, isEmailAllowed } from "./google_auth";
import {
  BodyTooLargeError,
  corsPreflight,
  escapeHtml,
  getPublicBaseUrl,
  jsonResponse,
  readTextWithLimit,
} from "./http";
import { logInfo, logWarn } from "./log";
import type { AuthContext } from "./types";

export const VALID_SCOPES = ["macros:read", "macros:write"] as const;
export const DEFAULT_SCOPE = "macros:read";
export const SUPPORTED_GRANT_TYPES = ["authorization_code", "refresh_token"] as const;

export const ACCESS_TOKEN_TTL_SECONDS = 6 * 3600; // 6 hours
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600; // 30 days
export const REFRESH_ROTATION_GRACE_SECONDS = 300; // 5 minutes
export const MAX_GRACE_ACTIVE_TOKENS_PER_FAMILY = 3;
export const AUTH_CODE_TTL_SECONDS = 300; // 5 minutes
export const CSRF_TTL_SECONDS = 600; // 10 minutes
const MAX_OAUTH_BODY_BYTES = 32 * 1024;

export const TRUSTED_REDIRECT_HOSTS = new Set<string>([
  "gemini.google.com",
  "oauth-redirect.googleusercontent.com",
  "oauth-redirect-sandbox.googleusercontent.com",
  "claude.ai",
  "chatgpt.com",
  "chat.openai.com",
  "localhost",
  "127.0.0.1",
]);

const SCOPE_DESCRIPTIONS: Record<string, { title: string; description: string }> = {
  "macros:read": {
    title: "View your nutrition & MacroFactor data",
    description:
      "Read daily macro totals, food log entries, macro targets, expenditure (TDEE), and weight history.",
  },
  "macros:write": {
    title: "Log food, weight & update targets",
    description:
      "Queue new food and weight entries for Health Connect sync and update macro targets or expenditure.",
  },
};

function escapeHeaderParam(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function buildWwwAuthenticateHeader(
  publicBaseUrl: string,
  error?: string,
  description?: string,
  scope?: string,
): string {
  const resourceMetadata = `${publicBaseUrl}/.well-known/oauth-protected-resource/mcp`;
  const parts = [`Bearer resource_metadata="${resourceMetadata}"`];
  if (error) {
    parts.push(`error="${escapeHeaderParam(error)}"`);
  }
  if (description) {
    parts.push(`error_description="${escapeHeaderParam(description)}"`);
  }
  if (scope) {
    parts.push(`scope="${escapeHeaderParam(scope)}"`);
  }
  return parts.join(", ");
}

export class OAuthAuthError extends Error {
  readonly statusCode: number;
  readonly error: string;
  readonly description: string;
  readonly wwwAuthenticate: string;

  constructor(
    statusCode: number,
    error: string,
    description: string,
    wwwAuthenticate: string,
  ) {
    super(description);
    this.name = "OAuthAuthError";
    this.statusCode = statusCode;
    this.error = error;
    this.description = description;
    this.wwwAuthenticate = wwwAuthenticate;
  }
}

function oauthError(
  error: string,
  description: string,
  status = 400,
  headers?: Record<string, string>,
): Response {
  return jsonResponse(
    { error, error_description: description },
    status,
    { Pragma: "no-cache", ...(headers ?? {}) },
  );
}

function validateRedirectUri(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const uri = raw.trim();
  if (!uri || uri.length > 2048 || /[\r\n\t ]/.test(uri)) return null;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }
  if (parsed.hash) return null;
  const scheme = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  if (!host) return null;
  if (scheme === "https:") return uri;
  if (scheme === "http:" && (host === "localhost" || host === "127.0.0.1" || host === "[::1]")) {
    return uri;
  }
  return null;
}

function parseScopes(scopeStr: string | null | undefined): string[] {
  if (!scopeStr || !scopeStr.trim()) {
    return [DEFAULT_SCOPE];
  }
  const validSet = new Set<string>(VALID_SCOPES);
  const seen: string[] = [];
  for (const raw of scopeStr.trim().split(/\s+/)) {
    if (!validSet.has(raw)) {
      throw new Error(`Unsupported scope: ${raw}`);
    }
    if (!seen.includes(raw)) {
      seen.push(raw);
    }
  }
  return seen.length > 0 ? seen : [DEFAULT_SCOPE];
}

function validateResourceParam(
  rawResource: string | null | undefined,
  publicBaseUrl: string,
): { resource: string | null; error: string | null } {
  if (!rawResource || !rawResource.trim()) {
    return { resource: null, error: null };
  }
  const normalized = rawResource.trim().replace(/\/+$/, "");
  const allowed = new Set([publicBaseUrl, `${publicBaseUrl}/mcp`]);
  if (!allowed.has(normalized)) {
    return {
      resource: null,
      error: `Invalid resource indicator; expected '${publicBaseUrl}/mcp'.`,
    };
  }
  return { resource: normalized, error: null };
}

function appendQueryParams(uri: string, params: Record<string, string>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.append(k, v);
  }
  return url.toString();
}

async function parseFormOrJsonBody(request: Request): Promise<Record<string, string>> {
  const raw = await readTextWithLimit(request, MAX_OAUTH_BODY_BYTES);
  const contentType = (request.headers.get("Content-Type") ?? "").toLowerCase();
  const out: Record<string, string> = {};

  if (contentType.includes("application/json") || raw.trimStart().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === "string") {
            out[k] = v;
          }
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  const sp = new URLSearchParams(raw);
  for (const [k, v] of sp.entries()) {
    out[k] = v;
  }
  return out;
}

interface OAuthClientRow {
  client_id: string;
  client_name: string;
  redirect_uris_json: string;
  grant_types_json: string;
  scope: string;
  token_endpoint_auth_method: string;
  is_trusted: number;
}

interface CsrfPayload {
  client_id: string;
  client_name: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  state: string;
  resource: string;
  requested_scopes: string[];
}

function parseClientRedirectUris(client: OAuthClientRow): string[] {
  try {
    const parsed = JSON.parse(client.redirect_uris_json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === "string") : [];
  } catch {
    return [];
  }
}

async function issueAccessToken(
  env: Env,
  publicBaseUrl: string,
  params: { userId: string; clientId: string; scope: string; resource: string | null },
): Promise<string> {
  const jwtSecret = assertValidJwtSecret(env.JWT_SECRET);
  const nowSec = Math.floor(Date.now() / 1000);
  const audience = params.resource ?? `${publicBaseUrl}/mcp`;
  return signHs256Jwt(
    {
      iss: publicBaseUrl,
      sub: params.userId,
      aud: audience,
      client_id: params.clientId,
      scope: params.scope,
      iat: nowSec,
      exp: nowSec + ACCESS_TOKEN_TTL_SECONDS,
      jti: randomHex(16),
    },
    jwtSecret,
  );
}

// ---------------------------------------------------------------------------
// Discovery metadata (RFC 9728 & RFC 8414)
// ---------------------------------------------------------------------------

export function handleProtectedResourceMetadata(request: Request, env: Env): Response {
  if (request.method === "OPTIONS") {
    return corsPreflight();
  }
  const publicUrl = getPublicBaseUrl(request, env);
  return jsonResponse({
    resource: `${publicUrl}/mcp`,
    resource_name: "MacroSync",
    authorization_servers: [publicUrl],
    scopes_supported: [...VALID_SCOPES],
    bearer_methods_supported: ["header"],
  });
}

export function handleAuthorizationServerMetadata(request: Request, env: Env): Response {
  if (request.method === "OPTIONS") {
    return corsPreflight();
  }
  const publicUrl = getPublicBaseUrl(request, env);
  return jsonResponse({
    issuer: publicUrl,
    authorization_endpoint: `${publicUrl}/oauth/authorize`,
    token_endpoint: `${publicUrl}/oauth/token`,
    registration_endpoint: `${publicUrl}/oauth/register`,
    revocation_endpoint: `${publicUrl}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: [...SUPPORTED_GRANT_TYPES],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...VALID_SCOPES],
  });
}

// ---------------------------------------------------------------------------
// Dynamic Client Registration (RFC 7591)
// ---------------------------------------------------------------------------

export async function handleRegisterClient(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") {
    return corsPreflight();
  }
  if (request.method !== "POST") {
    return oauthError("invalid_request", "POST required.", 405);
  }

  let rawText: string;
  try {
    rawText = await readTextWithLimit(request, MAX_OAUTH_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return oauthError("invalid_client_metadata", "Request body too large.", 413);
    }
    throw err;
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return oauthError("invalid_client_metadata", "Request body must be a valid JSON object.");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return oauthError("invalid_client_metadata", "Request body must be valid JSON.");
  }

  const rawUris = body.redirect_uris;
  if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > 10) {
    return oauthError("invalid_redirect_uri", "redirect_uris must be a non-empty list of valid URIs.");
  }

  const validatedUris: string[] = [];
  for (const rawUri of rawUris) {
    const valid = validateRedirectUri(rawUri);
    if (!valid) {
      return oauthError(
        "invalid_redirect_uri",
        "Each redirect_uri must use https:// (or http://localhost / http://127.0.0.1) with no fragment.",
      );
    }
    if (!validatedUris.includes(valid)) {
      validatedUris.push(valid);
    }
  }

  const rawName = body.client_name;
  const clientName =
    (typeof rawName === "string" && rawName.trim() ? rawName.trim().slice(0, 200) : "MCP Client");

  const supportedGrants = new Set<string>(SUPPORTED_GRANT_TYPES);
  let grantTypes: string[];
  if (body.grant_types === undefined || body.grant_types === null) {
    grantTypes = [...SUPPORTED_GRANT_TYPES];
  } else if (
    Array.isArray(body.grant_types) &&
    body.grant_types.length > 0 &&
    body.grant_types.every((g) => typeof g === "string" && supportedGrants.has(g))
  ) {
    grantTypes = Array.from(new Set(body.grant_types as string[]));
  } else {
    return oauthError(
      "invalid_client_metadata",
      `grant_types must be a subset of [${SUPPORTED_GRANT_TYPES.join(", ")}].`,
    );
  }

  const authMethod = body.token_endpoint_auth_method ?? "none";
  if (authMethod !== "none") {
    return oauthError(
      "invalid_client_metadata",
      "Only public clients (token_endpoint_auth_method='none') are supported.",
    );
  }

  let clientScopes: string[];
  try {
    clientScopes = parseScopes(
      typeof body.scope === "string" ? body.scope : VALID_SCOPES.join(" "),
    );
  } catch (err) {
    return oauthError("invalid_client_metadata", err instanceof Error ? err.message : "Invalid scope.");
  }

  const isTrusted = validatedUris.every((u) => {
    const host = new URL(u).hostname.toLowerCase();
    return TRUSTED_REDIRECT_HOSTS.has(host);
  });

  const clientId = `msc_${randomBase64Url(24)}`;
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO oauth_clients
      (client_id, client_name, redirect_uris_json, grant_types_json, scope, token_endpoint_auth_method, is_trusted, created_at)
     VALUES (?, ?, ?, ?, ?, 'none', ?, ?)`,
  )
    .bind(
      clientId,
      clientName,
      JSON.stringify(validatedUris),
      JSON.stringify(grantTypes),
      clientScopes.join(" "),
      isTrusted ? 1 : 0,
      nowIso,
    )
    .run();

  logInfo("oauth_client_registered", { clientId, clientName, isTrusted });

  return jsonResponse(
    {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: validatedUris,
      grant_types: grantTypes,
      scope: clientScopes.join(" "),
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

// ---------------------------------------------------------------------------
// Authorization Endpoint (Consent Screen with Google Session Cookie + CSRF)
// ---------------------------------------------------------------------------

async function createCsrfToken(
  db: D1Database,
  userId: string,
  payload: CsrfPayload,
): Promise<string> {
  const rawToken = randomBase64Url(32);
  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();
  const expiresAt = new Date(now + CSRF_TTL_SECONDS * 1000).toISOString();
  const createdAt = new Date(now).toISOString();

  await db
    .prepare(
      `INSERT INTO oauth_csrf_tokens (token_hash, user_id, payload_json, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    )
    .bind(tokenHash, userId, JSON.stringify(payload), expiresAt, createdAt)
    .run();

  return rawToken;
}

function renderConsentPage(opts: {
  clientName: string;
  redirectUri: string;
  redirectHost: string;
  isTrustedHost: boolean;
  requestedScopes: string[];
  csrfToken: string;
  userEmail: string;
  userName: string;
  switchAccountUrl: string;
  errorMessage?: string;
}): Response {
  const scopeHtml = opts.requestedScopes
    .map((scope) => {
      const meta = SCOPE_DESCRIPTIONS[scope] ?? { title: scope, description: "" };
      const isDefault = scope === DEFAULT_SCOPE;
      return `
        <label class="scope-item">
          <input type="checkbox" name="scopes" value="${escapeHtml(scope)}" checked ${isDefault ? "onclick=\"return false;\"" : ""} />
          <div>
            <div class="scope-title">${escapeHtml(meta.title)} <code>${escapeHtml(scope)}</code></div>
            <div class="scope-desc">${escapeHtml(meta.description)}</div>
          </div>
        </label>`;
    })
    .join("");

  const trustBadge = opts.isTrustedHost
    ? `<span class="badge badge-trusted">Trusted host: ${escapeHtml(opts.redirectHost)}</span>`
    : `<span class="badge badge-warn">Unverified redirect host: ${escapeHtml(opts.redirectHost)}</span>`;

  const errorBanner = opts.errorMessage
    ? `<div class="error-banner" role="alert">${escapeHtml(opts.errorMessage)}</div>`
    : "";

  const displayName = opts.userName || opts.userEmail;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize MacroSync</title>
  <link rel="icon" type="image/png" href="/favicon.png" />
  <link rel="apple-touch-icon" href="/icon-192.png" />
  <style>
    :root { color-scheme: dark; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      margin: 0; padding: 24px; background: #121212; color: #f2f2f2;
      display: flex; align-items: center; justify-content: center; min-height: 100vh;
    }
    .card {
      width: 100%; max-width: 460px; background: #1c1c1e; border: 1px solid #2a2a2f;
      border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    h1 { margin: 0 0 8px; font-size: 22px; color: #f2f2f2; }
    .subtitle { margin: 0 0 14px; font-size: 14px; color: #a1a1aa; line-height: 1.5; }
    .account-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 10px 12px; border-radius: 10px; background: #26262a; border: 1px solid #34343a;
      font-size: 13px; color: #e4e4e7; margin-bottom: 14px; flex-wrap: wrap;
    }
    .account-bar a { color: #86d96b; text-decoration: none; font-weight: 600; white-space: nowrap; }
    .account-bar a:hover { text-decoration: underline; }
    .badge {
      display: inline-block; font-size: 12px; font-weight: 600; padding: 4px 10px;
      border-radius: 999px; margin-bottom: 16px;
    }
    .badge-trusted { background: #1a2b16; color: #86d96b; border: 1px solid #3b762c; }
    .badge-warn { background: #78350f; color: #fcd34d; border: 1px solid #b45309; }
    .error-banner {
      background: #7f1d1d; color: #fecaca; border: 1px solid #b91c1c;
      border-radius: 8px; padding: 10px 12px; font-size: 13px; margin-bottom: 16px;
    }
    .scopes { display: flex; flex-direction: column; gap: 10px; margin: 16px 0 20px; }
    .scope-item {
      display: flex; gap: 10px; align-items: flex-start; padding: 12px;
      background: #26262a; border: 1px solid #34343a; border-radius: 10px; cursor: pointer;
    }
    .scope-item input { accent-color: #3b762c; }
    .scope-title { font-size: 14px; font-weight: 600; color: #f2f2f2; }
    .scope-title code { font-size: 12px; color: #86d96b; margin-left: 4px; }
    .scope-desc { font-size: 12px; color: #a1a1aa; margin-top: 4px; line-height: 1.4; }
    .actions { display: flex; gap: 10px; margin-top: 20px; }
    button {
      flex: 1; padding: 11px 16px; border-radius: 8px; font-size: 14px; font-weight: 600;
      border: none; cursor: pointer;
    }
    .btn-approve { background: #3b762c; color: #ffffff; }
    .btn-approve:hover { background: #468a35; }
    .btn-deny { background: #26262a; color: #f2f2f2; }
    .btn-deny:hover { background: #34343a; }
    .redirect-note { margin-top: 14px; font-size: 11px; color: #71717a; word-break: break-all; }
  </style>
</head>
<body>
  <main class="card">
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px">
      <img src="/icon-192.png" alt="MacroSync" width="40" height="40" style="border-radius:10px" />
      <h1 style="margin:0">Authorize MacroSync</h1>
    </div>
    <p class="subtitle">
      <strong>${escapeHtml(opts.clientName)}</strong> wants to connect to your MacroSync MCP server.
    </p>
    <div class="account-bar">
      <span>Signed in as ${escapeHtml(displayName)} (${escapeHtml(opts.userEmail)})</span>
      <a href="${escapeHtml(opts.switchAccountUrl)}">Switch Google account</a>
    </div>
    ${trustBadge}
    ${errorBanner}
    <form method="POST" action="/oauth/authorize" autocomplete="off">
      <input type="hidden" name="csrf_token" value="${escapeHtml(opts.csrfToken)}" />
      <div class="scopes">${scopeHtml}</div>
      <div class="actions">
        <button type="submit" name="decision" value="deny" class="btn-deny">Deny</button>
        <button type="submit" name="decision" value="approve" class="btn-approve">Approve</button>
      </div>
    </form>
    <p class="redirect-note">Redirect URI: ${escapeHtml(opts.redirectUri)}</p>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "X-Robots-Tag": "noindex",
    },
  });
}

export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  const publicBaseUrl = getPublicBaseUrl(request, env);

  if (request.method === "GET") {
    const url = new URL(request.url);
    const clientId = url.searchParams.get("client_id");
    const redirectUri = url.searchParams.get("redirect_uri");
    const responseType = url.searchParams.get("response_type");
    const codeChallenge = url.searchParams.get("code_challenge");
    const codeChallengeMethod = url.searchParams.get("code_challenge_method");
    const scopeParam = url.searchParams.get("scope");
    const state = url.searchParams.get("state") ?? "";
    const resourceRaw = url.searchParams.get("resource");

    const { resource, error: resErr } = validateResourceParam(resourceRaw, publicBaseUrl);
    if (resErr) {
      return oauthError("invalid_target", resErr);
    }

    if (!clientId) return oauthError("invalid_request", "Missing client_id");
    const client = await env.DB.prepare("SELECT * FROM oauth_clients WHERE client_id = ?")
      .bind(clientId)
      .first<OAuthClientRow>();
    if (!client) return oauthError("invalid_request", "Unknown client_id");

    const registeredUris = parseClientRedirectUris(client);
    if (!redirectUri || !registeredUris.includes(redirectUri)) {
      return oauthError("invalid_request", "Invalid redirect_uri");
    }
    if (responseType !== "code") {
      return oauthError("invalid_request", "Unsupported response_type; must be 'code'");
    }
    if (!codeChallenge || !codeChallenge.trim()) {
      return oauthError("invalid_request", "Missing code_challenge");
    }
    if (codeChallengeMethod !== "S256") {
      return oauthError("invalid_request", "code_challenge_method must be 'S256'");
    }

    let requestedScopes: string[];
    try {
      requestedScopes = parseScopes(scopeParam);
    } catch (err) {
      return oauthError("invalid_scope", err instanceof Error ? err.message : "Invalid scope");
    }

    const clientAllowedScopes = new Set(client.scope.split(/\s+/).filter(Boolean));
    if (scopeParam && scopeParam.trim()) {
      const disallowed = requestedScopes.filter((s) => !clientAllowedScopes.has(s));
      if (disallowed.length > 0) {
        return oauthError(
          "invalid_scope",
          `Client is not authorized for scope(s): ${disallowed.join(", ")}.`,
        );
      }
    } else {
      requestedScopes = requestedScopes.filter((s) => clientAllowedScopes.has(s));
      if (requestedScopes.length === 0) {
        requestedScopes = Array.from(clientAllowedScopes).filter((s) =>
          (VALID_SCOPES as readonly string[]).includes(s),
        );
      }
      if (requestedScopes.length === 0) {
        return oauthError("invalid_scope", "Client has no valid registered scopes.");
      }
    }

    const session = await getWebSession(request, env);
    if (!session) {
      const nextParam = encodeURIComponent(url.pathname + url.search);
      return new Response(null, {
        status: 302,
        headers: {
          Location: `/auth/google/login?next=${nextParam}`,
          "Cache-Control": "no-store",
          "X-Robots-Tag": "noindex",
        },
      });
    }

    const csrfPayload: CsrfPayload = {
      client_id: client.client_id,
      client_name: client.client_name,
      redirect_uri: redirectUri,
      code_challenge: codeChallenge.trim(),
      code_challenge_method: "S256",
      state,
      resource: resource ?? "",
      requested_scopes: requestedScopes,
    };
    const csrfToken = await createCsrfToken(env.DB, session.userId, csrfPayload);
    const redirectHost = new URL(redirectUri).hostname.toLowerCase();
    const switchAccountUrl = `/auth/logout?next=${encodeURIComponent(url.pathname + url.search)}`;

    return renderConsentPage({
      clientName: client.client_name,
      redirectUri,
      redirectHost,
      isTrustedHost: TRUSTED_REDIRECT_HOSTS.has(redirectHost),
      requestedScopes,
      csrfToken,
      userEmail: session.email,
      userName: session.name,
      switchAccountUrl,
    });
  }

  if (request.method === "POST") {
    const session = await getWebSession(request, env);
    if (!session) {
      return oauthError(
        "access_denied",
        "Your Google sign-in session has expired. Please start authorization again.",
        401,
      );
    }

    let rawBody: string;
    try {
      rawBody = await readTextWithLimit(request, MAX_OAUTH_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        return oauthError("invalid_request", "Request body too large.", 413);
      }
      throw err;
    }

    const form = new URLSearchParams(rawBody);
    const csrfToken = form.get("csrf_token") ?? "";
    const decision = form.get("decision") ?? "";
    const selectedScopes = Array.from(new Set(form.getAll("scopes")));

    if (!csrfToken) {
      return oauthError("invalid_request", "Missing CSRF token.");
    }

    const csrfHash = await sha256Hex(csrfToken);
    const csrfRow = await env.DB.prepare(
      "SELECT user_id, payload_json, expires_at, used_at FROM oauth_csrf_tokens WHERE token_hash = ?",
    )
      .bind(csrfHash)
      .first<{ user_id: string; payload_json: string; expires_at: string; used_at: string | null }>();

    const nowIso = new Date().toISOString();
    if (
      !csrfRow ||
      csrfRow.user_id !== session.userId ||
      csrfRow.used_at !== null ||
      csrfRow.expires_at <= nowIso
    ) {
      return oauthError("invalid_request", "Invalid or expired authorization request.");
    }

    let payload: CsrfPayload;
    try {
      payload = JSON.parse(csrfRow.payload_json) as CsrfPayload;
    } catch {
      return oauthError("invalid_request", "Corrupted authorization request.");
    }

    // Atomically mark CSRF token used (single-use, bound to user_id)
    const markUsed = await env.DB.prepare(
      "UPDATE oauth_csrf_tokens SET used_at = ? WHERE token_hash = ? AND user_id = ? AND used_at IS NULL",
    )
      .bind(nowIso, csrfHash, session.userId)
      .run();
    if ((markUsed.meta.changes ?? 0) === 0) {
      return oauthError("invalid_request", "Authorization request already processed.");
    }

    const client = await env.DB.prepare("SELECT * FROM oauth_clients WHERE client_id = ?")
      .bind(payload.client_id)
      .first<OAuthClientRow>();
    if (!client || !parseClientRedirectUris(client).includes(payload.redirect_uri)) {
      return oauthError("invalid_request", "Invalid client or redirect_uri.");
    }

    if (decision !== "approve") {
      const params: Record<string, string> = { error: "access_denied" };
      if (payload.state) params.state = payload.state;
      return Response.redirect(appendQueryParams(payload.redirect_uri, params), 302);
    }

    const validSet = new Set<string>(VALID_SCOPES);
    const clientAllowedScopes = new Set(client.scope.split(/\s+/).filter(Boolean));
    const approved = selectedScopes.filter(
      (s) => payload.requested_scopes.includes(s) && validSet.has(s) && clientAllowedScopes.has(s),
    );
    if (approved.length === 0) {
      const fallback = payload.requested_scopes.find(
        (s) => s === DEFAULT_SCOPE && clientAllowedScopes.has(s),
      ) ?? payload.requested_scopes.find((s) => clientAllowedScopes.has(s)) ?? DEFAULT_SCOPE;
      approved.push(fallback);
    }
    if (
      approved.includes("macros:write") &&
      !approved.includes("macros:read") &&
      clientAllowedScopes.has("macros:read")
    ) {
      approved.unshift("macros:read");
    }

    const rawCode = randomBase64Url(32);
    const codeHash = await sha256Hex(rawCode);
    const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_SECONDS * 1000).toISOString();

    await env.DB.prepare(
      `INSERT INTO oauth_codes
        (code_hash, client_id, user_id, redirect_uri, scope, code_challenge, code_challenge_method, resource, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'S256', ?, ?, NULL, ?)`,
    )
      .bind(
        codeHash,
        client.client_id,
        session.userId,
        payload.redirect_uri,
        approved.join(" "),
        payload.code_challenge,
        payload.resource || null,
        expiresAt,
        nowIso,
      )
      .run();

    logInfo("oauth_code_issued", {
      clientId: client.client_id,
      userId: session.userId,
      scope: approved.join(" "),
    });

    const params: Record<string, string> = { code: rawCode };
    if (payload.state) params.state = payload.state;
    return Response.redirect(appendQueryParams(payload.redirect_uri, params), 302);
  }

  return oauthError("invalid_request", "GET or POST required.", 405);
}

// ---------------------------------------------------------------------------
// Token Endpoint (Authorization Code + PKCE S256, Refresh Token Rotation)
// ---------------------------------------------------------------------------

interface OAuthCodeRow {
  code_hash: string;
  client_id: string;
  user_id: string;
  redirect_uri: string;
  scope: string;
  code_challenge: string;
  code_challenge_method: string;
  resource: string | null;
  expires_at: string;
  used_at: string | null;
}

interface OAuthRefreshRow {
  token_hash: string;
  family_id: string;
  client_id: string;
  user_id: string;
  scope: string;
  resource: string | null;
  expires_at: string;
  revoked_at: string | null;
  replaced_by_hash: string | null;
}

async function handleRotatedOrRevokedRefreshToken(
  env: Env,
  publicBaseUrl: string,
  tokenRow: OAuthRefreshRow,
  nowIso: string,
  nowMs: number,
): Promise<Response> {
  let graceEligible = false;
  if (tokenRow.replaced_by_hash !== null && tokenRow.revoked_at !== null) {
    const revokedMs = Date.parse(tokenRow.revoked_at);
    if (Number.isFinite(revokedMs) && nowMs - revokedMs <= REFRESH_ROTATION_GRACE_SECONDS * 1000) {
      const successor = await env.DB.prepare(
        "SELECT * FROM oauth_refresh_tokens WHERE token_hash = ?",
      )
        .bind(tokenRow.replaced_by_hash)
        .first<OAuthRefreshRow>();

      if (
        successor &&
        successor.family_id === tokenRow.family_id &&
        successor.client_id === tokenRow.client_id &&
        successor.user_id === tokenRow.user_id &&
        successor.revoked_at === null &&
        successor.replaced_by_hash === null &&
        successor.expires_at > nowIso
      ) {
        const countRow = await env.DB.prepare(
          `SELECT COUNT(*) AS cnt
           FROM oauth_refresh_tokens
           WHERE family_id = ? AND revoked_at IS NULL AND replaced_by_hash IS NULL`,
        )
          .bind(tokenRow.family_id)
          .first<{ cnt: number }>();

        if ((countRow?.cnt ?? 0) < MAX_GRACE_ACTIVE_TOKENS_PER_FAMILY) {
          graceEligible = true;
        }
      }
    }
  }

  if (graceEligible) {
    const newAccess = await issueAccessToken(env, publicBaseUrl, {
      userId: tokenRow.user_id,
      clientId: tokenRow.client_id,
      scope: tokenRow.scope,
      resource: tokenRow.resource,
    });
    const newRefresh = `msr_${randomBase64Url(32)}`;
    const newRefreshHash = await sha256Hex(newRefresh);
    const newExpiresAt = new Date(nowMs + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();

    await env.DB.prepare("UPDATE oauth_refresh_tokens SET last_used_at = ? WHERE token_hash = ?")
      .bind(nowIso, tokenRow.token_hash)
      .run();

    await env.DB.prepare(
      `INSERT INTO oauth_refresh_tokens
        (token_hash, family_id, client_id, user_id, scope, resource, expires_at, revoked_at, replaced_by_hash, last_used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    )
      .bind(
        newRefreshHash,
        tokenRow.family_id,
        tokenRow.client_id,
        tokenRow.user_id,
        tokenRow.scope,
        tokenRow.resource,
        newExpiresAt,
        nowIso,
        nowIso,
      )
      .run();

    logWarn("oauth_refresh_grace_recovery", {
      clientId: tokenRow.client_id,
      familyId: tokenRow.family_id,
    });

    return jsonResponse(
      {
        access_token: newAccess,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: newRefresh,
        scope: tokenRow.scope,
      },
      200,
      { Pragma: "no-cache" },
    );
  }

  // Reuse outside grace window or on revoked/consumed chain -> revoke entire token family
  await env.DB.prepare(
    "UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL",
  )
    .bind(nowIso, tokenRow.family_id)
    .run();
  logWarn("oauth_refresh_reuse_detected", {
    clientId: tokenRow.client_id,
    familyId: tokenRow.family_id,
  });
  return oauthError("invalid_grant", "Refresh token reuse detected; session revoked.");
}

export async function handleTokenEndpoint(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") {
    return corsPreflight();
  }
  if (request.method !== "POST") {
    return oauthError("invalid_request", "POST required.", 405);
  }

  let data: Record<string, string>;
  try {
    data = await parseFormOrJsonBody(request);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return oauthError("invalid_request", "Request body too large.", 413);
    }
    throw err;
  }

  const publicBaseUrl = getPublicBaseUrl(request, env);
  const grantType = data.grant_type;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (grantType === "authorization_code") {
    const { code, client_id: clientId, redirect_uri: redirectUri, code_verifier: codeVerifier } = data;
    if (!code || !clientId || !redirectUri || !codeVerifier) {
      return oauthError(
        "invalid_request",
        "code, client_id, redirect_uri, and code_verifier are required.",
      );
    }

    const codeHash = await sha256Hex(code);
    const authCode = await env.DB.prepare("SELECT * FROM oauth_codes WHERE code_hash = ?")
      .bind(codeHash)
      .first<OAuthCodeRow>();
    if (!authCode) {
      return oauthError("invalid_grant", "Invalid authorization code.");
    }

    if (authCode.used_at !== null) {
      // OAuth 2.1 replay protection: revoke all active refresh tokens for this client/user
      await env.DB.prepare(
        "UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE client_id = ? AND user_id = ? AND revoked_at IS NULL",
      )
        .bind(nowIso, authCode.client_id, authCode.user_id)
        .run();
      logWarn("oauth_code_replay_detected", { clientId: authCode.client_id });
      return oauthError("invalid_grant", "Authorization code has already been used.");
    }

    if (authCode.client_id !== clientId || authCode.redirect_uri !== redirectUri) {
      return oauthError("invalid_grant", "Client or redirect_uri mismatch.");
    }

    if (authCode.expires_at <= nowIso) {
      return oauthError("invalid_grant", "Authorization code has expired.");
    }

    const computedChallenge = await pkceS256Challenge(codeVerifier);
    const challengeMatches = await timingSafeEqualStrings(computedChallenge, authCode.code_challenge);
    if (!challengeMatches) {
      return oauthError("invalid_grant", "PKCE verification failed.");
    }

    const { resource: reqResource, error: resErr } = validateResourceParam(
      data.resource,
      publicBaseUrl,
    );
    if (resErr) {
      return oauthError("invalid_target", resErr);
    }
    if (authCode.resource && reqResource && authCode.resource.replace(/\/+$/, "") !== reqResource) {
      return oauthError("invalid_target", "Resource indicator does not match authorization request.");
    }

    // Atomically mark authorization code used
    const markRes = await env.DB.prepare(
      "UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL",
    )
      .bind(nowIso, codeHash)
      .run();
    if ((markRes.meta.changes ?? 0) === 0) {
      // OAuth 2.1 replay protection on concurrent race: revoke all active refresh tokens for this client/user
      await env.DB.prepare(
        "UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE client_id = ? AND user_id = ? AND revoked_at IS NULL",
      )
        .bind(nowIso, authCode.client_id, authCode.user_id)
        .run();
      logWarn("oauth_code_replay_detected", { clientId: authCode.client_id });
      return oauthError("invalid_grant", "Authorization code has already been used.");
    }

    const resource = authCode.resource ?? reqResource ?? null;
    const accessToken = await issueAccessToken(env, publicBaseUrl, {
      userId: authCode.user_id,
      clientId: authCode.client_id,
      scope: authCode.scope,
      resource,
    });
    const refreshToken = `msr_${randomBase64Url(32)}`;
    const refreshHash = await sha256Hex(refreshToken);
    const familyId = randomHex(16);
    const refreshExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();

    await env.DB.prepare(
      `INSERT INTO oauth_refresh_tokens
        (token_hash, family_id, client_id, user_id, scope, resource, expires_at, revoked_at, replaced_by_hash, last_used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    )
      .bind(
        refreshHash,
        familyId,
        authCode.client_id,
        authCode.user_id,
        authCode.scope,
        resource,
        refreshExpiresAt,
        nowIso,
        nowIso,
      )
      .run();

    logInfo("oauth_token_issued", { grantType: "authorization_code", clientId: authCode.client_id });

    return jsonResponse(
      {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: refreshToken,
        scope: authCode.scope,
      },
      200,
      { Pragma: "no-cache" },
    );
  }

  if (grantType === "refresh_token") {
    const { refresh_token: refreshToken, client_id: clientId } = data;
    if (!refreshToken || !clientId) {
      return oauthError("invalid_request", "refresh_token and client_id are required.");
    }

    const refreshHash = await sha256Hex(refreshToken);
    const tokenRow = await env.DB.prepare(
      `SELECT rt.*, u.email AS user_email
       FROM oauth_refresh_tokens rt
       LEFT JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = ?`,
    )
      .bind(refreshHash)
      .first<OAuthRefreshRow & { user_email: string | null }>();

    if (!tokenRow || tokenRow.client_id !== clientId) {
      return oauthError("invalid_grant", "Invalid refresh token.");
    }

    if (
      env.ALLOWED_EMAILS &&
      env.ALLOWED_EMAILS.trim().length > 0 &&
      (!tokenRow.user_email || !isEmailAllowed(tokenRow.user_email, env.ALLOWED_EMAILS))
    ) {
      return oauthError("invalid_grant", "Account is not authorized.", 403);
    }

    if (tokenRow.revoked_at !== null || tokenRow.replaced_by_hash !== null) {
      return handleRotatedOrRevokedRefreshToken(env, publicBaseUrl, tokenRow, nowIso, nowMs);
    }

    if (tokenRow.expires_at <= nowIso) {
      return oauthError("invalid_grant", "Refresh token has expired.");
    }

    const newAccess = await issueAccessToken(env, publicBaseUrl, {
      userId: tokenRow.user_id,
      clientId: tokenRow.client_id,
      scope: tokenRow.scope,
      resource: tokenRow.resource,
    });
    const newRefresh = `msr_${randomBase64Url(32)}`;
    const newRefreshHash = await sha256Hex(newRefresh);
    const newExpiresAt = new Date(nowMs + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();

    const rotateRes = await env.DB.prepare(
      `UPDATE oauth_refresh_tokens
       SET revoked_at = ?, replaced_by_hash = ?, last_used_at = ?
       WHERE token_hash = ? AND revoked_at IS NULL AND replaced_by_hash IS NULL`,
    )
      .bind(nowIso, newRefreshHash, nowIso, refreshHash)
      .run();

    if ((rotateRes.meta.changes ?? 0) === 0) {
      const updatedRow = await env.DB.prepare(
        "SELECT * FROM oauth_refresh_tokens WHERE token_hash = ?",
      )
        .bind(refreshHash)
        .first<OAuthRefreshRow>();
      if (updatedRow) {
        return handleRotatedOrRevokedRefreshToken(env, publicBaseUrl, updatedRow, nowIso, nowMs);
      }
      await env.DB.prepare(
        "UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL",
      )
        .bind(nowIso, tokenRow.family_id)
        .run();
      logWarn("oauth_refresh_reuse_detected", {
        clientId: tokenRow.client_id,
        familyId: tokenRow.family_id,
      });
      return oauthError("invalid_grant", "Refresh token reuse detected; session revoked.");
    }

    // Revoke any unused sibling tokens in the family (leave replaced_by_hash NULL
    // so unused siblings never get a grace window).
    await env.DB.prepare(
      `UPDATE oauth_refresh_tokens
       SET revoked_at = ?
       WHERE family_id = ? AND token_hash != ? AND revoked_at IS NULL`,
    )
      .bind(nowIso, tokenRow.family_id, refreshHash)
      .run();

    await env.DB.prepare(
      `INSERT INTO oauth_refresh_tokens
        (token_hash, family_id, client_id, user_id, scope, resource, expires_at, revoked_at, replaced_by_hash, last_used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    )
      .bind(
        newRefreshHash,
        tokenRow.family_id,
        tokenRow.client_id,
        tokenRow.user_id,
        tokenRow.scope,
        tokenRow.resource,
        newExpiresAt,
        nowIso,
        nowIso,
      )
      .run();

    logInfo("oauth_token_refreshed", { clientId: tokenRow.client_id });

    return jsonResponse(
      {
        access_token: newAccess,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: newRefresh,
        scope: tokenRow.scope,
      },
      200,
      { Pragma: "no-cache" },
    );
  }

  return oauthError(
    "unsupported_grant_type",
    "Supported grant_types are authorization_code and refresh_token.",
  );
}

// ---------------------------------------------------------------------------
// Token Revocation (RFC 7009)
// ---------------------------------------------------------------------------

export async function handleRevokeToken(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") {
    return corsPreflight();
  }
  if (request.method !== "POST") {
    return oauthError("invalid_request", "POST required.", 405);
  }

  let data: Record<string, string>;
  try {
    data = await parseFormOrJsonBody(request);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return oauthError("invalid_request", "Request body too large.", 413);
    }
    throw err;
  }

  const token = data.token;
  if (token) {
    const tokenHash = await sha256Hex(token);
    const row = await env.DB.prepare(
      "SELECT family_id FROM oauth_refresh_tokens WHERE token_hash = ?",
    )
      .bind(tokenHash)
      .first<{ family_id: string }>();
    if (row) {
      const nowIso = new Date().toISOString();
      await env.DB.prepare(
        "UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL",
      )
        .bind(nowIso, row.family_id)
        .run();
      logInfo("oauth_token_revoked", { familyId: row.family_id });
    }
  }

  return jsonResponse({}, 200);
}

// ---------------------------------------------------------------------------
// Bearer Token Verification (for /mcp)
// ---------------------------------------------------------------------------

export async function verifyOAuthBearer(
  request: Request,
  env: Env,
  requiredScope = DEFAULT_SCOPE,
): Promise<AuthContext> {
  const jwtSecret = assertValidJwtSecret(env.JWT_SECRET);
  const publicBaseUrl = getPublicBaseUrl(request, env);
  const authHeader = request.headers.get("Authorization");

  if (!authHeader) {
    throw new OAuthAuthError(
      401,
      "invalid_token",
      "Missing Authorization header",
      buildWwwAuthenticateHeader(publicBaseUrl),
    );
  }

  const trimmed = authHeader.trim();
  const spaceIdx = trimmed.indexOf(" ");
  if (spaceIdx <= 0) {
    throw new OAuthAuthError(
      401,
      "invalid_token",
      "Invalid Authorization header",
      buildWwwAuthenticateHeader(publicBaseUrl, "invalid_token", "Invalid Authorization header"),
    );
  }

  const scheme = trimmed.slice(0, spaceIdx).toLowerCase();
  const rawToken = trimmed.slice(spaceIdx + 1).trim();
  if (scheme !== "bearer" || !rawToken) {
    throw new OAuthAuthError(
      401,
      "invalid_token",
      "Invalid Authorization header",
      buildWwwAuthenticateHeader(publicBaseUrl, "invalid_token", "Invalid Authorization header"),
    );
  }

  const result = await verifyHs256Jwt(rawToken, jwtSecret, {
    issuer: publicBaseUrl,
    audiences: [`${publicBaseUrl}/mcp`, publicBaseUrl],
  });

  if (!result.ok) {
    const desc = result.reason === "expired" ? "Access token has expired" : "Invalid access token";
    throw new OAuthAuthError(
      401,
      "invalid_token",
      desc,
      buildWwwAuthenticateHeader(publicBaseUrl, "invalid_token", desc),
    );
  }

  const userId = result.claims.sub.trim();
  if (!userId) {
    throw new OAuthAuthError(
      401,
      "invalid_token",
      "Access token missing subject",
      buildWwwAuthenticateHeader(publicBaseUrl, "invalid_token", "Access token missing subject"),
    );
  }

  const scopes = new Set(result.claims.scope.split(/\s+/).filter(Boolean));
  if (requiredScope && !scopes.has(requiredScope)) {
    throw new OAuthAuthError(
      403,
      "insufficient_scope",
      `Insufficient scope: requires ${requiredScope}`,
      buildWwwAuthenticateHeader(
        publicBaseUrl,
        "insufficient_scope",
        `Requires scope ${requiredScope}`,
        requiredScope,
      ),
    );
  }

  return {
    userId,
    clientId: result.claims.client_id,
    scopes,
  };
}
