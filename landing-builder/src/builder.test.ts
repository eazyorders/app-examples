import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { SECTIONS } from "./sections.js";

// A call the page made to its server, answered when the test says.
type Call = { path: string; body?: string; answer: (body: unknown) => void };

// Runs the page's script (public/builder.js) with a stand-in page: every
// element takes what it is given, keeps its listeners in on, and each call
// to the server waits in calls until the test answers it. The page's data
// block holds the catalog, as the server writes it. run evaluates code in
// the script's scope.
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
  elements.set("sections", { ...element(), textContent: JSON.stringify(SECTIONS) });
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

// Runs the listener the page put on an element for an event.
const fire = (element: Record<string, unknown>, type: string) => (element.on as Record<string, () => void>)[type]();

const kindOf = (builder: ReturnType<typeof loadBuilder>, section: object) => {
  return builder.run(`rowOf(${JSON.stringify(section)}).kind`);
};

// A section the app made, as the API answers it, with the merchant's
// values from the dashboard.
const faqSection = (section_data: object) => ({
  id: "s-1",
  type: "custom-landing-section",
  data: { section_customization: { template: SECTIONS.faq.template, section_data, section_schema: SECTIONS.faq.section_schema } },
});

test("a section the app made is a section row, with the dashboard's values; any other is kept", () => {
  const builder = loadBuilder();
  const row = builder.run(`rowOf(${JSON.stringify(faqSection({ title: "Questions?", faqs: [{ q: "Returns?", a: "14 days." }] }))})`);
  assert.equal(row.kind, "section");
  assert.equal(row.key, "faq");
  // The values the dashboard saved, and a setting it has none for at its default.
  assert.deepEqual(JSON.parse(JSON.stringify(row.values)), { ...SECTIONS.faq.section_data, title: "Questions?", faqs: [{ q: "Returns?", a: "14 days." }] });
  // A list's item gets a field it has none for at its default, and a list that is not one is empty.
  const filled = builder.run(`rowOf(${JSON.stringify(faqSection({ faqs: [{ q: "Returns?" }] }))}).values.faqs`);
  assert.deepEqual(JSON.parse(JSON.stringify(filled)), [{ q: "Returns?", a: "" }]);
  assert.deepEqual(JSON.parse(JSON.stringify(builder.run(`rowOf(${JSON.stringify(faqSection({ faqs: "none" }))}).values.faqs`))), []);

  const other = { type: "custom-landing-section", data: { section_customization: { template: "<p>{{ section_data.text }}</p>", section_data: {} } } };
  assert.equal(kindOf(builder, other), "kept");
  assert.equal(kindOf(builder, { type: "faq", title: "Questions", faqs: [] }), "kept");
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
  const landing = { features: [faqSection(SECTIONS.faq.section_data)], product_bytes: 1000, shows: "under" };
  const save = builder.elements.get("save")!;

  builder.run(`openProduct("a")`);
  await settle();
  builder.calls.find((call) => call.path === "/api/products/a/landing")!.answer(landing);
  await settle();
  builder.run(`state.rows[0].values.title = "More questions"; edited(state.rows[0]);`);
  assert.equal(save.disabled, false);

  builder.run(`openProduct("b")`); // the merchant picks another product, and edits on
  builder.run(`edited(state.rows[0]);`);
  assert.equal(save.disabled, true);
});

test("the too-large message counts what still stops the save", async () => {
  const builder = loadBuilder();
  builder.run(`openProduct("a")`);
  await settle();
  builder.calls.find((call) => call.path === "/api/products/a/landing")!.answer({ features: [], product_bytes: 1000, shows: "under" });
  await settle();

  // A landing that grew past 50 KB, its body past 50 KB too, but by less.
  builder.run(`add("faq"); state.rows[0].values.title = "x".repeat(52 * 1024); edited(state.rows[0]);`);
  const landing = builder.run(`landingBytes(state.rows.map(toSection))`);
  const body = builder.run(`bodyBytes(state.rows.map(toSection))`);
  assert.ok(body > 50 * 1024 && landing > body);
  const expected = builder.run(`kbOver(${landing} - MAX_LANDING_BYTES)`);
  assert.equal(builder.elements.get("size-alert")!.textContent, `The landing is ${expected} KB too large to save. Shorten its text, or remove sections.`);
});

// Opens product "a", whose landing has no sections, with the store
// showing it where shows says.
async function openWith(shows: string) {
  const builder = loadBuilder();
  builder.run(`openProduct("a")`);
  await settle();
  builder.calls.find((call) => call.path === "/api/products/a/landing")!.answer({ features: [], product_bytes: 1000, shows });
  await settle();
  return builder;
}

// The body of the save the page sent.
const saved = (builder: ReturnType<typeof loadBuilder>) => builder.calls.find((call) => call.body !== undefined)!;

test("a product shown nowhere warns, and the place picked is saved", async () => {
  const builder = await openWith("none");
  const place = builder.elements.get("place")!;
  const save = builder.elements.get("save")!;
  assert.equal(place.value, "none");
  assert.equal(builder.elements.get("place-warning")!.hidden, false);
  assert.equal(save.disabled, true);

  // The merchant picks the single page: a tip, and Save on.
  place.value = "single";
  fire(place, "change");
  assert.equal(builder.elements.get("place-warning")!.hidden, true);
  assert.equal(builder.elements.get("place-tip")!.hidden, false);
  assert.equal(save.disabled, false);

  fire(save, "click");
  await settle();
  assert.equal(JSON.parse(saved(builder).body!).shows, "single");
  saved(builder).answer({ features: [], shows: "single" });
  await settle();
  assert.equal(save.disabled, true);
  assert.equal(builder.elements.get("changes")!.textContent, "No changes to save");
  assert.equal(builder.elements.get("status")!.textContent, "Saved. The store shows the landing as the product page.");
});

test("an untouched place is not sent, and follows where the store shows the landing", async () => {
  const builder = await openWith("under");
  builder.run(`add("faq")`);
  fire(builder.elements.get("save")!, "click");
  await settle();
  assert.equal("shows" in JSON.parse(saved(builder).body!), false);

  // Meanwhile, the merchant made it the single page in the dashboard.
  saved(builder).answer({ features: [], shows: "single" });
  await settle();
  assert.equal(builder.elements.get("place")!.value, "single");
  assert.equal(builder.elements.get("save")!.disabled, true);
  assert.equal(builder.elements.get("status")!.textContent, "Saved.");

  // The next change clears it.
  builder.run(`add("faq")`);
  assert.equal(builder.elements.get("status")!.textContent, "");
});

test("a place refused after the landing saved says so, and Save stays on", async () => {
  const builder = await openWith("none");
  const place = builder.elements.get("place")!;
  place.value = "under";
  fire(place, "change");
  fire(builder.elements.get("save")!, "click");
  await settle();
  saved(builder).answer({ features: [], shows: "none", shows_error: "Too many changes at once. Try again in a moment." });
  await settle();
  assert.equal(builder.elements.get("status")!.textContent, "The landing is saved, but where it shows is not: Too many changes at once. Try again in a moment.");
  assert.equal(place.value, "under");
  assert.equal(builder.elements.get("save")!.disabled, false);
});

test("the place is off while a product loads", async () => {
  const builder = await openWith("under");
  builder.run(`openProduct("b")`);
  assert.equal(builder.elements.get("place")!.disabled, true);
});

test("an added section sends its key and values, never a template", async () => {
  const builder = await openWith("under");
  builder.run(`add("hero"); state.rows[0].values.title = "Soft cotton"; edited(state.rows[0]);`);
  fire(builder.elements.get("save")!, "click");
  await settle();
  const [sent] = JSON.parse(saved(builder).body!).features;
  assert.deepEqual(sent, { section: "hero", section_data: { ...SECTIONS.hero.section_data, title: "Soft cotton" } });
});

test("a value the server would refuse stops the save, and says why", async () => {
  const builder = await openWith("under");
  builder.run(`add("hero"); state.rows[0].values.bg_color = "red"; edited(state.rows[0]);`);
  fire(builder.elements.get("save")!, "click");
  await settle();
  assert.equal(builder.calls.some((call) => call.body !== undefined), false);
  assert.equal(builder.elements.get("status")!.textContent, 'Section 1: "Background" must be a color such as #1A1814.');
});

test("a list item added and removed is saved with the section's values", async () => {
  const builder = await openWith("under");
  builder.run(`add("faq");`);
  // Keeps the buttons the page makes, by their label, to click them.
  builder.run(`
    var made = [];
    const makeButton = button;
    button = (label, onClick, attributes = {}) => {
      made.push({ name: label || attributes.accessibilityLabel, onClick });
      return makeButton(label, onClick, attributes);
    };
  `);
  const click = (name: string) => builder.run(`made = []; rowFields(state.rows[0], 0); made.find((b) => b.name === ${JSON.stringify(name)}).onClick();`);
  click("Add an item");
  builder.run(`state.rows[0].values.faqs[3].q = "Colors?"; state.rows[0].values.faqs[3].a = "Black and white.";`);
  click("Remove item 1");
  fire(builder.elements.get("save")!, "click");
  await settle();
  const [sent] = JSON.parse(saved(builder).body!).features;
  assert.deepEqual(sent.section_data.faqs, [...(SECTIONS.faq.section_data.faqs as object[]).slice(1), { q: "Colors?", a: "Black and white." }]);
});

test("colors the dashboard saved, in capitals or with alpha, are read back and saved again", async () => {
  const builder = loadBuilder();
  const values = { ...SECTIONS.faq.section_data, bg_color: "#F7F5F2CC", text_color: "#1A1814" };
  builder.run(`openProduct("a")`);
  await settle();
  builder.calls.find((call) => call.path === "/api/products/a/landing")!.answer({ features: [faqSection(values)], product_bytes: 1000, shows: "under" });
  await settle();
  builder.run(`state.rows[0].values.title = "More questions"; edited(state.rows[0]);`);
  fire(builder.elements.get("save")!, "click");
  await settle();
  const [sent] = JSON.parse(saved(builder).body!).features;
  assert.deepEqual(sent, { section: "faq", section_data: { ...values, title: "More questions" } });
  assert.equal(builder.elements.get("status")!.textContent, "");
});

test("a text area types in its text's own direction, once the kit drew it", async () => {
  const builder = loadBuilder();
  const textarea = { dir: "", setAttribute(name: string, value: string) { if (name === "dir") this.dir = value; } };
  builder.run(`window.customElements = { whenDefined: async () => {} };`);
  const area = builder.run(`field("eo-text-area", "Title", "اطلب الآن", () => {})`);
  area.updateComplete = Promise.resolve(true);
  area.shadowRoot = { querySelector: (selector: string) => (selector === "textarea" ? textarea : null) };
  await settle();
  assert.equal(textarea.dir, "auto");
});
