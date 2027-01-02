import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ATTACHMENT_MAX_BYTES_CEILING } from "@tableurdb/core";
import {
  authorityNotRead,
  databaseAddress,
  databasePasswordHint,
  isLoopback,
  readEnv,
  readFileSettings,
  readSyslogCollector,
  secretFromEnv,
  SettingRefused,
  strictInteger,
} from "./env.js";

const base = {
  DATABASE_URL: "postgres://tableurdb:secret@localhost:5432/tableurdb",
  AUTH_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
};

/** A file that holds this, and its path. */
function held(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "settings-")), "held");
  writeFileSync(path, text);
  return path;
}

describe("a setting the start cannot run with", () => {
  /** What `readEnv` threw, or null. */
  const thrown = (source: NodeJS.ProcessEnv): unknown => {
    try {
      readEnv(source);
      return null;
    } catch (error) {
      return error;
    }
  };

  it("is refused in a sentence of its own, never a fault with a stack to read", () => {
    const refusals: NodeJS.ProcessEnv[] = [
      { ...base, PUBLIC_URL: "http://grid.example.org" },
      { ...base, PORT: "70000" },
      { ...base, AUTH_ENCRYPTION_KEY: "c2hvcnQ=" },
      { ...base, DATABASE_URL: "mysql://grid@db.example.org/grid" },
      { ...base, TLS_CERT_FILE: "/run/secrets/cert.pem" },
      { AUTH_ENCRYPTION_KEY: base.AUTH_ENCRYPTION_KEY },
    ];
    for (const source of refusals) {
      expect(thrown(source)).toBeInstanceOf(SettingRefused);
    }
    // A key refused is named, never quoted.
    const key = randomBytes(31).toString("base64");
    const short = thrown({ ...base, AUTH_ENCRYPTION_KEY: key });
    expect(short).toBeInstanceOf(SettingRefused);
    expect((short as Error).message).toContain("AUTH_ENCRYPTION_KEY");
    expect((short as Error).message).not.toContain(key);
    expect(thrown(base)).toBeNull();
  });

  it("says an address it cannot read, never with the password given apart", () => {
    const refused = thrown({
      ...base,
      DATABASE_URL: "postgres://grid@db.example.org:port/grid",
      DATABASE_PASSWORD: "hunter2-apart",
    });
    expect(refused).toBeInstanceOf(SettingRefused);
    expect((refused as Error).message).toBe(
      "DATABASE_URL must be a postgres:// URL",
    );
  });
});

describe("databaseAddress", () => {
  const url = "postgres://tableurdb_app@db:5432/grid?sslmode=verify-full";

  it("refuses one that reaches the network without verified TLS, whoever asks", () => {
    for (const mode of ["", "?sslmode=disable", "?sslmode=no-verify"]) {
      expect(() =>
        databaseAddress({
          DATABASE_URL: `postgres://grid@db:5432/grid${mode}`,
          DATABASE_PASSWORD: "one",
        }),
      ).toThrow(/^DATABASE_URL reaches db over the network/);
    }
    for (const near of [
      "postgres://127.0.0.1:5432/grid",
      "postgres://localhost/grid",
      "postgres:///grid?host=/run/postgresql",
    ]) {
      expect(databaseAddress({ DATABASE_URL: near })).toBe(near);
    }
  });

  it("puts in the address the password its file holds", () => {
    const dir = mkdtempSync(join(tmpdir(), "tableurdb-role-"));
    const path = join(dir, "db_password");
    writeFileSync(path, "p@ss/word:1\n", "utf8");
    const address = new URL(
      databaseAddress({ DATABASE_URL: url, DATABASE_PASSWORD_FILE: path }) ??
        "",
    );
    expect(decodeURIComponent(address.password)).toBe("p@ss/word:1");
    expect(address.username).toBe("tableurdb_app");
    expect(address.hostname).toBe("db");
    expect(address.searchParams.get("sslmode")).toBe("verify-full");
  });

  it("puts in the address the password DATABASE_PASSWORD gives, whatever it holds", () => {
    const password = "a%41b/c?d#e@f:g h'";
    const address = new URL(
      databaseAddress({
        DATABASE_URL: "postgres://grid@db:5432/grid?sslmode=verify-full",
        DATABASE_PASSWORD: password,
      }) ?? "",
    );
    expect(decodeURIComponent(address.password)).toBe(password);
    expect(address.username).toBe("grid");
    expect(address.pathname).toBe("/grid");
    expect(address.searchParams.get("sslmode")).toBe("verify-full");
  });

  it("refuses a password given both ways, and keeps the address's own without one", () => {
    expect(() =>
      databaseAddress({
        DATABASE_URL: url,
        DATABASE_PASSWORD: "one",
        DATABASE_PASSWORD_FILE: "/run/secrets/other",
      }),
    ).toThrow(
      /DATABASE_PASSWORD and DATABASE_PASSWORD_FILE cannot both be set/,
    );
    const owned = "postgres://grid:kept@db:5432/grid?sslmode=verify-full";
    expect(
      databaseAddress({ DATABASE_URL: owned, DATABASE_PASSWORD: "" }),
    ).toBe(owned);
  });

  it("leaves an address alone without a file, and refuses one it cannot read", () => {
    expect(databaseAddress({ DATABASE_URL: url })).toBe(url);
    expect(databaseAddress({})).toBeUndefined();
    expect(() =>
      databaseAddress({
        DATABASE_URL: url,
        DATABASE_PASSWORD_FILE: "/no/such/file",
      }),
    ).toThrow(/DATABASE_PASSWORD_FILE could not be read/);
  });
});

describe("secretFromEnv", () => {
  it("reads NAME, or NAME_FILE, and refuses both", () => {
    const dir = mkdtempSync(join(tmpdir(), "tableurdb-secret-"));
    const path = join(dir, "token");
    writeFileSync(path, "from-file-value\n", "utf8");
    expect(secretFromEnv({ TOKEN: "from-env" }, "TOKEN")).toBe("from-env");
    expect(secretFromEnv({ TOKEN_FILE: path }, "TOKEN")).toBe(
      "from-file-value",
    );
    // A Compose file passes a name it lists empty when nothing sets it:
    // empty is unset, and the file is read.
    expect(secretFromEnv({ TOKEN: "", TOKEN_FILE: path }, "TOKEN")).toBe(
      "from-file-value",
    );
    expect(() =>
      secretFromEnv({ TOKEN: "from-env", TOKEN_FILE: path }, "TOKEN"),
    ).toThrow(/TOKEN and TOKEN_FILE cannot both be set/);
    expect(secretFromEnv({}, "TOKEN")).toBeUndefined();
  });
});

describe("readEnv", () => {
  it("rejects a missing or short encryption key", () => {
    expect(() => readEnv({ ...base, AUTH_ENCRYPTION_KEY: "" })).toThrow(
      /AUTH_ENCRYPTION_KEY or AUTH_ENCRYPTION_KEY_FILE is required/,
    );
    expect(() =>
      readEnv({
        ...base,
        AUTH_ENCRYPTION_KEY: Buffer.from("short").toString("base64"),
      }),
    ).toThrow(/32 bytes/);
  });

  it("accepts a 32-byte key, alone or named, and the earlier keys kept", () => {
    const env = readEnv(base);
    expect(env.AUTH_ENCRYPTION_KEY.currentId).toBe("0");
    expect([...env.AUTH_ENCRYPTION_KEY.masters.keys()]).toEqual(["0"]);
    const changed = readEnv({
      ...base,
      AUTH_ENCRYPTION_KEY: `20261113:${randomBytes(32).toString("base64")}`,
      AUTH_ENCRYPTION_PREVIOUS_KEYS: `0:${base.AUTH_ENCRYPTION_KEY}`,
    });
    expect(changed.AUTH_ENCRYPTION_KEY.currentId).toBe("20261113");
    expect([...changed.AUTH_ENCRYPTION_KEY.masters.keys()]).toEqual([
      "20261113",
      "0",
    ]);
    expect(() =>
      readEnv({ ...base, AUTH_ENCRYPTION_PREVIOUS_KEYS: "old:c2hvcnQ=" }),
    ).toThrow(/AUTH_ENCRYPTION_PREVIOUS_KEYS must be 32 bytes/);
    expect(env.PORT).toBe(4000);
    expect(env.DATABASE_URL).toBe(base.DATABASE_URL);
  });

  it("reads DATABASE_URL and AUTH_ENCRYPTION_KEY from files", () => {
    const dir = mkdtempSync(join(tmpdir(), "tableurdb-env-"));
    const key = randomBytes(32).toString("base64");
    const url = "postgres://tableurdb:secret@localhost:5432/tableurdb";
    const keyPath = join(dir, "key");
    const urlPath = join(dir, "url");
    writeFileSync(keyPath, `${key}\n`, "utf8");
    writeFileSync(urlPath, `${url}\n`, "utf8");
    const env = readEnv({
      DATABASE_URL_FILE: urlPath,
      AUTH_ENCRYPTION_KEY_FILE: keyPath,
    });
    expect(env.DATABASE_URL).toBe(url);
    expect(env.AUTH_ENCRYPTION_KEY.currentId).toBe("0");
    expect(() =>
      readEnv({
        ...base,
        DATABASE_URL_FILE: urlPath,
      }),
    ).toThrow(/DATABASE_URL and DATABASE_URL_FILE cannot both be set/);
  });

  it("keeps the origin of PUBLIC_URL, and refuses the name it replaced", () => {
    expect(readEnv(base).PUBLIC_URL).toBe("https://localhost:4000");
    expect(
      readEnv({ ...base, PUBLIC_URL: "https://grid.example.org/" }).PUBLIC_URL,
    ).toBe("https://grid.example.org");
    // Ignored, an instance that still sets it alone would start on localhost.
    expect(() =>
      readEnv({ ...base, WEB_ORIGIN: "https://old.example.org:8443" }),
    ).toThrow(/WEB_ORIGIN is no longer read: set PUBLIC_URL/);
    expect(
      readEnv({
        ...base,
        PUBLIC_URL: "https://grid.example.org",
        WEB_ORIGIN: "https://old.example.org:8443",
      }).PUBLIC_URL,
    ).toBe("https://grid.example.org");
    for (const PUBLIC_URL of [
      "grid.example.org",
      "ftp://grid.example.org",
      "https://example.org/grid",
    ]) {
      expect(() => readEnv({ ...base, PUBLIC_URL })).toThrow(/PUBLIC_URL/);
    }
  });

  it("serves HTTPS only: plain HTTP names the development server alone", () => {
    expect(
      readEnv({ ...base, PUBLIC_URL: "http://localhost:3000" }).PUBLIC_URL,
    ).toBe("http://localhost:3000");
    for (const PUBLIC_URL of [
      "http://192.168.1.10:3000",
      "http://grid.example.org",
    ]) {
      expect(() => readEnv({ ...base, PUBLIC_URL })).toThrow(/https/);
    }
  });

  it("takes the operator's certificate as a pair, and extra names", () => {
    expect(() => readEnv({ ...base, TLS_CERT_FILE: "/tls/grid.crt" })).toThrow(
      /go together/,
    );
    const env = readEnv({
      ...base,
      TLS_CERT_FILE: "/tls/grid.crt",
      TLS_KEY_FILE: "/tls/grid.key",
      TLS_NAMES: "grid.corp, 10.0.0.5",
    });
    expect(env.TLS_CERT_FILE).toBe("/tls/grid.crt");
    expect(env.TLS_NAMES).toEqual(["grid.corp", "10.0.0.5"]);
    expect(() => readEnv({ ...base, TLS_NAMES: "a/b" })).toThrow(/TLS_NAMES/);
  });

  it("names the port it refuses: its own, or the mail relay's", () => {
    expect(readEnv({ ...base, PORT: "4100", SMTP_PORT: "587" })).toMatchObject({
      PORT: 4100,
      SMTP_PORT: 587,
    });
    expect(() => readEnv({ ...base, PORT: "70000" })).toThrow(/^PORT must be/);
    expect(() => readEnv({ ...base, SMTP_PORT: "smtp" })).toThrow(
      /^SMTP_PORT must be/,
    );
    expect(() => readEnv({ ...base, SMTP_PORT: "70000" })).toThrow(
      /^SMTP_PORT must be/,
    );
  });

  it("sizes the request pool within bounds", () => {
    expect(readEnv(base).DATABASE_POOL_MAX).toBe(10);
    expect(
      readEnv({ ...base, DATABASE_POOL_MAX: "24" }).DATABASE_POOL_MAX,
    ).toBe(24);
    for (const refused of ["3", "65", "ten", "12.5"]) {
      expect(() => readEnv({ ...base, DATABASE_POOL_MAX: refused })).toThrow(
        "DATABASE_POOL_MAX must be an integer between 4 and 64",
      );
    }
  });

  it("bounds the rows an export job writes, and leaves them to Administration unset", () => {
    expect(readEnv(base).EXPORT_MAX_ROWS).toBeUndefined();
    expect(
      readEnv({ ...base, EXPORT_MAX_ROWS: "" }).EXPORT_MAX_ROWS,
    ).toBeUndefined();
    expect(
      readEnv({ ...base, EXPORT_MAX_ROWS: "250000" }).EXPORT_MAX_ROWS,
    ).toBe(250_000);
    for (const refused of ["99999", "10000001", "lots"]) {
      expect(() => readEnv({ ...base, EXPORT_MAX_ROWS: refused })).toThrow(
        "EXPORT_MAX_ROWS must be an integer between 100000 and 10000000",
      );
    }
  });

  it("bounds the rows one imported file may hold, and leaves them to Administration unset", () => {
    expect(readEnv(base).IMPORT_MAX_ROWS).toBeUndefined();
    expect(
      readEnv({ ...base, IMPORT_MAX_ROWS: "2000000" }).IMPORT_MAX_ROWS,
    ).toBe(2_000_000);
    expect(() => readEnv({ ...base, IMPORT_MAX_ROWS: "5000" })).toThrow(
      "IMPORT_MAX_ROWS must be an integer between 100000 and 10000000",
    );
  });

  it("takes ADMIN_EMAILS as addresses only, and names the entry it refuses", () => {
    expect(
      readEnv({ ...base, ADMIN_EMAILS: " a@example.org, b@example.org " })
        .ADMIN_EMAILS,
    ).toBe(" a@example.org, b@example.org ");
    expect(readEnv({ ...base, ADMIN_EMAILS: "" }).ADMIN_EMAILS).toBe("");
    for (const [refused, entry] of [
      ["not an address,,", 1],
      ["a@example.org;b@example.org", 1],
      ["a@example.org nobody", 2],
    ] as const) {
      expect(() => readEnv({ ...base, ADMIN_EMAILS: refused })).toThrow(
        `ADMIN_EMAILS entry ${String(entry)} is not an email address`,
      );
    }
  });

  it("refuses plaintext sources in production", () => {
    expect(() =>
      readEnv({
        ...base,
        NODE_ENV: "production",
        TABLEURDB_SOURCES_ALLOW_PLAINTEXT: "true",
      }),
    ).toThrow(/development/);
  });
});

/** What a refused DATABASE_URL is answered, or nothing when it is taken. */
function saidBy(address: string): string {
  try {
    readEnv({ ...base, DATABASE_URL: address });
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("connections TableurDB opens", () => {
  it("reaches its PostgreSQL over verified TLS beyond this machine", () => {
    const remote = "postgres://tableurdb:secret@db:5432/tableurdb";
    expect(() => readEnv({ ...base, DATABASE_URL: remote })).toThrow(
      /verified TLS/,
    );
    for (const DATABASE_URL of [
      `${remote}?sslmode=disable`,
      `${remote}?sslmode=prefer`,
      `${remote}?sslmode=no-verify`,
      `${remote}?sslmode=require&uselibpqcompat=true`,
      // The authority is checked then, and not the name it signed.
      `${remote}?sslmode=verify-ca&uselibpqcompat=true`,
    ]) {
      expect(() => readEnv({ ...base, DATABASE_URL }), DATABASE_URL).toThrow(
        /verified TLS/,
      );
    }
    for (const DATABASE_URL of [
      `${remote}?sslmode=verify-full&sslrootcert=${held("PEM")}`,
      `${remote}?sslmode=require`,
      // The driver checks the name under this one too, read its own way.
      `${remote}?sslmode=verify-ca`,
      "postgres://tableurdb:secret@127.0.0.1:5432/tableurdb",
      "postgres://tableurdb@/tableurdb?host=/var/run/postgresql",
    ]) {
      expect(readEnv({ ...base, DATABASE_URL }).DATABASE_URL).toBe(
        DATABASE_URL,
      );
    }
  });

  it("names the file of its PostgreSQL's address it cannot read, and nothing of the address", () => {
    const address = (files: string) =>
      `postgres://tableurdb:made-up@pg.example.net/tableurdb?sslmode=verify-full&${files}`;
    const there = held("PEM");
    for (const name of ["sslrootcert", "sslcert", "sslkey"]) {
      expect(() =>
        readEnv({
          ...base,
          DATABASE_URL: address(`${name}=/a%20folder/ca.pem`),
        }),
      ).toThrow(
        new SettingRefused(
          `DATABASE_URL: the file ${name} names, /a folder/ca.pem, could not be read (ENOENT)`,
        ),
      );
      const DATABASE_URL = address(`${name}=${there}`);
      expect(readEnv({ ...base, DATABASE_URL }).DATABASE_URL).toBe(
        DATABASE_URL,
      );
    }
    // A mount whose file was not there is a folder; the last one named is read.
    expect(() =>
      readEnv({
        ...base,
        DATABASE_URL: address(`sslrootcert=${there}&sslrootcert=${tmpdir()}`),
      }),
    ).toThrow(/^DATABASE_URL: the file sslrootcert names, .+ \(EISDIR\)$/);
  });

  it("says that an authority named in a file of settings is not read", () => {
    const NODE_EXTRA_CA_CERTS = "/etc/tableurdb/own-ca.pem";
    const without = held("PATH=/usr/bin\0NODE_ENV=production\0");
    expect(authorityNotRead({ NODE_EXTRA_CA_CERTS }, without)).toMatch(
      /^NODE_EXTRA_CA_CERTS does nothing in a file of settings/,
    );
    // Given to the process, whatever the file says; named nowhere; or on a
    // system that does not say what a process was given.
    const given = held(`PATH=/usr/bin\0NODE_EXTRA_CA_CERTS=/own.pem\0`);
    expect(authorityNotRead({ NODE_EXTRA_CA_CERTS }, given)).toBeUndefined();
    expect(authorityNotRead({}, without)).toBeUndefined();
    expect(
      authorityNotRead({ NODE_EXTRA_CA_CERTS }, `${without}-absent`),
    ).toBeUndefined();
  });

  it("says so when a password cuts its PostgreSQL's address short", () => {
    const authority = held("PEM");
    const address = (password: string) =>
      `postgres://tableurdb:${password}@db:5432/tableurdb?sslmode=verify-full&sslrootcert=${authority}`;
    // As typed in `.env`: a `/` (every other password in base64), a `?`
    // or a `#`, wherever it stands, digits before it or nothing at all.
    for (const password of [
      "abc/def",
      "/abc",
      "5432/abc",
      "abc?def",
      "?abc",
      "abc#def",
      "abc#",
    ]) {
      expect(
        () => readEnv({ ...base, DATABASE_URL: address(password) }),
        password,
      ).toThrow(/^DATABASE_URL cannot be read as an address/);
    }
    // Never a word of the address in what is said.
    expect(saidBy(address("s3cret/part"))).not.toMatch(
      /s3cret|part|db:5432|tableurdb/,
    );
    // Every other character, and the three once percent-encoded.
    for (const password of [
      "0123456789abcdef",
      "p@ss:w&rd;+=!$'",
      "abc%2Fdef%3Fghi%23",
    ]) {
      expect(
        readEnv({ ...base, DATABASE_URL: address(password) }).DATABASE_URL,
      ).toBe(address(password));
    }
    // A database whose name holds an `@` is one, not a host.
    expect(
      readEnv({
        ...base,
        DATABASE_URL: "postgres://tableurdb:secret@localhost/team@work",
      }).DATABASE_URL,
    ).toBe("postgres://tableurdb:secret@localhost/team@work");
  });

  it("reads the host after the last @, never a piece of the password", () => {
    // On this machine, the address needs no TLS whatever its password.
    const local = "postgres://tableurdb:p@s3cret@127.0.0.1:5432/tableurdb";
    expect(readEnv({ ...base, DATABASE_URL: local }).DATABASE_URL).toBe(local);
    // Beyond it, the refusal names the host, which is no secret.
    const said = saidBy("postgres://tableurdb:p@s3cret@db:5432/tableurdb");
    expect(said).toMatch(/^DATABASE_URL reaches db over the network/);
    expect(said).not.toMatch(/s3cret/);
  });

  it("calls S3 and SAML over https://, but on the loopback", () => {
    const s3 = {
      ...base,
      S3_ACCESS_KEY: "a",
      S3_SECRET_KEY: "b",
      S3_BUCKET: "files",
    };
    expect(() => readEnv({ ...s3, S3_ENDPOINT: "http://rustfs:9000" })).toThrow(
      /S3_ENDPOINT/,
    );
    expect(
      readEnv({ ...s3, S3_ENDPOINT: "https://rustfs:9000" }).S3_ENDPOINT,
    ).toBe("https://rustfs:9000");
    expect(
      readEnv({ ...s3, S3_ENDPOINT: "http://127.0.0.1:9000" }).S3_ENDPOINT,
    ).toBe("http://127.0.0.1:9000");
    expect(() =>
      readEnv({ ...base, SAML_ENTRY_POINT: "http://idp.example/sso" }),
    ).toThrow(/SAML_ENTRY_POINT/);
  });

  it("opens S3 by its keys, or by the machine's role when told so", () => {
    const s3 = {
      ...base,
      S3_ENDPOINT: "https://s3.example.com",
      S3_BUCKET: "files",
    };
    const keys = { S3_ACCESS_KEY: "a", S3_SECRET_KEY: "b" };
    expect(readEnv({ ...s3, ...keys }).S3_CREDENTIALS).toBe("keys");
    expect(readEnv({ ...s3, S3_CREDENTIALS: "" }).S3_CREDENTIALS).toBe("keys");
    const role = { ...s3, STORAGE_DRIVER: "s3", S3_CREDENTIALS: "machine" };
    expect(readEnv(role)).toMatchObject({
      STORAGE_DRIVER: "s3",
      S3_CREDENTIALS: "machine",
    });
    // One or the other: a key left behind would never be used.
    expect(() => readEnv({ ...role, S3_ACCESS_KEY: "a" })).toThrow(
      /S3_CREDENTIALS=machine takes neither/,
    );
    expect(() => readEnv({ ...s3, S3_CREDENTIALS: "role" })).toThrow(
      /S3_CREDENTIALS must be/,
    );
  });

  it("asks S3 for server-side encryption only as the operator says", () => {
    const s3 = {
      ...base,
      S3_ENDPOINT: "https://s3.example.com",
      S3_ACCESS_KEY: "a",
      S3_SECRET_KEY: "b",
      S3_BUCKET: "files",
    };
    expect(readEnv(s3).S3_SERVER_SIDE_ENCRYPTION).toBeUndefined();
    expect(
      readEnv({ ...s3, S3_SERVER_SIDE_ENCRYPTION: "AES256" })
        .S3_SERVER_SIDE_ENCRYPTION,
    ).toBe("AES256");
    expect(
      readEnv({
        ...s3,
        S3_SERVER_SIDE_ENCRYPTION: "aws:kms",
        S3_KMS_KEY_ID: "alias/tableurdb",
      }),
    ).toMatchObject({
      S3_SERVER_SIDE_ENCRYPTION: "aws:kms",
      S3_KMS_KEY_ID: "alias/tableurdb",
    });
    expect(() => readEnv({ ...s3, S3_SERVER_SIDE_ENCRYPTION: "yes" })).toThrow(
      /S3_SERVER_SIDE_ENCRYPTION/,
    );
    expect(() => readEnv({ ...s3, S3_KMS_KEY_ID: "alias/tableurdb" })).toThrow(
      /S3_KMS_KEY_ID/,
    );
  });
});

describe("isLoopback", () => {
  it("knows the hosts on this machine only", () => {
    for (const host of ["localhost", "app.localhost", "127.0.0.1", "[::1]"]) {
      expect(isLoopback(host), host).toBe(true);
    }
    for (const host of ["192.168.1.10", "grid.internal", "localhost.example"]) {
      expect(isLoopback(host), host).toBe(false);
    }
  });

  it("serves metrics for a long token only, and sends spans over TLS only", () => {
    expect(readEnv(base).METRICS_TOKEN).toBeUndefined();
    expect(() => readEnv({ ...base, METRICS_TOKEN: "short" })).toThrow(
      "METRICS_TOKEN must be 32 characters or more",
    );
    expect(
      readEnv({ ...base, METRICS_TOKEN: "m".repeat(40) }).METRICS_TOKEN,
    ).toBe("m".repeat(40));
    expect(readEnv(base).OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(() =>
      readEnv({
        ...base,
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.internal:4318",
      }),
    ).toThrow("OTEL_EXPORTER_OTLP_ENDPOINT");
    expect(
      readEnv({
        ...base,
        OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.internal:4318",
      }).OTEL_EXPORTER_OTLP_ENDPOINT,
    ).toBe("https://collector.internal:4318");
  });

  it("sends sign-in events to a syslog collector only when one is named", () => {
    expect(readEnv(base).SYSLOG).toBeUndefined();
    expect(
      readEnv({ ...base, SYSLOG_HOST: "logs.example.org" }).SYSLOG,
    ).toEqual({ host: "logs.example.org", port: 6514 });
    // A value that names no collector stops the start, saying which.
    expect(() =>
      readEnv({ ...base, SYSLOG_HOST: "udp://logs.example.org" }),
    ).toThrow("SYSLOG_HOST must be a host name or an address");
    expect(() => readEnv({ ...base, SYSLOG_PORT: "6514" })).toThrow(
      "SYSLOG_PORT and SYSLOG_CA_FILE need SYSLOG_HOST",
    );
  });

  it("trusts no proxy unless the operator lists addresses or ranges", () => {
    expect(readEnv(base).TRUSTED_PROXIES).toEqual([]);
    expect(
      readEnv({
        ...base,
        TABLEURDB_TRUSTED_PROXIES: " 127.0.0.1, ::1 ,172.18.0.0/16, fd00::/8",
      }).TRUSTED_PROXIES,
    ).toEqual(["127.0.0.1", "::1", "172.18.0.0/16", "fd00::/8"]);
    for (const refused of [
      "proxy.internal",
      "10.0.0.0/33",
      "fd00::/129",
      "10.0.0.0/8/8",
      "10.0.0.0/",
    ]) {
      expect(() =>
        readEnv({ ...base, TABLEURDB_TRUSTED_PROXIES: refused }),
      ).toThrow(/TABLEURDB_TRUSTED_PROXIES/);
    }
  });

  it("lets a proxy forward in clear only when asked, and only one named", () => {
    expect(readEnv(base).PROXY_ALLOW_PLAINTEXT).toBe(false);
    expect(
      readEnv({
        ...base,
        TABLEURDB_PROXY_ALLOW_PLAINTEXT: "true",
        TABLEURDB_TRUSTED_PROXIES: "172.18.0.0/16",
      }).PROXY_ALLOW_PLAINTEXT,
    ).toBe(true);
    expect(() =>
      readEnv({ ...base, TABLEURDB_PROXY_ALLOW_PLAINTEXT: "true" }),
    ).toThrow(
      "TABLEURDB_PROXY_ALLOW_PLAINTEXT needs TABLEURDB_TRUSTED_PROXIES",
    );
  });

  it("refuses a host the operator mistyped among those of client databases", () => {
    const hosts = (named: string) =>
      readEnv({ ...base, TABLEURDB_SOURCES_ALLOWED_HOSTS: named })
        .SOURCES_ALLOWED_HOSTS;
    expect(hosts("10.0.0.0/8, db.example.org").entries).toEqual([
      "10.0.0.0/8",
      "db.example.org",
    ]);
    expect(readEnv(base).SOURCES_ALLOWED_HOSTS.entries).toEqual([]);
    expect(() => hosts("10.0.0.0/99")).toThrow(SettingRefused);
    expect(() => hosts("10.0.0.0/99")).toThrow(
      "TABLEURDB_SOURCES_ALLOWED_HOSTS: invalid range 10.0.0.0/99",
    );
  });

  it("reads the proxy calls go out by, and never quotes its password", () => {
    expect(readEnv(base).OUTBOUND_PROXY).toBeNull();
    const read = readEnv({
      ...base,
      TABLEURDB_OUTBOUND_PROXY: " http://grid:p%40ss@proxy.example.org:3128 ",
      TABLEURDB_OUTBOUND_PROXY_EXCEPT: "sso.example.org, *.corp.example",
    }).OUTBOUND_PROXY;
    expect(read?.url.host).toBe("proxy.example.org:3128");
    expect(read?.except.entries).toEqual(["sso.example.org", "*.corp.example"]);
    for (const refused of [
      "proxy.example.org:3128",
      "socks5://proxy.example.org:1080",
      "http://grid:hidden@proxy.example.org:3128/path",
      "http://grid:%zz-hidden@proxy.example.org:3128",
    ]) {
      const start = () =>
        readEnv({ ...base, TABLEURDB_OUTBOUND_PROXY: refused });
      expect(start, refused).toThrow(
        "TABLEURDB_OUTBOUND_PROXY must be the proxy's address",
      );
      expect(start, refused).not.toThrow(/hidden/);
    }
    expect(() =>
      readEnv({
        ...base,
        TABLEURDB_OUTBOUND_PROXY: "http://proxy.example.org:3128",
        TABLEURDB_OUTBOUND_PROXY_EXCEPT: "*",
      }),
    ).toThrow("TABLEURDB_OUTBOUND_PROXY_EXCEPT: invalid entry *");
    expect(() =>
      readEnv({ ...base, TABLEURDB_OUTBOUND_PROXY_EXCEPT: "sso.example.org" }),
    ).toThrow("TABLEURDB_OUTBOUND_PROXY_EXCEPT needs TABLEURDB_OUTBOUND_PROXY");
  });
});

describe("readFileSettings", () => {
  // A Compose file passes every setting it names, empty when unset.
  const unset = {
    STORAGE_DRIVER: "",
    S3_ENDPOINT: "",
    S3_REGION: "",
    S3_ACCESS_KEY: "",
    S3_SECRET_KEY: "",
    S3_BUCKET: "",
    S3_SERVER_SIDE_ENCRYPTION: "",
    S3_KMS_KEY_ID: "",
  };

  it("keeps files on disk when every storage setting is empty", () => {
    const settings = readFileSettings(unset);
    expect(settings.STORAGE_DRIVER).toBe("disk");
    expect(settings.S3_ENDPOINT).toBeUndefined();
    expect(settings.S3_REGION).toBeUndefined();
    expect(settings.S3_BUCKET).toBeUndefined();
  });

  it("keeps them in the operator's store once its four settings are given", () => {
    const settings = readFileSettings({
      ...unset,
      S3_ENDPOINT: "https://objects.example.org",
      S3_ACCESS_KEY: "access",
      S3_SECRET_KEY: "secret",
      S3_BUCKET: "files",
    });
    expect(settings.STORAGE_DRIVER).toBe("s3");
    expect(() =>
      readFileSettings({ ...unset, S3_ENDPOINT: "http://objects.example.org" }),
    ).toThrow(/S3_ENDPOINT/);
  });

  // `tableurdb settings check` reads them as a start does: what it takes
  // stops no start once the migrations have run.
  it("refuses the operator's store while one of its settings is missing", () => {
    const whole = {
      ...unset,
      STORAGE_DRIVER: "s3",
      S3_ENDPOINT: "https://objects.example.org",
      S3_ACCESS_KEY: "access",
      S3_SECRET_KEY: "secret",
      S3_BUCKET: "files",
    };
    expect(readFileSettings(whole).STORAGE_DRIVER).toBe("s3");
    for (const name of [
      "S3_ENDPOINT",
      "S3_BUCKET",
      "S3_ACCESS_KEY",
      "S3_SECRET_KEY",
    ]) {
      expect(() => readFileSettings({ ...whole, [name]: "" }), name).toThrow(
        /^STORAGE_DRIVER=s3 needs S3_ENDPOINT/,
      );
    }
  });
});

describe("whole numbers", () => {
  it("reads decimal digits", () => {
    expect(strictInteger("0")).toBe(0);
    expect(strictInteger("4")).toBe(4);
    expect(strictInteger("20971520")).toBe(20_971_520);
  });

  it.each([
    "",
    " ",
    " 5",
    "5 ",
    "5\n",
    "0x10",
    "1e3",
    "1.5",
    "-1",
    "+1",
    "12abc",
    "abc",
    "Infinity",
    "9007199254740993",
  ])("refuses %j", (raw) => {
    expect(strictInteger(raw)).toBeUndefined();
  });

  it("holds every number of the environment to it", () => {
    for (const [name, value] of [
      ["PORT", "0x10"],
      ["PORT", "1e3"],
      ["SMTP_PORT", "0x19"],
      ["DATABASE_POOL_MAX", "1e1"],
      ["WORKER_CONCURRENCY", "0x4"],
      ["UPLOAD_CONCURRENCY", " 8"],
      ["JOB_CONCURRENCY", "2.0"],
      ["EXPORT_MAX_ROWS", "1e6"],
      ["IMPORT_MAX_ROWS", "0x100000"],
    ] as const) {
      expect(() => readEnv({ ...base, [name]: value })).toThrow(name);
    }
    expect(() =>
      readSyslogCollector({
        SYSLOG_HOST: "log.example.org",
        SYSLOG_PORT: "1e3",
      }),
    ).toThrow("SYSLOG_PORT");
  });
});

describe("ATTACHMENT_MAX_BYTES", () => {
  it.each(["1024", "20971520", String(ATTACHMENT_MAX_BYTES_CEILING)])(
    "takes %s",
    (value) => {
      expect(
        readEnv({ ...base, ATTACHMENT_MAX_BYTES: value }).ATTACHMENT_MAX_BYTES,
      ).toBe(Number(value));
    },
  );

  it("is unset when Compose passes it empty", () => {
    expect(
      readEnv({ ...base, ATTACHMENT_MAX_BYTES: "" }).ATTACHMENT_MAX_BYTES,
    ).toBeUndefined();
  });

  it.each([
    "20MB",
    "10M",
    "abc",
    "0",
    "-5",
    "1.5",
    "1e30",
    "1e6",
    "0x10",
    "1023",
    String(ATTACHMENT_MAX_BYTES_CEILING + 1),
  ])("refuses %s, naming the variable", (value) => {
    expect(() => readEnv({ ...base, ATTACHMENT_MAX_BYTES: value })).toThrow(
      /ATTACHMENT_MAX_BYTES/,
    );
  });
});

describe("a secret's file that cannot be read", () => {
  const missing = join(tmpdir(), `tableurdb-${randomBytes(6).toString("hex")}`);

  it.each([
    "AUTH_ENCRYPTION_KEY",
    "AUTH_ENCRYPTION_PREVIOUS_KEYS",
    "DATABASE_URL",
    "S3_ACCESS_KEY",
    "S3_SECRET_KEY",
    "OIDC_CLIENT_SECRET",
    "SMTP_PASSWORD",
    "METRICS_TOKEN",
    "OTEL_EXPORTER_OTLP_HEADERS",
  ])("names %s_FILE and its error, never the path", (name) => {
    let thrown: Error | undefined;
    try {
      secretFromEnv({ [`${name}_FILE`]: missing }, name);
    } catch (error) {
      thrown = error as Error;
    }
    expect(thrown?.message).toContain(`${name}_FILE`);
    expect(thrown?.message).toContain("ENOENT");
    expect(thrown?.message).not.toContain(missing);
    expect(thrown?.cause).toBeUndefined();
  });

  it.each([
    ["OIDC_CA_FILE", "OIDC_ISSUER", "https://idp.example.org"],
    ["SMTP_CA_FILE", "SMTP_HOST", "mail.example.org"],
    ["S3_CA_FILE", "S3_ENDPOINT", "https://objects.example.org"],
  ])("does the same for %s, and refuses it without %s", (name, server, at) => {
    const refused = (source: NodeJS.ProcessEnv) => {
      try {
        readEnv({ ...base, ...source });
        return "";
      } catch (error) {
        return (error as Error).message;
      }
    };
    const said = refused({ [server]: at, [name]: missing });
    expect(said).toContain(`${name} could not be read (ENOENT)`);
    expect(said).not.toContain(missing);
    expect(refused({ [name]: missing })).toContain(`${name} needs ${server}`);
  });

  it("does the same for SYSLOG_CA_FILE", () => {
    let thrown: Error | undefined;
    try {
      readSyslogCollector({
        SYSLOG_HOST: "log.example.org",
        SYSLOG_CA_FILE: missing,
      });
    } catch (error) {
      thrown = error as Error;
    }
    expect(thrown?.message).toContain("SYSLOG_CA_FILE");
    expect(thrown?.message).toContain("ENOENT");
    expect(thrown?.message).not.toContain(missing);
    expect(thrown?.cause).toBeUndefined();
  });
});

describe("OIDC_ISSUER", () => {
  it("takes https, and http on this machine", () => {
    for (const issuer of [
      "https://idp.example.org/realms/grid",
      "http://localhost:8080/realms/grid",
      "http://127.0.0.1:8080/",
    ]) {
      expect(readEnv({ ...base, OIDC_ISSUER: issuer }).OIDC_ISSUER).toBe(
        issuer,
      );
    }
  });

  it("refuses http beyond this machine, naming the variable", () => {
    expect(() =>
      readEnv({ ...base, OIDC_ISSUER: "http://idp.example.org/realms/grid" }),
    ).toThrow(/OIDC_ISSUER must be an https/);
  });
});

describe("a password PostgreSQL refused", () => {
  const refused = Object.assign(new Error("refused"), { code: "28P01" });
  const at = (password: string) => ({
    DATABASE_URL: `postgres://grid:${password}@db.example.org:5432/grid?sslmode=verify-full`,
  });

  it("says an escape in the address was decoded, without the password", () => {
    const hint = databasePasswordHint(at("abc%41def"), refused);
    expect(hint).toContain("%25");
    expect(hint).not.toContain("abc");
    expect(hint).not.toContain("def");
  });

  it("says nothing when no escape could have changed it", () => {
    expect(databasePasswordHint(at("abc%zzdef"), refused)).toBeUndefined();
    expect(databasePasswordHint(at("plain"), refused)).toBeUndefined();
    expect(
      databasePasswordHint(
        {
          DATABASE_URL:
            "postgres://grid:plain@db.example.org/grid%41?sslmode=verify-full",
        },
        refused,
      ),
    ).toBeUndefined();
  });

  it("says nothing of a password given apart, which nothing decoded", () => {
    expect(
      databasePasswordHint(
        {
          DATABASE_URL: "postgres://grid@db.example.org/grid",
          DATABASE_PASSWORD: "abc%41def",
        },
        refused,
      ),
    ).toBeUndefined();
  });

  it("says a password was asked for and none given, in the driver's words", () => {
    const asked = new Error(
      "SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string",
    );
    const hint = databasePasswordHint(
      { DATABASE_URL: "postgres://grid@db.example.org/grid" },
      asked,
    );
    expect(hint).toContain("DATABASE_PASSWORD");
    expect(
      databasePasswordHint(
        {
          DATABASE_URL: "postgres://grid@db.example.org/grid",
          DATABASE_PASSWORD: "given",
        },
        asked,
      ),
    ).toBeUndefined();
  });

  it("says nothing of another failure", () => {
    expect(
      databasePasswordHint(
        at("abc%41def"),
        Object.assign(new Error("gone"), { code: "57P01" }),
      ),
    ).toBeUndefined();
  });
});
