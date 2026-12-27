import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_SETTINGS, parseSettings, SettingsStore } from "./settings.js";
import { tempFile } from "./test-helpers.js";

test("a store with no saved settings has the defaults", () => {
  const store = new SettingsStore(tempFile("settings.json"));
  assert.deepEqual(store.get("store-1"), DEFAULT_SETTINGS);
});

test("saves, reads and removes a store's settings", () => {
  const store = new SettingsStore(tempFile("settings.json"));
  store.save("store-1", { enabled: true, welcome_message: "Hi" });
  assert.deepEqual(store.get("store-1"), { enabled: true, welcome_message: "Hi" });
  assert.deepEqual(store.get("store-2"), DEFAULT_SETTINGS);
  assert.ok(store.remove("store-1"));
  assert.deepEqual(store.get("store-1"), DEFAULT_SETTINGS);
});

test("parses the settings, trims the message and drops unknown fields", () => {
  assert.deepEqual(parseSettings({ enabled: true, welcome_message: "  Hi  ", admin: true }), {
    enabled: true,
    welcome_message: "Hi",
  });
  assert.deepEqual(parseSettings({ enabled: false, welcome_message: "x".repeat(200) }), {
    enabled: false,
    welcome_message: "x".repeat(200),
  });
});

test("refuses settings that are not an object, wrong types and a long message", () => {
  assert.match(parseSettings(undefined) as string, /JSON object/);
  assert.match(parseSettings(null) as string, /JSON object/);
  assert.match(parseSettings([]) as string, /JSON object/);
  assert.match(parseSettings({ enabled: "yes", welcome_message: "" }) as string, /"enabled"/);
  assert.match(parseSettings({ enabled: true }) as string, /"welcome_message"/);
  assert.match(parseSettings({ enabled: true, welcome_message: "x".repeat(201) }) as string, /at most 200/);
});
