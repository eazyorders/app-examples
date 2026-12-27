import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { authorizeUrl, codeChallenge, exchangeCode, exchangeSessionToken, OAuthError, refreshTokens } from "./oauth.js";
import { testConfig } from "./test-helpers.js";

afterEach(() => mock.restoreAll());

test("the code challenge is the RFC 7636 example's", () => {
  assert.equal(
    codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
  );
});

test("the consent page address carries every parameter", () => {
  const url = new URL(authorizeUrl(testConfig(), "state1", "verifier1"));
  assert.equal(url.origin + url.pathname, "https://dashboard.example.com/oauth/authorize");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), "eo_cid_test");
  assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:3000/auth/callback");
  assert.equal(url.searchParams.get("scope"), "read_store read_orders");
  assert.equal(url.searchParams.get("state"), "state1");
  assert.equal(url.searchParams.get("code_challenge"), codeChallenge("verifier1"));
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.has("store_id"), false);
});

test("an install from the App Store names its store on the consent page", () => {
  const url = new URL(authorizeUrl(testConfig(), "state1", "verifier1", "store-1"));
  assert.equal(url.searchParams.get("store_id"), "store-1");
  assert.equal(url.searchParams.get("state"), "state1");
});

const tokens = {
  access_token: "eo_at_1",
  token_type: "Bearer",
  expires_in: 3600,
  refresh_token: "eo_rt_1",
  scope: "read_store",
  store_id: "store-1",
};

test("exchanging a code posts the grant with the client credentials", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => Response.json(tokens));
  assert.deepEqual(await exchangeCode(testConfig(), "eo_code_1", "verifier1"), tokens);

  const [url, init] = fetchMock.mock.calls[0].arguments as [string, RequestInit];
  assert.equal(url, "https://api.example.com/oauth/token");
  assert.deepEqual(JSON.parse(init.body as string), {
    grant_type: "authorization_code",
    code: "eo_code_1",
    redirect_uri: "http://localhost:3000/auth/callback",
    code_verifier: "verifier1",
    client_id: "eo_cid_test",
    client_secret: "eo_sec_current",
  });
});

test("refreshing posts the refresh token", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => Response.json(tokens));
  await refreshTokens(testConfig(), "eo_rt_0");
  const body = JSON.parse((fetchMock.mock.calls[0].arguments[1] as RequestInit).body as string);
  assert.equal(body.grant_type, "refresh_token");
  assert.equal(body.refresh_token, "eo_rt_0");
});

test("exchanging a session token posts the token exchange grant with the client credentials", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => Response.json(tokens));
  assert.deepEqual(await exchangeSessionToken(testConfig(), "st_1"), tokens);

  const [url, init] = fetchMock.mock.calls[0].arguments as [string, RequestInit];
  assert.equal(url, "https://api.example.com/oauth/token");
  assert.deepEqual(JSON.parse(init.body as string), {
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token: "st_1",
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    client_id: "eo_cid_test",
    client_secret: "eo_sec_current",
  });
});

test("an OAuth error answer becomes an OAuthError", async () => {
  mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "invalid_grant", error_description: "Authorization code expired" }, { status: 400 })
  );
  await assert.rejects(exchangeCode(testConfig(), "c", "v"), (err: unknown) => {
    assert.ok(err instanceof OAuthError);
    assert.equal(err.code, "invalid_grant");
    assert.equal(err.status, 400);
    return true;
  });
});

test("an answer that is not JSON, or has no tokens, is an error", async () => {
  mock.method(globalThis, "fetch", async () => new Response("bad gateway", { status: 502 }));
  await assert.rejects(exchangeCode(testConfig(), "c", "v"), /server_error/);

  mock.restoreAll();
  mock.method(globalThis, "fetch", async () => Response.json({ token_type: "Bearer" }));
  await assert.rejects(exchangeCode(testConfig(), "c", "v"), /no tokens/);
});
