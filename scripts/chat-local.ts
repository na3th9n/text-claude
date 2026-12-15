// Talk to the agent in your terminal, no Linq needed.
// Great for comparing Claude vs. a local model: change LLM_PROVIDER and rerun.
//   npm run chat
import { createInterface } from "node:readline/promises";
import { runAgent } from "../src/agent.ts";
import { loadConfig } from "../src/config.ts";
import { createProvider } from "../src/llm/index.ts";
import { Store } from "../src/store.ts";

const config = loadConfig({ needLinq: false });
const provider = createProvider(config);
const store = new Store(":memory:");
const rl = createInterface({ input: process.stdin, output: process.stdout });

console.log(`Chatting with ${provider.name}. Type /quit to exit.\n`);
for (;;) {
  const text = (await rl.question("you> ")).trim();
  if (!text) continue;
  if (text === "/quit") break;
  try {
    const r = await runAgent(provider, store, "local", text, {
      botName: config.botName,
      timezone: config.timezone,
      maxOutputTokens: config.maxOutputTokens,
      historyLimit: config.historyLimit,
      maxToolRounds: config.maxToolRounds,
    });
    console.log(`bot> ${r.reply}\n     (${r.inputTokens} in / ${r.outputTokens} out tokens)\n`);
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : err}\n`);
  }
}
rl.close();
