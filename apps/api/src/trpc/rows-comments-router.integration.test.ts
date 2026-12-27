/**
 * Comments on rows, through the real router on a migrated database: how
 * many each row holds, as the grid shows beside it, a comment changed by
 * its author alone, which tells whoever it names anew, and the pages open
 * on the table told of each change.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  joinBase,
  signUpProved,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("comments counted and changed", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const recorder = recordingBus();
  const browser = browserFactory({
    db: () => db,
    env,
    hub,
    bus: () => recorder.bus,
  });
  const owner = browser();
  const author = browser();
  const colleague = browser();
  const viewer = browser();
  const stranger = browser();
  let viewerId = "";
  let tableId = "";
  let otherTableId = "";
  let first = "";
  let second = "";
  let otherRow = "";

  const account = (who: string, displayName: string) => ({
    email: `${who}-${suffix}@example.org`,
    displayName,
    password: PASSWORD,
  });

  const thread = async (rowId: string) =>
    (await owner.call().rows.comments({ tableId, rowId })).comments;

  const mentionsOf = async (commentId: string) =>
    (
      await viewer.call().notifications.list({ limit: 50 })
    ).notifications.filter(
      (item) => item.kind === "mention" && item.commentId === commentId,
    ).length;

  beforeAll(async () => {
    const created = await createTestDatabase("rows_comments_router");
    db = created.db;
    close = created.close;
    await owner.signUpFirst(account("owner", "Olive Owner"));
    await enrollTotp(owner);
    const baseId = (await owner.call().catalog.createBase({ name: "Lab" })).id;
    const table = async (name: string) =>
      (
        await owner.call().catalog.createTable({
          baseId,
          name,
          columns: [{ name: "ref", label: "Ref", fieldType: "text" }],
        })
      ).id;
    tableId = await table("Samples");
    otherTableId = await table("Batches");
    const row = async (inTable: string, ref: string) =>
      (await owner.call().rows.insert({ tableId: inTable, values: { ref } }))
        .id;
    first = await row(tableId, "first");
    second = await row(tableId, "second");
    otherRow = await row(otherTableId, "elsewhere");
    for (const [page, who, name, role] of [
      [author, "author", "Ann Author", "commenter"],
      [colleague, "colleague", "Cole Colleague", "commenter"],
      [viewer, "viewer", "Vera Viewer", "viewer"],
    ] as const) {
      const userId = await signUpProved(page, db, account(who, name));
      await joinBase(db, { baseId, userId, role });
      if (page === viewer) viewerId = userId;
    }
    await signUpProved(stranger, db, account("stranger", "Sam Stranger"));
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("counts each row's comments, leaving out a deleted one and a row with none", async () => {
    for (const body of ["One", "Two"]) {
      await author.call().rows.addComment({ tableId, rowId: first, body });
    }
    const gone = await author
      .call()
      .rows.addComment({ tableId, rowId: second, body: "Withdrawn" });
    await author.call().rows.deleteComment({ commentId: gone.id });
    await owner
      .call()
      .rows.addComment({ tableId: otherTableId, rowId: otherRow, body: "Hi" });
    const counted = await viewer
      .call()
      .rows.commentCounts({ tableId, rowIds: [first, second] });
    expect(counted).toEqual({ counts: { [first]: 2 }, cells: {} });
    // A row of another table is counted on its own table only.
    expect(
      await viewer.call().rows.commentCounts({ tableId, rowIds: [otherRow] }),
    ).toEqual({ counts: {}, cells: {} });
    expect(
      await viewer
        .call()
        .rows.commentCounts({ tableId: otherTableId, rowIds: [otherRow] }),
    ).toEqual({ counts: { [otherRow]: 1 }, cells: {} });
  });

  it("counts nothing for someone who does not read the table", async () => {
    expect(
      await errorCode(
        stranger.call().rows.commentCounts({ tableId, rowIds: [first] }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        browser()
          .call()
          .rows.commentCounts({ tableId, rowIds: [first] }),
      ),
    ).toBe("UNAUTHORIZED");
  });

  it("lets a comment's author change what it says", async () => {
    const made = await author
      .call()
      .rows.addComment({ tableId, rowId: second, body: "Label is wrong" });
    expect(
      (await thread(second)).find((item) => item.id === made.id)?.updatedAt,
    ).toBeNull();
    expect(
      await author
        .call()
        .rows.updateComment({ commentId: made.id, body: "Label fixed" }),
    ).toEqual({ ok: true });
    const changed = (await thread(second)).find((item) => item.id === made.id);
    expect(changed?.body).toBe("Label fixed");
    expect(changed?.updatedAt).toEqual(expect.any(String));
  });

  it("tells the table's open pages of each change, and of none refused", async () => {
    // What the pages hear on the table's channel while `act` runs.
    const told = async (act: () => Promise<unknown>) => {
      const from = recorder.published.length;
      await act();
      return recorder.published
        .slice(from)
        .filter(({ channel }) => channel === `grid:${tableId}`)
        .map(({ message }) => message);
    };
    const once = [{ type: "comments", channel: tableId }];
    let commentId = "";
    const write = async (parentId?: string) => {
      const comment = { tableId, rowId: second, body: "Weighed", parentId };
      commentId = (await author.call().rows.addComment(comment)).id;
    };
    expect(await told(() => write())).toEqual(once);
    const opened = commentId;
    expect(await told(() => write(opened))).toEqual(once);
    const mine = author.call().rows;
    expect(
      await told(() =>
        mine.updateComment({ commentId, body: "Weighed twice" }),
      ),
    ).toEqual(once);
    for (const resolved of [true, false]) {
      expect(
        await told(() => mine.resolveComment({ commentId: opened, resolved })),
      ).toEqual(once);
    }
    expect(
      await told(() =>
        errorCode(colleague.call().rows.deleteComment({ commentId })),
      ),
    ).toEqual([]);
    expect(await told(() => mine.deleteComment({ commentId }))).toEqual(once);
  });

  it("tells someone a change names anew, and not again those named before", async () => {
    const made = await author
      .call()
      .rows.addComment({ tableId, rowId: first, body: "Who checks this?" });
    const named = `@[Vera Viewer](${viewerId})`;
    await author
      .call()
      .rows.updateComment({ commentId: made.id, body: `${named} checks this` });
    expect(await mentionsOf(made.id)).toBe(1);
    await author.call().rows.updateComment({
      commentId: made.id,
      body: `${named} checks this, today`,
    });
    expect(await mentionsOf(made.id)).toBe(1);
  });

  it("tells everyone who speaks in a thread of a reply, but who left it", async () => {
    const say = async (who: typeof author, body: string, parentId?: string) =>
      (
        await who
          .call()
          .rows.addComment({ tableId, rowId: first, body, parentId })
      ).id;
    const told = async (who: typeof author, commentId: string) =>
      (await who.call().notifications.list({ limit: 50 })).notifications
        .filter((item) => item.commentId === commentId)
        .map((item) => [item.kind, item.data?.thread]);
    const began = await say(author, "Is the label right?");
    const answer = await say(colleague, "It is not", began);
    expect(await told(author, answer)).toEqual([["reply", undefined]]);
    // Whoever began it answers: the colleague heard nothing of it.
    const back = await say(author, "What should it say?", began);
    expect(await told(colleague, back)).toEqual([["reply", "joined"]]);
    expect(await told(author, back)).toEqual([]);
    const third = await say(owner, "The lot's number", began);
    expect(await told(author, third)).toEqual([["reply", undefined]]);
    expect(await told(colleague, third)).toEqual([["reply", "joined"]]);
    expect(await told(viewer, third)).toEqual([]);
    // All they said there deleted, they are out of it.
    await colleague.call().rows.deleteComment({ commentId: answer });
    const last = await say(author, "Done", began);
    expect(await told(colleague, last)).toEqual([]);
    expect(await told(owner, last)).toEqual([["reply", "joined"]]);
  });

  it("changes no one else's comment, the base's owner's included", async () => {
    const made = await author
      .call()
      .rows.addComment({ tableId, rowId: first, body: "Mine to say" });
    const change = { commentId: made.id, body: "Not theirs to say" };
    expect(await errorCode(colleague.call().rows.updateComment(change))).toBe(
      "access_denied",
    );
    expect(await errorCode(owner.call().rows.updateComment(change))).toBe(
      "access_denied",
    );
    // Who may not comment at all, and who holds no role in the base.
    expect(await errorCode(viewer.call().rows.updateComment(change))).toBe(
      "access_denied",
    );
    expect(await errorCode(stranger.call().rows.updateComment(change))).toBe(
      "no_row",
    );
    expect(
      await errorCode(
        author.call().rows.updateComment({
          commentId: "00000000-0000-4000-8000-000000000003",
          body: "Nothing there",
        }),
      ),
    ).toBe("no_row");
    expect(
      (await thread(first)).find((item) => item.id === made.id)?.body,
    ).toBe("Mine to say");
  });

  it("changes no comment once deleted", async () => {
    const made = await author
      .call()
      .rows.addComment({ tableId, rowId: second, body: "Soon gone" });
    await author.call().rows.deleteComment({ commentId: made.id });
    expect(
      await errorCode(
        author
          .call()
          .rows.updateComment({ commentId: made.id, body: "Back again" }),
      ),
    ).toBe("access_denied");
    const kept = (await thread(second)).find((item) => item.id === made.id);
    expect(kept).toMatchObject({ deleted: true, body: "" });
  });

  it("deletes no one else's comment, but for who manages the base", async () => {
    const made = await author
      .call()
      .rows.addComment({ tableId, rowId: first, body: "Theirs to keep" });
    const removal = { commentId: made.id };
    expect(await errorCode(colleague.call().rows.deleteComment(removal))).toBe(
      "access_denied",
    );
    expect(
      (await thread(first)).find((item) => item.id === made.id),
    ).toMatchObject({ deleted: false, body: "Theirs to keep" });
    expect(await errorCode(owner.call().rows.deleteComment(removal))).toBe(
      "ok",
    );
    expect(
      (await thread(first)).find((item) => item.id === made.id),
    ).toMatchObject({ deleted: true, body: "" });
  });

  it("shows a deleted row's comments to no one, and again once it is back", async () => {
    const { id: rowId } = await owner
      .call()
      .rows.insert({ tableId, values: { ref: "discarded" } });
    await author.call().rows.addComment({ tableId, rowId, body: "Broken" });
    const read = (page: typeof viewer) =>
      errorCode(page.call().rows.comments({ tableId, rowId }));
    expect(await read(viewer)).toBe("ok");
    await owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    expect(await read(viewer)).toBe("no_row");
    expect(await read(owner)).toBe("no_row");
    await owner.call().rows.restore({ tableId, rowIds: [rowId] });
    expect((await thread(rowId)).map((item) => item.body)).toEqual(["Broken"]);
  });

  it("answers only a first comment of the same row, still there", async () => {
    const opened = await author
      .call()
      .rows.addComment({ tableId, rowId: first, body: "A question" });
    const reply = (inTable: string, rowId: string, parentId: string) =>
      errorCode(
        colleague.call().rows.addComment({
          tableId: inTable,
          rowId,
          body: "An answer",
          parentId,
        }),
      );
    // Its thread is on another row, or in another table.
    expect(await reply(tableId, second, opened.id)).toBe("invalid_comment");
    expect(await reply(otherTableId, otherRow, opened.id)).toBe(
      "invalid_comment",
    );
    expect(await reply(tableId, first, opened.id)).toBe("ok");
    const answer = (await thread(first)).find(
      (item) => item.parentId === opened.id,
    );
    expect(answer?.body).toBe("An answer");
    // No answer to an answer, nor to a comment deleted.
    expect(await reply(tableId, first, answer?.id ?? "")).toBe(
      "invalid_comment",
    );
    await author.call().rows.deleteComment({ commentId: opened.id });
    expect(await reply(tableId, first, opened.id)).toBe("invalid_comment");
  });
});
