import { readFileSync } from "node:fs";

// The sections the builder makes. Each one is a Liquid section
// (custom-landing-section): a template, the merchant's values
// (section_data), and the settings the merchant can change, here and in the
// dashboard's landing builder (section_schema). See
// /api-reference/products/overview#liquid-sections.
//
// A section's template is sections/<key>.liquid. Its first line names its
// key, {% comment %}landing-builder:<key>{% endcomment %}, so the app knows
// its own sections when it reads a landing back (sectionKeyOf), even after a
// new version of the app changed the template.
//
// The templates hold no CSS. Their CSS is in assets/app.css, which the store
// loads once for all the sections, so each section saved is smaller: a
// template sets the merchant's colors as CSS variables in a style attribute,
// and app.css reads them.

// A setting, as the dashboard's landing builder shows it. The app uses
// these types only.
export interface Setting {
  name: string;
  type: "string" | "color" | "image" | "select" | "object_array";
  description: string;
  default?: string;
  options?: { label: string; value: string }[];
  // object_array: the settings of each item.
  fields?: Setting[];
}

export interface SectionTemplate {
  // What the merchant reads.
  name: string;
  template: string;
  section_schema: Setting[];
  // A new section's values: each setting's default, and the lists' items.
  section_data: Record<string, unknown>;
}

const MARK = /^\{% comment %\}landing-builder:(\w+)\{% endcomment %\}/;

// The background, the text and the button colors. An empty accent color is
// the store's main color.
function colors(bg: string, text: string): Setting[] {
  return [
    { name: "bg_color", type: "color", default: bg, description: "Background" },
    { name: "text_color", type: "color", default: text, description: "Text color" },
    { name: "accent_color", type: "color", default: "", description: "Button and icon color (empty: the store's main color)" },
  ];
}

function section(key: string, name: string, section_schema: Setting[], lists: Record<string, unknown[]> = {}): SectionTemplate {
  const section_data: Record<string, unknown> = {};
  for (const setting of section_schema) {
    section_data[setting.name] = setting.type === "object_array" ? (lists[setting.name] ?? []) : (setting.default ?? "");
  }
  const template = compact(readFileSync(new URL(`../sections/${key}.liquid`, import.meta.url), "utf8"));
  return { name, template, section_schema, section_data };
}

// A template as the app saves it: the file without the spaces that start
// its lines, nor its blank lines, so every section saved is smaller. The
// files stay indented to read. The templates have no <pre>, <textarea> or
// {% raw %}, where those spaces would show.
function compact(template: string): string {
  return template
    .split("\n")
    .map((line) => line.trimStart())
    .filter((line) => line !== "")
    .join("\n");
}

const ICONS = ["star", "truck", "shield", "refresh", "leaf", "heart", "gift"].map((value) => ({ label: value, value }));

export const SECTIONS: Record<string, SectionTemplate> = {
  hero: section(
    "hero",
    "Hero",
    [
      { name: "badge", type: "string", default: "الأكثر مبيعاً", description: "Badge above the title" },
      { name: "title", type: "string", default: "", description: "Title (empty: the product's name)" },
      { name: "subtitle", type: "string", default: "جودة تدوم وتصميم عملي يناسب يومك. اطلبه الآن واستلمه لحد باب البيت.", description: "Text under the title" },
      { name: "image", type: "image", default: "", description: "Image (empty: the product's image)" },
      { name: "sale_label", type: "string", default: "خصم", description: "Word before the discount, on a sale" },
      { name: "button_text", type: "string", default: "اطلب الآن", description: "Button text" },
      { name: "notes", type: "object_array", description: "Notes under the button", fields: [{ name: "text", type: "string", description: "Note" }] },
      ...colors("#FFF8F1", "#1A1814"),
    ],
    { notes: [{ text: "الدفع عند الاستلام" }, { text: "شحن لكل المحافظات" }, { text: "استبدال خلال 14 يوم" }] }
  ),
  features: section(
    "features",
    "Features",
    [
      { name: "title", type: "string", default: "ليه تختار منتجنا؟", description: "Title" },
      { name: "subtitle", type: "string", default: "كل تفصيلة معمولة علشان تريحك", description: "Text under the title" },
      {
        name: "items",
        type: "object_array",
        description: "Features",
        fields: [
          { name: "icon", type: "select", default: "star", description: "Icon", options: ICONS },
          { name: "title", type: "string", description: "Title" },
          { name: "text", type: "string", description: "Text" },
        ],
      },
      ...colors("#FFFFFF", "#1A1814"),
    ],
    {
      items: [
        { icon: "shield", title: "جودة مضمونة", text: "خامات مختارة بعناية ومتجربة قبل الشحن." },
        { icon: "truck", title: "شحن سريع", text: "توصيل لكل المحافظات خلال 2 إلى 5 أيام." },
        { icon: "refresh", title: "استبدال سهل", text: "مش مناسبك؟ استبدله خلال 14 يوم." },
        { icon: "heart", title: "عملاء سعداء", text: "آلاف التقييمات الحقيقية من عملاء جربوه." },
      ],
    }
  ),
  image_text: section(
    "image_text",
    "Image and text",
    [
      { name: "image", type: "image", default: "", description: "Image (empty: the product's image)" },
      { name: "image_position", type: "select", default: "start", description: "Image side", options: [{ label: "Start", value: "start" }, { label: "End", value: "end" }] },
      { name: "kicker", type: "string", default: "صُنع ليدوم", description: "Line above the title" },
      { name: "title", type: "string", default: "تفاصيل تفرق معاك", description: "Title" },
      { name: "text", type: "string", default: "اخترنا كل خامة بعناية علشان تحصل على منتج شكله حلو ويعيش معاك سنين.", description: "Text" },
      { name: "points", type: "object_array", description: "Points", fields: [{ name: "text", type: "string", description: "Point" }] },
      ...colors("#F7F5F2", "#1A1814"),
    ],
    { points: [{ text: "خامات عالية الجودة" }, { text: "تصميم مريح وعملي" }, { text: "مناسب للاستخدام اليومي" }] }
  ),
  testimonials: section(
    "testimonials",
    "Testimonials",
    [
      { name: "title", type: "string", default: "آراء عملائنا", description: "Title" },
      { name: "subtitle", type: "string", default: "أكثر من 1000 عميل جربوا المنتج", description: "Text under the title" },
      {
        name: "reviews",
        type: "object_array",
        description: "Reviews",
        fields: [
          { name: "name", type: "string", description: "Customer's name" },
          { name: "city", type: "string", description: "City" },
          { name: "rating", type: "select", default: "5", description: "Stars", options: ["5", "4", "3"].map((value) => ({ label: value, value })) },
          { name: "text", type: "string", description: "Review" },
        ],
      },
      ...colors("#FFF8F1", "#1A1814"),
    ],
    {
      reviews: [
        { name: "سارة أحمد", city: "القاهرة", rating: "5", text: "المنتج وصل بسرعة وجودته أحسن من الصور. أكيد هطلب تاني." },
        { name: "محمد علي", city: "الإسكندرية", rating: "5", text: "خدمة ممتازة والتغليف محترم جداً. أنصح بيه." },
        { name: "منى حسن", city: "الجيزة", rating: "4", text: "جميل جداً وسعره مناسب، والتوصيل كان في معاده." },
      ],
    }
  ),
  faq: section(
    "faq",
    "Questions",
    [
      { name: "title", type: "string", default: "الأسئلة الشائعة", description: "Title" },
      {
        name: "faqs",
        type: "object_array",
        description: "Questions",
        fields: [
          { name: "q", type: "string", description: "Question" },
          { name: "a", type: "string", description: "Answer" },
        ],
      },
      { name: "bg_color", type: "color", default: "#F7F5F2", description: "Background" },
      { name: "text_color", type: "color", default: "#1A1814", description: "Text color" },
    ],
    {
      faqs: [
        { q: "التوصيل بياخد قد إيه؟", a: "من 2 إلى 5 أيام عمل حسب المحافظة." },
        { q: "إزاي أدفع؟", a: "الدفع عند الاستلام: تعاين المنتج وبعدين تدفع." },
        { q: "أقدر أستبدل المنتج؟", a: "أيوه، تقدر تستبدله خلال 14 يوم من الاستلام." },
      ],
    }
  ),
  call_to_action: section("call_to_action", "Call to action", [
    { name: "urgency", type: "string", default: "الكمية محدودة", description: "Line above the title" },
    { name: "title", type: "string", default: "اطلبه دلوقتي قبل ما يخلص", description: "Title (empty: the product's name)" },
    { name: "text", type: "string", default: "الدفع عند الاستلام والشحن لكل المحافظات.", description: "Text" },
    { name: "button_text", type: "string", default: "اطلب الآن", description: "Button text" },
    { name: "bg_color", type: "color", default: "", description: "Background (empty: the store's main color)" },
    { name: "text_color", type: "color", default: "", description: "Text color (empty: black or white, to read on the store's main color)" },
  ]),
};

// The key of a section the app made, from its template's first line, or
// undefined for any other section.
export function sectionKeyOf(template: unknown): string | undefined {
  const key = typeof template === "string" ? MARK.exec(template)?.[1] : undefined;
  return key !== undefined && Object.hasOwn(SECTIONS, key) ? key : undefined;
}
