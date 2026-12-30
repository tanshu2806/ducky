# Ducky LeetCode Edition (Chrome Extension)

A Chrome Side Panel extension built with [WXT](https://wxt.dev/) that connects the **Ducky** LiveKit voice coding mentor directly to [LeetCode](https://leetcode.com/problems/).

## What it does

- **Live problem & language sync** — detects the active LeetCode problem title, difficulty, language, and description statement, and streams updates to the Ducky Python agent.
- **Live Monaco editor sync** — tracks your code, cursor line, and language in real time (and reconnects automatically across SPA navigation and language switches).
- **Execution result sync** — watches Run and Submit results on LeetCode and lets Ducky react to accepted or failing runs.
- **In-editor mentoring marks (LiveKit RPC)** — Ducky can:
  - **Highlight a line** in LeetCode's editor with a short note.
  - **Dictate one line of code** as ghost text (`Tab` to accept with undo support, `Esc` to dismiss).
  - **Run your tests** on LeetCode.
  - **Open another problem** by LeetCode slug.
- **Voice UI** — live speaking/listening indicator, mic mute toggle, live captions/transcript, and configurable token endpoint (defaults to `http://localhost:3000/api/token`).

## Setup

1. Make sure both the **agent** (`agent/`) and the **web app** (`web/`, which serves `http://localhost:3000/api/token` in development) are running — see the root [README](../README.md).
2. Install dependencies and build the extension:

```bash
cd extension
pnpm install
pnpm build
```

3. Load the unpacked extension in Chrome / Brave / Edge:
   - Open `chrome://extensions`
   - Enable **Developer mode**
   - Click **Load unpacked** and select `extension/.output/chrome-mv3`
4. Open any problem at `https://leetcode.com/problems/<slug>/` (refresh once if it was already open before loading the extension), click the **Ducky** toolbar icon to open the side panel, and click **Connect voice mentor**.

## Development

```bash
pnpm dev       # WXT dev mode with reload
pnpm compile   # TypeScript typecheck
pnpm build     # Production Chrome MV3 build
pnpm zip       # Package extension zip
```
