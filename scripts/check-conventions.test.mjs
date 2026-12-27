import assert from "node:assert/strict";
import { test } from "node:test";
import { fileNameOk } from "./check-conventions.mjs";

test("takes a kebab-case name and Astro's catch-all route", () => {
  assert.equal(fileNameOk("home.astro"), true);
  assert.equal(fileNameOk("[...path].astro"), true);
  assert.equal(fileNameOk("404.astro"), true);
  assert.equal(fileNameOk("OFL.txt"), true);
});

test("refuses a name that is neither kebab-case nor imposed", () => {
  assert.equal(fileNameOk("Home.astro"), false);
  assert.equal(fileNameOk("[...Path].astro"), false);
});
