/**
 * A form of a client's table that takes so many answers (ADR 0291): counted
 * here before the client's database commits, and let go when it refuses.
 */
import { randomBytes } from "node:crypto";
import { compareCodeUnits } from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { tryAnswer, writeAnswer } from "../services/form-answers.js";
import {
  type ClientSource,
  clientSource,
} from "../sources/client-source.test-helpers.js";
import { errorCode } from "../trpc/caller.test-helpers.js";
import { formToTry, openShare } from "./open-share.js";
import { createShare } from "./sharing.js";
import { createView } from "./views.js";

describe("the answers a form of a client's table takes", () => {
  let source: ClientSource;
  let token = "";
  const open = () =>
    openShare(
      {
        db: source.db,
        encryptionKey: keyRing(randomBytes(32)),
        visitor: () => Promise.resolve(null),
      },
      { token },
      "rows.write",
    );
  const answer = async (label: string) =>
    writeAnswer(source.services(), await open(), {
      values: { [source.field("label")]: label },
    });
  const labels = async () =>
    (
      await source.client.query("select label from visits order by id")
    ).rows.map((row: { label: string }) => row.label);

  beforeAll(async () => {
    source = await clientSource({
      name: "places",
      table: "visits",
      tables: (role) => [
        "create table visits (id integer generated always as identity primary key, label text constraint one_label unique deferrable initially deferred)",
        `grant select, insert, update on visits to ${role}`,
      ],
      writes: { update: true, insert: true, delete: false },
    });
    const view = await createView(
      source.db,
      source.scope.engine,
      source.actor,
      {
        tableId: source.tableId,
        name: "Visits",
        viewType: "form",
        config: { form: { maxAnswers: 2 } },
        ownerId: null,
      },
    );
    token = (
      await createShare(source.db, {
        viewId: view.id,
        createdBy: source.actor,
        allowCopy: false,
      })
    ).token;
  }, 120_000);
  afterAll(async () => {
    await source.close();
  });

  it("closes at the last, a refusal of the client's not counted", async () => {
    await answer("Ada");
    // Refused as the client's database commits, its place noted already.
    expect(await errorCode(answer("Ada"))).not.toBe("ok");
    expect(await labels()).toEqual(["Ada"]);
    expect((await open()).standing).toBe("open");
    await answer("Bea");
    expect((await open()).standing).toBe("full");
    expect(await errorCode(answer("Cleo"))).toBe("form_full");
    expect(await labels()).toEqual(["Ada", "Bea"]);
  });

  it("gives the last place to one of those who ask for it at once", async () => {
    await source.db.deleteFrom("formAnswers").execute();
    const codes = await Promise.all(
      ["Dora", "Edda", "Fay", "Gil"].map((label) => errorCode(answer(label))),
    );
    expect(codes.sort(compareCodeUnits)).toEqual([
      "form_full",
      "form_full",
      "ok",
      "ok",
    ]);
    expect(await labels()).toHaveLength(4);
  });

  it("is tried up to the client's database, which is not asked", async () => {
    const { view, table, maker } = await open();
    const writes = async () =>
      (await source.db.selectFrom("externalWrites").select("id").execute())
        .length;
    const before = { labels: await labels(), writes: await writes() };
    const field = source.field("label");
    const tried = async (values: Record<string, string>) =>
      tryAnswer(
        source.services(),
        await formToTry(
          source.db,
          maker,
          { view, table },
          { fields: [{ column: field, required: true }] },
        ),
        { values },
      );
    expect(await tried({ [field]: "Ada" })).toEqual({
      given: {},
      ending: null,
    });
    expect(await errorCode(tried({}))).toBe("value_required");
    expect({ labels: await labels(), writes: await writes() }).toEqual(before);
  });
});
