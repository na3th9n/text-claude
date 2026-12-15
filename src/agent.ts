// The agent loop: history + new message -> model -> (tools -> model)* -> reply.
import type { ChatMessage, LLMProvider } from "./llm/types.ts";
import type { Store } from "./store.ts";
import { runTool, toolDefinitions } from "./tools.ts";

export interface AgentOptions {
  botName: string;
  timezone: string;
  maxOutputTokens: number;
  historyLimit: number;
  maxToolRounds: number;
}

export interface AgentResult {
  reply: string;
  inputTokens: number;
  outputTokens: number;
}

/** e.g. "Tuesday, December 15, 2026, 12:00 a.m." in the user's timezone. */
export function formatNow(timezone: string, now = new Date()): string {
  return now.toLocaleString("en-CA", {
    timeZone: timezone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function systemPrompt(o: AgentOptions, now = new Date()): string {
  return [
    `You are ${o.botName}, a personal assistant the user talks to over iMessage.`,
    "Write like a text message: short, plain text, no markdown headings, tables or bold.",
    "Keep replies under about 600 characters unless the user asks for more detail.",
    "If you are unsure, say so briefly instead of guessing.",
    // Kept last so the unchanging lines above stay identical between calls
    // (that's what prompt caching will need later).
    `Current date and time: ${formatNow(o.timezone, now)} (${o.timezone}).`,
  ].join("\n");
}

export async function runAgent(
  provider: LLMProvider,
  store: Store,
  chatId: string,
  userText: string,
  opts: AgentOptions,
): Promise<AgentResult> {
  const userMsg: ChatMessage = { role: "user", content: userText };
  store.append(chatId, userMsg);

  // History already includes the message we just stored.
  const messages: ChatMessage[] = store.history(chatId, opts.historyLimit);
  const system = systemPrompt(opts);
  let inputTokens = 0;
  let outputTokens = 0;

  for (let round = 0; round <= opts.maxToolRounds; round++) {
    const lastRound = round === opts.maxToolRounds;
    const tools = toolDefinitions();
    const res = await provider.chat({
      system,
      messages,
      // On the final round (or when no tools exist), send none so the model must answer in text.
      tools: lastRound ? [] : tools,
      maxTokens: opts.maxOutputTokens,
    });
    inputTokens += res.usage?.inputTokens ?? 0;
    outputTokens += res.usage?.outputTokens ?? 0;

    if (res.toolCalls.length === 0 || lastRound) {
      const reply = res.text || "Sorry, I didn't come up with an answer. Try rephrasing?";
      // Only the final text is saved. Tool calls and results stay in this turn,
      // so later messages don't keep paying to resend them.
      store.append(chatId, { role: "assistant", content: reply });
      return { reply, inputTokens, outputTokens };
    }

    messages.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });
    for (const call of res.toolCalls) {
      const result = await runTool(call.name, call.input, { chatId, timezone: opts.timezone });
      messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: result.content,
        isError: result.isError,
      });
    }
  }

  // Unreachable: the final round always returns.
  throw new Error("agent loop exited unexpectedly");
}
