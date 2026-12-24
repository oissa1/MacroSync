# MacroSync

**MacroSync** is an open-source **MacroFactor ↔ Android Health Connect ↔ AI Assistant (MCP)** bridge powered by **Cloudflare Workers + D1**, **Google Sign-In**, and a **Jetpack Compose** Android companion app.

> **Disclaimer:** MacroSync is an independent, unofficial companion app and is **not affiliated with, endorsed by, or connected to MacroFactor** or Stronger By Science Technologies LLC.

---

## Screenshots

<table>
  <tr>
    <td align="center" valign="top" width="25%">
      <img src="docs/screenshots/home.png" alt="MacroSync Home screen showing daily macro progress, expenditure, weight, and food log" width="210" />
      <br />
      <sub><strong>Home &amp; Live Macros</strong></sub>
    </td>
    <td align="center" valign="top" width="25%">
      <img src="docs/screenshots/saved-meals.png" alt="MacroSync Saved Meals sheet with gram-based portion weight scaling" width="210" />
      <br />
      <sub><strong>Saved Meals &amp; Weight Scaling</strong></sub>
    </td>
    <td align="center" valign="top" width="25%">
      <img src="docs/screenshots/settings.png" alt="MacroSync Settings screen showing MCP URL, background sync, and Health Connect permissions" width="210" />
      <br />
      <sub><strong>Settings &amp; MCP Setup</strong></sub>
    </td>
    <td align="center" valign="top" width="25%">
      <img src="docs/screenshots/gemini-mcp.png" alt="Logging 43g of almonds via MacroSync MCP inside Gemini with live post-meal macro budget" width="210" />
      <br />
      <sub><strong>AI Logging in Gemini (MCP)</strong></sub>
    </td>
  </tr>
</table>

---

## Features

- **Live Macros & Weight in AI Assistants (MCP):** Connect any MCP-compatible client (e.g., Gemini Custom Apps, Claude, etc.) to query your daily calories, protein, carbs, fat, fiber, micronutrients, targets, and weight trend.
- **Bidirectional Health Connect Sync:** Log food or weight from your AI assistant (`log_food` / `log_weight`) or the MacroSync app—entries are queued on the Worker, written into Android Health Connect (`NutritionRecord` / `WeightRecord`) by the companion app, and automatically imported by MacroFactor.
- **1-Tap MacroFactor Export Import:** Share your MacroFactor `.xlsx` data export directly to MacroSync to sync historical nutrition, expenditure (TDEE), and macro targets, or update targets directly via MCP tools.
- **Saved Meals & Quick Logging:** Manage reusable saved meals with portion weights and log them in one tap or from your AI assistant.
- **Multi-User Google Sign-In:** Secure OAuth 2.1 + PKCE (`S256`) authentication with per-user Cloudflare D1 data isolation, optional `ALLOWED_EMAILS` allowlist, and `FAST_SYNC_EMAILS` for 15-minute background sync (all other accounts default to 1-hour WorkManager sync).

---

## Architecture

```text
MacroFactor (Android)
   ↕  (Official bidirectional Health Connect sync)
Android Health Connect
   ↕  (WorkManager background sync + manual Sync Now)
MacroSync Android Companion App (android/)
   ├── Google Sign-In (Chrome Custom Tabs + PKCE S256 -> macrosync://auth/callback)
   ├── POST /api/sync/health-connect   (live nutrition & weight + pull queued logs)
   ├── POST /api/sync/ack              (confirm writes inserted into Health Connect)
   └── POST /api/import/macrofactor-xlsx (1-tap Share Target for MacroFactor .xlsx exports)
         ↓
Cloudflare Worker + D1 MCP Server (worker/)
   ├── Multi-user Google OAuth (/auth/google/login -> /auth/google/callback)
   ├── OAuth 2.1 + PKCE S256 + RFC 9728/8414/7591 (per-user data isolation)
   └── Stateless Streamable HTTP POST /mcp
         ↕
AI Assistant / MCP Client (e.g. Gemini)
```

---

## Quick Install (Hosted)

1. **Install the Android App:** Download `MacroSync.apk` directly from **[macros.omarissa.dev](https://macros.omarissa.dev)** or **[GitHub Releases](https://github.com/oissa1/macro-sync/releases/latest)** (`https://macros.omarissa.dev/MacroSync.apk` always redirects to the latest signed release). You can also add `https://github.com/oissa1/macro-sync` in **[Obtainium](https://github.com/ImranR98/Obtainium)** for automatic updates. *(If a work-profile MDM blocks unknown-sources APK installs, install via `adb install -r MacroSync.apk`.)*
2. **Sign In & Grant Permissions:** Open **MacroSync**, tap **Sign in with Google**, and grant **Health Connect** read & write permissions for Nutrition and Weight.
3. **Enable Health Connect in MacroFactor:** In MacroFactor, go to **More → Integrations → Health Connect** and enable Read & Write for Nutrition and Weight.
4. **Connect Your AI Assistant (MCP):** Copy your MCP URL (`https://macros.omarissa.dev/mcp`) from MacroSync Settings and add it to your MCP client, then sign in with the same Google account.

---

## Good to Know & FAQ

- **MacroFactor's "One Source Per Day" Quirk:** On any given day, MacroFactor will **not** merge Health Connect nutrition imports with food logged natively inside MacroFactor. Pick one source per day: either log the whole day via **MacroSync / your AI assistant** (MacroFactor imports the full day from Health Connect), or log natively inside **MacroFactor** (MacroSync still reads it back from Health Connect so your AI assistant stays in sync).
- **MacroFactor Health Connect Setup:** Be sure to enable **Nutrition (Read & Write)** and **Weight (Read & Write)** inside **MacroFactor → More → Integrations → Health Connect**, not just in MacroSync.
- **Why You Still Need an Occasional `.xlsx` Export:** Health Connect only shares food logs and scale weight—it does **not** expose MacroFactor's macro targets, expenditure (TDEE), or custom recipes. Export via **MacroFactor → More → Data Export → Export All (`.xlsx`)** and import into MacroSync every 1–2 weeks (or customize daily macro & fiber targets in MacroSync Settings).
- **Why AI-Logged Meals Aren't Instant in MacroFactor:** Meals logged via Gemini, Claude, or ChatGPT queue in the cloud until the MacroSync Android app writes them to Health Connect. Background sync runs automatically every **1 hour** by default; open MacroSync or pull down to refresh to sync right away.
- **Why Some Food Entries Can't Be Edited/Deleted in MacroSync:** Android Health Connect only lets an app edit or delete records that it created. Entries logged via **MacroSync / AI** can be edited or deleted anywhere; entries logged natively in **MacroFactor** must be edited inside MacroFactor.
- **Scale Weight vs. Expenditure & Quick Gestures:** The Weight card shows your latest live **Health Connect** scale weigh-in, while Expenditure comes from your `.xlsx` import. On the Home screen, **swipe left/right** to move between days, **pull down** to sync immediately, and **tap any food log entry** to re-log it today or save it as a Saved Meal.

---

## Self-Hosting

### 1. Create a Google OAuth 2.0 Web Client

1. In [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials), create an **OAuth client ID (Web application)**.
2. Add your Worker's callback URL as an Authorized Redirect URI:
   ```text
   https://<your-worker-domain>/auth/google/callback
   ```

### 2. Deploy the Cloudflare Worker + D1 (`worker/`)

1. Update `worker/wrangler.jsonc` with your own D1 database ID, custom domain/route, and `MCP_PUBLIC_URL`.
2. Install dependencies, apply D1 migrations, configure secrets, and deploy:

```bash
cd worker
npm install
npx wrangler login

# Create & migrate D1 database
npx wrangler d1 migrations apply macro-sync-db --remote

# Required secrets
npx wrangler secret put JWT_SECRET
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET

# Optional allowlists (comma-separated verified Google emails)
# ALLOWED_EMAILS: restrict sign-ins to specific emails (unset = any verified Google account)
# FAST_SYNC_EMAILS: allow 15-minute background sync (others default to 60 minutes)
npx wrangler secret put ALLOWED_EMAILS
npx wrangler secret put FAST_SYNC_EMAILS

# Deploy
npx wrangler deploy
```

### 3. Build the Android Companion App (`android/`)

In MacroSync's Settings, you can point the app to your self-hosted Worker URL (or update `SettingsStore.DEFAULT_SERVER_URL`).

```bash
cd android
./gradlew testDebugUnitTest assembleRelease
```

#### Release Signing (Optional)

Release builds automatically sign with your private keystore if you provide either `android/keystore.properties` (git-ignored):

```properties
storeFile=path/to/release.jks
storePassword=...
keyAlias=...
keyPassword=...
```

or the corresponding environment variables: `MACROSYNC_KEYSTORE_FILE`, `MACROSYNC_KEYSTORE_PASSWORD`, `MACROSYNC_KEY_ALIAS`, and `MACROSYNC_KEY_PASSWORD`. If neither is present, `assembleRelease` falls back to debug signing so local builds always succeed.

---

## Support / Tip Jar

MacroSync is free and open source under the MIT License. If it saves you time or improves your workflow, you can support the project here:

- **Support MacroSync:** [https://macros.omarissa.dev/support](https://macros.omarissa.dev/support)

---

## License

[MIT](LICENSE) © 2026 Omar Issa
