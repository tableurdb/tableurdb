/**
 * A change proposed to a row (ADR 0237), through the real router: who
 * proposes, what each person reads of it, who applies it and as whom, and
 * what becomes of it when a field goes for good or its author is erased.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ceilingOf, MAX_OPEN_PROPOSALS } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApiToken } from "../auth/tokens.js";
import { setTableAcl } from "../data/acl.js";
import { freeFormerNames } from "../data/former-fields.test-helpers.js";
import { ERASED_USER_ID, eraseAccount } from "../data/erasure.js";
import { grantMember, splitBaseRole } from "../data/members.js";
import { addColumn, insertBase, insertTable } from "../data/schema-ops.js";
import { purgeItem, trashColumn } from "../data/trash.js";
import { DiskStore } from "../files/disk.js";
import { findLiveTable } from "../services/rows.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { errorCode, plainBrowsers } from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

/** Every field read; `cost` hidden. A rule hides what it does not name. */
const fieldsWith = (access: "read" | "write") => [
  ...["title", "effort", "who", "doc", "sum"].map((column) => ({
    column,
    access,
  })),
  { column: "cost", access: "hide" as const },
];

/** A table's waiting proposals listed at once. */
const MAX_PROPOSALS_LISTED = ceilingOf("proposals.listed");

describe("a change proposed to a row", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let folder = "";
  const page = plainBrowsers(() => db)();
  const people = { owner: "", editor: "", commenter: "", viewer: "" };
  const tokens = { ...people };
  type Who = keyof typeof people;
  let baseId = "";
  let tableId = "";
  let rowId = "";

  const as = (who: Who) =>
    page.call({ authorization: `Bearer ${tokens[who]}` });
  const list = async (who: Who, of = rowId) =>
    (await as(who).rows.proposals({ tableId, rowId: of })).proposals;
  const propose = (
    who: Who,
    values: Record<string, unknown>,
    note?: string,
    of = rowId,
  ) =>
    as(who).rows.propose({
      tableId,
      rowId: of,
      values: values as Record<string, string>,
      ...(note === undefined ? {} : { note }),
    });
  const accept = (
    who: Who,
    proposalId: string,
    seen: Record<string, unknown>,
  ) =>
    as(who).rows.acceptProposal({
      proposalId,
      seen: seen as Record<string, string>,
    });
  const held = async (of = rowId) => {
    const { rows } = await as("owner").rows.get({ tableId, rowIds: [of] });
    const row = rows[0];
    if (!row) throw new Error("no row");
    return row as Record<string, unknown>;
  };
  /** What the bell holds of proposals, by person: the state each was told. */
  const told = async () => {
    const rows = await db
      .selectFrom("notifications")
      .select(["userId", "data", "actorId"])
      .where("kind", "=", "proposal")
      .orderBy("createdAt")
      .orderBy("id")
      .execute();
    const names = new Map(
      Object.entries(people).map(([name, id]) => [id, name]),
    );
    return rows
      .map(
        (row) =>
          `${names.get(row.userId)}:${(row.data as { state: string }).state}:${names.get(row.actorId ?? "")}`,
      )
      .sort();
  };
  const clear = async () => {
    await db.deleteFrom("rowProposals").execute();
    await db.deleteFrom("notifications").execute();
    await as("owner").rows.updateMany({
      tableId,
      updates: [
        { rowId, values: { title: "Pump", effort: 1, cost: 100, who: null } },
      ],
    });
  };

  beforeAll(async () => {
    const created = await createTestDatabase("row_proposals");
    db = created.db;
    close = created.close;
    folder = await mkdtemp(join(tmpdir(), "tableurdb-proposals-"));
    for (const who of Object.keys(people) as Who[]) {
      people[who] = (
        await db
          .insertInto("users")
          .values({ email: `${who}-${suffix}@example.org`, displayName: who })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      tokens[who] = (
        await createApiToken(db, people[who], who, { days: 1 })
      ).token;
    }
    await writeSettings(db, people.owner, { mfaScope: "admins" });
    baseId = (await insertBase(db, people.owner, { name: "Plant" })).id;
    tableId = (
      await insertTable(db, people.owner, {
        baseId,
        name: "Machines",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "effort", label: "Effort", fieldType: "number" },
          { name: "cost", label: "Cost", fieldType: "number" },
          { name: "who", label: "Who", fieldType: "user" },
          { name: "doc", label: "Doc", fieldType: "attachment" },
          {
            name: "sum",
            label: "Sum",
            fieldType: "formula",
            formulaSource: "1 + 1",
          },
        ],
      })
    ).id;
    for (const role of ["editor", "commenter", "viewer"] as const) {
      await grantMember(db, people.owner, {
        baseId,
        email: `${role}-${suffix}@example.org`,
        role,
      });
      await splitBaseRole(db, people.owner, { baseId, userId: people[role] });
      await setTableAcl(db, people.owner, {
        tableId,
        userId: people[role],
        rowFilter: null,
        columns: fieldsWith(role === "editor" ? "write" : "read"),
        viewIds: null,
      });
    }
    rowId = (
      await as("owner").rows.insert({
        tableId,
        values: { title: "Pump", effort: 1, cost: 100 },
      })
    ).id;
  }, 120_000);

  afterEach(clear);

  afterAll(async () => {
    await close?.();
    await rm(folder, { recursive: true, force: true });
  });

  it("is made by who may comment, writes nothing in the row, and is told to who may write it", async () => {
    const { id } = await propose(
      "commenter",
      { title: "Pump 2", effort: 1 },
      "  The plate says 2.  ",
    );
    expect(await held()).toMatchObject({ title: "Pump", effort: "1" });
    expect(await list("editor")).toEqual([
      expect.objectContaining({
        id,
        proposedBy: people.commenter,
        proposedByName: "commenter",
        // The effort it named is the row's own: nothing to propose there.
        values: { title: "Pump 2" },
        partial: false,
        note: "The plate says 2.",
        decision: null,
        decidedAt: null,
      }),
    ]);
    expect(await told()).toEqual([
      "editor:made:commenter",
      "owner:made:commenter",
    ]);
    expect(await errorCode(propose("viewer", { title: "Mine" }))).toBe(
      "access_denied",
    );
    expect(
      (await as("viewer").rows.proposalCounts({ tableId, rowIds: [rowId] }))
        .counts,
    ).toEqual({ [rowId]: 1 });
  });

  it("refuses what changes nothing, a field nobody writes, a file, a field unknown or hidden, a value its field refuses", async () => {
    const refused = async (values: Record<string, unknown>, who: Who) =>
      errorCode(propose(who, values));
    expect(await refused({ title: "Pump", effort: "1.0" }, "commenter")).toBe(
      "proposal_empty",
    );
    expect(await refused({}, "commenter")).toBe("proposal_empty");
    expect(await refused({ sum: 4 }, "commenter")).toBe("proposal_field");
    expect(await refused({ doc: ["some-key"] }, "commenter")).toBe(
      "proposal_field",
    );
    expect(await refused({ nowhere: "x" }, "commenter")).toBe("unknown_column");
    // Hidden from them: as unknown as a field that is not there.
    expect(await refused({ cost: 1 }, "commenter")).toBe("unknown_column");
    expect(await refused({ effort: "many" }, "commenter")).toBe("invalid_cell");
    expect(await list("owner")).toEqual([]);
    expect(await told()).toEqual([]);
  });

  it("is accepted by who may write the row: written as theirs, and the proposer told", async () => {
    const { id } = await propose("commenter", { title: "Pump 2", effort: 3 });
    await db.deleteFrom("notifications").execute();
    expect(
      await errorCode(accept("commenter", id, { title: "Pump", effort: "1" })),
    ).toBe("access_denied");
    await accept("editor", id, { title: "Pump", effort: "1" });
    expect(await held()).toMatchObject({ title: "Pump 2", effort: "3" });
    expect((await list("commenter"))[0]).toMatchObject({
      id,
      decision: "accepted",
      decidedByName: "editor",
    });
    const write = await db
      .selectFrom("auditEvents")
      .select(["userId", "source"])
      .where("tableId", "=", tableId)
      .where("recordId", "=", rowId)
      .orderBy("occurredAt", "desc")
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    expect(write).toEqual({ userId: people.editor, source: "proposal" });
    expect(await told()).toEqual(["commenter:accepted:editor"]);
    // The first answer stands.
    expect(
      await errorCode(accept("owner", id, { title: "Pump 2", effort: "3" })),
    ).toBe("proposal_decided");
    expect(
      await errorCode(as("editor").rows.declineProposal({ proposalId: id })),
    ).toBe("proposal_decided");
  });

  it("is not written over a value that moved since whoever accepts saw it, nor without what they saw", async () => {
    const { id } = await propose("commenter", { title: "Pump 2", effort: 3 });
    await as("owner").rows.updateMany({
      tableId,
      updates: [{ rowId, values: { effort: 2 } }],
    });
    expect(
      await errorCode(accept("editor", id, { title: "Pump", effort: "1" })),
    ).toBe("row_conflict");
    expect(await errorCode(accept("editor", id, { title: "Pump" }))).toBe(
      "row_conflict",
    );
    expect(await held()).toMatchObject({ title: "Pump", effort: "2" });
    expect((await list("editor"))[0]?.decision).toBeNull();
    await accept("editor", id, { title: "Pump", effort: "2" });
    expect(await held()).toMatchObject({ title: "Pump 2", effort: "3" });
    // A field they did not say they saw is not taken for one seen empty.
    await as("owner").rows.updateMany({
      tableId,
      updates: [{ rowId, values: { cost: null } }],
    });
    const { id: onEmpty } = await propose("owner", { cost: 5 });
    expect(await errorCode(accept("owner", onEmpty, {}))).toBe("row_conflict");
    expect(
      (await list("owner")).find((one) => one.id === onEmpty)?.decision,
    ).toBeNull();
    await accept("owner", onEmpty, { cost: null });
    expect(await held()).toMatchObject({ cost: "5" });
  });

  it("is read without the fields hidden from its reader, who may not accept what they do not read whole", async () => {
    const { id } = await propose("owner", { cost: 900, effort: 2 });
    const { id: hidden } = await propose("owner", { cost: 901 });
    expect(await list("editor")).toEqual([
      expect.objectContaining({ id, values: { effort: 2 }, partial: true }),
    ]);
    expect(await errorCode(accept("editor", id, { effort: "1" }))).toBe(
      "access_denied",
    );
    expect(await errorCode(accept("editor", hidden, {}))).toBe("access_denied");
    // Nor decline it: it would be answered for good by who never read it.
    for (const proposalId of [id, hidden]) {
      expect(
        await errorCode(as("editor").rows.declineProposal({ proposalId })),
      ).toBe("access_denied");
    }
    expect(await held()).toMatchObject({ effort: "1", cost: "100" });
    expect((await list("owner")).map((proposal) => proposal.decision)).toEqual([
      null,
      null,
    ]);
    // Whoever reads it whole accepts it, their own included.
    await accept("owner", id, { cost: "100", effort: "1" });
    expect(await held()).toMatchObject({ effort: "2", cost: "900" });
  });

  it("is declined with a word by who may write the row, and taken back by its author alone", async () => {
    const { id } = await propose("commenter", { title: "Pump 2" });
    const { id: other } = await propose("commenter", { title: "Pump 3" });
    await db.deleteFrom("notifications").execute();
    const decline = (who: Who, proposalId: string) =>
      as(who).rows.declineProposal({ proposalId, answer: " Not ours. " });
    expect(await errorCode(decline("commenter", id))).toBe("access_denied");
    await decline("editor", id);
    expect((await list("commenter")).find((item) => item.id === id)).toEqual(
      expect.objectContaining({
        decision: "declined",
        decidedByName: "editor",
        answer: "Not ours.",
      }),
    );
    expect(await told()).toEqual(["commenter:declined:editor"]);
    const withdraw = (who: Who, proposalId: string) =>
      as(who).rows.withdrawProposal({ proposalId });
    expect(await errorCode(withdraw("editor", other))).toBe("access_denied");
    expect(await errorCode(withdraw("commenter", id))).toBe("proposal_decided");
    await withdraw("commenter", other);
    expect(
      (await list("owner")).map((proposal) => proposal.decision).sort(),
    ).toEqual(["declined", "withdrawn"]);
    expect(await held()).toMatchObject({ title: "Pump" });
    expect(
      (await as("owner").rows.proposalCounts({ tableId, rowIds: [rowId] }))
        .counts,
    ).toEqual({});
  });

  it("is not declined by who may only read one of its fields", async () => {
    const readTitle = (access: "read" | "write") =>
      setTableAcl(db, people.owner, {
        tableId,
        userId: people.editor,
        rowFilter: null,
        columns: fieldsWith("write").map((field) =>
          field.column === "title" ? { column: "title", access } : field,
        ),
        viewIds: null,
      });
    const decline = (proposalId: string) =>
      errorCode(as("editor").rows.declineProposal({ proposalId }));
    const { id } = await propose("commenter", { title: "Pump 2", effort: 3 });
    const { id: theirs } = await propose("commenter", { effort: 4 });
    await readTitle("read");
    try {
      expect(await decline(id)).toBe("access_denied");
      expect(await decline(theirs)).toBe("ok");
    } finally {
      await readTitle("write");
    }
    expect(await decline(id)).toBe("ok");
  });

  it("waits with so many others on a row, and no more", async () => {
    for (let n = 0; n < MAX_OPEN_PROPOSALS; n += 1) {
      await propose("commenter", { title: `Pump ${n}` });
    }
    expect(await errorCode(propose("commenter", { title: "One more" }))).toBe(
      "too_many_proposals",
    );
    const [first] = await list("commenter");
    await as("commenter").rows.withdrawProposal({
      proposalId: first?.id ?? "",
    });
    await propose("commenter", { title: "One more" });
  });

  it("tells nothing of a row a rule hides from its reader, who proposes nothing on it and answers nothing there", async () => {
    const other = (
      await as("owner").rows.insert({ tableId, values: { title: "Valve" } })
    ).id;
    const { id } = await propose(
      "owner",
      { title: "Valve 2" },
      undefined,
      other,
    );
    const pumpsOnly = {
      conjunction: "and" as const,
      conditions: [{ column: "title", op: "is" as const, value: "Pump" }],
    };
    for (const who of ["editor", "commenter"] as const) {
      await setTableAcl(db, people.owner, {
        tableId,
        userId: people[who],
        rowFilter: pumpsOnly,
        columns: fieldsWith(who === "editor" ? "write" : "read"),
        viewIds: null,
      });
    }
    try {
      expect(await errorCode(list("commenter", other))).toBe("access_denied");
      expect(
        (
          await as("commenter").rows.proposalCounts({
            tableId,
            rowIds: [other],
          })
        ).counts,
      ).toEqual({});
      expect(
        await errorCode(propose("commenter", { title: "Mine" }, "x", other)),
      ).toBe("access_denied");
      expect(await errorCode(accept("editor", id, { title: "Valve" }))).toBe(
        "access_denied",
      );
      expect(
        await errorCode(as("editor").rows.declineProposal({ proposalId: id })),
      ).toBe("access_denied");
      expect((await list("owner", other))[0]?.decision).toBeNull();
    } finally {
      for (const who of ["editor", "commenter"] as const) {
        await setTableAcl(db, people.owner, {
          tableId,
          userId: people[who],
          rowFilter: null,
          columns: fieldsWith(who === "editor" ? "write" : "read"),
          viewIds: null,
        });
      }
    }
  });

  it("is counted and listed for a reader only where it names a field they are shown", async () => {
    const counted = async (who: Who) =>
      (await as(who).rows.proposalCounts({ tableId, rowIds: [rowId] })).counts;
    const waiting = async (who: Who) =>
      (await as(who).rows.proposalsWaiting({ tableId })).proposals;
    const { id: unseen } = await propose("owner", { cost: 900 });
    expect(await counted("owner")).toEqual({ [rowId]: 1 });
    expect(await waiting("owner")).toMatchObject([
      {
        id: unseen,
        rowId,
        label: "Pump",
        proposedByName: "owner",
        fields: ["cost"],
      },
    ]);
    // Its one field is hidden from them: it says nothing to them.
    expect(await counted("commenter")).toEqual({});
    expect(await waiting("commenter")).toEqual([]);
    const { id: partly } = await propose("owner", { cost: 800, effort: 4 });
    expect(await counted("commenter")).toEqual({ [rowId]: 1 });
    expect(await waiting("commenter")).toMatchObject([
      { id: partly, fields: ["effort"] },
    ]);
    expect(await counted("owner")).toEqual({ [rowId]: 2 });
  });

  it("is listed with its table's others that wait, the oldest first, while its row is there and its reader's to read", async () => {
    const waiting = async (who: Who) =>
      (await as(who).rows.proposalsWaiting({ tableId })).proposals.map(
        (proposal) => proposal.id,
      );
    const other = (
      await as("owner").rows.insert({ tableId, values: { title: "Valve" } })
    ).id;
    const { id: first } = await propose("commenter", { title: "Pump 2" });
    const { id: onOther } = await propose(
      "commenter",
      { title: "Valve 2" },
      undefined,
      other,
    );
    const { id: answered } = await propose("commenter", { effort: 9 });
    await as("owner").rows.declineProposal({ proposalId: answered });
    expect(await waiting("editor")).toEqual([first, onOther]);
    expect(await errorCode(waiting("viewer"))).toBe("ok");
    // A row a rule hides from its reader, then a row deleted.
    await setTableAcl(db, people.owner, {
      tableId,
      userId: people.commenter,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is", value: "Pump" }],
      },
      columns: fieldsWith("read"),
      viewIds: null,
    });
    try {
      expect(await waiting("commenter")).toEqual([first]);
    } finally {
      await setTableAcl(db, people.owner, {
        tableId,
        userId: people.commenter,
        rowFilter: null,
        columns: fieldsWith("read"),
        viewIds: null,
      });
    }
    await as("owner").rows.deleteMany({ tableId, rowIds: [other] });
    expect(await waiting("editor")).toEqual([first]);
  });

  it("is listed in its own table alone, and names its row by the row's identifier for who is not shown its primary field", async () => {
    const elsewhere = (
      await insertTable(db, people.owner, {
        baseId,
        name: `Spares ${randomBytes(3).toString("hex")}`,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    const there = (
      await as("owner").rows.insert({
        tableId: elsewhere,
        values: { title: "Belt" },
      })
    ).id;
    await as("owner").rows.propose({
      tableId: elsewhere,
      rowId: there,
      values: { title: "Belt 2" },
    });
    // One of the other table, on a row of this one's identifier.
    await db
      .insertInto("rowProposals")
      .values({
        tableId: elsewhere,
        rowId,
        proposedBy: people.owner,
        fieldValues: JSON.stringify({ title: "Belt 3" }),
      })
      .execute();
    const { id } = await propose("owner", { effort: 3 });
    const waiting = async (who: Who) =>
      (await as(who).rows.proposalsWaiting({ tableId })).proposals;
    expect(await waiting("owner")).toMatchObject([{ id, label: "Pump" }]);
    expect(
      (await as("owner").rows.proposalsWaiting({ tableId: elsewhere }))
        .proposals,
    ).toMatchObject([{ rowId: there, label: "Belt" }]);
    // The viewer loses the primary field: the row keeps no name for them.
    const viewerFields = (title: "read" | "hide") => [
      ...fieldsWith("read").filter((field) => field.column !== "title"),
      { column: "title", access: title },
    ];
    await setTableAcl(db, people.owner, {
      tableId,
      userId: people.viewer,
      rowFilter: null,
      columns: viewerFields("hide"),
      viewIds: null,
    });
    try {
      expect(await waiting("viewer")).toMatchObject([{ id, label: rowId }]);
    } finally {
      await setTableAcl(db, people.owner, {
        tableId,
        userId: people.viewer,
        rowFilter: null,
        columns: viewerFields("read"),
        viewIds: null,
      });
    }
  });

  it("is found past a whole part of proposals whose rows are gone, and said to have others past the ceiling", async () => {
    const plant = (count: number, of: string) =>
      db
        .insertInto("rowProposals")
        .values(
          Array.from({ length: count }, () => ({
            tableId,
            rowId: of,
            proposedBy: people.commenter,
            fieldValues: JSON.stringify({ title: "x" }),
          })),
        )
        .execute();
    const waiting = () => as("owner").rows.proposalsWaiting({ tableId });
    const gone = "00000000-0000-7000-8000-000000000001";
    await plant(MAX_PROPOSALS_LISTED, gone);
    const { id } = await propose("commenter", { title: "Pump 2" });
    expect(await waiting()).toMatchObject({
      proposals: [{ id }],
      more: false,
    });
    // More than the list holds: the oldest of them, and the word that others wait.
    await plant(MAX_PROPOSALS_LISTED, rowId);
    const many = await waiting();
    expect(many.proposals).toHaveLength(MAX_PROPOSALS_LISTED);
    expect(many.proposals[0]?.id).toBe(id);
    expect(many.more).toBe(true);
    // Nothing but rows that are gone, for as many parts as are read.
    await db.deleteFrom("rowProposals").execute();
    await plant(MAX_PROPOSALS_LISTED * 5, gone);
    await plant(1, rowId);
    expect(await waiting()).toEqual({ proposals: [], more: true });
  });

  it("loses a field deleted for good, which a field made again under its name does not take up", async () => {
    const table = async () => {
      const found = await findLiveTable(db, tableId);
      if (!found) throw new Error("no table");
      return found;
    };
    const { id: both } = await propose("commenter", { title: "P", effort: 7 });
    const { id: alone } = await propose("commenter", { effort: 8 });
    const { id: columnId } = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "effort")
      .executeTakeFirstOrThrow();
    await trashColumn(db, people.owner, await table(), "effort");
    // In the trash, it is a field nobody reads: nothing is applied whole.
    expect(await list("owner")).toEqual([
      expect.objectContaining({
        id: both,
        values: { title: "P" },
        partial: true,
      }),
    ]);
    expect(await errorCode(accept("owner", both, { title: "Pump" }))).toBe(
      "access_denied",
    );
    await purgeItem(
      { db, files: new DiskStore(folder), log: () => undefined },
      { kind: "column", id: columnId, actorId: people.owner },
    );
    // What named it is asked to take up nothing by itself.
    await freeFormerNames(db);
    await addColumn(db, people.owner, tableId, {
      name: "effort",
      label: "Effort",
      fieldType: "number",
    });
    expect(await list("owner")).toEqual([
      expect.objectContaining({
        id: both,
        values: { title: "P" },
        partial: false,
      }),
    ]);
    expect(
      await db
        .selectFrom("rowProposals")
        .select("id")
        .where("id", "=", alone)
        .execute(),
    ).toEqual([]);
    await accept("owner", both, { title: "Pump" });
    expect(await held()).toMatchObject({ title: "P", effort: null });
  });

  it("follows an option renamed while it waits, and is then written under the new name", async () => {
    const options = (...names: string[]) => ({
      options: names.map((name) => ({ name, color: "gray" })),
    });
    await addColumn(db, people.owner, tableId, {
      name: "kind",
      label: "Kind",
      fieldType: "single_select",
      config: options("Bug", "Idea"),
    });
    const { id: waits } = await propose("owner", { kind: "Bug" });
    const { id: answered } = await propose("owner", {
      kind: "Bug",
      title: "Q",
    });
    await as("owner").rows.declineProposal({ proposalId: answered });
    await as("owner").catalog.updateColumn({
      tableId,
      name: "kind",
      config: options("Defect", "Idea"),
      optionRenames: [{ from: "Bug", to: "Defect" }],
    });
    // The one that waits follows, as the rows do; the one answered says
    // what was proposed then.
    expect(await list("owner")).toEqual([
      expect.objectContaining({
        id: answered,
        values: { kind: "Bug", title: "Q" },
      }),
      expect.objectContaining({ id: waits, values: { kind: "Defect" } }),
    ]);
    await accept("owner", waits, { kind: null });
    expect(await held()).toMatchObject({ kind: "Defect" });
    const table = await findLiveTable(db, tableId);
    if (!table) throw new Error("no table");
    await trashColumn(db, people.owner, table, "kind");
  });

  it("lists every one that waits on a row, however many were answered since", async () => {
    const { id: waits } = await propose("commenter", { title: "Old" });
    const later = Date.now() + 60_000;
    await db
      .insertInto("rowProposals")
      .values(
        Array.from({ length: MAX_PROPOSALS_LISTED }, (_, index) => ({
          tableId,
          rowId,
          proposedBy: people.commenter,
          fieldValues: JSON.stringify({ title: `Later ${index}` }),
          createdAt: new Date(later + index),
          decision: "withdrawn",
          decidedAt: new Date(later + index),
        })),
      )
      .execute();
    const listed = await list("owner");
    expect(listed).toHaveLength(MAX_PROPOSALS_LISTED);
    // The oldest of all, and the last of a list that reads the latest first.
    expect(listed.at(-1)).toMatchObject({ id: waits, decision: null });
    expect((listed[0]?.createdAt ?? "") > (listed[1]?.createdAt ?? "")).toBe(
      true,
    );
    expect(
      (await as("owner").rows.proposalCounts({ tableId, rowIds: [rowId] }))
        .counts,
    ).toEqual({ [rowId]: 1 });
  });

  it("stays, under the erased account, once its author is erased", async () => {
    const { id } = await propose("commenter", { title: "Pump 2" }, "Mine.");
    await eraseAccount(db, people.commenter, undefined);
    const [left] = await list("owner");
    expect(left).toMatchObject({
      id,
      proposedBy: ERASED_USER_ID,
      values: { title: "Pump 2" },
      note: "Mine.",
    });
    await accept("owner", id, { title: "Pump" });
    expect(await held()).toMatchObject({ title: "Pump 2" });
  });
});
