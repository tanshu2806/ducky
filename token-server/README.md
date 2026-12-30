# Ducky Standalone Token Server

A lightweight, **zero-dependency** Node.js HTTP server that issues short-lived LiveKit tokens for the **Ducky LeetCode Edition** Chrome extension — so you don't need to keep the Next.js `web/` app running just for `/api/token`.

## Local usage

It automatically reads `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and `AGENT_NAME` from `token-server/.env.local` or `../agent/.env.local`:

```bash
cd token-server
node server.mjs
```

By default it listens on `http://127.0.0.1:3001`:
- `GET /health` — server & credential health check
- `POST /api/token` — creates a 15-minute LiveKit participant token and dispatches `ducky`

In the extension's **Settings**, point **Token endpoint URL** to `http://localhost:3001/api/token` (or keep `http://localhost:3000/api/token` if using `web/`).

## Production / deployment

When binding to a non-localhost interface (`TOKEN_SERVER_HOST=0.0.0.0`), the server requires `DUCKY_TOKEN_SECRET`:

```env
TOKEN_SERVER_HOST=0.0.0.0
PORT=3001
LIVEKIT_URL=wss://your-project.livekit.cloud
LIVEKIT_API_KEY=...
LIVEKIT_API_SECRET=...
DUCKY_TOKEN_SECRET=replace-with-a-long-random-secret
ALLOWED_ORIGINS=chrome-extension://<your-extension-id>
```

Set the same secret in the extension's **Settings → Bearer token (optional)**. The server sends `Authorization: Bearer <secret>` validation and includes per-IP rate limiting (`RATE_LIMIT_MAX`, default `25/min`).
