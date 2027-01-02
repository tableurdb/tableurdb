import { createPrivateKey, X509Certificate } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { AppError } from "@tableurdb/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueAuthority, issueServer } from "../tls/certificate.js";
import { S3Store } from "./s3.js";
import { config, KEY, serviceAt } from "./s3.test-helpers.js";
import { storeTrouble } from "./trouble.js";

/** The inputs of the uploads a store sends, without a network. */
function uploads(): () => Array<Record<string, unknown>> {
  const send = vi
    .spyOn(S3Client.prototype, "send")
    .mockResolvedValue({} as never);
  return () =>
    send.mock.calls.flatMap(([command]) =>
      command instanceof PutObjectCommand ? [{ ...command.input }] : [],
    );
}

describe("S3Store uploads", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks nothing of the service's encryption by default", async () => {
    const sent = uploads();
    await new S3Store(config).put(KEY, Buffer.from("x"), "text/plain");
    expect(sent()[0]).not.toHaveProperty("ServerSideEncryption");
    expect(sent()[0]).not.toHaveProperty("SSEKMSKeyId");
  });

  it("asks the service to encrypt each object when the operator says so", async () => {
    const sent = uploads();
    await new S3Store({ ...config, serverSideEncryption: "AES256" }).put(
      KEY,
      Buffer.from("x"),
      "text/plain",
    );
    await new S3Store({
      ...config,
      serverSideEncryption: "aws:kms",
      kmsKeyId: "alias/tableurdb",
    }).putFile(KEY, {
      body: Readable.from([Buffer.from("x")]),
      size: 1,
      contentType: "text/plain",
    });
    const [plain, kms] = sent();
    expect(plain).toMatchObject({ ServerSideEncryption: "AES256" });
    expect(plain).not.toHaveProperty("SSEKMSKeyId");
    expect(kms).toMatchObject({
      ServerSideEncryption: "aws:kms",
      SSEKMSKeyId: "alias/tableurdb",
    });
  });
});

/** An S3 error answer, as a service writes one. */
function refuse(response: ServerResponse, status: number, code: string) {
  response.writeHead(status, { "content-type": "application/xml" });
  response.end(`<Error><Code>${code}</Code></Error>`);
}

describe("S3Store, a store that cannot serve", () => {
  it("says so for a store that refuses connections, and counts it", async () => {
    const service = await serviceAt(() => undefined);
    await service.close();
    let counted = 0;
    const store = new S3Store({
      ...config,
      endpoint: service.endpoint,
      onUnavailable: () => {
        counted += 1;
      },
    });
    await expect(
      store.put(KEY, Buffer.from("x"), "text/plain"),
    ).rejects.toMatchObject({ code: "storage_unavailable" });
    await expect(store.open(KEY)).rejects.toMatchObject({
      code: "storage_unavailable",
    });
    expect(counted).toBe(2);
  });

  it("says so for a store that answers it failed", async () => {
    const service = await serviceAt((_request, response) => {
      refuse(response, 503, "ServiceUnavailable");
    });
    try {
      await expect(service.store.open(KEY)).rejects.toMatchObject({
        code: "storage_unavailable",
      });
      await expect(service.store.delete(KEY)).rejects.toMatchObject({
        code: "storage_unavailable",
      });
    } finally {
      await service.close();
    }
  });

  it("says so for a store that refuses the call, and leaves a missing file missing", async () => {
    const service = await serviceAt((request, response) => {
      if (request.method === "GET") refuse(response, 404, "NoSuchKey");
      else refuse(response, 403, "AccessDenied");
    });
    try {
      expect(await service.store.open(KEY)).toBeUndefined();
      const refused = await service.store
        .put(KEY, Buffer.from("x"), "text/plain")
        .then(
          () => "stored",
          (error: unknown) => error,
        );
      // A person is told the store does not serve; its reason is the cause.
      expect(refused).toMatchObject({ code: "storage_unavailable" });
      expect((refused as AppError).detail).toBeUndefined();
      expect(storeTrouble(refused)).toEqual({
        kind: "refused",
        code: "AccessDenied",
      });
    } finally {
      await service.close();
    }
  });

  it("asks again for the reason of a refusal that comes without one", async () => {
    const answers = [
      [403, "SignatureDoesNotMatch", "refused"],
      [400, "AuthorizationHeaderMalformed", "refused"],
      [404, "NoSuchBucket", "no_bucket"],
    ] as const;
    for (const [status, code, kind] of answers) {
      const asked: string[] = [];
      const service = await serviceAt((request, response) => {
        asked.push(request.method ?? "");
        // An answer to HEAD has no body, and so no reason.
        if (request.method === "HEAD") response.writeHead(403).end();
        else if (request.method === "GET") refuse(response, status, code);
        else refuse(response, 403, "AccessDenied");
      });
      try {
        const failure = await service.store.check().catch((e: unknown) => e);
        expect(storeTrouble(failure)).toEqual({ kind, code });
        // A bucket is made only where the store says there is none.
        expect(asked.includes("PUT")).toBe(kind === "no_bucket");
      } finally {
        await service.close();
      }
    }
  });

  it("takes a key that may read its bucket and not ask for it", async () => {
    const service = await serviceAt((request, response) => {
      if (request.method === "HEAD") response.writeHead(403).end();
      else {
        response.writeHead(200, { "content-type": "application/xml" });
        response.end("<ListBucketResult></ListBucketResult>");
      }
    });
    try {
      await expect(service.store.check()).resolves.toBeUndefined();
    } finally {
      await service.close();
    }
  });

  it("creates the bucket a store says it does not hold", async () => {
    const asked: string[] = [];
    const service = await serviceAt((request, response) => {
      asked.push(request.method ?? "");
      if (request.method === "HEAD") response.writeHead(404).end();
      else response.writeHead(200).end();
    });
    try {
      await service.store.check();
      expect(asked).toEqual(["HEAD", "PUT"]);
    } finally {
      await service.close();
    }
  });
});

describe("S3Store, opened by the machine's role", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("asks the machine for its keys, once, and signs each call with them", async () => {
    let asked = 0;
    const machine = await serviceAt((_request, response) => {
      asked += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          AccessKeyId: "ROLEKEY",
          SecretAccessKey: "role-secret",
          Token: "role-token",
          Expiration: new Date(Date.now() + 3_600_000).toISOString(),
        }),
      );
    });
    const signed: Array<[string | undefined, unknown]> = [];
    const service = await serviceAt((request, response) => {
      signed.push([
        /Credential=([^/]+)/.exec(request.headers.authorization ?? "")?.[1],
        request.headers["x-amz-security-token"],
      ]);
      response.writeHead(200).end();
    });
    vi.stubEnv("AWS_CONTAINER_CREDENTIALS_FULL_URI", machine.endpoint);
    try {
      const store = new S3Store({
        ...config,
        endpoint: service.endpoint,
        credentials: "machine",
      });
      await store.check();
      await store.put(KEY, Buffer.from("x"), "text/plain");
      expect(signed).toEqual([
        ["ROLEKEY", "role-token"],
        ["ROLEKEY", "role-token"],
      ]);
      expect(asked).toBe(1);
    } finally {
      await service.close();
      await machine.close();
    }
  });

  it("says the machine gives no role, and leaves the store alone", async () => {
    let called = 0;
    const service = await serviceAt((_request, response) => {
      called += 1;
      response.writeHead(200).end();
    });
    // Nothing listens there: what a machine without the service answers.
    vi.stubEnv("AWS_EC2_METADATA_SERVICE_ENDPOINT", "http://127.0.0.1:9");
    try {
      const store = new S3Store({
        ...config,
        endpoint: service.endpoint,
        credentials: "machine",
      });
      const failure = await store.check().catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: "storage_unavailable" });
      expect(storeTrouble(failure)?.kind).toBe("no_role");
      expect(called).toBe(0);
    } finally {
      await service.close();
    }
  });
});

describe("S3Store, over TLS", () => {
  /** A store whose certificate an authority of its own signed. */
  async function privateStore(
    answer: (request: IncomingMessage, response: ServerResponse) => void,
  ) {
    const commonName = "Company CA";
    const authority = issueAuthority({ commonName, names: ["localhost"] });
    const leaf = issueServer({
      names: ["localhost"],
      authority: {
        cert: authority.cert,
        key: createPrivateKey(authority.key),
        publicKey: new X509Certificate(authority.cert).publicKey,
        commonName,
      },
    });
    const server = createTlsServer({ key: leaf.key, cert: leaf.cert }, answer);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    return {
      at: { ...config, endpoint: `https://localhost:${String(port)}` },
      authority: authority.cert,
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  }

  it("trusts a private authority when it is named, and says so when it is not", async () => {
    const store = await privateStore((_request, response) => {
      response.writeHead(200).end();
    });
    try {
      const trusting = new S3Store({ ...store.at, tlsCa: store.authority });
      await expect(trusting.check()).resolves.toBeUndefined();
      const refused = await new S3Store(store.at)
        .check()
        .catch((e: unknown) => e);
      expect(storeTrouble(refused)?.kind).toBe("untrusted");
    } finally {
      store.close();
    }
  });

  it("sends it a file of 2 MiB, for which the store is asked to continue first", async () => {
    const size = 2 * 1024 * 1024;
    const received: { expect?: string; bytes: number }[] = [];
    const store = await privateStore((request, response) => {
      let bytes = 0;
      request.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
      });
      request.on("end", () => {
        received.push({ expect: request.headers.expect, bytes });
        response.writeHead(200).end();
      });
    });
    try {
      const trusting = new S3Store({ ...store.at, tlsCa: store.authority });
      await trusting.put(
        `att${"b".repeat(32)}`,
        Buffer.alloc(size, 7),
        "application/octet-stream",
      );
      expect(received).toEqual([{ expect: "100-continue", bytes: size }]);
    } finally {
      store.close();
    }
  });
});

describe("storeTrouble", () => {
  const coded = (code: string) => Object.assign(new Error(), { code });

  it("tells a call that got no answer from a failure of the store's own", () => {
    expect(storeTrouble(coded("ENOTFOUND"))).toEqual({
      kind: "unreachable",
      code: "ENOTFOUND",
    });
    // An address that speaks no TLS.
    expect(storeTrouble(coded("ERR_SSL_WRONG_VERSION_NUMBER"))?.kind).toBe(
      "unreachable",
    );
    expect(
      storeTrouble(
        new Error("aborted", {
          cause: new DOMException("late", "TimeoutError"),
        }),
      ),
    ).toEqual({ kind: "unreachable", code: "ETIMEDOUT" });
    expect(
      storeTrouble({ $fault: "server", name: "ServiceUnavailable" }),
    ).toEqual({ kind: "failed", code: "ServiceUnavailable" });
  });

  it("tells a certificate not trusted, a refusal, and a bucket that is not there", () => {
    for (const code of [
      "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
      "ERR_TLS_CERT_ALTNAME_INVALID",
    ]) {
      expect(storeTrouble(coded(code))).toEqual({ kind: "untrusted", code });
    }
    expect(
      storeTrouble({ $fault: "client", name: "SignatureDoesNotMatch" }),
    ).toEqual({ kind: "refused", code: "SignatureDoesNotMatch" });
    expect(storeTrouble({ $fault: "client", name: "NoSuchBucket" })).toEqual({
      kind: "no_bucket",
      code: "NoSuchBucket",
    });
  });

  it("leaves what an upload read from as it is", () => {
    expect(storeTrouble(new AppError("invalid_file"))).toBeUndefined();
    expect(
      storeTrouble(new Error("aborted", { cause: new Error("short body") })),
    ).toBeUndefined();
    expect(storeTrouble("nothing")).toBeUndefined();
  });
});
