import assert from "node:assert/strict";
import { test } from "node:test";
import { checkLanding, checkPageSettings, jsonBytes, LANDING_CHANGED, pageSettingsOf } from "./landing.js";

// A section made in the dashboard, as the API answers it.
const story = { id: "3b8d0f21-5c4e-4a2b-9d6f-7e8a9b0c1d22", type: "html", title: "Our story", html: "<p>Made in Cairo.</p>" };

test("a kept section is taken from the product, without its ID", () => {
  const result = checkLanding({ read_ids: [story.id], features: [{ keep: story.id }] }, [story]);
  assert.deepEqual(result, { ok: true, features: [{ type: "html", title: "Our story", html: "<p>Made in Cairo.</p>" }] });
});

test("a builder section is rebuilt from its checked fields", () => {
  const sent = { type: "faq", title: "Questions", faqs: [{ q: "Returns?", a: "14 days." }] };
  assert.deepEqual(checkLanding({ read_ids: [], features: [sent] }, []), { ok: true, features: [sent] });
});

test("a landing that changed since the page read it is refused", () => {
  const added = { id: "4c9e1a32-6d5f-4b3c-8e7a-8f9b0c1d2e33", type: "faq", title: "New" };
  const result = checkLanding({ read_ids: [story.id], features: [{ keep: story.id }] }, [story, added]);
  assert.deepEqual(result, { ok: false, changed: true, message: LANDING_CHANGED });
});

test("HTML the builder does not make is refused", () => {
  const result = checkLanding({ read_ids: [], features: [{ type: "html", html: "<script>alert(1)</script>" }] }, []);
  assert.deepEqual(result, { ok: false, changed: false, message: "Section 1: its type is not one the builder makes." });
});

test("an image needs an https link EasyOrders accepts", () => {
  for (const url of ["http://cdn.example.com/a.jpg", "https://cdn.example.com/a b.jpg", "https://cdn.example.com/a.jpg#top", "https://user@cdn.example.com/a.jpg", "https://exämple.com/a.jpg"]) {
    const sent = { type: "simple", image: { url, is_full_width: true } };
    const message = "Section 1: the image needs an https link EasyOrders accepts.";
    assert.deepEqual(checkLanding({ read_ids: [], features: [sent] }, []), { ok: false, changed: false, message }, url);
  }
});

test("a title keeps no alignment, or a centered one", () => {
  const plain = { type: "simple", title: "Soft cotton", title_align: "" };
  assert.deepEqual(checkLanding({ read_ids: [], features: [plain] }, []), { ok: true, features: [{ type: "simple", title: "Soft cotton", description: "" }] });
  const centered = { type: "simple", title: "Soft cotton", title_align: "center" };
  assert.deepEqual(checkLanding({ read_ids: [], features: [centered] }, []), { ok: true, features: [{ type: "simple", title: "Soft cotton", description: "", title_align: "center" }] });
});

test("numbers and flags count as 0 and false", () => {
  assert.equal(jsonBytes({ height: 12345, is_circle: true }), jsonBytes({ height: 0, is_circle: false }));
});

test("page settings are one place: one of the two on, both sent", () => {
  const single = { is_single_page: true, show_landing_in_same_page: false };
  assert.deepEqual(checkPageSettings(single), single);
  assert.equal(checkPageSettings({ is_single_page: true, show_landing_in_same_page: true }), undefined);
  assert.equal(checkPageSettings({ is_single_page: true }), undefined);
  assert.equal(checkPageSettings({ ...single, is_skip_cart: true }), undefined);
  assert.deepEqual(pageSettingsOf({ is_single_page: true, name: "Classic T-shirt" }), { is_single_page: true, show_landing_in_same_page: false });
});
