import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyStorefrontToken } from "./storefront-token.js";
import { sessionToken, storefrontToken } from "./test-helpers.js";

// The storefront token's own rules. jwt.test.ts covers what both tokens
// share (format, algorithm, signature, times).

const CLIENT_ID = "eo_cid_test";
const SECRET = "eo_sec_current";
const PREVIOUS_SECRET = "eo_sec_previous";
const now = 1_765_000_000;
const times = { iat: now, exp: now + 300 };

function problem(token: string | undefined, at = now, secrets: readonly string[] = [SECRET]) {
  const result = verifyStorefrontToken(token, CLIENT_ID, secrets, at);
  return result.ok ? "ok" : result.problem;
}

test("a storefront token signed with the client secret, for this app, in its time, gives its store", () => {
  assert.deepEqual(verifyStorefrontToken(storefrontToken(times), CLIENT_ID, [SECRET], now), {
    ok: true,
    token: { store_id: "store-1", iat: now, exp: now + 300 },
  });
  assert.equal(problem(undefined), "missing");
});

test("iss \"easyorders:storefront\", token_use \"storefront\" and aud the client id plus \":storefront\", exactly", () => {
  assert.equal(problem(storefrontToken({ ...times, iss: "easyorders" })), "invalid");
  assert.equal(problem(storefrontToken({ ...times, iss: "EasyOrders:storefront" })), "invalid");
  assert.equal(problem(storefrontToken({ ...times, token_use: undefined })), "invalid");
  assert.equal(problem(storefrontToken({ ...times, token_use: "embedded" })), "invalid");
  // The session token's audience, the client id alone, is not this one's.
  assert.equal(problem(storefrontToken({ ...times, aud: CLIENT_ID })), "invalid");
  assert.equal(problem(storefrontToken({ ...times, aud: "eo_cid_other:storefront" })), "invalid");
  assert.equal(problem(storefrontToken({ ...times, aud: `${CLIENT_ID}:Storefront` })), "invalid");
  assert.equal(problem(storefrontToken({ ...times, aud: [`${CLIENT_ID}:storefront`] })), "invalid");
});

test("a session token never passes, whatever it says", () => {
  assert.equal(problem(sessionToken(times)), "invalid");
  assert.equal(problem(sessionToken({ ...times, token_use: "storefront" })), "invalid");
  assert.equal(problem(sessionToken({ ...times, aud: `${CLIENT_ID}:storefront` })), "invalid");
});

test("a token lives at most 10 minutes", () => {
  assert.equal(problem(storefrontToken({ iat: now, exp: now + 600 })), "ok");
  assert.equal(problem(storefrontToken({ iat: now, exp: now + 601 })), "invalid");
  assert.equal(problem(storefrontToken(times), now + 309), "ok");
  assert.equal(problem(storefrontToken(times), now + 310), "expired");
});

test("while the secret is rotated, a token signed with the previous one passes too", () => {
  const signedBefore = storefrontToken(times, { secret: PREVIOUS_SECRET });
  assert.equal(problem(signedBefore, now, [SECRET, PREVIOUS_SECRET]), "ok");
  assert.equal(problem(signedBefore), "invalid");
});
