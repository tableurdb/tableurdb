import assert from "node:assert/strict";
import { test } from "node:test";
import { saysWhatWasTyped } from "../src/scripts/found-words.ts";

test("keeps a page that says what was typed, whatever its ending", () => {
  for (const [typed, ...found] of [
    ["backup", "Backups"],
    ["copies", "copy"],
    ["encrypt", "encryption", "key"],
    ["S3", "S3_BUCKET"],
    ["restore backup", "restore,", "Backup"],
    ["État", "etat"],
  ]) {
    assert.equal(saysWhatWasTyped(typed, found), true, typed);
  }
});

test("leaves out one that only begins as it does", () => {
  for (const [typed, ...found] of [
    ["kubernetes", "K"],
    ["sauvegarde", "s,"],
    ["xylophone", "-X"],
    ["zzzqqq", "Z"],
    ["café", "ca"],
    ["restore kubernetes", "restore", "K"],
  ]) {
    assert.equal(saysWhatWasTyped(typed, found), false, typed);
  }
});
