import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { parseEvent, SeenEvents, verifyWebhook } from "./webhooks.js";

const body = Buffer.from('{"event_id":"e1","topic":"orders/created","store_id":"s1","resource_id":"o1","occurred_at":"2026-12-08T10:00:00Z"}');
const now = 1_765_000_000;

function sign(secret: string, timestamp: string, raw = body): string {
  return createHmac("sha256", secret).update(`${timestamp}.`).update(raw).digest("hex");
}

test("a request signed with the client secret passes", () => {
  const ts = String(now);
  assert.ok(verifyWebhook(body, ts, sign("new", ts), ["new"], now));
});

test("a wrong secret, a changed body or a missing header fails", () => {
  const ts = String(now);
  assert.equal(verifyWebhook(body, ts, sign("other", ts), ["new"], now), false);
  assert.equal(verifyWebhook(Buffer.from("{}"), ts, sign("new", ts), ["new"], now), false);
  assert.equal(verifyWebhook(body, undefined, sign("new", ts), ["new"], now), false);
  assert.equal(verifyWebhook(body, ts, undefined, ["new"], now), false);
  assert.equal(verifyWebhook(body, ts, "short", ["new"], now), false);
});

test("while the secret is rotated, a request signed with the previous one passes too", () => {
  const ts = String(now);
  assert.ok(verifyWebhook(body, ts, sign("old", ts), ["new", "old"], now));
  assert.ok(verifyWebhook(body, ts, sign("new", ts), ["new", "old"], now));
  assert.equal(verifyWebhook(body, ts, sign("old", ts), ["new"], now), false);
  assert.equal(verifyWebhook(body, ts, sign("other", ts), ["new", "old"], now), false);
  const old = String(now - 301);
  assert.equal(verifyWebhook(body, old, sign("old", old), ["new", "old"], now), false);
});

test("no client secret passes nothing", () => {
  const ts = String(now);
  assert.equal(verifyWebhook(body, ts, sign("", ts), [""], now), false);
  assert.equal(verifyWebhook(body, ts, sign("", ts), [], now), false);
  assert.equal(verifyWebhook(body, ts, sign("", ts), ["", "new"], now), false);
});

test("a timestamp more than five minutes away fails", () => {
  const old = String(now - 301);
  const future = String(now + 301);
  assert.equal(verifyWebhook(body, old, sign("new", old), ["new"], now), false);
  assert.equal(verifyWebhook(body, future, sign("new", future), ["new"], now), false);
  assert.equal(verifyWebhook(body, "12abc", sign("new", "12abc"), ["new"], now), false);
  const edge = String(now - 300);
  assert.ok(verifyWebhook(body, edge, sign("new", edge), ["new"], now));
});

test("parses an event and refuses anything else", () => {
  assert.equal(parseEvent(body)?.topic, "orders/created");
  assert.equal(parseEvent(Buffer.from("not json")), undefined);
  assert.equal(parseEvent(Buffer.from('{"topic":"orders/created"}')), undefined);
  assert.equal(parseEvent(Buffer.from('{"event_id":"e","topic":"t","store_id":"s","occurred_at":"soon"}')), undefined);
});

test("an event id is new once, and the oldest is forgotten past the limit", () => {
  const seen = new SeenEvents(2);
  assert.ok(seen.add("a"));
  assert.equal(seen.add("a"), false);
  seen.add("b");
  seen.add("c");
  assert.ok(seen.add("a"));
});
