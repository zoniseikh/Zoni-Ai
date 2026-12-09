# ZONI AI — Environment Variables & Authentication Configuration Guide

This guide documents **every environment variable** read by the ZONI AI backend (`server.ts`, `server/envConfig.ts`, `server/security.ts`, `server/smartSocketService.ts`), frontend (`src/utils/apiConfig.ts`), and Android build (`android/app/build.gradle.kts`).

---

## 1. Pre-Start Environment Validation

Before binding the HTTP/WebSocket port, `server.ts` runs `validateBackendEnvironment(process.env)` from `server/envConfig.ts`.

What it enforces before startup:
1. **No placeholder secrets** — Rejects dummy values such as `YOUR_API_KEY`, `CHANGE_ME`, `REPLACE_ME`, `example`, `test1234`, etc. Leave optional variables empty (`""`) instead.
2. **Strict single-provider Smart Socket resolution** — Validates **only** the credentials of the selected `ZONI_SMART_SOCKET_PROVIDER`. You never need Home Assistant, Tuya, Sonoff, and MQTT credentials at the same time.
3. **Format & safety checks** — Validates `PORT` (`1–65535`), `APP_URL` (`http(s)://`), `ALLOWED_ORIGINS` (exact origins, no wildcard `*`), `ZONI_API_TOKEN` (`>=16` chars, no spaces), `GEMINI_API_KEY` format, `ZONI_HA_URL` (blocks loopback/metadata targets), `ZONI_TUYA_REGION` (`in | us | eu | cn`), `ZONI_SONOFF_LAN_URL`, and `ZONI_MQTT_BROKER_URL`.
4. **Fail-fast boot** — If any fatal configuration error is present, the backend prints a secret-safe summary and exits with code `1` before accepting traffic. Live validation diagnostics (without secret values) are also exposed at `GET /api/status` (`envValidation`).

---

## 2. Complete Environment Variable Inventory

### A. Core AI Integration (Server-Side)

| Variable | Mandatory / Optional | Integration | Where to Obtain | Dev Fallback Safe? | How to Validate | Unavailable Without It |
|---|---|---|---|---|---|---|
| `GEMINI_API_KEY` | **Mandatory** for server-managed AI; **Optional** if every client uses BYOK mode | Google Gemini REST & Live API (`server.ts`: `/api/chat`, `/api/chat/tool-result`, `/api/tts`, `/api/screen/analyze`, `/api/notifications/smart-reply`, `/live`) | [Google AI Studio API Keys](https://aistudio.google.com/apikey) or Google Cloud Vertex/Generative Language API | **No dummy key** (leaving it empty in dev is safe if clients enter their own BYOK key in Settings) | Startup format check (`16–512` URL-safe chars, no spaces, no placeholders) + `GET /api/status` shows `geminiConfigured: true` | Server-managed `/api/chat`, `/api/tts`, `/api/screen/analyze`, `/api/notifications/smart-reply`, and server-proxied `/live` voice sessions (clients with their own BYOK Gemini key still work directly) |

### B. Server Runtime & Network

| Variable | Mandatory / Optional | Integration | Where to Obtain | Dev Fallback Safe? | How to Validate | Unavailable Without It |
|---|---|---|---|---|---|---|
| `NODE_ENV` | Optional (default: `development`) | Express + Vite server mode (`server.ts`) | Set to `development` locally or `production` on Cloud Run / Docker / Render | **Yes** (`development`) | Startup check ensures value is `development`, `production`, or `test` | None (defaults safely to development Vite middleware) |
| `HOST` | Optional (default: `0.0.0.0`) | HTTP server network bind (`server.ts`) | Set to `127.0.0.1` for localhost-only or `0.0.0.0` for container/LAN access | **Yes** (`0.0.0.0`) | Server startup log prints bound `HOST:PORT` | None |
| `PORT` | Optional (default: `3000`) | Express HTTP + WebSocket port (`server.ts`) | Automatically injected by Cloud Run/Render/Railway, or set manually (`1–65535`) | **Yes** (`3000`) | Startup check verifies integer `1–65535`; `GET /health` responds `200 OK` | None |
| `APP_URL` | Optional | Public origin allowlist & deployment metadata (`server/security.ts`, `server/envConfig.ts`) | Your deployed HTTPS URL (e.g., `https://zoni-ai.example.run.app`) | **Yes** (empty is safe locally) | Startup check validates valid `http://` or `https://` origin | Automatic CORS/WebSocket allowlisting of your custom public domain |
| `ALLOWED_ORIGINS` | Optional | CORS + WebSocket origin enforcement (`server/security.ts`) | Exact comma-separated origins (e.g., `https://app.example.com,https://admin.example.com`) | **Yes** (localhost, `APP_URL`, `https://appassets.androidplatform.net`, Capacitor/Ionic origins are allowed automatically) | Startup check validates each entry is an exact `http(s)://` origin and rejects wildcard `*` | Cross-origin browser access from additional custom domains |
| `DISABLE_HMR` | Optional (dev-only) | Vite HMR toggle (`vite.config.ts`) | Set to `true` in non-HMR container previews | **Yes** (`false`) | Vite dev server startup | None |

### C. Shared Backend Authentication (Unified for Web & Android)

| Variable | Mandatory / Optional | Integration | Where to Obtain | Dev Fallback Safe? | How to Validate | Unavailable Without It |
|---|---|---|---|---|---|---|
| `ZONI_API_TOKEN` | **Optional** in local single-user dev; **Recommended** in public production | Express `/api/*` Bearer auth middleware & `/live` WebSocket upgrade gate (`server/security.ts`) | Generate a strong random secret locally, e.g. `openssl rand -hex 32` | **Yes in local dev only** (leaving empty disables auth for localhost). Never leave empty on a public internet server. | Startup check verifies `>=16` chars, no spaces, no placeholders; `GET /health` shows `authProtected: true`; unauthenticated `GET /api/status` returns `401` | Endpoint authentication protection on `/api/*` and `/live` (anyone on allowed origins could call server-managed endpoints) |

### D. Smart Socket / IoT Provider Selection System (Mutually Exclusive)

Configure **ONE** provider using `ZONI_SMART_SOCKET_PROVIDER`. Never enter credentials for multiple providers at once unless you explicitly pick the active one.

| Variable | Mandatory / Optional | Integration | Where to Obtain | Dev Fallback Safe? | How to Validate | Unavailable Without It |
|---|---|---|---|---|---|---|
| `ZONI_SMART_SOCKET_PROVIDER` | Optional (default: `auto`, recommended `none` if unused) | Smart Socket provider selector (`server/envConfig.ts`, `server/smartSocketService.ts`) | Choose one: `none`, `auto`, `home_assistant`, `tuya_smartlife`, `sonoff_ewelink`, `mqtt`, `tplink_tapo`, `matter` | **Yes** (`none` disables IoT cleanly) | Startup check validates enum value and ensures `auto` does not see conflicting multi-provider credentials | Automatic env-based Smart Socket boot (can still be configured in Settings) |
| `ZONI_HA_URL` | **Mandatory ONLY** when provider is `home_assistant` | Home Assistant REST API (`server/smartSocketService.ts`) | Your Home Assistant LAN address (`http://192.168.x.x:8123`) or Nabu Casa HTTPS URL | **No dummy URL** (leave empty if not using Home Assistant) | Startup validates `http(s)://` URL and blocks loopback/cloud metadata IPs; Settings → *Discover Devices* calls `/api/states` | Home Assistant smart light/socket discovery, status, and ON/OFF control |
| `ZONI_HA_TOKEN` | **Mandatory ONLY** when provider is `home_assistant` | Home Assistant REST API authentication | Home Assistant → Profile → Security → *Create Long-Lived Access Token* | **No dummy token** | Startup checks `>=12` chars & no placeholders; live check via `POST /api/iot/discover` | Home Assistant authentication and control |
| `ZONI_TUYA_ACCESS_ID` | **Mandatory ONLY** when provider is `tuya_smartlife` | Tuya / Smart Life OpenAPI v2.0 (`server/smartSocketService.ts`) | [Tuya IoT Platform](https://iot.tuya.com) → Cloud → Project Overview → Access ID / Client ID | **No dummy ID** | Startup checks non-empty & non-placeholder; live check via `POST /api/iot/discover` | Tuya / Smart Life cloud device discovery and switching |
| `ZONI_TUYA_ACCESS_SECRET` | **Mandatory ONLY** when provider is `tuya_smartlife` | Tuya / Smart Life OpenAPI v2.0 HMAC-SHA256 signing | Tuya IoT Platform → Cloud → Project Overview → Access Secret | **No dummy secret** | Startup checks `>=12` chars & no placeholders; live token handshake on `/v1.0/token` | Tuya / Smart Life request signing and device control |
| `ZONI_TUYA_REGION` | Optional when provider is `tuya_smartlife` (default: `in`) | Tuya regional endpoint selector (`in`, `us`, `eu`, `cn`) | Match the Data Center selected in your Tuya IoT Cloud project | **Yes** (`in`) | Startup checks enum `in \| us \| eu \| cn` | Correct regional endpoint (wrong region causes Tuya auth failure) |
| `ZONI_SONOFF_LAN_URL` | Optional when provider is `sonoff_ewelink` | Sonoff DIY Mode local LAN REST API (`http://<device-ip>:8081`) | Router DHCP table or eWeLink DIY tool on your local Wi-Fi | **Yes** (can be entered per device in Settings) | Startup validates LAN `http(s)://` URL; live check via `/zeroconf/info` | Default LAN URL for Sonoff DIY sockets |
| `ZONI_MQTT_BROKER_URL` | **Mandatory ONLY** when provider is `mqtt` | MQTT Smart Socket adapter | Your Mosquitto / EMQX / Home Assistant MQTT broker address (`mqtt://`, `mqtts://`, `ws://`, `wss://`) | **No dummy URL** | Startup validates protocol & hostname | MQTT broker configuration (note: direct HTTP switching still requires an HTTP/Home Assistant bridge) |

### E. Frontend & Android Build Variables

| Variable | Mandatory / Optional | Integration | Where to Obtain | Dev Fallback Safe? | How to Validate | Unavailable Without It |
|---|---|---|---|---|---|---|
| `VITE_SERVER_URL` *(alias: `VITE_BACKEND_URL`)* | Optional | React frontend & Android WebView backend origin (`src/utils/apiConfig.ts`) | Public HTTPS URL of your deployed Zoni Express backend (e.g., `https://zoni-ai.example.run.app`) | **Yes** (empty uses same-origin on Web, or standalone BYOK mode on Android APK) | `getServerBaseUrl()` returns normalized `http(s)://` URL; `GET /api/status` reaches backend | Connecting a standalone frontend or Android APK WebView to a remote Zoni backend (weather/IoT/server-AI proxy) |
| `ANDROID_KEYSTORE_PATH` | Optional (release APK signing only) | Android Gradle signing (`android/app/build.gradle.kts`) | Local path to your `.jks` / `.keystore` file generated with `keytool` | **Yes** (debug APK builds without it) | `./gradlew assembleRelease` | Signed Play Store / release APK |
| `ANDROID_KEYSTORE_PASSWORD` | Optional (release APK signing only) | Android Gradle signing | Password chosen when creating the `.jks` keystore | **Yes** | `./gradlew assembleRelease` | Signed release APK |
| `ANDROID_KEY_ALIAS` | Optional (release APK signing only) | Android Gradle signing | Key alias inside your `.jks` keystore | **Yes** | `./gradlew assembleRelease` | Signed release APK |
| `ANDROID_KEY_PASSWORD` | Optional (release APK signing only) | Android Gradle signing | Key password for the alias | **Yes** | `./gradlew assembleRelease` | Signed release APK |

---

## 3. Single-Provider Smart Socket Examples

Configure **only one** block in your `.env`:

**Home Assistant only:**
```env
ZONI_SMART_SOCKET_PROVIDER="home_assistant"
ZONI_HA_URL="http://192.168.1.50:8123"
ZONI_HA_TOKEN="<your-long-lived-access-token>"
```

**Tuya / Smart Life only:**
```env
ZONI_SMART_SOCKET_PROVIDER="tuya_smartlife"
ZONI_TUYA_ACCESS_ID="<your-tuya-access-id>"
ZONI_TUYA_ACCESS_SECRET="<your-tuya-access-secret>"
ZONI_TUYA_REGION="in"
```

**Sonoff DIY LAN only:**
```env
ZONI_SMART_SOCKET_PROVIDER="sonoff_ewelink"
ZONI_SONOFF_LAN_URL="http://192.168.1.60:8081"
```

**No Smart Socket / IoT:**
```env
ZONI_SMART_SOCKET_PROVIDER="none"
```

---

## 4. Unified Web & Android Backend Authentication Verification

Both the **Web frontend** and the **Android application** now use the exact same backend authentication contract:

1. **HTTP `/api/*` routes**: Every frontend API request (`/api/status`, `/api/chat`, `/api/chat/tool-result`, `/api/tts`, `/api/screen/analyze`, `/api/notifications/smart-reply`, `/api/weather`, `/api/iot/*`) uses `buildBackendAuthHeaders()` from `src/utils/apiConfig.ts`, attaching `Authorization: Bearer <ZONI_API_TOKEN>` whenever a backend token is saved.
2. **WebSocket `/live`**: `buildServerLiveWsUrl()` automatically appends `?token=<ZONI_API_TOKEN>` when a backend token is configured, matching `server/security.ts`'s `verifyWebSocketAuth()`.
3. **Android WebView origin allowlist**: `server/security.ts` includes `https://appassets.androidplatform.net` (Android `WebViewAssetLoader`) in `DEFAULT_ALLOWED_ORIGINS` alongside `capacitor://localhost` and `ionic://localhost`.
4. **Secure storage without hardcoding secrets in `VITE_*`**:
   - **Android APK**: Stored encrypted in Android Keystore via `SecureKeyManager.saveBackendApiToken()` and exposed to the shared WebView UI through `ZoniWebAppInterface` (`saveBackendApiToken`, `deleteBackendApiToken`, `getBackendApiTokenStatusJson`, `getBackendApiTokenForRequest`).
   - **Web browser**: Stored in `sessionStorage` (`zoni_backend_api_token_session`) — never embedded in compiled client JS bundles.
   - **UI**: Enter or clear the token in **Settings → Section 5 → Backend Auth (`ZONI_API_TOKEN`)** on both Web and Android.
5. **Credential redaction**: Both `SecureKeyManager.sanitizeSecret()` (Kotlin) and `sanitizeErrorText()` (TypeScript) redact `token=`, `Bearer ...`, `key=`, `AIza...`, and `AQ....` from errors and diagnostics.
