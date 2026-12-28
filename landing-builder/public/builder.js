// The landing builder page's script (src/settings-page.ts serves the page).
// The merchant picks a product, builds its landing from the app's sections,
// sees the size left, and saves. Every call goes to the app's own server,
// with a session token: the server calls the Admin API.

// The API's limits, and this app's own (the same as src/landing.ts).
const MAX_LANDING_BYTES = 50 * 1024;
const MAX_PRODUCT_WITH_LANDING_BYTES = 100 * 1024;
const MAX_TEXT_LENGTH = 2000;
const MAX_ITEMS = 50;
const LIQUID_SECTION = "custom-landing-section";

// The sections the builder makes (src/sections.ts), by key: each one's
// name, settings (section_schema), a new section's values (section_data),
// and template, to count the landing's size. The page reads them from the
// data block the server puts in it.
const SECTIONS = JSON.parse(document.getElementById("sections").textContent);

const picker = document.getElementById("product");
const rowsList = document.getElementById("rows");
const addButtons = [...document.querySelectorAll("#add eo-button")];
const preview = document.getElementById("preview");
const sizeBar = document.getElementById("size-bar");
const sizeBadge = document.getElementById("size-badge");
const sizeText = document.getElementById("size-text");
const sizeAlert = document.getElementById("size-alert");
const changes = document.getElementById("changes");
const save = document.getElementById("save");
const reload = document.getElementById("reload");
const status = document.getElementById("status");
const placeSelect = document.getElementById("place");
const placeWarning = document.getElementById("place-warning");
const placeTip = document.getElementById("place-tip");

// The product open in the builder, or null before one is picked:
// - productId: the product's ID;
// - productBytes: the product's size, from the server;
// - readIds: the IDs of the sections read or saved last, in order. The
//   server refuses a save when the landing has others (it changed since);
// - rows: the builder's rows, one for each section of the landing, in order;
// - startBytes: the landing's size when it was read or saved: a landing
//   over its limit can still be saved when it does not grow;
// - changed: there is something to save;
// - tooLarge: the API would refuse the landing for its size;
// - shows: where the store shows the landing, from the server: "under"
//   the product page, "single" (as the product page), or "none";
// - place: where the select next to Save says, the same values. Another
//   place than shows is something to save.
let state = null;

// A product's landing is on its way: Save stays off until it is open.
let loading = false;

// A row is one section, as the builder edits it:
// { kind, source, dirty, open, key, values }
// - kind: "section" for a section the builder makes, or "kept" for any
//   other section, which the builder shows, moves and removes, but never
//   changes;
// - source: the section the API answered, or null for a new row;
// - dirty: the merchant changed its values since;
// - open: its settings show. A new row opens; a row the API answered
//   starts closed, as one line;
// - key and values: a "section" row's key in SECTIONS, and its values
//   (section_data), the merchant's changes in the dashboard included.

// The merchant's names of the section types a kept row can have.
const TYPE_NAMES = {
  simple: "Text and image",
  faq: "Questions",
  social_reviews: "Reviews",
  buy_button: "Buy button",
  advanced: "Rich text",
  html: "HTML",
  [LIQUID_SECTION]: "Liquid section",
};

function typeName(type) {
  return Object.hasOwn(TYPE_NAMES, type) ? TYPE_NAMES[type] : "Other";
}

// A link that is there and is not one the API accepts: the dashboard takes
// them, the API refuses them.
function badLink(url) {
  return typeof url === "string" && url !== "" && !isImageLink(url);
}

function hasBadLink(section) {
  return badLink(section.bg_image) || badLink(section.image?.url) || (section.social_reviews ?? []).some((review) => badLink(review.author_image));
}

// The key of a section the app made, from its template's first line (as
// sectionKeyOf in src/sections.ts), or undefined for any other section.
function sectionKeyOf(section) {
  const template = section.type === LIQUID_SECTION ? section.data?.section_customization?.template : undefined;
  const key = typeof template === "string" ? /^\{% comment %\}landing-builder:(\w+)\{% endcomment %\}/.exec(template)?.[1] : undefined;
  return key !== undefined && Object.hasOwn(SECTIONS, key) ? key : undefined;
}

// A copy of a value made of JSON.
function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

// A section's values for its settings: the ones saved, the merchant's
// changes in the dashboard included, and a new setting's default.
function valuesOf(key, saved) {
  return valuesFor(SECTIONS[key].section_schema, saved, SECTIONS[key].section_data);
}

// Values for settings, as the server fills them (checkValues in
// src/landing.ts): each one saved, else its default. A list's items get
// theirs from their fields, and a list that is not one is empty. Values
// the settings do not have are left out.
function valuesFor(settings, saved, defaults = {}) {
  const from = typeof saved === "object" && saved !== null ? saved : {};
  const values = {};
  for (const setting of settings) {
    const value = from[setting.name] ?? defaults[setting.name] ?? setting.default ?? (setting.type === "object_array" ? [] : "");
    values[setting.name] =
      setting.type === "object_array" ? (Array.isArray(value) ? value : []).map((item) => valuesFor(setting.fields, item)) : copy(value);
  }
  return values;
}

// A row for a section the API answered: a section the app made becomes a
// "section" row, any other section is kept as it is.
function rowOf(section) {
  const row = (kind, fields) => ({ kind, source: section, dirty: false, ...fields });
  if (hasBadLink(section)) return row("kept", { badLink: true });
  const key = sectionKeyOf(section);
  if (key === undefined) return row("kept", {});
  return row("section", { key, values: valuesOf(key, section.data.section_customization.section_data) });
}

function withoutId(section) {
  const { id, ...rest } = section;
  return rest;
}

// The section a row stands for, exactly as the server builds it
// (builderSection in src/landing.ts), for the size check. A row the
// merchant did not change is its section as it was.
function toSection(row) {
  if (!row.dirty && row.source) return withoutId(row.source);
  const { template, section_schema } = SECTIONS[row.key];
  return { type: LIQUID_SECTION, data: { section_customization: { template, section_data: row.values, section_schema } } };
}

// What the page sends for a row: a row the merchant did not change only
// names its section, which the server takes from the product; a changed
// one names its key and sends its values, never a template.
function toSent(row) {
  return !row.dirty && row.source ? { keep: row.source.id } : { section: row.key, section_data: row.values };
}

// What is wrong with a row's values, in the server's words (checkSetting
// in src/landing.ts), or "" when nothing is.
function problemOf(settings, values) {
  for (const setting of settings) {
    const value = values[setting.name];
    const name = `"${setting.description}"`;
    if (setting.type === "string" && !(typeof value === "string" && value.length <= MAX_TEXT_LENGTH && !value.includes("\u0000"))) {
      return `${name} must be text of at most ${MAX_TEXT_LENGTH} characters.`;
    }
    if (setting.type === "color" && value !== "" && !isColor(value)) return `${name} must be a color such as #1A1814.`;
    if (setting.type === "image" && value !== "" && !isImageLink(value)) return `${name} needs an https link EasyOrders accepts.`;
    if (setting.type === "select" && !setting.options.some((option) => option.value === value)) return `${name} must be one of its options.`;
    if (setting.type === "object_array") {
      if (!Array.isArray(value) || value.length > MAX_ITEMS) return `${name} must be a list of at most ${MAX_ITEMS} items.`;
      for (const item of value) {
        const problem = problemOf(setting.fields, item);
        if (problem) return `${name}: ${problem}`;
      }
    }
  }
  return "";
}

// A color as the dashboard's color picker takes it, as src/landing.ts
// checks it (isColor).
function isColor(value) {
  return typeof value === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$|^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i.test(value);
}

// A section as the API shows it, every field included: the shape the API
// counts the landing's size in.
const EMPTY_SECTION = {
  id: "00000000-0000-0000-0000-000000000000",
  type: "simple",
  title: "",
  description: "",
  list: [],
  title_align: "",
  description_align: "",
  title_color: "",
  description_color: "",
  reversed: false,
  vertical: false,
  bg_color: "",
  txt_color: "",
  bg_image: "",
  yt_videos: [],
  advanced_text: "",
  html: "",
  custom_css: "",
  counter_hours: 0,
  data: null,
  image: null,
  buy_button: null,
  faqs: [],
  social_reviews: [],
};
const EMPTY_IMAGE = { url: "", bg_color: "", is_circle: false, border_radius: 0, is_full_width: false, height: 0 };

function asShown(section) {
  return {
    ...EMPTY_SECTION,
    ...section,
    id: EMPTY_SECTION.id,
    type: section.type || "simple",
    image: section.image ? { ...EMPTY_IMAGE, ...section.image } : null,
    buy_button: section.buy_button ? { text: "", bg_color: "", ...section.buy_button } : null,
    faqs: (section.faqs ?? []).map((faq) => ({ q: "", a: "", ...faq })),
    social_reviews: (section.social_reviews ?? []).map((review) => ({
      author_name: "",
      author_image: "",
      review: "",
      ...review,
      type: review.type || "facebook",
    })),
  };
}

const utf8 = new TextEncoder();

// The landing's size as the API counts it: its JSON's bytes, every number
// and flag counted as 0 and false. An estimate: the API decides.
function landingBytes(sections) {
  const json = JSON.stringify(sections.map(asShown), (_key, value) =>
    typeof value === "number" ? 0 : typeof value === "boolean" ? false : value
  );
  return utf8.encode(json).length;
}

// The size of the body the server sends the API, which is limited too.
function bodyBytes(sections) {
  return utf8.encode(JSON.stringify({ features: sections })).length;
}

function kb(bytes) {
  return (bytes / 1024).toFixed(1);
}

// Bytes over a limit, in KB, rounded up to one decimal: never "0.0".
function kbOver(bytes) {
  return (Math.ceil(bytes / 102.4) / 10).toFixed(1);
}

async function sessionToken() {
  const ui = window.eoUi;
  if (ui && typeof ui.sessionToken === "function") {
    try {
      return await ui.sessionToken();
    } catch {
      throw new Error("No session token. Open the app again from your store's dashboard.");
    }
  }
  return new URLSearchParams(location.search).get("session_token") ?? "";
}

// Calls the app's server. A refusal throws its message, with its code.
async function callServer(method, path, body) {
  const headers = { Authorization: `Bearer ${await sessionToken()}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(answer.message || `The app's server answered ${response.status}. Try again in a moment.`);
    error.code = answer.error;
    throw error;
  }
  return answer;
}

function say(text) {
  status.textContent = text;
  savedShown = false;
}

// The status line says a save went through until the next change.
let savedShown = false;

const PLACE_NAMES = { under: "under the product page", single: "as the product page" };

function saySaved(shows, placeSet) {
  say(placeSet && Object.hasOwn(PLACE_NAMES, shows) ? `Saved. The store shows the landing ${PLACE_NAMES[shows]}.` : "Saved.");
  savedShown = true;
}

function clearSaved() {
  if (savedShown) say("");
}

function toast(message, tone) {
  const ui = window.eoUi;
  if (ui && typeof ui.toast === "function") ui.toast(message, { tone });
  else say(message);
}

// An element with attributes, and children: elements or text. Text is
// always put in as text, never as HTML.
function el(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === true) element.setAttribute(name, "");
    else if (value !== false && value !== undefined) element.setAttribute(name, String(value));
  }
  element.append(...children);
  return element;
}

function button(label, onClick, attributes = {}) {
  const element = el("eo-button", attributes, label);
  element.addEventListener("click", onClick);
  return element;
}

// A small button with an icon only. Its label is for screen readers.
function iconButton(icon, label, onClick, attributes = {}) {
  return button("", onClick, { variant: "tertiary", icon, accessibilityLabel: label, ...attributes });
}

// A field that writes its value into the row as the merchant types. A text
// area grows with its text. children: a select's options.
function field(tag, label, value, onInput, attributes = {}, children = []) {
  const element = el(tag, { label, ...attributes }, ...children);
  element.value = value;
  const write = () => onInput(element.value);
  element.addEventListener("input", write);
  element.addEventListener("change", write); // a color field writes its color one way on change
  if (tag === "eo-text-area") {
    const grow = () => (element.rows = linesOf(element.value, attributes.rows ?? 2));
    grow();
    element.addEventListener("input", grow);
    typesInItsDirection(element);
  }
  return element;
}

// The page is left to right (its body's dir), whatever the dashboard's
// language. The merchant's text reads in its own direction, Arabic right to
// left: dir="auto" on the text area's own textarea, once the kit drew it
// (the kit's fields have no option for it).
function typesInItsDirection(element) {
  if (!window.customElements) return;
  window.customElements
    .whenDefined(element.localName)
    .then(() => element.updateComplete)
    .then(() => element.shadowRoot?.querySelector("textarea")?.setAttribute("dir", "auto"));
}

const CHARS_PER_LINE = 80;
const MAX_LINES = 12;

// The lines a text area shows for a text, from min up to MAX_LINES. An
// estimate: it counts CHARS_PER_LINE characters to a line.
function linesOf(text, min) {
  const lines = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(Array.from(line).length / CHARS_PER_LINE)), 0);
  return Math.min(MAX_LINES, Math.max(min, lines));
}

// A text on one line, cut to max characters.
function short(text, max = 60) {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : chars.join("");
}

// An https link the API accepts for an image, as src/landing.ts checks it
// (isImageLink): at most 2048 bytes; no spaces, #, quotes, <, >, ` or \;
// nothing invisible; https with a host of plain ASCII and no user name; and
// "%" before the "?" only with two hex digits.
function isImageLink(url) {
  if (typeof url !== "string" || utf8.encode(url).length > 2048) return false;
  if (/[ #"'<>`\\]/.test(url) || [...url].some(isInvisible)) return false;
  const parts = /^https:\/\/([^/?]*)([^?]*)/i.exec(url);
  if (!parts) return false;
  const [, host, path] = parts;
  return /^(\[[0-9a-f:.]+\]|[\w.~!$&()*+,;=-]+)(:\d*)?$/i.test(host) && !/%(?![0-9a-f]{2})/i.test(path);
}

// What the API counts as invisible: control and format characters and line
// or paragraph separators (but the joiners and the tag letters emoji use),
// and the Hangul fillers.
function isInvisible(ch) {
  if (/[\u200C\u200D\u{E0020}-\u{E007F}]/u.test(ch)) return false;
  return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u3164\uFFA0]/u.test(ch);
}

function edited(row) {
  row.dirty = true;
  state.changed = true;
  clearSaved();
  update();
}

function restructured() {
  state.changed = true;
  clearSaved();
  render();
}

// A row: its header, to open or close it, move it and remove it, and while
// it is open, its fields. A closed row shows one line of what it holds.
// Each button of a row's header names its row and what it does
// (data-row, data-action), so render() can give it the focus back.
function rowEditor(row, index) {
  const focusKey = (action) => ({ "data-row": index, "data-action": action });
  const name = row.kind === "section" ? SECTIONS[row.key].name : "Kept as it is";
  const toggle = button(name, () => {
    row.open = !row.open;
    refocus = { row: index, action: "toggle" };
    render();
  }, { variant: "tertiary", icon: row.open ? "chevron-down" : "chevron-right", ...focusKey("toggle") });
  const label = el("eo-stack", { direction: "inline", gap: "small", alignItems: "center" }, toggle);
  if (row.badLink) label.append(el("eo-badge", { tone: "critical" }, "Image link refused"));
  if (!row.open) label.append(el("eo-text", { color: "subdued" }, summaryOf(row)));

  const actions = el(
    "eo-stack",
    { direction: "inline", gap: "none" },
    iconButton("arrow-up-01", "Move up", () => move(index, -1), { disabled: index === 0, ...focusKey("up") }),
    iconButton("arrow-down-01", "Move down", () => move(index, 1), { disabled: index === state.rows.length - 1, ...focusKey("down") }),
    iconButton("delete-02", "Remove", () => remove(index), { tone: "critical", ...focusKey("remove") })
  );
  const header = el("eo-stack", { direction: "inline", gap: "small", justifyContent: "space-between", alignItems: "center" }, label, actions);
  const fields = row.open ? rowFields(row, index) : [];
  return el("eo-box", { padding: "small", border: "base", borderRadius: "base" }, el("eo-stack", { gap: "small" }, header, ...fields));
}

// One line of what a closed row holds: its title, or its first text.
function summaryOf(row) {
  if (row.kind === "section") {
    const texts = SECTIONS[row.key].section_schema.filter((setting) => setting.type === "string").map((setting) => row.values[setting.name]);
    return short(row.values.title || texts.find((text) => text !== "") || "");
  }
  const title = row.source.title ? `: ${row.source.title}` : "";
  return short(`${typeName(row.source.type)}${title}`);
}

function rowFields(row, index) {
  if (row.kind === "section") return settingFields(SECTIONS[row.key].section_schema, row.values, row, index);
  const title = row.source.title ? `: ${row.source.title}` : "";
  const fields = [el("eo-paragraph", { color: "subdued" }, `${typeName(row.source.type)} section${title}. The builder keeps it as it is: change it in the dashboard's landing builder.`)];
  if (row.badLink) {
    fields.push(el("eo-paragraph", { tone: "critical" }, "Its image link is not an https link EasyOrders accepts, so EasyOrders will refuse the landing. Fix it in the dashboard, or remove the section."));
  }
  return fields;
}

// A form for settings (a section's, or a list item's), generated from them:
// each field writes its value into values as the merchant types.
function settingFields(settings, values, row, index) {
  return settings.map((setting) => {
    const set = (value) => {
      values[setting.name] = value;
      edited(row);
    };
    switch (setting.type) {
      case "string":
        return field("eo-text-area", setting.description, values[setting.name], set, { rows: 1, maxLength: MAX_TEXT_LENGTH });
      case "color":
        return field("eo-color-field", setting.description, values[setting.name], set);
      case "image":
        return field("eo-url-field", setting.description, values[setting.name], (value) => set(value.trim()), { details: "The picture's https link." });
      case "select": {
        const options = setting.options.map(({ label, value }) => el("eo-option", { value }, label));
        return field("eo-select", setting.description, values[setting.name], set, {}, options);
      }
      case "object_array":
        if (!Array.isArray(values[setting.name])) values[setting.name] = []; // not a list: empty, as valuesOf makes it
        return listFields(setting, values[setting.name], row, index);
    }
    throw new Error(`Unknown setting type: ${setting.type}`);
  });
}

// A list's items, each in a box of its own with its Remove button, and a
// button to add one.
function listFields(setting, items, row, index) {
  const action = `add-${setting.name}`;
  const restructure = () => {
    row.dirty = true;
    refocus = { row: index, action };
    restructured();
  };
  const boxes = items.map((item, i) => {
    const removeItem = iconButton("delete-02", `Remove item ${i + 1}`, () => {
      items.splice(i, 1);
      restructure();
    }, { tone: "critical" });
    const name = el("eo-stack", { direction: "inline", gap: "small-200", alignItems: "center" }, el("eo-text", { type: "strong" }, `Item ${i + 1}`), removeItem);
    return el("eo-box", { padding: "small", background: "subdued", borderRadius: "base" }, el("eo-stack", { gap: "small" }, name, ...settingFields(setting.fields, item, row, index)));
  });
  const addItem = button("Add an item", () => {
    items.push(Object.fromEntries(setting.fields.map((field) => [field.name, field.default ?? ""])));
    restructure();
  }, { icon: "plus-sign", disabled: items.length >= MAX_ITEMS, "data-row": index, "data-action": action });
  return el(
    "eo-stack",
    { gap: "small" },
    el("eo-text", { type: "strong" }, setting.description),
    ...boxes,
    el("eo-stack", { direction: "inline" }, addItem) // keeps the button at its own width
  );
}

// The focus goes to the new row.
function add(key) {
  state.rows.push({ kind: "section", key, values: copy(SECTIONS[key].section_data), source: null, dirty: true, open: true });
  refocus = { row: state.rows.length - 1, action: "toggle" };
  restructured();
}

// The focus follows the row moved: on the same arrow, or on the other one
// once the row reaches the first or the last place.
function move(index, by) {
  const [row] = state.rows.splice(index, 1);
  const to = index + by;
  state.rows.splice(to, 0, row);
  const last = state.rows.length - 1;
  const action = to === 0 ? "down" : to === last ? "up" : by < 0 ? "up" : "down";
  refocus = { row: to, action };
  restructured();
}

// The focus goes to the row that takes its place.
function remove(index) {
  state.rows.splice(index, 1);
  if (state.rows.length > 0) refocus = { row: Math.min(index, state.rows.length - 1), action: "toggle" };
  restructured();
}

// The order of the sections, each as a card with its name and its title.
// The storefront draws them, with the product: open the product in the
// store to see them.
function previewOf(row) {
  if (row.kind === "section") return placeholder(SECTIONS[row.key].name, summaryOf(row) || "No text yet.");
  return placeholder(`${typeName(row.source.type)} section`, row.source.title || "Kept as it is.");
}

// A gray card in the preview for what the builder does not draw.
function placeholder(name, text) {
  return el(
    "eo-box",
    { padding: "base", background: "subdued", border: "base", borderStyle: "dashed", borderRadius: "base" },
    el("eo-stack", { gap: "small-200" }, el("eo-text", { type: "strong" }, name), el("eo-text", { color: "subdued" }, text))
  );
}

// The row button to focus after the next render(), { row, action }.
let refocus = null;

// Draws the rows again: after they are added, moved, removed, opened or
// closed.
function render() {
  rowsList.replaceChildren(...state.rows.map(rowEditor));
  rowsList.hidden = state.rows.length === 0;
  if (refocus) {
    // Once the kit has drawn the new buttons.
    requestAnimationFrame(() => {
      if (!refocus) return;
      rowsList.querySelector(`[data-row="${refocus.row}"][data-action="${refocus.action}"]`)?.focus();
      refocus = null;
    });
  }
  update();
}

// The notes under the bar: the store does not show the landing while it
// has no place, and as the product page it sells best with the cart
// skipped.
function notePlace() {
  placeWarning.hidden = state.place !== "none";
  placeTip.hidden = state.place !== "single";
}

// The preview, the size and the Save button: after every change.
function update() {
  preview.replaceChildren(...state.rows.map(previewOf));
  if (state.rows.length === 0) preview.append(el("eo-paragraph", { color: "subdued" }, "No sections: saving removes the landing."));

  const sections = state.rows.map(toSection);
  const landing = landingBytes(sections);
  const body = bodyBytes(sections);
  const total = state.productBytes + landing;
  const left = Math.min(MAX_LANDING_BYTES - landing, MAX_PRODUCT_WITH_LANDING_BYTES - total, MAX_LANDING_BYTES - body);
  sizeBar.value = Math.max(landing / MAX_LANDING_BYTES, total / MAX_PRODUCT_WITH_LANDING_BYTES);
  sizeText.textContent =
    (left >= 0 ? `${kb(left)} KB left. ` : `${kbOver(-left)} KB over the limit. `) +
    `Landing ${kb(landing)} of 50 KB; product and landing ${kb(total)} of 100 KB.`;

  // The body is always limited. The landing's limits refuse it only when it grows.
  state.tooLarge = body > MAX_LANDING_BYTES || (left < 0 && landing > state.startBytes);
  const unsaved = state.changed || state.place !== state.shows;
  save.disabled = loading || !unsaved || state.tooLarge;
  changes.textContent = unsaved ? "Unsaved changes" : "No changes to save";
  notePlace();

  // Over a limit: a badge on the size, and a message next to Save.
  const over = left < 0;
  sizeBadge.hidden = !over;
  sizeAlert.hidden = !over;
  if (over) {
    // What stops the save: the body over 50 KB, and what the landing grew
    // past its limits. The larger one is what to cut.
    const landingLeft = Math.min(MAX_LANDING_BYTES - landing, MAX_PRODUCT_WITH_LANDING_BYTES - total);
    const tooMuch = Math.max(
      body > MAX_LANDING_BYTES ? body - MAX_LANDING_BYTES : 0,
      landingLeft < 0 && landing > state.startBytes ? Math.min(-landingLeft, landing - state.startBytes) : 0
    );
    sizeBadge.tone = sizeAlert.tone = state.tooLarge ? "critical" : "warning";
    sizeBadge.textContent = state.tooLarge ? "Too large" : "Over the limit";
    sizeAlert.textContent = state.tooLarge
      ? `The landing is ${kbOver(tooMuch)} KB too large to save. Shorten its text, or remove sections.`
      : `The landing is ${kbOver(-left)} KB over the limit. You can save it as long as it does not grow.`;
  }
}

// Shows a landing the server sent: on opening a product, and after a save.
function show(features) {
  state.rows = features.map(rowOf);
  state.readIds = features.map((section) => section.id);
  state.startBytes = landingBytes(features);
  state.changed = false;
  render();
}

let openRun = 0;

// Opens a product's landing. Only the newest pick counts; when it fails,
// the picker goes back to the product open before.
async function openProduct(productId) {
  const run = ++openRun;
  loading = true;
  save.disabled = true;
  reload.disabled = true;
  placeSelect.disabled = true;
  say("Loading the landing…");
  try {
    const answer = await callServer("GET", `/api/products/${encodeURIComponent(productId)}/landing`);
    if (run !== openRun) return;
    loading = false;
    state = {
      productId,
      productBytes: answer.product_bytes,
      readIds: [],
      rows: [],
      startBytes: 0,
      changed: false,
      tooLarge: false,
      shows: answer.shows,
      place: answer.shows,
    };
    placeSelect.placeholder = "Not shown";
    placeSelect.value = state.place; // "none" selects no option: the placeholder shows
    show(answer.features);
    picker.value = productId;
    for (const addButton of addButtons) addButton.disabled = false;
    reload.disabled = false;
    placeSelect.disabled = false;
    say("");
  } catch (err) {
    if (run !== openRun) return;
    loading = false;
    say(err.message);
    picker.value = state ? state.productId : "";
    reload.disabled = !state;
    placeSelect.disabled = !state;
    if (state) update();
  }
}

let searchRun = 0;
let searchTimer;

async function searchProducts(text) {
  const run = ++searchRun;
  picker.loading = true;
  try {
    const { products } = await callServer("GET", "/api/products?" + new URLSearchParams({ search: text }));
    if (run !== searchRun) return; // a newer search is on the way
    picker.replaceChildren(...products.map((product) => el("eo-option", { value: product.id }, product.name)));
  } catch (err) {
    say(err.message);
  } finally {
    if (run === searchRun) picker.loading = false;
  }
}

picker.filter = "none";
picker.addEventListener("querychange", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => searchProducts(picker.query), 300);
});
picker.addEventListener("change", () => {
  if (picker.value) openProduct(picker.value);
});

placeSelect.addEventListener("change", () => {
  if (!state) return;
  state.place = placeSelect.value;
  clearSaved();
  update();
});

// Reads the landing again, dropping what was not saved.
reload.addEventListener("click", () => {
  if (state) openProduct(state.productId);
});

for (const addButton of addButtons) {
  addButton.addEventListener("click", () => add(addButton.dataset.section));
}

save.addEventListener("click", async () => {
  // Defensive: the button already ignores clicks while off.
  if (!state || loading || save.disabled) return;
  const badRow = state.rows.findIndex((row) => row.badLink);
  if (badRow !== -1) {
    say(`Section ${badRow + 1} has an image link that is not an https link EasyOrders accepts. Fix it in the dashboard's landing builder, or remove the section.`);
    return;
  }
  // A changed section's values, checked as the server checks them.
  for (const [index, row] of state.rows.entries()) {
    const problem = row.dirty ? problemOf(SECTIONS[row.key].section_schema, row.values) : "";
    if (problem) {
      say(`Section ${index + 1}: ${problem}`);
      return;
    }
  }
  setSaving(true);
  say("");
  try {
    const body = { read_ids: state.readIds, features: state.rows.map(toSent) };
    // The place, only when the merchant picked another one: an untouched
    // select never undoes a change made in the dashboard since.
    const placePicked = state.place !== state.shows;
    if (placePicked) body.shows = state.place;
    const answer = await callServer("PUT", `/api/products/${encodeURIComponent(state.productId)}/landing`, body);
    toast("Landing saved", "success");
    // Where the store shows it now. An untouched select follows it; a place
    // the API refused stays picked, and Save on, to try it again.
    state.shows = answer.shows;
    if (!placePicked) {
      state.place = answer.shows;
      placeSelect.value = answer.shows;
    }
    show(answer.features); // the landing as saved, with new section IDs
    if (answer.shows_error) say(`The landing is saved, but where it shows is not: ${answer.shows_error}`);
    else saySaved(answer.shows, placePicked);
  } catch (err) {
    say(err.message);
    if (err.code === "features_too_large" || err.code === "product_with_features_too_large") toast(err.message, "critical");
  } finally {
    setSaving(false);
  }
});

// While a save is on the way, nothing can change: not the rows, the
// product or a reload.
function setSaving(saving) {
  save.loading = saving;
  rowsList.inert = saving;
  picker.disabled = saving;
  reload.disabled = saving;
  placeSelect.disabled = saving;
  for (const addButton of addButtons) addButton.disabled = saving;
}

searchProducts("");
