// Manage Linq webhook subscriptions.
//   npm run webhooks -- list
//   npm run webhooks -- create https://your-public-url [--replace]
//   npm run webhooks -- delete <subscription-id>
// --replace deletes your other subscriptions that point at a /webhooks/linq URL
// first (handy when a quick tunnel gave you a new URL).
import { LinqClient } from "../src/linq.ts";

const [cmd, arg, flag] = process.argv.slice(2);
const apiKey = process.env.LINQ_API_KEY;
if (!apiKey) {
  console.error("LINQ_API_KEY is missing from .env");
  process.exit(1);
}
const linq = new LinqClient(apiKey, process.env.LINQ_BASE_URL || undefined);

type Sub = { id?: string; target_url?: string; is_active?: boolean; subscribed_events?: string[] };

/** The list response shape isn't documented in detail, so accept the usual wrappers. */
function subs(res: unknown): Sub[] {
  if (Array.isArray(res)) return res as Sub[];
  const r = res as Record<string, unknown> | null;
  for (const key of ["data", "webhook_subscriptions", "subscriptions", "items"]) {
    if (Array.isArray(r?.[key])) return r[key] as Sub[];
  }
  return [];
}

if (cmd === "list") {
  const list = subs(await linq.listWebhookSubscriptions());
  if (!list.length) console.log("No webhook subscriptions.");
  for (const s of list) console.log(`${s.id}  ${s.is_active === false ? "(inactive) " : ""}${s.target_url}`);
} else if (cmd === "create" && arg) {
  const target = `${arg.replace(/\/+$/, "")}/webhooks/linq?version=2026-02-03`;
  if (flag === "--replace") {
    for (const s of subs(await linq.listWebhookSubscriptions())) {
      if (s.id && s.target_url?.includes("/webhooks/linq") && s.target_url !== target) {
        await linq.deleteWebhookSubscription(s.id);
        console.log(`Deleted old subscription ${s.id} (${s.target_url})`);
      }
    }
  }
  const res = (await linq.createWebhookSubscription(target, ["message.received"])) as Record<string, unknown>;
  console.log(`Created subscription for ${target}`);
  const secret = (res?.signing_secret ?? (res?.data as Record<string, unknown> | undefined)?.signing_secret) as string | undefined;
  if (secret) {
    console.log(`\nPut this in .env, then restart the server (Linq shows it only once):\nLINQ_WEBHOOK_SECRET=${secret}`);
  } else {
    console.log("No signing_secret found in the response. Full response:\n" + JSON.stringify(res, null, 2));
  }
} else if (cmd === "delete" && arg) {
  await linq.deleteWebhookSubscription(arg);
  console.log(`Deleted ${arg}`);
} else {
  console.error("Usage: npm run webhooks -- list | create <public-url> [--replace] | delete <id>");
  process.exit(1);
}
