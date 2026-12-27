import assert from "node:assert/strict";
import express, { type Response } from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { InstallStore } from "./installs.js";
import { ManagedInstaller } from "./managed-install.js";
import { OAuthError } from "./oauth.js";
import { callerStore, checkCaller, INSTALL_FAILED, NOT_INSTALLED, requireSessionToken } from "./session.js";
import { sessionToken, tempFile, testConfig } from "./test-helpers.js";

const config = testConfig();
const installs = new InstallStore(tempFile("installs.json"));
installs.save({
  store_id: "store-1",
  access_token: "eo_at_1",
  refresh_token: "eo_rt_1",
  access_token_expires_at: 0,
  scope: "read_store",
  installed_at: "2026-12-18T10:00:00Z",
});

// The platform refuses every exchange: these stores are not installed.
const installer = new ManagedInstaller({
  config,
  installs,
  setUpStore: async () => {},
  log: () => {},
  exchange: async () => {
    throw new OAuthError("invalid_grant", "Invalid or expired session token", 400);
  },
});

let base: string;
let close: () => void;

before(async () => {
  const app = express();
  app.get("/mine", requireSessionToken(config, installer), (_req, res) => {
    res.json({ store: callerStore(res) });
  });
  const server = http.createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

after(() => close());

test("checkCaller: a valid token of an installed store is its caller", async () => {
  assert.deepEqual(await checkCaller(config, installer, sessionToken()), { ok: true, storeId: "store-1", exchanged: false });
});

test("checkCaller: no token, a bad one, an expired one or a store not installed is refused", async () => {
  const now = Math.floor(Date.now() / 1000);
  const refused = async (token: string | undefined) => {
    const caller = await checkCaller(config, installer, token);
    return caller.ok ? "ok" : `${caller.status} ${caller.error}`;
  };
  assert.equal(await refused(undefined), "401 session_token_missing");
  assert.equal(await refused(sessionToken({}, { secret: "eo_sec_other" })), "401 session_token_invalid");
  assert.equal(await refused(sessionToken({ iat: now - 120, exp: now - 60 })), "401 session_token_expired");
  assert.equal(await refused(sessionToken({ store_id: "store-9" })), "403 not_installed");
});

test("requireSessionToken lets a call through with its store, and refuses one without a token", async () => {
  const ok = await fetch(`${base}/mine`, { headers: { Authorization: `Bearer ${sessionToken()}` } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  assert.deepEqual(await ok.json(), { store: "store-1" });

  const refused = await fetch(`${base}/mine`);
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("www-authenticate"), 'Bearer error="invalid_token"');
  assert.equal(((await refused.json()) as { error: string }).error, "session_token_missing");
});

test("the shared refusals cannot be changed", () => {
  assert.ok(Object.isFrozen(NOT_INSTALLED));
  assert.ok(Object.isFrozen(INSTALL_FAILED));
});

test("callerStore fails on a route without requireSessionToken", () => {
  assert.throws(() => callerStore({ locals: {} } as Response), /requireSessionToken/);
});
