// The HTTP app, separate from startup so tests can run the real webhook path
// end to end with a fake model and a fake Linq.
import { createServer, type IncomingMessage, type Server } from "node:http";
import { ChatQueue, handleInbound, type HandlerDeps } from "./handler.ts";
import { parseInbound, verifyWebhook } from "./linq.ts";

const MAX_BODY_BYTES = 1_000_000;

export interface AppDeps extends HandlerDeps {
  webhookSecret: string;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/** `idle()` resolves once every reply in flight has been sent (used by tests and shutdown). */
export function createApp(deps: AppDeps): Server & { idle(): Promise<void> } {
  const log = deps.log ?? (() => {});
  const queue = new ChatQueue();
  const inFlight = new Set<Promise<void>>();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true, provider: deps.provider.name }));
    }

    if (req.method !== "POST" || url.pathname !== "/webhooks/linq") {
      res.writeHead(404);
      return res.end();
    }

    let raw: string;
    try {
      raw = await readBody(req);
    } catch {
      res.writeHead(413);
      return res.end();
    }

    const ok = verifyWebhook(
      deps.webhookSecret,
      {
        id: header(req, "webhook-id"),
        timestamp: header(req, "webhook-timestamp"),
        signature: header(req, "webhook-signature"),
      },
      raw,
    );
    if (!ok) {
      log("rejected webhook with bad signature (check LINQ_WEBHOOK_SECRET matches this subscription)");
      res.writeHead(401);
      return res.end();
    }

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      res.writeHead(400);
      return res.end();
    }

    // Linq times out after 10s: acknowledge now, do the slow model work afterwards.
    res.writeHead(200);
    res.end();

    const msg = parseInbound(payload);
    if (!msg) return; // other event types (sent, delivered, read...)
    if (!deps.store.claimEvent(msg.eventId)) return log(`duplicate event ${msg.eventId} skipped`);

    const job = queue
      .run(msg.chatId, () => handleInbound(msg, deps))
      .catch((err) => log(`handler crashed: ${err instanceof Error ? err.message : err}`));
    inFlight.add(job);
    void job.finally(() => inFlight.delete(job));
  });

  return Object.assign(server, {
    async idle() {
      while (inFlight.size) await Promise.all([...inFlight]);
    },
  });
}
