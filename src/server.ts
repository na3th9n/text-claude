// Entry point: load config, wire real dependencies, listen.
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { LinqClient } from "./linq.ts";
import { createProvider } from "./llm/index.ts";
import { Store } from "./store.ts";

const config = loadConfig();
const store = new Store(config.dbPath);
const provider = createProvider(config);
const log = (msg: string) => console.log(`[${new Date().toISOString()}] ${msg}`);

const app = createApp({
  provider,
  store,
  messenger: new LinqClient(config.linq.apiKey, config.linq.baseUrl),
  webhookSecret: config.linq.webhookSecret,
  allowedHandles: config.allowedHandles,
  dailyMessageLimit: config.dailyMessageLimit,
  agent: {
    botName: config.botName,
    timezone: config.timezone,
    maxOutputTokens: config.maxOutputTokens,
    historyLimit: config.historyLimit,
    maxToolRounds: config.maxToolRounds,
  },
  log,
});

app.listen(config.port, () => {
  log(`listening on :${config.port} using ${provider.name}`);
  if (config.allowedHandles.size === 0) log("WARNING: ALLOWED_HANDLES is empty, so the bot will ignore everyone");
});

// systemd sends SIGTERM on restart: stop taking webhooks, finish replies in flight, then exit.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    log(`${signal}: finishing replies in flight`);
    app.close();
    const force = setTimeout(() => process.exit(0), 20_000);
    force.unref();
    void app.idle().then(() => process.exit(0));
  });
}
