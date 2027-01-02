import { randomBytes } from "node:crypto";
import { type AddressInfo, createServer } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main, usageFor } from "./cli-commands.js";

describe("tableurdb database prepare", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("ends on its sentence alone when the database gives no connection", async () => {
    // Port 9 takes no connection here: refused at once.
    vi.stubEnv("DATABASE_URL", "postgres://grid@127.0.0.1:9/grid");
    vi.stubEnv("DATABASE_PASSWORD", "");
    vi.stubEnv("DATABASE_PASSWORD_FILE", "");
    const said: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {
      return undefined;
    });
    expect(await main(["database", "prepare"])).toBe(1);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(
      /^TableurDB got no connection to its database \(ECONNREFUSED\)\. /,
    );
    // Nothing was asked of a database that gave no connection.
    expect(logged).not.toHaveBeenCalled();
  });

  it.each(["-1", "1.5", "3601", "soon"])(
    "refuses to wait for %s seconds",
    async (wait) => {
      let said = "";
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
        said += String(chunk);
        return true;
      });
      expect(await main(["database", "prepare", `--wait=${wait}`])).toBe(2);
      expect(said).toContain("--wait must be an integer between 0 and 3600");
    },
  );

  it("names the file of the address it cannot read, before it connects", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://grid@127.0.0.1:9/grid?sslrootcert=/managed-ca/mistyped.pem",
    );
    let said = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      said += String(chunk);
      return true;
    });
    expect(await main(["database", "prepare"])).toBe(1);
    expect(said).toBe(
      "DATABASE_URL: the file sslrootcert names, /managed-ca/mistyped.pem, could not be read (ENOENT)\n",
    );
  });

  it("gives no password to a server it would reach in clear", async () => {
    const connected: unknown[] = [];
    const server = createServer((socket) => {
      connected.push(socket);
      socket.destroy();
    });
    await new Promise<void>((done) => server.listen(0, "0.0.0.0", done));
    const { port } = server.address() as AddressInfo;
    // The network's side of this machine, as an address of another is.
    vi.stubEnv("DATABASE_URL", `postgres://grid@0.0.0.0:${String(port)}/grid`);
    vi.stubEnv("DATABASE_PASSWORD", "the owner's own");
    vi.stubEnv("DATABASE_PASSWORD_FILE", "");
    let said = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      said += String(chunk);
      return true;
    });
    const code = await main(["database", "prepare"]);
    server.close();
    expect(code).toBe(1);
    expect(said).toMatch(
      /^DATABASE_URL reaches 0\.0\.0\.0 over the network: it must use verified TLS/,
    );
    expect(connected).toEqual([]);
  });
});

describe("tableurdb settings check", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** What the command answers and says, under these settings. */
  async function checked(settings: Record<string, string>) {
    // No database answers there: the command asks none.
    vi.stubEnv("DATABASE_URL", "postgres://grid@127.0.0.1:9/grid");
    vi.stubEnv("AUTH_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("PUBLIC_URL", "https://grid.example.org");
    for (const [name, value] of Object.entries(settings)) {
      vi.stubEnv(name, value);
    }
    let said = "";
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, "write").mockImplementation((chunk) => {
        said += String(chunk);
        return true;
      });
    }
    return { code: await main(["settings", "check"]), said };
  }

  it("says that this version takes what it read", async () => {
    expect(await checked({})).toEqual({
      code: 0,
      said: "This version takes these settings.\n",
    });
  });

  // As a file of settings gives it: once the process has started.
  it.runIf(process.platform === "linux")(
    "says that Node.js did not read an authority named there, and takes the rest",
    async () => {
      const { code, said } = await checked({
        NODE_EXTRA_CA_CERTS: "/etc/tableurdb/own-ca.pem",
      });
      expect(code).toBe(0);
      expect(said).toMatch(
        /^NODE_EXTRA_CA_CERTS does nothing in a file of settings[^\n]+\nThis version takes these settings\.\n$/,
      );
    },
  );

  it.each([
    ["an address", { PUBLIC_URL: "http://grid.example.org" }, /^PUBLIC_URL /],
    [
      "an authority that is not there",
      { SMTP_HOST: "mail.example.org", SMTP_CA_FILE: "/own-ca/absent.pem" },
      /^SMTP_CA_FILE could not be read/,
    ],
    [
      "a certificate, which the start opens after the rest",
      { TLS_CERT_FILE: "/own-tls/absent.pem", TLS_KEY_FILE: "/own-tls/k.pem" },
      /^TLS_(CERT|KEY)_FILE could not be read \(ENOENT\)/,
    ],
    [
      "the database's authority, which the driver opens as it connects,",
      {
        DATABASE_URL:
          "postgres://grid:made-up@db.example.org/grid?sslmode=verify-full&sslrootcert=/managed-ca/mistyped.pem",
      },
      /^DATABASE_URL: the file sslrootcert names, \/managed-ca\/mistyped\.pem, could not be read \(ENOENT\)\n$/,
    ],
  ])("names %s it refuses, on one line", async (_what, settings, refusal) => {
    const { code, said } = await checked(settings);
    expect(code).toBe(1);
    expect(said).toMatch(refusal);
    expect(said.trimEnd().split("\n")).toHaveLength(1);
  });
});

describe("tableurdb demo", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("asks for a password before it reaches a database", async () => {
    vi.stubEnv("DEMO_PASSWORD", "");
    vi.stubEnv("DEMO_PASSWORD_FILE", "");
    vi.stubEnv("DATABASE_URL", "");
    const said: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    expect(await main(["demo"])).toBe(2);
    expect(said.join("")).toContain(
      "DEMO_PASSWORD or DEMO_PASSWORD_FILE is required",
    );
  });
});

describe("a command asked wrongly", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The commands an answer names, by their first line. */
  const named = (usage: string) =>
    [...usage.matchAll(/^ {2}(tableurdb [a-z-]+(?: [a-z-]+)?)/gm)].map(
      (found) => found[1],
    );

  it("is answered its fault, then its own usage", async () => {
    let said = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      said += String(chunk);
      return true;
    });
    expect(await main(["storage", "sweep", "--soon"])).toBe(2);
    expect(said).toMatch(/^Unknown option '--soon'/);
    expect(named(said)).toEqual(["tableurdb storage sweep"]);
    expect(said).toContain("Deletes files older than a day");
    expect(said).toMatch(/\ntableurdb --help lists every command\.\n$/);
    expect(said.split("\n").length).toBeLessThan(15);
  });

  it.each([
    [["storage"], ["tableurdb storage migrate", "tableurdb storage sweep"]],
    [["keys", "turn"], 3],
    [["admin", "recover"], ["tableurdb admin recover"]],
    [["version", "--nope"], ["tableurdb version"]],
    // The last command: what every exit code means is not of its usage.
    [["demo", "now"], ["tableurdb demo"]],
    [["install-token", "again"], ["tableurdb install-token"]],
  ])("shows what %j may have meant", (argv, commands) => {
    const usage = usageFor(argv);
    if (typeof commands === "number") {
      expect(named(usage)).toHaveLength(commands);
    } else expect(named(usage)).toEqual(commands);
    expect(usage).not.toContain("A command exits 0");
  });

  it.each([[["nope"]], [["--soon"]], [["stor"]]])(
    "sends %j to the whole list",
    (argv) => {
      expect(usageFor(argv)).toBe("tableurdb --help lists every command.\n");
    },
  );
});
