# KeyTap

**One OpenAI-compatible endpoint for every model you already pay for.**

KeyTap is a lightweight gateway that sits in front of hosted APIs and local CLIs, exposing them all through the same `/v1/*` surface your tools already speak. Point any OpenAI SDK at it, pick a namespaced model id, and ship.

Built with [Elysia](https://elysiajs.com); runs on Node.js or Bun.

```mermaid
flowchart TB
  App["Your app / SDK"]
  Gateway["KeyTap · localhost:4545"]

  subgraph providers["Providers"]
    direction LR
    OR["OpenRouter<br/>(HTTP API)"]
    DS["DeepSeek<br/>(HTTP API)"]
    CC["Claude Code<br/>(CLI)"]
    CX["Codex<br/>(CLI)"]
    OC["OpenCode<br/>(CLI)"]
  end

  App -->|"OpenAI wire format"| Gateway
  Gateway --> OR
  Gateway --> DS
  Gateway --> CC
  Gateway --> CX
  Gateway --> OC
```

## Why KeyTap?

Most teams end up juggling multiple AI backends: an OpenRouter key for hosted models, Claude Code or Codex for subscription access, OpenCode for local agents, and a pile of SDK-specific config. KeyTap unifies them behind one local HTTP server.

- **Drop-in compatibility** — Works with the official OpenAI SDKs, LangChain, Cursor-style clients, curl, and anything else that hits `/v1/chat/completions`.
- **Namespaced model IDs** — Route by prefix: `openrouter/anthropic/claude-sonnet-4.5`, `deepseek/deepseek-v4-flash`, `codex/gpt-5`, `claude-code/claude-sonnet-4-6`, `opencode/...`.
- **CLI providers as HTTP** — Wrap `claude`, `codex`, and `opencode` binaries so local tools become normal API calls.
- **Streaming** — SSE normalized to OpenAI delta chunks with `[DONE]` sentinels (see Limitations for CLI providers).
- **Image generation** — `/v1/images/generations` via Codex, with assets served from `/generated/*`.
- **Live OpenAPI** — Interactive docs at `/openapi`, generated from route definitions.

## Quick start

**Requirements:** Node.js 20+ or [Bun](https://bun.sh) 1.x

```bash
npx keytap-cli        # npm
pnpm dlx keytap-cli    # pnpm
yarn dlx keytap-cli    # yarn
bunx keytap-cli       # bun
```

Or install it once: `npm install -g keytap-cli`, then run `keytap`.

From source (needs Bun):

```bash
git clone https://github.com/Abdul-Hadi-Waseem/KeyTap.git keytap
cd keytap
bun install
bun run dev         # or: bun run build && node dist/keytap.js
```

On start it checks which of `claude`, `codex` and `opencode` are installed and logged in, then prints
everything a project asks for:

```
Base URL:  http://127.0.0.1:4545/v1
API key:   sk-local-...
Models:    claude-code/claude-opus-5-5, ...
.env:
OPENAI_BASE_URL=http://127.0.0.1:4545/v1
OPENAI_API_KEY=sk-local-...
OPENAI_MODEL=claude-code/claude-opus-5-5
Dashboard: http://127.0.0.1:4545/
```

The dashboard at `/` shows the same info with copy buttons and ready `.env`, curl and SDK snippets.

- **Port:** 4545 by default; if it is busy KeyTap tries the next free one. `PORT=5000 keytap` pins a port
  (and fails clearly if it is taken).
- **API key:** generated on first run and stored in `~/.config/keytap/key` (mode 600). Every `/v1/*` call
  needs `Authorization: Bearer <key>`, because any web page in your browser can reach localhost.
- **Localhost only:** the server binds to `127.0.0.1`.

```bash
KEY=$(cat ~/.config/keytap/key)
curl -H "Authorization: Bearer $KEY" http://127.0.0.1:4545/v1/models
curl -H "Authorization: Bearer $KEY" http://127.0.0.1:4545/v1/providers
curl http://127.0.0.1:4545/healthz
```

### Chat completion

```bash
curl http://127.0.0.1:4545/v1/chat/completions \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openrouter/anthropic/claude-sonnet-4.5",
    "messages": [{"role": "user", "content": "Summarize KeyTap in one sentence."}]
  }'
```

Streaming:

```bash
curl http://127.0.0.1:4545/v1/chat/completions \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openrouter/openai/gpt-4.1",
    "stream": true,
    "messages": [{"role": "user", "content": "Count to five."}]
  }'
```

### Use with the OpenAI SDK

**TypeScript**

```ts
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://127.0.0.1:4545/v1",
  apiKey: process.env.KEYTAP_KEY, // contents of ~/.config/keytap/key
});

const res = await client.chat.completions.create({
  model: "deepseek/deepseek-v4-flash",
  messages: [{ role: "user", content: "Write a launch checklist." }],
});

console.log(res.choices[0].message.content);
```

**Python**

```python
import os
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:4545/v1", api_key=os.environ["KEYTAP_KEY"])

stream = client.chat.completions.create(
    model="codex/gpt-5",
    stream=True,
    messages=[{"role": "user", "content": "Explain SSE in one paragraph."}],
)

for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="")
```

## Limitations

- **Claude Code provider:** no tool/function calling (a request with `tools` gets a clear 400) and no
  token-by-token streaming: with `stream: true` the whole reply arrives as one chunk at the end.
- **Codex and OpenCode providers** are less tested than Claude Code.
- **Your machine, your login.** KeyTap only listens on `127.0.0.1` and is meant for your own use of the
  subscription you are logged into. Do not host it or share it with others; check your provider's terms.

## Providers

| Provider | Type | Model prefix | Notes |
|----------|------|--------------|-------|
| **OpenRouter** | HTTP | `openrouter/` | Full hosted catalog. Anthropic models get automatic prompt caching. Default provider sort: latency. |
| **DeepSeek** | HTTP | `deepseek/` | Native DeepSeek API. Thinking mode enabled by default with high reasoning effort. |
| **Claude Code** | CLI | `claude-code/` | Anthropic's coding CLI behind an OpenAI endpoint. |
| **Codex** | CLI | `codex/` | OpenAI's coding CLI. Also powers image generation. |
| **OpenCode** | CLI | `opencode/` | Open-source agentic coder, callable from any OpenAI client. |

Model ids are always `provider/native-id`. For OpenRouter, the native id includes the upstream vendor path (e.g. `anthropic/claude-sonnet-4.5`).

Check what's available:

```bash
curl -H "Authorization: Bearer $KEY" http://127.0.0.1:4545/v1/providers
curl -H "Authorization: Bearer $KEY" http://127.0.0.1:4545/v1/providers/openrouter/models
```

## API surface

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/v1/chat/completions` | Chat completion (streaming and non-streaming) |
| `POST` | `/v1/images/generations` | Image generation (Codex) |
| `GET` | `/v1/models` | Aggregated model catalog |
| `GET` | `/v1/models/:id` | Single model metadata |
| `GET` | `/v1/providers` | Provider health, CLI path/version and login status |
| `GET` | `/v1/providers/:id/models` | Models for one provider |
| `GET` | `/` | Dashboard (browsers) or gateway metadata (JSON) |
| `GET` | `/dashboard.json` | Dashboard data incl. the key; same-origin only |
| `GET` | `/openapi` | OpenAPI spec + interactive docs |
| `GET` | `/healthz` | Liveness probe (`{ ok: true }`) |
| `GET` | `/generated/*` | Static serve for generated images |

All `/v1/*` routes need `Authorization: Bearer <key>`.

Errors are returned in OpenAI-compatible shape.

## Configuration

When run from source with `bun run dev`, copy `.env.example` to `.env` and set what you need; the published `keytap` command does not read `.env` files, only real environment variables. Providers without credentials or binaries still register — they just report unhealthy until configured.

```env
PORT=4545

# OpenRouter
OPENROUTER_API_KEY=
OPENROUTER_SITE_URL=http://localhost
OPENROUTER_APP_NAME=keytap
OPENROUTER_PROVIDER_SORT=latency   # latency | throughput | price | none

# DeepSeek
DEEPSEEK_API_KEY=
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_DEFAULT_THINKING=enabled  # enabled | disabled | none
DEEPSEEK_DEFAULT_REASONING_EFFORT=high  # high | max

# Local CLIs (defaults: claude, codex, opencode on PATH)
CLAUDE_CODE_BIN=
CODEX_BIN=
OPENCODE_BIN=

# Codex image generation
CODEX_IMAGE_MODEL=gpt-5.5
CODEX_IMAGE_REASONING_EFFORT=

# Timeouts (ms)
CLI_TIMEOUT_MS=600000
OPENROUTER_TIMEOUT_MS=600000
DEEPSEEK_TIMEOUT_MS=600000

# Logging — set to 0 to silence per-call logs
LLM_LOG=1
```

### Provider-specific notes

**OpenRouter** — Requests default to `provider.sort = "latency"` when the caller does not supply a `provider` object. Override with `OPENROUTER_PROVIDER_SORT=throughput`, `price`, or `none`.

**DeepSeek** — Chat requests default to thinking mode with `reasoning_effort = "high"`. Override per request with `reasoning_effort`, or set `DEEPSEEK_DEFAULT_THINKING=disabled` / `none` and `DEEPSEEK_DEFAULT_REASONING_EFFORT=max` in the environment.

**CLI providers** — Require the respective binary installed and authenticated. The gateway spawns them as child processes and translates stdin/stdout into OpenAI-shaped responses.

## Development

```bash
bun run dev        # watch mode
bun test           # unit tests
bun run typecheck  # TypeScript
```

Project layout:

```
src/
  index.ts           # server entry + static routes
  config.ts          # env parsing
  routes/            # /v1/* handlers
  providers/         # provider adapters
  lib/               # OpenAI shape, SSE, CLI spawn, etc.
public/index.html    # dashboard
tests/               # unit tests
```

## License

MIT
