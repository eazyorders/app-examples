import assert from "node:assert/strict";
import { test } from "node:test";
import { verifySessionToken } from "./session-token.js";
import { sessionToken, storefrontToken } from "./test-helpers.js";

// The session token's own rules. jwt.test.ts covers what both tokens share
// (format, algorithm, signature, times).

const CLIENT_ID = "eo_cid_test";
const SECRET = "eo_sec_current";
const PREVIOUS_SECRET = "eo_sec_previous";
const now = 1_765_000_000;
const times = { iat: now, exp: now + 60 };

function problem(token: string | undefined, at = now, secrets: readonly string[] = [SECRET]) {
  const result = verifySessionToken(token, CLIENT_ID, secrets, at);
  return result.ok ? "ok" : result.problem;
}

test("a session token signed with the client secret, for this app, in its time, gives its store", () => {
  assert.deepEqual(verifySessionToken(sessionToken(times), CLIENT_ID, [SECRET], now), {
    ok: true,
    token: { store_id: "store-1", iat: now, exp: now + 60 },
  });
  assert.equal(problem(undefined), "missing");
});

test("iss \"easyorders\", token_use \"embedded\" and aud the client id, exactly", () => {
  assert.equal(problem(sessionToken({ ...times, iss: "easyorders:storefront" })), "invalid");
  assert.equal(problem(sessionToken({ ...times, token_use: undefined })), "invalid");
  assert.equal(problem(sessionToken({ ...times, token_use: "storefront" })), "invalid");
  assert.equal(problem(sessionToken({ ...times, token_use: "Embedded" })), "invalid");
  assert.equal(problem(sessionToken({ ...times, aud: "eo_cid_other" })), "invalid");
  assert.equal(problem(sessionToken({ ...times, aud: `${CLIENT_ID}:storefront` })), "invalid");
  assert.equal(problem(sessionToken({ ...times, aud: [CLIENT_ID] })), "invalid");
});

test("a storefront token never passes, whatever it says", () => {
  assert.equal(problem(storefrontToken(times)), "invalid");
  assert.equal(problem(storefrontToken({ ...times, iss: "easyorders" })), "invalid");
  assert.equal(problem(storefrontToken({ ...times, iss: "easyorders", token_use: "embedded" })), "invalid");
});

test("a token lives at most 5 minutes", () => {
  assert.equal(problem(sessionToken({ iat: now, exp: now + 300 })), "ok");
  assert.equal(problem(sessionToken({ iat: now, exp: now + 301 })), "invalid");
  assert.equal(problem(sessionToken(times), now + 70), "expired");
});

test("while the secret is rotated, a token signed with the previous one passes too", () => {
  const signedBefore = sessionToken(times, { secret: PREVIOUS_SECRET });
  assert.equal(problem(signedBefore, now, [SECRET, PREVIOUS_SECRET]), "ok");
  assert.equal(problem(signedBefore), "invalid");
});
