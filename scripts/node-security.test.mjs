import assert from "node:assert/strict";
import { test } from "node:test";
import {
  missedSecurityReleases,
  readIndex,
  verdict,
} from "./node-security.mjs";

const release = (version, security, date = "2026-12-07") => ({
  version,
  date,
  security,
});
const INDEX = [
  release("v26.16.0-rc.1", true),
  release("v27.1.0", true),
  release("v26.15.1", false, "2026-12-17"),
  release("v26.15.0", true),
  release("v26.14.0", false),
  release("v26.13.1", true),
  release("v26.9.0", false),
  release("v24.24.0", true),
];

const missed = (version) =>
  missedSecurityReleases(version, INDEX).map((it) => it.version);

test("names every security release a version lacks, of its own line", () => {
  assert.deepEqual(missed("v26.13.1"), ["v26.15.0"]);
  // 9 comes before 13: versions are numbers, not texts.
  assert.deepEqual(missed("v26.9.0"), ["v26.15.0", "v26.13.1"]);
});

test("passes a version that has them all, the latest or not", () => {
  assert.deepEqual(missed("v26.15.0"), []);
  assert.deepEqual(missed("v26.15.1"), []);
  assert.equal(verdict("v26.15.0", INDEX).passes, true);
});

test("says what is lacking, since when, and where to change it", () => {
  const { passes, said } = verdict("v26.13.1", INDEX);
  assert.equal(passes, false);
  assert.match(said, /v26\.13\.1 lacks v26\.15\.0 \(2026-12-07\)/);
  assert.match(said, /docker\/Dockerfile/);
});

test("refuses a list that says nothing of the version", () => {
  for (const index of [[], null, {}, [release("v26.15.0", true)]]) {
    assert.throws(() => verdict("v26.13.1", index), /does not hold v26\.13\.1/);
  }
  assert.throws(() => verdict("v26.16.0-rc.1", INDEX), /Not a released/);
  assert.throws(() => verdict("26.13", INDEX), /Not a released version/);
});

test("asks again when the server stumbles, and gives up in the end", async () => {
  let asked = 0;
  let waits = [];
  const wait = async (ms) => void waits.push({ after: asked, ms });
  const failing = (until) => async () => {
    asked += 1;
    if (asked < until) return { ok: false, status: 503 };
    return { ok: true, json: async () => INDEX };
  };
  assert.equal(await readIndex(failing(3), wait), INDEX);
  assert.equal(asked, 3);
  // Some seconds before each new try: a stumble outlives an instant.
  assert.deepEqual(
    waits.map((it) => it.after),
    [1, 2],
  );
  assert.ok(waits.every((it) => it.ms >= 1000));
  [asked, waits] = [0, []];
  await assert.rejects(readIndex(failing(9), wait), /answered 503/);
  assert.equal(asked, 3);
  // Nothing is waited for once it has given up.
  assert.equal(waits.length, 2);
});
