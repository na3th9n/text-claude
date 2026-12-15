// Preflight check before a demo: is every piece wired up?
//   npm run doctor                         (checks .env, the model, Linq)
//   npm run doctor -- https://public-url   (also checks the tunnel reaches this server)
// The model check sends one tiny message (a fraction of a cent on Haiku).
import { loadConfig } from "../src/config.ts";
import { LinqClient } from "../src/linq.ts";
import { createProvider } from "../src/llm/index.ts";

const publicUrl = process.argv[2]?.replace(/\/+$/, "");
let failed = 0;
const pass = (m: string) => console.log(`  ok    ${m}`);
const fail = (m: string, fix: string) => {
  failed++;
  console.log(`  FAIL  ${m}\n        fix: ${fix}`);
};

console.log("text-claude doctor\n");

// 1. Config
let config;
try {
  config = loadConfig({ needLinq: false }); // missing Linq keys are reported below instead
  pass(`.env loads (provider ${config.provider}, timezone ${config.timezone})`);
} catch (err) {
  fail(`.env: ${(err as Error).message}`, "copy .env.example to .env and fill it in");
  process.exit(1);
}
if (!config.linq.apiKey) fail("LINQ_API_KEY is empty", "dashboard.linqapp.com > API > Generate new token");
if (!config.linq.webhookSecret.startsWith("whsec_")) {
  fail("LINQ_WEBHOOK_SECRET doesn't start with whsec_", "run: npm run webhooks -- create <public-url>");
}
const badHandles = [...config.allowedHandles].filter((h) => !/^\+\d{8,15}$/.test(h) && !h.includes("@"));
if (config.allowedHandles.size === 0) fail("ALLOWED_HANDLES is empty", "add your number, e.g. +12025550123");
else if (badHandles.length) fail(`ALLOWED_HANDLES entries not in +E.164 form: ${badHandles.join(", ")}`, "use +1XXXXXXXXXX");
else pass(`ALLOWED_HANDLES: ${config.allowedHandles.size} number(s)`);

// 2. Model
try {
  const r = await createProvider(config).chat({
    system: "Reply with the single word: pong",
    messages: [{ role: "user", content: "ping" }],
    tools: [],
    maxTokens: config.maxOutputTokens,
  });
  if (r.text) pass(`model replies (${r.text.slice(0, 40)}; ${r.usage?.inputTokens ?? "?"} in / ${r.usage?.outputTokens ?? "?"} out tokens)`);
  else fail("model returned an empty reply", "raise MAX_OUTPUT_TOKENS or lower ANTHROPIC_EFFORT");
} catch (err) {
  fail(`model call failed: ${(err as Error).message.slice(0, 200)}`, "check ANTHROPIC_API_KEY and that billing is set up");
}

// 3. Linq
if (config.linq.apiKey) try {
  const res = await new LinqClient(config.linq.apiKey, config.linq.baseUrl).listWebhookSubscriptions();
  const text = JSON.stringify(res);
  pass("Linq API key works");
  if (publicUrl && !text.includes(publicUrl)) {
    fail(`no Linq webhook points at ${publicUrl}`, `npm run webhooks -- create ${publicUrl} --replace`);
  }
} catch (err) {
  fail(`Linq call failed: ${(err as Error).message.slice(0, 200)}`, "check LINQ_API_KEY");
}

// 4. Public URL reaches this server
if (publicUrl) {
  try {
    const res = await fetch(`${publicUrl}/health`, { signal: AbortSignal.timeout(10_000) });
    if (res.ok) pass(`${publicUrl}/health answers`);
    else fail(`${publicUrl}/health -> ${res.status}`, "is `npm start` running and the tunnel pointed at its port?");
  } catch (err) {
    fail(`${publicUrl} unreachable: ${(err as Error).message}`, "start the tunnel and `npm start`");
  }
}

console.log(failed ? `\n${failed} problem(s). Fix them, then rerun.` : "\nAll good. Text your Linq number.");
process.exit(failed ? 1 : 0);
