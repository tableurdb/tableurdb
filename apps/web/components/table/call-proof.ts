/** What the editor holds of the proof a call to an automation's address gives. */
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import {
  type AutomationTrigger,
  callHeaderRefusal,
  type CallProof,
  callProofOf,
} from "@tableurdb/core";
import { shellQuoted } from "../../lib/shell-quoted";
import type { SecretDraft } from "./automation-problems";

/** The secret a call proves itself with: a kept one may leave its value empty. */
export type ProofSecret = Pick<SecretDraft, "value" | "kept">;

/** What each kind of proof is, for whoever sets the program that calls. */
export const PROOF_NAMES: Record<CallProof["type"], MessageDescriptor> = {
  signed: msg`A signature, as Standard Webhooks writes it`,
  body_signed: msg`A signature of its body, in a header`,
  header: msg`A secret value, in a header`,
};

/** The name its secret is kept under, unless another secret has it. */
const PROOF_NAME = "CALL_PROOF";

/** The header each kind of proof is most often sent in. */
const HEADERS = {
  body_signed: "X-Hub-Signature-256",
  header: "Authorization",
};

/** A name for the proof's secret that none of `taken` has. */
function proofName(taken: readonly string[]): string {
  let name = PROOF_NAME;
  for (let n = 2; taken.includes(name); n += 1) {
    name = `${PROOF_NAME}_${String(n)}`;
  }
  return name;
}

/** The proof asked once `type` is chosen, with the secret the one before had. */
export function proofOf(
  type: CallProof["type"],
  before: CallProof | undefined,
  taken: readonly string[],
): CallProof {
  const secret = before?.secret ?? proofName(taken);
  return type === "signed"
    ? { type, secret }
    : { type, secret, header: HEADERS[type] };
}

/** Whether a call can name the header a proof is read in. */
export function isProofHeader(name: string): boolean {
  return callHeaderRefusal(name.trim()) !== "name";
}

/** Its secret as it is sent to be kept: beside the others, and sent nowhere. */
export function proofSecretSent(
  trigger: AutomationTrigger,
  secret: ProofSecret,
): Array<{ name: string; host: ""; value?: string }> {
  const proof = callProofOf(trigger);
  if (!proof) return [];
  const value = secret.value.trim();
  return [{ name: proof.secret, host: "", ...(value ? { value } : {}) }];
}

/**
 * A secret nobody has: 32 random bytes, written for a signature as Standard
 * Webhooks writes them, and in characters any header takes otherwise.
 */
export function newProofSecret(type: CallProof["type"]): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const base64 = btoa(String.fromCharCode(...bytes));
  if (type === "signed") return `whsec_${base64}`;
  return base64.replace(/[+/=]/g, (mark) => (mark === "=" ? "" : "-"));
}

/**
 * A call to try, in a terminal, that gives the proof `proof` asks. The name
 * of a header is of letters, digits and hyphens: any other is refused.
 */
export function callSample(url: string, proof: CallProof | undefined): string {
  const body = shellQuoted(JSON.stringify({ name: "Ana" }));
  const call = (header: string) =>
    `curl -X POST -H "Content-Type: application/json" \\\n  ${header}${shellQuoted(url)} \\\n  -d `;
  if (proof?.type === "header") {
    return `SECRET='…'\n${call(`-H "${proof.header}: $SECRET" \\\n  `)}${body}`;
  }
  if (proof?.type === "body_signed") {
    return [
      `SECRET='…'`,
      `BODY=${body}`,
      `SIGNATURE=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')`,
      `${call(`-H "${proof.header}: sha256=$SIGNATURE" \\\n  `)}"$BODY"`,
    ].join("\n");
  }
  return `${call("")}${body}`;
}
