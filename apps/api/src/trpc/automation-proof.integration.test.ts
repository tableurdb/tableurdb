/**
 * What a call to an automation's address proves itself with (ADR 0288): how
 * its secret is kept, and what the route answers.
 */
import { createHmac, randomBytes } from "node:crypto";
import type {
  AutomationAction,
  AutomationSecretInput,
  AutomationTrigger,
  CallProof,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { type Env, readEnv } from "../env.js";
import { createFileStore } from "../files/index.js";
import { signedHeaders } from "../outbound/signed.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createApp } from "../server.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  type TestBrowser,
} from "./caller.test-helpers.js";

const SECRET = "Bearer s3cret";
const NAME = "CALL_PROOF";
const HEADER: CallProof = {
  type: "header",
  header: "Authorization",
  secret: NAME,
};

describe("a call that proves its sender", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let owner: TestBrowser;
  let tableId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("automation_proof");
    db = created.db;
    close = created.close;
    const key = randomBytes(32);
    const env = readEnv({
      DATABASE_URL: created.url,
      AUTH_ENCRYPTION_KEY: key.toString("base64"),
      PUBLIC_URL: "https://grid.example.org",
    });
    const files = createFileStore(env);
    app = await createApp({ env, db, bus: recordingBus().bus, files });
    owner = browserFactory({
      db: () => db,
      env: {
        AUTH_ENCRYPTION_KEY: keyRing(key),
        PUBLIC_URL: "https://grid.example.org",
      } as unknown as Env,
      hub: { closeUser: () => 0, closeAllBut: () => 0, closeSession: () => 0 },
    })();
    await owner.signUpFirst({
      email: "owner@example.org",
      displayName: "Owner",
      password: "correct horse battery staple",
    });
    await enrollTotp(owner);
    const base = await owner.call().catalog.createBase({ name: "Shop" });
    const columns = [
      { name: "title", label: "Title", fieldType: "text" as const },
    ];
    const table = { baseId: base.id, name: "Orders", columns };
    tableId = (await owner.call().catalog.createTable(table)).id;
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  const ANSWER: AutomationAction = {
    type: "answer",
    status: 200,
    body: "Hello {{body_name}}",
  };
  const body = (
    trigger: AutomationTrigger,
    secrets?: AutomationSecretInput[],
  ) => ({
    name: "Proved",
    enabled: true,
    trigger,
    actions: [ANSWER],
    ...(secrets && { secrets }),
  });
  const asks = (proof: CallProof): AutomationTrigger => ({
    type: "webhook",
    proof,
  });
  const kept = (value?: string): AutomationSecretInput[] => [
    { name: NAME, host: "", ...(value === undefined ? {} : { value }) },
  ];
  const save = async (proof: CallProof, value: string) => {
    const saved = await owner
      .call()
      .automations.create({ tableId, ...body(asks(proof), kept(value)) });
    return { id: saved.id, url: new URL(saved.webhookUrl ?? "").pathname };
  };
  const post = async (
    url: string,
    headers: Record<string, string>,
    payload: string | Buffer = '{"name":"Ana"}',
  ) => {
    const said = await app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/json", ...headers },
      payload,
    });
    return [said.statusCode, said.body];
  };
  const listed = async (id: string) => {
    const { automations } = await owner.call().automations.list({ tableId });
    return automations.find((automation) => automation.id === id);
  };
  const runs = async (id: string) =>
    (await owner.call().automations.runs({ automationId: id })).runs.length;

  it("runs with its proof, and is refused without it: nothing runs, nothing is said", async () => {
    const { id, url } = await save(HEADER, SECRET);
    expect(await post(url, { authorization: SECRET })).toEqual([
      200,
      "Hello Ana",
    ]);
    expect((await listed(id))?.callRefusedAt).toBeNull();
    expect(await post(url, {})).toEqual([401, ""]);
    expect(await post(url, { authorization: "Bearer other" })).toEqual([
      401,
      "",
    ]);
    expect(await runs(id)).toBe(1);
    // Whoever sets the two sides sees that one was refused.
    expect((await listed(id))?.callRefusedAt).not.toBeNull();
    // An address that names nothing says no more than it did.
    const unknown = `/hooks/automations/tdbhook_${"a".repeat(43)}`;
    expect(await post(unknown, { authorization: SECRET })).toEqual([404, ""]);
  });

  it("reads a signature over the bytes sent, whatever they are read as", async () => {
    const secret = `whsec_${randomBytes(32).toString("base64")}`;
    const { url } = await save({ type: "signed", secret: NAME }, secret);
    const signed = (sent: string) =>
      signedHeaders({ secret, id: "msg_1", at: new Date(), body: sent });
    // Read then written again, it would not be the same text.
    const spaced = '{ "name" : "An\\u0061",  "n": 1.0 }';
    expect(await post(url, signed(spaced), spaced)).toEqual([200, "Hello Ana"]);
    const form = "name=Ana&name=Zo%C3%AB";
    const type = { "content-type": "application/x-www-form-urlencoded" };
    expect(await post(url, { ...signed(form), ...type }, form)).toEqual([
      200,
      "Hello Zoë",
    ]);
    expect(await post(url, signed(spaced), `${spaced} `)).toEqual([401, ""]);
    expect(await post(url, {}, spaced)).toEqual([401, ""]);
  });

  it("takes a body's digest, a text's bytes that spell nothing included", async () => {
    const proof: CallProof = {
      type: "body_signed",
      header: "X-Signature",
      secret: NAME,
    };
    const key = "shared";
    const { url } = await save(proof, key);
    const digest = (sent: Buffer) =>
      createHmac("sha256", Buffer.from(key)).update(sent).digest("hex");
    const sent = Buffer.from([0x41, 0xff, 0xfe]);
    const type = { "content-type": "text/plain" };
    expect(
      (await post(url, { ...type, "x-signature": digest(sent) }, sent))[0],
    ).toBe(200);
    expect(
      (await post(url, { ...type, "x-signature": digest(sent) }, "A"))[0],
    ).toBe(401);
  });

  it("takes a form that may hold files as it did, with no field read", async () => {
    const boundary = "x1";
    const type = {
      "content-type": `multipart/form-data; boundary=${boundary}`,
    };
    const form = (name: string) =>
      [
        `--${boundary}`,
        'content-disposition: form-data; name="name"',
        "",
        name,
        `--${boundary}--`,
        "",
      ].join("\r\n");
    const open = await owner
      .call()
      .automations.create({ tableId, ...body({ type: "webhook" }) });
    const url = new URL(open.webhookUrl ?? "").pathname;
    expect(await post(url, type, form("Ana"))).toEqual([200, "Hello "]);
    // Whatever its size, as before a proof could be asked.
    expect((await post(url, type, form("a".repeat(200_000))))[0]).toBe(200);
    // Signed, its bytes are read; past what is kept, nothing proves it.
    const proof: CallProof = {
      type: "body_signed",
      header: "X-Signature",
      secret: NAME,
    };
    const key = "shared";
    const asked = await save(proof, key);
    const signed = (sent: string) => ({
      ...type,
      "x-signature": createHmac("sha256", Buffer.from(key))
        .update(sent)
        .digest("hex"),
    });
    const small = form("Ana");
    const large = form("a".repeat(70_000));
    expect((await post(asked.url, signed(small), small))[0]).toBe(200);
    expect((await post(asked.url, signed(small), form("Bob")))[0]).toBe(401);
    expect((await post(asked.url, signed(large), large))[0]).toBe(401);
  });

  it("answers what it did to a body it cannot read, or too long", async () => {
    const { url } = await save(HEADER, SECRET);
    const proof = { authorization: SECRET };
    expect(await post(url, proof, "{")).toEqual([404, ""]);
    expect(await post(url, proof, "")).toEqual([404, ""]);
    expect(
      await post(url, { ...proof, "content-type": "application/xml" }, "<a/>"),
    ).toEqual([404, ""]);
    expect(
      await post(url, proof, JSON.stringify({ name: "a".repeat(70_000) })),
    ).toEqual([404, ""]);
    expect(await post(url, proof, '{"__proto__":{"a":1}}')).toEqual([404, ""]);
  });

  it("keeps its secret sealed, says never what it is, and keeps it when saved again", async () => {
    const { id, url } = await save(HEADER, SECRET);
    expect((await listed(id))?.secrets).toEqual([
      { name: NAME, host: "", setAt: expect.any(String) as string },
    ]);
    const row = await db
      .selectFrom("automations")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(row)).not.toContain("s3cret");
    expect(row.secretsCiphertext?.toString("latin1")).not.toContain("s3cret");
    await post(url, {});
    expect((await listed(id))?.callRefusedAt).not.toBeNull();
    await owner
      .call()
      .automations.update({ automationId: id, ...body(asks(HEADER), kept()) });
    expect(await post(url, { authorization: SECRET })).toEqual([
      200,
      "Hello Ana",
    ]);
    // Saved, it waits for another refusal before it says one.
    expect((await listed(id))?.callRefusedAt).toBeNull();
    await owner.call().automations.update({
      automationId: id,
      ...body(asks(HEADER), kept("Bearer new")),
    });
    expect((await post(url, { authorization: SECRET }))[0]).toBe(401);
    expect((await post(url, { authorization: "Bearer new" }))[0]).toBe(200);
    // Asked no more, its address is enough again, and its secret is gone.
    await owner.call().automations.update({
      automationId: id,
      ...body({ type: "webhook" }, []),
    });
    expect((await post(url, {}))[0]).toBe(200);
    expect((await listed(id))?.secrets).toEqual([]);
  });

  it("is refused a proof without its secret, or with one that is sent somewhere", async () => {
    const create = (
      trigger: AutomationTrigger,
      secrets?: AutomationSecretInput[],
    ) =>
      errorCode(
        owner.call().automations.create({ tableId, ...body(trigger, secrets) }),
      );
    // One it keeps for calls is known where it is sent.
    const sent = { name: NAME, host: "api.example.com", value: "x" };
    expect(await create(asks(HEADER))).toBe("unknown_secret");
    expect(await create(asks(HEADER), kept())).toBe("secret_value_required");
    expect(await create(asks(HEADER), [])).toBe("BAD_REQUEST");
    expect(await create(asks(HEADER), [sent])).toBe("BAD_REQUEST");
    // Nor is one kept that goes nowhere and proves nothing.
    expect(await create({ type: "webhook" }, kept("x"))).toBe("BAD_REQUEST");
    const plain = await owner.call().automations.create({
      tableId,
      ...body({ type: "webhook" }, [sent]),
    });
    // What was given for a host is not taken for a proof, nor the reverse.
    const update = (
      trigger: AutomationTrigger,
      secrets?: AutomationSecretInput[],
    ) =>
      errorCode(
        owner.call().automations.update({
          automationId: plain.id,
          ...body(trigger, secrets),
        }),
      );
    expect(await update(asks(HEADER))).toBe("unknown_secret");
    expect(await update(asks(HEADER), kept())).toBe("secret_value_required");
    expect(await update(asks(HEADER), kept("x"))).toBe("ok");
    expect(
      await update({ type: "webhook" }, [
        { name: NAME, host: "evil.example.com" },
      ]),
    ).toBe("secret_value_required");
  });

  it("refuses every call once its secret cannot be found", async () => {
    const { id, url } = await save(HEADER, SECRET);
    await db
      .updateTable("automations")
      .set({ secretsCiphertext: null, secretsNonce: null })
      .where("id", "=", id)
      .execute();
    expect(await post(url, { authorization: SECRET })).toEqual([401, ""]);
    expect(await post(url, { authorization: "" })).toEqual([401, ""]);
  });

  it("tells a caller nothing of a secret that no longer opens", async () => {
    const { id, url } = await save(HEADER, SECRET);
    await db
      .updateTable("automations")
      .set({ secretsNonce: randomBytes(12) })
      .where("id", "=", id)
      .execute();
    expect(await post(url, { authorization: SECRET })).toEqual([401, ""]);
    expect((await listed(id))?.callRefusedAt).not.toBeNull();
    expect(await runs(id)).toBe(0);
  });

  it("lets go of its secret once the proof is asked no more, whoever says so", async () => {
    const { id, url } = await save(HEADER, SECRET);
    const host = { name: "OUT", host: "api.example.com", value: "x" };
    await owner.call().automations.update({
      automationId: id,
      ...body(asks(HEADER), [...kept(), host]),
    });
    // A program that saves the automation without a word of its secrets.
    await owner
      .call()
      .automations.update({ automationId: id, ...body({ type: "webhook" }) });
    expect(await post(url, {})).toEqual([200, "Hello Ana"]);
    const left = (await listed(id))?.secrets.map(({ name, host: to }) => ({
      name,
      host: to,
    }));
    expect(left).toEqual([{ name: "OUT", host: "api.example.com" }]);
    // What it is then listed with can be sent back as it is.
    expect(
      await errorCode(
        owner.call().automations.update({
          automationId: id,
          ...body({ type: "webhook" }, left),
        }),
      ),
    ).toBe("ok");
    // Its proof asked again and its former version put back: the same.
    await owner.call().automations.update({
      automationId: id,
      ...body(asks(HEADER), [...(left ?? []), ...kept(SECRET)]),
    });
    const { events } = await owner
      .call()
      .catalog.earlier({ kind: "automation", id });
    const seen = await db
      .selectFrom("automations")
      .select(["name", "description", "enabled", "trigger", "actions"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    await owner.call().catalog.revert({
      kind: "automation",
      id,
      eventId: events[0]?.id ?? "",
      seen,
    });
    expect((await listed(id))?.trigger).toEqual({ type: "webhook" });
    expect((await listed(id))?.secrets.map(({ name }) => name)).toEqual([
      "OUT",
    ]);
  });

  it("notes a refusal once a minute at most", async () => {
    const { id, url } = await save(HEADER, SECRET);
    const beside = await save(HEADER, SECRET);
    await post(url, {});
    expect((await listed(beside.id))?.callRefusedAt).toBeNull();
    const first = (await listed(id))?.callRefusedAt;
    await post(url, {});
    expect((await listed(id))?.callRefusedAt).toBe(first);
    const old = new Date(Date.now() - 61_000);
    await db
      .updateTable("delegatedAccesses")
      .set({ refusedAt: old })
      .where("automationId", "=", id)
      .execute();
    await post(url, {});
    const again = new Date((await listed(id))?.callRefusedAt ?? 0);
    expect(again.getTime()).toBeGreaterThan(old.getTime() + 60_000);
  });
});
