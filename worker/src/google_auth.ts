import {
  assertValidJwtSecret,
  pkceS256Challenge,
  randomBase64Url,
  randomHex,
  sha256Hex,
  signWebSessionJwt,
  timingSafeEqualStrings,
  verifyWebSessionJwt,
} from "./crypto";
import {
  BodyTooLargeError,
  corsPreflight,
  escapeHtml,
  getPublicBaseUrl,
  jsonResponse,
  readTextWithLimit,
} from "./http";
import { logInfo, logWarn } from "./log";
import { verifyDeviceBearer } from "./sync";
import type { WebSessionUser } from "./types";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

export const OAUTH_STATE_COOKIE = "ms_oauth_state";
export const SESSION_COOKIE = "ms_session";

const OAUTH_STATE_TTL_SECONDS = 10 * 60; // 10 minutes
const WEB_SESSION_TTL_SECONDS = 15 * 60; // 15 minutes
const MOBILE_CODE_TTL_SECONDS = 5 * 60; // 5 minutes
const MAX_MOBILE_BODY_BYTES = 16 * 1024;
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const ASCII_CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

interface GoogleOAuthStateRow {
  state: string;
  flow: string;
  next_url: string | null;
  code_challenge: string | null;
  device_name: string | null;
  created_at: string;
  expires_at: string;
}

interface MobileAuthCodeRow {
  code_hash: string;
  user_id: string;
  code_challenge: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
}

interface UserRow {
  id: string;
  google_sub: string;
  email: string;
  name: string | null;
  picture: string | null;
}

export function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.get("Cookie");
  if (!header) return {};
  const cookies: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

function buildCookie(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

function clearCookie(name: string): string {
  return `${name}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

/**
 * Allow ONLY relative `/oauth/authorize` paths to prevent open redirects.
 */
export function validateOAuthNext(nextUrl: string | null | undefined): string | null {
  if (!nextUrl || typeof nextUrl !== "string") return null;
  if (nextUrl.length > 4096) return null;
  if (
    ASCII_CONTROL_CHARS_RE.test(nextUrl) ||
    !nextUrl.startsWith("/") ||
    nextUrl.startsWith("//") ||
    nextUrl.includes("\\")
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(nextUrl, "https://placeholder.invalid");
  } catch {
    return null;
  }
  if (parsed.origin !== "https://placeholder.invalid") return null;
  if (parsed.pathname !== "/oauth/authorize") return null;
  return `${parsed.pathname}${parsed.search}`;
}

function parseEmailList(raw?: string): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isEmailAllowed(email: string, allowedEmailsRaw?: string): boolean {
  const allowlist = parseEmailList(allowedEmailsRaw);
  if (allowlist.length === 0) {
    return true;
  }
  return allowlist.includes(email.trim().toLowerCase());
}

/** Returns true only when the email is explicitly listed in FAST_SYNC_EMAILS. */
export function isFastSyncEmail(email: string, fastSyncEmailsRaw?: string): boolean {
  const list = parseEmailList(fastSyncEmailsRaw);
  if (list.length === 0) {
    return false;
  }
  return list.includes(email.trim().toLowerCase());
}

export async function getWebSession(
  request: Request,
  env: Env,
): Promise<WebSessionUser | null> {
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;

  const publicUrl = getPublicBaseUrl(request, env);
  let jwtSecret: string;
  try {
    jwtSecret = assertValidJwtSecret(env.JWT_SECRET);
  } catch {
    return null;
  }

  const verified = await verifyWebSessionJwt(token, jwtSecret, { issuer: publicUrl });
  if (!verified.ok) return null;
  if (verified.claims.purpose !== "web_session") return null;
  if (!isEmailAllowed(verified.claims.email, env.ALLOWED_EMAILS)) {
    logWarn("web_session_email_blocked", { userId: verified.claims.sub });
    return null;
  }

  return {
    userId: verified.claims.sub,
    email: verified.claims.email,
    name: verified.claims.name,
  };
}

function renderHtmlPage(
  title: string,
  message: string,
  status: number,
  extraSetCookies?: string[],
): Response {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — MacroSync</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      margin: 0; padding: 24px; background: #0f172a; color: #e2e8f0;
      display: flex; align-items: center; justify-content: center; min-height: 100vh;
    }
    .card {
      width: 100%; max-width: 440px; background: #1e293b; border: 1px solid #334155;
      border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.4);
    }
    h1 { margin: 0 0 10px; font-size: 20px; color: #f8fafc; }
    p { margin: 0; font-size: 14px; color: #cbd5e1; line-height: 1.5; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "X-Robots-Tag": "noindex",
  });
  if (extraSetCookies) {
    for (const c of extraSetCookies) {
      headers.append("Set-Cookie", c);
    }
  }
  return new Response(html, { status, headers });
}

function renderHtmlError(
  title: string,
  message: string,
  status: number,
  extraSetCookies?: string[],
): Response {
  return renderHtmlPage(title, message, status, extraSetCookies);
}

// ---------------------------------------------------------------------------
// GET /auth/google/login
// ---------------------------------------------------------------------------

export async function handleGoogleLogin(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse({ ok: false, error: "GET required." }, 405);
  }

  const clientId = (env.GOOGLE_CLIENT_ID ?? "").trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret) {
    return jsonResponse({ ok: false, error: "Google OAuth is not configured." }, 500);
  }

  const url = new URL(request.url);
  const flow = (url.searchParams.get("flow") ?? "web").trim().toLowerCase();
  if (flow !== "web" && flow !== "mobile") {
    return jsonResponse({ ok: false, error: "Invalid flow; must be 'web' or 'mobile'." }, 400);
  }

  let nextUrl: string | null = null;
  let codeChallenge: string | null = null;
  let deviceName: string | null = null;

  if (flow === "web") {
    nextUrl = validateOAuthNext(url.searchParams.get("next"));
  } else {
    const rawChallenge = (url.searchParams.get("code_challenge") ?? "").trim();
    if (!PKCE_CHALLENGE_RE.test(rawChallenge)) {
      return jsonResponse(
        {
          ok: false,
          error: "Missing or invalid code_challenge (expected PKCE S256 base64url, 43-128 chars).",
        },
        400,
      );
    }
    codeChallenge = rawChallenge;
    const rawDevice = (url.searchParams.get("device_name") ?? "").trim();
    deviceName = rawDevice ? rawDevice.slice(0, 120) : null;
  }

  const state = randomBase64Url(32);
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + OAUTH_STATE_TTL_SECONDS * 1000).toISOString();

  await env.DB.prepare(
    `INSERT INTO google_oauth_states
      (state, flow, next_url, code_challenge, device_name, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(state, flow, nextUrl, codeChallenge, deviceName, createdAt, expiresAt)
    .run();

  const publicUrl = getPublicBaseUrl(request, env);
  const googleUrl = new URL(GOOGLE_AUTH_URL);
  googleUrl.searchParams.set("client_id", clientId);
  googleUrl.searchParams.set("redirect_uri", `${publicUrl}/auth/google/callback`);
  googleUrl.searchParams.set("response_type", "code");
  googleUrl.searchParams.set("scope", "openid email profile");
  googleUrl.searchParams.set("prompt", "select_account");
  googleUrl.searchParams.set("state", state);

  const headers = new Headers({
    Location: googleUrl.toString(),
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex",
  });
  if (flow === "web") {
    headers.append("Set-Cookie", buildCookie(OAUTH_STATE_COOKIE, state, OAUTH_STATE_TTL_SECONDS));
  }

  return new Response(null, { status: 302, headers });
}

// ---------------------------------------------------------------------------
// GET /auth/google/callback
// ---------------------------------------------------------------------------

export async function handleGoogleCallback(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse({ ok: false, error: "GET required." }, 405);
  }

  const clientId = (env.GOOGLE_CLIENT_ID ?? "").trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret) {
    return renderHtmlError("Configuration Error", "Google OAuth is not configured.", 500);
  }

  const url = new URL(request.url);
  const googleErr = url.searchParams.get("error");
  if (googleErr) {
    return renderHtmlError(
      "Sign-In Cancelled",
      `Google sign-in did not complete (${googleErr}). You may close this window and try again.`,
      400,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  const code = (url.searchParams.get("code") ?? "").trim();
  const state = (url.searchParams.get("state") ?? "").trim();
  if (!code || !state) {
    return renderHtmlError("Invalid Request", "Missing authorization code or state.", 400, [
      clearCookie(OAUTH_STATE_COOKIE),
    ]);
  }

  // Atomically consume state from google_oauth_states
  const stateRow = await env.DB.prepare("SELECT * FROM google_oauth_states WHERE state = ?")
    .bind(state)
    .first<GoogleOAuthStateRow>();

  if (!stateRow) {
    return renderHtmlError("Invalid State", "Your sign-in session is invalid or has already been used.", 400, [
      clearCookie(OAUTH_STATE_COOKIE),
    ]);
  }

  const deleteRes = await env.DB.prepare("DELETE FROM google_oauth_states WHERE state = ?")
    .bind(state)
    .run();
  if ((deleteRes.meta.changes ?? 0) !== 1) {
    return renderHtmlError("Invalid State", "Your sign-in session has already been consumed.", 400, [
      clearCookie(OAUTH_STATE_COOKIE),
    ]);
  }

  const nowIso = new Date().toISOString();
  if (stateRow.expires_at <= nowIso) {
    return renderHtmlError("Session Expired", "Your sign-in session expired. Please try again.", 400, [
      clearCookie(OAUTH_STATE_COOKIE),
    ]);
  }

  if (stateRow.flow === "web") {
    const cookies = parseCookies(request);
    const cookieState = cookies[OAUTH_STATE_COOKIE] ?? "";
    const stateMatch = cookieState.length > 0 && (await timingSafeEqualStrings(cookieState, state));
    if (!stateMatch) {
      logWarn("google_oauth_state_cookie_mismatch", {});
      return renderHtmlError(
        "Invalid State",
        "State verification failed. Please start sign-in again.",
        400,
        [clearCookie(OAUTH_STATE_COOKIE)],
      );
    }
  }

  // Exchange authorization code with Google
  const publicUrl = getPublicBaseUrl(request, env);
  let tokenRes: Response;
  try {
    tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: `${publicUrl}/auth/google/callback`,
      }).toString(),
    });
  } catch {
    logWarn("google_token_exchange_network_error", {});
    return renderHtmlError(
      "Sign-In Failed",
      "Could not reach Google to complete sign-in. Please try again.",
      502,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  if (!tokenRes.ok) {
    logWarn("google_token_exchange_failed", { status: tokenRes.status });
    return renderHtmlError(
      "Sign-In Failed",
      "Could not exchange authorization code with Google. Please try again.",
      502,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  let tokenDataRaw: unknown;
  try {
    tokenDataRaw = await tokenRes.json();
  } catch {
    logWarn("google_token_exchange_invalid_json", {});
    return renderHtmlError(
      "Sign-In Failed",
      "Google returned an invalid token response. Please try again.",
      502,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  if (typeof tokenDataRaw !== "object" || tokenDataRaw === null || Array.isArray(tokenDataRaw)) {
    logWarn("google_token_exchange_invalid_payload", {});
    return renderHtmlError(
      "Sign-In Failed",
      "Google returned an unexpected token response. Please try again.",
      502,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  const tokenData = tokenDataRaw as { access_token?: unknown };
  const googleAccessToken =
    typeof tokenData.access_token === "string" ? tokenData.access_token : "";
  if (!googleAccessToken) {
    return renderHtmlError(
      "Sign-In Failed",
      "Google did not return an access token.",
      502,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  let userinfoRes: Response;
  try {
    userinfoRes = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${googleAccessToken}` },
    });
  } catch {
    logWarn("google_userinfo_network_error", {});
    return renderHtmlError(
      "Sign-In Failed",
      "Could not reach Google to retrieve your profile. Please try again.",
      502,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  if (!userinfoRes.ok) {
    logWarn("google_userinfo_failed", { status: userinfoRes.status });
    return renderHtmlError(
      "Sign-In Failed",
      "Could not retrieve your Google profile. Please try again.",
      502,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  let userinfoRaw: unknown;
  try {
    userinfoRaw = await userinfoRes.json();
  } catch {
    logWarn("google_userinfo_invalid_json", {});
    return renderHtmlError(
      "Sign-In Failed",
      "Google returned an invalid profile response. Please try again.",
      502,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  if (typeof userinfoRaw !== "object" || userinfoRaw === null || Array.isArray(userinfoRaw)) {
    logWarn("google_userinfo_invalid_payload", {});
    return renderHtmlError(
      "Sign-In Failed",
      "Google returned an unexpected profile response. Please try again.",
      502,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  const userinfo = userinfoRaw as {
    sub?: unknown;
    email?: unknown;
    email_verified?: unknown;
    name?: unknown;
    picture?: unknown;
  };

  const googleSub = typeof userinfo.sub === "string" ? userinfo.sub.trim() : "";
  const email = typeof userinfo.email === "string" ? userinfo.email.trim() : "";
  const emailVerified = userinfo.email_verified === true;
  const name = typeof userinfo.name === "string" ? userinfo.name.trim() : "";
  const picture = typeof userinfo.picture === "string" ? userinfo.picture.trim() : "";

  if (!googleSub || !email || !emailVerified) {
    return renderHtmlError(
      "Unverified Account",
      "A verified Google email address is required to sign in.",
      403,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  if (!isEmailAllowed(email, env.ALLOWED_EMAILS)) {
    logWarn("google_signin_email_blocked", { email });
    return renderHtmlError(
      "Access Denied",
      `The account ${email} is not authorized to access this MacroSync server.`,
      403,
      [clearCookie(OAUTH_STATE_COOKIE)],
    );
  }

  // Upsert user in D1 (race-safe via ON CONFLICT(google_sub))
  const candidateId = `usr_${randomHex(16)}`;
  await env.DB.prepare(
    `INSERT INTO users (id, google_sub, email, name, picture, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(google_sub) DO UPDATE SET
      email = excluded.email,
      name = excluded.name,
      picture = excluded.picture,
      updated_at = excluded.updated_at`,
  )
    .bind(candidateId, googleSub, email, name || null, picture || null, nowIso, nowIso)
    .run();

  const user = await env.DB.prepare(
    "SELECT id, google_sub, email, name, picture FROM users WHERE google_sub = ?",
  )
    .bind(googleSub)
    .first<UserRow>();

  if (!user) {
    return renderHtmlError("Server Error", "Could not load user account.", 500, [
      clearCookie(OAUTH_STATE_COOKIE),
    ]);
  }

  logInfo("google_signin_success", { userId: user.id, flow: stateRow.flow });

  if (stateRow.flow === "mobile") {
    if (!stateRow.code_challenge) {
      return renderHtmlError("Invalid State", "Missing mobile PKCE challenge.", 400);
    }
    const mobileCode = randomBase64Url(32);
    const codeHash = await sha256Hex(mobileCode);
    const codeExpiresAt = new Date(Date.now() + MOBILE_CODE_TTL_SECONDS * 1000).toISOString();

    await env.DB.prepare(
      `INSERT INTO mobile_auth_codes
        (code_hash, user_id, code_challenge, created_at, expires_at, used_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
    )
      .bind(codeHash, user.id, stateRow.code_challenge, nowIso, codeExpiresAt)
      .run();

    const appCallback =
      `macrosync://auth/callback?code=${encodeURIComponent(mobileCode)}` +
      `&email=${encodeURIComponent(user.email)}` +
      `&name=${encodeURIComponent(user.name ?? "")}`;

    return new Response(null, {
      status: 302,
      headers: {
        Location: appCallback,
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      },
    });
  }

  // Web flow: mint short-lived HS256 session JWT & set ms_session cookie
  const jwtSecret = assertValidJwtSecret(env.JWT_SECRET);
  const nowSec = Math.floor(Date.now() / 1000);
  const sessionJwt = await signWebSessionJwt(
    {
      iss: publicUrl,
      sub: user.id,
      email: user.email,
      name: user.name ?? "",
      purpose: "web_session",
      iat: nowSec,
      exp: nowSec + WEB_SESSION_TTL_SECONDS,
      jti: randomHex(16),
    },
    jwtSecret,
  );

  const safeNext = validateOAuthNext(stateRow.next_url);
  const sessionCookie = buildCookie(SESSION_COOKIE, sessionJwt, WEB_SESSION_TTL_SECONDS);
  const clearStateCookie = clearCookie(OAUTH_STATE_COOKIE);

  if (!safeNext) {
    const displayUser = user.name ? `${user.name} (${user.email})` : user.email;
    return renderHtmlPage(
      "Signed In",
      `You are signed in to MacroSync as ${displayUser}. You can close this tab or continue authorizing your client.`,
      200,
      [sessionCookie, clearStateCookie],
    );
  }

  const headers = new Headers({
    Location: safeNext,
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex",
  });
  headers.append("Set-Cookie", sessionCookie);
  headers.append("Set-Cookie", clearStateCookie);

  return new Response(null, { status: 302, headers });
}

// ---------------------------------------------------------------------------
// POST /auth/mobile/exchange
// ---------------------------------------------------------------------------

export async function handleMobileExchange(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "POST required." }, 405);
  }

  let rawText: string;
  try {
    rawText = await readTextWithLimit(request, MAX_MOBILE_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonResponse({ ok: false, error: "Request body too large." }, 413);
    }
    throw err;
  }

  let body: { code?: unknown; codeVerifier?: unknown; deviceName?: unknown };
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "Expected JSON object." }, 400);
    }
    body = parsed as { code?: unknown; codeVerifier?: unknown; deviceName?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  const code = typeof body.code === "string" ? body.code.trim() : "";
  const codeVerifier = typeof body.codeVerifier === "string" ? body.codeVerifier.trim() : "";
  const deviceName =
    typeof body.deviceName === "string" && body.deviceName.trim()
      ? body.deviceName.trim().slice(0, 120)
      : null;

  if (!code || !codeVerifier) {
    return jsonResponse({ ok: false, error: "code and codeVerifier are required." }, 400);
  }

  const codeHash = await sha256Hex(code);
  const codeRow = await env.DB.prepare("SELECT * FROM mobile_auth_codes WHERE code_hash = ?")
    .bind(codeHash)
    .first<MobileAuthCodeRow>();

  const nowIso = new Date().toISOString();
  if (!codeRow || codeRow.used_at !== null || codeRow.expires_at <= nowIso) {
    return jsonResponse({ ok: false, error: "Invalid or expired authorization code." }, 400);
  }

  const computedChallenge = await pkceS256Challenge(codeVerifier);
  const pkceOk = await timingSafeEqualStrings(computedChallenge, codeRow.code_challenge);
  if (!pkceOk) {
    logWarn("mobile_exchange_pkce_failed", { userId: codeRow.user_id });
    return jsonResponse({ ok: false, error: "PKCE verification failed." }, 400);
  }

  // Atomically mark mobile code used (single-use)
  const markRes = await env.DB.prepare(
    "UPDATE mobile_auth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL",
  )
    .bind(nowIso, codeHash)
    .run();
  if ((markRes.meta.changes ?? 0) !== 1) {
    return jsonResponse({ ok: false, error: "Authorization code has already been used." }, 400);
  }

  const user = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
    .bind(codeRow.user_id)
    .first<Pick<UserRow, "id" | "email" | "name">>();
  if (!user) {
    return jsonResponse({ ok: false, error: "User not found." }, 404);
  }

  const deviceToken = `msd_${randomBase64Url(32)}`;
  const tokenHash = await sha256Hex(deviceToken);

  await env.DB.prepare(
    `INSERT INTO device_tokens (token_hash, user_id, device_name, created_at, last_used_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, NULL)`,
  )
    .bind(tokenHash, user.id, deviceName, nowIso, nowIso)
    .run();

  logInfo("mobile_device_token_issued", { userId: user.id });

  return jsonResponse({
    ok: true,
    token: deviceToken,
    user: {
      id: user.id,
      email: user.email,
      name: user.name ?? "",
    },
  });
}

// ---------------------------------------------------------------------------
// POST /auth/mobile/logout
// ---------------------------------------------------------------------------

export async function handleMobileLogout(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "POST required." }, 405);
  }

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) {
    return authRes.response;
  }

  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    "UPDATE device_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
  )
    .bind(nowIso, authRes.auth.tokenHash)
    .run();

  logInfo("mobile_device_token_revoked", { userId: authRes.auth.userId });
  return jsonResponse({ ok: true });
}

// ---------------------------------------------------------------------------
// GET /auth/logout
// ---------------------------------------------------------------------------

export function handleWebLogout(request: Request): Response {
  if (request.method !== "GET" && request.method !== "POST") {
    return jsonResponse({ ok: false, error: "GET required." }, 405);
  }

  const url = new URL(request.url);
  const safeNext = validateOAuthNext(url.searchParams.get("next"));
  const redirectTarget = safeNext
    ? `/auth/google/login?next=${encodeURIComponent(safeNext)}`
    : "/auth/google/login";

  const headers = new Headers({
    Location: redirectTarget,
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex",
  });
  headers.append("Set-Cookie", clearCookie(SESSION_COOKIE));
  headers.append("Set-Cookie", clearCookie(OAUTH_STATE_COOKIE));

  return new Response(null, { status: 302, headers });
}
