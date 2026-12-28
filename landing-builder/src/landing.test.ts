import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Liquid } from "liquidjs";
import { checkLanding, isPlace, jsonBytes, LANDING_CHANGED, LIQUID_SECTION, pageSettingsFor, showsOf, type Section } from "./landing.js";
import { sectionKeyOf, SECTIONS } from "./sections.js";

// A section made in the dashboard, as the API answers it.
const story = { id: "3b8d0f21-5c4e-4a2b-9d6f-7e8a9b0c1d22", type: "html", title: "Our story", html: "<p>Made in Cairo.</p>" };

// Checks one section the page sent, on a product with no landing.
const checkOne = (sent: object) => checkLanding({ read_ids: [], features: [sent] }, []);
const refusal = (message: string) => ({ ok: false, changed: false, message: `Section 1: ${message}` });

test("a kept section is taken from the product, without its ID", () => {
  const result = checkLanding({ read_ids: [story.id], features: [{ keep: story.id }] }, [story]);
  assert.deepEqual(result, { ok: true, features: [{ type: "html", title: "Our story", html: "<p>Made in Cairo.</p>" }] });
});

test("a builder section is built from the catalog, with the merchant's values", () => {
  const section_data = { ...SECTIONS.faq.section_data, title: "Questions" };
  const { template, section_schema } = SECTIONS.faq;
  assert.deepEqual(checkOne({ section: "faq", section_data }), {
    ok: true,
    features: [{ type: LIQUID_SECTION, data: { section_customization: { template, section_data, section_schema } } }],
  });
});

test("the page never sends a template, nor a section the catalog does not have", () => {
  assert.deepEqual(checkOne({ section: "faq", section_data: {}, template: "{{ x | raw }}" }), refusal("it has fields the builder does not make."));
  assert.deepEqual(checkOne({ section: "constructor", section_data: {} }), refusal("it is not a section the builder makes."));
  assert.deepEqual(checkOne({ type: "html", html: "<script>alert(1)</script>" }), refusal("it has fields the builder does not make."));
});

test("a value left out is its default; one the settings do not have is refused", () => {
  const result = checkOne({ section: "call_to_action", section_data: { title: "Last chance" } });
  assert.ok(result.ok);
  const data = result.features[0].data as { section_customization: Section };
  assert.deepEqual(data.section_customization.section_data, { ...SECTIONS.call_to_action.section_data, title: "Last chance" });
  assert.deepEqual(checkOne({ section: "faq", section_data: { script: "x" } }), refusal("it has values its settings do not have."));
});

test("each value is checked as its setting's type", () => {
  const hero = (values: object) => checkOne({ section: "hero", section_data: { ...SECTIONS.hero.section_data, ...values } });
  assert.deepEqual(hero({ bg_color: "red;background:url(x)" }), refusal('"Background" must be a color such as #1A1814.'));
  assert.ok(hero({ bg_color: "rgba(0, 0, 0, 0.5)", accent_color: "#ABC" }).ok);
  assert.ok(hero({ bg_color: "#FFF8F1E6", text_color: "#1a1814" }).ok); // as the dashboard's picker saves them
  assert.deepEqual(hero({ image: "http://cdn.example.com/a.jpg" }), refusal(`"Image (empty: the product's image)" needs an https link EasyOrders accepts.`));
  assert.deepEqual(hero({ title: "x".repeat(2001) }), refusal(`"Title (empty: the product's name)" must be text of at most 2000 characters.`));
  assert.deepEqual(hero({ notes: [{ text: "ok", extra: "no" }] }), refusal('"Notes under the button": it has values its settings do not have.'));
  assert.deepEqual(hero({ notes: Array(51).fill({ text: "" }) }), refusal('"Notes under the button" must be a list of at most 50 items.'));
  const features = checkOne({ section: "features", section_data: { items: [{ icon: "rocket", title: "", text: "" }] } });
  assert.deepEqual(features, refusal('"Features": "Icon" must be one of its options.'));
});

test("every template parses, and prints the product and the values escaped", async () => {
  const liquid = new Liquid({ outputEscape: "escape", templates: {} });
  const product = { id: "p-1", name: "<script>alert(1)</script>", price: 1200, sale_price: 899, thumb: "https://cdn.example.com/a.jpg" };
  const spaces = (html: string) => html.replace(/\s+/g, " ").trim();
  for (const [key, { template, section_data }] of Object.entries(SECTIONS)) {
    assert.equal(sectionKeyOf(template), key);
    assert.ok(!/^\s|\n\s/.test(template), `${key}: no line starts with a space, and none is blank`);
    assert.ok(!/\|\s*raw\b/.test(template), key);
    const context = { section_data, product, currency: "EGP", theme_data: {} };
    const html = await liquid.parseAndRender(template, context);
    assert.ok(!html.includes("<script>"), key);
    // The template saved renders as its file does, but for spaces.
    const file = readFileSync(new URL(`../sections/${key}.liquid`, import.meta.url), "utf8");
    assert.equal(spaces(html), spaces(await liquid.parseAndRender(file, context)), `${key}: renders as its file does`);
  }
  assert.equal(sectionKeyOf("{% comment %}landing-builder:nope{% endcomment %}"), undefined);
});

// app.css loads on every page of the store, checkout included, and in the dashboard's builders.
test("the sections' CSS is in assets/app.css, and each of its rules styles the app's own classes", () => {
  for (const [key, { template }] of Object.entries(SECTIONS)) {
    assert.ok(!/<style/i.test(template), `${key}: no <style> in the template`);
  }
  // Drop comments and @media wrappers, then take each rule's selectors.
  const css = readFileSync(new URL("../assets/app.css", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@media[^{]*\{/g, "");
  const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((rule) => rule[1].split(",").map((s) => s.trim()));
  assert.ok(selectors.length > 0);
  for (const selector of selectors) {
    assert.match(selector, /^\.lb-/, selector);
    // No sibling combinator: a rule never reaches the store's elements next to the app's.
    assert.doesNotMatch(selector, /[~+]/, selector);
  }
});

test("prices show with thousands separators, and their decimals", async () => {
  const liquid = new Liquid({ outputEscape: "escape", templates: {} });
  const shown = async (key: string, price: number, sale_price: number) => {
    const { template, section_data } = SECTIONS[key];
    const html = await liquid.parseAndRender(template, { section_data, product: { id: "p-1", name: "Cup", price, sale_price }, currency: "EGP", theme_data: {} });
    return html.replace(/\s+/g, " ");
  };
  for (const key of ["hero", "call_to_action"]) {
    assert.ok((await shown(key, 1200, 0)).includes("1,200 EGP"), key);
    assert.ok((await shown(key, 999, 0)).includes("999 EGP"), key);
    assert.ok((await shown(key, 0, 0)).includes("0 EGP"), key);
    const sale = await shown(key, 12000.5, 1450);
    assert.ok(sale.includes("1,450 EGP") && sale.includes("12,000.5 EGP"), key);
  }
});

// The store runs its own Buy button for `buy-now` on the product's page, and opens the quick view elsewhere.
// The name is in &quot;: the store gives buttons whose onclick holds 'buy-now' the merchant's Buy colors,
// and these buttons keep the colors chosen in the builder.
test("a buy button sends the store's buy-now event with the product's id", () => {
  for (const key of ["hero", "call_to_action"]) {
    const onclick = /onclick="([^"]*)"/.exec(SECTIONS[key].template)![1];
    assert.ok(!onclick.includes("{{"), `${key}: no value printed into onclick`);
    assert.equal(
      onclick,
      "this.dispatchEvent(new CustomEvent(&quot;buy-now&quot;,{bubbles:true,detail:{productId:this.dataset.productId}}))",
      key
    );
    assert.ok(SECTIONS[key].template.includes('data-product-id="{{ product.id }}"'), key);
  }
});

test("a landing that changed since the page read it is refused", () => {
  const added = { id: "4c9e1a32-6d5f-4b3c-8e7a-8f9b0c1d2e33", type: "faq", title: "New" };
  const result = checkLanding({ read_ids: [story.id], features: [{ keep: story.id }] }, [story, added]);
  assert.deepEqual(result, { ok: false, changed: true, message: LANDING_CHANGED });
});

test("numbers and flags count as 0 and false", () => {
  assert.equal(jsonBytes({ height: 12345, is_circle: true }), jsonBytes({ height: 0, is_circle: false }));
});

test("a place is under or single, and sets both page settings", () => {
  assert.equal(isPlace("under"), true);
  assert.equal(isPlace("none"), false);
  assert.deepEqual(pageSettingsFor("single"), { is_single_page: true, show_landing_in_same_page: false });
  assert.equal(showsOf({ is_single_page: false, show_landing_in_same_page: true }), "under");
  assert.equal(showsOf({ is_single_page: false, show_landing_in_same_page: false }), "none");
});
