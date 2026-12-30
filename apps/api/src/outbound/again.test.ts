import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "@tableurdb/core";
import {
  askedWait,
  callNotTaken,
  HttpRefused,
  Patience,
  readNotTaken,
} from "./again.js";
import {
  closeLocalHttps,
  HOST,
  localHttps,
  loopbackLookup,
  resolvePublic,
} from "./local-https.test-helpers.js";
import { ProxyFailed } from "./proxy.js";
import { postOutbound } from "./request.js";
import { assertOutboundTarget } from "./target.js";

afterEach(closeLocalHttps);

/** A patience that waits for nothing, and says what it would have waited. */
function patienceOf(whose: string) {
  const waits: number[] = [];
  const patience = new Patience(whose, (ms) => {
    waits.push(ms);
    return Promise.resolve();
  });
  return { patience, waits };
}

/** A call that fails as told, one failure a try, then holds. */
function failing(...failures: Error[]) {
  const left = [...failures];
  return () => {
    const failure = left.shift();
    return failure ? Promise.reject(failure) : Promise.resolve("taken");
  };
}

describe("askedWait", () => {
  const now = Date.parse("2026-12-28T10:00:00Z");

  it("reads a number of seconds, or a date", () => {
    expect(askedWait({ "retry-after": "12" }, now)).toBe(12_000);
    expect(
      askedWait({ "retry-after": "Mon, 28 Dec 2026 10:00:30 GMT" }, now),
    ).toBe(30_000);
    expect(
      askedWait({ "retry-after": "Mon, 28 Dec 2026 09:00:00 GMT" }, now),
    ).toBe(0);
  });

  it("asks for none when nothing is said, or nothing that reads", () => {
    expect(askedWait({}, now)).toBeUndefined();
    expect(askedWait({ "retry-after": "soon" }, now)).toBeUndefined();
  });
});

describe("callNotTaken", () => {
  it("is said of an address that takes no more for now", () => {
    expect(callNotTaken(new HttpRefused(429))).toBe(true);
    expect(callNotTaken(new HttpRefused(503))).toBe(true);
  });

  it("is not said of an answer that refuses, or may hide work done", () => {
    for (const status of [301, 400, 401, 404, 409, 500, 502, 504]) {
      expect(callNotTaken(new HttpRefused(status)), String(status)).toBe(false);
    }
    expect(callNotTaken(new Error("Timeout"))).toBe(false);
    // Lost once made: what was sent may have arrived. A route that goes away
    // ends a connection under the same name as one never made.
    for (const code of ["ECONNRESET", "EHOSTUNREACH", "ENETUNREACH"]) {
      const lost = Object.assign(new Error(`read ${code}`), {
        code,
        syscall: "read",
      });
      expect(callNotTaken(lost), code).toBe(false);
    }
  });

  it("is said of a connection really refused, and not of a certificate", async () => {
    const { port, ca } = await localHttps((_request, response) => {
      response.end("ok");
    });
    const call = (extras: { ca?: string }) =>
      postOutbound(
        `https://${HOST}:${String(port)}/`,
        "{}",
        {},
        {
          resolve: resolvePublic,
          lookup: loopbackLookup,
          agent: false,
          ...extras,
        },
      ).then(
        () => null,
        (error: unknown) => error,
      );
    expect(await call({ ca })).toBeNull();
    const untrusted = await call({});
    expect(untrusted).toBeInstanceOf(Error);
    expect(callNotTaken(untrusted)).toBe(false);
    closeLocalHttps();
    const refused = await call({ ca });
    expect(refused).toMatchObject({ code: "ECONNREFUSED" });
    expect(callNotTaken(refused)).toBe(true);
  });

  it("is said of a name DNS did not answer for in time, and of no address refused", async () => {
    const asked = (code: string) =>
      assertOutboundTarget(`https://${HOST}/`, {
        allowPrivate: false,
        resolve: () =>
          Promise.reject(Object.assign(new Error("dns"), { code })),
      }).catch((error: unknown) => error);
    expect(callNotTaken(await asked("EAI_AGAIN"))).toBe(true);
    expect(callNotTaken(await asked("ENOTFOUND"))).toBe(false);
    expect(callNotTaken(new AppError("invalid_outbound_target"))).toBe(false);
  });

  it("is said of a proxy out of reach or out of order, not of one that refuses", () => {
    expect(callNotTaken(new ProxyFailed())).toBe(true);
    expect(callNotTaken(new ProxyFailed(502))).toBe(true);
    expect(callNotTaken(new ProxyFailed(403))).toBe(false);
    expect(callNotTaken(new ProxyFailed(407))).toBe(false);
  });
});

describe("readNotTaken", () => {
  it("is said, of a call that only reads, of an answer lost on its way too", () => {
    for (const status of [429, 502, 503, 504]) {
      expect(readNotTaken(new HttpRefused(status)), String(status)).toBe(true);
    }
    expect(readNotTaken(new Error("Timeout"))).toBe(true);
    expect(
      readNotTaken(
        Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
      ),
    ).toBe(true);
  });

  it("is not said of an answer that will be the same, nor of an address refused", () => {
    for (const status of [301, 400, 401, 404, 500]) {
      expect(readNotTaken(new HttpRefused(status)), String(status)).toBe(false);
    }
    expect(readNotTaken(new AppError("invalid_outbound_target"))).toBe(false);
    expect(readNotTaken("Timeout")).toBe(false);
  });
});

describe("Patience", () => {
  const busy = (waitMs?: number) => new HttpRefused(503, waitMs);

  it("tries again what nobody took, longer after each, and says how many times", async () => {
    const { patience, waits } = patienceOf("again");
    const tries: number[] = [];
    await expect(
      patience.untilTaken("1", failing(busy(), busy()), callNotTaken, (count) =>
        tries.push(count),
      ),
    ).resolves.toBe("taken");
    expect(waits).toEqual([1_000, 4_000]);
    expect(tries).toEqual([1, 2, 3]);
  });

  it("waits as long as it is asked to", async () => {
    const { patience, waits } = patienceOf("asked");
    await patience.untilTaken(
      "1",
      failing(busy(12_000)),
      callNotTaken,
      () => {},
    );
    expect(waits).toEqual([12_000]);
  });

  it("fails as the last try did, past its tries", async () => {
    const { patience, waits } = patienceOf("past");
    await expect(
      patience.untilTaken(
        "1",
        failing(busy(), busy(), new HttpRefused(429), busy()),
        callNotTaken,
        () => {},
      ),
    ).rejects.toThrow("HTTP 429");
    expect(waits).toHaveLength(2);
  });

  it("tries once what may have been done", async () => {
    const { patience, waits } = patienceOf("once");
    await expect(
      patience.untilTaken(
        "1",
        failing(new HttpRefused(500)),
        callNotTaken,
        () => {},
      ),
    ).rejects.toThrow("HTTP 500");
    expect(waits).toEqual([]);
  });

  it("waits no longer than a run may, all its calls together", async () => {
    const { patience, waits } = patienceOf("bounded");
    await patience.untilTaken(
      "1",
      failing(busy(20_000)),
      callNotTaken,
      () => {},
    );
    await expect(
      patience.untilTaken("1", failing(busy(20_000)), callNotTaken, () => {}),
    ).rejects.toThrow("HTTP 503");
    expect(waits).toEqual([20_000]);
  });

  it("does not wait again for one just given up, until a call of its own is taken", async () => {
    const out = [busy(), busy(), busy()];
    const first = patienceOf("burst");
    await expect(
      first.patience.untilTaken("1", failing(...out), callNotTaken, () => {}),
    ).rejects.toThrow();
    const second = patienceOf("burst");
    await expect(
      second.patience.untilTaken("1", failing(busy()), callNotTaken, () => {}),
    ).rejects.toThrow();
    expect(second.waits).toEqual([]);
    // So are those of another of its actions.
    await second.patience.untilTaken(
      "2",
      failing(busy()),
      callNotTaken,
      () => {},
    );
    expect(second.waits.splice(0)).toEqual([1_000]);
    // Another's calls are waited for as before.
    const other = patienceOf("beside");
    await other.patience.untilTaken(
      "1",
      failing(busy()),
      callNotTaken,
      () => {},
    );
    expect(other.waits).toEqual([1_000]);
    // One taken, and it is trusted again.
    await second.patience.untilTaken("1", failing(), callNotTaken, () => {});
    await second.patience.untilTaken(
      "1",
      failing(busy()),
      callNotTaken,
      () => {},
    );
    expect(second.waits).toEqual([1_000]);
  });
});
