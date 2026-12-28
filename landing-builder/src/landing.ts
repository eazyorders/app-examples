import { Liquid } from "liquidjs";
import { SECTIONS, type Setting } from "./sections.js";

// A product's landing (features), as this app saves it. The page sends:
// - read_ids: the IDs of the sections it read, in order. Every write gives
//   each section a new ID, so they tell whether the landing changed since.
// - features: the landing to save, in order. Each section is either
//   {"keep": "<ID>"}, a section the product has, kept as it is, or a
//   section the builder makes: {"section": "<key>", "section_data": {...}},
//   its key in the catalog (sections.ts) and the merchant's values
//   (builderSection).
// - shows: where the store shows the landing, "under" or "single", only
//   when the merchant picked another place (showsOf). Left out, the
//   product's page settings stay.
// So the page never sends a template: the server takes it from the
// catalog, and keeps what the app does not build. It checks that the
// landing is the one the page read right before saving; the API has no
// conditional write, so a save made in the dashboard in that same instant
// can still be lost.

// The API's limits. See /api-reference/products/overview#landing-size.
export const MAX_LANDING_BYTES = 50 * 1024;
export const MAX_PRODUCT_WITH_LANDING_BYTES = 100 * 1024;

// This app's own limits on the merchant's values.
export const MAX_TEXT_LENGTH = 2000;
export const MAX_ITEMS = 50;
const MAX_URL_LENGTH = 2048;

// The type of a Liquid section. See
// /api-reference/products/overview#liquid-sections.
export const LIQUID_SECTION = "custom-landing-section";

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

// Where the store shows the landing, from two of the product's page
// settings (see /api-reference/products/overview#page-settings):
// - "single": is_single_page, the landing replaces the top of the page;
// - "under": show_landing_in_same_page, it shows under the usual page;
// - "none": neither, and the store does not show it.
export type Place = "under" | "single";
export type Shows = Place | "none";

export function isPlace(value: unknown): value is Place {
  return value === "under" || value === "single";
}

export function showsOf(product: Section): Shows {
  if (product.is_single_page === true) return "single";
  return product.show_landing_in_same_page === true ? "under" : "none";
}

// The page settings for a place: both sent, so the API never finds both
// true (422 excluded_with).
export function pageSettingsFor(place: Place): Section {
  return { is_single_page: place === "single", show_landing_in_same_page: place === "under" };
}

// The storefront's Liquid options: a template prints its values escaped,
// and reads no other file.
const liquid = new Liquid({ outputEscape: "escape", templates: {} });

// A section the builder makes, built from the catalog with the merchant's
// checked values, or what is wrong with it.
function builderSection(s: Section): Section | string {
  if (!onlyKeys(s, ["section", "section_data"])) return "it has fields the builder does not make.";
  if (typeof s.section !== "string" || !Object.hasOwn(SECTIONS, s.section)) return "it is not a section the builder makes.";
  const { template, section_schema } = SECTIONS[s.section];
  const section_data = checkValues(s.section_data, section_schema);
  if (typeof section_data === "string") return section_data;
  // As the storefront does: a template that does not parse shows nothing.
  try {
    liquid.parse(template);
  } catch {
    return "its template does not parse.";
  }
  return { type: LIQUID_SECTION, data: { section_customization: { template, section_data, section_schema } } };
}

// The values of a section, or of a list's item, rebuilt from its settings
// only, or what is wrong with them. A value left out is its default.
function checkValues(values: unknown, settings: Setting[]): Record<string, unknown> | string {
  if (!isObject(values) || !onlyKeys(values, settings.map((setting) => setting.name))) {
    return "it has values its settings do not have.";
  }
  const checked: Record<string, unknown> = {};
  for (const setting of settings) {
    const value = values[setting.name] ?? setting.default ?? (setting.type === "object_array" ? [] : "");
    const result = checkSetting(setting, value);
    if (typeof result === "string") return result;
    checked[setting.name] = result.value;
  }
  return checked;
}

// A setting's value, checked as its type, or what is wrong with it.
function checkSetting(setting: Setting, value: unknown): { value: unknown } | string {
  const name = `"${setting.description}"`;
  switch (setting.type) {
    case "string": {
      const checked = text(value, MAX_TEXT_LENGTH);
      return checked === undefined ? `${name} must be text of at most ${MAX_TEXT_LENGTH} characters.` : { value: checked };
    }
    case "color":
      return value === "" || isColor(value) ? { value } : `${name} must be a color such as #1A1814.`;
    case "image":
      return value === "" || isImageLink(value) ? { value } : `${name} needs an https link EasyOrders accepts.`;
    case "select":
      return setting.options?.some((option) => option.value === value) ? { value } : `${name} must be one of its options.`;
    case "object_array": {
      if (!Array.isArray(value) || value.length > MAX_ITEMS) return `${name} must be a list of at most ${MAX_ITEMS} items.`;
      const items: unknown[] = [];
      for (const item of value) {
        const checked = checkValues(item, setting.fields ?? []);
        if (typeof checked === "string") return `${name}: ${checked}`;
        items.push(checked);
      }
      return { value: items };
    }
  }
}

// A color as the dashboard's color picker takes it: #RGB, #RRGGBB,
// #RRGGBBAA, rgb() or rgba(). public/builder.js checks the same.
export function isColor(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$|^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i.test(value)
  );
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
