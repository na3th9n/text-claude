# text-claude

Text an AI agent over iMessage. Linq provides the phone line; this server is the brain.
The model sits behind one interface, so you can switch between the Claude API and a
self-hosted model by changing `.env`.

```
iPhone ──iMessage──▶ Linq ──webhook──▶ this server ──▶ LLMProvider
                                          │              ├─ anthropic          (Claude API, now)
                                          │              └─ openai-compatible  (Ollama / llama.cpp / vLLM, later)
                                          ├─ SQLite (history, dedupe, usage)
iPhone ◀──iMessage── Linq ◀──REST API─────┘
```

## What it does (v1)

- 1:1 chat with memory (last `HISTORY_LIMIT` messages per chat)
- Agent loop with tool support (add tools in `src/tools.ts`); current date and time is in the system prompt
- Only your texts and the bot's final replies are kept in history (tool steps aren't resent later)
- Only answers numbers in `ALLOWED_HANDLES`; ignores group chats for now
- Cost guards: `MAX_OUTPUT_TOKENS`, `DAILY_MESSAGE_LIMIT`, `MAX_TOOL_ROUNDS`
- Verifies Linq's webhook signatures, replies 200 straight away and does the model work after, and skips repeat deliveries of the same event
- Read receipt and typing indicator while it thinks
- Answers texts from the same chat one at a time, in order (two quick texts get two replies)
- Commands: `/help`, `/usage` (today's messages and tokens), `/reset` (clear its memory of the conversation)
- Timeouts and retries on model calls; finishes replies in flight on shutdown

No runtime dependencies: `node:http`, `node:sqlite`, `fetch`, `node:crypto`.
Needs Node 22.13+ (`node:sqlite` without a flag).

## Setup

**Step by step, with a QA checklist: [docs/DEMO.md](docs/DEMO.md).** Short version:

```bash
npm install
cp .env.example .env                    # keys + your number
npm test                                # 35 tests, no network needed
npm run chat                            # talk to the agent in your terminal (no Linq needed)
cloudflared tunnel --url http://localhost:8787            # public URL for Linq
npm run webhooks -- create https://<tunnel-url> --replace # prints LINQ_WEBHOOK_SECRET for .env
npm start
npm run doctor -- https://<tunnel-url>  # checks keys, model, Linq and tunnel
```

> Environment variables already set in your shell take priority over `.env`.

## Deploy: an always-on PC + a tunnel

The bot stores data in SQLite and expects to keep running, so a machine you control is the
natural fit, and it's the same box that will run your local model later. A tunnel gives
you a free public HTTPS URL without opening ports on your router.

```bash
# on the always-on machine: install Node 22.13+ and cloudflared, then
cloudflared tunnel --url http://localhost:8787   # quick test URL; changes on every restart
```

For a URL that never changes (so the webhook never needs re-creating), use Tailscale
Funnel instead: free, no domain needed. See the end of [docs/DEMO.md](docs/DEMO.md).

Keep it running with systemd (`~/.config/systemd/user/text-claude.service`):

```ini
[Unit]
Description=text-claude bot
After=network-online.target

[Service]
WorkingDirectory=%h/text-claude
ExecStart=/usr/bin/npm start
Restart=on-failure

[Install]
WantedBy=default.target
```

```bash
systemctl --user enable --now text-claude
loginctl enable-linger $USER   # keep it running when you're logged out
```

The PC has to stay on while you're away (e.g. travelling). If that's not an option,
any small always-on host with a persistent disk works too. Vercel doesn't: its
filesystem doesn't keep the SQLite file.

## Switching to a self-hosted model

```bash
# install Ollama, pull a small model, then in .env:
LLM_PROVIDER=openai-compatible
OPENAI_BASE_URL=http://localhost:11434/v1
OPENAI_MODEL=qwen2.5:3b
```

Restart the service and you're done. Try it with `npm run chat` first to compare answers.
Anything that speaks the OpenAI chat-completions format works the same way: llama.cpp's
server, vLLM or LM Studio, on this PC or on a GPU box elsewhere (just change the URL).

**On a small GPU** (2–4 GB of VRAM), so expect quantized models of roughly 1–4B
parameters. They chat fine but call tools unreliably. That's why tools run in your
code, not the provider's, and the agent has a fallback when tool rounds run out. A
bigger GPU later means only a different `OPENAI_MODEL`.

## Layout

| Path | What |
|---|---|
| `src/server.ts` | Startup: config, wiring, graceful shutdown |
| `src/app.ts` | HTTP app: webhook endpoint, signature check, dedupe, per-chat queue |
| `src/linq.ts` | Linq client, signature verification, payload parsing |
| `src/handler.ts` | Allowlist, limits and commands for one inbound message; `ChatQueue` |
| `src/agent.ts` | Model → tools → model loop and system prompt |
| `src/tools.ts` | Tool registry (add tools here) |
| `src/llm/` | `LLMProvider` interface + Anthropic and OpenAI-compatible adapters |
| `src/store.ts` | SQLite: history, processed events, daily usage |
| `src/llm/http.ts` | fetch with timeout and retries (429, 5xx, 529) |
| `scripts/` | `chat` (terminal chat), `webhooks` (list/create/delete), `doctor` (preflight check) |

## Next steps

1. **Web search tool**: a search API wrapped as a tool in `src/tools.ts`, so it works with any provider.
2. **Scheduled tasks**: a `schedule_task` tool and a timer loop, so you can text "every morning at 8, send me…".
3. **Group mode**: remove the `isGroup` skip in `handler.ts` and add @-mention gating plus poll handling.

## License

MIT. See [LICENSE](LICENSE).
