import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { AdminApiError, type AdminApi } from "./admin-api.js";
import { InstallStore } from "./installs.js";
import { createServer } from "./server.js";
import { SettingsStore } from "./settings.js";
import { sessionToken, tempFile, testConfig } from "./test-helpers.js";

const PRODUCT = "5d0e2b43-7e6f-4c4d-9f8b-9a0c1d2e3f44";
const story = { id: "3b8d0f21-5c4e-4a2b-9d6f-7e8a9b0c1d22", type: "html", title: "Our story", html: "<p>Made in Cairo.</p>" };

// The Admin API calls the routes made, and the product's page settings as
// the stand-in API keeps them.
type ApiCall = { method: string; path: string; body?: unknown };
let calls: ApiCall[];
let product: Record<string, unknown>;
let refusePatch: boolean;

const adminApi = {
  async get(_storeId: string, path: string) {
    calls.push({ method: "GET", path });
    if (path.endsWith("/features")) return { features: [story] };
    return { product };
  },
  async request(_storeId: string, method: string, path: string, body?: unknown) {
    calls.push({ method, path, body });
    if (method === "PUT") return { features: [{ ...story, id: "4c9e1a32-6d5f-4b3c-8e7a-8f9b0c1d2e33" }] };
    if (refusePatch) throw new AdminApiError(429, { error: { code: "too_many_requests" } });
    product = { ...product, ...(body as object) };
    return { product };
  },
} as unknown as AdminApi;

let base: string;
let close: () => void;

before(async () => {
  const installs = new InstallStore(tempFile("installs.json"));
  installs.save({
    store_id: "store-1",
    access_token: "eo_at_1",
    refresh_token: "eo_rt_1",
    access_token_expires_at: Date.now() + 3_600_000,
    scope: "read_store write_storefront write_products",
    installed_at: "2026-12-28T10:00:00Z",
  });
  const app = createServer({
    config: testConfig(),
    installs,
    settings: new SettingsStore(tempFile("settings.json")),
    adminApi,
    log: () => {},
  });
  const server = http.createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

after(() => close());

beforeEach(() => {
  calls = [];
  product = { id: PRODUCT, name: "Classic T-shirt", thumb: "", is_single_page: false, show_landing_in_same_page: false };
  refusePatch = false;
});

function saveLanding(body: unknown): Promise<Response> {
  return fetch(`${base}/api/products/${PRODUCT}/landing`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${sessionToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const kept = { read_ids: [story.id], features: [{ keep: story.id }] };
const underThePage = { is_single_page: false, show_landing_in_same_page: true };

test("a product's landing comes with its page settings", async () => {
  product.is_single_page = true;
  const res = await fetch(`${base}/api/products/${PRODUCT}/landing`, { headers: { Authorization: `Bearer ${sessionToken()}` } });
  assert.equal(res.status, 200);
  const answer = await res.json();
  assert.deepEqual(answer.page_settings, { is_single_page: true, show_landing_in_same_page: false });
});

test("a place the product does not have is set after the landing, with both page settings", async () => {
  const res = await saveLanding({ ...kept, page_settings: underThePage });
  assert.equal(res.status, 200);
  assert.deepEqual(
    calls.map(({ method, path }) => `${method} ${path}`),
    [`GET /products/${PRODUCT}/features`, `GET /products/${PRODUCT}`, `PUT /products/${PRODUCT}/features`, `PATCH /products/${PRODUCT}`]
  );
  assert.deepEqual(calls[3].body, underThePage);
  const answer = await res.json();
  assert.deepEqual(answer.page_settings, underThePage);
  assert.equal(answer.features.length, 1);
});

test("the place the product has already, or none sent, changes no page setting", async () => {
  product.show_landing_in_same_page = true;
  const same = await (await saveLanding({ ...kept, page_settings: underThePage })).json();
  assert.deepEqual(same.page_settings, underThePage);
  const none = await (await saveLanding(kept)).json();
  assert.equal(none.page_settings, undefined);
  assert.ok(calls.every((call) => call.method !== "PATCH"));
  assert.equal(calls.filter((call) => call.path === `/products/${PRODUCT}`).length, 1);
});

test("page settings that are not one place are refused, and nothing is saved", async () => {
  const wrong = [
    { is_single_page: true, show_landing_in_same_page: true },
    { is_single_page: false, show_landing_in_same_page: false },
    { is_single_page: "yes", show_landing_in_same_page: false },
    { is_single_page: true, show_landing_in_same_page: false, is_skip_cart: true },
    "is_single_page",
    null,
  ];
  for (const page_settings of wrong) {
    const res = await saveLanding({ ...kept, page_settings });
    assert.equal(res.status, 422, JSON.stringify(page_settings));
    assert.equal((await res.json()).error, "invalid_page_settings");
  }
  assert.deepEqual(calls, []);
});

test("a refused place still answers the saved landing, with why", async () => {
  refusePatch = true;
  const res = await saveLanding({ ...kept, page_settings: underThePage });
  assert.equal(res.status, 200);
  const answer = await res.json();
  assert.equal(answer.features[0].id, "4c9e1a32-6d5f-4b3c-8e7a-8f9b0c1d2e33");
  assert.deepEqual(answer.page_settings, { is_single_page: false, show_landing_in_same_page: false });
  assert.equal(answer.page_settings_error, "Too many changes at once. Try again in a moment.");
});
