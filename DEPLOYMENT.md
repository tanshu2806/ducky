# Ducky — Production Deployment & Operations Guide

## Architecture

```text
Chrome Side Panel (extension/, WXT MV3)
  ├─ Content Script (isolated world) + Monaco Bridge (MAIN world)
  ├─ HTTPS POST /api/token ──► Token Server (token-server/, Node 24, 0 deps)
  └─ WebRTC + Text Streams + RPC ──► LiveKit Cloud ◄──► Voice Agent (agent/, Python + Docker)
                                                            └─ LiveKit Inference (STT / LLM / TTS)

Optional Web App (web/, Next.js 15.5.28)
```

- **No database is required** for the single-user extension: practice history and notes stay in browser `localStorage` (max 100 entries) and full audio/source code are never persisted on any custom backend.

## Environments (dev / staging / prod)

Keep separate LiveKit Cloud projects and secrets for each environment. Never reuse dev credentials in production or commit `.env.local` files.

### 1. Python Voice Agent (`agent/`)

Deploy with LiveKit Cloud CLI or the non-root container in [`agent/Dockerfile`](agent/Dockerfile):

```bash
cd agent
lk cloud auth
lk agent create
```

Required environment variables:
- `LIVEKIT_URL`
- `LIVEKIT_API_KEY`
- `LIVEKIT_API_SECRET`

Optional operational variables:
- `MENTOR_LLM`, `MENTOR_STT`, `MENTOR_STT_LANGUAGE`, `MENTOR_TTS`, `MENTOR_VOICE`
- `IDLE_NUDGE_SECONDS` (default `35`), `MAX_NUDGES_PER_PROBLEM` (default `3`)
- `MAX_CHAT_MESSAGES` (default `40`) — caps conversation history length for cost control
- `LOG_FORMAT=json` — structured JSON logs (no source code, tokens, or audio logged)
- `LOG_LEVEL=INFO`

### 2. Standalone Token Server (`token-server/`)

Build and run with [`token-server/Dockerfile`](token-server/Dockerfile) behind HTTPS/TLS:

```bash
docker build -t ducky-token-server ./token-server
docker run -p 3001:3001 --env-file .env.production ducky-token-server
```

Required production environment variables (see [`token-server/.env.example`](token-server/.env.example)):
- `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`
- `AGENT_NAME=ducky`
- `TOKEN_SERVER_HOST=0.0.0.0`
- `DUCKY_TOKEN_SECRET` — **required** when binding non-localhost (replace with per-user OAuth/JWT verification before public multi-user launch!)
- `ALLOWED_ORIGINS=chrome-extension://<published-extension-id>`
- `TRUST_PROXY=true` (only when behind a trusted reverse proxy)
- `RATE_LIMIT_MAX=25`

Health & metrics endpoint: `GET /health` returns uptime, credential readiness, and request/token/auth/rate-limit counters with `X-Request-Id` correlation headers.

> **Multi-user authentication note:** For public multi-user launch, replace the static `DUCKY_TOKEN_SECRET` check with real user auth (e.g., Clerk, Auth0, Supabase Auth, or Google OAuth via `chrome.identity`) and use a shared rate limiter (e.g., Redis/Upstash) if running multiple replicas.

### 3. Next.js Web App (`web/`, optional)

- Security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) are configured in [`web/next.config.ts`](web/next.config.ts).
- [`web/app/api/token/route.ts`](web/app/api/token/route.ts) intentionally refuses to run in production without adding user authentication.

### 4. Chrome Extension (`extension/`)

1. Add your production HTTPS token endpoint origin to `host_permissions` in [`extension/wxt.config.ts`](extension/wxt.config.ts).
2. Build and package:
   ```bash
   cd extension
   pnpm install --frozen-lockfile
   pnpm compile && pnpm test && pnpm build && pnpm zip
   ```
3. Upload the generated zip from `extension/.output/` to the Chrome Web Store.

## CI/CD

Root workflow [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push/PR to `main`:
- `extension`: TypeScript check, unit tests, production build, `pnpm audit --prod --audit-level=high`
- `token-server`: syntax check + security/unit tests (`server.test.mjs`)
- `agent`: `ruff check` + `pytest`
- `web`: `pnpm lint`, `pnpm build`, `pnpm audit --prod --audit-level=critical`

## Privacy & Data Retention

- Audio streams transit LiveKit Cloud in real time and are not stored by this codebase.
- Code snapshots, cursor position, and visible run/submit results are sent only while a voice session is active, bounded by server-side caps, and wrapped in `<untrusted_editor_data>` delimiters.
- Practice history is stored locally in the user's browser and can be cleared anytime via **History → Clear all**.
- Logs emit only operational metadata (`requestId`, status codes, latency, event names) — never API keys, tokens, or student code.

## Troubleshooting

- **401 Unauthorized:** Check that `authToken` in extension **Settings** matches `DUCKY_TOKEN_SECRET`.
- **403 Origin not allowed:** Add `chrome-extension://<your-extension-id>` to `ALLOWED_ORIGINS`.
- **429 Too many requests:** Wait 60s or raise `RATE_LIMIT_MAX`.
- **Microphone permission denied:** Re-enable microphone access in Chrome site/extension settings and reconnect.
- **Extension not attaching on LeetCode:** Refresh the LeetCode problem tab once after loading/reloading the unpacked extension.
