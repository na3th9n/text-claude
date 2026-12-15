// Loads and validates settings from the environment once at startup.

export type ProviderName = "anthropic" | "openai-compatible";

export interface Config {
  provider: ProviderName;
  anthropic: { apiKey: string; model: string; baseUrl: string; effort: "low" | "medium" | "high" };
  openai: { baseUrl: string; model: string; apiKey: string };
  linq: { apiKey: string; webhookSecret: string; baseUrl: string };
  allowedHandles: Set<string>;
  botName: string;
  timezone: string;
  maxOutputTokens: number;
  historyLimit: number;
  dailyMessageLimit: number;
  maxToolRounds: number;
  port: number;
  dbPath: string;
}

function str(name: string, fallback?: string): string {
  const v = process.env[name]?.trim();
  if (v) return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required env var ${name}`);
}

function int(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

function effort(v: string): "low" | "medium" | "high" {
  if (v === "low" || v === "medium" || v === "high") return v;
  throw new Error(`ANTHROPIC_EFFORT must be low, medium or high, got "${v}"`);
}

/** `needLinq` is false for the local CLI, which never talks to Linq. */
export function loadConfig({ needLinq = true } = {}): Config {
  const provider = str("LLM_PROVIDER", "anthropic") as ProviderName;
  if (provider !== "anthropic" && provider !== "openai-compatible") {
    throw new Error(`LLM_PROVIDER must be "anthropic" or "openai-compatible", got "${provider}"`);
  }

  return {
    provider,
    anthropic: {
      apiKey: provider === "anthropic" ? str("ANTHROPIC_API_KEY") : str("ANTHROPIC_API_KEY", ""),
      model: str("ANTHROPIC_MODEL", "claude-haiku-5-5"),
      baseUrl: str("ANTHROPIC_BASE_URL", "https://api.anthropic.com").replace(/\/+$/, ""),
      effort: effort(str("ANTHROPIC_EFFORT", "low")),
    },
    openai: {
      baseUrl: str("OPENAI_BASE_URL", "http://localhost:11434/v1").replace(/\/+$/, ""),
      model: str("OPENAI_MODEL", "qwen2.5:3b"),
      apiKey: str("OPENAI_API_KEY", "local"),
    },
    linq: {
      apiKey: needLinq ? str("LINQ_API_KEY") : str("LINQ_API_KEY", ""),
      webhookSecret: needLinq ? str("LINQ_WEBHOOK_SECRET") : str("LINQ_WEBHOOK_SECRET", ""),
      baseUrl: str("LINQ_BASE_URL", "https://api.linqapp.com/api/partner/v3").replace(/\/+$/, ""),
    },
    allowedHandles: new Set(
      str("ALLOWED_HANDLES", "")
        .split(",")
        .map((h) => h.trim())
        .filter(Boolean),
    ),
    botName: str("BOT_NAME", "Claude"),
    timezone: str("TIMEZONE", "UTC"),
    maxOutputTokens: int("MAX_OUTPUT_TOKENS", 1500),
    historyLimit: int("HISTORY_LIMIT", 20),
    dailyMessageLimit: int("DAILY_MESSAGE_LIMIT", 100),
    maxToolRounds: int("MAX_TOOL_ROUNDS", 4),
    port: int("PORT", 8787),
    dbPath: str("DB_PATH", "./data/bot.db"),
  };
}
