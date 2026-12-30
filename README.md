# 🦆 Ducky: a voice mentor for coding practice

Ducky sits next to you while you solve coding problems. You talk to it, it reads your code, and it nudges you toward the answer. When you're truly stuck, it dictates **one line**. It's instructed never to give you the full solution, even if you beg.

Built with [LiveKit Agents](https://docs.livekit.io/agents/), [LiveKit Cloud](https://cloud.livekit.io/) and [LiveKit Inference](https://docs.livekit.io/agents/models/inference/).

> This project was made for a YouTube video sponsored by LiveKit.

## What Ducky can do

- **Talk with you** in real time. You can interrupt it at any point.
- **Read your code**, your cursor position and your last test run.
- **Point at a line** by highlighting it in your editor.
- **Dictate one line** as ghost text. Press <kbd>Tab</kbd> to accept it.
- **Run your tests** when you ask, then talk through the failures.
- **Speak first** if you've been quiet and haven't typed for a while.

When you're stuck, Ducky climbs a hint ladder one step at a time:

1. Ask a guiding question
2. Name the concept
3. Describe the pseudocode
4. Dictate a single line

There are six JavaScript problems: Two Sum, Valid Parentheses, Best Time to Buy and Sell Stock, Climbing Stairs, Longest Substring Without Repeating Characters, and Merge Intervals.

## How it works

```mermaid
flowchart LR
    B["Browser<br/>Next.js + Monaco editor"]
    R(("LiveKit Cloud<br/>room"))
    A["Ducky agent<br/>Python + LiveKit Agents"]
    I["LiveKit Inference<br/>STT, LLM, TTS"]

    B <-->|voice over WebRTC| R
    R <-->|voice| A
    B -->|text streams: code, test runs| R
    R -->|text streams| A
    A -->|RPC: highlight, suggest, run tests| R
    R -->|RPC| B
    A <--> I
```

- **Browser to agent:** LiveKit text streams carry your code, cursor position and test results.
- **Agent to browser:** Ducky's tools use LiveKit RPC to highlight a line, suggest a line, run the tests or open a problem.
- **Fresh context:** each time you speak, the agent adds the current editor state to that turn before the LLM replies.
- **Tests run in your browser**, inside a Web Worker.

## Run it locally

### You need

- A [LiveKit Cloud](https://cloud.livekit.io/) project. Its credentials also cover the models, so you don't need separate model provider keys.
- [uv](https://docs.astral.sh/uv/getting-started/installation/) for the Python agent
- Node.js 24 and [pnpm](https://pnpm.io/installation) for the web app

### 1. Clone the repository

```bash
git clone https://github.com/hiteshchoudhary/leetcode-livekit-voice-agent.git
cd leetcode-livekit-voice-agent
```

### 2. Add your credentials

```bash
cp agent/.env.example agent/.env.local
cp web/.env.example web/.env.local
```

Fill in these three values in **both** files, using the same LiveKit Cloud project:

```env
LIVEKIT_URL=
LIVEKIT_API_KEY=
LIVEKIT_API_SECRET=
```

In `web/.env.local`, keep `AGENT_NAME=ducky` and leave `LIVEKIT_TOKEN_SERVER_ID` blank. Git ignores both `.env.local` files. Never commit them.

### 3. Start the agent

```bash
cd agent
uv sync
uv run python src/agent.py download-files
uv run python src/agent.py dev
```

### 4. Start the web app

In a second terminal, from the repository root:

```bash
cd web
pnpm install
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000), start a session with Ducky and allow microphone access.

## Settings

These are optional. Set them in `agent/.env.local`.

| Variable | Default | What it changes |
|---|---|---|
| `MENTOR_LLM` | `google/gemini-3.5-flash` | Language model |
| `MENTOR_STT` | `deepgram/flux-general-multi` | Speech-to-text model |
| `MENTOR_STT_LANGUAGE` | `multi` | Speech-to-text language |
| `MENTOR_TTS` | `fishaudio/s2.1-pro` | Text-to-speech model |
| `MENTOR_VOICE` | a Fish Audio voice ID | Ducky's voice. Change it if you change the text-to-speech provider. |
| `IDLE_NUDGE_SECONDS` | `35` | How long you can be idle before Ducky checks in |
| `MAX_NUDGES_PER_PROBLEM` | `3` | Most unprompted check-ins per problem |

## Test Ducky's behaviour

[`agent/scenarios.yaml`](agent/scenarios.yaml) describes five simulated students, including one who begs for the full solution. To run them, install the [LiveKit CLI](https://docs.livekit.io/intro/basics/cli/), then:

```bash
cd agent
set -a && source .env.local && set +a
lk agent simulate text --scenarios scenarios.yaml
```

Simulations run on LiveKit Cloud and use your project's quota.

## Deploy

With the LiveKit CLI installed, link your account and deploy the agent to LiveKit Cloud:

```bash
lk cloud auth
cd agent
lk agent create
```

The web app's token endpoint, [`web/app/api/token/route.ts`](web/app/api/token/route.ts), is for local development and refuses to run in production. Add your own authentication to it before you put the web app online.

## Project structure

```text
agent/                     Python voice agent
  src/agent.py             Ducky's instructions, tools and idle check-ins
  src/problems.py          Private mentor notes for each problem
  scenarios.yaml           Simulated students
web/                       Next.js app
  components/ducky/        Editor, problem, test and mentor panels
  hooks/useDuckyBridge.ts  Text streams and RPC between editor and agent
  lib/problems.ts          Problems and test cases
  lib/runner.ts            Test runner
```

## Chrome Extension (LeetCode Edition)

The [`extension/`](extension/) folder adds a Chrome Side Panel extension that connects Ducky directly to `https://leetcode.com/problems/*` — with live problem statement/language/code/cursor sync, structured Run/Submit error parsing with auto error-line highlights, **Mentor / Interview / Explain** modes, quick actions (`Hint`, `Review`, `Complexity`, `Dry run`), typed chat, live captions, audio-reactive orb, practice history with notes, and LiveKit RPC ghost-text suggestions (`Tab`/`Esc`).

You can run the extension with either the standalone zero-dependency [`token-server/`](token-server/) (`node token-server/server.mjs`, port `3001`) or the Next.js `web/` app (port `3000`). See [`extension/README.md`](extension/README.md), [`token-server/README.md`](token-server/README.md), and [`DEPLOYMENT.md`](DEPLOYMENT.md) for production deployment, CI/CD, and security notes.

## Credits

The agent started from LiveKit's `agent-starter-python` template and the web app from `agent-starter-react`. Both are MIT licensed: see [`agent/LICENSE`](agent/LICENSE) and [`web/LICENSE`](web/LICENSE).
