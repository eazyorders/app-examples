import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import type { AdminApi } from "./admin-api.js";
import { InstallStore } from "./installs.js";
import { signLaunch } from "./launch.js";
import { OAuthError, type Tokens } from "./oauth.js";
import { createServer } from "./server.js";
import { DEFAULT_SETTINGS, SettingsStore } from "./settings.js";
import { tempFile, testConfig } from "./test-helpers.js";

const tokens: Tokens = {
  access_token: "eo_at_1",
  token_type: "Bearer",
  expires_in: 3600,
  refresh_token: "eo_rt_1",
  scope: "read_store",
  store_id: "store-1",
};

const installs = new InstallStore(tempFile("installs.json"));
const settings = new SettingsStore(tempFile("settings.json"));
let exchanged: { code: string; verifier: string }[];
let exchangeError: Error | undefined;
let logs: string[];
let base: string;
let close: () => void;

let config: ReturnType<typeof testConfig>;

before(async () => {
  // The app needs its address (APP_URL) before it starts, so the port is
  // taken first and the app plugged in after.
  let app: http.RequestListener = () => {};
  const server = http.createServer((req, res) => app(req, res));
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();

  config = testConfig({ appUrl: base, previousClientSecret: "eo_sec_previous" });
  app = createServer({
    config,
    installs,
    settings,
    exchange: async (_config, code, verifier) => {
      exchanged.push({ code, verifier });
      if (exchangeError) throw exchangeError;
      return tokens;
    },
    exchangeSessionToken: async () => {
      throw new OAuthError("invalid_grant", "Invalid or expired session token", 400);
    },
    adminApi: { get: async () => ({ store: { name: "Nile <Fashion>" } }) } as unknown as AdminApi,
    log: (message) => logs.push(message),
  });
});

after(() => close());

beforeEach(() => {
  installs.remove("store-1");
  settings.remove("store-1");
  exchanged = [];
  exchangeError = undefined;
  logs = [];
});

async function startInstall(path = "/install", storeId?: string): Promise<{ state: string; cookie: string }> {
  const res = await fetch(`${base}${path}`, { redirect: "manual" });
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get("location")!);
  assert.equal(location.origin + location.pathname, config.authorizeUrl);
  // Only a checked App Store link names its store to the consent page.
  assert.equal(location.searchParams.get("store_id"), storeId ?? null);
  const cookie = res.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\/auth\/callback/);
  assert.doesNotMatch(cookie, /Secure/);
  return { state: location.searchParams.get("state")!, cookie: cookie.split(";")[0] };
}

function callback(params: Record<string, string>, cookie?: string): Promise<Response> {
  return fetch(`${base}/auth/callback?${new URLSearchParams(params)}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

test("an install goes to the consent page and back, and saves the store's tokens", async () => {
  const { state, cookie } = await startInstall();
  const res = await callback({ code: "eo_code_1", state }, cookie);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Nile &#60;Fashion&#62;/);

  assert.equal(exchanged.length, 1);
  assert.equal(exchanged[0].code, "eo_code_1");
  assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_1");
  assert.ok(logs.some((line) => line.includes("Installed on Nile <Fashion>")));
});

// The link the App Store sends the merchant to, for an app without an
// embedded settings page: app_url with store_id, timestamp and hmac.
function launchLink(path: string, params: Record<string, string> = {}, secret = "eo_sec_current"): string {
  const query = new URLSearchParams({
    store_id: "store-1",
    timestamp: String(Math.floor(Date.now() / 1000)),
    ...params,
  });
  query.set("hmac", signLaunch(query, secret));
  return `${path}?${query}`;
}

test("an install started from the App Store, at app_url or /install, is checked and goes to the consent page", async () => {
  for (const path of ["/", "/install"]) {
    const { state, cookie } = await startInstall(launchLink(path), "store-1");
    const res = await callback({ code: "eo_code_1", state }, cookie);
    assert.equal(res.status, 200);
    assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_1");
    installs.remove("store-1");
  }
  assert.ok(logs.some((line) => line.includes("An install of store store-1 started from the App Store")));
  // The app_url's own parameters are signed too.
  await startInstall(launchLink("/", { ref: "store page" }), "store-1");
  // A store_id on the plain install link, unsigned, is refused, never passed on.
  assert.equal((await fetch(`${base}/install?store_id=store-2`, { redirect: "manual" })).status, 401);
});

test("an install link not signed with the client secret, too old or dated ahead, is refused", async () => {
  const old = String(Math.floor(Date.now() / 1000) - 3600);
  const cases: [string, RegExp][] = [
    [launchLink("/", {}, "eo_sec_other"), /not signed by EasyOrders/],
    [launchLink("/install", {}, "eo_sec_other"), /not signed by EasyOrders/],
    [launchLink("/", { timestamp: old }), /expired/],
    [launchLink("/", { timestamp: String(Math.floor(Date.now() / 1000) + 3600) }), /ahead of this app&#39;s clock/],
    [`${launchLink("/")}&store_id=store-2`, /not signed by EasyOrders/],
    ["/?store_id=store-1", /not signed by EasyOrders/],
  ];
  for (const [path, message] of cases) {
    const res = await fetch(`${base}${path}`, { redirect: "manual" });
    assert.equal(res.status, 401, path);
    assert.match(await res.text(), message);
    assert.equal(res.headers.get("set-cookie"), null);
  }
});

test("while the client secret is rotated, an install link signed with the previous one is checked and goes on", async () => {
  await startInstall(launchLink("/", {}, "eo_sec_previous"), "store-1");
  await startInstall(launchLink("/install", {}, "eo_sec_previous"), "store-1");
});

test("app_url without an install link is the app's home page", async () => {
  const res = await fetch(`${base}/?ref=home`, { redirect: "manual" });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Your EasyOrders app is running/);
});

test("the callback refuses a state from another browser, no cookie and a broken cookie", async () => {
  const first = await startInstall();
  const second = await startInstall();

  assert.equal((await callback({ code: "c", state: first.state }, second.cookie)).status, 400);
  assert.equal((await callback({ code: "c", state: first.state })).status, 400);
  assert.equal((await callback({ code: "c", state: first.state }, `eo_install=${first.state}`)).status, 400);
  assert.equal(exchanged.length, 0);
});

test("the callback sends the verifier of its own install, and clears the cookie", async () => {
  const { state, cookie } = await startInstall();
  const res = await callback({ code: "c", state }, cookie);
  assert.equal(res.status, 200);
  assert.equal(exchanged[0].verifier, cookie.split(".")[1]);
  assert.match(res.headers.get("set-cookie")!, /eo_install=;/);
});

test("an install opened on another host links to APP_URL", async () => {
  // fetch() keeps its own Host header, so this request goes through http.
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    http.get(`${base}/install`, { headers: { Host: "example.com" } }, resolve).on("error", reject);
  });
  let html = "";
  for await (const chunk of res) html += chunk;
  assert.equal(res.statusCode, 400);
  assert.match(html, new RegExp(`href="${base}/install"`));
  assert.equal(res.headers["set-cookie"], undefined);
});

test("a declined install says so and exchanges nothing", async () => {
  const { state, cookie } = await startInstall();
  const res = await callback({ error: "access_denied", state }, cookie);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /declined/);
  assert.equal(exchanged.length, 0);
});

test("a failed exchange shows the OAuth error and saves nothing", async () => {
  exchangeError = new OAuthError("invalid_grant", "Authorization code expired", 400);
  const { state, cookie } = await startInstall();
  const res = await callback({ code: "c", state }, cookie);
  assert.equal(res.status, 502);
  assert.match(await res.text(), /invalid_grant/);
  assert.equal(installs.get("store-1"), undefined);
});

function signedEvent(event: object, secret = "eo_sec_current", timestamp = String(Math.floor(Date.now() / 1000))) {
  const body = JSON.stringify(event);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      "X-EO-Timestamp": timestamp,
      "X-EO-Signature": signature,
    },
  };
}

const uninstalled = {
  event_id: "e-1",
  topic: "app/uninstalled",
  store_id: "store-1",
  resource_id: null,
  occurred_at: "2026-12-08T10:00:00Z",
};

async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

test("a signed app/uninstalled event removes the store's tokens and settings", async () => {
  installs.save({ ...tokens, access_token_expires_at: 0, installed_at: "2026-12-08T09:00:00Z" });
  settings.save("store-1", { enabled: true, welcome_message: "Hi" });
  const res = await fetch(`${base}/webhooks`, signedEvent(uninstalled));
  assert.equal(res.status, 200);
  await settled();
  assert.equal(installs.get("store-1"), undefined);
  assert.deepEqual(settings.get("store-1"), DEFAULT_SETTINGS);
});

test("an app/uninstalled for a store whose tokens are gone removes its settings", async () => {
  settings.save("store-1", { enabled: true, welcome_message: "Hi" });
  const res = await fetch(`${base}/webhooks`, signedEvent({ ...uninstalled, event_id: "e-gone" }));
  assert.equal(res.status, 200);
  await settled();
  assert.deepEqual(settings.get("store-1"), DEFAULT_SETTINGS);
});

test("an app/uninstalled from before the current install leaves it and its settings", async () => {
  installs.save({ ...tokens, access_token_expires_at: 0, installed_at: "2026-12-08T11:00:00Z" });
  settings.save("store-1", { enabled: true, welcome_message: "Hi" });
  const res = await fetch(`${base}/webhooks`, signedEvent({ ...uninstalled, event_id: "e-late" }));
  assert.equal(res.status, 200);
  await settled();
  assert.ok(installs.get("store-1"));
  assert.equal(settings.get("store-1").welcome_message, "Hi");
  assert.ok(logs.some((line) => line.startsWith("Ignored app/uninstalled for store store-1")));
});

test("an unsigned or wrongly signed event is refused", async () => {
  installs.save({ ...tokens, access_token_expires_at: 0, installed_at: "2026-12-08T09:00:00Z" });
  const res = await fetch(`${base}/webhooks`, signedEvent({ ...uninstalled, event_id: "e-2" }, "eo_sec_other"));
  assert.equal(res.status, 401);
  assert.equal((await fetch(`${base}/webhooks`, { method: "POST", body: "{}" })).status, 401);
  assert.ok(installs.get("store-1"));
});

test("while the client secret is rotated, an event signed with the previous one is handled", async () => {
  const event = { ...uninstalled, event_id: "e-previous", topic: "orders/created", resource_id: "o-2" };
  assert.equal((await fetch(`${base}/webhooks`, signedEvent(event, "eo_sec_previous"))).status, 200);
  await settled();
  assert.ok(logs.some((line) => line.startsWith("orders/created on store store-1: o-2")));
});

test("the same event twice is answered twice and handled once", async () => {
  const event = { ...uninstalled, event_id: "e-3", topic: "orders/created", resource_id: "o-1" };
  assert.equal((await fetch(`${base}/webhooks`, signedEvent(event))).status, 200);
  assert.equal((await fetch(`${base}/webhooks`, signedEvent(event))).status, 200);
  await settled();
  assert.equal(logs.filter((line) => line.startsWith("orders/created")).length, 1);
});

test("a signed body that is not an event is a 400", async () => {
  const res = await fetch(`${base}/webhooks`, signedEvent({ hello: "world" }));
  assert.equal(res.status, 400);
});
