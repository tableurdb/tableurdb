import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeLocalHttps,
  HOST,
  localHttps,
  pinAgent,
  publicLookup,
  resolvePublic,
} from "./local-https.test-helpers.js";
import {
  dispositionFilename,
  downloadOutbound,
  DOWNLOAD_REDIRECTS,
} from "./download.js";

const OTHER = "files.example.net";
let folder = "";

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "tableurdb-download-"));
});

afterEach(async () => {
  closeLocalHttps();
  await rm(folder, { recursive: true, force: true });
});

async function server(
  handler: Parameters<typeof localHttps>[0],
): Promise<{ port: number; ca: string }> {
  return localHttps(handler, [HOST, OTHER]);
}

function download(
  port: number,
  ca: string,
  path: string,
  extras: Partial<Parameters<typeof downloadOutbound>[0]> = {},
) {
  return downloadOutbound({
    url: `https://${HOST}:${String(port)}${path}`,
    path: join(folder, "file"),
    maxBytes: 1_024,
    timeoutMs: 5_000,
    resolve: resolvePublic,
    lookup: publicLookup,
    agent: pinAgent(port, ca),
    ca,
    ...extras,
  });
}

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: unknown) =>
      (error as { code?: string }).code ?? (error as Error).message,
  );

describe("a file read from an address", () => {
  it("writes the answer to disk, with its type and the name its server gives", async () => {
    const seen: IncomingHttpHeaders[] = [];
    const { port, ca } = await server((request, response) => {
      seen.push(request.headers);
      response.writeHead(200, {
        "content-type": "Text/CSV; charset=utf-8",
        "content-disposition": 'attachment; filename="Sheet 1.csv"',
      });
      response.end("name,amount\nAlpha,10\n");
    });
    const got = await download(port, ca, "/export?format=csv");
    expect(got).toEqual({
      url: `https://${HOST}:${String(port)}/export?format=csv`,
      size: 21,
      contentType: "text/csv",
      filename: "Sheet 1.csv",
    });
    expect(await readFile(join(folder, "file"), "utf8")).toBe(
      "name,amount\nAlpha,10\n",
    );
    expect((await stat(join(folder, "file"))).mode & 0o777).toBe(0o600);
    // Nothing of the instance's travels: no cookie, no authorization.
    expect(Object.keys(seen[0] ?? {}).sort()).toEqual([
      "accept",
      "connection",
      "host",
      "user-agent",
    ]);
  });

  it("follows redirects to another origin, each checked, three at most", async () => {
    const { port, ca } = await server((request, response) => {
      const at = (host: string, path: string) =>
        `https://${host}:${String(port)}${path}`;
      const next: Record<string, string> = {
        "/step/0": at(OTHER, "/step/1"),
        "/step/1": at(HOST, "/step/2"),
        "/step/2": at(OTHER, "/file"),
      };
      const location = next[request.url ?? ""];
      if (location) {
        response.writeHead(302, { location });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/csv" });
      response.end("a,b\n1,2\n");
    });
    // 0 → 1 → 2 → file: three redirects, the first to another origin.
    const got = await download(port, ca, "/step/0");
    expect(got.url).toBe(`https://${OTHER}:${String(port)}/file`);
    expect(await readFile(join(folder, "file"), "utf8")).toBe("a,b\n1,2\n");
    expect(DOWNLOAD_REDIRECTS).toBe(3);
  });

  it("gives up after its redirects, and on a redirect to a refused address", async () => {
    let asked = 0;
    const { port, ca } = await server((request, response) => {
      asked += 1;
      response.writeHead(302, {
        location:
          request.url === "/inside"
            ? "https://10.0.0.7/admin"
            : `https://${OTHER}:${String(port)}/again`,
      });
      response.end();
    });
    expect(await code(download(port, ca, "/loop"))).toBe("download_unreadable");
    expect(asked).toBe(DOWNLOAD_REDIRECTS + 1);
    expect(await code(download(port, ca, "/inside"))).toBe(
      "invalid_outbound_target",
    );
  });

  it("refuses an address that is not HTTPS or not public, before asking it", async () => {
    let asked = 0;
    const { port, ca } = await server((_request, response) => {
      asked += 1;
      response.end("x");
    });
    for (const url of [
      `http://${HOST}:${String(port)}/file`,
      "https://127.0.0.1/file",
      "https://[::1]/file",
      `https://user:secret@${HOST}:${String(port)}/file`,
    ]) {
      expect(await code(download(port, ca, "/", { url }))).toBe(
        "invalid_outbound_target",
      );
    }
    expect(asked).toBe(0);
  });

  it("says no file came when the answer is not a success", async () => {
    const { port, ca } = await server((_request, response) => {
      response.writeHead(404, { "content-type": "text/html" });
      response.end("<p>Not found</p>");
    });
    await expect(download(port, ca, "/gone")).rejects.toMatchObject({
      code: "download_unreadable",
      cause: { code: "HTTP_404" },
    });
  });

  it("stops past its ceiling", async () => {
    const { port, ca } = await server((_request, response) => {
      response.writeHead(200, { "content-type": "text/csv" });
      response.end("x".repeat(4_096));
    });
    expect(await code(download(port, ca, "/big"))).toBe("download_too_large");
    expect((await stat(join(folder, "file"))).size).toBeLessThanOrEqual(
      1_024 + 16_384,
    );
  });

  it("stops at its deadline, and at a pause in the answer", async () => {
    const { port, ca } = await server((request, response) => {
      response.writeHead(200, { "content-type": "text/csv" });
      response.write("a,b\n");
      if (request.url === "/drip") {
        const timer = setInterval(() => response.write("1,2\n"), 50);
        response.on("close", () => clearInterval(timer));
      }
      // "/pause" writes nothing more.
    });
    const started = Date.now();
    expect(await code(download(port, ca, "/drip", { timeoutMs: 400 }))).toBe(
      "download_unreadable",
    );
    expect(Date.now() - started).toBeLessThan(3_000);
    await rm(join(folder, "file"), { force: true });
    expect(await code(download(port, ca, "/pause", { idleMs: 200 }))).toBe(
      "download_unreadable",
    );
  });

  it("stops at its deadline while an address is still being looked up", async () => {
    const { port, ca } = await server((_request, response) => {
      response.writeHead(302, { location: `https://${OTHER}/file.csv` });
      response.end();
    });
    // The first address answers at once, the one it leads to never.
    const resolve = (host: string) =>
      host === OTHER ? new Promise<never>(() => undefined) : resolvePublic();
    const started = Date.now();
    expect(
      await code(download(port, ca, "/moved", { timeoutMs: 400, resolve })),
    ).toBe("download_unreadable");
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("the name a server gives its file", () => {
  it("reads the extended name first, then the plain one", () => {
    expect(
      dispositionFilename(
        "attachment; filename=\"fallback.csv\"; filename*=UTF-8''Ventes%20%C3%A9t%C3%A9.csv",
      ),
    ).toBe("Ventes été.csv");
    expect(dispositionFilename("attachment; filename=plain.tsv")).toBe(
      "plain.tsv",
    );
    expect(dispositionFilename('inline; filename="a \\"b\\".json"')).toBe(
      'a "b".json',
    );
  });

  it("gives no name where none is said, or said in a way it cannot read", () => {
    expect(dispositionFilename(undefined)).toBeUndefined();
    expect(dispositionFilename("attachment")).toBeUndefined();
    expect(dispositionFilename('attachment; filename=""')).toBeUndefined();
    expect(
      dispositionFilename("attachment; filename*=UTF-8''%E0%A4%A"),
    ).toBeUndefined();
  });
});
