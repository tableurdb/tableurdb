import type { AutomationTrigger } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { argumentsOf } from "../../lib/shell.test-helpers";
import {
  callSample,
  isProofHeader,
  newProofSecret,
  proofOf,
  proofSecretSent,
} from "./call-proof";

describe("proofOf", () => {
  it("names a secret no other has, and the header it is most often sent in", () => {
    expect(proofOf("signed", undefined, [])).toEqual({
      type: "signed",
      secret: "CALL_PROOF",
    });
    expect(
      proofOf("header", undefined, ["CALL_PROOF", "CALL_PROOF_2"]),
    ).toEqual({
      type: "header",
      header: "Authorization",
      secret: "CALL_PROOF_3",
    });
  });

  it("keeps the secret of the one it takes the place of", () => {
    const before = { type: "signed", secret: "MINE" } as const;
    expect(proofOf("body_signed", before, ["CALL_PROOF"])).toEqual({
      type: "body_signed",
      header: "X-Hub-Signature-256",
      secret: "MINE",
    });
  });
});

describe("proofSecretSent", () => {
  const trigger: AutomationTrigger = {
    type: "webhook",
    proof: { type: "signed", secret: "MINE" },
  };

  it("sends the secret nowhere but to be kept, without the space pasted with it", () => {
    expect(
      proofSecretSent(trigger, { value: " s3cret\n", kept: true }),
    ).toEqual([{ name: "MINE", host: "", value: "s3cret" }]);
    expect(proofSecretSent(trigger, { value: "", kept: true })).toEqual([
      { name: "MINE", host: "" },
    ]);
  });

  it("sends none when no proof is asked", () => {
    const typed = { value: "s3cret", kept: true };
    expect(proofSecretSent({ type: "webhook" }, typed)).toEqual([]);
    expect(proofSecretSent({ type: "row_created" }, typed)).toEqual([]);
  });
});

describe("isProofHeader", () => {
  it("takes any header a caller names, those a call out may not set included", () => {
    expect(isProofHeader("X-Hub-Signature-256")).toBe(true);
    expect(isProofHeader("webhook-signature")).toBe(true);
  });

  it("refuses what is no header's name", () => {
    expect(isProofHeader("")).toBe(false);
    expect(isProofHeader("X Signature")).toBe(false);
  });
});

describe("newProofSecret", () => {
  it("is 32 bytes as Standard Webhooks writes them, for a signature", () => {
    const [mark, bytes] = newProofSecret("signed").split("_");
    expect(mark).toBe("whsec");
    expect(atob(bytes ?? "")).toHaveLength(32);
  });

  it("is of characters any header takes otherwise, and never the same", () => {
    const made = newProofSecret("header");
    expect(made).toMatch(/^[A-Za-z0-9-]{43}$/);
    expect(newProofSecret("header")).not.toBe(made);
  });
});

describe("callSample", () => {
  const url = "https://grid.example.org/hooks/automations/x";

  it("is a call alone when its address is enough", () => {
    expect(callSample(url, undefined)).toBe(
      `curl -X POST -H "Content-Type: application/json" \\\n  ${url} \\\n  -d '{"name":"Ana"}'`,
    );
  });

  it("gives the proof asked, in the header chosen", () => {
    const secret = "CALL_PROOF";
    expect(
      callSample(url, { type: "header", header: "X-Key", secret }),
    ).toContain(`-H "X-Key: $SECRET"`);
    const signed = callSample(url, {
      type: "body_signed",
      header: "X-Sign",
      secret,
    });
    expect(signed).toContain(`-H "X-Sign: sha256=$SIGNATURE"`);
    expect(signed).toContain(`-d "$BODY"`);
  });

  it("is read by a shell as the call it says", () => {
    const said = (proof?: Parameters<typeof callSample>[1]) =>
      argumentsOf(callSample(`${url}?a=1&b='$(ran)'`, proof)).slice(-3);
    const sent = [`${url}?a=1&b='$(ran)'`, "-d", '{"name":"Ana"}'];
    expect(said()).toEqual(sent);
    const proof = { header: "X-Key", secret: "CALL_PROOF" };
    expect(said({ type: "header", ...proof })).toEqual(sent);
  });
});
