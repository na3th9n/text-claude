# text-claude: context for Claude Code

Personal details (owner, machines, timezone) live in the git-ignored `private/` folder and are loaded here if present:
@private/PERSONAL.md

Personal iMessage assistant. The owner texts a Linq phone line; Linq sends a webhook to this
server; the server runs an LLM agent and replies through Linq's API.

## Decisions so far
- **Stack:** TypeScript on Node 22.13+, no runtime dependencies (node:http, node:sqlite, fetch, node:crypto). Dev only: tsx, typescript.
- **Messaging:** Linq iMessage API, free Hobby tier (up to 20 contacts). Webhooks are verified with Standard Webhooks HMAC (`webhook-id`, `webhook-timestamp`, `webhook-signature`). The server replies 200 immediately and does the model work afterwards (Linq times out after 10s). Events are deduped by `event_id`.
- **Model:** Claude API, `claude-haiku-5-5` (cheapest: $0.10 / $0.50 per million tokens), with a $5/month spend limit set in the Anthropic Console. Haiku 5.5 thinks by default and thinking counts against `max_tokens`, so we send `output_config.effort` (`ANTHROPIC_EFFORT`, default `low`) and `MAX_OUTPUT_TOKENS` defaults to 1500. Raw `fetch`, not the SDK, to keep zero runtime deps; `src/llm/http.ts` adds the timeout and retries the SDK would give. The model sits behind the `LLMProvider` interface in `src/llm/`, so a self-hosted model is a config change: `LLM_PROVIDER=openai-compatible` + `OPENAI_BASE_URL` (Ollama, llama.cpp, vLLM). The long-term plan is self-hosting on an always-on Linux PC with a small GPU (so only small models), and later better hardware.
- **Tools run in our code**, not the provider's, so they work with any model. No tools are registered yet.
- **Token savings:** the current date and time goes in the system prompt (as the last line, so the rest of the prompt stays identical for future prompt caching). Only user texts and final replies are saved to history; tool steps are not.
- **Ordering:** `ChatQueue` handles one message per chat at a time, so quick back-to-back texts get in-order replies and clean history.
- **Demo setup:** Cloudflare quick tunnel on a laptop for the first demo (URL changes on restart, so `npm run webhooks -- create <url> --replace`). Tailscale Funnel on the always-on PC for a stable URL with no domain.
- **Scope now:** 1:1 chats only, for numbers in `ALLOWED_HANDLES`. Group chats are ignored for now.
- **Deploy plan:** always-on Linux PC + Tailscale Funnel (or a named Cloudflare Tunnel if a domain is added) + systemd. Not Vercel, because the SQLite file doesn't persist there.

## Roadmap
1. `web_search` tool (via a search API, so it doesn't depend on the provider).
2. `schedule_task` tool and a scheduler loop, so the bot can text the owner on a schedule (replacing some Claude app scheduled tasks).
3. Group-chat planner mode: @-mention gating, native Linq polls (`poll.vote.added` / `poll.vote.removed` webhooks), a "collecting" window to read untagged replies, then suggest a day, time and booking link. Planning only, never booking. Optional later: a browsing agent (e.g. Browser Use Cloud) for live open times, read-only.
4. Optimizations: lower `HISTORY_LIMIT`, summarize older history, and use prompt caching once prompts are long enough.

## Commands
- `npm test`: 35 tests (node:test via tsx), no network needed, including an end-to-end webhook → Claude → Linq test against fake servers (`test/e2e.test.ts`)
- `npm run chat`: talk to the agent in the terminal, without Linq
- `npm run typecheck`
- `npm run webhooks -- list | create <public-url> [--replace] | delete <id>`: `create` prints `LINQ_WEBHOOK_SECRET`
- `npm run doctor [-- <public-url>]`: preflight check of .env, model, Linq key, webhook and tunnel

## Status
Demo-ready. Linq endpoints and payload fields checked against docs.linqapp.com on 2026-12-15. Tested against fake Claude and Linq servers only; not yet run against the real APIs. The first real run is `docs/DEMO.md` steps 1–5 (ends with the owner's QA checklist).
