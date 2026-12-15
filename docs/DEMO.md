# Demo runbook

## Review card

- **What works:** text the Linq number from your iPhone, and Claude (Haiku 5.5) texts back. It remembers the conversation, shows "Read" and the typing bubble, and has `/help`, `/usage` and `/reset` commands.
- **Time to first demo:** about 20 minutes, mostly sign-ups. Run it on your laptop first. Move it to an always-on machine after that works.
- **You need:** an Anthropic Console account with a $5 spend limit, a Linq sandbox account, and `cloudflared`.
- **Checked:** 35 automated tests, including a full webhook → Claude → Linq round trip against fake servers.
- **Not checked yet:** the real Linq and Claude APIs. Step 4 below is the first real check (`npm run doctor`).
- **Risk:** Linq's sandbox rules aren't documented (for example, whether it only texts numbers you've verified). If texts never arrive, look at the Linq dashboard first.

## 1. Accounts (one time, ~10 min)

1. **Claude API:** console.anthropic.com → API keys → create a key. Under Billing → Limits, set a **$5 monthly limit**. Haiku 5.5 costs $0.10 per million input tokens and $0.50 per million output tokens, so a normal day of texting costs well under a cent.
2. **Linq:** sign up at dashboard.linqapp.com/sandbox-signup. Then go to API → Overview → Generate new token, and note your line's phone number.

## 2. Configure (~2 min)

```bash
cd text-claude
npm install
cp .env.example .env
```

In `.env`, fill in `ANTHROPIC_API_KEY`, `LINQ_API_KEY`, `ALLOWED_HANDLES` (your own number, as `+1XXXXXXXXXX`) and `TIMEZONE`. Leave `LINQ_WEBHOOK_SECRET` empty for now.

```bash
npm run chat      # optional: talk to Claude in the terminal first
```

## 3. Public URL + webhook (~3 min)

Linq has to reach your laptop. A Cloudflare quick tunnel gives you a public URL with no account:

```bash
brew install cloudflared            # macOS; other systems: see Cloudflare's docs
cloudflared tunnel --url http://localhost:8787
```

Copy the `https://….trycloudflare.com` URL it prints. Leave that terminal running. In a second terminal:

```bash
npm run webhooks -- create https://YOUR-URL.trycloudflare.com --replace
```

Paste the `LINQ_WEBHOOK_SECRET=whsec_…` line it prints into `.env`.

> A quick tunnel gets a new URL every time you restart it. When that happens, rerun the `create … --replace` line, update the secret in `.env`, and restart the server.

## 4. Start and check (~2 min)

```bash
npm start
```

In another terminal:

```bash
npm run doctor -- https://YOUR-URL.trycloudflare.com
```

Every line should say `ok`. Each `FAIL` line tells you how to fix it.

## 5. QA checklist (on your iPhone)

- [ ] Text "hi" to the Linq number. You see "Read", then the typing bubble, then a reply within about 5 seconds.
- [ ] Ask "what's today's date?" The answer is correct for your `TIMEZONE`.
- [ ] Say "my favourite colour is green", then ask "what's my favourite colour?" It remembers.
- [ ] Send two texts quickly. You get two replies, in order.
- [ ] Text `/usage`. It shows today's message and token counts.
- [ ] Text `/reset`, then ask about your favourite colour again. It no longer knows.
- [ ] From another phone (not in `ALLOWED_HANDLES`), text the number. No reply, and the server log shows `ignored message from +1…`.
- [ ] Stop the server with Ctrl+C. It shuts down cleanly.

Sign-off: ______ (date)

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| No reply, and nothing in the server log | The webhook points at an old tunnel URL. Rerun `npm run webhooks -- list`, then `create … --replace`. |
| Log says `rejected webhook with bad signature` | `LINQ_WEBHOOK_SECRET` is from a different subscription. Recreate the webhook, paste the new secret, and restart. |
| Log says `ignored message from +1…` | Copy that exact number into `ALLOWED_HANDLES`. |
| You get "Something went wrong on my end" | The log line above it shows the API error (bad key, no credit, spend limit hit). |

## Later: always on

Same steps on an always-on Linux machine, plus a stable URL so you never have to re-create the webhook. Tailscale Funnel is the easiest free option and doesn't need a domain:

```bash
# install Node 22.13+ and Tailscale with your package manager, then:
sudo systemctl enable --now tailscaled && sudo tailscale up
sudo tailscale funnel --bg 8787     # gives https://<pc-name>.<tailnet>.ts.net
npm run webhooks -- create https://<pc-name>.<tailnet>.ts.net --replace
```

Then use the systemd unit in the README so it keeps running.
