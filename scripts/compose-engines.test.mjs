/**
 * What Podman asks of the files an operator is given, and Docker does
 * without: a file or a folder of the host is relabelled for the container
 * (`z`), which SELinux otherwise keeps from reading it, and an image is
 * named with its registry, which Podman does not guess without a terminal
 * to ask on.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** The Compose files a release carries (scripts/release-archive.sh). */
const COMPOSE = [
  "compose.yml",
  "compose.ca.yml",
  "compose.extensions.yml",
  "compose.managed.yml",
  "compose.proxy.yml",
  "compose.s3.yml",
  "compose.secrets.yml",
  "compose.tls.yml",
];

/** The scripts it carries that start containers themselves. */
const SCRIPTS = ["backup.sh", "restore.sh"];

/** The mounts of a file or a folder of the host, or of one `.env` may name. */
function hostMounts(text) {
  return [...text.matchAll(/^ +- ([./$]\S*:\/\S*)$/gm)].map(
    (match) => match[1],
  );
}

/** Its last part, between commas: `ro,z`, or what it is when a folder is named. */
function options(mount) {
  return (/:([a-zA-Z,]+)\}?$/.exec(mount)?.[1] ?? "").split(",");
}

/** The images a Compose file names, but the one a release puts its own for. */
function composeImages(text) {
  return [...text.matchAll(/^ +image: (\S+)$/gm)]
    .map((match) => match[1])
    .filter((image) => image !== "tableurdb:local");
}

/** The PostgreSQL images a script runs, as it names them. */
function scriptImages(text) {
  return [...text.matchAll(/(?<=\s)[\w./-]*postgres:\d+/g)].map(
    (match) => match[0],
  );
}

/** Named with its registry: its first part is a host. */
const FULL = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S+$/;

describe("the files an operator runs, with either engine", () => {
  it("reads the host's mounts, and neither a volume's nor a port", () => {
    assert.deepEqual(
      hostMounts(
        '      - ./own:/own:ro,z\n      - /srv/x:/x\n      - ${DIR:-kept}:/kept${DIR:+:z}\n      - files:/files\n      - /tmp\n      - "3000:4000"\n',
      ),
      ["./own:/own:ro,z", "/srv/x:/x", "${DIR:-kept}:/kept${DIR:+:z}"],
    );
    assert.deepEqual(options("./own:/own:ro,z"), ["ro", "z"]);
    assert.deepEqual(options("${DIR:-kept}:/kept${DIR:+:z}"), ["z"]);
    assert.deepEqual(options("/srv/x:/x"), [""]);
  });

  it("tells an image named with its registry from one that is not", () => {
    assert.match("docker.io/library/postgres:18", FULL);
    for (const image of ["postgres:18", "rustfs/rustfs:1.1.0"])
      assert.doesNotMatch(image, FULL);
  });

  it("relabels every file and folder of the host it mounts", async () => {
    const seen = [];
    for (const file of COMPOSE) {
      const text = await readFile(join(root, "docker", file), "utf8");
      for (const mount of hostMounts(text)) {
        seen.push(mount);
        assert.ok(options(mount).includes("z"), `${file}: ${mount}`);
      }
      // The same mount under another name, which takes no label.
      assert.doesNotMatch(text, /^(?: {4})?secrets:$/m, file);
    }
    assert.ok(seen.length >= 9, `only ${seen.length} mounts read`);
  });

  it("names every image with its registry", async () => {
    for (const file of COMPOSE) {
      const text = await readFile(join(root, "docker", file), "utf8");
      for (const image of composeImages(text))
        assert.match(image, FULL, `${file}: ${image}`);
    }
    for (const file of SCRIPTS) {
      const images = scriptImages(
        await readFile(join(root, "scripts", file), "utf8"),
      );
      assert.notEqual(images.length, 0, `${file} names no image`);
      for (const image of images)
        assert.match(image, FULL, `${file}: ${image}`);
    }
  });
});
