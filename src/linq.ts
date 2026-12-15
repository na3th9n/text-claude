// Linq iMessage API: send messages, typing indicator, webhook verification.
import { createHmac, timingSafeEqual } from "node:crypto";

export const DEFAULT_LINQ_BASE_URL = "https://api.linqapp.com/api/partner/v3";
const MAX_PART_CHARS = 10_000; // Linq's per-text-part limit

export class LinqClient {
  constructor(
    private apiKey: string,
    private baseUrl = DEFAULT_LINQ_BASE_URL,
  ) {}

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Linq ${method} ${path} -> ${res.status}: ${await res.text()}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async sendText(chatId: string, text: string): Promise<void> {
    // Consecutive text parts aren't allowed in one message, so long replies go as separate messages.
    for (const chunk of splitText(text, MAX_PART_CHARS)) {
      await this.call("POST", `/chats/${encodeURIComponent(chatId)}/messages`, {
        message: { parts: [{ type: "text", value: chunk }] },
      });
    }
  }

  async startTyping(chatId: string): Promise<void> {
    await this.call("POST", `/chats/${encodeURIComponent(chatId)}/typing`);
  }

  async stopTyping(chatId: string): Promise<void> {
    await this.call("DELETE", `/chats/${encodeURIComponent(chatId)}/typing`);
  }

  /** Shows "Read" under the user's message, like a person would. */
  async markRead(chatId: string): Promise<void> {
    await this.call("POST", `/chats/${encodeURIComponent(chatId)}/read`);
  }

  async listWebhookSubscriptions(): Promise<unknown> {
    return this.call("GET", "/webhook-subscriptions");
  }

  async deleteWebhookSubscription(id: string): Promise<void> {
    await this.call("DELETE", `/webhook-subscriptions/${encodeURIComponent(id)}`);
  }

  async createWebhookSubscription(targetUrl: string, events: string[]): Promise<unknown> {
    return this.call("POST", "/webhook-subscriptions", { target_url: targetUrl, subscribed_events: events });
  }
}

/** Splits on whole characters, so an emoji is never cut in half. */
export function splitText(text: string, max: number): string[] {
  const chars = Array.from(text);
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += max) out.push(chars.slice(i, i + max).join(""));
  return out;
}

/**
 * Standard Webhooks verification, as Linq documents it:
 * sign "{webhook-id}.{webhook-timestamp}.{raw body}" with HMAC-SHA256 using the
 * base64-decoded secret (after stripping "whsec_"), base64 the digest, compare
 * against the "v1,..." entries in webhook-signature. Reject timestamps > 5 min old.
 */
export function verifyWebhook(
  secret: string,
  headers: { id?: string; timestamp?: string; signature?: string },
  rawBody: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return false;

  const ts = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > toleranceSeconds) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest();

  // The header can hold several space-separated signatures (during secret rotation).
  return signature.split(" ").some((entry) => {
    const [version, sig] = entry.split(",", 2);
    if (version !== "v1" || !sig) return false;
    const given = Buffer.from(sig, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** The fields we use from a 2026-02-03 `message.received` event. */
export interface InboundMessage {
  eventId: string;
  chatId: string;
  isGroup: boolean;
  senderHandle: string;
  senderIsMe: boolean;
  text: string;
}

export function parseInbound(payload: unknown): InboundMessage | null {
  const p = payload as {
    event_id?: string;
    event_type?: string;
    data?: {
      chat?: { id?: string; is_group?: boolean };
      sender_handle?: { handle?: string; is_me?: boolean };
      direction?: string;
      parts?: { type?: string; value?: string }[];
    };
  };
  if (p?.event_type !== "message.received" || !p.event_id || !p.data) return null;
  const d = p.data;
  if (!d.chat?.id || !d.sender_handle?.handle) return null;

  const text = (d.parts ?? [])
    .filter((part) => part.type === "text" && typeof part.value === "string")
    .map((part) => part.value)
    .join("\n")
    .trim();

  return {
    eventId: p.event_id,
    chatId: d.chat.id,
    isGroup: Boolean(d.chat.is_group),
    senderHandle: d.sender_handle.handle,
    senderIsMe: Boolean(d.sender_handle.is_me) || d.direction === "outbound",
    text,
  };
}
