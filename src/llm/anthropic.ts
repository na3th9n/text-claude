// Claude via the Anthropic Messages API (plain fetch, no SDK).
import { fetchWithRetry } from "./http.ts";
import type { ChatMessage, ChatRequest, ChatResponse, LLMProvider, ToolCall } from "./types.ts";

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }
  | { type: "thinking"; thinking: string };

interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | Block[];
}

export type Effort = "low" | "medium" | "high";

/** Anthropic wants tool results inside a user turn, and consecutive tool results merged. */
export function toAnthropicMessages(messages: ChatMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      const blocks: Block[] = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls ?? []) {
        blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.input });
      }
      out.push({ role: "assistant", content: blocks.length ? blocks : "" });
    } else {
      const block: Block = {
        type: "tool_result",
        tool_use_id: m.toolCallId,
        content: m.content,
        ...(m.isError ? { is_error: true } : {}),
      };
      const last = out.at(-1);
      if (last && last.role === "user" && Array.isArray(last.content) && last.content.every((b) => b.type === "tool_result")) {
        last.content.push(block);
      } else {
        out.push({ role: "user", content: [block] });
      }
    }
  }
  return out;
}

export class AnthropicProvider implements LLMProvider {
  readonly name: string;
  constructor(
    private apiKey: string,
    private model: string,
    private baseUrl = "https://api.anthropic.com",
    // Haiku 5.5 thinks by default (effort "medium"), and thinking tokens count
    // against max_tokens. "low" keeps texting replies fast and cheap.
    private effort: Effort = "low",
  ) {
    this.name = `anthropic:${model}`;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const res = await fetchWithRetry(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: toAnthropicMessages(req.messages),
        output_config: { effort: this.effort },
        ...(req.tools.length
          ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) }
          : {}),
      }),
    });

    if (!res.ok) {
      throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
    }

    const data = (await res.json()) as {
      content: Block[];
      stop_reason?: string;
      usage?: { input_tokens: number; output_tokens: number };
    };

    const text = data.content
      .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();

    // A reply cut off mid tool call can't be run, so only take tool calls from complete turns.
    const toolCalls: ToolCall[] =
      data.stop_reason === "max_tokens"
        ? []
        : data.content
            .filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use")
            .map((b) => ({ id: b.id, name: b.name, input: b.input ?? {} }));

    return {
      text: data.stop_reason === "refusal" && !text ? "Sorry, I can't help with that one." : text,
      toolCalls,
      usage: data.usage ? { inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens } : undefined,
    };
  }
}
