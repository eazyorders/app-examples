import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { bearerToken, verifyJwt } from "./jwt.js";
import { base64url, signedToken } from "./test-helpers.js";

// The checks both tokens share: format, algorithm, signature, times.
// session-token.test.ts and storefront-token.test.ts cover each token's
// own issuer, use, audience and lifetime.

const SECRET = "eo_sec_current";
const PREVIOUS_SECRET = "eo_sec_previous";
const now = 1_765_000_000;
const times = { iat: now, exp: now + 60 };
const rules = { issuer: "test-issuer", tokenUse: "test", audience: "test-audience", maxLifetimeSeconds: 300 };
const base = { iss: "test-issuer", token_use: "test", aud: "test-audience", store_id: "store-1", jti: "jti-1" };

function token(claims: Record<string, unknown> = {}, options: { secret?: string; header?: Record<string, unknown> } = {}): string {
  return signedToken({ ...base, ...times, ...claims }, options);
}

function problem(value: string | undefined, at = now, secrets: readonly string[] = [SECRET]) {
  const result = verifyJwt(value, secrets, rules, at);
  return result.ok ? "ok" : result.problem;
}

// A token signed with secret over any header and payload text.
function rawToken(header: string, payload: string, secret = SECRET, algorithm = "sha256"): string {
  const head = base64url(header);
  const body = base64url(payload);
  return `${head}.${body}.${createHmac(algorithm, secret).update(`${head}.${body}`).digest("base64url")}`;
}

const payload = JSON.stringify({ ...base, ...times });

test("a token of the rules, signed with one of the secrets, in its time, gives its claims", () => {
  assert.deepEqual(verifyJwt(token(), [SECRET], rules, now), {
    ok: true,
    token: { store_id: "store-1", iat: now, exp: now + 60 },
  });
  assert.equal(problem(token({ jti: undefined })), "ok");
  assert.equal(problem(rawToken('{"alg":"HS256"}', payload)), "ok");
});

test("no token is missing", () => {
  assert.equal(problem(undefined), "missing");
  assert.equal(problem(""), "missing");
});

test("the rules' issuer, use and audience, exactly", () => {
  assert.equal(problem(token({ iss: "other" })), "invalid");
  assert.equal(problem(token({ iss: undefined })), "invalid");
  assert.equal(problem(token({ token_use: "other" })), "invalid");
  assert.equal(problem(token({ token_use: undefined })), "invalid");
  assert.equal(problem(token({ token_use: ["test"] })), "invalid");
  assert.equal(problem(token({ aud: "other" })), "invalid");
  assert.equal(problem(token({ aud: "test-audience:x" })), "invalid");
  assert.equal(problem(token({ aud: ["test-audience"] })), "invalid");
  assert.equal(problem(token({ aud: undefined })), "invalid");
});

test("a store and a string jti, or none", () => {
  assert.equal(problem(token({ store_id: undefined })), "invalid");
  assert.equal(problem(token({ store_id: "" })), "invalid");
  assert.equal(problem(token({ store_id: 42 })), "invalid");
  assert.equal(problem(token({ jti: 7 })), "invalid");
});

test("one of the secrets: the current, then the previous; none other, never an empty one", () => {
  const signedBefore = token({}, { secret: PREVIOUS_SECRET });
  assert.equal(problem(signedBefore, now, [SECRET, PREVIOUS_SECRET]), "ok");
  assert.equal(problem(token(), now, [SECRET, PREVIOUS_SECRET]), "ok");
  assert.equal(problem(signedBefore), "invalid");
  assert.equal(problem(token({}, { secret: "eo_sec_other" }), now, [SECRET, PREVIOUS_SECRET]), "invalid");

  const unsigned = token({}, { secret: "" });
  assert.equal(problem(unsigned, now, [""]), "invalid");
  assert.equal(problem(unsigned, now, []), "invalid");
  assert.equal(problem(unsigned, now, ["", SECRET]), "invalid");
  assert.equal(problem(token(), now, []), "invalid");
});

test("a changed payload or a changed signature fails", () => {
  const [head, , signature] = token().split(".");
  const other = base64url(JSON.stringify({ ...base, ...times, store_id: "store-2" }));
  assert.equal(problem(`${head}.${other}.${signature}`), "invalid");

  const value = token();
  assert.equal(problem(value.slice(0, -1)), "invalid");
  assert.equal(problem(value + "A"), "invalid");
});

test("another spelling of the right signature's bytes fails", () => {
  const value = token();
  const signature = value.split(".")[2];
  // 32 bytes are 43 base64url characters: the last one's 2 low bits are spare.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = alphabet[alphabet.indexOf(signature.at(-1)!) ^ 1];
  const respelled = signature.slice(0, -1) + last;
  assert.deepEqual(Buffer.from(respelled, "base64url"), Buffer.from(signature, "base64url"));
  assert.equal(problem(`${value.slice(0, value.lastIndexOf("."))}.${respelled}`), "invalid");
});

test("only HS256 with typ JWT or none: none, other algorithms, no alg and crit fail", () => {
  const [, body] = token().split(".");
  assert.equal(problem(token({}, { header: { alg: "HS256", typ: "JWT" } })), "ok");
  assert.equal(problem(`${base64url('{"alg":"none"}')}.${body}.`), "invalid");
  assert.equal(problem(`${base64url('{"alg":"none"}')}.${body}.${base64url("x")}`), "invalid");
  assert.equal(problem(rawToken('{"alg":"none"}', payload)), "invalid");
  assert.equal(problem(rawToken('{"alg":"HS512"}', payload, SECRET, "sha512")), "invalid");
  assert.equal(problem(rawToken('{"alg":"HS384"}', payload, SECRET, "sha384")), "invalid");
  assert.equal(problem(rawToken('{"alg":"RS256"}', payload)), "invalid");
  assert.equal(problem(rawToken('{"alg":"hs256"}', payload)), "invalid");
  assert.equal(problem(rawToken('{"typ":"JWT"}', payload)), "invalid");
  assert.equal(problem(rawToken('{"alg":"HS256","typ":"JWE"}', payload)), "invalid");
  assert.equal(problem(rawToken('{"alg":"HS256","crit":["exp"]}', payload)), "invalid");
  assert.equal(problem(rawToken('["HS256"]', payload)), "invalid");
});

test("a token that is not three base64url parts of JSON objects, or is too long, fails", () => {
  const value = token();
  const [head, body, signature] = value.split(".");
  assert.equal(problem(`${head}.${body}`), "invalid");
  assert.equal(problem(`${value}.${signature}`), "invalid");
  assert.equal(problem(`${head}.${body}=.${signature}`), "invalid");
  assert.equal(problem(`${head}..${signature}`), "invalid");
  assert.equal(problem(value.replace(".", ".+")), "invalid");
  assert.equal(problem(rawToken('{"alg":"HS256"}', "not json")), "invalid");
  assert.equal(problem(rawToken('{"alg":"HS256"}', "[1]")), "invalid");
  assert.equal(problem(rawToken('{"alg":"HS256"}', "null")), "invalid");
  assert.equal(problem(token({ padding: "x".repeat(4096) })), "invalid");
});

test("an expired token is expired, with 10 seconds for the clocks", () => {
  assert.equal(problem(token(), now + 69), "ok");
  assert.equal(problem(token(), now + 70), "expired");
  assert.equal(problem(token(), now + 3600), "expired");
});

test("a token is invalid before it was made, past the rules' lifetime, or when its times make no sense", () => {
  assert.equal(problem(token({ iat: now + 10, exp: now + 70 })), "ok");
  assert.equal(problem(token({ iat: now + 11, exp: now + 71 })), "invalid");
  assert.equal(problem(token({ iat: now, exp: now + 300 })), "ok");
  assert.equal(problem(token({ iat: now, exp: now + 301 })), "invalid");
  assert.equal(problem(token({ iat: now, exp: now })), "invalid");
  assert.equal(problem(token({ iat: now, exp: now - 1 })), "invalid");
  assert.equal(problem(token({ iat: "now" })), "invalid");
  assert.equal(problem(token({ iat: undefined })), "invalid");
  assert.equal(problem(token({ exp: undefined })), "invalid");
  assert.equal(problem(token({ iat: -1 })), "invalid");
  assert.equal(problem(token({ nbf: now })), "ok");
  assert.equal(problem(token({ nbf: now + 10 })), "ok");
  assert.equal(problem(token({ nbf: now + 11 })), "invalid");
  assert.equal(problem(token({ nbf: "soon" })), "invalid");
});

test("reads the token of a Bearer header", () => {
  assert.equal(bearerToken("Bearer a.b.c"), "a.b.c");
  assert.equal(bearerToken("bearer  a.b.c"), "a.b.c");
  assert.equal(bearerToken(undefined), undefined);
  assert.equal(bearerToken("Bearer"), undefined);
  assert.equal(bearerToken("Bearer "), undefined);
  assert.equal(bearerToken("Basic a.b.c"), undefined);
  assert.equal(bearerToken("Bearer a b"), undefined);
});
