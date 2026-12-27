#!/usr/bin/env node
/**
 * Fails when the Node.js that runs it lacks a security release of its own
 * line. Run inside an image, it judges the Node that image ships:
 *
 *   docker run --rm --entrypoint node \
 *     -v "$PWD/scripts/node-security.mjs:/node-security.mjs:ro" \
 *     tableurdb:local /node-security.mjs
 *
 * The scan of an image reads the packages of its system and of Node.js, and
 * the base image's Node is neither: it stayed a security release behind for
 * weeks with every scan green. Node's own list of versions says which of
 * them correct a flaw; it is public, and asked without a token.
 */
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const INDEX = "https://nodejs.org/dist/index.json";
const ANSWER_MS = 20 * 1000;
const TRIES = 3;
const WAIT_MS = 10 * 1000;
const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;

/** A version's three numbers; undefined for a preview, `v27.0.0-alpha.1`. */
function partsOf(version) {
  return VERSION.exec(String(version))?.slice(1).map(Number);
}

/** Whether `a` came after `b`, both of one major. */
function isLater([, minor, patch], [, otherMinor, otherPatch]) {
  return minor === otherMinor ? patch > otherPatch : minor > otherMinor;
}

/**
 * The security releases of its line that `version` lacks, the latest first,
 * as Node's list gives them. A list that does not hold the version proves
 * nothing of it, and is refused.
 */
export function missedSecurityReleases(version, index) {
  const own = partsOf(version);
  if (!own) throw new Error(`Not a released version of Node.js: ${version}`);
  if (!Array.isArray(index) || !index.some((it) => it.version === version)) {
    throw new Error(`Node.js's list of versions does not hold ${version}.`);
  }
  return index.filter((release) => {
    const parts = partsOf(release.version);
    return (
      release.security === true && parts?.[0] === own[0] && isLater(parts, own)
    );
  });
}

/** What the run says of a version, and whether it passes. */
export function verdict(version, index) {
  const missed = missedSecurityReleases(version, index);
  if (missed.length === 0) {
    return {
      passes: true,
      said: `Node.js ${version} lacks no security release.`,
    };
  }
  const list = missed.map((it) => `${it.version} (${it.date})`).join(", ");
  return {
    passes: false,
    said: [
      `Node.js ${version} lacks ${list}.`,
      "Move the digest of node in docker/Dockerfile and docker/compose.try.yml.",
    ].join("\n"),
  };
}

/** Node's list of versions; a server that stumbles is asked again, later. */
export async function readIndex(fetcher, wait = setTimeout) {
  for (let left = TRIES; ; left -= 1) {
    try {
      const answer = await fetcher(INDEX, {
        signal: AbortSignal.timeout(ANSWER_MS),
      });
      if (!answer.ok) throw new Error(`nodejs.org answered ${answer.status}.`);
      return await answer.json();
    } catch (error) {
      if (left <= 1) throw error;
    }
    await wait(WAIT_MS);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { passes, said } = verdict(process.version, await readIndex(fetch));
  console.log(said);
  if (!passes) process.exitCode = 1;
}
