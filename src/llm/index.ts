import type { Config } from "../config.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { OpenAICompatibleProvider } from "./openaiCompatible.ts";
import type { LLMProvider } from "./types.ts";

export function createProvider(config: Config): LLMProvider {
  switch (config.provider) {
    case "anthropic":
      return new AnthropicProvider(config.anthropic.apiKey, config.anthropic.model, config.anthropic.baseUrl, config.anthropic.effort);
    case "openai-compatible":
      return new OpenAICompatibleProvider(config.openai.baseUrl, config.openai.model, config.openai.apiKey);
  }
}

export type { LLMProvider } from "./types.ts";
