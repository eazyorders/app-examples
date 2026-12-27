import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { InstallStore, type Install } from "./installs.js";
import { ManagedInstaller, type ExchangeSessionToken, type SetUpStore } from "./managed-install.js";
import { OAuthError, type Tokens } from "./oauth.js";
import { tempFile, testConfig } from "./test-helpers.js";

const tokens: Tokens = {
  access_token: "eo_at_x",
  token_type: "Bearer",
  expires_in: 3600,
  refresh_token: "eo_rt_x",
  scope: "read_store",
  store_id: "store-1",
};

const kept: Install = {
  ...tokens,
  access_token: "eo_at_old",
  refresh_token: "eo_rt_old",
  access_token_expires_at: 0,
  installed_at: "2026-12-18T10:00:00Z",
};

let installs: InstallStore;
let exchanged: string[];
let setUp: string[];
let logs: string[];

beforeEach(() => {
  installs = new InstallStore(tempFile("installs.json"));
  exchanged = [];
  setUp = [];
  logs = [];
});

// The setup the tests' installer runs: it records the store set up.
async function recordSetUp(install: Install): Promise<void> {
  setUp.push(install.store_id);
}

function installer(exchange: ExchangeSessionToken, setUpStore: SetUpStore = recordSetUp): ManagedInstaller {
  return new ManagedInstaller({
    config: testConfig(),
    installs,
    setUpStore,
    log: (message) => logs.push(message),
    exchange,
  });
}

const answer =
  (result: Tokens | Error = tokens): ExchangeSessionToken =>
  async (_config, sessionToken) => {
    exchanged.push(sessionToken);
    if (result instanceof Error) throw result;
    return result;
  };

test("a store with tokens already needs no exchange", async () => {
  installs.save(kept);
  assert.deepEqual(await installer(answer()).ensureInstalled("store-1", "st_1"), { ok: true, exchanged: false });
  assert.equal(exchanged.length, 0);
  assert.equal(setUp.length, 0);
});

test("a store without tokens gets them from its session token, saved and set up once", async () => {
  assert.deepEqual(await installer(answer()).ensureInstalled("store-1", "st_1"), { ok: true, exchanged: true });
  assert.deepEqual(exchanged, ["st_1"]);
  assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_x");
  assert.deepEqual(setUp, ["store-1"]);
  assert.ok(logs.some((line) => line.includes("Installed on store store-1 from the App Store")));
});

test("calls at the same time for one store make one exchange", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const managed = installer(async (config, sessionToken) => {
    await gate;
    return answer()(config, sessionToken);
  });
  const all = Promise.all([
    managed.ensureInstalled("store-1", "st_1"),
    managed.ensureInstalled("store-1", "st_2"),
    managed.ensureInstalled("store-1", "st_3"),
  ]);
  release();
  // Only the call that started the exchange spent its session token.
  assert.deepEqual(
    (await all).map((result) => result.ok && result.exchanged),
    [true, false, false]
  );
  assert.deepEqual(exchanged, ["st_1"]);
  assert.deepEqual(setUp, ["store-1"]);
});

test("a call while the store's setup runs waits for it, though its tokens are saved", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let setUpDone = false;
  const managed = installer(answer(), async () => {
    await gate;
    setUpDone = true;
  });
  const first = managed.ensureInstalled("store-1", "st_1");
  while (!installs.get("store-1")) await new Promise((resolve) => setImmediate(resolve));
  const second = managed.ensureInstalled("store-1", "st_2").then((result) => ({ result, setUpDone }));
  release();
  await first;
  assert.deepEqual(await second, { result: { ok: true, exchanged: false }, setUpDone: true });
  assert.deepEqual(exchanged, ["st_1"]);
});

test("an exchange EasyOrders refuses is refused, and saves nothing", async () => {
  const refused = new OAuthError("invalid_grant", "Invalid or expired session token", 400);
  assert.deepEqual(await installer(answer(refused)).ensureInstalled("store-1", "st_1"), { ok: false, refused: true });
  assert.equal(installs.get("store-1"), undefined);
  assert.equal(setUp.length, 0);
  assert.ok(logs.some((line) => line.includes("invalid_grant")));
});

test("an exchange that could not be done is not a refusal, and the next call tries again", async () => {
  const managed = installer(answer(new Error("fetch failed")));
  assert.deepEqual(await managed.ensureInstalled("store-1", "st_1"), { ok: false, refused: false });
  assert.deepEqual(await managed.ensureInstalled("store-1", "st_2"), { ok: false, refused: false });
  assert.deepEqual(exchanged, ["st_1", "st_2"]);

  const wrongClient = new OAuthError("invalid_client", "Client authentication failed", 401);
  assert.deepEqual(await installer(answer(wrongClient)).ensureInstalled("store-1", "st_3"), { ok: false, refused: false });
});

test("tokens of another store than the session token's are not saved", async () => {
  const result = await installer(answer({ ...tokens, store_id: "store-2" })).ensureInstalled("store-1", "st_1");
  assert.deepEqual(result, { ok: false, refused: false });
  assert.equal(installs.get("store-1"), undefined);
  assert.equal(installs.get("store-2"), undefined);
});

test("saveInstall saves the tokens and sets the store up; a failed setup is logged and the install stays", async () => {
  const install = await installer(answer()).saveInstall(tokens);
  assert.deepEqual(installs.get("store-1"), install);
  assert.deepEqual(setUp, ["store-1"]);

  const failing = installer(answer(), async () => {
    throw new Error("database down");
  });
  await failing.saveInstall({ ...tokens, refresh_token: "eo_rt_y" });
  assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_y");
  assert.ok(logs.some((line) => line.includes("Setting up store store-1 failed: database down")));
});

test("reinstall drops stale tokens and exchanges the session token for new ones", async () => {
  installs.save(kept);
  const managed = installer(answer());
  assert.deepEqual(await managed.reinstall("store-1", "st_1", kept), { ok: true, exchanged: true });
  assert.deepEqual(exchanged, ["st_1"]);
  assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_x");
});

test("reinstall keeps tokens another call saved since, and a refused one leaves none", async () => {
  installs.save({ ...kept, refresh_token: "eo_rt_newer" });
  assert.deepEqual(await installer(answer()).reinstall("store-1", "st_1", kept), { ok: true, exchanged: false });
  assert.equal(exchanged.length, 0);
  assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_newer");

  installs.save(kept);
  const refused = new OAuthError("invalid_grant", "Invalid or expired session token", 400);
  assert.deepEqual(await installer(answer(refused)).reinstall("store-1", "st_2", kept), { ok: false, refused: true });
  assert.equal(installs.get("store-1"), undefined);
});
