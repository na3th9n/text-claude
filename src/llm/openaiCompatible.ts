// Any server that speaks the OpenAI chat-completions format:
// Ollama, llama.cpp server, vLLM, LM Studio, or a hosted GPU box later.
import { fetchWithRetry } from "./http.ts";
import type { ChatMessage, ChatRequest, ChatResponse, LLMProvider, ToolCall } from "./types.ts";

interface OAIToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type OAIMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: OAIToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export function toOpenAIMessages(system: string, messages: ChatMessage[]): OAIMessage[] {
  const out: OAIMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.content || null,
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.name, arguments: JSON.stringify(c.input) },
              })),
            }
          : {}),
      });
    } else {
      out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.isError ? `ERROR: ${m.content}` : m.content });
    }
  }
  return out;
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    // Small local models sometimes emit malformed JSON; let the tool report the problem.
    return { _unparsed: raw };
  }
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: string;
  constructor(
    private baseUrl: string,
    private model: string,
    private apiKey = "local",
  ) {
    this.name = `openai-compatible:${model}`;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const res = await fetchWithRetry(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        max_tokens: req.maxTokens,
        messages: toOpenAIMessages(req.system, req.messages),
        ...(req.tools.length
          ? {
              tools: req.tools.map((t) => ({
                type: "function",
                function: { name: t.name, description: t.description, parameters: t.parameters },
              })),
            }
          : {}),
      }),
    }, { timeoutMs: 120_000, retries: 1 }); // local models on small GPUs are slow

    if (!res.ok) {
      throw new Error(`Model server ${res.status}: ${await res.text()}`);
    }

    const data = (await res.json()) as {
      choices: { message: { content: string | null; tool_calls?: OAIToolCall[] } }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
    };

    const msg = data.choices[0]?.message ?? { content: "" };
    const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((c, i) => ({
      id: c.id || `call_${i}`,
      name: c.function.name,
      input: parseArgs(c.function.arguments),
    }));

    return {
      text: (msg.content ?? "").trim(),
      toolCalls,
      usage: data.usage ? { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens } : undefined,
    };
  }
}
