import {
  handleGoogleCallback,
  handleGoogleLogin,
  handleMobileExchange,
  handleMobileLogout,
  handleWebLogout,
} from "./google_auth";
import { jsonResponse } from "./http";
import { handleMacroFactorImport } from "./import_xlsx";
import { logError, logInfo } from "./log";
import { handleMcpEndpoint, handleMcpServerCard } from "./mcp";
import {
  handleAuthorizationServerMetadata,
  handleAuthorize,
  handleProtectedResourceMetadata,
  handleRegisterClient,
  handleRevokeToken,
  handleTokenEndpoint,
} from "./oauth";
import { renderLandingPage, renderPrivacyPage, renderSupportPage } from "./pages";
import { checkRateLimit } from "./rate_limit";
import {
  handleApiStatus,
  handleDeleteSavedMeal,
  handleGetFoodLog,
  handleGetSavedMeals,
  handleHealthConnectSync,
  handleRetryFailedSync,
  handleSyncAck,
  handleUpdateTargetOverrides,
  handleUpsertFoodLogEntry,
  handleUpsertSavedMeal,
} from "./sync";

function getRefererHost(request: Request): string | null {
  const raw = request.headers.get("Referer")?.trim();
  if (!raw) return null;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

const handler: ExportedHandler<Env> = {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // Landing, Support & Privacy Policy pages
      if (path === "/" && request.method === "GET") {
        logInfo("web_visit", { path: "/", refererHost: getRefererHost(request) });
        return renderLandingPage();
      }
      if (path === "/support" && request.method === "GET") {
        logInfo("support_click", { path: "/support", refererHost: getRefererHost(request) });
        return renderSupportPage(env);
      }
      if (path === "/privacy" && request.method === "GET") {
        return renderPrivacyPage();
      }
      if (path === "/MacroSync.apk" && (request.method === "GET" || request.method === "HEAD")) {
        if (request.method === "GET") {
          logInfo("apk_download", {
            path: "/MacroSync.apk",
            refererHost: getRefererHost(request),
          });
        }
        return new Response(null, {
          status: 302,
          headers: {
            Location: "https://github.com/oissa1/macro-sync/releases/latest/download/MacroSync.apk",
            "Cache-Control": "no-store",
          },
        });
      }

      // Health check
      if (path === "/health" && request.method === "GET") {
        return jsonResponse({ ok: true, service: "macro-sync-worker" });
      }

      const rateLimited = checkRateLimit(request, path);
      if (rateLimited) {
        return rateLimited;
      }

      // OAuth 2.1 Discovery (RFC 9728 & RFC 8414)
      if (
        path === "/.well-known/oauth-protected-resource" ||
        path === "/.well-known/oauth-protected-resource/mcp"
      ) {
        return handleProtectedResourceMetadata(request, env);
      }
      if (path === "/.well-known/oauth-authorization-server") {
        return handleAuthorizationServerMetadata(request, env);
      }
      if (path === "/.well-known/mcp/server-card.json") {
        return handleMcpServerCard(request, env);
      }

      // Google Sign-In & Mobile Auth Endpoints
      if (path === "/auth/google/login") {
        return await handleGoogleLogin(request, env);
      }
      if (path === "/auth/google/callback") {
        return await handleGoogleCallback(request, env);
      }
      if (path === "/auth/mobile/exchange") {
        return await handleMobileExchange(request, env);
      }
      if (path === "/auth/mobile/logout") {
        return await handleMobileLogout(request, env);
      }
      if (path === "/auth/logout") {
        return handleWebLogout(request);
      }

      // OAuth 2.1 Endpoints
      if (path === "/oauth/register") {
        return await handleRegisterClient(request, env);
      }
      if (path === "/oauth/authorize") {
        return await handleAuthorize(request, env);
      }
      if (path === "/oauth/token") {
        return await handleTokenEndpoint(request, env);
      }
      if (path === "/oauth/revoke") {
        return await handleRevokeToken(request, env);
      }

      // Stateless Streamable HTTP MCP Endpoint
      if (path === "/mcp") {
        return await handleMcpEndpoint(request, env);
      }

      // Android Companion App Sync & Import API
      if (path === "/api/sync/health-connect") {
        return await handleHealthConnectSync(request, env);
      }
      if (path === "/api/sync/ack") {
        return await handleSyncAck(request, env);
      }
      if (path === "/api/sync/retry-failed") {
        return await handleRetryFailedSync(request, env);
      }
      if (path === "/api/food-log") {
        return await handleGetFoodLog(request, env);
      }
      if (path === "/api/food-log/upsert") {
        return await handleUpsertFoodLogEntry(request, env);
      }
      if (path === "/api/saved-meals") {
        if (request.method === "POST" || request.method === "PUT") {
          return await handleUpsertSavedMeal(request, env);
        }
        return await handleGetSavedMeals(request, env);
      }
      if (path.startsWith("/api/saved-meals/")) {
        const mealId = path.slice("/api/saved-meals/".length);
        return await handleDeleteSavedMeal(request, env, mealId);
      }
      if (path === "/api/preferences/targets") {
        return await handleUpdateTargetOverrides(request, env);
      }
      if (path === "/api/import/macrofactor-xlsx") {
        return await handleMacroFactorImport(request, env);
      }
      if (path === "/api/status") {
        return await handleApiStatus(request, env);
      }

      return jsonResponse({ ok: false, error: "Not found." }, 404);
    } catch (err) {
      logError("unhandled_worker_error", {
        method: request.method,
        path,
        error: err instanceof Error ? err.message : String(err),
      });
      return jsonResponse({ ok: false, error: "Internal server error." }, 500);
    }
  },
};

export default handler;
