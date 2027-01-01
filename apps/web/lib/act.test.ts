import { describe, expect, it, vi } from "vitest";
import { TRPCClientError } from "@trpc/client";
import { actOnce, sayAndReport } from "./act";
import { failureReporter } from "./report-failure";
import { SubmitGuard } from "./submit-guard";

function pending() {
  let finish: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

describe("actOnce", () => {
  it("runs the action, then reads the page again, and says it went through", async () => {
    const guard = new SubmitGuard();
    const order: string[] = [];
    const say = vi.fn();
    const done = await actOnce(
      (send) => guard.run(send),
      () => Promise.resolve(order.push("action")),
      () => Promise.resolve(order.push("after")),
      say,
    );
    expect(done).toBe(true);
    expect(order).toEqual(["action", "after"]);
    expect(say).not.toHaveBeenCalled();
  });

  it("drops a second click while the first is under way", async () => {
    const guard = new SubmitGuard();
    const { promise, finish } = pending();
    const action = vi.fn(() => promise);
    const first = actOnce(
      (send) => guard.run(send),
      action,
      undefined,
      vi.fn(),
    );
    const second = actOnce(
      (send) => guard.run(send),
      action,
      undefined,
      vi.fn(),
    );
    expect(await second).toBe(false);
    finish();
    expect(await first).toBe(true);
    expect(action).toHaveBeenCalledOnce();
  });

  it("says a refusal, reads again what the page shows, and takes the next click", async () => {
    const guard = new SubmitGuard();
    const refused = new Error("refused");
    const say = vi.fn();
    const after = vi.fn(() => Promise.resolve());
    const done = await actOnce(
      (send) => guard.run(send),
      () => Promise.reject(refused),
      after,
      say,
    );
    expect(done).toBe(false);
    expect(say).toHaveBeenCalledWith(refused);
    expect(after).toHaveBeenCalledOnce();
    expect(say).toHaveBeenCalledOnce();
    const action = vi.fn(() => Promise.resolve());
    expect(
      await actOnce((send) => guard.run(send), action, undefined, say),
    ).toBe(true);
    expect(action).toHaveBeenCalledOnce();
  });
});

describe("what kept an action from going through", () => {
  const told = () => {
    const sent: Array<{ kind: string; message: string }> = [];
    const report = failureReporter(
      (failure) => sent.push(failure),
      () => "/admin",
    );
    return { sent, report };
  };

  it("is said, and told to the instance when the page itself failed", () => {
    const { sent, report } = told();
    const show = vi.fn();
    sayAndReport(
      new TypeError("rows is undefined"),
      () => "Said",
      show,
      report,
    );
    expect(show).toHaveBeenCalledWith("Said");
    expect(sent).toMatchObject([
      { kind: "error", message: "rows is undefined", path: "/admin" },
    ]);
  });

  it("is said and nothing more when the server refused", () => {
    const { sent, report } = told();
    const show = vi.fn();
    sayAndReport(
      new TRPCClientError("no_row"),
      () => "Not there",
      show,
      report,
    );
    expect(show).toHaveBeenCalledWith("Not there");
    expect(sent).toEqual([]);
  });
});
