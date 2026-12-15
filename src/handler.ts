// Decides what to do with one inbound message. Kept separate from the HTTP
// server so it's easy to test and to reuse (e.g. group-chat mode later).
import { runAgent, type AgentOptions } from "./agent.ts";
import type { InboundMessage } from "./linq.ts";
import type { LLMProvider } from "./llm/types.ts";
import type { Store } from "./store.ts";

export interface Messenger {
  sendText(chatId: string, text: string): Promise<void>;
  startTyping?(chatId: string): Promise<void>;
  stopTyping?(chatId: string): Promise<void>;
  markRead?(chatId: string): Promise<void>;
}

export interface HandlerDeps {
  provider: LLMProvider;
  store: Store;
  messenger: Messenger;
  allowedHandles: Set<string>;
  dailyMessageLimit: number;
  agent: AgentOptions;
  log?: (msg: string) => void;
}

const HELP = [
  "Just text me like a person. Commands:",
  "/reset - forget this conversation",
  "/usage - today's message and token count",
  "/help - this list",
].join("\n");

function today(timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date()); // YYYY-MM-DD
}

export async function handleInbound(msg: InboundMessage, deps: HandlerDeps): Promise<void> {
  const log = deps.log ?? (() => {});

  if (msg.senderIsMe) return; // our own outbound echo
  if (msg.isGroup) return log(`ignored group message in ${msg.chatId} (group mode not built yet)`);
  if (!deps.allowedHandles.has(msg.senderHandle)) {
    return log(`ignored message from ${msg.senderHandle} (not in ALLOWED_HANDLES)`);
  }
  if (!msg.text) return; // e.g. image-only message

  await deps.messenger.markRead?.(msg.chatId).catch(() => {});

  const day = today(deps.agent.timezone);
  const command = msg.text.trim().toLowerCase();
  if (command === "/reset") {
    deps.store.clear(msg.chatId);
    return deps.messenger.sendText(msg.chatId, "Memory cleared. Fresh start.");
  }
  if (command === "/help") return deps.messenger.sendText(msg.chatId, HELP);
  if (command === "/usage") {
    const u = deps.store.usage(day, msg.senderHandle);
    return deps.messenger.sendText(
      msg.chatId,
      `Today: ${u.messages}/${deps.dailyMessageLimit} messages, ${u.inputTokens} in / ${u.outputTokens} out tokens (${deps.provider.name}).`,
    );
  }

  if (deps.store.messagesToday(day, msg.senderHandle) >= deps.dailyMessageLimit) {
    return deps.messenger.sendText(msg.chatId, "Daily message limit reached. Talk tomorrow!");
  }

  await deps.messenger.startTyping?.(msg.chatId).catch(() => {});
  try {
    const result = await runAgent(deps.provider, deps.store, msg.chatId, msg.text, deps.agent);
    deps.store.recordUsage(day, msg.senderHandle, result.inputTokens, result.outputTokens);
    log(`replied via ${deps.provider.name} (${result.inputTokens} in / ${result.outputTokens} out tokens)`);
    await deps.messenger.sendText(msg.chatId, result.reply);
  } catch (err) {
    log(`agent error: ${err instanceof Error ? err.message : String(err)}`);
    await deps.messenger.sendText(msg.chatId, "Something went wrong on my end. Try again in a bit.");
  } finally {
    await deps.messenger.stopTyping?.(msg.chatId).catch(() => {});
  }
}

/**
 * Runs tasks one at a time per chat. If you send two texts quickly, the second
 * waits for the first reply, so history stays in order and you get one reply each.
 */
export class ChatQueue {
  private tails = new Map<string, Promise<void>>();

  run(chatId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.tails.get(chatId) ?? Promise.resolve();
    const next = prev.then(task, task);
    const tail = next.catch(() => {});
    this.tails.set(chatId, tail);
    void tail.then(() => {
      if (this.tails.get(chatId) === tail) this.tails.delete(chatId);
    });
    return next;
  }
}
