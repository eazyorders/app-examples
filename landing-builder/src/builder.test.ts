import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

// A call the page made to its server, answered when the test says.
type Call = { path: string; body?: string; answer: (body: unknown) => void };

// Runs the page's script (public/builder.js) with a stand-in page: every
// element takes what it is given, keeps its listeners in on, and each call
// to the server waits in calls until the test answers it. run evaluates
// code in the script's scope.
function loadBuilder() {
  const element = (): Record<string, unknown> => ({
    on: {},
    addEventListener(this: { on: Record<string, () => void> }, type: string, listener: () => void) {
      this.on[type] = listener;
    },
    append() {},
    replaceChildren() {},
    setAttribute() {},
    dataset: {},
    style: {},
  });
  const elements = new Map<string, Record<string, unknown>>();
  const calls: Call[] = [];
  const context = vm.createContext({
    document: {
      getElementById: (id: string) => elements.get(id) ?? elements.set(id, element()).get(id),
      querySelectorAll: () => [],
      createElement: element,
    },
    location: { search: "" },
    fetch: (path: string, init?: { body?: string }) =>
      new Promise((resolve) => {
        calls.push({ path, body: init?.body, answer: (body) => resolve({ ok: true, json: async () => body }) });
      }),
    TextEncoder,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 0,
  });
  context.window = context;
  vm.runInContext(readFileSync(new URL("../public/builder.js", import.meta.url), "utf8"), context);
  const run = (code: string) => vm.runInContext(code, context);
  return { run, calls, elements };
}

// Lets the page's awaits run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A product's page settings, as the server answers them: the landing shows
// under the product page, or nowhere.
const under = { is_single_page: false, show_landing_in_same_page: true };
const neither = { is_single_page: false, show_landing_in_same_page: false };

const kindOf = (builder: ReturnType<typeof loadBuilder>, section: object) => {
  return builder.run(`rowOf(${JSON.stringify(section)}).kind`);
};

test("a centered title is a title row; a centered heading of questions or reviews is kept", () => {
  const builder = loadBuilder();
  assert.equal(kindOf(builder, { type: "simple", title: "Soft cotton", description: "", title_align: "center" }), "title");
  assert.equal(kindOf(builder, { type: "faq", title: "Questions", title_align: "center", faqs: [{ q: "Returns?", a: "14 days." }] }), "kept");
  assert.equal(kindOf(builder, { type: "faq", title: "Questions", faqs: [{ q: "Returns?", a: "14 days." }] }), "faq");
  assert.equal(kindOf(builder, { type: "social_reviews", title: "Reviews", title_align: "center", social_reviews: [{ author_name: "Mona", review: "Great." }] }), "kept");
});

test("an image link is one the API accepts, or the section is kept", () => {
  const builder = loadBuilder();
  const link = (url: string) => builder.run(`isImageLink(${JSON.stringify(url)})`);
  assert.equal(link("https://cdn.example.com/a.jpg"), true);
  for (const url of ["http://cdn.example.com/a.jpg", "https://cdn.example.com/a b.jpg", "https://cdn.example.com/a.jpg#top", "https://user@cdn.example.com/a.jpg", "https://exämple.com/a.jpg"]) {
    assert.equal(link(url), false, url);
  }
  assert.equal(kindOf(builder, { type: "simple", title: "", description: "", image: { url: "https://cdn.example.com/a b.jpg", is_full_width: true } }), "kept");
});

test("Save stays off while another product loads", async () => {
  const builder = loadBuilder();
  const landing = { features: [{ id: "s-1", type: "simple", title: "Soft cotton", description: "" }], product_bytes: 1000, page_settings: under };
  const save = builder.elements.get("save")!;

  builder.run(`openProduct("a")`);
  await settle();
  builder.calls.find((call) => call.path === "/api/products/a/landing")!.answer(landing);
  await settle();
  builder.run(`state.rows[0].text = "Softer cotton"; edited(state.rows[0]);`);
  assert.equal(save.disabled, false);

  builder.run(`openProduct("b")`); // the merchant picks another product, and edits on
  builder.run(`edited(state.rows[0]);`);
  assert.equal(save.disabled, true);
});

test("the too-large message counts what still stops the save", async () => {
  const builder = loadBuilder();
  builder.run(`openProduct("a")`);
  await settle();
  builder.calls.find((call) => call.path === "/api/products/a/landing")!.answer({ features: [], product_bytes: 1000, page_settings: under });
  await settle();

  // A landing that grew past 50 KB, its body past 50 KB too, but by less.
  builder.run(`add("description"); state.rows[0].text = "x".repeat(52 * 1024); edited(state.rows[0]);`);
  const landing = builder.run(`landingBytes(state.rows.map(toSection))`);
  const body = builder.run(`bodyBytes(state.rows.map(toSection))`);
  assert.ok(body > 50 * 1024 && landing > body);
  const expected = builder.run(`kbOver(${landing} - MAX_LANDING_BYTES)`);
  assert.equal(builder.elements.get("size-alert")!.textContent, `The landing is ${expected} KB too large to save. Shorten its text, or remove sections.`);
});

test("a product shown nowhere warns, and the place picked is saved with both page settings", async () => {
  const builder = loadBuilder();
  builder.run(`openProduct("a")`);
  await settle();
  builder.calls.find((call) => call.path === "/api/products/a/landing")!.answer({ features: [], product_bytes: 1000, page_settings: neither });
  await settle();

  const shows = builder.elements.get("shows")!;
  const save = builder.elements.get("save")!;
  assert.equal(shows.value, "");
  assert.equal(builder.elements.get("shows-warning")!.hidden, false);
  assert.equal(save.disabled, true);

  // The merchant picks the single page: a tip, and Save on.
  shows.value = "is_single_page";
  (shows.on as Record<string, () => void>).change();
  assert.equal(builder.elements.get("shows-warning")!.hidden, true);
  assert.equal(builder.elements.get("shows-tip")!.hidden, false);
  assert.equal(save.disabled, false);

  (save.on as Record<string, () => void>).click();
  await settle();
  const put = builder.calls.find((call) => call.body !== undefined)!;
  assert.deepEqual(JSON.parse(put.body!).page_settings, { is_single_page: true, show_landing_in_same_page: false });
  put.answer({ features: [], page_settings: { is_single_page: true, show_landing_in_same_page: false } });
  await settle();
  assert.equal(save.disabled, true);
  assert.equal(builder.elements.get("changes")!.textContent, "No changes to save");
});

test("a place refused after the landing saved says so, and Save stays on", async () => {
  const builder = loadBuilder();
  builder.run(`openProduct("a")`);
  await settle();
  builder.calls.find((call) => call.path === "/api/products/a/landing")!.answer({ features: [], product_bytes: 1000, page_settings: neither });
  await settle();

  const shows = builder.elements.get("shows")!;
  shows.value = "show_landing_in_same_page";
  (shows.on as Record<string, () => void>).change();
  (builder.elements.get("save")!.on as Record<string, () => void>).click();
  await settle();
  builder.calls.find((call) => call.body !== undefined)!.answer({ features: [], page_settings: neither, page_settings_error: "Too many changes at once. Try again in a moment." });
  await settle();
  assert.equal(builder.elements.get("status")!.textContent, "The landing is saved, but where it shows is not: Too many changes at once. Try again in a moment.");
  assert.equal(builder.elements.get("save")!.disabled, false);
});
