import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { AdminApiError, type AdminApi } from "./admin-api.js";
import { InstallStore } from "./installs.js";
import { SECTIONS } from "./sections.js";
import { createServer } from "./server.js";
import { SettingsStore } from "./settings.js";
import { sessionToken, tempFile, testConfig } from "./test-helpers.js";

const PRODUCT = "5d0e2b43-7e6f-4c4d-9f8b-9a0c1d2e3f44";
const story = { id: "3b8d0f21-5c4e-4a2b-9d6f-7e8a9b0c1d22", type: "html", title: "Our story", html: "<p>Made in Cairo.</p>" };

// The Admin API calls the routes made, and the product as the stand-in
// API keeps it.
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

test("a product's landing comes with where the store shows it", async () => {
  product.is_single_page = true;
  const res = await fetch(`${base}/api/products/${PRODUCT}/landing`, { headers: { Authorization: `Bearer ${sessionToken()}` } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).shows, "single");
});

test("a place sent is set after the landing, with both page settings", async () => {
  const res = await saveLanding({ ...kept, shows: "under" });
  assert.equal(res.status, 200);
  assert.deepEqual(
    calls.map(({ method, path }) => `${method} ${path}`),
    [`GET /products/${PRODUCT}/features`, `GET /products/${PRODUCT}`, `PUT /products/${PRODUCT}/features`, `PATCH /products/${PRODUCT}`]
  );
  assert.deepEqual(calls[3].body, { is_single_page: false, show_landing_in_same_page: true });
  const answer = await res.json();
  assert.equal(answer.shows, "under");
  assert.equal(answer.features.length, 1);
});

test("no place sent changes no page setting, and answers where the store shows the landing", async () => {
  product.is_single_page = true;
  const answer = await (await saveLanding(kept)).json();
  assert.equal(answer.shows, "single");
  assert.ok(calls.every((call) => call.method !== "PATCH"));
});

test("a place that is not under or single is refused, and nothing is saved", async () => {
  for (const shows of ["none", "is_single_page", true, null, { is_single_page: true }]) {
    const res = await saveLanding({ ...kept, shows });
    assert.equal(res.status, 422, JSON.stringify(shows));
    assert.equal((await res.json()).error, "invalid_place");
  }
  assert.deepEqual(calls, []);
});

test("a refused place still answers the saved landing, with why", async () => {
  refusePatch = true;
  const res = await saveLanding({ ...kept, shows: "under" });
  assert.equal(res.status, 200);
  const answer = await res.json();
  assert.equal(answer.features[0].id, "4c9e1a32-6d5f-4b3c-8e7a-8f9b0c1d2e33");
  assert.equal(answer.shows, "none");
  assert.equal(answer.shows_error, "Too many changes at once. Try again in a moment.");
});

test("a section the builder makes is saved as a Liquid section, its template from the catalog", async () => {
  const res = await saveLanding({ ...kept, features: [{ keep: story.id }, { section: "faq", section_data: SECTIONS.faq.section_data }] });
  assert.equal(res.status, 200);
  const put = calls.find((call) => call.method === "PUT")!;
  const [, built] = (put.body as { features: { type: string; data: { section_customization: { template: string } } }[] }).features;
  assert.equal(built.type, "custom-landing-section");
  assert.equal(built.data.section_customization.template, SECTIONS.faq.template);
});
