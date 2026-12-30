import { createHmac } from "node:crypto";
import type { CallProof } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { provesSender } from "./call-proof.js";
import { signedHeaders, signingKey } from "./outbound/signed.js";

const call = (headers: Record<string, string>, body = "") => ({
  headers,
  bytes: Buffer.from(body, "utf8"),
});

describe("a call signed as Standard Webhooks writes it", () => {
  const proof: CallProof = { type: "signed", secret: "CALL_PROOF" };
  const secret = "whsec_plJ3nmyCDGBKInavdOK15jsl";
  const body = '{"event_type":"ping","data":{"success":true}}';
  const at = new Date(1731705121 * 1000);
  // The example of the standard's own text.
  const headers = {
    "webhook-id": "msg_loFOjxBNrRLzqYUf",
    "webhook-timestamp": "1731705121",
    "webhook-signature": "v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=",
  };
  const proves = (
    given: Record<string, string>,
    { said = body, now = at, held = secret } = {},
  ) => provesSender(proof, held, call(given, said), now);

  it("is taken with the secret that signed it, under either name of its headers", () => {
    expect(proves(headers)).toBe(true);
    const former = Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name.replace("webhook-", "svix-"),
        value,
      ]),
    );
    expect(proves(former)).toBe(true);
  });

  it("is taken with its secret written without its mark, or after a version", () => {
    const bare = secret.slice("whsec_".length);
    expect(proves(headers, { held: bare })).toBe(true);
    expect(proves(headers, { held: `v1,${secret}` })).toBe(true);
    // The instance signs with the characters of one that has no mark.
    for (const typed of [bare, "a passphrase of ours"]) {
      const ours = signedHeaders({ secret: typed, id: "msg_1", body, at });
      expect(proves(ours, { held: typed })).toBe(true);
    }
    expect(proves(headers, { held: `${bare}BBBB` })).toBe(false);
    expect(proves(headers, { held: "" })).toBe(false);
  });

  it("is refused with another secret, body, id or time", () => {
    expect(proves(headers, { held: "whsec_AAAAnmyCDGBKInavdOK15jsl" })).toBe(
      false,
    );
    expect(proves(headers, { said: `${body} ` })).toBe(false);
    expect(proves({ ...headers, "webhook-id": "msg_2" })).toBe(false);
    expect(proves({ ...headers, "webhook-timestamp": "1731705122" })).toBe(
      false,
    );
  });

  it("is refused without one of its three headers, or with a time that is none", () => {
    for (const name of Object.keys(headers)) {
      expect(proves({ ...headers, [name]: "" })).toBe(false);
    }
    expect(proves({})).toBe(false);
    const written = signedHeaders({ secret, id: "msg_1", body, at });
    expect(proves(written)).toBe(true);
    // Signed with the secret, over a time that never passes.
    const never = createHmac("sha256", signingKey(secret))
      .update(`msg_1.soon.${body}`)
      .digest("base64");
    expect(
      proves({
        "webhook-id": "msg_1",
        "webhook-timestamp": "soon",
        "webhook-signature": `v1,${never}`,
      }),
    ).toBe(false);
  });

  it("is refused five minutes away from now, either way", () => {
    const from = (seconds: number) => ({
      now: new Date(at.getTime() + seconds * 1000),
    });
    expect(proves(headers, from(300))).toBe(true);
    expect(proves(headers, from(-300))).toBe(true);
    expect(proves(headers, from(301))).toBe(false);
    expect(proves(headers, from(-301))).toBe(false);
  });

  it("takes one good signature among several, and no other version of one", () => {
    const good = headers["webhook-signature"];
    const given = (signature: string) => ({
      ...headers,
      "webhook-signature": signature,
    });
    expect(proves(given(`v1,AAAA ${good}`))).toBe(true);
    expect(proves(given(`v1a${good.slice(2)}`))).toBe(false);
    expect(proves(given(good.slice(3)))).toBe(false);
  });
});

describe("a call whose body is signed", () => {
  const proof: CallProof = {
    type: "body_signed",
    header: "X-Hub-Signature-256",
    secret: "CALL_PROOF",
  };
  const secret = "It's a Secret to Everybody";
  const body = "Hello, World!";
  const hex =
    "757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";
  const proves = (value: string, said = body) =>
    provesSender(proof, secret, call({ "x-hub-signature-256": value }, said));

  it("is taken with its digest, however it is written", () => {
    const base64 = Buffer.from(hex, "hex").toString("base64");
    for (const value of [`sha256=${hex}`, hex, hex.toUpperCase(), base64]) {
      expect(proves(value)).toBe(true);
    }
    expect(proves(`sha256=${base64}`)).toBe(true);
  });

  it("is refused with another, part of it, or none", () => {
    const digest = (key: string) =>
      createHmac("sha256", key).update(body).digest("hex");
    expect(digest(secret)).toBe(hex);
    const other = digest(`${secret}2`);
    for (const value of [other, hex.slice(0, 62), `${hex}00`, "sha256=", ""]) {
      expect(proves(value)).toBe(false);
    }
    expect(proves(hex, "Hello, World")).toBe(false);
    expect(provesSender(proof, secret, call({}, body))).toBe(false);
  });

  it("is read over the bytes sent, whatever they spell", () => {
    const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x7b]);
    const digest = createHmac("sha256", secret).update(bytes).digest("hex");
    const headers = { "x-hub-signature-256": digest };
    expect(provesSender(proof, secret, { headers, bytes })).toBe(true);
  });
});

describe("a call that holds the secret", () => {
  const proof: CallProof = {
    type: "header",
    header: "Authorization",
    secret: "CALL_PROOF",
  };
  const proves = (value: string, secret = "Bearer s3cret") =>
    provesSender(proof, secret, call({ authorization: value }));

  it("is taken with the whole of it, as it was typed", () => {
    expect(proves("Bearer s3cret")).toBe(true);
    // A header is read a byte a character.
    const typed = "clé";
    expect(proves(Buffer.from(typed, "utf8").toString("latin1"), typed)).toBe(
      true,
    );
  });

  it("is refused with another, a part of it, or none", () => {
    for (const value of ["Bearer s3cres", "s3cret", "bearer s3cret", ""]) {
      expect(proves(value)).toBe(false);
    }
    expect(provesSender(proof, "Bearer s3cret", call({}))).toBe(false);
  });
});
