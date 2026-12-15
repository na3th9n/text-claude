import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { runAgent, systemPrompt, type AgentOptions } from "../src/agent.ts";
import { tools } from "../src/tools.ts";
import { handleInbound, type Messenger } from "../src/handler.ts";
import { parseInbound, verifyWebhook } from "../src/linq.ts";
import { AnthropicProvider, toAnthropicMessages } from "../src/llm/anthropic.ts";
import { OpenAICompatibleProvider } from "../src/llm/openaiCompatible.ts";
import type { ChatRequest, ChatResponse, LLMProvider } from "../src/llm/types.ts";
import { Store } from "../src/store.ts";

const opts: AgentOptions = { botName: "Test", timezone: "America/New_York", maxOutputTokens: 100, historyLimit: 20, maxToolRounds: 3 };

/** Scripted fake model: returns the queued responses in order and records requests. */
class FakeProvider implements LLMProvider {
  name = "fake";
  requests: ChatRequest[] = [];
  constructor(private queue: ChatResponse[]) {}
  async chat(req: ChatRequest) {
    this.requests.push(structuredClone(req));
    const next = this.queue.shift();
    if (!next) throw new Error("fake provider ran out of responses");
    return next;
  }
}

describe("webhook signature", () => {
  const secret = "whsec_" + Buffer.from("super-secret-key-bytes").toString("base64");
  const body = '{"event_type":"message.received"}';
  const sign = (id: string, ts: string, b: string) =>
    "v1," + createHmac("sha256", Buffer.from("super-secret-key-bytes")).update(`${id}.${ts}.${b}`).digest("base64");

  it("accepts a valid signature", () => {
    const ts = "1700000000";
    assert.equal(verifyWebhook(secret, { id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, body) }, body, 1700000000), true);
  });
  it("accepts when one of several signatures matches", () => {
    const ts = "1700000000";
    const sig = `v1,AAAA ${sign("msg_1", ts, body)}`;
    assert.equal(verifyWebhook(secret, { id: "msg_1", timestamp: ts, signature: sig }, body, 1700000000), true);
  });
  it("rejects a tampered body", () => {
    const ts = "1700000000";
    assert.equal(verifyWebhook(secret, { id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, body) }, body + " ", 1700000000), false);
  });
  it("rejects stale timestamps", () => {
    const ts = "1700000000";
    assert.equal(verifyWebhook(secret, { id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, body) }, body, 1700000000 + 301), false);
  });
  it("rejects missing headers", () => {
    assert.equal(verifyWebhook(secret, {}, body), false);
  });
});

const inboundPayload = (overrides: Record<string, unknown> = {}) => ({
  api_version: "v3",
  webhook_version: "2026-02-03",
  event_type: "message.received",
  event_id: "evt_1",
  data: {
    id: "msg_1",
    direction: "inbound",
    chat: { id: "chat_1", is_group: false },
    sender_handle: { handle: "+12025550123", is_me: false },
    parts: [{ type: "text", value: "hello" }],
    ...overrides,
  },
});

describe("parseInbound", () => {
  it("extracts the fields we use", () => {
    assert.deepEqual(parseInbound(inboundPayload()), {
      eventId: "evt_1",
      chatId: "chat_1",
      isGroup: false,
      senderHandle: "+12025550123",
      senderIsMe: false,
      text: "hello",
    });
  });
  it("ignores other event types", () => {
    assert.equal(parseInbound({ ...inboundPayload(), event_type: "message.delivered" }), null);
  });
  it("skips non-text parts", () => {
    const p = inboundPayload({ parts: [{ type: "media", url: "x" }, { type: "text", value: "hi" }] });
    assert.equal(parseInbound(p)?.text, "hi");
  });
});

describe("agent loop", () => {
  // A stand-in tool so the loop has something to call.
  before(() => {
    tools.push({
      definition: { name: "lookup", description: "test tool", parameters: { type: "object", properties: {} } },
      run: async () => "Bowl-a-rama opens at 11am",
    });
  });
  after(() => void tools.splice(0, tools.length));

  it("runs a tool, feeds the result back, then replies", async () => {
    const store = new Store(":memory:");
    const provider = new FakeProvider([
      { text: "", toolCalls: [{ id: "t1", name: "lookup", input: {} }], usage: { inputTokens: 10, outputTokens: 5 } },
      { text: "Opens at 11.", toolCalls: [], usage: { inputTokens: 20, outputTokens: 3 } },
    ]);
    const r = await runAgent(provider, store, "c1", "when does it open?", opts);
    assert.equal(r.reply, "Opens at 11.");
    assert.equal(r.inputTokens, 30);
    const second = provider.requests[1]!.messages;
    assert.equal(second.at(-1)!.role, "tool");
    assert.match((second.at(-1) as { content: string }).content, /11am/);
  });

  it("saves only the user's text and the final reply, not tool steps", async () => {
    const store = new Store(":memory:");
    const provider = new FakeProvider([
      { text: "", toolCalls: [{ id: "t1", name: "lookup", input: {} }] },
      { text: "Opens at 11.", toolCalls: [] },
    ]);
    await runAgent(provider, store, "c1", "when does it open?", opts);
    assert.deepEqual(store.history("c1", 20), [
      { role: "user", content: "when does it open?" },
      { role: "assistant", content: "Opens at 11." },
    ]);
  });

  it("forces a text answer when tool rounds run out", async () => {
    const loop = { text: "", toolCalls: [{ id: "t", name: "lookup", input: {} }] };
    const provider = new FakeProvider([loop, loop, loop, { text: "done", toolCalls: [] }]);
    const r = await runAgent(provider, new Store(":memory:"), "c1", "hi", opts);
    assert.equal(r.reply, "done");
    assert.equal(provider.requests.at(-1)!.tools.length, 0);
  });

  it("reports unknown tools back to the model as errors", async () => {
    const provider = new FakeProvider([
      { text: "", toolCalls: [{ id: "t1", name: "nope", input: {} }] },
      { text: "ok", toolCalls: [] },
    ]);
    await runAgent(provider, new Store(":memory:"), "c1", "hi", opts);
    const toolMsg = provider.requests[1]!.messages.at(-1) as { isError?: boolean };
    assert.equal(toolMsg.isError, true);
  });

  it("puts the current local date and time in the system prompt", () => {
    const p = systemPrompt(opts, new Date("2026-12-15T05:00:00Z")); // midnight in New York
    assert.match(p, /Tuesday, December 15, 2026/);
    assert.match(p, /America\/New_York/);
  });

  it("history never starts with an orphaned tool result", () => {
    const store = new Store(":memory:");
    store.append("c", { role: "user", content: "a" });
    store.append("c", { role: "assistant", content: "", toolCalls: [{ id: "1", name: "x", input: {} }] });
    store.append("c", { role: "tool", toolCallId: "1", name: "x", content: "r" });
    store.append("c", { role: "assistant", content: "b" });
    store.append("c", { role: "user", content: "c" });
    const h = store.history("c", 3); // would start at the tool result
    assert.equal(h[0]!.role, "user");
  });
});

describe("handler", () => {
  const deps = (provider: LLMProvider, sent: string[], store = new Store(":memory:")) => ({
    provider,
    store,
    messenger: { sendText: async (_c: string, t: string) => void sent.push(t) } satisfies Messenger,
    allowedHandles: new Set(["+12025550123"]),
    dailyMessageLimit: 2,
    agent: opts,
  });
  const msg = (o: Partial<ReturnType<typeof parseInbound> & object> = {}) => ({ ...parseInbound(inboundPayload())!, ...o });

  it("ignores numbers not on the allowlist", async () => {
    const sent: string[] = [];
    await handleInbound(msg({ senderHandle: "+19995550000" }), deps(new FakeProvider([]), sent));
    assert.deepEqual(sent, []);
  });
  it("ignores group chats for now", async () => {
    const sent: string[] = [];
    await handleInbound(msg({ isGroup: true }), deps(new FakeProvider([]), sent));
    assert.deepEqual(sent, []);
  });
  it("enforces the daily limit", async () => {
    const sent: string[] = [];
    const store = new Store(":memory:");
    const p = new FakeProvider([
      { text: "one", toolCalls: [] },
      { text: "two", toolCalls: [] },
    ]);
    for (let i = 0; i < 3; i++) await handleInbound(msg(), deps(p, sent, store));
    assert.deepEqual(sent, ["one", "two", "Daily message limit reached. Talk tomorrow!"]);
  });
  it("sends a friendly error if the model fails", async () => {
    const sent: string[] = [];
    await handleInbound(msg(), deps(new FakeProvider([]), sent));
    assert.match(sent[0]!, /went wrong/);
  });
  it("/reset clears history", async () => {
    const sent: string[] = [];
    const store = new Store(":memory:");
    store.append("chat_1", { role: "user", content: "old" });
    await handleInbound(msg({ text: "/reset" }), deps(new FakeProvider([]), sent, store));
    assert.equal(store.history("chat_1", 10).length, 0);
  });
  it("dedupes events", () => {
    const store = new Store(":memory:");
    assert.equal(store.claimEvent("e1"), true);
    assert.equal(store.claimEvent("e1"), false);
  });
});

describe("message format conversion", () => {
  it("merges consecutive tool results into one Anthropic user turn", () => {
    const out = toAnthropicMessages([
      { role: "user", content: "hi" },
      { role: "assistant", content: "", toolCalls: [{ id: "a", name: "x", input: {} }, { id: "b", name: "y", input: {} }] },
      { role: "tool", toolCallId: "a", name: "x", content: "1" },
      { role: "tool", toolCallId: "b", name: "y", content: "2" },
    ]);
    assert.equal(out.length, 3);
    assert.equal((out[2]!.content as unknown[]).length, 2);
  });
});

// ---- Real HTTP round-trips against fake model servers --------------------
describe("providers over HTTP", () => {
  let server: Server;
  let base = "";
  let lastBody: any;
  before(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        lastBody = JSON.parse(raw);
        res.writeHead(200, { "content-type": "application/json" });
        if (req.url === "/v1/messages") {
          res.end(JSON.stringify({
            content: [{ type: "text", text: "checking" }, { type: "tool_use", id: "tu_1", name: "lookup", input: {} }],
            usage: { input_tokens: 7, output_tokens: 4 },
          }));
        } else if (req.url === "/v1/chat/completions") {
          res.end(JSON.stringify({
            choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: "{}" } }] } }],
            usage: { prompt_tokens: 9, completion_tokens: 2 },
          }));
        } else res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server.close());

  const req: ChatRequest = {
    system: "sys",
    messages: [{ role: "user", content: "time?" }],
    tools: [{ name: "lookup", description: "d", parameters: { type: "object", properties: {} } }],
    maxTokens: 50,
  };

  it("Anthropic provider sends the right shape and parses tool use", async () => {
    const r = await new AnthropicProvider("key", "claude-haiku-5-5", base).chat(req);
    assert.equal(lastBody.model, "claude-haiku-5-5");
    assert.equal(lastBody.system, "sys");
    assert.equal(lastBody.tools[0].input_schema.type, "object");
    assert.deepEqual(r.toolCalls, [{ id: "tu_1", name: "lookup", input: {} }]);
    assert.equal(r.text, "checking");
  });

  it("OpenAI-compatible provider sends the right shape and parses tool calls", async () => {
    const r = await new OpenAICompatibleProvider(`${base}/v1`, "qwen2.5:3b").chat(req);
    assert.equal(lastBody.messages[0].role, "system");
    assert.equal(lastBody.tools[0].function.name, "lookup");
    assert.deepEqual(r.toolCalls, [{ id: "c1", name: "lookup", input: {} }]);
    assert.equal(r.usage?.inputTokens, 9);
  });
});
