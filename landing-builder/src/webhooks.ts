import { createHmac, timingSafeEqual } from "node:crypto";

// Store events sent to the app. See
// https://developers-docs.easyorders.ai/developer-api/webhooks

export interface WebhookEvent {
  event_id: string;
  topic: string;
  store_id: string;
  resource_id: string | null;
  occurred_at: string;
}

const TOLERANCE_SECONDS = 5 * 60;

// Checks X-EO-Signature: HMAC-SHA256 of "<X-EO-Timestamp>.<raw body>", in
// hex, keyed with one of secrets (the client secret, then the previous one
// while it is rotated). A timestamp more than five minutes away is refused.
// After you rotate the client secret, webhooks are signed with the new one
// at once.
export function verifyWebhook(
  rawBody: Buffer,
  timestamp: string | undefined,
  signature: string | undefined,
  secrets: readonly string[],
  nowSeconds = Date.now() / 1000
): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false;

  const given = Buffer.from(signature, "utf-8");
  // An empty secret signs nothing.
  return secrets.some((secret) => {
    if (secret === "") return false;
    const expected = Buffer.from(
      createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex"),
      "utf-8"
    );
    return expected.length === given.length && timingSafeEqual(expected, given);
  });
}

export function parseEvent(rawBody: Buffer): WebhookEvent | undefined {
  try {
    const event = JSON.parse(rawBody.toString("utf-8")) as Partial<WebhookEvent>;
    if (
      typeof event.event_id !== "string" ||
      typeof event.topic !== "string" ||
      typeof event.store_id !== "string" ||
      typeof event.occurred_at !== "string" ||
      Number.isNaN(Date.parse(event.occurred_at))
    ) {
      return undefined;
    }
    return event as WebhookEvent;
  } catch {
    return undefined;
  }
}

// A try can arrive twice. This remembers the last event ids it saw, so the
// same event is handled once.
export class SeenEvents {
  private readonly seen = new Set<string>();

  constructor(private readonly max = 10_000) {}

  // True the first time an id is seen.
  add(eventId: string): boolean {
    if (this.seen.has(eventId)) return false;
    this.seen.add(eventId);
    if (this.seen.size > this.max) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    return true;
  }
}
