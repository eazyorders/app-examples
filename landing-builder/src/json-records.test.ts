import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { JsonRecords } from "./json-records.js";
import { tempFile } from "./test-helpers.js";

test("sets, reads and removes a store's record", () => {
  const records = new JsonRecords<{ n: number }>(tempFile("records.json"));
  assert.equal(records.get("store-1"), undefined);
  records.set("store-1", { n: 1 });
  records.set("store-2", { n: 2 });
  assert.deepEqual(records.get("store-1"), { n: 1 });
  assert.ok(records.remove("store-1"));
  assert.equal(records.remove("store-1"), false);
  assert.deepEqual(records.get("store-2"), { n: 2 });
});

test("the file is readable by its owner only, in a new folder", { skip: process.platform === "win32" }, () => {
  const file = tempFile("deep/records.json");
  new JsonRecords(file).set("store-1", {});
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("a store id like __proto__ is an ordinary key", () => {
  const records = new JsonRecords<string>(tempFile("records.json"));
  assert.equal(records.get("constructor"), undefined);
  records.set("__proto__", "x");
  assert.equal(records.get("__proto__"), "x");
});
