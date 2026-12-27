import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig, tokenSecrets } from "./config.js";

const env = {
  EASYORDERS_CLIENT_ID: "eo_cid_1",
  EASYORDERS_CLIENT_SECRET: "eo_sec_1",
  EASYORDERS_AUTHORIZE_URL: "https://dashboard.example.com/oauth/authorize",
};
const appFile = {
  scopes: ["read_store"],
  dev: { port: 4000, callback_path: "/cb", webhook_path: "/hooks", embedded_path: "/embedded" },
};

test("reads the environment and eo.app.json, with defaults", () => {
  const config = loadConfig(env, appFile);
  assert.equal(config.port, 4000);
  assert.equal(config.appUrl, "http://localhost:4000");
  assert.equal(config.apiUrl, "https://api.easy-orders.net/api/partners-apps/v1");
  assert.equal(config.oauthUrl, "https://api.easy-orders.net/oauth");
  assert.equal(config.clientSecret, "eo_sec_1");
  assert.equal(config.callbackPath, "/cb");
  assert.equal(config.webhookPath, "/hooks");
  assert.equal(config.embeddedPath, "/embedded");
});

test("the embedded settings page is at /settings when eo.app.json does not say", () => {
  assert.equal(loadConfig(env, { scopes: ["read_store"] }).embeddedPath, "/settings");
});

test("production only when NODE_ENV is production", () => {
  assert.equal(loadConfig({ ...env, NODE_ENV: "production" }, appFile).production, true);
  for (const nodeEnv of [undefined, "", "development", "test"]) {
    assert.equal(loadConfig({ ...env, NODE_ENV: nodeEnv }, appFile).production, false, String(nodeEnv));
  }
});

test("drops a trailing slash from the addresses", () => {
  const config = loadConfig({ ...env, APP_URL: "https://app.example.com/", EASYORDERS_API_HOST: "https://api.example.com/" }, appFile);
  assert.equal(config.appUrl, "https://app.example.com");
  assert.equal(config.oauthUrl, "https://api.example.com/oauth");
});

test("the previous client secret is optional, and tokens are checked with the current one first", () => {
  const current = loadConfig(env, appFile);
  assert.equal(current.previousClientSecret, undefined);
  assert.deepEqual(tokenSecrets(current), ["eo_sec_1"]);
  assert.deepEqual(tokenSecrets(loadConfig({ ...env, EASYORDERS_PREVIOUS_CLIENT_SECRET: "" }, appFile)), ["eo_sec_1"]);

  const rotated = loadConfig({ ...env, EASYORDERS_PREVIOUS_CLIENT_SECRET: "eo_sec_0" }, appFile);
  assert.equal(rotated.previousClientSecret, "eo_sec_0");
  assert.deepEqual(tokenSecrets(rotated), ["eo_sec_1", "eo_sec_0"]);
});

test("names every missing variable", () => {
  assert.throws(() => loadConfig({}, appFile), /EASYORDERS_CLIENT_ID, EASYORDERS_CLIENT_SECRET, EASYORDERS_AUTHORIZE_URL/);
});

test("refuses no scopes, a bad port, a bad URL and a path without a slash", () => {
  assert.throws(() => loadConfig(env, { scopes: [] }), /scopes/);
  assert.throws(() => loadConfig({ ...env, PORT: "70000" }, appFile), /PORT/);
  assert.throws(() => loadConfig({ ...env, APP_URL: "ftp://x" }, appFile), /APP_URL/);
  assert.throws(() => loadConfig({ ...env, EASYORDERS_AUTHORIZE_URL: "not a url" }, appFile), /EASYORDERS_AUTHORIZE_URL/);
  assert.throws(() => loadConfig(env, { ...appFile, dev: { callback_path: "cb" } }), /callback_path/);
  assert.throws(() => loadConfig(env, { ...appFile, dev: { embedded_path: "settings" } }), /embedded_path/);
});
