// A product's landing (features), as this app saves it. The page sends:
// - read_ids: the IDs of the sections it read, in order. Every write gives
//   each section a new ID, so they tell whether the landing changed since.
// - features: the landing to save, in order. Each section is either
//   {"keep": "<ID>"}, a section the product has, kept as it is, or a
//   section the builder makes, of plain text only (builderSection).
// - page_settings: where the store shows the landing, once the merchant
//   picked it (checkPageSettings). Left out, the page settings stay.
// So the app never writes HTML or CSS of its own, and keeps what it does
// not build. It checks that the landing is the one the page read right
// before saving; the API has no conditional write, so a save made in the
// dashboard in that same instant can still be lost.

// The API's limits. See /api-reference/products/overview#landing-size.
export const MAX_LANDING_BYTES = 50 * 1024;
export const MAX_PRODUCT_WITH_LANDING_BYTES = 100 * 1024;

// This app's own limits on the merchant's text.
export const MAX_HEADING_LENGTH = 200;
export const MAX_TEXT_LENGTH = 2000;
export const MAX_BUTTON_TEXT_LENGTH = 60;
export const MAX_ITEMS = 50;
const MAX_URL_LENGTH = 2048;

export const LANDING_CHANGED =
  "The landing changed since you opened it. Click Reload to get it, then make your changes again.";

// A section as the API reads and takes it.
export type Section = Record<string, unknown>;

export type LandingCheck =
  | { ok: true; features: Section[] }
  | { ok: false; changed: boolean; message: string };

export function checkLanding(body: unknown, current: Section[]): LandingCheck {
  if (!isObject(body)) return refuse("Send the landing as a JSON object.");
  const { read_ids: readIds, features: sent } = body;
  if (!Array.isArray(readIds) || !Array.isArray(sent)) return refuse('Send "read_ids" and "features" as lists.');

  // The landing as it is now, by ID. Another IDs list, or another order,
  // means it changed since the page read it.
  const currentIds = current.map((section) => section.id);
  if (readIds.length !== currentIds.length || readIds.some((id, i) => id !== currentIds[i])) {
    return { ok: false, changed: true, message: LANDING_CHANGED };
  }
  const byId = new Map(current.map((section) => [section.id, section]));

  const kept = new Set<unknown>();
  const features: Section[] = [];
  for (const [index, section] of sent.entries()) {
    if (!isObject(section)) return refuse(`Section ${index + 1} is not an object.`);
    if ("keep" in section) {
      const found = byId.get(section.keep);
      if (!found || kept.has(section.keep) || Object.keys(section).length !== 1) {
        return refuse(`Section ${index + 1} keeps a section the product does not have.`);
      }
      kept.add(section.keep);
      features.push(withoutId(found));
      continue;
    }
    const built = builderSection(section);
    if (typeof built === "string") return refuse(`Section ${index + 1}: ${built}`);
    features.push(built);
  }
  return { ok: true, features };
}

// Where the store shows the landing: two of the product's page settings.
// See /api-reference/products/overview#page-settings.
// - is_single_page: the landing replaces the top of the product's page;
// - show_landing_in_same_page: it shows under the usual product page.
// With both false, the store does not show it.
export interface PageSettings {
  is_single_page: boolean;
  show_landing_in_same_page: boolean;
}

export function pageSettingsOf(product: Section): PageSettings {
  return {
    is_single_page: product.is_single_page === true,
    show_landing_in_same_page: product.show_landing_in_same_page === true,
  };
}

export function samePageSettings(a: PageSettings, b: PageSettings): boolean {
  return a.is_single_page === b.is_single_page && a.show_landing_in_same_page === b.show_landing_in_same_page;
}

// The page settings the page sent: both fields, one of them true. The app
// sends both together, so the API never finds both true (422
// excluded_with).
export function checkPageSettings(value: unknown): PageSettings | undefined {
  if (!isObject(value) || !onlyKeys(value, ["is_single_page", "show_landing_in_same_page"])) return undefined;
  const { is_single_page: single, show_landing_in_same_page: under } = value;
  if (typeof single !== "boolean" || typeof under !== "boolean" || single === under) return undefined;
  return { is_single_page: single, show_landing_in_same_page: under };
}

// A section the builder makes, rebuilt from its checked fields only, or
// what is wrong with it.
function builderSection(s: Section): Section | string {
  switch (s.type) {
    case "simple": {
      if (!onlyKeys(s, ["type", "title", "title_align", "description", "image"])) return "it has fields the builder does not make.";
      const title = text(s.title, MAX_HEADING_LENGTH);
      const description = text(s.description, MAX_TEXT_LENGTH);
      if (title === undefined) return `the title must be text of at most ${MAX_HEADING_LENGTH} characters.`;
      if (description === undefined) return `the text must be at most ${MAX_TEXT_LENGTH} characters.`;
      if (s.title_align !== undefined && s.title_align !== "" && s.title_align !== "center") {
        return 'the title can only be aligned to "center", or not at all.';
      }
      const section: Section = { type: "simple", title, description };
      if (s.title_align === "center") section.title_align = "center";
      if (s.image !== undefined) {
        if (!isObject(s.image) || !onlyKeys(s.image, ["url", "is_full_width"])) return "the image has fields the builder does not make.";
        if (!isImageLink(s.image.url)) return "the image needs an https link EasyOrders accepts.";
        section.image = { url: s.image.url, is_full_width: s.image.is_full_width === true };
      }
      return section;
    }
    case "buy_button": {
      if (!onlyKeys(s, ["type", "buy_button"]) || !isObject(s.buy_button) || !onlyKeys(s.buy_button, ["text", "bg_color"])) {
        return "it has fields the builder does not make.";
      }
      const label = text(s.buy_button.text, MAX_BUTTON_TEXT_LENGTH);
      if (label === undefined) return `the button text must be at most ${MAX_BUTTON_TEXT_LENGTH} characters.`;
      const color = s.buy_button.bg_color;
      if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return "the button color must look like #111111.";
      return { type: "buy_button", buy_button: { text: label, bg_color: color } };
    }
    case "faq": {
      if (!onlyKeys(s, ["type", "title", "faqs"])) return "it has fields the builder does not make.";
      const title = text(s.title, MAX_HEADING_LENGTH);
      if (title === undefined) return `the heading must be at most ${MAX_HEADING_LENGTH} characters.`;
      const faqs = items(s.faqs, ["q", "a"]);
      if (typeof faqs === "string") return faqs;
      return { type: "faq", title, faqs };
    }
    case "social_reviews": {
      if (!onlyKeys(s, ["type", "title", "social_reviews"])) return "it has fields the builder does not make.";
      const title = text(s.title, MAX_HEADING_LENGTH);
      if (title === undefined) return `the heading must be at most ${MAX_HEADING_LENGTH} characters.`;
      const reviews = items(s.social_reviews, ["author_name", "review"]);
      if (typeof reviews === "string") return reviews;
      return { type: "social_reviews", title, social_reviews: reviews };
    }
  }
  return "its type is not one the builder makes.";
}

// A list of up to MAX_ITEMS objects of text fields, rebuilt.
function items(list: unknown, keys: string[]): Section[] | string {
  if (!Array.isArray(list) || list.length > MAX_ITEMS) return `send a list of at most ${MAX_ITEMS} items.`;
  const out: Section[] = [];
  for (const item of list) {
    if (!isObject(item) || !onlyKeys(item, keys)) return "an item has fields the builder does not make.";
    const copy: Section = {};
    for (const key of keys) {
      const value = text(item[key], MAX_TEXT_LENGTH);
      if (value === undefined) return `each item's text must be at most ${MAX_TEXT_LENGTH} characters.`;
      copy[key] = value;
    }
    out.push(copy);
  }
  return out;
}

// Text of at most max characters, with no NUL (the API refuses it).
// Left out is "".
function text(value: unknown, max: number): string | undefined {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > max || value.includes("\u0000")) return undefined;
  return value;
}

// An https link the API accepts for an image: at most 2048 bytes; no
// spaces, #, quotes, <, >, ` or \; nothing invisible; https with a host of
// plain ASCII and no user name; and "%" before the "?" only with two hex
// digits. public/builder.js checks the same (isImageLink).
export function isImageLink(value: unknown): value is string {
  if (typeof value !== "string" || Buffer.byteLength(value) > MAX_URL_LENGTH) return false;
  if (/[ #"'<>`\\]/.test(value) || [...value].some(isInvisible)) return false;
  const parts = /^https:\/\/([^/?]*)([^?]*)/i.exec(value);
  if (!parts) return false;
  const [, host, path] = parts;
  return /^(\[[0-9a-f:.]+\]|[\w.~!$&()*+,;=-]+)(:\d*)?$/i.test(host) && !/%(?![0-9a-f]{2})/i.test(path);
}

// What the API counts as invisible: control and format characters and line
// or paragraph separators (but the joiners and the tag letters emoji use),
// and the Hangul fillers.
function isInvisible(ch: string): boolean {
  if (/[\u200C\u200D\u{E0020}-\u{E007F}]/u.test(ch)) return false;
  return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u3164\uFFA0]/u.test(ch);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function withoutId(section: Section): Section {
  const copy = { ...section };
  delete copy.id;
  return copy;
}

function refuse(message: string): LandingCheck {
  return { ok: false, changed: false, message };
}

// A size as the API counts it: the JSON's bytes, with every number and flag
// counted as 0 and false.
export function jsonBytes(value: unknown): number {
  const json = JSON.stringify(value, (_key, v: unknown) =>
    typeof v === "number" ? 0 : typeof v === "boolean" ? false : v
  );
  return Buffer.byteLength(json);
}

// The product's size, as GET /products/{id}?join=options,variants,categories
// answers it, with its times as the API counts them. An estimate: the API's
// answer to the write is what counts.
export function productBytes(product: Section): number {
  return jsonBytes({
    ...product,
    created_at: "0001-01-01T00:00:00Z",
    updated_at: "0001-01-01T00:00:00Z",
    sale_end_date: null,
  });
}
