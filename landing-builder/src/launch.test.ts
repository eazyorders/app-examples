import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { LAUNCH_MAX_AGE_SECONDS, launchMessage, signLaunch, verifyLaunch } from "./launch.js";

const SECRET = "eo_sec_current";
const PREVIOUS_SECRET = "eo_sec_previous";
const now = 1_766_138_400;

function signed(params: Record<string, string>, secret = SECRET): URLSearchParams {
  const query = new URLSearchParams(params);
  query.set("hmac", signLaunch(query, secret));
  return query;
}

function problem(query: URLSearchParams, at = now, secrets: readonly string[] = [SECRET]): string {
  const result = verifyLaunch(query, secrets, at);
  return result.ok ? "ok" : result.problem;
}

test("a link EasyOrders signed passes, the app_url's own parameters too", () => {
  // Made by the platform's code: its app_url had ?ref=a+b%26c&tag=z&tag=a.
  const url = new URL(
    "https://app.example.com/?hmac=742a8ff6eb7c6c5fe7d43011066268fc1f42d9ffcaf265cf4ba00be4d5a3d125" +
      "&ref=a+b%26c&store_id=1f4e0000-0000-0000-0000-000000000000&tag=z&tag=a&timestamp=1766138400"
  );
  assert.deepEqual(verifyLaunch(url.searchParams, [SECRET], now), {
    ok: true,
    storeId: "1f4e0000-0000-0000-0000-000000000000",
  });
});

test("the message is every parameter but hmac, decoded, sorted, a name's values in their order", () => {
  const query = new URLSearchParams("timestamp=1&tag=z&store_id=s&hmac=x&tag=a&ref=a+b%26c");
  assert.equal(launchMessage(query), "ref=a b&c&store_id=s&tag=z&tag=a&timestamp=1");
  const expected = createHmac("sha256", SECRET).update(`store_id=store-1&timestamp=${now}`).digest("hex");
  assert.equal(signLaunch(new URLSearchParams({ timestamp: String(now), store_id: "store-1" }), SECRET), expected);
});

test("a signed link in its time passes with its store; an uppercase signature too", () => {
  const query = signed({ store_id: "store-1", timestamp: String(now) });
  assert.deepEqual(verifyLaunch(query, [SECRET], now), { ok: true, storeId: "store-1" });
  query.set("hmac", query.get("hmac")!.toUpperCase());
  assert.equal(problem(query), "ok");
});

test("none of store_id, timestamp and hmac is a plain visit", () => {
  assert.equal(problem(new URLSearchParams()), "missing");
  assert.equal(problem(new URLSearchParams("ref=1")), "missing");
});

test("another secret, a changed or added parameter fails", () => {
  assert.equal(problem(signed({ store_id: "store-1", timestamp: String(now) }, "eo_sec_other")), "invalid");
  const changed = signed({ store_id: "store-1", timestamp: String(now) });
  changed.set("store_id", "store-2");
  assert.equal(problem(changed), "invalid");
  const added = signed({ store_id: "store-1", timestamp: String(now) });
  added.append("ref", "1");
  assert.equal(problem(added), "invalid");
});

test("a missing, empty, repeated or malformed part fails", () => {
  assert.equal(problem(new URLSearchParams({ store_id: "store-1", timestamp: String(now) })), "invalid");
  assert.equal(problem(signed({ timestamp: String(now) })), "invalid");
  assert.equal(problem(signed({ store_id: "", timestamp: String(now) })), "invalid");
  assert.equal(problem(signed({ store_id: "store-1" })), "invalid");
  assert.equal(problem(signed({ store_id: "store-1", timestamp: "soon" })), "invalid");
  assert.equal(problem(signed({ store_id: "store-1", timestamp: "-5" })), "invalid");
  const notHex = signed({ store_id: "store-1", timestamp: String(now) });
  notHex.set("hmac", "not-hex");
  assert.equal(problem(notHex), "invalid");
  const twice = new URLSearchParams([
    ["store_id", "store-1"],
    ["store_id", "store-2"],
    ["timestamp", String(now)],
  ]);
  twice.set("hmac", signLaunch(twice, SECRET));
  assert.equal(problem(twice), "invalid");
});

test("an old timestamp is expired; one from the future is early", () => {
  const at = (seconds: number) => signed({ store_id: "store-1", timestamp: String(seconds) });
  assert.equal(problem(at(now - LAUNCH_MAX_AGE_SECONDS)), "ok");
  assert.equal(problem(at(now - LAUNCH_MAX_AGE_SECONDS - 1)), "expired");
  assert.equal(problem(at(now + 10)), "ok");
  assert.equal(problem(at(now + 11)), "early");
});

test("while the secret is rotated, a link signed with the previous one passes too", () => {
  const signedBefore = signed({ store_id: "store-1", timestamp: String(now) }, PREVIOUS_SECRET);
  assert.deepEqual(verifyLaunch(signedBefore, [SECRET, PREVIOUS_SECRET], now), { ok: true, storeId: "store-1" });
  assert.equal(problem(signed({ store_id: "store-1", timestamp: String(now) }), now, [SECRET, PREVIOUS_SECRET]), "ok");
  assert.equal(problem(signedBefore), "invalid");
  assert.equal(problem(signed({ store_id: "store-1", timestamp: String(now) }, "eo_sec_other"), now, [SECRET, PREVIOUS_SECRET]), "invalid");
  // The time is checked whichever secret signed it.
  assert.equal(problem(signed({ store_id: "store-1", timestamp: String(now - LAUNCH_MAX_AGE_SECONDS - 1) }, PREVIOUS_SECRET), now, [SECRET, PREVIOUS_SECRET]), "expired");
});

test("no client secret passes nothing", () => {
  const query = signed({ store_id: "store-1", timestamp: String(now) }, "");
  assert.equal(verifyLaunch(query, [""], now).ok, false);
  assert.equal(verifyLaunch(query, [], now).ok, false);
  assert.equal(verifyLaunch(query, ["", SECRET], now).ok, false);
});
