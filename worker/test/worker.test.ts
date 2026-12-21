import { afterEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import {
  pkceS256Challenge,
  randomBase64Url,
  sha256Hex,
  signHs256Jwt,
  verifyHs256Jwt,
} from "../src/crypto";
import {
  buildNormalizedFoodKey,
  matchesFuzzyText,
  normalizeSearchText,
  stemToken,
} from "../src/food_search";
import { getWebSession, validateOAuthNext } from "../src/google_auth";
import { parseMacroFactorWorkbook } from "../src/import_xlsx";
import worker from "../src/index";
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_ROTATION_GRACE_SECONDS } from "../src/oauth";
import { resetRateLimitStoreForTests } from "../src/rate_limit";
import { buildRecordedIsoTimestamp } from "../src/time";
import { createMockExecutionContext, createTestEnv } from "./d1_sqlite_helper";

const BASE_URL = "https://macro-sync.example.workers.dev";

interface TestGoogleProfile {
  sub: string;
  email: string;
  name: string;
  email_verified?: boolean;
  picture?: string;
}

const DEFAULT_USER: TestGoogleProfile = {
  sub: "google-sub-alice-001",
  email: "alice@example.com",
  name: "Alice Example",
  email_verified: true,
};

const SECOND_USER: TestGoogleProfile = {
  sub: "google-sub-bob-002",
  email: "bob@example.com",
  name: "Bob Example",
  email_verified: true,
};

afterEach(() => {
  vi.restoreAllMocks();
});

async function invoke(env: Env, path: string, init?: RequestInit): Promise<Response> {
  const req = new Request(`${BASE_URL}${path}`, init);
  return worker.fetch!(req, env, createMockExecutionContext());
}

function getSetCookies(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  const list =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : res.headers.get("Set-Cookie")
        ? [res.headers.get("Set-Cookie")!]
        : [];
  for (const raw of list) {
    const first = raw.split(";")[0] ?? "";
    const idx = first.indexOf("=");
    if (idx > 0) {
      out[first.slice(0, idx).trim()] = decodeURIComponent(first.slice(idx + 1).trim());
    }
  }
  return out;
}

function mockGoogleOAuthEndpoints(profile: TestGoogleProfile) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(
        JSON.stringify({
          access_token: `mock-google-access-token-${profile.sub}`,
          token_type: "Bearer",
          expires_in: 3600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === "https://www.googleapis.com/oauth2/v3/userinfo") {
      return new Response(
        JSON.stringify({
          sub: profile.sub,
          email: profile.email,
          name: profile.name,
          email_verified: profile.email_verified ?? true,
          picture: profile.picture ?? "https://example.com/avatar.png",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    throw new Error(`Unexpected external fetch in test: ${url}`);
  });
}

async function signInWebUser(
  env: Env,
  profile: TestGoogleProfile = DEFAULT_USER,
  nextPath?: string,
): Promise<{ sessionToken: string; location: string; callbackResponse: Response }> {
  const fetchSpy = mockGoogleOAuthEndpoints(profile);
  try {
    const loginPath = nextPath
      ? `/auth/google/login?next=${encodeURIComponent(nextPath)}`
      : "/auth/google/login";
    const loginRes = await invoke(env, loginPath, { method: "GET" });
    expect(loginRes.status).toBe(302);
    const googleRedirect = new URL(loginRes.headers.get("Location")!);
    expect(googleRedirect.origin).toBe("https://accounts.google.com");
    const state = googleRedirect.searchParams.get("state")!;
    expect(state).toBeTruthy();

    const loginCookies = getSetCookies(loginRes);
    expect(loginCookies.ms_oauth_state).toBe(state);

    const cbRes = await invoke(
      env,
      `/auth/google/callback?code=fake-google-code&state=${encodeURIComponent(state)}`,
      {
        method: "GET",
        headers: { Cookie: `ms_oauth_state=${encodeURIComponent(state)}` },
      },
    );
    const cbCookies = getSetCookies(cbRes);
    return {
      sessionToken: cbCookies.ms_session ?? "",
      location: cbRes.headers.get("Location") ?? "",
      callbackResponse: cbRes,
    };
  } finally {
    fetchSpy.mockRestore();
  }
}

async function signInMobileUser(
  env: Env,
  profile: TestGoogleProfile = DEFAULT_USER,
  deviceName = "Pixel 9 Pro",
): Promise<{
  deviceToken: string;
  user: { id: string; email: string; name: string };
  mobileCode: string;
  codeVerifier: string;
}> {
  const fetchSpy = mockGoogleOAuthEndpoints(profile);
  try {
    const codeVerifier = randomBase64Url(32);
    const codeChallenge = await pkceS256Challenge(codeVerifier);

    const loginRes = await invoke(
      env,
      `/auth/google/login?flow=mobile&code_challenge=${encodeURIComponent(codeChallenge)}&device_name=${encodeURIComponent(deviceName)}`,
      { method: "GET" },
    );
    expect(loginRes.status).toBe(302);
    const googleRedirect = new URL(loginRes.headers.get("Location")!);
    const state = googleRedirect.searchParams.get("state")!;
    expect(state).toBeTruthy();

    const cbRes = await invoke(
      env,
      `/auth/google/callback?code=fake-google-code&state=${encodeURIComponent(state)}`,
      { method: "GET" },
    );
    expect(cbRes.status).toBe(302);
    const appLocation = cbRes.headers.get("Location")!;
    expect(appLocation.startsWith("macrosync://auth/callback?")).toBe(true);
    const parsedApp = new URL(appLocation);
    const mobileCode = parsedApp.searchParams.get("code")!;
    expect(mobileCode).toBeTruthy();
    expect(parsedApp.searchParams.get("email")).toBe(profile.email);
    expect(parsedApp.searchParams.get("name")).toBe(profile.name);

    const exchangeRes = await invoke(env, "/auth/mobile/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: mobileCode, codeVerifier, deviceName }),
    });
    expect(exchangeRes.status).toBe(200);
    const exchangeJson = (await exchangeRes.json()) as {
      ok: boolean;
      token: string;
      user: { id: string; email: string; name: string };
    };
    expect(exchangeJson.ok).toBe(true);
    expect(exchangeJson.token.startsWith("msd_")).toBe(true);
    expect(exchangeJson.user.email).toBe(profile.email);

    return {
      deviceToken: exchangeJson.token,
      user: exchangeJson.user,
      mobileCode,
      codeVerifier,
    };
  } finally {
    fetchSpy.mockRestore();
  }
}

async function performOAuthFlow(
  env: Env,
  scope = "macros:read macros:write",
  profile: TestGoogleProfile = DEFAULT_USER,
): Promise<{
  clientId: string;
  accessToken: string;
  refreshToken: string;
  sessionToken: string;
}> {
  // 1. Dynamic Client Registration
  const regRes = await invoke(env, "/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Gemini Test Client",
      redirect_uris: ["https://gemini.google.com/oauth/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "none",
      scope,
    }),
  });
  expect(regRes.status).toBe(201);
  const regJson = (await regRes.json()) as { client_id: string };
  const clientId = regJson.client_id;
  expect(clientId.startsWith("msc_")).toBe(true);

  // 2. GET /oauth/authorize without session -> redirects to /auth/google/login?next=...
  const verifier = randomBase64Url(32);
  const challenge = await pkceS256Challenge(verifier);
  const authUrl =
    `/oauth/authorize?client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent("https://gemini.google.com/oauth/callback")}` +
    `&response_type=code&code_challenge=${encodeURIComponent(challenge)}` +
    `&code_challenge_method=S256&scope=${encodeURIComponent(scope)}&state=xyz123`;

  const unauthRes = await invoke(env, authUrl, { method: "GET" });
  expect(unauthRes.status).toBe(302);
  const loginRedirect = unauthRes.headers.get("Location")!;
  expect(loginRedirect.startsWith("/auth/google/login?next=")).toBe(true);

  // 3. Complete Google Web Sign-In -> obtain ms_session cookie
  const { sessionToken, location, callbackResponse } = await signInWebUser(env, profile, authUrl);
  expect(callbackResponse.status).toBe(302);
  expect(location).toBe(authUrl);
  expect(sessionToken).toBeTruthy();

  // 4. GET /oauth/authorize with ms_session cookie -> consent page
  const getAuthRes = await invoke(env, authUrl, {
    method: "GET",
    headers: { Cookie: `ms_session=${encodeURIComponent(sessionToken)}` },
  });
  expect(getAuthRes.status).toBe(200);
  const html = await getAuthRes.text();
  expect(html).toContain("Authorize MacroSync");
  expect(html).toContain(`Signed in as ${profile.name} (${profile.email})`);
  expect(html).toContain("Switch Google account");
  expect(html).toContain("Trusted host: gemini.google.com");
  expect(html).not.toContain('name="passphrase"');

  const csrfMatch = /name="csrf_token"\s+value="([^"]+)"/.exec(html);
  expect(csrfMatch).not.toBeNull();
  const csrfToken = csrfMatch![1]!;

  // 5. POST /oauth/authorize with ms_session cookie + CSRF token
  const form = new URLSearchParams();
  form.set("csrf_token", csrfToken);
  form.set("decision", "approve");
  for (const s of scope.split(" ")) {
    form.append("scopes", s);
  }

  const postAuthRes = await invoke(env, "/oauth/authorize", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `ms_session=${encodeURIComponent(sessionToken)}`,
    },
    body: form.toString(),
  });
  expect(postAuthRes.status).toBe(302);
  const redirectLocation = postAuthRes.headers.get("Location");
  expect(redirectLocation).toBeTruthy();
  const redirectUrl = new URL(redirectLocation!);
  expect(redirectUrl.searchParams.get("state")).toBe("xyz123");
  const code = redirectUrl.searchParams.get("code");
  expect(code).toBeTruthy();

  // 6. POST /oauth/token (authorization_code)
  const tokenBody = new URLSearchParams({
    grant_type: "authorization_code",
    code: code!,
    client_id: clientId,
    redirect_uri: "https://gemini.google.com/oauth/callback",
    code_verifier: verifier,
  });
  const tokenRes = await invoke(env, "/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenBody.toString(),
  });
  expect(tokenRes.status).toBe(200);
  const tokenJson = (await tokenRes.json()) as {
    access_token: string;
    refresh_token: string;
    token_type: string;
    scope: string;
  };
  expect(tokenJson.token_type).toBe("Bearer");
  expect(tokenJson.access_token).toBeTruthy();
  expect(tokenJson.refresh_token.startsWith("msr_")).toBe(true);

  return {
    clientId,
    accessToken: tokenJson.access_token,
    refreshToken: tokenJson.refresh_token,
    sessionToken,
  };
}

describe("Google Sign-In (Web & Mobile PKCE) + Allowlist", () => {
  it("validates OAuth next URLs strictly to prevent open redirects", () => {
    expect(validateOAuthNext("/oauth/authorize?client_id=abc")).toBe("/oauth/authorize?client_id=abc");
    expect(validateOAuthNext("/oauth/authorize?client_id=abc#frag")).toBe("/oauth/authorize?client_id=abc");
    expect(validateOAuthNext("https://evil.com/oauth/authorize")).toBeNull();
    expect(validateOAuthNext("//evil.com/oauth/authorize")).toBeNull();
    expect(validateOAuthNext("/\\evil.com/oauth/authorize")).toBeNull();
    expect(validateOAuthNext("/other/path")).toBeNull();
    expect(validateOAuthNext("/oauth/authorize\r\nSet-Cookie: x=1")).toBeNull();
    expect(validateOAuthNext("/oauth/authorize?a=\x00")).toBeNull();
    expect(validateOAuthNext("/oauth/authorize?a=\t1")).toBeNull();
    expect(validateOAuthNext("/oauth/authorize?a=\x7f")).toBeNull();
  });

  it("completes mobile PKCE S256 login, rejects wrong verifier & replay, and revokes token on logout", async () => {
    const env = createTestEnv();

    // Missing or malformed code_challenge is rejected
    const badLogin = await invoke(env, "/auth/google/login?flow=mobile&code_challenge=too-short");
    expect(badLogin.status).toBe(400);

    // Complete mobile Google OAuth -> macrosync://auth/callback?code=...
    const codeVerifier = randomBase64Url(32);
    const codeChallenge = await pkceS256Challenge(codeVerifier);
    const fetchSpy = mockGoogleOAuthEndpoints(DEFAULT_USER);

    const loginRes = await invoke(
      env,
      `/auth/google/login?flow=mobile&code_challenge=${encodeURIComponent(codeChallenge)}&device_name=Pixel`,
    );
    expect(loginRes.status).toBe(302);
    const state = new URL(loginRes.headers.get("Location")!).searchParams.get("state")!;

    const cbRes = await invoke(env, `/auth/google/callback?code=g-code&state=${encodeURIComponent(state)}`);
    expect(cbRes.status).toBe(302);
    const deepLink = new URL(cbRes.headers.get("Location")!);
    expect(deepLink.protocol).toBe("macrosync:");
    const mobileCode = deepLink.searchParams.get("code")!;
    fetchSpy.mockRestore();

    // Wrong PKCE verifier must fail
    const badVerifierRes = await invoke(env, "/auth/mobile/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: mobileCode, codeVerifier: randomBase64Url(32) }),
    });
    expect(badVerifierRes.status).toBe(400);

    // Valid PKCE verifier succeeds and mints msd_ device token
    const goodExchange = await invoke(env, "/auth/mobile/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: mobileCode, codeVerifier, deviceName: "Pixel 9" }),
    });
    expect(goodExchange.status).toBe(200);
    const { token: deviceToken, user } = (await goodExchange.json()) as {
      ok: boolean;
      token: string;
      user: { id: string; email: string; name: string };
    };
    expect(deviceToken.startsWith("msd_")).toBe(true);
    expect(user.id.startsWith("usr_")).toBe(true);
    expect(user.email).toBe(DEFAULT_USER.email);

    // Replay of the same mobile code must fail (single-use)
    const replayRes = await invoke(env, "/auth/mobile/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: mobileCode, codeVerifier }),
    });
    expect(replayRes.status).toBe(400);

    // Device token works on /api/status and includes user { email, name }
    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      ok: boolean;
      user: { email: string; name: string };
    };
    expect(statusJson.ok).toBe(true);
    expect(statusJson.user).toEqual({ email: DEFAULT_USER.email, name: DEFAULT_USER.name });

    // POST /auth/mobile/logout revokes the device token
    const logoutRes = await invoke(env, "/auth/mobile/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(logoutRes.status).toBe(200);

    // Revoked token gets 401 on subsequent API calls
    const statusAfterLogout = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(statusAfterLogout.status).toBe(401);

    const syncAfterLogout = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    expect(syncAfterLogout.status).toBe(401);
  });

  it("enforces ALLOWED_EMAILS allowlist (case-insensitive) on login, active device tokens, and web sessions", async () => {
    const env = createTestEnv({ ALLOWED_EMAILS: "  ALICE@example.com , charlie@example.com " });

    // Allowed user (case-insensitive) without next URL gets 200 HTML confirmation page + ms_session cookie
    const allowed = await signInWebUser(env, DEFAULT_USER);
    expect(allowed.callbackResponse.status).toBe(200);
    expect(allowed.callbackResponse.headers.get("Content-Type")).toContain("text/html");
    expect(allowed.sessionToken).toBeTruthy();
    const allowedSetCookies = allowed.callbackResponse.headers.getSetCookie();
    expect(
      allowedSetCookies.some((c) => c.startsWith("ms_oauth_state=;") && c.includes("Max-Age=0")),
    ).toBe(true);
    const allowedBody = await allowed.callbackResponse.text();
    expect(allowedBody).toContain("Signed In");
    expect(allowedBody).toContain(DEFAULT_USER.email);

    // Blocked user gets 403 HTML
    const blocked = await signInWebUser(env, SECOND_USER);
    expect(blocked.callbackResponse.status).toBe(403);
    expect(blocked.callbackResponse.headers.get("Content-Type")).toContain("text/html");
    expect(blocked.sessionToken).toBe("");
    const body = await blocked.callbackResponse.text();
    expect(body).toContain("Access Denied");

    // Issue a mobile device token for Alice while she is allowed
    const aliceMobile = await signInMobileUser(env, DEFAULT_USER);
    const okStatus = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${aliceMobile.deviceToken}` },
    });
    expect(okStatus.status).toBe(200);

    // Remove Alice from ALLOWED_EMAILS: her existing device token must now get 403
    const restrictedEnv = { ...env, ALLOWED_EMAILS: "charlie@example.com" };
    const blockedStatus = await invoke(restrictedEnv, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${aliceMobile.deviceToken}` },
    });
    expect(blockedStatus.status).toBe(403);

    // And her existing web session cookie is accepted under env, but rejected (null) under restrictedEnv
    const sessionReq = new Request(`${BASE_URL}/oauth/authorize`, {
      method: "GET",
      headers: { Cookie: `ms_session=${encodeURIComponent(allowed.sessionToken)}` },
    });
    expect((await getWebSession(sessionReq, env))?.email).toBe(DEFAULT_USER.email);
    expect(await getWebSession(sessionReq, restrictedEnv)).toBeNull();
  });

  it("returns 502 HTML when Google token or userinfo endpoints fail with network/non-JSON/null-JSON errors", async () => {
    const env = createTestEnv();

    async function startWebLogin(): Promise<string> {
      const loginRes = await invoke(env, "/auth/google/login", { method: "GET" });
      expect(loginRes.status).toBe(302);
      return new URL(loginRes.headers.get("Location")!).searchParams.get("state")!;
    }

    // 1. Network error on token exchange
    {
      const state = await startWebLogin();
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("network down"));
      const cbRes = await invoke(
        env,
        `/auth/google/callback?code=fake&state=${encodeURIComponent(state)}`,
        { method: "GET", headers: { Cookie: `ms_oauth_state=${encodeURIComponent(state)}` } },
      );
      fetchSpy.mockRestore();
      expect(cbRes.status).toBe(502);
      expect(cbRes.headers.get("Content-Type")).toContain("text/html");
      expect(await cbRes.text()).toContain("Sign-In Failed");
    }

    // 2. Non-JSON response on token exchange
    {
      const state = await startWebLogin();
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response("<html>502 Bad Gateway</html>", { status: 200 }));
      const cbRes = await invoke(
        env,
        `/auth/google/callback?code=fake&state=${encodeURIComponent(state)}`,
        { method: "GET", headers: { Cookie: `ms_oauth_state=${encodeURIComponent(state)}` } },
      );
      fetchSpy.mockRestore();
      expect(cbRes.status).toBe(502);
      expect(cbRes.headers.get("Content-Type")).toContain("text/html");
      expect(await cbRes.text()).toContain("Sign-In Failed");
    }

    // 3. Null JSON payload on userinfo endpoint
    {
      const state = await startWebLogin();
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ access_token: "tok-123" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        )
        .mockResolvedValueOnce(
          new Response("null", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      const cbRes = await invoke(
        env,
        `/auth/google/callback?code=fake&state=${encodeURIComponent(state)}`,
        { method: "GET", headers: { Cookie: `ms_oauth_state=${encodeURIComponent(state)}` } },
      );
      fetchSpy.mockRestore();
      expect(cbRes.status).toBe(502);
      expect(cbRes.headers.get("Content-Type")).toContain("text/html");
      expect(await cbRes.text()).toContain("Sign-In Failed");
    }
  });

  it("clears ms_session cookie on GET /auth/logout and redirects to /auth/google/login", async () => {
    const env = createTestEnv();
    const res = await invoke(
      env,
      `/auth/logout?next=${encodeURIComponent("/oauth/authorize?client_id=abc")}`,
      { method: "GET" },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `/auth/google/login?next=${encodeURIComponent("/oauth/authorize?client_id=abc")}`,
    );
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith("ms_session=;") && c.includes("Max-Age=0"))).toBe(true);
  });
});

describe("OAuth 2.1 Discovery, PKCE & Refresh Token Rotation", () => {
  async function exchangeRefreshToken(env: Env, clientId: string, refreshToken: string) {
    return invoke(env, "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
      }).toString(),
    });
  }

  it("serves RFC 9728 and RFC 8414 discovery metadata", async () => {
    const env = createTestEnv();

    const prm1 = await invoke(env, "/.well-known/oauth-protected-resource");
    expect(prm1.status).toBe(200);
    const prm1Json = (await prm1.json()) as Record<string, unknown>;
    expect(prm1Json.resource).toBe(`${BASE_URL}/mcp`);
    expect(prm1Json.authorization_servers).toEqual([BASE_URL]);
    expect(prm1Json.scopes_supported).toEqual(["macros:read", "macros:write"]);

    const prm2 = await invoke(env, "/.well-known/oauth-protected-resource/mcp");
    expect(prm2.status).toBe(200);
    expect(await prm2.json()).toEqual(prm1Json);

    const asm = await invoke(env, "/.well-known/oauth-authorization-server");
    expect(asm.status).toBe(200);
    const asmJson = (await asm.json()) as Record<string, unknown>;
    expect(asmJson.issuer).toBe(BASE_URL);
    expect(asmJson.authorization_endpoint).toBe(`${BASE_URL}/oauth/authorize`);
    expect(asmJson.token_endpoint).toBe(`${BASE_URL}/oauth/token`);
    expect(asmJson.registration_endpoint).toBe(`${BASE_URL}/oauth/register`);
    expect(asmJson.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("completes PKCE S256 flow, issues 6h access tokens, and allows grace recovery while successor is unused", async () => {
    const env = createTestEnv();
    const { clientId, refreshToken: pair1 } = await performOAuthFlow(env);

    // Rotate pair1 -> pair2
    const refreshRes1 = await exchangeRefreshToken(env, clientId, pair1);
    expect(refreshRes1.status).toBe(200);
    const pair2 = (await refreshRes1.json()) as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };
    expect(pair2.refresh_token).not.toBe(pair1);
    expect(pair2.expires_in).toBe(ACCESS_TOKEN_TTL_SECONDS);
    expect(pair2.expires_in).toBe(21600);

    // Retry pair1 within 5-minute grace window while pair2 is unused -> succeeds with pair3
    const retryRes = await exchangeRefreshToken(env, clientId, pair1);
    expect(retryRes.status).toBe(200);
    const pair3 = (await retryRes.json()) as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };
    expect(pair3.refresh_token).not.toBe(pair1);
    expect(pair3.refresh_token).not.toBe(pair2.refresh_token);
    expect(pair3.expires_in).toBe(21600);

    // Advance pair3 -> pair4 (revokes unused sibling pair2 with replaced_by_hash left NULL)
    const advanceRes = await exchangeRefreshToken(env, clientId, pair3.refresh_token);
    expect(advanceRes.status).toBe(200);
    const pair4 = (await advanceRes.json()) as { refresh_token: string };

    // Replaying pair1 after pair2 was revoked -> must fail AND revoke pair4
    const replayPair1 = await exchangeRefreshToken(env, clientId, pair1);
    expect(replayPair1.status).toBe(400);

    const pair4AfterReplay1 = await exchangeRefreshToken(env, clientId, pair4.refresh_token);
    expect(pair4AfterReplay1.status).toBe(400);

    // Verify replaying revoked unused sibling pair2 also fails AND revokes pair4
    const flow2 = await performOAuthFlow(env);
    const p2 = ((await (await exchangeRefreshToken(env, flow2.clientId, flow2.refreshToken)).json()) as {
      refresh_token: string;
    }).refresh_token;
    const p3 = ((await (await exchangeRefreshToken(env, flow2.clientId, flow2.refreshToken)).json()) as {
      refresh_token: string;
    }).refresh_token;
    const p4 = ((await (await exchangeRefreshToken(env, flow2.clientId, p3)).json()) as {
      refresh_token: string;
    }).refresh_token;

    const replayPair2 = await exchangeRefreshToken(env, flow2.clientId, p2);
    expect(replayPair2.status).toBe(400);

    const p4AfterReplay2 = await exchangeRefreshToken(env, flow2.clientId, p4);
    expect(p4AfterReplay2.status).toBe(400);
  });

  it("handles concurrent race recovery when original successor advances and revokes unused grace sibling", async () => {
    const env = createTestEnv();
    const { clientId, refreshToken: pair1 } = await performOAuthFlow(env);

    // pair1 -> pair2
    const pair2Res = await exchangeRefreshToken(env, clientId, pair1);
    expect(pair2Res.status).toBe(200);
    const pair2 = (await pair2Res.json()) as { refresh_token: string };

    // retry pair1 -> pair3
    const pair3Res = await exchangeRefreshToken(env, clientId, pair1);
    expect(pair3Res.status).toBe(200);
    const pair3 = (await pair3Res.json()) as { refresh_token: string };

    // original successor advances: pair2 -> pair4 (revokes unused pair3)
    const pair4Res = await exchangeRefreshToken(env, clientId, pair2.refresh_token);
    expect(pair4Res.status).toBe(200);
    const pair4 = (await pair4Res.json()) as { refresh_token: string };

    // replaying revoked unused pair3 -> returns 400 and revokes pair4
    const replayPair3 = await exchangeRefreshToken(env, clientId, pair3.refresh_token);
    expect(replayPair3.status).toBe(400);

    const pair4AfterReplay = await exchangeRefreshToken(env, clientId, pair4.refresh_token);
    expect(pair4AfterReplay.status).toBe(400);
  });

  it("revokes token family when refresh token is reused after the grace window expires", async () => {
    const env = createTestEnv();
    const { clientId, refreshToken: pair1 } = await performOAuthFlow(env);

    const refreshRes1 = await exchangeRefreshToken(env, clientId, pair1);
    expect(refreshRes1.status).toBe(200);
    const pair2 = (await refreshRes1.json()) as { refresh_token: string };

    // Backdate pair1.revoked_at past REFRESH_ROTATION_GRACE_SECONDS
    const expiredIso = new Date(
      Date.now() - (REFRESH_ROTATION_GRACE_SECONDS + 5) * 1000,
    ).toISOString();
    const pair1Hash = await sha256Hex(pair1);
    await env.DB.prepare("UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE token_hash = ?")
      .bind(expiredIso, pair1Hash)
      .run();

    // Reuse after grace window -> 400 and pair2 revoked
    const reuseRes = await exchangeRefreshToken(env, clientId, pair1);
    expect(reuseRes.status).toBe(400);

    const afterReuseRes = await exchangeRefreshToken(env, clientId, pair2.refresh_token);
    expect(afterReuseRes.status).toBe(400);
  });

  it("enforces grace retry cap and revokes entire family on the 3rd retry", async () => {
    const env = createTestEnv();
    const { clientId, refreshToken: pair1 } = await performOAuthFlow(env);

    // pair1 -> pair2 (1 active)
    const pair2Res = await exchangeRefreshToken(env, clientId, pair1);
    expect(pair2Res.status).toBe(200);
    const pair2 = (await pair2Res.json()) as { refresh_token: string };

    // Retry 1 -> succeeds (2 active)
    const retry1Res = await exchangeRefreshToken(env, clientId, pair1);
    expect(retry1Res.status).toBe(200);
    const retry1 = (await retry1Res.json()) as { refresh_token: string };

    // Retry 2 -> succeeds (3 active, hits MAX_GRACE_ACTIVE_TOKENS_PER_FAMILY)
    const retry2Res = await exchangeRefreshToken(env, clientId, pair1);
    expect(retry2Res.status).toBe(200);
    const retry2 = (await retry2Res.json()) as { refresh_token: string };

    // Retry 3 -> fails with 400 and revokes entire family
    const retry3Res = await exchangeRefreshToken(env, clientId, pair1);
    expect(retry3Res.status).toBe(400);

    expect((await exchangeRefreshToken(env, clientId, pair2.refresh_token)).status).toBe(400);
    expect((await exchangeRefreshToken(env, clientId, retry1.refresh_token)).status).toBe(400);
    expect((await exchangeRefreshToken(env, clientId, retry2.refresh_token)).status).toBe(400);
  });

  it("bypasses grace window after explicit revocation via POST /oauth/revoke", async () => {
    const env = createTestEnv();
    const { clientId, refreshToken: pair1 } = await performOAuthFlow(env);

    const pair2Res = await exchangeRefreshToken(env, clientId, pair1);
    expect(pair2Res.status).toBe(200);
    const pair2 = (await pair2Res.json()) as { refresh_token: string };

    const revokeRes = await invoke(env, "/oauth/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: pair2.refresh_token }).toString(),
    });
    expect(revokeRes.status).toBe(200);

    // Immediately replaying pair1 must fail
    const replayPair1 = await exchangeRefreshToken(env, clientId, pair1);
    expect(replayPair1.status).toBe(400);
  });
});

describe("Multi-User Data Isolation", () => {
  it("isolates sync, targets, expenditure, and MCP tools completely between User A and User B", async () => {
    const env = createTestEnv();

    // Sign in both User A (Alice) and User B (Bob) on both web (MCP) and mobile (sync)
    const aliceMcp = await performOAuthFlow(env, "macros:read macros:write", DEFAULT_USER);
    const bobMcp = await performOAuthFlow(env, "macros:read macros:write", SECOND_USER);
    const aliceMobile = await signInMobileUser(env, DEFAULT_USER, "Alice Pixel");
    const bobMobile = await signInMobileUser(env, SECOND_USER, "Bob Pixel");

    // Both users sync a record with the SAME hcRecordId ("hc-shared-1") on 2026-12-02
    const syncAlice = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceMobile.deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-shared-1",
            date: "2026-12-02",
            startTime: "2026-12-02T16:00:00Z",
            name: "Alice Salmon Bowl",
            calories: 700,
            proteinGrams: 50,
            carbsGrams: 60,
            fatGrams: 25,
          },
        ],
        weights: [
          {
            hcRecordId: "hc-wt-shared-1",
            date: "2026-12-02",
            recordedAt: "2026-12-02T15:00:00Z",
            weightKg: 62.5,
          },
        ],
      }),
    });
    expect(syncAlice.status).toBe(200);

    const syncBob = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bobMobile.deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-shared-1",
            date: "2026-12-02",
            startTime: "2026-12-02T16:00:00Z",
            name: "Bob Steak Plate",
            calories: 1100,
            proteinGrams: 85,
            carbsGrams: 40,
            fatGrams: 60,
          },
        ],
        weights: [
          {
            hcRecordId: "hc-wt-shared-1",
            date: "2026-12-02",
            recordedAt: "2026-12-02T15:00:00Z",
            weightKg: 91.0,
          },
        ],
      }),
    });
    expect(syncBob.status).toBe(200);

    // Set distinct targets & expenditure for Alice and Bob via MCP
    const callMcp = async (token: string, toolName: string, args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as { result: { structuredContent: Record<string, unknown> } };
      return json.result.structuredContent;
    };

    await callMcp(aliceMcp.accessToken, "update_targets_and_expenditure", {
      targets: { allDays: { calories: 2000, proteinGrams: 140, carbsGrams: 200, fatGrams: 65 } },
      expenditureKcal: 2150,
      date: "2026-12-02",
    });
    await callMcp(bobMcp.accessToken, "update_targets_and_expenditure", {
      targets: { allDays: { calories: 3200, proteinGrams: 220, carbsGrams: 380, fatGrams: 90 } },
      expenditureKcal: 3400,
      date: "2026-12-02",
    });

    // Alice queues a pending food item via MCP -> Bob's mobile sync must NOT see it
    await callMcp(aliceMcp.accessToken, "log_food", {
      name: "Alice Pending Smoothie",
      calories: 250,
      proteinGrams: 25,
      carbsGrams: 30,
      fatGrams: 3,
      date: "2026-12-02",
    });

    const bobSyncCheck = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bobMobile.deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    const bobSyncJson = (await bobSyncCheck.json()) as { pendingWrites: unknown[] };
    expect(bobSyncJson.pendingWrites).toHaveLength(0);

    // Verify Alice's MCP summary only contains Alice's data (700 synced + 250 pending = 950)
    const aliceSummary = (await callMcp(aliceMcp.accessToken, "get_today_summary", {
      date: "2026-12-02",
    })) as {
      consumed: { calories: number };
      target: { calories: number };
      latestExpenditure: { expenditureKcal: number };
      latestScaleWeight: { weightKg: number };
      meals: Array<{ name: string }>;
    };
    expect(aliceSummary.consumed.calories).toBe(950);
    expect(aliceSummary.target.calories).toBe(2000);
    expect(aliceSummary.latestExpenditure.expenditureKcal).toBe(2150);
    expect(aliceSummary.latestScaleWeight.weightKg).toBe(62.5);
    expect(aliceSummary.meals.map((m) => m.name)).toEqual([
      "Alice Salmon Bowl",
      "Alice Pending Smoothie",
    ]);

    // Verify Bob's MCP summary only contains Bob's data (1100 synced, 0 pending)
    const bobSummary = (await callMcp(bobMcp.accessToken, "get_today_summary", {
      date: "2026-12-02",
    })) as {
      consumed: { calories: number };
      target: { calories: number };
      latestExpenditure: { expenditureKcal: number };
      latestScaleWeight: { weightKg: number };
      meals: Array<{ name: string }>;
    };
    expect(bobSummary.consumed.calories).toBe(1100);
    expect(bobSummary.target.calories).toBe(3200);
    expect(bobSummary.latestExpenditure.expenditureKcal).toBe(3400);
    expect(bobSummary.latestScaleWeight.weightKg).toBe(91);
    expect(bobSummary.meals.map((m) => m.name)).toEqual(["Bob Steak Plate"]);

    // Verify /api/status isolation for Alice vs Bob
    const aliceStatus = (await (
      await invoke(env, "/api/status", {
        headers: { Authorization: `Bearer ${aliceMobile.deviceToken}` },
      })
    ).json()) as { user: { email: string }; latestWeightKg: number; expenditureKcal: number };
    expect(aliceStatus.user.email).toBe(DEFAULT_USER.email);
    expect(aliceStatus.latestWeightKg).toBe(62.5);
    expect(aliceStatus.expenditureKcal).toBe(2150);

    const bobStatus = (await (
      await invoke(env, "/api/status", {
        headers: { Authorization: `Bearer ${bobMobile.deviceToken}` },
      })
    ).json()) as { user: { email: string }; latestWeightKg: number; expenditureKcal: number };
    expect(bobStatus.user.email).toBe(SECOND_USER.email);
    expect(bobStatus.latestWeightKg).toBe(91);
    expect(bobStatus.expenditureKcal).toBe(3400);
  });
});

describe("MCP 2026-07-28 & 2025-11-25 Protocol + Tools", () => {
  it("returns 401 with RFC 9728 WWW-Authenticate on unauthenticated /mcp and 405 on GET", async () => {
    const env = createTestEnv();

    const unauth = await invoke(env, "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("WWW-Authenticate")).toContain(
      `resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource/mcp"`,
    );

    const getRes = await invoke(env, "/mcp", { method: "GET" });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("Allow")).toBe("POST, OPTIONS");
  });

  it("handles 2026-07-28 server/discover, tools/list, and tool calls with mirrored headers", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");

    // 1. Modern server/discover (2026-07-28)
    const discoverRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "server/discover",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "disc-1",
        method: "server/discover",
        params: {
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
        },
      }),
    });
    expect(discoverRes.status).toBe(200);
    const discoverJson = (await discoverRes.json()) as {
      result: { resultType: string; supportedVersions: string[] };
    };
    expect(discoverJson.result.resultType).toBe("complete");
    expect(discoverJson.result.supportedVersions).toContain("2026-07-28");
    expect(discoverJson.result.supportedVersions).toContain("2025-11-25");

    // 2. Legacy 2025-11-25 initialize + notifications/initialized
    const initRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { protocolVersion: string } };
    expect(initJson.result.protocolVersion).toBe("2025-11-25");

    const notifRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifRes.status).toBe(202);

    // 3. Call update_targets_and_expenditure
    const updateRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "update_targets_and_expenditure",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
          name: "update_targets_and_expenditure",
          arguments: {
            targets: {
              allDays: { calories: 2500, proteinGrams: 180, carbsGrams: 260, fatGrams: 80 },
            },
            expenditureKcal: 2850,
            trendWeightKg: 81.4,
            goalType: "lose",
            date: "2026-12-02",
          },
        },
      }),
    });
    expect(updateRes.status).toBe(200);
    const updateJson = (await updateRes.json()) as {
      result: { structuredContent: { updated: boolean; targetsUpdated: number } };
    };
    expect(updateJson.result.structuredContent.updated).toBe(true);
    expect(updateJson.result.structuredContent.targetsUpdated).toBe(7);

    // 4. Call log_food
    const logFoodRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "log_food",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
          name: "log_food",
          arguments: {
            name: "Chicken & Rice Bowl",
            calories: 650,
            proteinGrams: 55,
            carbsGrams: 70,
            fatGrams: 14,
            mealType: "lunch",
            date: "2026-12-02",
            time: "12:30",
          },
        },
      }),
    });
    expect(logFoodRes.status).toBe(200);
    const logFoodJson = (await logFoodRes.json()) as {
      result: {
        structuredContent: {
          queued: boolean;
          updatedDay: { consumed: { calories: number }; remaining: { calories: number } };
        };
      };
    };
    expect(logFoodJson.result.structuredContent.queued).toBe(true);
    expect(logFoodJson.result.structuredContent.updatedDay.consumed.calories).toBe(650);
    expect(logFoodJson.result.structuredContent.updatedDay.remaining.calories).toBe(1850);

    // 5. Call get_today_summary for 2026-12-02
    const summaryRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "get_today_summary",
          arguments: { date: "2026-12-02" },
        },
      }),
    });
    expect(summaryRes.status).toBe(200);
    const summaryJson = (await summaryRes.json()) as {
      result: {
        structuredContent: {
          consumed: { calories: number; proteinGrams: number };
          remaining: { calories: number };
          latestExpenditure: { expenditureKcal: number };
          pendingMealCount: number;
        };
      };
    };
    expect(summaryJson.result.structuredContent.consumed.calories).toBe(650);
    expect(summaryJson.result.structuredContent.consumed.proteinGrams).toBe(55);
    expect(summaryJson.result.structuredContent.remaining.calories).toBe(1850);
    expect(summaryJson.result.structuredContent.latestExpenditure.expenditureKcal).toBe(2850);
    expect(summaryJson.result.structuredContent.pendingMealCount).toBe(1);
  });

  it("enforces macros:write scope on write tools", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read");

    const res = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Apple",
            calories: 95,
            proteinGrams: 0.5,
            carbsGrams: 25,
            fatGrams: 0.3,
          },
        },
      }),
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
    expect(res.headers.get("WWW-Authenticate")).toContain('scope="macros:write"');
  });
});

describe("Health Connect Sync + Ack Roundtrip", () => {
  it("syncs nutrition/weights, returns pending writes, and acknowledges them", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    // Queue a food entry via MCP
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Whey Shake",
            calories: 150,
            proteinGrams: 30,
            carbsGrams: 3,
            fatGrams: 2,
            date: "2026-12-02",
          },
        },
      }),
    });

    // Android companion calls POST /api/sync/health-connect
    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        timezone: "America/Los_Angeles",
        nutrition: [
          {
            hcRecordId: "hc-nut-1",
            date: "2026-12-02",
            startTime: "2026-12-02T08:00:00Z",
            name: "Oatmeal & Berries",
            mealType: "breakfast",
            calories: 420,
            proteinGrams: 18,
            carbsGrams: 68,
            fatGrams: 8,
            fiberGrams: 9,
            sourceApp: "com.sbs.strength",
          },
        ],
        weights: [
          {
            hcRecordId: "hc-wt-1",
            date: "2026-12-02",
            recordedAt: "2026-12-02T07:15:00Z",
            weightKg: 81.2,
            sourceApp: "com.withings.wiscale2",
          },
        ],
      }),
    });

    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      ok: boolean;
      upsertedNutrition: number;
      upsertedWeights: number;
      pendingWrites: Array<{ id: string; kind: string; payload: { name: string } }>;
    };
    expect(syncJson.ok).toBe(true);
    expect(syncJson.upsertedNutrition).toBe(1);
    expect(syncJson.upsertedWeights).toBe(1);
    expect(syncJson.pendingWrites).toHaveLength(1);
    expect(syncJson.pendingWrites[0]!.payload.name).toBe("Whey Shake");

    // Acknowledge the pending write
    const ackRes = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [
          {
            id: syncJson.pendingWrites[0]!.id,
            status: "applied",
            hcRecordId: "hc-nut-from-gemini-1",
          },
        ],
      }),
    });
    expect(ackRes.status).toBe(200);
    const ackJson = (await ackRes.json()) as { ok: boolean; acknowledged: number };
    expect(ackJson.ok).toBe(true);
    expect(ackJson.acknowledged).toBe(1);

    // Subsequent sync should return 0 pending writes
    const syncRes2 = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    const syncJson2 = (await syncRes2.json()) as { pendingWrites: unknown[] };
    expect(syncJson2.pendingWrites).toHaveLength(0);

    // Check /api/status
    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      ok: boolean;
      pendingWriteCount: number;
      user: { email: string; name: string };
    };
    expect(statusJson.ok).toBe(true);
    expect(statusJson.pendingWriteCount).toBe(0);
    expect(statusJson.user).toEqual({ email: DEFAULT_USER.email, name: DEFAULT_USER.name });
  });
});

describe("MacroFactor XLSX Importer", () => {
  it("parses synthetic MacroFactor workbook and upserts targets, expenditure, and weights", async () => {
    const env = createTestEnv();
    const { deviceToken } = await signInMobileUser(env);

    const wb = XLSX.utils.book_new();

    const programSheet = XLSX.utils.json_to_sheet([
      { Day: "Monday", "Day Type": "Training", Calories: 2600, Protein: 185, Carbs: 290, Fat: 75 },
      { Day: "Tuesday", "Day Type": "Rest", Calories: 2300, Protein: 185, Carbs: 215, Fat: 75 },
      { Day: "Wednesday", "Day Type": "Training", Calories: 2600, Protein: 185, Carbs: 290, Fat: 75 },
    ]);
    XLSX.utils.book_append_sheet(wb, programSheet, "Macro Program");

    const expSheet = XLSX.utils.json_to_sheet([
      {
        Date: "2026-12-01",
        "Expenditure (kcal)": 2840,
        "Trend Weight (lbs)": 179.5,
        "Goal Type": "Lose",
        "Target Weight (lbs)": 172.0,
      },
      {
        Date: "2026-12-02",
        "Expenditure (kcal)": 2855,
        "Trend Weight (lbs)": 179.2,
        "Goal Type": "Lose",
        "Target Weight (lbs)": 172.0,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, expSheet, "Expenditure");

    const weightSheet = XLSX.utils.json_to_sheet([
      { Date: "2026-12-01", "Scale Weight (lbs)": 179.8 },
      { Date: "2026-12-02", "Scale Weight (lbs)": 178.9 },
    ]);
    XLSX.utils.book_append_sheet(wb, weightSheet, "Scale Weight");

    const xlsxArray = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const importRes = await invoke(env, "/api/import/macrofactor-xlsx", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "X-Filename": "MacroFactor-Export.xlsx",
      },
      body: new Uint8Array(xlsxArray),
    });

    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as {
      ok: boolean;
      sheetsFound: string[];
      targetsUpdated: number;
      expenditureRows: number;
      weightRows: number;
      latestExpenditureKcal: number;
      latestTrendWeightKg: number;
    };
    expect(importJson.ok).toBe(true);
    expect(importJson.sheetsFound).toEqual(["Macro Program", "Expenditure", "Scale Weight"]);
    expect(importJson.targetsUpdated).toBe(3);
    expect((importJson as Record<string, unknown>).targetRows).toBe(3);
    expect(importJson.expenditureRows).toBe(2);
    expect(importJson.weightRows).toBe(2);
    expect(importJson.latestExpenditureKcal).toBe(2855);
    expect(importJson.latestTrendWeightKg).toBeCloseTo(179.2 / 2.20462262185, 2);
  });

  it("preserves Macro Program targets over dated sheets regardless of sheet order", () => {
    const wb = XLSX.utils.book_new();
    const programSheet = XLSX.utils.json_to_sheet([
      { Day: "Wednesday", "Day Type": "Training", Calories: 2600, Protein: 185, Carbs: 290, Fat: 75 },
    ]);
    XLSX.utils.book_append_sheet(wb, programSheet, "Macro Program");

    const datedSheet = XLSX.utils.json_to_sheet([
      {
        Date: "2026-12-02",
        "Target Calories": 2100,
        "Target Protein (g)": 160,
        "Target Carbs (g)": 200,
        "Target Fat (g)": 60,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, datedSheet, "Quick Export");

    const xlsxArray = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const parsed = parseMacroFactorWorkbook(new Uint8Array(xlsxArray), "export.xlsx");
    expect(parsed.targets.get(2)?.calories).toBe(2600);
    expect(parsed.targets.get(2)?.proteinGrams).toBe(185);
  });
});

describe("Security & Correctness Regression Tests", () => {
  it("fails closed (HTTP 500 / throws) when JWT_SECRET is unset, empty, or too short", async () => {
    const dummyClaims = {
      iss: BASE_URL,
      sub: "usr_test",
      aud: `${BASE_URL}/mcp`,
      client_id: "msc_test",
      scope: "macros:read",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      jti: "abc",
    };

    await expect(signHs256Jwt(dummyClaims, "")).rejects.toThrow(/JWT_SECRET/);
    await expect(signHs256Jwt(dummyClaims, "short-secret")).rejects.toThrow(/JWT_SECRET/);
    await expect(
      verifyHs256Jwt("a.b.c", "", { issuer: BASE_URL, audiences: [`${BASE_URL}/mcp`] }),
    ).rejects.toThrow(/JWT_SECRET/);

    const envEmpty = createTestEnv({ JWT_SECRET: "" });
    const mcpResEmpty = await invoke(envEmpty, "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer a.b.c",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(mcpResEmpty.status).toBe(500);

    const envUnset = createTestEnv({ JWT_SECRET: undefined as unknown as string });
    const mcpResUnset = await invoke(envUnset, "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer a.b.c",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(mcpResUnset.status).toBe(500);
  });

  it("accepts nutrition records with omitted or null name in /api/sync/health-connect", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-unnamed-1",
            date: "2026-12-02",
            startTime: "2026-12-02T16:00:00Z",
            calories: 300,
            proteinGrams: 25,
            carbsGrams: 30,
            fatGrams: 8,
          },
          {
            hcRecordId: "hc-null-name-2",
            date: "2026-12-02",
            startTime: "2026-12-02T17:00:00Z",
            name: null,
            calories: 200,
            proteinGrams: 15,
            carbsGrams: 20,
            fatGrams: 5,
          },
        ],
      }),
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as { upsertedNutrition: number };
    expect(syncJson.upsertedNutrition).toBe(2);

    const logRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_food_log", arguments: { date: "2026-12-02" } },
      }),
    });
    expect(logRes.status).toBe(200);
    const logJson = (await logRes.json()) as {
      result: { structuredContent: { syncedEntries: Array<{ id: string; name: string }> } };
    };
    expect(logJson.result.structuredContent.syncedEntries).toHaveLength(2);
    expect(logJson.result.structuredContent.syncedEntries[0]!.name).toBe("Food Entry");
    expect(logJson.result.structuredContent.syncedEntries[1]!.name).toBe("Food Entry");
  });

  it("eliminates pending-write disappearance gap on ack and prevents double-counting on subsequent sync", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    const callSummary = async () => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: { name: "get_today_summary", arguments: { date: "2026-12-02" } },
        }),
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        result: {
          structuredContent: {
            consumed: { calories: number; proteinGrams: number };
            pendingMealCount: number;
            meals: Array<{ id: string; name: string; status: string }>;
          };
        };
      };
      return json.result.structuredContent;
    };

    // 1. log_food via MCP
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Greek Yogurt",
            calories: 220,
            proteinGrams: 22,
            carbsGrams: 18,
            fatGrams: 6,
            date: "2026-12-02",
            time: "08:00",
          },
        },
      }),
    });

    // 2. Sync fetches pending write
    const syncRes1 = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    const syncJson1 = (await syncRes1.json()) as {
      pendingWrites: Array<{ id: string }>;
    };
    expect(syncJson1.pendingWrites).toHaveLength(1);
    const pendingId = syncJson1.pendingWrites[0]!.id;

    // 3. Ack pending write with hcRecordId
    const ackRes = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [{ id: pendingId, status: "applied", hcRecordId: "hc-yogurt-1" }],
      }),
    });
    expect(ackRes.status).toBe(200);

    // 4. Immediately call get_today_summary: meal MUST still be present (no disappearance gap)
    const afterAck = await callSummary();
    expect(afterAck.consumed.calories).toBe(220);
    expect(afterAck.consumed.proteinGrams).toBe(22);
    expect(afterAck.pendingMealCount).toBe(0);
    expect(afterAck.meals).toHaveLength(1);
    expect(afterAck.meals[0]!.id).toBe("hc-yogurt-1");

    // 5. Subsequent /api/sync/health-connect sends the same hcRecordId -> must be counted ONCE
    const syncRes2 = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-yogurt-1",
            date: "2026-12-02",
            startTime: "2026-12-02T16:00:00.000Z",
            name: "Greek Yogurt",
            calories: 220,
            proteinGrams: 22,
            carbsGrams: 18,
            fatGrams: 6,
            sourceApp: "com.macrosync.companion",
          },
        ],
      }),
    });
    expect(syncRes2.status).toBe(200);

    const afterResync = await callSummary();
    expect(afterResync.consumed.calories).toBe(220);
    expect(afterResync.consumed.proteinGrams).toBe(22);
    expect(afterResync.meals).toHaveLength(1);
  });

  it("converts local wall-clock time to true UTC in buildRecordedIsoTimestamp and defaults past dates to local noon", () => {
    expect(buildRecordedIsoTimestamp("2026-12-02", "07:30", "America/Los_Angeles")).toBe(
      "2026-12-02T15:30:00.000Z",
    );
    expect(buildRecordedIsoTimestamp("2026-07-15", "07:30", "America/Los_Angeles")).toBe(
      "2026-07-15T14:30:00.000Z",
    );
    expect(buildRecordedIsoTimestamp("2025-01-15", undefined, "America/Los_Angeles")).toBe(
      "2025-01-15T20:00:00.000Z",
    );
  });

  it("returns both structured and flat fields in GET /api/status", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        weights: [
          {
            hcRecordId: "hc-wt-status-1",
            date: "2026-12-02",
            recordedAt: "2026-12-02T15:00:00Z",
            weightKg: 80.5,
          },
        ],
      }),
    });

    const statusResNull = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(statusResNull.status).toBe(200);
    const jsonNull = (await statusResNull.json()) as Record<string, unknown>;
    expect(jsonNull.ok).toBe(true);
    expect(jsonNull.user).toEqual({ email: DEFAULT_USER.email, name: DEFAULT_USER.name });
    expect(typeof jsonNull.date).toBe("string");
    expect(jsonNull.date).toBe(jsonNull.todayDate);
    expect(jsonNull.consumed).toEqual({
      calories: jsonNull.todayCalories,
      proteinGrams: jsonNull.todayProteinGrams,
      carbsGrams: jsonNull.todayCarbsGrams,
      fatGrams: jsonNull.todayFatGrams,
      fiberGrams: jsonNull.todayFiberGrams,
    });
    expect(jsonNull.latestWeightKg).toBe(80.5);
    expect(jsonNull.pendingWritesCount).toBe(0);
    expect(jsonNull.pendingWriteCount).toBe(0);
    expect(jsonNull.expenditureKcal).toBeNull();
    expect(jsonNull.target).toBeNull();
    expect(jsonNull.todayTargetCalories).toBeNull();
    expect(jsonNull.todayTargetProteinGrams).toBeNull();
    expect(jsonNull.todayTargetCarbsGrams).toBeNull();
    expect(jsonNull.todayTargetFatGrams).toBeNull();

    // Populate daily targets and verify both nested target and flat todayTarget* fields
    const updateTargetsRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "update_targets_and_expenditure",
          arguments: {
            targets: {
              allDays: { calories: 2400, proteinGrams: 185, carbsGrams: 250, fatGrams: 70 },
            },
          },
        },
      }),
    });
    expect(updateTargetsRes.status).toBe(200);

    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(statusRes.status).toBe(200);
    const json = (await statusRes.json()) as Record<string, unknown>;
    expect(json.target).toEqual({
      calories: 2400,
      proteinGrams: 185,
      carbsGrams: 250,
      fatGrams: 70,
      fiberGrams: 30,
    });
    expect(json.todayTargetCalories).toBe(2400);
    expect(json.todayTargetProteinGrams).toBe(185);
    expect(json.todayTargetCarbsGrams).toBe(250);
    expect(json.todayTargetFatGrams).toBe(70);
  });

  it("prevents retried or late /api/sync/ack from overwriting updated or soft-deleted nutrition_entries", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    const logFood = async (name: string, calories: number) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "log_food",
            arguments: {
              name,
              calories,
              proteinGrams: 20,
              carbsGrams: 30,
              fatGrams: 5,
              date: "2026-12-02",
              time: "09:00",
            },
          },
        }),
      });
      expect(res.status).toBe(200);
    };

    await logFood("Original Edited Meal", 300);
    await logFood("Original Deleted Meal", 400);

    const syncPendingRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    expect(syncPendingRes.status).toBe(200);
    const { pendingWrites } = (await syncPendingRes.json()) as {
      pendingWrites: Array<{ id: string; payload: { name: string } }>;
    };
    expect(pendingWrites).toHaveLength(2);
    const editedPendingId = pendingWrites.find((p) => p.payload.name === "Original Edited Meal")!.id;
    const deletedPendingId = pendingWrites.find((p) => p.payload.name === "Original Deleted Meal")!.id;

    const ack1 = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [{ id: editedPendingId, status: "applied", hcRecordId: "hc-edited-1" }],
      }),
    });
    expect(ack1.status).toBe(200);

    const hcSyncUpdate = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-edited-1",
            date: "2026-12-02",
            startTime: "2026-12-02T17:00:00.000Z",
            name: "Authoritative Edited Meal",
            calories: 550,
            proteinGrams: 45,
            carbsGrams: 50,
            fatGrams: 15,
            sourceApp: "com.sbs.strength",
          },
          {
            hcRecordId: "hc-deleted-2",
            date: "2026-12-02",
            startTime: "2026-12-02T17:05:00.000Z",
            name: "Original Deleted Meal",
            calories: 400,
            proteinGrams: 20,
            carbsGrams: 30,
            fatGrams: 5,
            sourceApp: "com.macrosync.companion",
          },
        ],
        deletedNutritionIds: ["hc-deleted-2"],
      }),
    });
    expect(hcSyncUpdate.status).toBe(200);

    const lateAndRetryAck = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [
          { id: editedPendingId, status: "applied", hcRecordId: "hc-edited-1" },
          { id: deletedPendingId, status: "applied", hcRecordId: "hc-deleted-2" },
        ],
      }),
    });
    expect(lateAndRetryAck.status).toBe(200);

    const editedRow = await env.DB.prepare(
      "SELECT name, calories, protein_g, deleted FROM nutrition_entries WHERE id = ?",
    )
      .bind("hc-edited-1")
      .first<{ name: string; calories: number; protein_g: number; deleted: number }>();
    expect(editedRow).toEqual({
      name: "Authoritative Edited Meal",
      calories: 550,
      protein_g: 45,
      deleted: 0,
    });

    const deletedRow = await env.DB.prepare(
      "SELECT deleted FROM nutrition_entries WHERE id = ?",
    )
      .bind("hc-deleted-2")
      .first<{ deleted: number }>();
    expect(deletedRow).toEqual({ deleted: 1 });

    const pendingStatus = await env.DB.prepare("SELECT status FROM pending_writes WHERE id = ?")
      .bind(deletedPendingId)
      .first<{ status: string }>();
    expect(pendingStatus).toEqual({ status: "applied" });
  });

  it("rejects /oauth/authorize when requesting scopes beyond client registered scope", async () => {
    const env = createTestEnv();
    const regRes = await invoke(env, "/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Read-Only Client",
        redirect_uris: ["https://gemini.google.com/oauth/callback"],
        scope: "macros:read",
      }),
    });
    expect(regRes.status).toBe(201);
    const { client_id: clientId } = (await regRes.json()) as { client_id: string };

    const challenge = await pkceS256Challenge(randomBase64Url(32));
    const authRes = await invoke(
      env,
      `/oauth/authorize?client_id=${encodeURIComponent(clientId)}` +
        `&redirect_uri=${encodeURIComponent("https://gemini.google.com/oauth/callback")}` +
        `&response_type=code&code_challenge=${encodeURIComponent(challenge)}` +
        `&code_challenge_method=S256&scope=${encodeURIComponent("macros:read macros:write")}`,
      { method: "GET" },
    );
    expect(authRes.status).toBe(400);
    const errJson = (await authRes.json()) as { error: string };
    expect(errJson.error).toBe("invalid_scope");
  });
});

describe("MCP delete_food & edit_food Tools + Sync Ack", () => {
  it("cancels a pending write via delete_food (with or without pending_ prefix)", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    const callMcp = async (toolName: string, args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: { isError?: boolean; structuredContent?: Record<string, unknown>; content?: Array<{ text: string }> };
      };
    };

    const logRes = await callMcp("log_food", {
      name: "Protein Bar",
      calories: 210,
      proteinGrams: 20,
      carbsGrams: 22,
      fatGrams: 7,
      date: "2026-12-02",
      time: "10:00",
    });
    const pendingId = logRes.result.structuredContent!.pendingWriteId as string;
    expect(pendingId).toBeTruthy();

    // Cancel using pending_<uuid> prefix
    const delRes = await callMcp("delete_food", { id: `pending_${pendingId}` });
    expect(delRes.result.isError).not.toBe(true);
    const delContent = delRes.result.structuredContent as {
      status: string;
      id: string;
      updatedTodaySummary: { consumed: { calories: number }; pendingMealCount: number; meals: unknown[] };
    };
    expect(delContent.status).toBe("cancelled_pending");
    expect(delContent.id).toBe(pendingId);
    expect(delContent.updatedTodaySummary.consumed.calories).toBe(0);
    expect(delContent.updatedTodaySummary.pendingMealCount).toBe(0);
    expect(delContent.updatedTodaySummary.meals).toHaveLength(0);

    // Android sync should receive 0 pending writes
    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    const syncJson = (await syncRes.json()) as { pendingWrites: unknown[] };
    expect(syncJson.pendingWrites).toHaveLength(0);

    // Deleting again should return a validation error (Food entry not found.)
    const notFoundRes = await callMcp("delete_food", { id: pendingId });
    expect(notFoundRes.result.isError).toBe(true);
    expect(notFoundRes.result.content?.[0]?.text).toContain("Food entry not found.");
  });

  it("queues delete_nutrition for a synced entry via delete_food and processes ack", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    // Seed a synced entry via /api/sync/health-connect
    const seedRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-del-target-1",
            date: "2026-12-02",
            startTime: "2026-12-02T16:00:00Z",
            name: "Turkey Wrap",
            mealType: "lunch",
            calories: 480,
            proteinGrams: 38,
            carbsGrams: 44,
            fatGrams: 16,
            fiberGrams: 5,
            sourceApp: "com.macrosync.companion",
          },
        ],
      }),
    });
    expect(seedRes.status).toBe(200);

    // Call delete_food
    const delRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "delete_food", arguments: { id: "hc-del-target-1" } },
      }),
    });
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as {
      result: {
        structuredContent: {
          status: string;
          id: string;
          name: string;
          date: string;
          updatedDaySummary: { consumed: { calories: number }; meals: unknown[] };
        };
      };
    };
    expect(delJson.result.structuredContent.status).toBe("queued_delete");
    expect(delJson.result.structuredContent.id).toBe("hc-del-target-1");
    expect(delJson.result.structuredContent.name).toBe("Turkey Wrap");
    expect(delJson.result.structuredContent.date).toBe("2026-12-02");
    expect(delJson.result.structuredContent.updatedDaySummary.consumed.calories).toBe(0);
    expect(delJson.result.structuredContent.updatedDaySummary.meals).toHaveLength(0);

    // Sync returns pending delete_nutrition write
    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    const syncJson = (await syncRes.json()) as {
      pendingWrites: Array<{ id: string; kind: string; payload: { hcRecordId: string } }>;
    };
    expect(syncJson.pendingWrites).toHaveLength(1);
    expect(syncJson.pendingWrites[0]!.kind).toBe("delete_nutrition");
    expect(syncJson.pendingWrites[0]!.payload).toEqual({ hcRecordId: "hc-del-target-1" });

    // Ack delete_nutrition without needing hcRecordId in ack item
    const ackRes = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [{ id: syncJson.pendingWrites[0]!.id, status: "applied" }],
      }),
    });
    expect(ackRes.status).toBe(200);

    const row = await env.DB.prepare("SELECT deleted FROM nutrition_entries WHERE id = ?")
      .bind("hc-del-target-1")
      .first<{ deleted: number }>();
    expect(row).toEqual({ deleted: 1 });

    const pendingRow = await env.DB.prepare("SELECT status FROM pending_writes WHERE id = ?")
      .bind(syncJson.pendingWrites[0]!.id)
      .first<{ status: string }>();
    expect(pendingRow).toEqual({ status: "applied" });
  });

  it("edits a pending write in place via edit_food and updates day summary", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    const callMcp = async (toolName: string, args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: { structuredContent: Record<string, unknown> };
      };
    };

    const logRes = await callMcp("log_food", {
      name: "Oatmeal",
      calories: 300,
      proteinGrams: 10,
      carbsGrams: 50,
      fatGrams: 6,
      fiberGrams: 4,
      mealType: "breakfast",
      date: "2026-12-02",
      time: "08:00",
    });
    const pendingId = logRes.result.structuredContent.pendingWriteId as string;

    const editRes = await callMcp("edit_food", {
      id: `pending_${pendingId}`,
      name: "Protein Oatmeal",
      calories: 420,
      proteinGrams: 35,
    });
    const editContent = editRes.result.structuredContent as {
      status: string;
      id: string;
      entry: { name: string; calories: number; proteinGrams: number; carbsGrams: number; fatGrams: number };
      updatedDaySummary: { consumed: { calories: number; proteinGrams: number } };
    };
    expect(editContent.status).toBe("updated_pending");
    expect(editContent.id).toBe(pendingId);
    expect(editContent.entry.name).toBe("Protein Oatmeal");
    expect(editContent.entry.calories).toBe(420);
    expect(editContent.entry.proteinGrams).toBe(35);
    expect(editContent.entry.carbsGrams).toBe(50);
    expect(editContent.entry.fatGrams).toBe(6);
    expect(editContent.updatedDaySummary.consumed.calories).toBe(420);
    expect(editContent.updatedDaySummary.consumed.proteinGrams).toBe(35);

    // Sync receives the updated pending nutrition payload
    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    const syncJson = (await syncRes.json()) as {
      pendingWrites: Array<{ id: string; kind: string; payload: { name: string; calories: number; proteinGrams: number } }>;
    };
    expect(syncJson.pendingWrites).toHaveLength(1);
    expect(syncJson.pendingWrites[0]!.kind).toBe("nutrition");
    expect(syncJson.pendingWrites[0]!.payload.name).toBe("Protein Oatmeal");
    expect(syncJson.pendingWrites[0]!.payload.calories).toBe(420);
    expect(syncJson.pendingWrites[0]!.payload.proteinGrams).toBe(35);
  });

  it("queues update_nutrition for a synced entry via edit_food and reconciles new hcRecordId on ack", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    // Seed synced entry
    await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-edit-old-1",
            date: "2026-12-02",
            startTime: "2026-12-02T18:00:00Z",
            endTime: "2026-12-02T18:15:00Z",
            name: "Chicken Bowl",
            mealType: "dinner",
            calories: 600,
            proteinGrams: 50,
            carbsGrams: 60,
            fatGrams: 15,
            fiberGrams: 6,
            sourceApp: "com.macrosync.companion",
          },
        ],
      }),
    });

    // Edit synced entry
    const editRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "edit_food",
          arguments: {
            id: "hc-edit-old-1",
            name: "Double Chicken Bowl",
            calories: 820,
            proteinGrams: 85,
          },
        },
      }),
    });
    expect(editRes.status).toBe(200);
    const editJson = (await editRes.json()) as {
      result: {
        structuredContent: {
          status: string;
          id: string;
          entry: {
            hcRecordId: string;
            name: string;
            calories: number;
            proteinGrams: number;
            carbsGrams: number;
            fatGrams: number;
            fiberGrams: number;
            mealType: string;
          };
          updatedDaySummary: { consumed: { calories: number; proteinGrams: number } };
        };
      };
    };
    expect(editJson.result.structuredContent.status).toBe("queued_update");
    expect(editJson.result.structuredContent.id).toBe("hc-edit-old-1");
    expect(editJson.result.structuredContent.entry.name).toBe("Double Chicken Bowl");
    expect(editJson.result.structuredContent.entry.calories).toBe(820);
    expect(editJson.result.structuredContent.entry.proteinGrams).toBe(85);
    expect(editJson.result.structuredContent.entry.carbsGrams).toBe(60);
    expect(editJson.result.structuredContent.updatedDaySummary.consumed.calories).toBe(820);
    expect(editJson.result.structuredContent.updatedDaySummary.consumed.proteinGrams).toBe(85);

    // Sync returns pending update_nutrition write
    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    const syncJson = (await syncRes.json()) as {
      pendingWrites: Array<{
        id: string;
        kind: string;
        payload: { hcRecordId: string; name: string; calories: number; proteinGrams: number; endTime?: string };
      }>;
    };
    expect(syncJson.pendingWrites).toHaveLength(1);
    expect(syncJson.pendingWrites[0]!.kind).toBe("update_nutrition");
    expect(syncJson.pendingWrites[0]!.payload.hcRecordId).toBe("hc-edit-old-1");
    expect(syncJson.pendingWrites[0]!.payload.name).toBe("Double Chicken Bowl");
    expect(syncJson.pendingWrites[0]!.payload.calories).toBe(820);
    expect(syncJson.pendingWrites[0]!.payload.endTime).toBe("2026-12-02T18:15:00Z");

    // Ack with a replacement hcRecordId (Health Connect delete+insert returns new ID)
    const ackRes = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [
          {
            id: syncJson.pendingWrites[0]!.id,
            status: "applied",
            hcRecordId: "hc-edit-new-2",
          },
        ],
      }),
    });
    expect(ackRes.status).toBe(200);

    // Old record should be deleted = 1, new record should exist with deleted = 0 and updated macros
    const oldRow = await env.DB.prepare("SELECT deleted FROM nutrition_entries WHERE id = ?")
      .bind("hc-edit-old-1")
      .first<{ deleted: number }>();
    expect(oldRow).toEqual({ deleted: 1 });

    const newRow = await env.DB.prepare(
      "SELECT name, calories, protein_g, carbs_g, fat_g, deleted FROM nutrition_entries WHERE id = ?",
    )
      .bind("hc-edit-new-2")
      .first<{ name: string; calories: number; protein_g: number; carbs_g: number; fat_g: number; deleted: number }>();
    expect(newRow).toEqual({
      name: "Double Chicken Bowl",
      calories: 820,
      protein_g: 85,
      carbs_g: 60,
      fat_g: 15,
      deleted: 0,
    });
  });

  it("enforces macros:write scope on delete_food and edit_food", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read");

    for (const [toolName, toolArgs] of [
      ["delete_food", { id: "any-id" }],
      ["edit_food", { id: "any-id", calories: 500 }],
    ] as const) {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: toolName, arguments: toolArgs },
        }),
      });
      expect(res.status).toBe(403);
      expect(res.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
    }
  });

  it("supports save_meal (upsert by name), get_saved_meals, log_saved_meal (servings + micros), delete_saved_meal, and GET /api/saved-meals", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: { isError?: boolean; structuredContent: Record<string, unknown> };
      };
    };

    // Save a meal with micros
    const save1 = await callTool("save_meal", {
      name: "Greek Yogurt Bowl",
      servingLabel: "1 bowl",
      calories: 320,
      proteinGrams: 30,
      carbsGrams: 34,
      fatGrams: 6,
      fiberGrams: 5,
      sodiumMg: 120,
      saturatedFatGrams: 1.5,
      sugarGrams: 14,
      notes: "Fage 0% + berries + honey",
    });
    expect(save1.result.structuredContent.saved).toBe(true);
    expect(save1.result.structuredContent.updated).toBe(false);
    const savedMeal1 = save1.result.structuredContent.meal as { id: string; name: string; calories: number };
    expect(savedMeal1.name).toBe("Greek Yogurt Bowl");
    expect(savedMeal1.calories).toBe(320);

    // Save again with same name (different casing) -> updates in place instead of duplicating
    const save2 = await callTool("save_meal", {
      name: "greek yogurt bowl",
      servingLabel: "1 large bowl",
      calories: 360,
      proteinGrams: 35,
      carbsGrams: 36,
      fatGrams: 7,
      fiberGrams: 6,
      sodiumMg: 140,
      saturatedFatGrams: 2,
      sugarGrams: 16,
      notes: "Extra protein scoop",
    });
    expect(save2.result.structuredContent.updated).toBe(true);
    const savedMeal2 = save2.result.structuredContent.meal as { id: string; calories: number };
    expect(savedMeal2.id).toBe(savedMeal1.id);
    expect(savedMeal2.calories).toBe(360);

    // Save a second distinct meal
    await callTool("save_meal", {
      name: "Chicken & Rice",
      calories: 550,
      proteinGrams: 50,
      carbsGrams: 60,
      fatGrams: 10,
      notes: "Meal prep",
    });

    // get_saved_meals with query matching notes
    const listFiltered = await callTool("get_saved_meals", { query: "prep" });
    expect(listFiltered.result.structuredContent.count).toBe(1);
    const filteredMeals = listFiltered.result.structuredContent.meals as Array<{ name: string }>;
    expect(filteredMeals[0]!.name).toBe("Chicken & Rice");

    // GET /api/saved-meals (Device Bearer auth)
    const apiRes = await invoke(env, "/api/saved-meals", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(apiRes.status).toBe(200);
    const apiJson = (await apiRes.json()) as { ok: boolean; meals: Array<{ id: string; name: string }> };
    expect(apiJson.ok).toBe(true);
    expect(apiJson.meals).toHaveLength(2);

    // log_saved_meal by substring name with 1.5 servings
    const logRes = await callTool("log_saved_meal", {
      name: "yogurt",
      servings: 1.5,
      mealType: "breakfast",
      date: "2026-12-02",
    });
    expect(logRes.result.structuredContent.status).toBe("queued");
    expect(logRes.result.structuredContent.servings).toBe(1.5);
    const loggedEntry = logRes.result.structuredContent.entry as {
      name: string;
      servingLabel?: string;
      calories: number;
      proteinGrams: number;
      sodiumMg: number;
      saturatedFatGrams: number;
      sugarGrams: number;
    };
    expect(loggedEntry.name).toBe("greek yogurt bowl");
    expect(loggedEntry.servingLabel).toBe("1.5x 1 large bowl");
    expect(loggedEntry.calories).toBe(540);
    expect(loggedEntry.proteinGrams).toBe(52.5);
    expect(loggedEntry.sodiumMg).toBe(210);
    expect(loggedEntry.saturatedFatGrams).toBe(3);
    expect(loggedEntry.sugarGrams).toBe(24);
    const daySummary = logRes.result.structuredContent.updatedDaySummary as {
      consumed: { calories: number; proteinGrams: number };
    };
    expect(daySummary.consumed.calories).toBe(540);
    expect(daySummary.consumed.proteinGrams).toBe(52.5);

    // delete_saved_meal by name
    const delRes = await callTool("delete_saved_meal", { name: "Chicken & Rice" });
    expect(delRes.result.structuredContent.deleted).toBe(true);

    const listAfterDel = await callTool("get_saved_meals", {});
    expect(listAfterDel.result.structuredContent.count).toBe(1);
  });

  it("imports Recipes (per-serving division) and Custom Foods (skipping null macros) from MacroFactor .xlsx", async () => {
    const env = createTestEnv();
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    const wb = XLSX.utils.book_new();
    const recipesSheet = XLSX.utils.json_to_sheet([
      {
        "Recipe Name": "Overnight Oats Batch",
        "Serving Qty": 4,
        "Calories (kcal)": 1600,
        "Protein (g)": 120,
        "Fat (g)": 32,
        "Carbs (g)": 200,
        "Fiber (g)": 28,
        "Sodium (mg)": 400,
        "Saturated Fat (g)": 6,
        "Sugars (g)": 36,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, recipesSheet, "Recipes");

    const customFoodsSheet = XLSX.utils.json_to_sheet([
      {
        "Food Name": "Whey Isolate",
        "Serving Size": "scoop (30g)",
        "Serving Qty": 1,
        "Calories (kcal)": 120,
        "Fat (g)": 1,
        "Carbs (g)": 2,
        "Protein (g)": 26,
        "Fiber (g)": 0,
        "Sodium (mg)": 75,
        "Saturated Fat (g)": 0.5,
        "Sugars (g)": 1,
      },
      {
        "Food Name": "Incomplete Custom Item",
        "Serving Size": "1 unit",
        "Serving Qty": 1,
        "Calories (kcal)": null,
        "Fat (g)": null,
        "Carbs (g)": null,
        "Protein (g)": null,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, customFoodsSheet, "Custom Foods");

    const xlsxBytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);

    // Direct parser check
    const parsed = parseMacroFactorWorkbook(xlsxBytes, "macrofactor.xlsx");
    expect(parsed.savedMeals).toHaveLength(2);
    const recipe = parsed.savedMeals.find((m) =>
      /^mf-recipe-overnight-oats-batch-[0-9a-f]{8}$/.test(m.id),
    );
    expect(recipe).toMatchObject({
      name: "Overnight Oats Batch",
      servingLabel: "1 serving",
      calories: 400,
      proteinGrams: 30,
      fatGrams: 8,
      carbsGrams: 50,
      fiberGrams: 7,
      sodiumMg: 100,
      saturatedFatGrams: 1.5,
      sugarGrams: 9,
      source: "macrofactor_recipe",
    });
    const customFood = parsed.savedMeals.find((m) =>
      /^mf-custom-whey-isolate-[0-9a-f]{8}$/.test(m.id),
    );
    expect(customFood).toMatchObject({
      name: "Whey Isolate",
      servingLabel: "1 scoop (30g)",
      calories: 120,
      proteinGrams: 26,
      carbsGrams: 2,
      fatGrams: 1,
      sodiumMg: 75,
      saturatedFatGrams: 0.5,
      sugarGrams: 1,
      source: "macrofactor_custom_food",
    });

    // Endpoint check + idempotent re-import
    for (let attempt = 0; attempt < 2; attempt++) {
      const importRes = await invoke(env, "/api/import/macrofactor-xlsx", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${deviceToken}`,
          "Content-Type": "application/octet-stream",
          "X-Filename": "macrofactor.xlsx",
        },
        body: xlsxBytes,
      });
      expect(importRes.status).toBe(200);
      const importJson = (await importRes.json()) as { ok: boolean; savedMealsImported: number };
      expect(importJson.ok).toBe(true);
      expect(importJson.savedMealsImported).toBe(2);
    }

    const mealsRes = await invoke(env, "/api/saved-meals", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const mealsJson = (await mealsRes.json()) as { ok: boolean; meals: Array<{ id: string }> };
    expect(mealsJson.meals).toHaveLength(2);
  });

  it("exposes syncQueue in get_today_summary & GET /api/status and retries failed writes via POST /api/sync/retry-failed", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // Queue two foods via MCP
    const logOne = async (name: string) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "log_food",
            arguments: {
              name,
              calories: 250,
              proteinGrams: 20,
              carbsGrams: 25,
              fatGrams: 8,
              date: "2026-12-02",
            },
          },
        }),
      });
      const json = (await res.json()) as { result: { structuredContent: { pendingWriteId: string } } };
      return json.result.structuredContent.pendingWriteId;
    };

    const id1 = await logOne("Failed Shake");
    const id2 = await logOne("Pending Banana");

    // Mark id1 as failed via /api/sync/ack
    const ackRes = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [{ id: id1, status: "failed", error: "Health Connect permission denied" }],
      }),
    });
    expect(ackRes.status).toBe(200);

    // Check GET /api/status syncQueue
    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      syncQueue: {
        pendingCount: number;
        oldestPendingAt: string | null;
        failedCount: number;
        failedWrites: Array<{ id: string; kind: string; name: string | null; error: string | null }>;
      };
    };
    expect(statusJson.syncQueue.pendingCount).toBe(1);
    expect(statusJson.syncQueue.oldestPendingAt).toBeTruthy();
    expect(statusJson.syncQueue.failedCount).toBe(1);
    expect(statusJson.syncQueue.failedWrites[0]).toMatchObject({
      id: id1,
      kind: "nutrition",
      name: "Failed Shake",
      error: "Health Connect permission denied",
    });

    // Check get_today_summary syncQueue
    const summaryRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_today_summary", arguments: { date: "2026-12-02" } },
      }),
    });
    const summaryJson = (await summaryRes.json()) as {
      result: { structuredContent: { syncQueue: typeof statusJson.syncQueue } };
    };
    expect(summaryJson.result.structuredContent.syncQueue.pendingCount).toBe(1);
    expect(summaryJson.result.structuredContent.syncQueue.failedCount).toBe(1);

    // Retry failed writes
    const retryRes = await invoke(env, "/api/sync/retry-failed", {
      method: "POST",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(retryRes.status).toBe(200);
    const retryJson = (await retryRes.json()) as { ok: boolean; retriedCount: number };
    expect(retryJson).toEqual({ ok: true, retriedCount: 1 });

    // Now status should show 2 pending and 0 failed
    const statusAfter = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const statusAfterJson = (await statusAfter.json()) as {
      syncQueue: { pendingCount: number; failedCount: number; failedWrites: unknown[] };
    };
    expect(statusAfterJson.syncQueue.pendingCount).toBe(2);
    expect(statusAfterJson.syncQueue.failedCount).toBe(0);
    expect(statusAfterJson.syncQueue.failedWrites).toHaveLength(0);
    expect(id2).toBeTruthy();
  });

  it("computes Mon-Sun weekly adherence rollup in get_weekly_adherence", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // Set targets for all 7 days (2000 kcal, 160g protein) and expenditure for Mon-Wed
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "update_targets_and_expenditure",
          arguments: {
            targets: { allDays: { calories: 2000, proteinGrams: 160, carbsGrams: 200, fatGrams: 60 } },
            expenditureKcal: 2500,
            date: "2026-11-30", // Monday
          },
        },
      }),
    });

    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "update_targets_and_expenditure",
          arguments: { expenditureKcal: 2600, date: "2026-12-01" }, // Tuesday
        },
      }),
    });

    // Sync nutrition for Monday (1800 kcal, 150g pro) and Tuesday (2200 kcal, 170g pro)
    await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "wk-mon-1",
            date: "2026-11-30",
            startTime: "2026-11-30T19:00:00Z",
            name: "Mon Meal",
            calories: 1800,
            proteinGrams: 150,
            carbsGrams: 180,
            fatGrams: 50,
          },
          {
            hcRecordId: "wk-tue-1",
            date: "2026-12-01",
            startTime: "2026-12-01T19:00:00Z",
            name: "Tue Meal",
            calories: 2200,
            proteinGrams: 170,
            carbsGrams: 220,
            fatGrams: 65,
          },
        ],
        weights: [],
      }),
    });

    const res = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "get_weekly_adherence",
          arguments: { weekStartDate: "2026-11-30" },
        },
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: {
        structuredContent: {
          weekStartDate: string;
          weekEndDate: string;
          daysWithIntake: number;
          totalCaloriesConsumed: number;
          totalCaloriesTarget: number;
          calorieDeltaVsTarget: number;
          averageDailyCalories: number;
          averageDailyProteinGrams: number;
          averageExpenditureKcal: number;
          netSurplusOrDeficitVsExpenditureKcal: number;
          days: Array<{
            date: string;
            dayName: string;
            dayOfWeek: number;
            consumedCalories: number;
            targetCalories: number | null;
            consumedProteinGrams: number;
            targetProteinGrams: number | null;
            expenditureKcal: number | null;
            netVsExpenditureKcal: number | null;
          }>;
        };
      };
    };

    const data = json.result.structuredContent;
    expect(data.weekStartDate).toBe("2026-11-30");
    expect(data.weekEndDate).toBe("2026-12-06");
    expect(data.days).toHaveLength(7);
    expect(data.days[0]).toMatchObject({
      date: "2026-11-30",
      dayName: "Monday",
      dayOfWeek: 0,
      consumedCalories: 1800,
      targetCalories: 2000,
      consumedProteinGrams: 150,
      targetProteinGrams: 160,
      expenditureKcal: 2500,
      netVsExpenditureKcal: -700,
    });
    expect(data.days[1]).toMatchObject({
      date: "2026-12-01",
      dayName: "Tuesday",
      dayOfWeek: 1,
      consumedCalories: 2200,
      expenditureKcal: 2600,
      netVsExpenditureKcal: -400,
    });
    expect(data.days[6]!.dayName).toBe("Sunday");
    expect(data.days[6]!.dayOfWeek).toBe(6);

    expect(data.daysWithIntake).toBe(2);
    expect(data.totalCaloriesConsumed).toBe(4000);
    expect(data.totalCaloriesTarget).toBe(4000);
    expect(data.calorieDeltaVsTarget).toBe(0);
    expect(data.averageDailyCalories).toBe(2000);
    expect(data.averageDailyProteinGrams).toBe(160);
    expect(data.averageExpenditureKcal).toBe(2550);
    expect(data.netSurplusOrDeficitVsExpenditureKcal).toBe(-1100);
  });

  it("roundtrips optional label micronutrients (sodiumMg, saturatedFatGrams, sugarGrams) across sync, ack, log_food, edit_food, and get_food_log", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // 1. Sync a nutrition entry with micros from Health Connect
    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-micro-1",
            date: "2026-12-02",
            startTime: "2026-12-02T17:00:00Z",
            name: "Turkey Wrap",
            calories: 480,
            proteinGrams: 36,
            carbsGrams: 44,
            fatGrams: 16,
            fiberGrams: 6,
            sodiumMg: 920,
            saturatedFatGrams: 4.5,
            sugarGrams: 5,
          },
        ],
        weights: [],
      }),
    });
    expect(syncRes.status).toBe(200);

    // 2. Log a food via MCP with micros
    const logRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Protein Bar",
            calories: 210,
            proteinGrams: 20,
            carbsGrams: 22,
            fatGrams: 7,
            fiberGrams: 8,
            sodiumMg: 240,
            saturatedFatGrams: 2.5,
            sugarGrams: 3,
            date: "2026-12-02",
          },
        },
      }),
    });
    const logJson = (await logRes.json()) as {
      result: { structuredContent: { pendingWriteId: string } };
    };
    const pendingId = logJson.result.structuredContent.pendingWriteId;

    // 3. Verify get_food_log returns micros on both synced and pending entries
    const foodLog1 = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_food_log", arguments: { date: "2026-12-02" } },
      }),
    });
    const foodLog1Json = (await foodLog1.json()) as {
      result: {
        structuredContent: {
          syncedEntries: Array<Record<string, unknown>>;
          pendingEntries: Array<Record<string, unknown>>;
        };
      };
    };
    expect(foodLog1Json.result.structuredContent.syncedEntries[0]).toMatchObject({
      id: "hc-micro-1",
      sodiumMg: 920,
      saturatedFatGrams: 4.5,
      sugarGrams: 5,
    });
    expect(foodLog1Json.result.structuredContent.pendingEntries[0]).toMatchObject({
      id: pendingId,
      sodiumMg: 240,
      saturatedFatGrams: 2.5,
      sugarGrams: 3,
    });

    // 4. Ack pending write -> persisted to nutrition_entries with micros
    await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [{ id: pendingId, status: "applied", hcRecordId: "hc-micro-bar-2" }],
      }),
    });

    // 5. Edit synced entry's micros via edit_food and verify get_food_log
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "edit_food",
          arguments: {
            id: "hc-micro-bar-2",
            sodiumMg: 300,
            sugarGrams: 4,
          },
        },
      }),
    });

    const foodLog2 = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_food_log", arguments: { date: "2026-12-02" } },
      }),
    });
    const foodLog2Json = (await foodLog2.json()) as {
      result: { structuredContent: { syncedEntries: Array<Record<string, unknown>> } };
    };
    const barEntry = foodLog2Json.result.structuredContent.syncedEntries.find(
      (e) => e.id === "hc-micro-bar-2",
    );
    expect(barEntry).toMatchObject({
      sodiumMg: 300,
      saturatedFatGrams: 2.5,
      sugarGrams: 4,
    });
  });

  it("prevents slug collisions and skips/clamps negative macros when importing saved meals", () => {
    const wb = XLSX.utils.book_new();
    const longPrefix = "a".repeat(85);
    const recipesSheet = XLSX.utils.json_to_sheet([
      {
        "Recipe Name": "Chicken + Rice",
        "Serving Qty": 1,
        "Calories (kcal)": 500,
        "Protein (g)": 45,
        "Fat (g)": 10,
        "Carbs (g)": 55,
        "Fiber (g)": -3,
        "Sodium (mg)": -50,
        "Saturated Fat (g)": -1,
        "Sugars (g)": -2,
      },
      {
        "Recipe Name": "Chicken & Rice",
        "Serving Qty": 1,
        "Calories (kcal)": 520,
        "Protein (g)": 48,
        "Fat (g)": 11,
        "Carbs (g)": 56,
      },
      {
        "Recipe Name": "ラーメン",
        "Serving Qty": 1,
        "Calories (kcal)": 600,
        "Protein (g)": 25,
        "Fat (g)": 18,
        "Carbs (g)": 80,
      },
      {
        "Recipe Name": "寿司",
        "Serving Qty": 1,
        "Calories (kcal)": 450,
        "Protein (g)": 22,
        "Fat (g)": 8,
        "Carbs (g)": 70,
      },
      {
        "Recipe Name": `${longPrefix} one`,
        "Serving Qty": 1,
        "Calories (kcal)": 300,
        "Protein (g)": 20,
        "Fat (g)": 5,
        "Carbs (g)": 40,
      },
      {
        "Recipe Name": `${longPrefix} two`,
        "Serving Qty": 1,
        "Calories (kcal)": 310,
        "Protein (g)": 21,
        "Fat (g)": 6,
        "Carbs (g)": 41,
      },
      {
        "Recipe Name": "Negative Cal Recipe",
        "Serving Qty": 1,
        "Calories (kcal)": -100,
        "Protein (g)": 10,
        "Fat (g)": 5,
        "Carbs (g)": 10,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, recipesSheet, "Recipes");

    const customFoodsSheet = XLSX.utils.json_to_sheet([
      {
        "Food Name": "Negative Fat Custom",
        "Calories (kcal)": 200,
        "Protein (g)": 15,
        "Carbs (g)": 20,
        "Fat (g)": -4,
      },
      {
        "Food Name": "Valid Custom Clamped",
        "Calories (kcal)": 150,
        "Protein (g)": 10,
        "Carbs (g)": 15,
        "Fat (g)": 5,
        "Fiber (g)": -2,
        "Sodium (mg)": -10,
        "Saturated Fat (g)": -0.5,
        "Sugars (g)": -1,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, customFoodsSheet, "Custom Foods");

    const xlsxBytes = new Uint8Array(
      XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer,
    );
    const parsed1 = parseMacroFactorWorkbook(xlsxBytes, "test.xlsx");
    const parsed2 = parseMacroFactorWorkbook(xlsxBytes, "test.xlsx");

    // 6 valid recipes + 1 valid custom food (2 negative-macro rows skipped)
    expect(parsed1.savedMeals).toHaveLength(7);
    // All IDs unique and deterministic across re-imports
    expect(new Set(parsed1.savedMeals.map((m) => m.id)).size).toBe(7);
    expect(parsed1.savedMeals.map((m) => m.id)).toEqual(parsed2.savedMeals.map((m) => m.id));

    const chickenPlus = parsed1.savedMeals.find((m) => m.name === "Chicken + Rice");
    expect(chickenPlus).toMatchObject({
      fiberGrams: 0,
      sodiumMg: null,
      saturatedFatGrams: null,
      sugarGrams: null,
    });
    const customClamped = parsed1.savedMeals.find((m) => m.name === "Valid Custom Clamped");
    expect(customClamped).toMatchObject({
      fiberGrams: 0,
      sodiumMg: null,
      saturatedFatGrams: null,
      sugarGrams: null,
    });
  });

  it("escapes SQL LIKE wildcards in log_saved_meal substring lookup", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      return (await res.json()) as {
        result: { isError?: boolean; structuredContent?: Record<string, unknown> };
      };
    };

    await callTool("save_meal", {
      name: "Plain Oats",
      calories: 300,
      proteinGrams: 10,
      carbsGrams: 54,
      fatGrams: 5,
    });
    await callTool("save_meal", {
      name: "Organic 2% Milk",
      calories: 120,
      proteinGrams: 8,
      carbsGrams: 12,
      fatGrams: 5,
    });

    // "%" must NOT wildcard-match "Plain Oats" (or anything without literal "%")
    // Note: "Organic 2% Milk" does contain "%", so first delete it and verify "%" fails to match "Plain Oats"
    await callTool("delete_saved_meal", { name: "Organic 2% Milk" });
    const pctNoMatch = await callTool("log_saved_meal", { name: "%", date: "2026-12-02" });
    expect(pctNoMatch.result.isError).toBe(true);

    // Underscore "_" must NOT wildcard-match "Plain Oats"
    const underscoreNoMatch = await callTool("log_saved_meal", {
      name: "Plain_Oats",
      date: "2026-12-02",
    });
    expect(underscoreNoMatch.result.isError).toBe(true);

    // Literal "2% Milk" matches "Organic 2% Milk"
    await callTool("save_meal", {
      name: "Organic 2% Milk",
      calories: 120,
      proteinGrams: 8,
      carbsGrams: 12,
      fatGrams: 5,
    });
    const literalMatch = await callTool("log_saved_meal", {
      name: "2% Milk",
      date: "2026-12-02",
    });
    expect(literalMatch.result.isError).toBeFalsy();
    expect((literalMatch.result.structuredContent?.meal as { name: string }).name).toBe(
      "Organic 2% Milk",
    );
  });

  it("computes calorieDeltaVsTarget using only intake days that have a configured target", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // Configure target ONLY for Monday (dow=0: 2000 kcal), leaving Tuesday (dow=1) without a target
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "update_targets_and_expenditure",
          arguments: {
            targets: [
              { dayOfWeek: 0, calories: 2000, proteinGrams: 160, carbsGrams: 200, fatGrams: 60 },
            ],
          },
        },
      }),
    });

    // Log intake on both Monday (1800 kcal) and Tuesday (2200 kcal)
    await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "partial-mon-1",
            date: "2026-11-30",
            startTime: "2026-11-30T19:00:00Z",
            name: "Mon Meal",
            calories: 1800,
            proteinGrams: 150,
            carbsGrams: 180,
            fatGrams: 50,
          },
          {
            hcRecordId: "partial-tue-1",
            date: "2026-12-01",
            startTime: "2026-12-01T19:00:00Z",
            name: "Tue Meal",
            calories: 2200,
            proteinGrams: 170,
            carbsGrams: 220,
            fatGrams: 65,
          },
        ],
        weights: [],
      }),
    });

    const res = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "get_weekly_adherence",
          arguments: { weekStartDate: "2026-11-30" },
        },
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: {
        structuredContent: {
          daysWithIntake: number;
          totalCaloriesConsumed: number;
          totalCaloriesTarget: number | null;
          calorieDeltaVsTarget: number | null;
        };
      };
    };
    const data = json.result.structuredContent;
    expect(data.daysWithIntake).toBe(2);
    expect(data.totalCaloriesConsumed).toBe(4000);
    expect(data.totalCaloriesTarget).toBe(2000);
    // Only Monday has both intake (1800) and target (2000) -> delta is -200, NOT +2000
    expect(data.calorieDeltaVsTarget).toBe(-200);
  });

  it("supports servingWeightGrams on saved_meals, weightGrams scaling in log_saved_meal, and preserves weightGrams across HC sync", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // 1. Save a meal with servingWeightGrams = 100g
    const saveRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "save_meal",
          arguments: {
            name: "Kirkland Ground Beef",
            servingLabel: "100g cooked",
            servingWeightGrams: 100,
            calories: 200,
            proteinGrams: 28,
            carbsGrams: 0,
            fatGrams: 10,
            fiberGrams: 0,
          },
        },
      }),
    });
    expect(saveRes.status).toBe(200);
    const saveJson = (await saveRes.json()) as {
      result: { structuredContent: { meal: { id: string; servingWeightGrams: number } } };
    };
    expect(saveJson.result.structuredContent.meal.servingWeightGrams).toBe(100);

    // 2. Log 175g via weightGrams -> scales 1.75x
    const logScaledRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "log_saved_meal",
          arguments: {
            name: "Kirkland Ground Beef",
            weightGrams: 175,
            date: "2026-12-02",
          },
        },
      }),
    });
    expect(logScaledRes.status).toBe(200);
    const logScaledJson = (await logScaledRes.json()) as {
      result: {
        isError: boolean;
        structuredContent: {
          id: string;
          servings: number;
          entry: { name: string; calories: number; proteinGrams: number; fatGrams: number; weightGrams: number };
        };
      };
    };
    expect(logScaledJson.result.isError).toBe(false);
    expect(logScaledJson.result.structuredContent.servings).toBe(1.75);
    expect(logScaledJson.result.structuredContent.entry.name).toBe("Kirkland Ground Beef");
    expect(logScaledJson.result.structuredContent.entry.calories).toBe(350);
    expect(logScaledJson.result.structuredContent.entry.proteinGrams).toBe(49);
    expect(logScaledJson.result.structuredContent.entry.fatGrams).toBe(17.5);
    expect(logScaledJson.result.structuredContent.entry.weightGrams).toBe(175);

    // 3. Reject providing both servings and weightGrams
    const bothRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "log_saved_meal",
          arguments: {
            name: "Kirkland Ground Beef",
            servings: 2,
            weightGrams: 175,
          },
        },
      }),
    });
    const bothJson = (await bothRes.json()) as { result: { isError: boolean } };
    expect(bothJson.result.isError).toBe(true);

    // 4. Ack pending write and then sync from Health Connect (without weightGrams) -> weightGrams preserved
    const pendingId = logScaledJson.result.structuredContent.id;
    const ackRes = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [{ id: pendingId, status: "applied", hcRecordId: "hc-beef-175" }],
      }),
    });
    expect(ackRes.status).toBe(200);

    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-beef-175",
            date: "2026-12-02",
            startTime: "2026-12-02T20:00:00Z",
            name: "Kirkland Ground Beef",
            calories: 350,
            proteinGrams: 49,
            carbsGrams: 0,
            fatGrams: 17.5,
            fiberGrams: 0,
          },
        ],
        weights: [],
      }),
    });
    expect(syncRes.status).toBe(200);

    const logRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "get_food_log",
          arguments: { date: "2026-12-02" },
        },
      }),
    });
    const logJson = (await logRes.json()) as {
      result: {
        structuredContent: {
          syncedEntries: Array<{ id: string; weightGrams?: number }>;
        };
      };
    };
    const synced = logJson.result.structuredContent.syncedEntries.find((e) => e.id === "hc-beef-175");
    expect(synced?.weightGrams).toBe(175);
  });

  it("syncs manual target overrides with 4-4-9 calorie auto-adjustment, custom fiber goal, and device saved meals CRUD", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // 1. Set MacroFactor base targets for all days: 2400 kcal (150P / 250C / 80F)
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "update_targets_and_expenditure",
          arguments: {
            targets: {
              allDays: { calories: 2400, proteinGrams: 150, carbsGrams: 250, fatGrams: 80 },
            },
          },
        },
      }),
    });

    // 2. Override ONLY protein (180g) and fiber (35g) via device API -> calories auto-adjust via 4-4-9:
    // 180*4 + 250*4 + 80*9 = 720 + 1000 + 720 = 2440 kcal
    const putRes = await invoke(env, "/api/preferences/targets", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        calories: null,
        proteinGrams: 180,
        carbsGrams: null,
        fatGrams: null,
        fiberGrams: 35,
      }),
    });
    expect(putRes.status).toBe(200);

    // Verify GET /api/status reflects 4-4-9 adjusted calories and custom fiber goal
    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const statusJson = (await statusRes.json()) as {
      target: { calories: number; proteinGrams: number; carbsGrams: number; fatGrams: number; fiberGrams: number };
      baseTarget: { calories: number; proteinGrams: number };
      fiberGoalGrams: number;
    };
    expect(statusJson.target).toEqual({
      calories: 2440,
      proteinGrams: 180,
      carbsGrams: 250,
      fatGrams: 80,
      fiberGrams: 35,
    });
    expect(statusJson.baseTarget.calories).toBe(2400);
    expect(statusJson.baseTarget.proteinGrams).toBe(150);
    expect(statusJson.fiberGoalGrams).toBe(35);

    // Verify MCP get_today_summary sees the exact same 4-4-9 adjusted target and fiber goal
    const mcpRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_today_summary", arguments: {} },
      }),
    });
    const mcpJson = (await mcpRes.json()) as {
      result: { structuredContent: { target: { calories: number; proteinGrams: number; fiberGrams: number } } };
    };
    expect(mcpJson.result.structuredContent.target.calories).toBe(2440);
    expect(mcpJson.result.structuredContent.target.proteinGrams).toBe(180);
    expect(mcpJson.result.structuredContent.target.fiberGrams).toBe(35);

    // Log food on 2026-12-02 and verify get_nutrition_history & get_weekly_adherence also apply the overrides
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Override Test Meal",
            calories: 1000,
            proteinGrams: 80,
            carbsGrams: 100,
            fatGrams: 30,
            date: "2026-12-02",
          },
        },
      }),
    });

    const histRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: {
          name: "get_nutrition_history",
          arguments: { startDate: "2026-12-02", endDate: "2026-12-02" },
        },
      }),
    });
    const histJson = (await histRes.json()) as {
      result: {
        structuredContent: {
          days: Array<{ target: { calories: number; proteinGrams: number; fiberGrams: number } }>;
        };
      };
    };
    expect(histJson.result.structuredContent.days[0]?.target.calories).toBe(2440);
    expect(histJson.result.structuredContent.days[0]?.target.proteinGrams).toBe(180);
    expect(histJson.result.structuredContent.days[0]?.target.fiberGrams).toBe(35);

    const weeklyRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: {
          name: "get_weekly_adherence",
          arguments: { weekStartDate: "2026-11-30" },
        },
      }),
    });
    const weeklyJson = (await weeklyRes.json()) as {
      result: {
        structuredContent: {
          totalCaloriesTarget: number;
          days: Array<{ date: string; targetCalories: number; targetProteinGrams: number }>;
        };
      };
    };
    expect(weeklyJson.result.structuredContent.totalCaloriesTarget).toBe(2440);
    const wed = weeklyJson.result.structuredContent.days.find((d) => d.date === "2026-12-02");
    expect(wed?.targetCalories).toBe(2440);
    expect(wed?.targetProteinGrams).toBe(180);

    // 3. Reset macro overrides back to Auto (keep fiber = 25g) -> returns MacroFactor's 2400 kcal
    await invoke(env, "/api/preferences/targets", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        calories: null,
        proteinGrams: null,
        carbsGrams: null,
        fatGrams: null,
        fiberGrams: 25,
      }),
    });
    const resetStatusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const resetStatus = (await resetStatusRes.json()) as {
      target: { calories: number; proteinGrams: number; fiberGrams: number };
    };
    expect(resetStatus.target.calories).toBe(2400);
    expect(resetStatus.target.proteinGrams).toBe(150);
    expect(resetStatus.target.fiberGrams).toBe(25);

    // 4. Device Saved Meals Manager CRUD: POST upsert + DELETE
    const createMealRes = await invoke(env, "/api/saved-meals", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Fairlife Shake",
        servingLabel: "1 bottle",
        servingWeightGrams: 340,
        calories: 150,
        proteinGrams: 30,
        carbsGrams: 2,
        fatGrams: 2.5,
        fiberGrams: 0,
      }),
    });
    expect(createMealRes.status).toBe(200);
    const createdMeal = (await createMealRes.json()) as { meal: { id: string; servingWeightGrams: number } };
    expect(createdMeal.meal.servingWeightGrams).toBe(340);

    const delMealRes = await invoke(env, `/api/saved-meals/${encodeURIComponent(createdMeal.meal.id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(delMealRes.status).toBe(200);
    const delMealJson = (await delMealRes.json()) as { deleted: boolean };
    expect(delMealJson.deleted).toBe(true);
  });

  it("deduplicates rapid log_food + log_saved_meal calls and returns targetsByDayOfWeek in GET /api/status", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // Configure Mon (dow=0) & Thu (dow=3) targets + all other days
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "update_targets_and_expenditure",
          arguments: {
            targets: [
              { dayOfWeek: 0, calories: 2100, proteinGrams: 130, carbsGrams: 200, fatGrams: 85 },
              { dayOfWeek: 1, calories: 3258, proteinGrams: 128, carbsGrams: 449, fatGrams: 105 },
              { dayOfWeek: 3, calories: 2100, proteinGrams: 130, carbsGrams: 200, fatGrams: 85 },
            ],
          },
        },
      }),
    });

    // Save meal
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "save_meal",
          arguments: {
            name: "Natural Delights Medjool Dates",
            servingWeightGrams: 34,
            calories: 94,
            proteinGrams: 0.7,
            carbsGrams: 25.5,
            fatGrams: 0,
            fiberGrams: 2.6,
          },
        },
      }),
    });

    // Simulate Gemini calling log_food (WITHOUT weightGrams) and immediately calling log_saved_meal (WITH weightGrams)
    const res1 = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Natural Delights Organic Pitted Medjool Dates",
            calories: 94,
            proteinGrams: 0.9,
            carbsGrams: 25.5,
            fatGrams: 0,
            fiberGrams: 2.6,
            date: "2026-12-06",
          },
        },
      }),
    });
    const json1 = (await res1.json()) as {
      result: { structuredContent: { queued: boolean; pendingWriteId: string } };
    };
    expect(json1.result.structuredContent.queued).toBe(true);

    const res2 = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "log_saved_meal",
          arguments: {
            name: "Natural Delights Medjool Dates",
            weightGrams: 34,
            date: "2026-12-06",
          },
        },
      }),
    });
    const json2 = (await res2.json()) as {
      result: { structuredContent: { status: string; deduplicated: boolean; id: string } };
    };
    expect(json2.result.structuredContent.status).toBe("deduplicated");
    expect(json2.result.structuredContent.deduplicated).toBe(true);
    expect(json2.result.structuredContent.id).toBe(json1.result.structuredContent.pendingWriteId);

    // Only 1 entry should exist in food log for 2026-12-06, AND weightGrams: 34 should be preserved
    const logRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "get_food_log", arguments: { date: "2026-12-06" } },
      }),
    });
    const logJson = (await logRes.json()) as {
      result: { structuredContent: { pendingEntries: Array<{ name: string; weightGrams?: number }> } };
    };
    expect(logJson.result.structuredContent.pendingEntries).toHaveLength(1);
    expect(logJson.result.structuredContent.pendingEntries[0]?.weightGrams).toBe(34);
    expect(logJson.result.structuredContent.pendingEntries[0]?.name).toBe(
      "Natural Delights Organic Pitted Medjool Dates",
    );

    // Verify GET /api/status returns targetsByDayOfWeek keyed by 0..6
    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      targetsByDayOfWeek: Record<string, { calories: number; proteinGrams: number }>;
    };
    expect(statusJson.targetsByDayOfWeek["0"]?.calories).toBe(2100);
    expect(statusJson.targetsByDayOfWeek["1"]?.calories).toBe(3258);
    expect(statusJson.targetsByDayOfWeek["3"]?.calories).toBe(2100);
  });

  it("ignores 'Carbs Minus Fiber (g)' when picking fiberCol/carbCol and deduplicates matching Recipes vs Custom Foods", async () => {
    const env = createTestEnv();
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        {
          "Recipe Name": "Hajar's Cookies",
          "Serving Qty": 1,
          "Serving Weight (g)": 65.9,
          "Calories (kcal)": 327.5,
          "Protein (g)": 3.9,
          "Carbs Minus Fiber (g)": 43.4,
          "Carbs (g)": 44,
          "Fat (g)": 15.9,
          "Fiber (g)": 0.6,
        },
      ]),
      "Recipes",
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        {
          "Food Name": "Hajar's Cookies",
          "Serving Qty": 1,
          "Serving Size": "serving",
          "Serving Weight (g)": 65.9,
          "Calories (kcal)": 328,
          "Protein (g)": 4,
          "Carbs (g)": 44,
          "Fat (g)": 16,
          "Fiber (g)": 0.6,
        },
      ]),
      "Custom Foods",
    );

    const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const importRes = await invoke(env, "/api/import/macrofactor-xlsx", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "X-Filename": "MacroFactor-Test.xlsx",
      },
      body: bytes,
    });
    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as { savedMealsImported: number };
    expect(importJson.savedMealsImported).toBe(1);

    const mealsRes = await invoke(env, "/api/saved-meals", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const mealsJson = (await mealsRes.json()) as {
      meals: Array<{
        id: string;
        name: string;
        calories: number;
        carbsGrams: number;
        fiberGrams: number;
        source: string;
      }>;
    };
    expect(mealsJson.meals).toHaveLength(1);
    expect(mealsJson.meals[0]?.name).toBe("Hajar's Cookies");
    expect(mealsJson.meals[0]?.carbsGrams).toBe(44);
    expect(mealsJson.meals[0]?.fiberGrams).toBe(0.6);
    expect(mealsJson.meals[0]?.source).toBe("macrofactor_recipe");
  });

  it("exposes defaultSyncIntervalMinutes=60 and gates allowFastSync on FAST_SYNC_EMAILS", async () => {
    const env = createTestEnv({ FAST_SYNC_EMAILS: "VIP@Example.com, partner@example.com" });
    const { deviceToken: normalToken } = await signInMobileUser(env, {
      sub: "sub-normal",
      email: "regular@example.com",
      name: "Regular User",
    });
    const { deviceToken: vipToken } = await signInMobileUser(env, {
      sub: "sub-vip",
      email: "vip@example.com",
      name: "VIP User",
    });

    const normalRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${normalToken}` },
    });
    expect(normalRes.status).toBe(200);
    const normalJson = (await normalRes.json()) as {
      allowFastSync: boolean;
      defaultSyncIntervalMinutes: number;
    };
    expect(normalJson.allowFastSync).toBe(false);
    expect(normalJson.defaultSyncIntervalMinutes).toBe(60);

    const vipRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${vipToken}` },
    });
    expect(vipRes.status).toBe(200);
    const vipJson = (await vipRes.json()) as {
      allowFastSync: boolean;
      defaultSyncIntervalMinutes: number;
    };
    expect(vipJson.allowFastSync).toBe(true);
    expect(vipJson.defaultSyncIntervalMinutes).toBe(60);
  });
});

describe("Public Web Pages (Landing, Support, Privacy)", () => {
  it("renders GET / with APK download, MCP copy bar, setup tabs, 4-node flow, FAQ, and disclaimer", async () => {
    const env = createTestEnv();
    const res = await invoke(env, "/", { method: "GET" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const html = await res.text();
    expect(html).toContain("/favicon.png");
    expect(html).toContain("/icon-192.png");
    expect(html).toContain('href="/MacroSync.apk"');
    expect(html).toContain("Download Android App (.apk)");
    expect(html).toContain("https://github.com/oissa1/macro-sync");
    expect(html).toContain("https://macros.omarissa.dev/mcp");
    expect(html).toContain("copy-mcp-btn");
    expect(html).toContain("Gemini");
    expect(html).toContain("Claude");
    expect(html).toContain("ChatGPT");
    expect(html).toContain("MacroFactor");
    expect(html).toContain("Health Connect");
    expect(html).toContain("one source per day");
    expect(html).toContain(".xlsx");
    expect(html).toContain('href="/support"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain("Stronger By Science Technologies LLC");
  });

  it("renders GET /support without SUPPORT_URL (and ignores non-https values) with GitHub CTA and coming-soon note", async () => {
    const envUnset = createTestEnv();
    const resUnset = await invoke(envUnset, "/support", { method: "GET" });
    expect(resUnset.status).toBe(200);
    expect(resUnset.headers.get("Content-Type")).toContain("text/html");
    const htmlUnset = await resUnset.text();
    expect(htmlUnset).toContain("Support MacroSync");
    expect(htmlUnset).toContain("MIT License");
    expect(htmlUnset).toContain("Star on GitHub");
    expect(htmlUnset).toContain("coming soon");
    expect(htmlUnset).not.toContain("Leave a Tip / Support MacroSync");

    const envInvalid = createTestEnv({ SUPPORT_URL: "javascript:alert(1)" });
    const resInvalid = await invoke(envInvalid, "/support", { method: "GET" });
    expect(resInvalid.status).toBe(200);
    const htmlInvalid = await resInvalid.text();
    expect(htmlInvalid).not.toContain("javascript:alert(1)");
    expect(htmlInvalid).not.toContain("Leave a Tip / Support MacroSync");
    expect(htmlInvalid).toContain("coming soon");

    const envHttp = createTestEnv({ SUPPORT_URL: "http://example.com/tip" });
    const resHttp = await invoke(envHttp, "/support", { method: "GET" });
    expect(resHttp.status).toBe(200);
    const htmlHttp = await resHttp.text();
    expect(htmlHttp).not.toContain("http://example.com/tip");
    expect(htmlHttp).toContain("coming soon");
  });

  it("redirects GET /support (302) directly to SUPPORT_URL when it is a valid https:// URL", async () => {
    const env = createTestEnv({ SUPPORT_URL: "https://ko-fi.com/macrosync" });
    const res = await invoke(env, "/support", { method: "GET" });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://ko-fi.com/macrosync");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("redirects GET and HEAD /MacroSync.apk (302) to the latest GitHub Releases APK", async () => {
    const env = createTestEnv();
    const expectedUrl = "https://github.com/oissa1/macro-sync/releases/latest/download/MacroSync.apk";

    const getRes = await invoke(env, "/MacroSync.apk", { method: "GET" });
    expect(getRes.status).toBe(302);
    expect(getRes.headers.get("Location")).toBe(expectedUrl);
    expect(getRes.headers.get("Cache-Control")).toBe("no-store");

    const headRes = await invoke(env, "/MacroSync.apk", { method: "HEAD" });
    expect(headRes.status).toBe(302);
    expect(headRes.headers.get("Location")).toBe(expectedUrl);
    expect(headRes.headers.get("Cache-Control")).toBe("no-store");
  });

  it("renders GET /privacy with all Google OAuth verification disclosures", async () => {
    const env = createTestEnv();
    const res = await invoke(env, "/privacy", { method: "GET" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("MacroSync Privacy Policy");
    expect(html).toContain("Google subject ID, email address, and display name");
    expect(html).toContain("Cloudflare D1");
    expect(html).toContain("never sold or shared with third parties");
    expect(html).toContain("revoke access or sign out at any time");
  });

  it("rate limits excessive per-IP requests on /oauth/register while isolating different IPs", async () => {
    resetRateLimitStoreForTests();
    try {
      const env = createTestEnv();
      const ipA = "198.51.100.10";
      const ipB = "198.51.100.11";

      for (let i = 0; i < 20; i++) {
        const res = await invoke(env, "/oauth/register", {
          method: "POST",
          headers: {
            "CF-Connecting-IP": ipA,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        });
        expect(res.status).not.toBe(429);
      }

      const blocked = await invoke(env, "/oauth/register", {
        method: "POST",
        headers: {
          "CF-Connecting-IP": ipA,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(blocked.status).toBe(429);
      const retryAfter = Number(blocked.headers.get("Retry-After"));
      expect(Number.isFinite(retryAfter) && retryAfter > 0).toBe(true);
      const blockedJson = (await blocked.json()) as { ok: boolean; error: string };
      expect(blockedJson.ok).toBe(false);

      // Different IP is unaffected
      const otherIpRes = await invoke(env, "/oauth/register", {
        method: "POST",
        headers: {
          "CF-Connecting-IP": ipB,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(otherIpRes.status).not.toBe(429);
    } finally {
      resetRateLimitStoreForTests();
    }
  });
});

describe("Full-History Daily Macros, Expenditure Range & Weight Deduplication", () => {
  it("parses daily macro totals from Calories & Macros, Quick Export, and Micronutrients while skipping Food Log", () => {
    const wb = XLSX.utils.book_new();

    // Food Log sheet should be skipped entirely (must not pollute dailyNutritionByDate)
    const foodLogSheet = XLSX.utils.json_to_sheet([
      {
        Date: "2026-01-10",
        "Food Name": "Chicken Breast",
        "Calories (kcal)": 300,
        "Protein (g)": 60,
        "Carbs (g)": 0,
        "Fat (g)": 6,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, foodLogSheet, "Food Log");

    // Quick Export runs before Calories & Macros; dedicated sheet should win on overlap
    const quickExportSheet = XLSX.utils.json_to_sheet([
      {
        Date: "2026-01-10",
        Calories: 1999,
        "Protein (g)": 100,
        "Carbs (g)": 200,
        "Fat (g)": 60,
        "Target Calories": 2400,
        "Target Protein (g)": 180,
        "Target Carbs (g)": 260,
        "Target Fat (g)": 70,
      },
      {
        Date: "2026-01-11",
        Calories: 2300,
        "Protein (g)": 175,
        "Carbs (g)": 240,
        "Fat (g)": 72,
        "Target Calories": 2400,
        "Target Protein (g)": 180,
        "Target Carbs (g)": 260,
        "Target Fat (g)": 70,
      },
      {
        Date: "2026-01-12",
        Calories: 0,
        "Protein (g)": 0,
        "Carbs (g)": 0,
        "Fat (g)": 0,
        "Target Calories": 2400,
        "Target Protein (g)": 180,
        "Target Carbs (g)": 260,
        "Target Fat (g)": 70,
      },
      {
        Date: "2026-01-13",
        Calories: null,
        "Protein (g)": null,
        "Carbs (g)": null,
        "Fat (g)": null,
        "Target Calories": 2400,
        "Target Protein (g)": 180,
        "Target Carbs (g)": 260,
        "Target Fat (g)": 70,
      },
      {
        Date: "2026-01-14",
        Calories: 2100,
        "Protein (g)": -5,
        "Carbs (g)": 200,
        "Fat (g)": 60,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, quickExportSheet, "Quick Export");

    // Dedicated Calories & Macros sheet overrides Quick Export on 2026-01-10
    const macrosSheet = XLSX.utils.json_to_sheet([
      {
        Date: "2026-01-10",
        "Calories (kcal)": 2500.44,
        "Protein (g)": 190.26,
        "Carbs (g)": 260.14,
        "Fat (g)": 78.89,
      },
      {
        Date: "2026-01-15",
        "Calories (kcal)": 2200,
        "Protein (g)": 160,
        "Carbs (g)": 230,
        "Fat (g)": 65,
        "Fiber (g)": 41.2,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, macrosSheet, "Calories & Macros");

    // Micronutrients sheet fills missing fiber/micros without overwriting existing fiber > 0
    const microsSheet = XLSX.utils.json_to_sheet([
      {
        Date: "2026-01-10",
        "Fiber (g)": 33.5,
        "Sodium (mg)": 2450.2,
        "Saturated Fat (g)": 22.1,
        "Sugars (g)": 48.7,
      },
      {
        Date: "2026-01-15",
        "Fiber (g)": 12.0,
        "Sodium (mg)": 1800,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, microsSheet, "Micronutrients");

    // Sheet with only target columns must NOT create dailyNutritionByDate rows
    const targetsOnlySheet = XLSX.utils.json_to_sheet([
      {
        Date: "2026-01-20",
        "Target Calories": 2400,
        "Target Protein (g)": 180,
        "Target Carbs (g)": 260,
        "Target Fat (g)": 70,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, targetsOnlySheet, "Target History");

    const xlsxBytes = new Uint8Array(
      XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer,
    );
    const parsed = parseMacroFactorWorkbook(xlsxBytes, "macrofactor.xlsx");

    expect(Array.from(parsed.dailyNutritionByDate.keys()).sort()).toEqual([
      "2026-01-10",
      "2026-01-11",
      "2026-01-15",
    ]);
    expect(parsed.dailyNutritionByDate.get("2026-01-10")).toEqual({
      calories: 2500.4,
      proteinGrams: 190.3,
      carbsGrams: 260.1,
      fatGrams: 78.9,
      fiberGrams: 33.5,
      sodiumMg: 2450.2,
      saturatedFatGrams: 22.1,
      sugarGrams: 48.7,
    });
    expect(parsed.dailyNutritionByDate.get("2026-01-11")).toEqual({
      calories: 2300,
      proteinGrams: 175,
      carbsGrams: 240,
      fatGrams: 72,
      fiberGrams: 0,
    });
    expect(parsed.dailyNutritionByDate.get("2026-01-15")).toEqual({
      calories: 2200,
      proteinGrams: 160,
      carbsGrams: 230,
      fatGrams: 65,
      fiberGrams: 41.2,
      sodiumMg: 1800,
    });
    expect(parsed.dailyNutritionByDate.has("2026-01-12")).toBe(false);
    expect(parsed.dailyNutritionByDate.has("2026-01-13")).toBe(false);
    expect(parsed.dailyNutritionByDate.has("2026-01-14")).toBe(false);
    expect(parsed.dailyNutritionByDate.has("2026-01-20")).toBe(false);

    // Food Log row is parsed into foodLogEntries without polluting dailyNutritionByDate
    expect(parsed.foodLogEntries).toHaveLength(1);
    expect(parsed.foodLogEntries[0]).toMatchObject({
      id: "mf-xlsx-food-2026-01-10-0001",
      date: "2026-01-10",
      name: "Chicken Breast",
      calories: 300,
      proteinGrams: 60,
      carbsGrams: 0,
      fatGrams: 6,
    });
  });

  it("imports xlsx daily totals without double-counting HC, protects them from reconciliation, and blocks edit/delete", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          isError?: boolean;
          structuredContent?: Record<string, unknown>;
          content?: Array<{ type: string; text: string }>;
        };
      };
    };

    const todayStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        {
          Date: "2026-02-02",
          "Calories (kcal)": 2100,
          "Protein (g)": 160,
          "Carbs (g)": 210,
          "Fat (g)": 65,
        },
        {
          Date: "2026-02-03",
          "Calories (kcal)": 2400,
          "Protein (g)": 180,
          "Carbs (g)": 250,
          "Fat (g)": 75,
        },
        {
          Date: todayStr,
          "Calories (kcal)": 9999,
          "Protein (g)": 500,
          "Carbs (g)": 500,
          "Fat (g)": 500,
        },
      ]),
      "Calories & Macros",
    );
    const xlsxBytes = new Uint8Array(
      XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer,
    );

    const importRes = await invoke(env, "/api/import/macrofactor-xlsx", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "X-Filename": "all-time.xlsx",
      },
      body: xlsxBytes,
    });
    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as {
      ok: boolean;
      nutritionDaysImported: number;
      nutritionRows: number;
    };
    expect(importJson.ok).toBe(true);
    expect(importJson.nutritionDaysImported).toBe(3);
    expect(importJson.nutritionRows).toBe(3);

    // Sync HC meal on 2026-02-03 and todayStr, with reconciliation window covering 2026-02-02..2026-02-03
    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        windowStartDate: "2026-02-02",
        windowEndDate: "2026-02-03",
        nutrition: [
          {
            hcRecordId: "hc-feb03-1",
            date: "2026-02-03",
            startTime: "2026-02-03T18:00:00Z",
            name: "Steak & Rice",
            calories: 850,
            proteinGrams: 70,
            carbsGrams: 80,
            fatGrams: 25,
            sourceApp: "com.sbs.strength",
          },
          {
            hcRecordId: "hc-today-1",
            date: todayStr,
            startTime: `${todayStr}T12:00:00Z`,
            name: "Today Oats",
            calories: 450,
            proteinGrams: 30,
            carbsGrams: 60,
            fatGrams: 10,
            sourceApp: "com.sbs.strength",
          },
        ],
        weights: [],
      }),
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as { deletedNutrition: number };
    // mf-xlsx-daily-2026-02-02 must NOT be deleted by reconciliation
    expect(syncJson.deletedNutrition).toBe(0);

    // get_nutrition_history: 2026-02-02 uses xlsx, 2026-02-03 uses HC only (no double-count)
    const histRes = await callMcp("get_nutrition_history", {
      startDate: "2026-02-02",
      endDate: "2026-02-03",
    });
    const histDays = (histRes.result.structuredContent?.days ?? []) as Array<{
      date: string;
      entryCount: number;
      consumed: { calories: number; proteinGrams: number };
    }>;
    expect(histDays).toHaveLength(2);
    expect(histDays[0]).toMatchObject({
      date: "2026-02-02",
      entryCount: 1,
      consumed: { calories: 2100, proteinGrams: 160 },
    });
    expect(histDays[1]).toMatchObject({
      date: "2026-02-03",
      entryCount: 1,
      consumed: { calories: 850, proteinGrams: 70 },
    });

    // get_weekly_adherence: 2026-02-02 (xlsx) + 2026-02-03 (HC only)
    const weeklyRes = await callMcp("get_weekly_adherence", { weekStartDate: "2026-02-02" });
    expect(weeklyRes.result.structuredContent?.daysWithIntake).toBe(2);
    expect(weeklyRes.result.structuredContent?.totalCaloriesConsumed).toBe(2950);

    // get_today_summary & get_food_log on xlsx-only day show xlsx daily total
    const feb02Summary = await callMcp("get_today_summary", { date: "2026-02-02" });
    expect((feb02Summary.result.structuredContent?.consumed as { calories: number }).calories).toBe(2100);
    const feb02Log = await callMcp("get_food_log", { date: "2026-02-02" });
    expect(feb02Log.result.structuredContent?.syncedEntries).toHaveLength(1);
    expect(
      (feb02Log.result.structuredContent?.syncedEntries as Array<{ id: string }>)[0]?.id,
    ).toBe("mf-xlsx-daily-2026-02-02");

    // get_today_summary & get_food_log on overlapping day exclude xlsx row
    const feb03Summary = await callMcp("get_today_summary", { date: "2026-02-03" });
    expect((feb03Summary.result.structuredContent?.consumed as { calories: number }).calories).toBe(850);
    const feb03Log = await callMcp("get_food_log", { date: "2026-02-03" });
    expect(
      (feb03Log.result.structuredContent?.syncedEntries as Array<{ id: string }>).map((e) => e.id),
    ).toEqual(["hc-feb03-1"]);

    // /api/status excludes xlsx row on todayStr when HC entry exists
    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { consumed: { calories: number } };
    expect(statusJson.consumed.calories).toBe(450);

    // delete_food & edit_food reject mf-xlsx-daily-% rows
    const delRes = await callMcp("delete_food", { id: "mf-xlsx-daily-2026-02-02" });
    expect(delRes.result.isError).toBe(true);
    expect(delRes.result.content?.[0]?.text).toContain("Imported MacroFactor spreadsheet entries");

    const editRes = await callMcp("edit_food", { id: "mf-xlsx-daily-2026-02-02", calories: 1900 });
    expect(editRes.result.isError).toBe(true);
    expect(editRes.result.content?.[0]?.text).toContain("Imported MacroFactor spreadsheet entries");
  });

  it("lifts the 365-day cap on get_targets_and_expenditure and supports startDate/endDate", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { user } = await signInMobileUser(env);

    const nowIso = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO expenditure_history (user_id, date, expenditure_kcal, trend_weight_kg, scale_weight_kg, updated_at)
         VALUES (?, '2024-06-01', 2600, 88.0, 88.5, ?)`,
      ).bind(user.id, nowIso),
      env.DB.prepare(
        `INSERT INTO expenditure_history (user_id, date, expenditure_kcal, trend_weight_kg, scale_weight_kg, updated_at)
         VALUES (?, '2025-06-01', 2700, 82.0, 82.2, ?)`,
      ).bind(user.id, nowIso),
      env.DB.prepare(
        `INSERT INTO expenditure_history (user_id, date, expenditure_kcal, trend_weight_kg, scale_weight_kg, updated_at)
         VALUES (?, '2026-12-10', 2800, 72.5, 72.3, ?)`,
      ).bind(user.id, nowIso),
    ]);

    const callMcp = async (args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_targets_and_expenditure", arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          isError?: boolean;
          structuredContent?: { expenditureHistory: Array<{ date: string; expenditureKcal: number }> };
        };
      };
    };

    // days > 365 works
    const overYear = await callMcp({ days: 1000 });
    expect(overYear.result.isError).not.toBe(true);
    expect(overYear.result.structuredContent?.expenditureHistory.map((r) => r.date)).toEqual([
      "2026-12-10",
      "2025-06-01",
      "2024-06-01",
    ]);

    // startDate/endDate range works (and ignores days)
    const rangeRes = await callMcp({
      startDate: "2024-01-01",
      endDate: "2025-12-31",
      days: 1,
    });
    expect(rangeRes.result.isError).not.toBe(true);
    expect(rangeRes.result.structuredContent?.expenditureHistory.map((r) => r.date)).toEqual([
      "2025-06-01",
      "2024-06-01",
    ]);

    // Validation errors
    expect((await callMcp({ startDate: "not-a-date" })).result.isError).toBe(true);
    expect((await callMcp({ startDate: "2026-01-01", endDate: "2025-01-01" })).result.isError).toBe(true);
  });

  it("deduplicates overlapping scale weights prioritizing direct scale apps and keeps spreadsheet trend weights", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { user, deviceToken } = await signInMobileUser(env);

    const nowIso = new Date().toISOString();
    await env.DB.batch([
      // Historical date: xlsx only
      env.DB.prepare(
        `INSERT INTO weight_entries (user_id, id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
         VALUES (?, 'mf-xlsx-2026-01-10', '2026-01-10', '2026-01-10T00:00:00Z', 89.0, 'macrofactor-xlsx', 0, ?)`,
      ).bind(user.id, nowIso),
      // Overlapping date 2026-12-15: xlsx + MacroFactor + two Renpho weigh-ins (latest Renpho must win)
      env.DB.prepare(
        `INSERT INTO weight_entries (user_id, id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
         VALUES (?, 'mf-xlsx-2026-12-15', '2026-12-15', '2026-12-15T23:59:59Z', 73.5, 'macrofactor-xlsx', 0, ?)`,
      ).bind(user.id, nowIso),
      env.DB.prepare(
        `INSERT INTO weight_entries (user_id, id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
         VALUES (?, 'hc-mf-2026-12-15', '2026-12-15', '2026-12-15T20:00:00Z', 73.2, 'com.sbs.strength', 0, ?)`,
      ).bind(user.id, nowIso),
      env.DB.prepare(
        `INSERT INTO weight_entries (user_id, id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
         VALUES (?, 'hc-renpho-am', '2026-12-15', '2026-12-15T07:00:00Z', 72.8, 'com.renpho.health', 0, ?)`,
      ).bind(user.id, nowIso),
      env.DB.prepare(
        `INSERT INTO weight_entries (user_id, id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
         VALUES (?, 'hc-renpho-pm', '2026-12-15', '2026-12-15T08:00:00Z', 72.6, 'com.renpho.health', 0, ?)`,
      ).bind(user.id, nowIso),
      // Trend weights from spreadsheet
      env.DB.prepare(
        `INSERT INTO expenditure_history (user_id, date, expenditure_kcal, trend_weight_kg, scale_weight_kg, updated_at)
         VALUES (?, '2026-12-15', 2750, 73.1, 73.5, ?)`,
      ).bind(user.id, nowIso),
    ]);

    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { result: { structuredContent: Record<string, unknown> } };
    };

    const weightRes = await callMcp("get_weight_history", {
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
    const scaleWeights = weightRes.result.structuredContent.scaleWeights as Array<{
      id: string;
      date: string;
      weightKg: number;
      sourceApp: string;
    }>;
    expect(scaleWeights).toHaveLength(2);
    expect(scaleWeights[0]).toMatchObject({
      id: "mf-xlsx-2026-01-10",
      date: "2026-01-10",
      weightKg: 89.0,
      sourceApp: "macrofactor-xlsx",
    });
    expect(scaleWeights[1]).toMatchObject({
      id: "hc-renpho-pm",
      date: "2026-12-15",
      weightKg: 72.6,
      sourceApp: "com.renpho.health",
    });

    const trendWeights = weightRes.result.structuredContent.trendWeights as Array<{
      date: string;
      trendWeightKg: number;
    }>;
    expect(trendWeights).toEqual([
      expect.objectContaining({ date: "2026-12-15", trendWeightKg: 73.1 }),
    ]);

    // get_today_summary also picks Renpho over MacroFactor and xlsx
    const summaryRes = await callMcp("get_today_summary", { date: "2026-12-15" });
    expect(summaryRes.result.structuredContent.latestScaleWeight).toMatchObject({
      date: "2026-12-15",
      weightKg: 72.6,
      sourceApp: "com.renpho.health",
    });

    // /api/status also picks Renpho over MacroFactor and xlsx
    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      latestWeightKg: number;
      latestTrendWeightKg: number;
    };
    expect(statusJson.latestWeightKg).toBe(72.6);
    expect(statusJson.latestTrendWeightKg).toBe(73.1);
  });
});

describe("Item-Level Food Log Import & search_food_history Tool", () => {
  it("parses Food Log time formats, 0-kcal items, serving weights, micros, and deterministic IDs", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        {
          Date: "2026-03-01",
          Time: 0.3125, // 07:30:00
          "Food Name": "Black Coffee",
          "Serving Weight (g)": 240,
          "Calories (kcal)": 0,
          "Protein (g)": 0,
          "Carbs (g)": 0,
          "Fat (g)": 0,
          "Sodium (mg)": 5,
        },
        {
          Date: "2026-03-01",
          Time: "12:15 PM",
          "Food Name": "Turkey Sandwich",
          "Serving Weight (g)": 185.44,
          "Calories (kcal)": 520.26,
          "Protein (g)": 42.1,
          "Carbs (g)": 48,
          "Fat (g)": 16,
          "Fiber (g)": 6.5,
          "Sodium (mg)": 980,
          "Saturated Fat (g)": 4.2,
          "Sugars (g)": 5.1,
        },
        {
          Date: "2026-03-01",
          Time: "19:45:30",
          "Food Name": "Greek Yogurt",
          "Calories (kcal)": 150,
          "Protein (g)": 20,
          "Carbs (g)": 8,
          "Fat (g)": 4,
        },
        {
          Date: "2026-03-02",
          Time: null,
          "Food Name": "Electrolyte Packet",
          "Calories (kcal)": 0,
          "Protein (g)": 0,
          "Carbs (g)": 0,
          "Fat (g)": 0,
          "Sodium (mg)": 1000,
        },
        {
          Date: "2026-03-02",
          Time: "09:00",
          "Food Name": "Invalid Negative Row",
          "Calories (kcal)": -10,
          "Protein (g)": 5,
          "Carbs (g)": 5,
          "Fat (g)": 1,
        },
        {
          Date: "2026-03-02",
          Time: "09:00",
          "Food Name": "   ",
          "Calories (kcal)": 100,
          "Protein (g)": 5,
          "Carbs (g)": 5,
          "Fat (g)": 1,
        },
      ]),
      "Food Log",
    );

    const xlsxBytes = new Uint8Array(
      XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer,
    );
    const parsed = parseMacroFactorWorkbook(xlsxBytes, "all-time.xlsx");

    expect(parsed.dailyNutritionByDate.size).toBe(0);
    expect(parsed.foodLogEntries).toHaveLength(4);
    expect(parsed.foodLogEntries[0]).toEqual({
      id: "mf-xlsx-food-2026-03-01-0001",
      date: "2026-03-01",
      startTime: "2026-03-01T07:30:00Z",
      name: "Black Coffee",
      brand: null,
      servingLabel: null,
      calories: 0,
      proteinGrams: 0,
      carbsGrams: 0,
      fatGrams: 0,
      fiberGrams: 0,
      weightGrams: 240,
      sodiumMg: 5,
      saturatedFatGrams: null,
      sugarGrams: null,
    });
    expect(parsed.foodLogEntries[1]).toEqual({
      id: "mf-xlsx-food-2026-03-01-0002",
      date: "2026-03-01",
      startTime: "2026-03-01T12:15:00Z",
      name: "Turkey Sandwich",
      brand: null,
      servingLabel: null,
      calories: 520.3,
      proteinGrams: 42.1,
      carbsGrams: 48,
      fatGrams: 16,
      fiberGrams: 6.5,
      weightGrams: 185.4,
      sodiumMg: 980,
      saturatedFatGrams: 4.2,
      sugarGrams: 5.1,
    });
    expect(parsed.foodLogEntries[2]).toMatchObject({
      id: "mf-xlsx-food-2026-03-01-0003",
      startTime: "2026-03-01T19:45:30Z",
      name: "Greek Yogurt",
      weightGrams: null,
    });
    expect(parsed.foodLogEntries[3]).toMatchObject({
      id: "mf-xlsx-food-2026-03-02-0001",
      startTime: "2026-03-02T00:00:00Z",
      name: "Electrolyte Packet",
      calories: 0,
      sodiumMg: 1000,
    });
  });

  it("enforces 3-tier precedence, multi-row batching, partial re-import replacement, and blocks edit/delete on mf-xlsx-food rows", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          isError?: boolean;
          structuredContent?: Record<string, unknown>;
          content?: Array<{ type: string; text: string }>;
        };
      };
    };

    // 13 Food Log rows (> 5 per multi-row INSERT -> exercises 3 multi-row statements) across 2026-04-06..2026-04-08
    const foodLogRows = [];
    for (let i = 1; i <= 5; i++) {
      foodLogRows.push({
        Date: "2026-04-06",
        Time: `0${i + 6}:00`,
        "Food Name": `Mon Item ${i}`,
        "Calories (kcal)": 300,
        "Protein (g)": 25,
        "Carbs (g)": 30,
        "Fat (g)": 8,
      });
    }
    for (let i = 1; i <= 4; i++) {
      foodLogRows.push({
        Date: "2026-04-07",
        Time: `1${i}:00`,
        "Food Name": `Tue Item ${i}`,
        "Calories (kcal)": 400,
        "Protein (g)": 30,
        "Carbs (g)": 40,
        "Fat (g)": 10,
      });
    }
    for (let i = 1; i <= 4; i++) {
      foodLogRows.push({
        Date: "2026-04-08",
        Time: `1${i}:00`,
        "Food Name": `Wed Item ${i}`,
        "Calories (kcal)": 500,
        "Protein (g)": 35,
        "Carbs (g)": 45,
        "Fat (g)": 12,
      });
    }

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(foodLogRows), "Food Log");
    // Calories & Macros covers 2026-04-06 (suppressed by Food Log) AND 2026-04-09 (fallback daily total)
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { Date: "2026-04-06", "Calories (kcal)": 9999, "Protein (g)": 999, "Carbs (g)": 999, "Fat (g)": 999 },
        { Date: "2026-04-09", "Calories (kcal)": 2250, "Protein (g)": 170, "Carbs (g)": 220, "Fat (g)": 70 },
      ]),
      "Calories & Macros",
    );

    const importRes = await invoke(env, "/api/import/macrofactor-xlsx", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "X-Filename": "full.xlsx",
      },
      body: new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer),
    });
    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as {
      ok: boolean;
      foodLogEntriesImported: number;
      foodLogDaysImported: number;
      nutritionDaysImported: number;
    };
    expect(importJson).toMatchObject({
      ok: true,
      foodLogEntriesImported: 13,
      foodLogDaysImported: 3,
      nutritionDaysImported: 2,
    });

    // Also sync a Health Connect entry on 2026-04-08 (Tier 0 must beat Tier 1 Food Log)
    await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-apr08-live",
            date: "2026-04-08",
            startTime: "2026-04-08T19:00:00Z",
            name: "Live HC Dinner",
            calories: 777,
            proteinGrams: 55,
            carbsGrams: 60,
            fatGrams: 28,
            sourceApp: "com.sbs.strength",
          },
        ],
      }),
    });

    // Verify 3-tier precedence in get_nutrition_history:
    // 2026-04-06 = Tier 1 Food Log (1500 kcal, 5 items)
    // 2026-04-07 = Tier 1 Food Log (1600 kcal, 4 items)
    // 2026-04-08 = Tier 0 HC (777 kcal, 1 item)
    // 2026-04-09 = Tier 2 Daily Total (2250 kcal, 1 item)
    const histRes = await callMcp("get_nutrition_history", {
      startDate: "2026-04-06",
      endDate: "2026-04-09",
    });
    const days = histRes.result.structuredContent?.days as Array<{
      date: string;
      entryCount: number;
      consumed: { calories: number };
    }>;
    expect(days.map((d) => ({ date: d.date, count: d.entryCount, cal: d.consumed.calories }))).toEqual([
      { date: "2026-04-06", count: 5, cal: 1500 },
      { date: "2026-04-07", count: 4, cal: 1600 },
      { date: "2026-04-08", count: 1, cal: 777 },
      { date: "2026-04-09", count: 1, cal: 2250 },
    ]);

    // Verify get_weekly_adherence matches 3-tier totals: 1500 + 1600 + 777 + 2250 = 6127
    const weeklyRes = await callMcp("get_weekly_adherence", { weekStartDate: "2026-04-06" });
    expect(weeklyRes.result.structuredContent?.daysWithIntake).toBe(4);
    expect(weeklyRes.result.structuredContent?.totalCaloriesConsumed).toBe(6127);

    // Verify get_food_log & get_today_summary show HC on 2026-04-08 and Food Log on 2026-04-06
    const apr08Log = await callMcp("get_food_log", { date: "2026-04-08" });
    expect((apr08Log.result.structuredContent?.syncedEntries as Array<{ id: string }>).map((e) => e.id)).toEqual([
      "hc-apr08-live",
    ]);
    const apr06Summary = await callMcp("get_today_summary", { date: "2026-04-06" });
    expect((apr06Summary.result.structuredContent?.consumed as { calories: number }).calories).toBe(1500);
    expect(apr06Summary.result.structuredContent?.meals).toHaveLength(5);

    // Verify partial re-import replaces ONLY dates in the new Food Log (2026-04-07 -> 1 item) and preserves 2026-04-06
    const wbPartial = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wbPartial,
      XLSX.utils.json_to_sheet([
        {
          Date: "2026-04-07",
          Time: "12:00",
          "Food Name": "Updated Tue Only Item",
          "Calories (kcal)": 600,
          "Protein (g)": 40,
          "Carbs (g)": 50,
          "Fat (g)": 20,
        },
      ]),
      "Food Log",
    );
    const partialRes = await invoke(env, "/api/import/macrofactor-xlsx", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "X-Filename": "partial.xlsx",
      },
      body: new Uint8Array(XLSX.write(wbPartial, { type: "array", bookType: "xlsx" }) as ArrayBuffer),
    });
    expect(partialRes.status).toBe(200);

    const apr06After = await callMcp("get_food_log", { date: "2026-04-06" });
    expect(apr06After.result.structuredContent?.syncedEntries).toHaveLength(5);
    const apr07After = await callMcp("get_food_log", { date: "2026-04-07" });
    expect(apr07After.result.structuredContent?.syncedEntries).toHaveLength(1);
    expect(
      (apr07After.result.structuredContent?.syncedEntries as Array<{ name: string }>)[0]?.name,
    ).toBe("Updated Tue Only Item");

    // Verify delete_food & edit_food reject mf-xlsx-food-% entries
    const delRes = await callMcp("delete_food", { id: "mf-xlsx-food-2026-04-06-0001" });
    expect(delRes.result.isError).toBe(true);
    expect(delRes.result.content?.[0]?.text).toContain("Imported MacroFactor spreadsheet entries");
    const editRes = await callMcp("edit_food", { id: "mf-xlsx-food-2026-04-06-0001", calories: 100 });
    expect(editRes.result.isError).toBe(true);
    expect(editRes.result.content?.[0]?.text).toContain("Imported MacroFactor spreadsheet entries");
  });

  it("supports search_food_history rankings, wildcard-safe search, date filters, and HC/daily-total deduplication", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { user } = await signInMobileUser(env);
    const nowIso = new Date().toISOString();

    await env.DB.batch([
      // Historical Food Log items (Tier 1)
      env.DB.prepare(
        `INSERT INTO nutrition_entries (user_id, id, date, start_time, name, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, source_app, deleted, updated_at)
         VALUES (?, 'mf-xlsx-food-2026-01-05-0001', '2026-01-05', '2026-01-05T08:00:00Z', 'Protein Oats', 400, 35, 50, 7, 8, 90, 200, 'macrofactor-xlsx', 0, ?)`,
      ).bind(user.id, nowIso),
      env.DB.prepare(
        `INSERT INTO nutrition_entries (user_id, id, date, start_time, name, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, source_app, deleted, updated_at)
         VALUES (?, 'mf-xlsx-food-2026-01-06-0001', '2026-01-06', '2026-01-06T08:00:00Z', 'Protein Oats', 420, 38, 52, 7, 9, 95, 220, 'macrofactor-xlsx', 0, ?)`,
      ).bind(user.id, nowIso),
      env.DB.prepare(
        `INSERT INTO nutrition_entries (user_id, id, date, start_time, name, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, source_app, deleted, updated_at)
         VALUES (?, 'mf-xlsx-food-2026-01-06-0002', '2026-01-06', '2026-01-06T12:00:00Z', '2% Milk_Bar', 200, 10, 18, 9, 0, 240, 1500, 'macrofactor-xlsx', 0, ?)`,
      ).bind(user.id, nowIso),
      // Daily summary row (Tier 2) — MUST be excluded from search_food_history
      env.DB.prepare(
        `INSERT INTO nutrition_entries (user_id, id, date, start_time, name, calories, protein_g, carbs_g, fat_g, fiber_g, source_app, deleted, updated_at)
         VALUES (?, 'mf-xlsx-daily-2026-01-07', '2026-01-07', '2026-01-07T00:00:00Z', 'MacroFactor Daily Total', 2500, 180, 250, 75, 35, 'macrofactor-xlsx', 0, ?)`,
      ).bind(user.id, nowIso),
      // Overlapping date 2026-12-01: Food Log row MUST be suppressed by Health Connect row
      env.DB.prepare(
        `INSERT INTO nutrition_entries (user_id, id, date, start_time, name, calories, protein_g, carbs_g, fat_g, fiber_g, source_app, deleted, updated_at)
         VALUES (?, 'mf-xlsx-food-2026-12-01-0001', '2026-12-01', '2026-12-01T08:00:00Z', 'Protein Oats', 400, 35, 50, 7, 8, 'macrofactor-xlsx', 0, ?)`,
      ).bind(user.id, nowIso),
      env.DB.prepare(
        `INSERT INTO nutrition_entries (user_id, id, date, start_time, name, calories, protein_g, carbs_g, fat_g, fiber_g, source_app, deleted, updated_at)
         VALUES (?, 'hc-dec01-1', '2026-12-01', '2026-12-01T08:05:00Z', 'Protein Oats', 410, 36, 51, 7, 8, 'com.sbs.strength', 0, ?)`,
      ).bind(user.id, nowIso),
      env.DB.prepare(
        `INSERT INTO nutrition_entries (user_id, id, date, start_time, name, calories, protein_g, carbs_g, fat_g, fiber_g, source_app, deleted, updated_at)
         VALUES (?, 'hc-dec01-2', '2026-12-01', '2026-12-01T19:00:00Z', 'Ribeye Steak', 900, 80, 0, 62, 0, 'com.sbs.strength', 0, ?)`,
      ).bind(user.id, nowIso),
    ]);

    const callMcp = async (args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "search_food_history", arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: { isError?: boolean; structuredContent?: Record<string, unknown> };
      };
    };

    // All-time ranked by count: Protein Oats = 3 (NOT 4!), daily total excluded
    const topCount = await callMcp({ sortBy: "count", limit: 10 });
    expect(topCount.result.isError).not.toBe(true);
    expect(topCount.result.structuredContent).toMatchObject({
      totalMatchingEntries: 5,
      totalMatchingDays: 3,
      uniqueFoods: 3,
      earliestDate: "2026-01-05",
      latestDate: "2026-12-01",
    });
    const foods = topCount.result.structuredContent?.foods as Array<{
      name: string;
      timesLogged: number;
      daysLogged: number;
      totalProteinGrams: number;
      totalSodiumMg: number;
    }>;
    expect(foods[0]).toMatchObject({
      name: "Protein Oats",
      timesLogged: 3,
      daysLogged: 3,
      totalProteinGrams: 109,
    });

    // Ranked by sodium -> 2% Milk_Bar first
    const topSodium = await callMcp({ sortBy: "sodium", limit: 1 });
    expect((topSodium.result.structuredContent?.foods as Array<{ name: string }>)[0]?.name).toBe(
      "2% Milk_Bar",
    );

    // Ranked by recent -> Ribeye Steak / Protein Oats (2026-12-01) first
    const topRecent = await callMcp({ sortBy: "recent", limit: 2 });
    const recentNames = (topRecent.result.structuredContent?.foods as Array<{ name: string }>).map(
      (f) => f.name,
    );
    expect(recentNames).toContain("Ribeye Steak");
    expect(recentNames).toContain("Protein Oats");

    // Wildcard-safe substring search: "%_" must NOT act as SQL wildcards
    const nonMatchingWildcard = await callMcp({ query: "%_" });
    expect(nonMatchingWildcard.result.structuredContent).toMatchObject({
      totalMatchingEntries: 0,
      totalMatchingDays: 0,
      uniqueFoods: 0,
    });

    // Literal "Milk_Bar" matches only "2% Milk_Bar" and returns recentEntries
    const literalSearch = await callMcp({ query: "Milk_Bar", includeRecentEntries: true });
    expect(literalSearch.result.structuredContent).toMatchObject({
      totalMatchingEntries: 1,
      totalMatchingDays: 1,
      uniqueFoods: 1,
    });
    expect(literalSearch.result.structuredContent?.recentEntries).toHaveLength(1);

    // Date-range filtering
    const janOnly = await callMcp({ startDate: "2026-01-01", endDate: "2026-01-31" });
    expect(janOnly.result.structuredContent).toMatchObject({
      totalMatchingEntries: 3,
      totalMatchingDays: 2,
      uniqueFoods: 2,
    });

    // Validation errors
    expect((await callMcp({ startDate: "bad-date" })).result.isError).toBe(true);
    expect((await callMcp({ startDate: "2026-12-01", endDate: "2026-01-01" })).result.isError).toBe(
      true,
    );
  });

  it("parses standalone Food Log CSV exports (with or without .csv extension and BOM) and multiplies Serving Qty * Serving Weight (g)", async () => {
    const csv = [
      '\uFEFF"Date","Time","Food Name","Serving Size","Serving Qty","Serving Weight (g)","Calories (kcal)","Fat (g)","Carbs (g)","Protein (g)","Monounsaturated Fat (g)","Polyunsaturated Fat (g)","Saturated Fat (g)","Fiber (g)","Sodium (mg)"',
      '"2026-01-28","11:00 AM","D3 5000 Iu + K2 100 MCG","serving","1.0","0.5","0","0","0","0",,,,,',
      '"2026-01-28","12:35 PM","Egg","large egg","3.0","50.0","210","15","0","18","6.0","3.0","4.5",,"210.0"',
      '"2026-01-28","12:35 PM","Honeycrisp Apple","g","204.0","1.0","106","0","28","1",,,,"4.9","2.2"',
      '"2026-01-28","12:35 PM","Original Crackers","serving","0.5","30.0","70","3","10","2",,,,"0.5","90.0"',
      '"2026-01-29","05:30 PM","Chicken Breast Boneless Skinless Raw","oz","16.0","28.33","490","14","0","92","3.1","1.7","2.5",,"784.3"',
    ].join("\n");
    const csvBytes = new TextEncoder().encode(csv);

    for (const filename of ["macrofactor food log.csv", "export-no-ext"]) {
      const parsed = parseMacroFactorWorkbook(csvBytes, filename);
      expect(parsed.sheetsFound).toEqual(["Sheet1"]);
      expect(parsed.dailyNutritionByDate.size).toBe(0);
      expect(parsed.foodLogEntries).toHaveLength(5);
      expect(parsed.foodLogEntries[0]).toMatchObject({
        id: "mf-xlsx-food-2026-01-28-0001",
        startTime: "2026-01-28T11:00:00Z",
        name: "D3 5000 Iu + K2 100 MCG",
        calories: 0,
        weightGrams: 0.5,
      });
      expect(parsed.foodLogEntries[1]).toMatchObject({
        name: "Egg",
        weightGrams: 150,
        calories: 210,
        proteinGrams: 18,
        saturatedFatGrams: 4.5,
      });
      expect(parsed.foodLogEntries[2]).toMatchObject({
        name: "Honeycrisp Apple",
        weightGrams: 204,
        fiberGrams: 4.9,
      });
      expect(parsed.foodLogEntries[3]).toMatchObject({
        name: "Original Crackers",
        weightGrams: 15,
      });
      expect(parsed.foodLogEntries[4]).toMatchObject({
        name: "Chicken Breast Boneless Skinless Raw",
        startTime: "2026-01-29T17:30:00Z",
        weightGrams: 453.3,
        proteinGrams: 92,
        saturatedFatGrams: 2.5,
      });
    }

    // End-to-end import + search_food_history
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env);

    const importRes = await invoke(env, "/api/import/macrofactor-xlsx", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "text/csv",
        "X-Filename": "macrofactor food log.csv",
      },
      body: csvBytes,
    });
    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as {
      ok: boolean;
      foodLogEntriesImported: number;
      foodLogDaysImported: number;
      nutritionDaysImported: number;
    };
    expect(importJson).toMatchObject({
      ok: true,
      foodLogEntriesImported: 5,
      foodLogDaysImported: 2,
      nutritionDaysImported: 0,
    });

    const searchRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "search_food_history",
          arguments: { query: "Chicken Breast", sortBy: "protein" },
        },
      }),
    });
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      result: {
        structuredContent: {
          totalMatchingEntries: number;
          foods: Array<{ name: string; totalProteinGrams: number; avgWeightGrams: number }>;
        };
      };
    };
    expect(searchJson.result.structuredContent.totalMatchingEntries).toBe(1);
    expect(searchJson.result.structuredContent.foods[0]).toMatchObject({
      name: "Chicken Breast Boneless Skinless Raw",
      totalProteinGrams: 92,
      avgWeightGrams: 453.3,
    });
  });
});

describe("First-class brand & serving_label + /api/food-log endpoints", () => {
  it("supports GET /api/food-log with date/range/days, 3-tier precedence, and deduplicated pending writes", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // Seed Tier 2 daily total on 2026-12-18 (should show) and 2026-12-19 (suppressed by Tier 1)
    // Seed Tier 1 mf-xlsx-food on 2026-12-19 (should show) and 2026-12-20 (suppressed by Tier 0)
    // Seed Tier 0 HC entry on 2026-12-20 with brand + servingLabel + weightGrams
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO nutrition_entries (user_id, id, date, start_time, end_time, name, brand, serving_label, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, saturated_fat_g, sugar_g, source_app, deleted, updated_at)
         VALUES
           ((SELECT id FROM users WHERE email = ?), 'mf-xlsx-daily-2026-12-18', '2026-12-18', '2026-12-18T00:00:00Z', NULL, 'MacroFactor Daily Total', NULL, NULL, NULL, 2000, 150, 200, 60, 25, NULL, NULL, NULL, NULL, 'macrofactor-xlsx', 0, '2026-12-18T00:00:00Z'),
           ((SELECT id FROM users WHERE email = ?), 'mf-xlsx-daily-2026-12-19', '2026-12-19', '2026-12-19T00:00:00Z', NULL, 'MacroFactor Daily Total', NULL, NULL, NULL, 9999, 999, 999, 999, 0, NULL, NULL, NULL, NULL, 'macrofactor-xlsx', 0, '2026-12-19T00:00:00Z'),
           ((SELECT id FROM users WHERE email = ?), 'mf-xlsx-food-2026-12-19-0001', '2026-12-19', '2026-12-19T12:00:00Z', NULL, 'Protein Shake', 'Fairlife', '1 bottle', NULL, 150, 30, 4, 2.5, 0, 340, 240, 1.5, 2, 'macrofactor-xlsx', 0, '2026-12-19T12:00:00Z'),
           ((SELECT id FROM users WHERE email = ?), 'mf-xlsx-food-2026-12-20-0001', '2026-12-20', '2026-12-20T12:00:00Z', NULL, 'Suppressed Food', NULL, NULL, NULL, 8888, 100, 100, 100, 0, NULL, NULL, NULL, NULL, 'macrofactor-xlsx', 0, '2026-12-20T12:00:00Z'),
           ((SELECT id FROM users WHERE email = ?), 'hc-real-1', '2026-12-20', '2026-12-20T22:29:00Z', '2026-12-20T22:30:00Z', 'Double-Double, Mustard Fried', 'In-N-Out', '1 burger', 'lunch', 543, 34, 41, 27, 2, 280, 1440, 11, 7, 'com.omarissa.macrosync', 0, '2026-12-20T22:30:00Z')`,
      ).bind(
        DEFAULT_USER.email,
        DEFAULT_USER.email,
        DEFAULT_USER.email,
        DEFAULT_USER.email,
        DEFAULT_USER.email,
      ),
    ]);

    // Queue a pending Gemini food entry on 2026-12-20 with brand + servingLabel + weightGrams
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Chocolate Chip Cookie",
            brand: "Costco",
            servingLabel: "2 cookies",
            weightGrams: 110,
            calories: 420,
            proteinGrams: 5,
            carbsGrams: 58,
            fatGrams: 20,
            fiberGrams: 2,
            mealType: "snack",
            date: "2026-12-20",
            time: "18:00",
          },
        },
      }),
    });

    // Also insert a pending write whose hc_record_id is ALREADY in nutrition_entries (must be skipped)
    await env.DB.prepare(
      `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
       VALUES ('pw-already-synced', (SELECT id FROM users WHERE email = ?), 'nutrition', ?, 'pending', 'hc-real-1', NULL, '2026-12-20T22:28:00Z', '2026-12-20T22:28:00Z')`,
    )
      .bind(
        DEFAULT_USER.email,
        JSON.stringify({
          name: "Duplicate Synced",
          date: "2026-12-20",
          startTime: "2026-12-20T22:29:00Z",
          calories: 543,
          proteinGrams: 34,
          carbsGrams: 41,
          fatGrams: 27,
          fiberGrams: 2,
        }),
      )
      .run();

    // Query range 2026-12-18..2026-12-20
    const rangeRes = await invoke(
      env,
      "/api/food-log?startDate=2026-12-18&endDate=2026-12-20",
      { headers: { Authorization: `Bearer ${deviceToken}` } },
    );
    expect(rangeRes.status).toBe(200);
    const rangeJson = (await rangeRes.json()) as {
      ok: boolean;
      startDate: string;
      endDate: string;
      timezone: string;
      entries: Array<Record<string, unknown>>;
    };
    expect(rangeJson.ok).toBe(true);
    expect(rangeJson.startDate).toBe("2026-12-18");
    expect(rangeJson.endDate).toBe("2026-12-20");
    expect(rangeJson.entries).toHaveLength(4);
    expect(rangeJson.entries.map((e) => e.id)).toEqual([
      "mf-xlsx-daily-2026-12-18",
      "mf-xlsx-food-2026-12-19-0001",
      "hc-real-1",
      expect.any(String),
    ]);
    expect(rangeJson.entries[1]).toMatchObject({
      name: "Protein Shake",
      brand: "Fairlife",
      servingLabel: "1 bottle",
      weightGrams: 340,
      isPending: false,
    });
    expect(rangeJson.entries[2]).toMatchObject({
      id: "hc-real-1",
      name: "Double-Double, Mustard Fried",
      brand: "In-N-Out",
      servingLabel: "1 burger",
      weightGrams: 280,
      endTime: "2026-12-20T22:30:00Z",
      isPending: false,
    });
    expect(rangeJson.entries[3]).toMatchObject({
      name: "Chocolate Chip Cookie",
      brand: "Costco",
      servingLabel: "2 cookies",
      weightGrams: 110,
      endTime: null,
      sourceApp: "gemini-pending",
      isPending: true,
    });

    // Reject range > 31 days
    const tooWide = await invoke(
      env,
      "/api/food-log?startDate=2026-10-01&endDate=2026-12-01",
      { headers: { Authorization: `Bearer ${deviceToken}` } },
    );
    expect(tooWide.status).toBe(400);

    // Single date query
    const singleRes = await invoke(env, "/api/food-log?date=2026-12-19", {
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const singleJson = (await singleRes.json()) as { entries: Array<{ id: string }> };
    expect(singleJson.entries.map((e) => e.id)).toEqual(["mf-xlsx-food-2026-12-19-0001"]);
  });

  it("supports POST /api/food-log/upsert (create, replacedHcRecordId, explicit null clear)", async () => {
    const env = createTestEnv();
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // 1. Create entry with brand, servingLabel, weightGrams
    const createRes = await invoke(env, "/api/food-log/upsert", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        hcRecordId: "hc-upsert-1",
        date: "2026-12-20",
        startTime: "2026-12-20T19:00:00Z",
        endTime: "2026-12-20T19:15:00Z",
        name: "Burrito Bowl",
        brand: "Chipotle",
        servingLabel: "1 bowl",
        weightGrams: 480,
        mealType: "dinner",
        calories: 780,
        proteinGrams: 52,
        carbsGrams: 84,
        fatGrams: 26,
        fiberGrams: 12,
        sodiumMg: 1850,
        saturatedFatGrams: 9,
        sugarGrams: 4,
        sourceApp: "com.omarissa.macrosync",
      }),
    });
    expect(createRes.status).toBe(200);
    expect(await createRes.json()).toEqual({ ok: true, id: "hc-upsert-1" });

    // 2. Edit replacing hcRecordId and explicitly clearing brand, servingLabel, weightGrams to null
    const editRes = await invoke(env, "/api/food-log/upsert", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        hcRecordId: "hc-upsert-2",
        replacedHcRecordId: "hc-upsert-1",
        date: "2026-12-20",
        startTime: "2026-12-20T19:00:00Z",
        name: "Homemade Burrito Bowl",
        brand: null,
        servingLabel: null,
        weightGrams: null,
        mealType: "dinner",
        calories: 700,
        proteinGrams: 55,
        carbsGrams: 70,
        fatGrams: 20,
        sourceApp: "com.omarissa.macrosync",
      }),
    });
    expect(editRes.status).toBe(200);
    expect(await editRes.json()).toEqual({ ok: true, id: "hc-upsert-2" });

    const oldRow = await env.DB.prepare("SELECT deleted FROM nutrition_entries WHERE id = ?")
      .bind("hc-upsert-1")
      .first<{ deleted: number }>();
    expect(oldRow).toEqual({ deleted: 1 });

    const newRow = await env.DB.prepare(
      "SELECT name, brand, serving_label, weight_g, calories, deleted FROM nutrition_entries WHERE id = ?",
    )
      .bind("hc-upsert-2")
      .first();
    expect(newRow).toEqual({
      name: "Homemade Burrito Bowl",
      brand: null,
      serving_label: null,
      weight_g: null,
      calories: 700,
      deleted: 0,
    });
  });

  it("preserves structured name, brand, serving_label, weight_g across bare HC sync and writes on sync ack conflict", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    // 1. Queue food with brand + servingLabel + weightGrams via MCP
    const logRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Double-Double, Mustard Fried",
            brand: "In-N-Out",
            servingLabel: "1 burger",
            weightGrams: 280,
            calories: 543,
            proteinGrams: 34,
            carbsGrams: 41,
            fatGrams: 27,
            date: "2026-12-20",
            time: "14:29",
          },
        },
      }),
    });
    const logJson = (await logRes.json()) as {
      result: { structuredContent: { pendingWriteId: string } };
    };
    const pendingId = logJson.result.structuredContent.pendingWriteId;

    // 2. Simulate HC sync arriving BEFORE ack (bare record without brand/servingLabel/weightGrams)
    await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-innout-1",
            date: "2026-12-20",
            startTime: "2026-12-20T22:29:00Z",
            name: "In-N-Out Double-Double (bare)",
            calories: 543,
            proteinGrams: 34,
            carbsGrams: 41,
            fatGrams: 27,
            sourceApp: "com.omarissa.macrosync",
          },
        ],
      }),
    });

    // 3. Now /api/sync/ack arrives -> ON CONFLICT MUST update name, brand, serving_label, weight_g
    const ackRes = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [{ id: pendingId, status: "applied", hcRecordId: "hc-innout-1" }],
      }),
    });
    expect(ackRes.status).toBe(200);

    const afterAckRow = await env.DB.prepare(
      "SELECT name, brand, serving_label, weight_g FROM nutrition_entries WHERE id = ?",
    )
      .bind("hc-innout-1")
      .first();
    expect(afterAckRow).toEqual({
      name: "Double-Double, Mustard Fried",
      brand: "In-N-Out",
      serving_label: "1 burger",
      weight_g: 280,
    });

    // 4. Subsequent bare HC sync MUST preserve structured name, brand, serving_label, weight_g
    await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-innout-1",
            date: "2026-12-20",
            startTime: "2026-12-20T22:29:00Z",
            name: "Overwritten Bare Name",
            calories: 550,
            proteinGrams: 35,
            carbsGrams: 41,
            fatGrams: 27,
            sourceApp: "com.omarissa.macrosync",
          },
        ],
      }),
    });

    const afterBareSyncRow = await env.DB.prepare(
      "SELECT name, brand, serving_label, weight_g, calories FROM nutrition_entries WHERE id = ?",
    )
      .bind("hc-innout-1")
      .first();
    expect(afterBareSyncRow).toEqual({
      name: "Double-Double, Mustard Fried",
      brand: "In-N-Out",
      serving_label: "1 burger",
      weight_g: 280,
      calories: 550,
    });
  });

  it("supports brand across save_meal, get_saved_meals, log_saved_meal, edit_food, and search_food_history", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const { deviceToken } = await signInMobileUser(env, DEFAULT_USER);

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: { isError?: boolean; structuredContent: Record<string, unknown> };
      };
    };

    // save_meal with brand
    const savedRes = await callTool("save_meal", {
      name: "Animal Style Burger",
      brand: "In-N-Out",
      servingLabel: "1 burger",
      calories: 540,
      proteinGrams: 34,
      carbsGrams: 40,
      fatGrams: 27,
    });
    expect(savedRes.result.structuredContent.meal).toMatchObject({
      name: "Animal Style Burger",
      brand: "In-N-Out",
      servingLabel: "1 burger",
    });

    // GET /api/saved-meals filters by brand
    const apiMeals = await invoke(env, "/api/saved-meals?query=in-n-out", {
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const apiMealsJson = (await apiMeals.json()) as { meals: Array<{ brand: string; name: string }> };
    expect(apiMealsJson.meals).toHaveLength(1);
    expect(apiMealsJson.meals[0]).toMatchObject({ name: "Animal Style Burger", brand: "In-N-Out" });

    // POST /api/saved-meals accepts brand
    const upsertApi = await invoke(env, "/api/saved-meals", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Greek Yogurt",
        brand: "Fage",
        servingLabel: "1 cup",
        calories: 130,
        proteinGrams: 23,
        carbsGrams: 7,
        fatGrams: 0,
      }),
    });
    expect(upsertApi.status).toBe(200);
    const upsertApiJson = (await upsertApi.json()) as { meal: { brand: string } };
    expect(upsertApiJson.meal.brand).toBe("Fage");

    // get_saved_meals matches brand
    const mcpList = await callTool("get_saved_meals", { query: "fage" });
    expect(mcpList.result.structuredContent.count).toBe(1);

    // log_saved_meal copies brand and sets servingLabel cleanly
    const logged = await callTool("log_saved_meal", {
      name: "Animal Style Burger",
      servings: 2,
      date: "2026-12-20",
    });
    const loggedEntry = logged.result.structuredContent.entry as Record<string, unknown>;
    expect(loggedEntry).toMatchObject({
      name: "Animal Style Burger",
      brand: "In-N-Out",
      servingLabel: "2x 1 burger",
    });

    // edit_food clears brand & updates servingLabel on pending write
    const pendingId = logged.result.structuredContent.id as string;
    const edited = await callTool("edit_food", {
      id: pendingId,
      brand: "",
      servingLabel: "2 burgers",
    });
    const editedEntry = edited.result.structuredContent.entry as Record<string, unknown>;
    expect(editedEntry.brand).toBeUndefined();
    expect(editedEntry.servingLabel).toBe("2 burgers");

    // search_food_history groups by (name, brand), matches brand in query, and filters by brand param
    await invoke(env, "/api/food-log/upsert", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        hcRecordId: "hc-hist-1",
        date: "2026-12-10",
        startTime: "2026-12-10T12:00:00Z",
        name: "Greek Yogurt",
        brand: "Fage",
        servingLabel: "1 cup",
        calories: 130,
        proteinGrams: 23,
        carbsGrams: 7,
        fatGrams: 0,
      }),
    });
    await invoke(env, "/api/food-log/upsert", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        hcRecordId: "hc-hist-2",
        date: "2026-12-11",
        startTime: "2026-12-11T12:00:00Z",
        name: "Greek Yogurt",
        brand: "Chobani",
        servingLabel: "1 cup",
        calories: 140,
        proteinGrams: 18,
        carbsGrams: 9,
        fatGrams: 2,
      }),
    });

    const histAll = await callTool("search_food_history", {
      query: "Greek Yogurt",
      includeRecentEntries: true,
    });
    expect(histAll.result.structuredContent.uniqueFoods).toBe(2);
    expect(histAll.result.structuredContent.foods).toHaveLength(2);
    const recent = histAll.result.structuredContent.recentEntries as Array<Record<string, unknown>>;
    expect(recent[0]).toMatchObject({ name: "Greek Yogurt", brand: "Chobani", servingLabel: "1 cup" });

    const histByQueryBrand = await callTool("search_food_history", { query: "fage" });
    expect(histByQueryBrand.result.structuredContent.totalMatchingEntries).toBe(1);
    expect((histByQueryBrand.result.structuredContent.foods as Array<Record<string, unknown>>)[0]).toMatchObject({
      name: "Greek Yogurt",
      brand: "Fage",
    });

    const histByBrandParam = await callTool("search_food_history", { brand: "chob" });
    expect(histByBrandParam.result.structuredContent.totalMatchingEntries).toBe(1);
    expect((histByBrandParam.result.structuredContent.foods as Array<Record<string, unknown>>)[0]).toMatchObject({
      name: "Greek Yogurt",
      brand: "Chobani",
    });
  });

  it("extracts brand from History sheet (skipping ambiguous) and servingLabel from Food Log", () => {
    const wb = XLSX.utils.book_new();
    // Put Food Log BEFORE History to verify History is pre-parsed regardless of sheet order
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        {
          Date: "2026-12-15",
          Time: "12:00 PM",
          "Food Name": "Protein Bar",
          "Serving Size": "bar",
          "Serving Qty": 2,
          "Serving Weight (g)": 60,
          "Calories (kcal)": 400,
          "Protein (g)": 40,
          "Carbs (g)": 44,
          "Fat (g)": 14,
        },
        {
          Date: "2026-12-15",
          Time: "01:00 PM",
          "Food Name": "Honeycrisp Apple",
          "Serving Size": "g",
          "Serving Qty": 180,
          "Serving Weight (g)": 1,
          "Calories (kcal)": 95,
          "Protein (g)": 0.5,
          "Carbs (g)": 25,
          "Fat (g)": 0.3,
        },
        {
          Date: "2026-12-15",
          Time: "03:00 PM",
          "Food Name": "Whole Milk",
          "Serving Size": "cup",
          "Serving Qty": 0.5,
          "Serving Weight (g)": 244,
          "Calories (kcal)": 75,
          "Protein (g)": 4,
          "Carbs (g)": 6,
          "Fat (g)": 4,
        },
      ]),
      "Food Log",
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { "Food Name": "Protein Bar By Quest" },
        { "Food Name": "Protein Bar By Quest" },
        { "Food Name": "Whole Milk By Brand A" },
        { "Food Name": "Whole Milk By Brand B" },
        { "Food Name": "Greek Yogurt By Fage" },
      ]),
      "History",
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        {
          "Food Name": "Greek Yogurt",
          "Serving Size": "cup",
          "Serving Qty": 1,
          "Calories (kcal)": 130,
          "Protein (g)": 23,
          "Carbs (g)": 7,
          "Fat (g)": 0,
        },
      ]),
      "Custom Foods",
    );

    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    const parsed = parseMacroFactorWorkbook(bytes, "export.xlsx");

    expect(parsed.foodLogEntries).toHaveLength(3);
    expect(parsed.foodLogEntries[0]).toMatchObject({
      name: "Protein Bar",
      brand: "Quest",
      servingLabel: "2 bar",
      weightGrams: 120,
    });
    expect(parsed.foodLogEntries[1]).toMatchObject({
      name: "Honeycrisp Apple",
      brand: null,
      servingLabel: null,
      weightGrams: 180,
    });
    expect(parsed.foodLogEntries[2]).toMatchObject({
      name: "Whole Milk",
      brand: null, // ambiguous in History
      servingLabel: "0.5 cup",
      weightGrams: 122,
    });
    expect(parsed.savedMeals[0]).toMatchObject({
      name: "Greek Yogurt",
      brand: "Fage",
    });
  });

  it("omits MacroFactor placeholder 100g weight when Serving Size is 'serving'", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        {
          Date: "2026-11-25",
          Time: "11:59 AM",
          "Food Name": "Turkey Sandwich",
          "Serving Size": "serving",
          "Serving Qty": 1,
          "Serving Weight (g)": 100,
          "Calories (kcal)": 349,
          "Protein (g)": 21,
          "Carbs (g)": 37,
          "Fat (g)": 13,
        },
        {
          Date: "2026-11-25",
          Time: "01:00 PM",
          "Food Name": "Custom Wrap",
          "Serving Size": "serving",
          "Serving Qty": 1.5,
          "Serving Weight (g)": 100,
          "Calories (kcal)": 450,
          "Protein (g)": 30,
          "Carbs (g)": 40,
          "Fat (g)": 18,
        },
        {
          Date: "2026-11-25",
          Time: "03:00 PM",
          "Food Name": "Original Crackers",
          "Serving Size": "serving",
          "Serving Qty": 0.5,
          "Serving Weight (g)": 30,
          "Calories (kcal)": 70,
          "Protein (g)": 2,
          "Carbs (g)": 10,
          "Fat (g)": 3,
        },
      ]),
      "Food Log",
    );

    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    const parsed = parseMacroFactorWorkbook(bytes, "placeholder.xlsx");

    expect(parsed.foodLogEntries).toHaveLength(3);
    expect(parsed.foodLogEntries[0]).toMatchObject({
      name: "Turkey Sandwich",
      servingLabel: "1 serving",
      weightGrams: null,
    });
    expect(parsed.foodLogEntries[1]).toMatchObject({
      name: "Custom Wrap",
      servingLabel: "1.5 serving",
      weightGrams: null,
    });
    expect(parsed.foodLogEntries[2]).toMatchObject({
      name: "Original Crackers",
      servingLabel: "0.5 serving",
      weightGrams: 15,
    });
  });
});

describe("Fuzzy search & normalized/brand grouping in search_food_history", () => {
  it("normalizes punctuation, stems plurals, preserves token multiplicity, and handles 1-edit typos", () => {
    expect(normalizeSearchText("Trader Joe's Double-Double")).toBe("trader joes double double");
    expect(stemToken("cookies")).toBe("cooky");
    expect(stemToken("cookie")).toBe("cooky");
    expect(stemToken("sandwiches")).toBe("sandwich");
    expect(stemToken("fries")).toBe("fry");

    // Multiplicity preserved: "double double" matches Double-Double variants, NOT Double ShackBurger
    expect(matchesFuzzyText("double double", "Double-Double (No Spread)")).toBe(true);
    expect(matchesFuzzyText("double double", "Double Double Protein Style")).toBe(true);
    expect(matchesFuzzyText("double double", "Double-Double, Mustard Fried, Ketchup, No Spread")).toBe(true);
    expect(matchesFuzzyText("double double", "Double ShackBurger")).toBe(false);

    // Compound spacing & typo tolerance
    expect(matchesFuzzyText("socal sandwich", "So Cal Sandwich Urbane Cafe (Extra Chicken)")).toBe(true);
    expect(matchesFuzzyText("urban cafe", "Urbane Cafe")).toBe(true);
    expect(matchesFuzzyText("in n out", "In-N-Out")).toBe(true);
    expect(matchesFuzzyText("double double no spread", "Double-Double, Mustard Fried, Ketchup, No Spread")).toBe(true);

    // Punctuation-only wildcard query must NOT match everything
    expect(matchesFuzzyText("%_", "Double-Double In-N-Out")).toBe(false);

    // Normalized base key strips parens, comma tails, and redundant brand prefix/suffix
    const dd1 = buildNormalizedFoodKey("Double-Double (No Spread)", "In-N-Out");
    const dd2 = buildNormalizedFoodKey("Double-Double, Mustard Fried, Ketchup, Pickles, No Spread", "In-N-Out");
    const dd3 = buildNormalizedFoodKey("Double Double", "In-N-Out");
    expect(dd1.key).toBe(dd2.key);
    expect(dd2.key).toBe(dd3.key);
    expect(dd1.cleanBaseName).toBe("Double-Double");

    const uc1 = buildNormalizedFoodKey("SoCal Sandwich - Urbane Cafe", "Urbane Cafe");
    const uc2 = buildNormalizedFoodKey("So Cal Sandwich Urbane Cafe (Extra Chicken No Aioli)", "Urbane Cafe");
    expect(uc1.key).toBe(uc2.key);
    expect(uc1.cleanBaseName).toBe("SoCal Sandwich");
  });

  it("supports normalized (with variants), exact, and brand grouping plus brand safety-net matching", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");
    const nowIso = new Date().toISOString();
    const userRow = await env.DB.prepare("SELECT id FROM users LIMIT 1").first<{ id: string }>();
    const userId = userRow!.id;

    // Seed In-N-Out Double-Double variants + Shake Shack Double ShackBurger + Urbane Cafe (1 unbranded safety-net row)
    const rows = [
      { id: "n1", date: "2026-12-01", name: "Double-Double (No Spread)", brand: "In-N-Out", cal: 540, p: 35, c: 39, f: 25 },
      { id: "n2", date: "2026-12-02", name: "Double-Double (No Spread)", brand: "In-N-Out", cal: 540, p: 35, c: 39, f: 25 },
      { id: "n3", date: "2026-12-03", name: "Double-Double", brand: "In-N-Out", cal: 670, p: 37, c: 39, f: 39 },
      { id: "n4", date: "2026-12-04", name: "Double-Double, Mustard Fried, Ketchup, No Spread", brand: "In-N-Out", cal: 543, p: 34, c: 41, f: 27 },
      { id: "n5", date: "2026-12-05", name: "Double Double Protein Style", brand: "In-N-Out", cal: 520, p: 33, c: 11, f: 39 },
      { id: "n6", date: "2026-12-06", name: "Double ShackBurger", brand: "Shake Shack", cal: 790, p: 52, c: 25, f: 52 },
      { id: "n7", date: "2026-12-07", name: "SoCal Sandwich - Urbane Cafe", brand: "Urbane Cafe", cal: 836, p: 79, c: 58, f: 32 },
      { id: "n8", date: "2026-12-08", name: "So Cal Sandwich Urbane Cafe (Extra Chicken No Aioli)", brand: "Urbane Cafe", cal: 836, p: 79, c: 58, f: 32 },
      { id: "n9", date: "2026-12-09", name: "Side Salad - Urbane Cafe", brand: null, cal: 24, p: 2, c: 4, f: 0 },
    ];

    for (const r of rows) {
      await env.DB.prepare(
        `INSERT INTO nutrition_entries
           (user_id, id, date, start_time, end_time, name, brand, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, source_app, deleted, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, 'lunch', ?, ?, ?, ?, 0, 'com.omarissa.macrosync', 0, ?)`,
      )
        .bind(userId, r.id, r.date, `${r.date}T19:00:00Z`, r.name, r.brand, r.cal, r.p, r.c, r.f, nowIso)
        .run();
    }

    const callSearch = async (args: Record<string, unknown>) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "search_food_history", arguments: args },
        }),
      });
      const json = (await res.json()) as {
        result: { isError?: boolean; structuredContent: Record<string, unknown> };
      };
      expect(json.result.isError).toBe(false);
      return json.result.structuredContent;
    };

    // 1. Default normalized rollup for "double double" (excludes Double ShackBurger & Double Double Protein Style is separate base name)
    const normRes = await callSearch({ query: "double double" });
    expect(normRes.groupBy).toBe("normalized");
    expect(normRes.totalMatchingEntries).toBe(5); // 4 Double-Double + 1 Double Double Protein Style; NOT Shake Shack
    const normFoods = normRes.foods as Array<{
      name: string;
      brand?: string;
      timesLogged: number;
      variants?: Array<{ name: string; timesLogged: number; avgCalories: number; avgFatGrams: number }>;
    }>;
    expect(normFoods[0]).toMatchObject({
      name: "Double-Double",
      brand: "In-N-Out",
      timesLogged: 4,
    });
    expect(normFoods[0]!.variants).toBeDefined();
    expect(normFoods[0]!.variants!.length).toBe(3);
    const noSpreadVariant = normFoods[0]!.variants!.find((v) => v.name === "Double-Double (No Spread)");
    const regularVariant = normFoods[0]!.variants!.find((v) => v.name === "Double-Double");
    expect(noSpreadVariant).toMatchObject({ timesLogged: 2, avgCalories: 540, avgFatGrams: 25 });
    expect(regularVariant).toMatchObject({ timesLogged: 1, avgCalories: 670, avgFatGrams: 39 });

    // 2. Exact grouping keeps every variant separate without nested variants array
    const exactRes = await callSearch({ query: "double double", groupBy: "exact" });
    expect(exactRes.groupBy).toBe("exact");
    expect(exactRes.uniqueFoods).toBe(4);
    const exactFoods = exactRes.foods as Array<{ name: string; timesLogged: number; variants?: unknown }>;
    expect(exactFoods[0]!.variants).toBeUndefined();
    expect(exactFoods[0]).toMatchObject({ name: "Double-Double (No Spread)", timesLogged: 2 });

    // 3. Brand filter with 1-edit typo ("urban cafe") + safety-net name matching (catches unbranded n9)
    const brandFilterRes = await callSearch({ brand: "urban cafe" });
    expect(brandFilterRes.totalMatchingEntries).toBe(3); // n7, n8, AND unbranded n9!

    // 4. groupBy: "brand" ranks restaurants with top items in variants
    const byBrandRes = await callSearch({ groupBy: "brand" });
    expect(byBrandRes.groupBy).toBe("brand");
    const brandGroups = byBrandRes.foods as Array<{
      name: string;
      brand?: string;
      timesLogged: number;
      variants?: Array<{ name: string; timesLogged: number }>;
    }>;
    expect(brandGroups[0]).toMatchObject({
      name: "In-N-Out",
      brand: "In-N-Out",
      timesLogged: 5,
    });
    expect(brandGroups[0]!.variants?.[0]).toMatchObject({ name: "Double-Double", timesLogged: 4 });
  });
});
