# Ducky LeetCode Edition (Chrome Extension)

A Chrome Side Panel extension built with [WXT](https://wxt.dev/) that connects the **Ducky** LiveKit voice coding mentor directly to [LeetCode](https://leetcode.com/problems/).

## What it does

- **Live problem & language sync** — detects the active LeetCode problem title, difficulty, language, and description statement, and streams updates to the Ducky Python agent.
- **Live Monaco editor sync** — tracks your code, cursor line, and language in real time (and reconnects automatically across SPA navigation and language switches). Live Code preview is collapsible to keep the panel compact.
- **Structured execution results & auto error highlight** — parses `Accepted`, `Wrong Answer`, `Runtime Error`, `Compilation Error`, and `TLE` into structured badges (`Runtime`, `Memory`, `Input`, `Output`, `Expected`, `Stdout`) and automatically highlights error line numbers inside LeetCode's Monaco editor.
- **Mentor modes & quick actions** — switch between **Mentor**, **Interview** (no unprompted hints/idle nudges), and **Explain** modes. Use one-click **Hint**, **Review**, **Complexity**, and **Dry run** chips or type messages directly into the chat input.
- **In-editor mentoring marks (LiveKit RPC)** — Ducky can highlight a line with a note, dictate one line of code as ghost text (`Tab` to accept with undo support, `Esc` to dismiss), run tests on LeetCode, and open another problem by slug.
- **Practice history & notes** — automatically saves visited/solved problems, attempt counts, and timestamps, with editable time/space complexity and takeaway notes.
- **Standalone token server support** — includes a pre-connect server health check and optional Bearer token auth so you can run [`token-server/`](../token-server/) (`http://localhost:3001/api/token`) without running the Next.js `web/` app, or switch to `:3000` in Settings.

## Setup

1. Start the **agent** (`agent/`).
2. Start **either** the standalone token server (`node token-server/server.mjs`, default `:3001`) **or** the Next.js web app (`web/`, `:3000`).
3. Install dependencies and build the extension:

```bash
cd extension
pnpm install
pnpm build
```

4. Load the unpacked extension in Chrome / Brave / Edge:
   - Open `chrome://extensions`
   - Enable **Developer mode**
   - Click **Load unpacked** and select `extension/.output/chrome-mv3`
5. Open any problem at `https://leetcode.com/problems/<slug>/` (refresh once if already open), open the **Ducky** side panel, and click **Connect voice mentor**.

## Development & Tests

```bash
pnpm dev       # WXT dev mode with reload
pnpm compile   # TypeScript typecheck
pnpm test      # Unit tests for parsers, Monaco helpers, and history
pnpm build     # Production Chrome MV3 build
pnpm zip       # Package extension zip
```
