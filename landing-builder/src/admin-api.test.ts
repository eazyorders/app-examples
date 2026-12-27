import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { AdminApi, AdminApiError, NotInstalledError } from "./admin-api.js";
import { InstallStore } from "./installs.js";
import { OAuthError, type Tokens } from "./oauth.js";
import { tempFile, testConfig } from "./test-helpers.js";

afterEach(() => mock.restoreAll());

function storeWith(expiresAt: number): InstallStore {
  const installs = new InstallStore(tempFile("installs.json"));
  installs.save({
    store_id: "store-1",
    access_token: "eo_at_old",
    refresh_token: "eo_rt_old",
    access_token_expires_at: expiresAt,
    scope: "read_store",
    installed_at: "2026-12-01T00:00:00.000Z",
  });
  return installs;
}

const fresh: Tokens = {
  access_token: "eo_at_new",
  token_type: "Bearer",
  expires_in: 3600,
  refresh_token: "eo_rt_new",
  scope: "read_store",
  store_id: "store-1",
};

test("a token far from expiring is used as is", async () => {
  const api = new AdminApi(testConfig(), storeWith(Date.now() + 3_600_000), async () => assert.fail("no refresh"));
  assert.equal(await api.accessToken("store-1"), "eo_at_old");
});

test("an expiring token is refreshed once, even when asked for twice at the same time", async () => {
  const installs = storeWith(Date.now() + 30_000);
  let refreshes = 0;
  const api = new AdminApi(testConfig(), installs, async (_config, refreshToken) => {
    refreshes++;
    assert.equal(refreshToken, "eo_rt_old");
    await new Promise((resolve) => setTimeout(resolve, 10));
    return fresh;
  });

  const tokens = await Promise.all([api.accessToken("store-1"), api.accessToken("store-1")]);
  assert.deepEqual(tokens, ["eo_at_new", "eo_at_new"]);
  assert.equal(refreshes, 1);

  const saved = installs.get("store-1")!;
  assert.equal(saved.refresh_token, "eo_rt_new");
  assert.equal(saved.installed_at, "2026-12-01T00:00:00.000Z");
});

test("a spent refresh token ends the install", async () => {
  const installs = storeWith(0);
  const api = new AdminApi(testConfig(), installs, async () => {
    throw new OAuthError("invalid_grant", "refresh token already used", 400);
  });
  await assert.rejects(api.accessToken("store-1"), NotInstalledError);
  assert.equal(installs.get("store-1"), undefined);
});

test("another refresh failure keeps the install", async () => {
  const installs = storeWith(0);
  const api = new AdminApi(testConfig(), installs, async () => {
    throw new Error("network down");
  });
  await assert.rejects(api.accessToken("store-1"), /network down/);
  assert.ok(installs.get("store-1"));
});

test("a refresh that ends after a new install leaves the new install alone", async () => {
  const installs = storeWith(0);
  const newer = { ...installs.get("store-1")!, refresh_token: "eo_rt_reinstalled", access_token_expires_at: Date.now() + 3_600_000 };

  const failing = new AdminApi(testConfig(), installs, async () => {
    installs.save(newer);
    throw new OAuthError("invalid_grant", "revoked", 400);
  });
  assert.equal(await failing.accessToken("store-1"), newer.access_token);
  assert.deepEqual(installs.get("store-1"), newer);

  installs.save({ ...newer, refresh_token: "eo_rt_old", access_token_expires_at: 0 });
  const succeeding = new AdminApi(testConfig(), installs, async () => {
    installs.save(newer);
    return fresh;
  });
  assert.equal(await succeeding.accessToken("store-1"), "eo_at_new");
  assert.deepEqual(installs.get("store-1"), newer);
});

test("a store the app is not on is refused", async () => {
  const api = new AdminApi(testConfig(), new InstallStore(tempFile("installs.json")));
  await assert.rejects(api.accessToken("store-2"), NotInstalledError);
});

test("get and request send the bearer token and give the answer, or an AdminApiError", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => Response.json({ store: { name: "Nile" } }));
  const api = new AdminApi(testConfig(), storeWith(Date.now() + 3_600_000));
  assert.deepEqual(await api.get("store-1", "/store"), { store: { name: "Nile" } });

  const [url, init] = fetchMock.mock.calls[0].arguments as [string, RequestInit];
  assert.equal(url, "https://api.example.com/api/partners-apps/v1/store");
  assert.equal((init.headers as Record<string, string>).Authorization, "Bearer eo_at_old");

  mock.restoreAll();
  const post = mock.method(globalThis, "fetch", async () => Response.json({ order: { id: "o-1" } }, { status: 201 }));
  await api.request("store-1", "POST", "/orders", { note: "hi" });
  const [, postInit] = post.mock.calls[0].arguments as [string, RequestInit];
  assert.equal(postInit.method, "POST");
  assert.equal(postInit.body, '{"note":"hi"}');
  assert.equal((postInit.headers as Record<string, string>)["Content-Type"], "application/json");

  mock.restoreAll();
  mock.method(globalThis, "fetch", async () => Response.json({ error: { code: "forbidden" } }, { status: 403 }));
  await assert.rejects(api.get("store-1", "/store"), (err: unknown) => err instanceof AdminApiError && err.status === 403);
});
