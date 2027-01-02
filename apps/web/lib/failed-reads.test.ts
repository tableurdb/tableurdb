import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RefusedBeforeCall, Unreached } from "./reach";
import { answersLater, retryFailedReads, unreadable } from "./failed-reads";
import { ROOT, sources } from "./source-files.test-helpers";

const clients: QueryClient[] = [];

function newClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

/** A read a screen shows, failing first when `failsFirst`. */
async function shown(client: QueryClient, key: string, failsFirst: boolean) {
  const answers = { count: 0 };
  const read = vi.fn(() => {
    answers.count += 1;
    return failsFirst && answers.count === 1
      ? Promise.reject(new Error("unreachable"))
      : Promise.resolve(key);
  });
  const observer = new QueryObserver(client, {
    queryKey: [key],
    queryFn: read,
  });
  const leave = observer.subscribe(() => undefined);
  await vi.waitFor(() => {
    expect(observer.getCurrentResult().status).not.toBe("pending");
  });
  return { read, observer, leave };
}

describe("retryFailedReads", () => {
  it("asks again every read on screen that failed, and only those", async () => {
    const client = newClient();
    const tokens = await shown(client, "tokens", true);
    const preferences = await shown(client, "preferences", true);
    const catalog = await shown(client, "catalog", false);
    expect(tokens.observer.getCurrentResult().status).toBe("error");
    expect(preferences.observer.getCurrentResult().status).toBe("error");

    await retryFailedReads(client);

    expect(tokens.read).toHaveBeenCalledTimes(2);
    expect(preferences.read).toHaveBeenCalledTimes(2);
    expect(tokens.observer.getCurrentResult().data).toBe("tokens");
    expect(preferences.observer.getCurrentResult().data).toBe("preferences");
    expect(catalog.read).toHaveBeenCalledTimes(1);
  });

  it("keeps to the failures it is given", async () => {
    const client = newClient();
    const tokens = await shown(client, "tokens", true);
    await retryFailedReads(client, () => false);
    expect(tokens.read).toHaveBeenCalledTimes(1);
    await retryFailedReads(
      client,
      (error) => error instanceof Error && error.message === "unreachable",
    );
    expect(tokens.read).toHaveBeenCalledTimes(2);
  });

  it("leaves a failed read no screen shows any more", async () => {
    const client = newClient();
    const left = await shown(client, "left", true);
    expect(left.observer.getCurrentResult().status).toBe("error");
    left.leave();

    await retryFailedReads(client);

    expect(left.read).toHaveBeenCalledTimes(1);
  });
});

describe("unreadable", () => {
  /** A read that answers `first`, then fails as told when made again. */
  async function readAgain(
    first: unknown,
    failure: unknown,
    kept?: (error: unknown) => boolean,
  ) {
    const client = newClient();
    const read = vi.fn<() => Promise<unknown>>();
    if (first === undefined) read.mockRejectedValue(failure);
    else read.mockResolvedValueOnce(first).mockRejectedValue(failure);
    const observer = new QueryObserver(client, {
      queryKey: ["read"],
      queryFn: read,
    });
    observer.subscribe(() => undefined);
    await vi.waitFor(() => {
      expect(observer.getCurrentResult().status).not.toBe("pending");
    });
    if (first !== undefined) {
      expect(unreadable(observer.getCurrentResult() as never)).toBe(false);
      await observer.refetch();
    }
    expect(observer.getCurrentResult().isError).toBe(true);
    return unreadable(observer.getCurrentResult() as never, kept);
  }

  it("keeps what was read while the server is away, or in maintenance", async () => {
    expect(await readAgain("page", new Unreached())).toBe(false);
    expect(
      await readAgain("page", new RefusedBeforeCall("instance_maintenance")),
    ).toBe(false);
  });

  it("gives it up when refused, and has nothing before a first answer", async () => {
    expect(await readAgain("page", new RefusedBeforeCall("not_found"))).toBe(
      true,
    );
    expect(await readAgain("page", new RefusedBeforeCall("reads_busy"))).toBe(
      true,
    );
    expect(await readAgain(undefined, new Unreached())).toBe(true);
  });

  it("keeps a figure through what passes, where its page says so", async () => {
    for (const code of [
      "database_busy",
      "database_unreachable",
      "rate_limited",
      "instance_maintenance",
    ] as const) {
      const failure = new RefusedBeforeCall(code);
      expect(await readAgain("figure", failure, answersLater)).toBe(false);
    }
    expect(await readAgain("figure", new Unreached(), answersLater)).toBe(
      false,
    );
    // Of what was asked itself: what it had may be nobody's to read now.
    const gone = new RefusedBeforeCall("not_found");
    expect(await readAgain("figure", gone, answersLater)).toBe(true);
    const slow = new RefusedBeforeCall("source_timeout");
    expect(await readAgain("figure", slow, answersLater)).toBe(true);
  });

  it("keeps the page that leaves for the sign-in, its session over", async () => {
    const over = new RefusedBeforeCall("unauthenticated");
    expect(await readAgain("page", over)).toBe(false);
    expect(await readAgain("figure", over, answersLater)).toBe(false);
    expect(await readAgain(undefined, over)).toBe(true);
  });

  // `if (read.isError) return <LoadFailed …/>` takes a whole page away for
  // one read made again in vain.
  const GIVEN_UP =
    /if \((?:[^()]*&& )?(\w+)\.isError\)\s*\{?\s*return (?:\(\s*<div[^>]*>\s*(?:\{back\}\s*)?)?<LoadFailed/g;

  it("is what a page asks before it gives itself up", () => {
    const found = (text: string) =>
      [...text.matchAll(GIVEN_UP)]
        .filter(([, read = ""]) => !text.includes(`if (!${read}.data`))
        .map(([taken]) => taken.split("\n")[0]);
    expect(
      found("if (list.isError) {\n  return <LoadFailed error={list.error} />;"),
    ).toHaveLength(1);
    expect(
      sources(join(ROOT, "apps/web/components")).flatMap((file) =>
        found(readFileSync(file, "utf8")).map(
          (taken) => `${relative(ROOT, file)}: ${taken ?? ""}`,
        ),
      ),
    ).toEqual([]);
  });
});
