import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { AdminApiError, NotInstalledError, type AdminApi } from "./admin-api.js";
import { InstallStore } from "./installs.js";
import { OAuthError, type Tokens } from "./oauth.js";
import { createServer } from "./server.js";
import { DEFAULT_SETTINGS, SettingsStore } from "./settings.js";
import { UI_KIT_URL } from "./settings-page.js";
import { sessionToken, tempFile, testConfig } from "./test-helpers.js";

const installs = new InstallStore(tempFile("installs.json"));
class FailingSettings extends SettingsStore {
  override save(storeId: string, value: Parameters<SettingsStore["save"]>[1]): void {
    if (failSaving) throw new Error("disk full at /secret/path");
    super.save(storeId, value);
  }
}

const settings = new FailingSettings(tempFile("settings.json"));
let storeAnswer: () => Promise<unknown>;
// The token endpoint's answer to a session token exchange: by default it
// refuses, as for a store the app is not installed on.
let exchangeAnswer: (sessionToken: string) => Promise<Tokens>;
let exchanged: string[];
let failSaving: boolean;
let logs: string[];
let base: string;
let close: () => void;

async function startServer(production: boolean): Promise<{ base: string; close: () => void }> {
  const app = createServer({
    // Not the default path: the page follows dev.embedded_path.
    config: testConfig({ embeddedPath: "/embedded", production }),
    installs,
    settings,
    adminApi: { get: () => storeAnswer() } as unknown as AdminApi,
    exchangeSessionToken: (_config, sessionToken) => {
      exchanged.push(sessionToken);
      return exchangeAnswer(sessionToken);
    },
    log: (message) => logs.push(message),
  });
  const server = http.createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => server.close(),
  };
}

before(async () => {
  ({ base, close } = await startServer(false));
});

after(() => close());

beforeEach(() => {
  installs.save({
    store_id: "store-1",
    access_token: "eo_at_1",
    refresh_token: "eo_rt_1",
    access_token_expires_at: Date.now() + 3_600_000,
    scope: "read_store",
    installed_at: "2026-12-18T10:00:00Z",
  });
  settings.remove("store-1");
  installs.remove("store-9");
  exchanged = [];
  exchangeAnswer = async () => {
    throw new OAuthError("invalid_grant", "Invalid or expired session token", 400);
  };
  storeAnswer = async () => ({ store: { name: "Nile <Fashion>" } });
  logs = [];
  failSaving = false;
});

function openPage(token?: string, at = base): Promise<Response> {
  const query = token === undefined ? "" : `?${new URLSearchParams({ session_token: token })}`;
  return fetch(`${at}/embedded${query}`);
}

function callApi(method: string, token: string | undefined, body?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(`${base}/api/settings`, { method, headers, body });
}

test("a valid session token opens the page, with the store's name and the UI kit", async () => {
  const res = await openPage(sessionToken());
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /text\/html/);
  const html = await res.text();
  assert.match(html, /<strong>Nile &#60;Fashion&#62;<\/strong>/);
  assert.ok(html.includes(`<script src="${UI_KIT_URL}"></script>`));
  assert.ok(html.includes(`<script src="/static/builder.js" defer></script>`));
  assert.ok(html.includes(`<eo-link href="eo://products">`));
  assert.ok(html.includes(`<body dir="ltr">`)); // English, left to right in an Arabic dashboard too
  // Every script that runs is a file: the policy allows no inline script.
  // The one other <script> is the sections' data, which never runs.
  assert.equal(html.match(/<script src=/g)?.length, 2);
  assert.equal(html.match(/<script type="application\/json" id="sections">/g)?.length, 1);
  assert.equal(html.match(/<script/g)?.length, 3);
  // The templates in the data hold onclick, as text; the page itself has none.
  const page = html.replace(/<script type="application\/json" id="sections">[^<]*<\/script>/, "");
  assert.doesNotMatch(page, /<script>|\son\w+=/);
});

test("the page may be shown in the dashboards' frames only, and runs the kit's file and its own", async () => {
  const res = await openPage(sessionToken());
  const policy = res.headers.get("content-security-policy")!;
  // Not in production: the dashboard run on your computer may show it too.
  assert.ok(policy.endsWith("; frame-ancestors https://app.easy-orders.net https://app.easyorders.ai https://app.easyorders.dev https://seller.easyorders.localhost"));
  assert.ok(policy.includes(`script-src 'self' ${UI_KIT_URL};`));
  assert.ok(policy.includes("connect-src 'self' https://cdn.jsdelivr.net/npm/@easyorders/;"));
  assert.ok(policy.includes("font-src https://cdn.jsdelivr.net/npm/@easyorders/;"));
  assert.ok(policy.startsWith("default-src 'none';"));
  assert.doesNotMatch(policy, /unsafe/);
  assert.equal(res.headers.get("x-frame-options"), null);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("set-cookie"), null);
});

test("in production, only the production and testing dashboards may show the page in a frame", async () => {
  const production = await startServer(true);
  try {
    const cases: [string, number][] = [
      [sessionToken(), 200],
      ["not-a-token", 401],
    ];
    for (const [token, status] of cases) {
      const res = await openPage(token, production.base);
      assert.equal(res.status, status);
      const policy = res.headers.get("content-security-policy")!;
      assert.ok(policy.endsWith("; frame-ancestors https://app.easy-orders.net https://app.easyorders.ai https://app.easyorders.dev"));
      assert.doesNotMatch(policy, /localhost/);
    }
  } finally {
    production.close();
  }
});

test("no token, a bad one or an expired one is a 401 page that says why and never shows the token", async () => {
  const now = Math.floor(Date.now() / 1000);
  const cases: [string | undefined, RegExp][] = [
    [undefined, /open the app&#39;s settings there/],
    ["", /open the app&#39;s settings there/],
    [sessionToken({}, { secret: "eo_sec_other" }), /not valid/],
    ["<script>alert(1)</script>", /not valid/],
    [sessionToken({ iat: now - 120, exp: now - 60 }), /expired/],
  ];
  for (const [token, message] of cases) {
    const res = await openPage(token);
    assert.equal(res.status, 401, String(token));
    const html = await res.text();
    assert.match(html, message);
    if (token) assert.ok(!html.includes(token));
    assert.doesNotMatch(html, /<script/);
    const policy = res.headers.get("content-security-policy")!;
    assert.match(policy, /^default-src 'none';/);
    assert.match(policy, /; frame-ancestors https:\/\/app\.easy-orders\.net https:\/\/app\.easyorders\.ai https:\/\/app\.easyorders\.dev https:\/\/seller\.easyorders\.localhost$/);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  }
  assert.equal(logs.length, 0);
});

const store9Tokens: Tokens = {
  access_token: "eo_at_9",
  token_type: "Bearer",
  expires_in: 3600,
  refresh_token: "eo_rt_9",
  scope: "read_store",
  store_id: "store-9",
};

test("a store just installed from the App Store gets its tokens from the page's session token", async () => {
  exchangeAnswer = async () => store9Tokens;
  const token = sessionToken({ store_id: "store-9" });
  const res = await openPage(token);
  assert.equal(res.status, 200);
  assert.deepEqual(exchanged, [token]);
  assert.equal(installs.get("store-9")?.refresh_token, "eo_rt_9");

  // From then on, its tokens are the ones kept.
  assert.equal((await openPage(sessionToken({ store_id: "store-9", jti: "jti-2" }))).status, 200);
  assert.equal(exchanged.length, 1);
});

test("tokens that fail right after their exchange are a 403, and the spent session token is not sent again", async () => {
  exchangeAnswer = async () => store9Tokens;
  storeAnswer = async () => {
    throw new AdminApiError(401, { error: "invalid_token" });
  };
  assert.equal((await openPage(sessionToken({ store_id: "store-9" }))).status, 403);
  assert.equal(exchanged.length, 1);
  assert.ok(logs.some((line) => line.includes("Reading store store-9") && line.includes("answered 401")));
});

test("kept tokens that still fail after a new exchange are a 403, with one new exchange only", async () => {
  exchangeAnswer = async () => ({ ...store9Tokens, store_id: "store-1" });
  storeAnswer = async () => {
    throw new AdminApiError(401, { error: "invalid_token" });
  };
  assert.equal((await openPage(sessionToken())).status, 403);
  assert.equal(exchanged.length, 1);
});

test("newer tokens another call saved while the page read are kept, not exchanged again", async () => {
  let calls = 0;
  storeAnswer = async () => {
    if (calls++ === 0) {
      // Another call replaced the store's tokens while this read ran.
      installs.save({ ...installs.get("store-1")!, refresh_token: "eo_rt_newer" });
      throw new AdminApiError(401, { error: "invalid_token" });
    }
    return { store: { name: "Nile" } };
  };
  exchangeAnswer = async () => ({ ...store9Tokens, store_id: "store-1" });
  const res = await openPage(sessionToken());
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<strong>Nile<\/strong>/);
  assert.equal(exchanged.length, 0);
  assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_newer");
});

test("kept tokens the Admin API refuses are dropped, and the page's session token gets new ones", async () => {
  let calls = 0;
  storeAnswer = async () => {
    if (calls++ === 0) throw new AdminApiError(401, { error: "invalid_token" });
    return { store: { name: "Nile" } };
  };
  exchangeAnswer = async () => ({ ...store9Tokens, store_id: "store-1", refresh_token: "eo_rt_new" });
  const res = await openPage(sessionToken());
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<strong>Nile<\/strong>/);
  assert.equal(exchanged.length, 1);
  assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_new");
});

test("another Admin API error keeps the tokens and shows the store id", async () => {
  storeAnswer = async () => {
    throw new AdminApiError(500, {});
  };
  const res = await openPage(sessionToken());
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<strong>store-1<\/strong>/);
  assert.equal(exchanged.length, 0);
  assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_1");
});

test("a valid token of a store the app is not installed on is a 403: the exchange is refused", async () => {
  const res = await openPage(sessionToken({ store_id: "store-9" }));
  assert.equal(res.status, 403);
  assert.match(await res.text(), /not installed on this store/);
  assert.equal(exchanged.length, 1);
  assert.equal(installs.get("store-9"), undefined);
});

test("an exchange that cannot be done now is a 502 page that says to try again", async () => {
  exchangeAnswer = async () => {
    throw new Error("connect ECONNREFUSED");
  };
  const res = await openPage(sessionToken({ store_id: "store-9" }));
  assert.equal(res.status, 502);
  const html = await res.text();
  assert.match(html, /again in a moment/);
  assert.doesNotMatch(html, /ECONNREFUSED/);
  assert.match(res.headers.get("content-security-policy")!, /frame-ancestors/);
});

test("when the kept tokens stopped working, the page's session token gets new ones", async () => {
  let calls = 0;
  storeAnswer = async () => {
    // As AdminApi does when the refresh token is refused: the install is gone.
    if (calls++ === 0) {
      installs.remove("store-1");
      throw new NotInstalledError("store-1");
    }
    return { store: { name: "Nile" } };
  };
  exchangeAnswer = async () => ({ ...store9Tokens, store_id: "store-1", refresh_token: "eo_rt_new" });
  const token = sessionToken();
  const res = await openPage(token);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<strong>Nile<\/strong>/);
  assert.deepEqual(exchanged, [token]);
  assert.equal(installs.get("store-1")?.refresh_token, "eo_rt_new");
});

test("the page is a 403 when the store's install is over: the new exchange is refused", async () => {
  storeAnswer = async () => {
    installs.remove("store-1");
    throw new NotInstalledError("store-1");
  };
  assert.equal((await openPage(sessionToken())).status, 403);
  assert.equal(exchanged.length, 1);
});

test("the page shows the store id when its name cannot be read", async () => {
  storeAnswer = async () => {
    throw new Error("timeout");
  };
  const res = await openPage(sessionToken());
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<strong>store-1<\/strong>/);
  assert.ok(logs.some((line) => line.includes("store-1") && line.includes("timeout")));
});

test("the default path is not the page when eo.app.json sets another", async () => {
  assert.equal((await fetch(`${base}/settings?${new URLSearchParams({ session_token: sessionToken() })}`)).status, 404);
});

test("an error on the page is a 500 that shows nothing of it", async () => {
  // A name that is not text breaks the page after the Admin API answered.
  storeAnswer = async () => ({ store: { name: 42 } });
  const res = await openPage(sessionToken());
  assert.equal(res.status, 500);
  const html = await res.text();
  assert.match(html, /Something went wrong/);
  assert.doesNotMatch(html, /TypeError|at \//);
  assert.match(res.headers.get("content-security-policy")!, /frame-ancestors/);
  assert.equal(logs.length, 1);
});

test("the page's script is served as JavaScript", async () => {
  const res = await fetch(`${base}/static/builder.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /javascript/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await fetch(`${base}/static/missing.js`)).status, 404);
  assert.equal((await fetch(`${base}/static/..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`${base}/static/`)).status, 404);
});

test("GET /api/settings gives the store's settings, the defaults at first", async () => {
  const res = await callApi("GET", sessionToken());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { settings: DEFAULT_SETTINGS });
});

test("POST /api/settings saves the store's settings", async () => {
  const body = JSON.stringify({ enabled: true, welcome_message: " Welcome! " });
  const res = await callApi("POST", sessionToken(), body);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { settings: { enabled: true, welcome_message: "Welcome!" } });
  assert.deepEqual(settings.get("store-1"), { enabled: true, welcome_message: "Welcome!" });

  const read = await callApi("GET", sessionToken());
  assert.deepEqual(await read.json(), { settings: { enabled: true, welcome_message: "Welcome!" } });
});

test("the API refuses a call without a valid token, and saves nothing", async () => {
  const body = JSON.stringify({ enabled: true, welcome_message: "x" });
  const now = Math.floor(Date.now() / 1000);
  const cases: [string | undefined, string][] = [
    [undefined, "session_token_missing"],
    [sessionToken({}, { secret: "eo_sec_other" }), "session_token_invalid"],
    [sessionToken({ aud: "eo_cid_other" }), "session_token_invalid"],
    [sessionToken({ iat: now - 120, exp: now - 60 }), "session_token_expired"],
  ];
  for (const [token, error] of cases) {
    for (const method of ["GET", "POST"]) {
      const res = await callApi(method, token, method === "POST" ? body : undefined);
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("www-authenticate"), 'Bearer error="invalid_token"');
      assert.equal(((await res.json()) as { error: string }).error, error);
    }
  }
  // The token in the address is the page's only: the API reads the header.
  const res = await fetch(`${base}/api/settings?${new URLSearchParams({ session_token: sessionToken() })}`);
  assert.equal(res.status, 401);
  assert.deepEqual(settings.get("store-1"), DEFAULT_SETTINGS);
});

test("the API refuses a store the app is not installed on", async () => {
  const res = await callApi("GET", sessionToken({ store_id: "store-9" }));
  assert.equal(res.status, 403);
  assert.equal(((await res.json()) as { error: string }).error, "not_installed");
});

test("the API gets the tokens of a store just installed from the App Store, or answers 502 when it cannot", async () => {
  exchangeAnswer = async () => {
    throw new Error("timeout");
  };
  const failed = await callApi("GET", sessionToken({ store_id: "store-9" }));
  assert.equal(failed.status, 502);
  assert.equal(((await failed.json()) as { error: string }).error, "install_failed");

  exchangeAnswer = async () => store9Tokens;
  const token = sessionToken({ store_id: "store-9" });
  const res = await callApi("GET", token);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { settings: DEFAULT_SETTINGS });
  assert.equal(exchanged.at(-1), token);
  assert.equal(installs.get("store-9")?.access_token, "eo_at_9");
});

test("the API refuses settings that are wrong, not JSON or too big", async () => {
  const wrong = await callApi("POST", sessionToken(), JSON.stringify({ enabled: "yes", welcome_message: "" }));
  assert.equal(wrong.status, 422);
  assert.equal(((await wrong.json()) as { error: string }).error, "validation_failed");

  const broken = await callApi("POST", sessionToken(), "{not json");
  assert.equal(broken.status, 400);
  assert.equal(((await broken.json()) as { error: string }).error, "bad_request");

  const big = await callApi("POST", sessionToken(), JSON.stringify({ enabled: true, welcome_message: "x".repeat(20_000) }));
  assert.equal(big.status, 413);

  const form = await fetch(`${base}/api/settings`, {
    method: "POST",
    headers: { Authorization: `Bearer ${sessionToken()}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "enabled=true",
  });
  assert.equal(form.status, 422);
  assert.deepEqual(settings.get("store-1"), DEFAULT_SETTINGS);
});

test("a failure of the server is a 500 that shows nothing of it", async () => {
  failSaving = true;
  const res = await callApi("POST", sessionToken(), JSON.stringify({ enabled: true, welcome_message: "x" }));
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.doesNotMatch(text, /secret|disk/);
  assert.equal(JSON.parse(text).error, "server_error");
  assert.ok(logs.some((line) => line.includes("disk full")));
});
