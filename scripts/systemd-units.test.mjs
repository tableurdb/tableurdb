import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const read = (...path) => readFile(join(root, ...path), "utf8");

/** A unit's settings, by section: `[Service]` → [["User", "tableurdb"], …]. */
function unit(text) {
  const sections = {};
  let current;
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const head = /^\[(\w+)\]$/.exec(line);
    if (head) {
      current = sections[head[1]] = [];
      continue;
    }
    const at = line.indexOf("=");
    assert.ok(current && at > 0, `not a setting: ${line}`);
    current.push([line.slice(0, at), line.slice(at + 1)]);
  }
  return sections;
}
const valuesOf = (section, name) =>
  section.filter(([key]) => key === name).map(([, value]) => value);
const one = (section, name) => {
  const values = valuesOf(section, name);
  assert.equal(values.length, 1, `${name}: ${values.join(" | ")}`);
  return values[0];
};

/** The settings an example file names, set or left commented. */
const settingsOf = (text) =>
  [...text.matchAll(/^(?:# )?([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1]);
/** A setting an example file gives a value. */
const set = (text, name) => new RegExp(`^${name}=(.*)$`, "m").exec(text)?.[1];

/** The names the stack on a PostgreSQL of one's own passes to `app`. */
async function applicationSettings() {
  const lines = (await read("docker", "compose.managed.yml")).split("\n");
  const start = lines.indexOf("    environment:", lines.indexOf("  app:"));
  assert.notEqual(start, -1);
  const names = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trimStart().startsWith("#")) continue;
    if (!line.startsWith("      ")) break;
    names.push(line.trim().split(":")[0]);
  }
  return new Set(names);
}

/** What keeps a process from the machine: asked of both units alike. */
const HELD = [
  "LimitCORE",
  "NoNewPrivileges",
  "CapabilityBoundingSet",
  "AmbientCapabilities",
  "ProtectSystem",
  "ProtectHome",
  "PrivateTmp",
  "PrivateDevices",
  "ProtectClock",
  "ProtectHostname",
  "ProtectKernelLogs",
  "ProtectKernelModules",
  "ProtectKernelTunables",
  "ProtectControlGroups",
  "ProtectProc",
  "RestrictAddressFamilies",
  "RestrictNamespaces",
  "RestrictRealtime",
  "RestrictSUIDSGID",
  "LockPersonality",
  "SystemCallArchitectures",
  "SystemCallFilter",
  "SystemCallErrorNumber",
  "UMask",
];

describe("the units of an install without a container", async () => {
  const application = unit(await read("systemd", "tableurdb.service"));
  const prepare = unit(await read("systemd", "tableurdb-prepare.service"));
  const backup = unit(await read("systemd", "tableurdb-backup.service"));
  const settings = await read("systemd", "env.example");
  const owner = await read("systemd", "owner.env.example");
  const backupSettings = await read("systemd", "backup.env.example");
  const command = await read("systemd", "tableurdb");

  it("run the application as an account that owns no table, after the owner's migrations", () => {
    assert.equal(one(application.Service, "User"), "tableurdb_app");
    // The files are shared by a group of their own; no account's settings are.
    assert.equal(one(application.Service, "Group"), "tableurdb_files");
    assert.equal(
      one(application.Service, "SupplementaryGroups"),
      "tableurdb_app",
    );
    assert.equal(one(prepare.Service, "User"), "tableurdb");
    assert.equal(one(backup.Service, "User"), "tableurdb_backup");
    assert.equal(one(backup.Service, "Group"), "tableurdb_backup");
    assert.equal(one(backup.Service, "SupplementaryGroups"), "tableurdb_files");
    assert.equal(one(prepare.Service, "Type"), "oneshot");
    assert.equal(
      one(application.Unit, "Requires"),
      "tableurdb-prepare.service",
    );
    assert.match(
      one(application.Unit, "After"),
      /\btableurdb-prepare\.service\b/,
    );
    // Each account's address names its own role, and no password.
    assert.equal(
      set(settings, "DATABASE_URL"),
      "postgres://tableurdb_app@/tableurdb?host=/var/run/postgresql",
    );
    assert.equal(
      set(owner, "DATABASE_URL"),
      "postgres://tableurdb@/tableurdb?host=/var/run/postgresql",
    );
    assert.equal(
      set(backupSettings, "DATABASE_URL"),
      "postgres://tableurdb_backup@/tableurdb?host=/var/run/postgresql",
    );
  });

  it("start what the build makes, each with the settings its account reads", async () => {
    const { scripts } = JSON.parse(await read("apps", "api", "package.json"));
    assert.equal(scripts.start, "node --enable-source-maps dist/index.js");
    assert.equal(
      one(application.Service, "ExecStart"),
      "/usr/bin/env node --env-file=/etc/tableurdb/env --enable-source-maps dist/index.js",
    );
    assert.equal(
      one(prepare.Service, "ExecStart"),
      "/usr/bin/env node --env-file=/etc/tableurdb/owner.env --enable-source-maps dist/cli.js database prepare --backup-role tableurdb_backup --wait 300",
    );
    assert.equal(
      one(backup.Service, "ExecStart"),
      "/usr/bin/env node --env-file=/etc/tableurdb/backup.env --enable-source-maps dist/cli.js backups serve",
    );
    for (const { Service } of [application, prepare, backup]) {
      assert.equal(one(Service, "WorkingDirectory"), "/opt/tableurdb/apps/api");
      assert.deepEqual(valuesOf(Service, "Environment"), [
        "NODE_ENV=production",
      ]);
    }
    // The command reads the same two files, by the account that runs it, from
    // the same folder.
    assert.match(command, /tableurdb_app\) settings=\/etc\/tableurdb\/env ;;/);
    assert.match(
      command,
      /tableurdb\) settings=\/etc\/tableurdb\/owner\.env ;;/,
    );
    assert.match(command, /^cd "\$home\/apps\/api"$/m);
    assert.match(command, /^ {2}dist\/cli\.js "\$@"$/m);
  });

  it("keep both processes from the machine alike, and write in the service's folders alone", () => {
    for (const name of HELD) {
      const asked = valuesOf(application.Service, name);
      assert.ok(asked.length > 0, `the application's unit lacks ${name}`);
      assert.deepEqual(valuesOf(prepare.Service, name), asked, name);
      if (name !== "UMask") {
        assert.deepEqual(valuesOf(backup.Service, name), asked, name);
      }
    }
    assert.equal(one(application.Service, "UMask"), "0027");
    assert.equal(one(backup.Service, "UMask"), "0077");
    assert.equal(one(application.Service, "ProtectSystem"), "strict");
    assert.equal(one(application.Service, "NoNewPrivileges"), "yes");
    assert.equal(one(application.Service, "CapabilityBoundingSet"), "");
    assert.equal(one(application.Service, "LimitCORE"), "0");
    assert.deepEqual(valuesOf(application.Service, "SystemCallFilter"), [
      "@system-service",
      "~@privileged @resources",
    ]);
    assert.equal(
      one(application.Service, "RestrictAddressFamilies"),
      "AF_INET AF_INET6 AF_UNIX",
    );
    // Under ProtectSystem=strict, only these are written: the settings name
    // nothing outside them.
    assert.equal(
      one(application.Service, "StateDirectory"),
      "tableurdb tableurdb/files tableurdb/tls",
    );
    assert.equal(one(application.Service, "CacheDirectory"), "tableurdb");
    assert.equal(one(application.Service, "StateDirectoryMode"), "2750");
    // Outside the application's folder, whose holder could move it away.
    assert.equal(one(backup.Service, "StateDirectory"), "tableurdb-backups");
    assert.equal(one(backup.Service, "StateDirectoryMode"), "0700");
    assert.equal(
      set(backupSettings, "BACKUP_FOLDER"),
      "/var/lib/tableurdb-backups",
    );
    assert.equal(set(backupSettings, "BACKUP_SOURCES"), "/source");
    assert.deepEqual(valuesOf(backup.Service, "BindReadOnlyPaths"), [
      "/var/lib/tableurdb/files:/source/files_data",
      "/var/lib/tableurdb/tls:/source/tls_data",
    ]);
    assert.equal(set(settings, "STORAGE_PATH"), "/var/lib/tableurdb/files");
    assert.equal(set(settings, "TLS_DIR"), "/var/lib/tableurdb/tls");
    assert.equal(set(settings, "TMPDIR"), "/var/cache/tableurdb");
    // The owner's step keeps nothing on the machine.
    assert.deepEqual(valuesOf(prepare.Service, "StateDirectory"), []);
    // A port a process without privilege may take.
    assert.ok(Number(set(settings, "PORT")) > 1024);
  });

  it("wait for PostgreSQL by the names its packages give it, and repeat no migration", () => {
    for (const { Unit } of [application, prepare, backup]) {
      const after = one(Unit, "After").split(" ");
      for (const name of ["", "-16", "-17", "-18"]) {
        assert.ok(after.includes(`postgresql${name}.service`), name);
      }
    }
    assert.deepEqual(valuesOf(prepare.Service, "Restart"), []);
    assert.equal(one(prepare.Service, "TimeoutStartSec"), "infinity");
  });

  it("name only settings the application reads", async () => {
    const known = await applicationSettings();
    // The image's own folders, which are volumes in a stack.
    for (const name of ["STORAGE_PATH", "TLS_DIR"]) known.add(name);
    // A folder of the machine, which a stack mounts with a file of its own.
    assert.match(
      await read("docker", "compose.extensions.yml"),
      /^ {6}EXTENSIONS_DIR: /m,
    );
    known.add("EXTENSIONS_DIR");
    assert.ok(settingsOf(settings).includes("EXTENSIONS_DIR"));
    for (const name of settingsOf(settings)) {
      assert.ok(known.has(name), `env.example names ${name}`);
    }
    assert.deepEqual([...new Set(settingsOf(owner))].sort(), [
      "DATABASE_PASSWORD",
      "DATABASE_URL",
      "TABLEURDB_ACCEPT_UPGRADE",
    ]);
    assert.deepEqual([...new Set(settingsOf(backupSettings))].sort(), [
      "BACKUP_AGE_RECIPIENT",
      "BACKUP_FOLDER",
      "BACKUP_KEEP_DAYS",
      "BACKUP_SOURCES",
      "BACKUP_STACK",
      "DATABASE_URL",
      "STORAGE_DRIVER",
    ]);
  });

  it("are installed by the guide from files the release holds", async () => {
    const guide = await read("docs", "operations.md");
    const start = guide.indexOf("### Without a container");
    const section = guide.slice(start, guide.indexOf("\n### ", start + 1));
    assert.ok(start > 0 && section.length > 1000);
    const named = new Set(
      [...section.matchAll(/(?<![\w/])((?:systemd|scripts)\/[\w.-]+)/g)].map(
        (match) => match[1],
      ),
    );
    for (const file of [
      "scripts/build-native.sh",
      "systemd/env.example",
      "systemd/owner.env.example",
      "systemd/backup.env.example",
      "systemd/tableurdb",
      "systemd/tableurdb.service",
      "systemd/tableurdb-prepare.service",
      "systemd/tableurdb-backup.service",
    ]) {
      assert.ok(named.has(file), `the guide does not install ${file}`);
    }
    for (const file of named) await access(join(root, file));
    // The accounts and the address the units expect are the ones it makes.
    for (const line of [
      "runuser -u postgres -- createuser tableurdb\n",
      "runuser -u postgres -- createuser tableurdb_app\n",
      "runuser -u postgres -- createuser tableurdb_backup\n",
      "runuser -u postgres -- createdb --owner tableurdb tableurdb\n",
      "git clone https://github.com/tableurdb/tableurdb.git /opt/tableurdb\n",
    ]) {
      assert.ok(section.includes(line), line);
    }
    // `sudo` is not on every machine, and finds no command of /usr/local/bin
    // on Red Hat's family: root changes account without it, and names the
    // command by its whole path.
    assert.doesNotMatch(section, /\bsudo\b/);
    assert.ok(section.includes("/usr/local/bin/tableurdb install-token\n"));
    assert.doesNotMatch(section, /-u tableurdb\w* -- tableurdb /);
    // A file is given to a group the guide makes, and no account joins the
    // group of another, whose settings it would read.
    const made = new Set(
      [...section.matchAll(/^(?:groupadd|useradd) .* (\w+)$/gm)].map(
        (match) => match[1],
      ),
    );
    const given = [...section.matchAll(/^ *install .*-g (\w+)/gm)].map(
      (match) => match[1],
    );
    assert.ok(given.length > 2);
    for (const group of given) assert.ok(made.has(group), group);
    assert.doesNotMatch(section, /^useradd .*(?:--gid|-g|--groups|-G) /m);
    assert.doesNotMatch(section, /^(?:usermod|gpasswd|adduser) /m);
  });
});
