import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { InstallStore } from "./installs.js";
import { callerStore } from "./session.js";
import { requireStorefrontToken, STOREFRONT_PATH, storefrontRoutes, storefrontStore } from "./storefront-api.js";
import { sessionToken, storefrontToken, tempFile, testConfig } from "./test-helpers.js";

const config = testConfig({ previousClientSecret: "eo_sec_previous" });
const installs = new InstallStore(tempFile("installs.json"));
installs.save({
  store_id: "store-1",
  access_token: "eo_at_1",
  refresh_token: "eo_rt_1",
  access_token_expires_at: 0,
  scope: "read_store",
  installed_at: "2026-12-22T10:00:00Z",
});

let base: string;
let close: () => void;

before(async () => {
  const app = express();
  app.use(STOREFRONT_PATH, storefrontRoutes({ config, installs }));
  // A route of the app's own, guarded the same way.
  app.get("/mine", requireStorefrontToken(config), (_req, res) => {
    res.json({ store: storefrontStore(res) });
  });
  // A merchant's route read with callerStore by mistake.
  app.get("/owner", requireStorefrontToken(config), (_req, res) => {
    res.json({ store: callerStore(res) });
  });
  app.use((_err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.sendStatus(500);
  });
  const server = http.createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

after(() => close());

function hello(token?: string): Promise<Response> {
  return fetch(`${base}/storefront/hello`, {
    method: "POST",
    headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
  });
}

function assertCors(res: Response): void {
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("access-control-allow-credentials"), null);
}

test("a store's page asks first, and any origin may call with Authorization and Content-Type", async () => {
  const res = await fetch(`${base}/storefront/hello`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://shop.example.com",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, content-type",
    },
  });
  assert.equal(res.status, 204);
  assertCors(res);
  assert.equal(res.headers.get("access-control-allow-methods"), "GET, POST");
  assert.equal(res.headers.get("access-control-allow-headers"), "Authorization, Content-Type");
  assert.equal(res.headers.get("access-control-max-age"), "600");
});

test("hello answers with the token's store only, for a store with saved tokens or none", async () => {
  const res = await hello(storefrontToken());
  assert.equal(res.status, 200);
  assertCors(res);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { ok: true, store_id: "store-1" });

  // store-2 has no saved tokens (installed from the App Store, settings not
  // opened yet): it is not refused, and the answer is the same.
  const other = await hello(storefrontToken({ store_id: "store-2" }));
  assert.equal(other.status, 200);
  assert.deepEqual(await other.json(), { ok: true, store_id: "store-2" });
});

test("a token signed with the previous client secret passes while it is set", async () => {
  const res = await hello(storefrontToken({}, { secret: "eo_sec_previous" }));
  assert.equal(res.status, 200);
});

test("no token, a bad one, an expired one or a session token is a 401 the page can read", async () => {
  const now = Math.floor(Date.now() / 1000);
  const cases: [string | undefined, string][] = [
    [undefined, "storefront_token_missing"],
    ["not-a-token", "storefront_token_invalid"],
    [storefrontToken({}, { secret: "eo_sec_other" }), "storefront_token_invalid"],
    [storefrontToken({ aud: "eo_cid_other:storefront" }), "storefront_token_invalid"],
    [storefrontToken({ aud: "eo_cid_test" }), "storefront_token_invalid"],
    [sessionToken(), "storefront_token_invalid"],
    [storefrontToken({ iat: now - 400, exp: now - 100 }), "storefront_token_expired"],
  ];
  for (const [token, error] of cases) {
    const res = await hello(token);
    assert.equal(res.status, 401, error);
    assertCors(res);
    assert.equal(res.headers.get("www-authenticate"), 'Bearer error="invalid_token"');
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(((await res.json()) as { error: string }).error, error);
  }
});

test("storefrontStore is the token's store; callerStore never is", async () => {
  const mine = await fetch(`${base}/mine`, { headers: { Authorization: `Bearer ${storefrontToken()}` } });
  assert.deepEqual(await mine.json(), { store: "store-1" });

  const owner = await fetch(`${base}/owner`, { headers: { Authorization: `Bearer ${storefrontToken()}` } });
  assert.equal(owner.status, 500);
  assert.throws(() => storefrontStore({ locals: {} } as express.Response), /no requireStorefrontToken/);
});

test("only POST reaches hello", async () => {
  const res = await fetch(`${base}/storefront/hello`, { headers: { Authorization: `Bearer ${storefrontToken()}` } });
  assert.equal(res.status, 404);
  assertCors(res);
});
