import assert from "node:assert/strict";
import { test } from "node:test";
import { installFromTokens, InstallStore, type Install } from "./installs.js";
import { tempFile } from "./test-helpers.js";

const install: Install = {
  store_id: "store-1",
  access_token: "eo_at_1",
  refresh_token: "eo_rt_1",
  access_token_expires_at: 1000,
  scope: "read_store",
  installed_at: "2026-12-08T10:00:00.000Z",
};

test("saves, reads and removes installs", () => {
  const store = new InstallStore(tempFile("installs.json"));
  assert.equal(store.get("store-1"), undefined);

  store.save(install);
  assert.deepEqual(store.get("store-1"), install);

  assert.ok(store.remove("store-1"));
  assert.equal(store.remove("store-1"), false);
  assert.equal(store.get("store-1"), undefined);
});

test("an install from tokens expires when the access token does", () => {
  const made = installFromTokens(
    { store_id: "s", access_token: "a", refresh_token: "r", expires_in: 3600, scope: "read_store" },
    1_000,
    "2026-12-01T00:00:00.000Z"
  );
  assert.equal(made.access_token_expires_at, 3_601_000);
  assert.equal(made.installed_at, "2026-12-01T00:00:00.000Z");
  assert.equal(installFromTokens({ ...made, expires_in: 1 }, 0).installed_at, "1970-01-01T00:00:00.000Z");
});
