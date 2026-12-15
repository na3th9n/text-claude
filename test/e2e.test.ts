// End to end over real HTTP: a signed Linq webhook hits the app, the app calls a
// fake Claude API server, and the reply lands at a fake Linq API server.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { ChatQueue } from "../src/handler.ts";
import { LinqClient, splitText } from "../src/linq.ts";
import { AnthropicProvider } from "../src/llm/anthropic.ts";
import { fetchWithRetry } from "../src/llm/http.ts";
import { Store } from "../src/store.ts";

const KEY = Buffer.from("e2e-secret-key-bytes");
const SECRET = "whsec_" + KEY.toString("base64");

function listen(server: Server): Promise<string> {
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}
function body(req: IncomingMessage): Promise<string> {
  return new Promise((r) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => r(s));
  });
}

describe("end to end: webhook -> Claude -> Linq", () => {
  const linqCalls: { method: string; url: string; body: any }[] = [];
  const claudeBodies: any[] = [];
  let claudeReplies: any[] = [];
  let linq: Server, claude: Server, app: ReturnType<typeof createApp>;
  let appUrl = "";

  before(async () => {
    linq = createServer(async (req, res) => {
      const raw = await body(req);
      linqCalls.push({ method: req.method!, url: req.url!, body: raw ? JSON.parse(raw) : null });
      res.writeHead(req.method === "POST" && req.url!.endsWith("/messages") ? 202 : 204, { "content-type": "application/json" });
      res.end(req.url!.endsWith("/messages") ? JSON.stringify({ chat_id: "c", message: { id: "m" } }) : "");
    });
    claude = createServer(async (req, res) => {
      claudeBodies.push(JSON.parse(await body(req)));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(claudeReplies.shift() ?? { content: [{ type: "text", text: "fallback" }], stop_reason: "end_turn" }));
    });
    const linqUrl = await listen(linq);
    const claudeUrl = await listen(claude);

    app = createApp({
      provider: new AnthropicProvider("test-key", "claude-haiku-5-5", claudeUrl),
      store: new Store(":memory:"),
      messenger: new LinqClient("linq-key", `${linqUrl}/api/partner/v3`),
      webhookSecret: SECRET,
      allowedHandles: new Set(["+12025550123"]),
      dailyMessageLimit: 50,
      agent: { botName: "Test", timezone: "America/New_York", maxOutputTokens: 1500, historyLimit: 20, maxToolRounds: 3 },
    });
    appUrl = await listen(app);
  });
  after(() => {
    app.close();
    linq.close();
    claude.close();
  });

  const send = (eventId: string, text: string, opts: { sign?: boolean; handle?: string } = {}) => {
    const raw = JSON.stringify({
      api_version: "v3",
      webhook_version: "2026-02-03",
      event_type: "message.received",
      event_id: eventId,
      data: {
        id: `msg_${eventId}`,
        direction: "inbound",
        chat: { id: "chat-uuid-1", is_group: false },
        sender_handle: { handle: opts.handle ?? "+12025550123", is_me: false },
        parts: [{ type: "text", value: text }],
      },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac("sha256", KEY).update(`wh_${eventId}.${ts}.${raw}`).digest("base64");
    return fetch(`${appUrl}/webhooks/linq?version=2026-02-03`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": `wh_${eventId}`,
        "webhook-timestamp": ts,
        "webhook-signature": opts.sign === false ? "v1,bm9wZQ==" : `v1,${sig}`,
      },
      body: raw,
    });
  };
  const sentTexts = () =>
    linqCalls.filter((c) => c.method === "POST" && c.url.endsWith("/messages")).map((c) => c.body.message.parts[0].value);

  it("answers a text: read receipt, typing, Claude call, reply", async () => {
    claudeReplies = [{ content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Hi there!" }], stop_reason: "end_turn", usage: { input_tokens: 50, output_tokens: 5 } }];
    const res = await send("e1", "hey");
    assert.equal(res.status, 200);
    await app.idle();

    assert.deepEqual(sentTexts(), ["Hi there!"]);
    const paths = linqCalls.map((c) => `${c.method} ${c.url}`);
    assert.deepEqual(paths, [
      "POST /api/partner/v3/chats/chat-uuid-1/read",
      "POST /api/partner/v3/chats/chat-uuid-1/typing",
      "POST /api/partner/v3/chats/chat-uuid-1/messages",
      "DELETE /api/partner/v3/chats/chat-uuid-1/typing",
    ]);
    const req = claudeBodies[0];
    assert.equal(req.model, "claude-haiku-5-5");
    assert.deepEqual(req.output_config, { effort: "low" });
    assert.equal(req.max_tokens, 1500);
    assert.deepEqual(req.messages, [{ role: "user", content: "hey" }]);
  });

  it("skips a repeat delivery of the same event", async () => {
    const before = sentTexts().length;
    await send("e1", "hey");
    await app.idle();
    assert.equal(sentTexts().length, before);
  });

  it("rejects a bad signature with 401 and does nothing", async () => {
    const before = claudeBodies.length;
    const res = await send("e2", "hey", { sign: false });
    assert.equal(res.status, 401);
    await app.idle();
    assert.equal(claudeBodies.length, before);
  });

  it("ignores numbers not on the allowlist", async () => {
    const before = claudeBodies.length;
    await send("e3", "hi", { handle: "+19995550000" });
    await app.idle();
    assert.equal(claudeBodies.length, before);
  });

  it("two quick texts get answered in order, with history from the first", async () => {
    claudeReplies = [
      { content: [{ type: "text", text: "first reply" }], stop_reason: "end_turn" },
      { content: [{ type: "text", text: "second reply" }], stop_reason: "end_turn" },
    ];
    const start = claudeBodies.length;
    await Promise.all([send("e4", "one"), send("e5", "two")]);
    await app.idle();
    assert.deepEqual(sentTexts().slice(-2), ["first reply", "second reply"]);
    const second = claudeBodies[start + 1].messages.map((m: any) => (typeof m.content === "string" ? m.content : m.content[0].text));
    assert.deepEqual(second.slice(-3), ["one", "first reply", "two"]);
  });

  it("/usage reports today's count without calling the model", async () => {
    const before = claudeBodies.length;
    await send("e6", "/usage");
    await app.idle();
    assert.equal(claudeBodies.length, before);
    assert.match(sentTexts().at(-1)!, /^Today: 3\/50 messages/);
  });

  it("health endpoint", async () => {
    const r = await fetch(`${appUrl}/health`);
    assert.deepEqual(await r.json(), { ok: true, provider: "anthropic:claude-haiku-5-5" });
  });
});

describe("Claude response edge cases", () => {
  let server: Server;
  let base = "";
  let next: any;
  before(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(next));
    });
    base = await listen(server);
  });
  after(() => server.close());
  const ask = () =>
    new AnthropicProvider("k", "claude-haiku-5-5", base).chat({ system: "s", messages: [{ role: "user", content: "x" }], tools: [], maxTokens: 10 });

  it("drops a tool call cut off by max_tokens", async () => {
    next = { content: [{ type: "text", text: "partial" }, { type: "tool_use", id: "t", name: "x", input: {} }], stop_reason: "max_tokens" };
    assert.deepEqual((await ask()).toolCalls, []);
  });
  it("turns an empty refusal into a polite line", async () => {
    next = { content: [], stop_reason: "refusal" };
    assert.match((await ask()).text, /can't help/);
  });
});

describe("small helpers", () => {
  it("splitText never cuts an emoji in half", () => {
    const parts = splitText("ab😀cd", 3);
    assert.deepEqual(parts, ["ab😀", "cd"]);
  });

  it("ChatQueue runs one task at a time per chat, and keeps going after a failure", async () => {
    const q = new ChatQueue();
    const order: string[] = [];
    const slow = (name: string, ms: number, fail = false) => async () => {
      order.push(`start ${name}`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`end ${name}`);
      if (fail) throw new Error(name);
    };
    await Promise.allSettled([q.run("a", slow("1", 20, true)), q.run("a", slow("2", 1)), q.run("b", slow("3", 1))]);
    assert.ok(order.indexOf("end 1") < order.indexOf("start 2"));
    assert.ok(order.indexOf("start 3") < order.indexOf("end 1")); // other chats aren't blocked
  });

  it("fetchWithRetry retries a 529 and then succeeds", async () => {
    let hits = 0;
    const s = createServer((_req, res) => {
      hits++;
      res.writeHead(hits === 1 ? 529 : 200);
      res.end("{}");
    });
    const url = await listen(s);
    const r = await fetchWithRetry(url, {}, { baseDelayMs: 1 });
    s.close();
    assert.equal(r.status, 200);
    assert.equal(hits, 2);
  });
});
