// The landing builder page's script (src/settings-page.ts serves the page).
// The merchant picks a product, builds its landing, sees a preview and the
// size left, and saves. Every call goes to the app's own server, with a
// session token: the server calls the Admin API.

// The API's limits, and this app's own (the same as src/landing.ts).
const MAX_LANDING_BYTES = 50 * 1024;
const MAX_PRODUCT_WITH_LANDING_BYTES = 100 * 1024;
const MAX_HEADING_LENGTH = 200;
const MAX_TEXT_LENGTH = 2000;
const MAX_BUTTON_TEXT_LENGTH = 60;
const MAX_ITEMS = 50;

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
const shows = document.getElementById("shows");
const showsWarning = document.getElementById("shows-warning");
const showsTip = document.getElementById("shows-tip");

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
// - pageSettings: the product's page settings, read or saved last:
//   { is_single_page, show_landing_in_same_page }, where the store shows
//   the landing;
// - shows: where the merchant picked it to show: "show_landing_in_same_page"
//   (under the product page), "is_single_page" (as the product page), or ""
//   while the product has neither, and the store does not show it.
let state = null;

// A product's landing is on its way: Save stays off until it is open.
let loading = false;

// A row is one section, as the builder edits it:
// { kind, source, dirty, open, ...its fields }
// - kind: "title", "description", "image", "buy_button", "faq" or
//   "social_reviews", the sections the builder makes, or "kept" for any
//   other section, which the builder shows, moves and removes, but never
//   changes;
// - source: the section the API answered, or null for a new row;
// - dirty: the merchant changed its fields since;
// - open: its fields show. A new row opens; a row the API answered starts
//   closed, as one line.

// A new row of each kind the builder makes.
const NEW_ROWS = {
  title: () => ({ text: "", align: "center" }),
  description: () => ({ text: "" }),
  image: () => ({ url: "" }),
  buy_button: () => ({ text: "Buy now", color: "#111111" }),
  faq: () => ({ heading: "Questions", items: [{ q: "", a: "" }] }),
  social_reviews: () => ({ heading: "What customers say", items: [{ author_name: "", review: "" }] }),
};

const KIND_NAMES = {
  title: "Title",
  description: "Description",
  image: "Image",
  buy_button: "Buy button",
  faq: "Questions",
  social_reviews: "Reviews",
  kept: "Kept as it is",
};

// The merchant's names of the section types a kept row can have.
const TYPE_NAMES = {
  simple: "Text and image",
  faq: "Questions",
  social_reviews: "Reviews",
  buy_button: "Buy button",
  advanced: "Rich text",
  html: "HTML",
};

function typeName(type) {
  return Object.hasOwn(TYPE_NAMES, type) ? TYPE_NAMES[type] : "Other";
}

// The fields of a section that hold its content.
const CONTENT_FIELDS = ["title", "description", "list", "image", "buy_button", "faqs", "social_reviews", "yt_videos", "html", "advanced_text"];

// The fields of a section that make its look. A section nobody styled has
// them as EMPTY_SECTION (in the next step) has them.
const LOOK_FIELDS = [
  "title_align",
  "description_align",
  "title_color",
  "description_color",
  "reversed",
  "vertical",
  "bg_color",
  "txt_color",
  "bg_image",
  "custom_css",
  "counter_hours",
];

function isEmpty(value) {
  return value === "" || value === null || value === undefined || (Array.isArray(value) && value.length === 0);
}

// The section has content in the fields named only, and no look of its own.
// centeredTitle: a centered title is no look of its own either (the title
// row makes it); a centered heading of questions or reviews is.
function isPlain(section, fields, centeredTitle = false) {
  if (!CONTENT_FIELDS.every((field) => fields.includes(field) || isEmpty(section[field]))) return false;
  const plainLook = LOOK_FIELDS.every((field) => {
    const value = section[field] ?? EMPTY_SECTION[field];
    return value === EMPTY_SECTION[field] || (centeredTitle && field === "title_align" && value === "center");
  });
  const data = section.data;
  return plainLook && (data === null || data === undefined || Object.keys(data).length === 0);
}

function isPlainImage(image) {
  return image && image.url !== "" && image.is_full_width === true && !image.bg_color && !image.is_circle && !image.border_radius && !image.height;
}

function fits(text, max) {
  return typeof text === "string" && text.length <= max;
}

function fitsItems(items, keys) {
  return items.length <= MAX_ITEMS && items.every((item) => keys.every((key) => fits(item[key], MAX_TEXT_LENGTH)));
}

// A link that is there and is not one the API accepts: the dashboard takes
// them, the API refuses them.
function badLink(url) {
  return typeof url === "string" && url !== "" && !isImageLink(url);
}

function hasBadLink(section) {
  return badLink(section.bg_image) || badLink(section.image?.url) || (section.social_reviews ?? []).some((review) => badLink(review.author_image));
}

// A row for a section the API answered. Only a section the builder could
// have made, with no look of its own and within the builder's limits,
// becomes one of its kinds: editing it loses nothing. Any other section is
// kept as it is.
function rowOf(section) {
  const row = (kind, fields) => ({ kind, source: section, dirty: false, ...fields });
  const type = section.type || "simple";
  if (hasBadLink(section)) return row("kept", { badLink: true });
  if (type === "simple" && section.title !== "" && fits(section.title, MAX_HEADING_LENGTH) && isPlain(section, ["title"], true)) {
    return row("title", { text: section.title, align: section.title_align });
  }
  if (type === "simple" && section.description !== "" && fits(section.description, MAX_TEXT_LENGTH) && isPlain(section, ["description"])) {
    return row("description", { text: section.description });
  }
  if (type === "simple" && isPlainImage(section.image) && isPlain(section, ["image"])) {
    return row("image", { url: section.image.url });
  }
  const button = section.buy_button;
  if (
    type === "buy_button" &&
    button &&
    fits(button.text, MAX_BUTTON_TEXT_LENGTH) &&
    (button.bg_color === "" || /^#[0-9a-f]{6}$/i.test(button.bg_color)) &&
    isPlain(section, ["buy_button"])
  ) {
    return row("buy_button", { text: button.text, color: button.bg_color || "#000000" });
  }
  if (type === "faq" && fits(section.title, MAX_HEADING_LENGTH) && fitsItems(section.faqs, ["q", "a"]) && isPlain(section, ["title", "faqs"])) {
    return row("faq", { heading: section.title, items: section.faqs.map(({ q, a }) => ({ q, a })) });
  }
  const plainReviews = (section.social_reviews ?? []).every((review) => !review.author_image && (review.type || "facebook") === "facebook");
  if (
    type === "social_reviews" &&
    plainReviews &&
    fits(section.title, MAX_HEADING_LENGTH) &&
    fitsItems(section.social_reviews, ["author_name", "review"]) &&
    isPlain(section, ["title", "social_reviews"])
  ) {
    const items = section.social_reviews.map(({ author_name, review }) => ({ author_name, review }));
    return row("social_reviews", { heading: section.title, items });
  }
  return row("kept", {});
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
  switch (row.kind) {
    case "title": {
      const section = { type: "simple", title: row.text, description: "" };
      if (row.align === "center") section.title_align = "center";
      return section;
    }
    case "description":
      return { type: "simple", title: "", description: row.text };
    case "image":
      return { type: "simple", title: "", description: "", image: { url: row.url.trim(), is_full_width: true } };
    case "buy_button":
      return { type: "buy_button", buy_button: { text: row.text, bg_color: row.color } };
    case "faq":
      return { type: "faq", title: row.heading, faqs: row.items.map(({ q, a }) => ({ q, a })) };
    case "social_reviews":
      return { type: "social_reviews", title: row.heading, social_reviews: row.items.map(({ author_name, review }) => ({ author_name, review })) };
  }
  throw new Error(`Unknown row: ${row.kind}`);
}

// What the page sends for a row: a row the merchant did not change only
// names its section, which the server takes from the product.
function toSent(row) {
  return !row.dirty && row.source ? { keep: row.source.id } : toSection(row);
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
// area grows with its text.
function field(tag, label, value, onInput, attributes = {}) {
  const element = el(tag, { label, ...attributes });
  element.value = value;
  const write = () => onInput(element.value);
  element.addEventListener("input", write);
  element.addEventListener("change", write); // a color field writes its color one way on change
  if (tag === "eo-text-area") {
    const grow = () => (element.rows = linesOf(element.value, attributes.rows ?? 2));
    grow();
    element.addEventListener("input", grow);
  }
  return element;
}

const CHARS_PER_LINE = 80;
const MAX_LINES = 12;

// The lines a text area shows for a text, from min up to MAX_LINES. An
// estimate: it counts CHARS_PER_LINE characters to a line.
function linesOf(text, min) {
  const lines = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(Array.from(line).length / CHARS_PER_LINE)), 0);
  return Math.min(MAX_LINES, Math.max(min, lines));
}

// "1 question", "3 questions".
function count(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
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
  update();
}

function restructured() {
  state.changed = true;
  render();
}

// A row: its header, to open or close it, move it and remove it, and while
// it is open, its fields. A closed row shows one line of what it holds.
// Each button of a row's header names its row and what it does
// (data-row, data-action), so render() can give it the focus back.
function rowEditor(row, index) {
  const focusKey = (action) => ({ "data-row": index, "data-action": action });
  const toggle = button(KIND_NAMES[row.kind], () => {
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
  const fields = row.open ? rowFields(row) : [];
  return el("eo-box", { padding: "small", border: "base", borderRadius: "base" }, el("eo-stack", { gap: "small" }, header, ...fields));
}

// One line of what a closed row holds.
function summaryOf(row) {
  switch (row.kind) {
    case "title":
    case "description":
      return short(row.text) || "Empty";
    case "image":
      return short(row.url) || "No link yet";
    case "buy_button":
      return short(row.text) || "Buy now";
    case "faq":
      return [short(row.heading, 40), count(row.items.length, "question", "questions")].filter(Boolean).join(" · ");
    case "social_reviews":
      return [short(row.heading, 40), count(row.items.length, "review", "reviews")].filter(Boolean).join(" · ");
  }
  const title = row.source.title ? `: ${row.source.title}` : "";
  return short(`${typeName(row.source.type)}${title}`);
}

function rowFields(row) {
  const set = (key) => (value) => {
    row[key] = value;
    edited(row);
  };
  switch (row.kind) {
    case "title":
      return [field("eo-text-field", "Title", row.text, set("text"), { maxLength: MAX_HEADING_LENGTH })];
    case "description":
      return [field("eo-text-area", "Text", row.text, set("text"), { rows: 3, maxLength: MAX_TEXT_LENGTH })];
    case "image":
      return [field("eo-url-field", "Image address", row.url, set("url"), { details: "The picture's https link." })];
    case "buy_button":
      return [
        field("eo-text-field", "Button text", row.text, set("text"), { maxLength: MAX_BUTTON_TEXT_LENGTH }),
        field("eo-color-field", "Button color", row.color, set("color")),
      ];
    case "faq":
      return itemFields(row, "Question", [
        ["q", "eo-text-field", "Question"],
        ["a", "eo-text-area", "Answer"],
      ], { q: "", a: "" });
    case "social_reviews":
      return itemFields(row, "Review", [
        ["author_name", "eo-text-field", "Customer's name"],
        ["review", "eo-text-area", "Review"],
      ], { author_name: "", review: "" });
    case "kept": {
      const title = row.source.title ? `: ${row.source.title}` : "";
      const fields = [el("eo-paragraph", { color: "subdued" }, `${typeName(row.source.type)} section${title}. The builder keeps it as it is: change it in the dashboard's landing builder.`)];
      if (row.badLink) {
        fields.push(el("eo-paragraph", { tone: "critical" }, "Its image link is not an https link EasyOrders accepts, so EasyOrders will refuse the landing. Fix it in the dashboard, or remove the section."));
      }
      return fields;
    }
  }
  return [];
}

// The heading and the items of a questions or reviews row: each item in a
// box of its own, its Remove button next to its name.
function itemFields(row, itemName, inputs, empty) {
  const rowIndex = state.rows.indexOf(row);
  const fields = [field("eo-text-field", "Heading", row.heading, (value) => {
    row.heading = value;
    edited(row);
  }, { maxLength: MAX_HEADING_LENGTH })];
  row.items.forEach((item, i) => {
    const removeItem = iconButton("delete-02", `Remove ${itemName.toLowerCase()} ${i + 1}`, () => {
      row.items.splice(i, 1);
      row.dirty = true;
      refocus = { row: rowIndex, action: "add-item" };
      restructured();
    }, { tone: "critical" });
    const name = el("eo-stack", { direction: "inline", gap: "small-200", alignItems: "center" }, el("eo-text", { type: "strong" }, `${itemName} ${i + 1}`), removeItem);
    const inputsOfItem = inputs.map(([key, tag, label]) =>
      field(tag, label, item[key], (value) => {
        item[key] = value;
        edited(row);
      }, { maxLength: MAX_TEXT_LENGTH })
    );
    fields.push(el("eo-box", { padding: "small", background: "subdued", borderRadius: "base" }, el("eo-stack", { gap: "small" }, name, ...inputsOfItem)));
  });
  const addItem = button(`Add a ${itemName.toLowerCase()}`, () => {
    row.items.push({ ...empty });
    row.dirty = true;
    refocus = { row: rowIndex, action: "add-item" };
    restructured();
  }, { icon: "plus-sign", disabled: row.items.length >= MAX_ITEMS, "data-row": rowIndex, "data-action": "add-item" });
  fields.push(el("eo-stack", { direction: "inline" }, addItem)); // keeps the button at its own width
  return fields;
}

// The focus goes to the new row.
function add(kind) {
  state.rows.push({ kind, source: null, dirty: true, open: true, ...NEW_ROWS[kind]() });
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

// A plain preview of the order and the text. The storefront draws the
// sections in the store's theme.
function previewOf(row) {
  switch (row.kind) {
    case "title": {
      const heading = el("eo-heading", { fontSize: "large-300" }, row.text);
      return row.align === "center" ? el("eo-stack", { alignItems: "center" }, heading) : heading;
    }
    case "description":
      return el("eo-paragraph", {}, row.text);
    case "image":
      return isImageLink(row.url.trim()) ? el("eo-image", { src: row.url.trim(), alt: "" }) : placeholder("Image", "Add its https link.");
    case "buy_button":
      return el("eo-button", { variant: "primary" }, row.text || "Buy now");
    case "faq":
      return el(
        "eo-stack",
        { gap: "small" },
        el("eo-heading", { fontSize: "large-100" }, row.heading),
        ...row.items.flatMap(({ q, a }) => [el("eo-text", { type: "strong" }, q), el("eo-paragraph", {}, a)])
      );
    case "social_reviews":
      return el(
        "eo-stack",
        { gap: "small" },
        el("eo-heading", { fontSize: "large-100" }, row.heading),
        ...row.items.map(({ author_name, review }) =>
          el("eo-box", { padding: "small", border: "base", borderRadius: "base" }, el("eo-text", { type: "strong" }, author_name), el("eo-paragraph", {}, review))
        )
      );
  }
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

// The page setting that is on, as the choice next to Save names it: ""
// for neither. A product with both on (the API no longer takes that)
// shows as its single page.
function showsOf(pageSettings) {
  if (pageSettings.is_single_page) return "is_single_page";
  return pageSettings.show_landing_in_same_page ? "show_landing_in_same_page" : "";
}

// The merchant picked another place than the product's page settings.
function showsChanged() {
  return state.shows !== showsOf(state.pageSettings);
}

// The notes under the bar: the store does not show the landing while
// neither page setting is on, and a single page sells best with the cart
// skipped.
function noteShows() {
  showsWarning.hidden = state.shows !== "";
  showsTip.hidden = state.shows !== "is_single_page";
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
  const unsaved = state.changed || showsChanged();
  save.disabled = loading || !unsaved || state.tooLarge;
  changes.textContent = unsaved ? "Unsaved changes" : "No changes to save";
  noteShows();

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
      pageSettings: answer.page_settings,
      shows: showsOf(answer.page_settings),
    };
    shows.placeholder = "Not shown";
    shows.value = state.shows;
    show(answer.features);
    picker.value = productId;
    for (const addButton of addButtons) addButton.disabled = false;
    reload.disabled = false;
    shows.disabled = false;
    say("");
  } catch (err) {
    if (run !== openRun) return;
    loading = false;
    say(err.message);
    picker.value = state ? state.productId : "";
    reload.disabled = !state;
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

shows.addEventListener("change", () => {
  if (!state) return;
  state.shows = shows.value;
  update();
});

// Reads the landing again, dropping what was not saved.
reload.addEventListener("click", () => {
  if (state) openProduct(state.productId);
});

for (const addButton of addButtons) {
  addButton.addEventListener("click", () => add(addButton.dataset.kind));
}

save.addEventListener("click", async () => {
  // Defensive: the button already ignores clicks while off.
  if (!state || loading || save.disabled) return;
  const badRow = state.rows.findIndex((row) => row.badLink);
  if (badRow !== -1) {
    say(`Section ${badRow + 1} has an image link that is not an https link EasyOrders accepts. Fix it in the dashboard's landing builder, or remove the section.`);
    return;
  }
  const changedRows = state.rows.filter((row) => row.dirty);
  if (changedRows.some((row) => (row.kind === "title" || row.kind === "description") && row.text.trim() === "")) {
    say("Some sections are empty. Fill them in, or remove them.");
    return;
  }
  if (changedRows.some((row) => row.kind === "image" && !isImageLink(row.url.trim()))) {
    say("An image has no https link EasyOrders accepts. Fix its link, or remove the image.");
    return;
  }
  if (changedRows.some((row) => row.kind === "buy_button" && !/^#[0-9a-f]{6}$/i.test(row.color))) {
    say("The button color is not a color. Pick one such as #111111.");
    return;
  }
  setSaving(true);
  say("");
  try {
    const body = { read_ids: state.readIds, features: state.rows.map(toSent) };
    // Where the store shows it, once the merchant picked a place: both page
    // settings, so the API never finds both on. The server sets them only
    // when the product has others.
    if (state.shows !== "") {
      body.page_settings = {
        is_single_page: state.shows === "is_single_page",
        show_landing_in_same_page: state.shows === "show_landing_in_same_page",
      };
    }
    const answer = await callServer("PUT", `/api/products/${encodeURIComponent(state.productId)}/landing`, body);
    toast("Landing saved", "success");
    if (answer.page_settings) state.pageSettings = answer.page_settings;
    show(answer.features); // the landing as saved, with new section IDs
    // The place stays as picked, and Save on, to try it again.
    if (answer.page_settings_error) say(`The landing is saved, but where it shows is not: ${answer.page_settings_error}`);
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
  shows.disabled = saving;
  for (const addButton of addButtons) addButton.disabled = saving;
}

searchProducts("");
