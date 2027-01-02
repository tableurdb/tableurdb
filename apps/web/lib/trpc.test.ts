import { UNATTENDED_HEADER } from "@tableurdb/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attendance } from "./attendance";
import {
  KEEPALIVE_BUDGET_BYTES,
  releaseKeepalive,
  reserveKeepalive,
} from "./keepalive-budget";
import { refusedAs, unreached } from "./errors";
import { RefusedBeforeCall, Unreached } from "./reach";
import {
  awaitedFetch,
  createClient,
  goesAlone,
  isLinkCall,
  isLongRead,
  outlivingFetch,
  queryClient,
  reads,
} from "./trpc";
import { hasUnsentChanges } from "./unsent-changes";

afterEach(() => {
  releaseKeepalive(KEEPALIVE_BUDGET_BYTES);
  vi.unstubAllGlobals();
});

describe("calls that leave the batch", () => {
  it("sends the reads that may take seconds on their own", () => {
    expect(goesAlone({ type: "query", path: "share.dashboardWidget" })).toBe(
      true,
    );
    expect(goesAlone({ type: "query", path: "dashboards.widgetData" })).toBe(
      true,
    );
    expect(goesAlone({ type: "query", path: "rows.aggregate" })).toBe(true);
  });

  it("sends every change on its own, at once", () => {
    expect(goesAlone({ type: "mutation", path: "rows.updateMany" })).toBe(true);
    expect(goesAlone({ type: "mutation", path: "rows.aggregate" })).toBe(true);
  });

  it("keeps quick reads in the batch", () => {
    expect(goesAlone({ type: "query", path: "rows.read" })).toBe(false);
    expect(goesAlone({ type: "query", path: "catalog.list" })).toBe(false);
  });
});

describe("a read its page waits for", () => {
  /** A browser whose fetch notes what it is asked and answers a batch. */
  function browser() {
    const asked: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
      const address =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      asked.push({ url: address, init });
      const answer = init?.method === "POST" ? {} : [{}];
      return Promise.resolve(
        new Response(JSON.stringify(answer), {
          headers: { "content-type": "application/json" },
        }),
      );
    };
    vi.stubGlobal("window", { fetch });
    return asked;
  }

  it("is sent ahead of what the browser ranks under it", async () => {
    const asked: Array<RequestInit | undefined> = [];
    const send = (_url: RequestInfo | URL, init?: RequestInit) => {
      asked.push(init);
      return Promise.resolve(new Response("{}"));
    };
    const signal = new AbortController().signal;
    await awaitedFetch(send)("/trpc/session.current", {
      method: "GET",
      signal,
    });
    expect(asked).toEqual([{ method: "GET", signal, priority: "high" }]);
  });

  it("is how the app sends its batched reads", async () => {
    const asked = browser();
    await createClient()
      .session.current.query()
      .catch(() => undefined);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toContain("/trpc/session.current?batch=1");
    expect(asked[0]?.init?.priority).toBe("high");
  });

  it("names no more calls of a public link than the server takes in a request", async () => {
    const asked = browser();
    const client = createClient();
    const token = "t".repeat(32);
    // A board of eleven stacks, and its counts: twelve calls at once.
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        client.share.rows
          .query({ token, stack: `S${String(index)}` })
          .catch(() => undefined),
      ),
    );
    const named = asked.map(({ url }) =>
      (url.split("?")[0] ?? "").split("/trpc/")[1]?.split(","),
    );
    expect(named.map((calls) => calls?.length)).toEqual([10, 2]);
    expect(new Set(named.flat())).toEqual(new Set(["share.rows"]));
    // The app's own reads still share one request.
    const own = browser();
    await Promise.all(
      Array.from({ length: 12 }, () =>
        client.session.current.query().catch(() => undefined),
      ),
    );
    expect(own).toHaveLength(1);
  });

  it("is asked in a body once its input is too long for an address", async () => {
    const asked = browser();
    const client = createClient();
    const read = (count: number) =>
      client.rows.read
        .query({
          tableId: "00000000-0000-4000-8000-000000000001",
          limit: 100,
          filter: {
            conjunction: "or",
            conditions: Array.from({ length: count }, (_, index) => ({
              column: "city",
              op: "contains" as const,
              value: `Saint-Étienne ${String(index)}`,
            })),
          },
        })
        .catch(() => undefined);
    await read(2);
    expect(asked[0]?.url).toContain("/trpc/rows.read?batch=1");
    // As many conditions as a filter takes.
    await read(100);
    expect(asked).toHaveLength(2);
    expect(asked[1]?.url).toBe("/trpc/rows.read");
    expect(asked[1]?.init?.method).toBe("POST");
    expect(asked[1]?.init?.priority).toBe("high");
    const sent = JSON.parse(asked[1]?.init?.body as string) as {
      filter: { conditions: unknown[] };
    };
    expect(sent.filter.conditions).toHaveLength(100);
  });

  it("is measured as an address writes it, and a change never is one", () => {
    const input = { search: "é".repeat(1_000) };
    expect(isLongRead({ type: "query", input })).toBe(true);
    expect(isLongRead({ type: "mutation", input })).toBe(false);
    expect(
      isLongRead({ type: "query", input: { search: "e".repeat(1_000) } }),
    ).toBe(false);
    expect(isLongRead({ type: "query", input: undefined })).toBe(false);
  });

  it("knows a public link's calls by their name", () => {
    expect(isLinkCall({ path: "share.rows" })).toBe(true);
    expect(isLinkCall({ path: "share.open" })).toBe(true);
    expect(isLinkCall({ path: "catalog.shares" })).toBe(false);
    expect(isLinkCall({ path: "rows.read" })).toBe(false);
  });

  it("says when nobody is at the page that sends it", async () => {
    const asked = browser();
    const unattended = async () => {
      await createClient()
        .session.current.query()
        .catch(() => undefined);
      return new Headers(asked.at(-1)?.init?.headers).get(UNATTENDED_HEADER);
    };
    expect(await unattended()).toBeNull();
    attendance.sign(Date.now() - 600_000);
    expect(await unattended()).toBe("1");
    attendance.sign();
    expect(await unattended()).toBeNull();
    attendance.unwatched();
  });

  it("is not what a change is: it keeps the browser's own rank", async () => {
    const asked = browser();
    await createClient()
      .auth.logout.mutate()
      .catch(() => undefined);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.init?.method).toBe("POST");
    expect(asked[0]?.init?.priority).toBeUndefined();
  });
});

describe("a change that outlives its page", () => {
  /** A fetch that answers when told, and notes what it was asked. */
  function held() {
    const asked: Array<RequestInit | undefined> = [];
    const answers: Array<() => void> = [];
    const send = (_url: RequestInfo | URL, init?: RequestInit) => {
      asked.push(init);
      return new Promise<Response>((resolve) => {
        answers.push(() => resolve(new Response("{}")));
      });
    };
    return { asked, answers, send };
  }

  it("asks the browser to finish a small change", async () => {
    const { asked, answers, send } = held();
    const sent = outlivingFetch(send)("/trpc/rows.updateMany", {
      method: "POST",
      body: JSON.stringify({ name: "Alpha" }),
    });
    expect(asked[0]?.keepalive).toBe(true);
    answers[0]?.();
    await sent;
  });

  it("sends what the browser would not keep as any request", async () => {
    const { asked, answers, send } = held();
    const fetchOut = outlivingFetch(send);
    const large = fetchOut("/trpc/rows.insertMany", {
      method: "POST",
      body: "x".repeat(KEEPALIVE_BUDGET_BYTES + 1),
    });
    const read = fetchOut("/trpc/rows.read?input=%7B%7D", { method: "GET" });
    expect(asked.map((init) => init?.keepalive)).toEqual([
      undefined,
      undefined,
    ]);
    for (const answer of answers) answer();
    await Promise.all([large, read]);
  });

  it("asks before the page is left while a change it would cut is sent", async () => {
    const { answers, send } = held();
    const fetchOut = outlivingFetch(send);
    const small = fetchOut("/trpc/rows.updateMany", {
      method: "POST",
      body: JSON.stringify({ name: "Alpha" }),
    });
    const read = fetchOut("/trpc/rows.read?input=%7B%7D", { method: "GET" });
    expect(hasUnsentChanges()).toBe(false);
    const large = fetchOut("/trpc/rows.insertMany", {
      method: "POST",
      body: "x".repeat(KEEPALIVE_BUDGET_BYTES + 1),
    });
    expect(hasUnsentChanges()).toBe(true);
    for (const answer of answers) answer();
    await Promise.all([small, read, large]);
    expect(hasUnsentChanges()).toBe(false);
  });

  it("keeps no more than the browser allows in flight, then frees it", async () => {
    const { asked, answers, send } = held();
    const fetchOut = outlivingFetch(send);
    const half = {
      method: "POST",
      body: "x".repeat(Math.floor(KEEPALIVE_BUDGET_BYTES / 2) + 1),
    };
    const first = fetchOut("/trpc/a", half);
    const second = fetchOut("/trpc/b", half);
    expect(asked.map((init) => init?.keepalive)).toEqual([true, undefined]);
    answers[0]?.();
    await first;
    const third = fetchOut("/trpc/c", half);
    expect(asked[2]?.keepalive).toBe(true);
    answers[1]?.();
    answers[2]?.();
    await Promise.all([second, third]);
  });

  it("leaves a failure's report its share of the budget", async () => {
    // A report already in flight (some 7 KB) and a change that would
    // fill what is left together past 64 KiB: the change goes without
    // keepalive, so the browser does not refuse either.
    const heldForReport = 7_000;
    expect(reserveKeepalive(heldForReport)).toBe(true);
    const { asked, answers, send } = held();
    const fetchOut = outlivingFetch(send);
    const almost = fetchOut("/trpc/rows.updateMany", {
      method: "POST",
      body: "x".repeat(KEEPALIVE_BUDGET_BYTES - heldForReport + 1),
    });
    expect(asked[0]?.keepalive).toBeUndefined();
    answers[0]?.();
    await almost;
    releaseKeepalive(heldForReport);
  });
});

describe("a call the server refuses before its procedure runs", () => {
  it("reaches its caller with the server's code, a read and a change alike", async () => {
    // The address's rate limit, as the server says it: an HTTP route's
    // refusal, not the envelope the procedures answer in.
    const fetch = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: "Too many requests from this address",
            code: "rate_limited",
          }),
          { status: 429, headers: { "content-type": "application/json" } },
        ),
      );
    vi.stubGlobal("window", { fetch });
    const client = createClient();
    const read: unknown = await client.session.current
      .query()
      .catch((cause: unknown) => cause);
    const change: unknown = await client.auth.logout
      .mutate()
      .catch((cause: unknown) => cause);
    for (const failure of [read, change]) {
      expect(refusedAs(failure, "rate_limited")).toBe(true);
      // Not a connection lost: the page would say to check it.
      expect(unreached(failure)).toBe(false);
    }
  });
});

describe("a call refused for want of a session", () => {
  const sessionKey = reads.session.current.queryKey();
  afterEach(() => queryClient.clear());

  /** Whether the page asks again who is signed in, once refused so. */
  async function asksWho(code: string): Promise<boolean | undefined> {
    const refusal = new Response(JSON.stringify({ error: "Refused", code }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
    vi.stubGlobal("window", { fetch: () => Promise.resolve(refusal) });
    const failure: unknown = await createClient()
      .rows.updateMany.mutate({ tableId: "t", updates: [] })
      .catch((cause: unknown) => cause);
    expect(refusedAs(failure, code as never)).toBe(true);
    return queryClient.getQueryState(sessionKey)?.isInvalidated;
  }

  it("has the page that holds one read it again, and no other", async () => {
    expect(await asksWho("unauthenticated")).toBeUndefined();
    queryClient.setQueryData(sessionKey, { id: "u1" } as never);
    expect(await asksWho("rate_limited")).toBe(false);
    expect(await asksWho("unauthenticated")).toBe(true);
  });
});

describe("a read that fails", () => {
  /** How many times the page asks for a read that always fails this way. */
  async function asked(cause: Error): Promise<number> {
    const read = vi.fn(() => Promise.reject(cause));
    await queryClient
      .query({
        queryKey: ["fails", cause.message],
        queryFn: read,
        retry: queryClient.getDefaultOptions().queries?.retry,
        retryDelay: 0,
      })
      .catch(() => undefined);
    queryClient.clear();
    return read.mock.calls.length;
  }

  it("is asked once more when nothing answered", async () => {
    expect(await asked(new Unreached())).toBe(2);
  });

  it("is said at once when the server refused it", async () => {
    expect(await asked(new RefusedBeforeCall("unknown_workspace"))).toBe(1);
  });
});
