import { ownValue } from "@tableurdb/core";
import { msg } from "@lingui/core/macro";
import type { I18n, MessageDescriptor } from "@lingui/core";

/**
 * The words for the shipped circuits' templates, states and transitions, in
 * the reader's language: by key, then by the English name the database keeps.
 * One given another name by an owner keeps its key and shows that name.
 */
type Words = Record<string, Record<string, MessageDescriptor>>;

const TEMPLATES: Words = {
  compliance: { Compliance: msg`Compliance` },
  simple_review: { "Simple review": msg`Simple review` },
  dual_approval: { "Dual approval": msg`Dual approval` },
};

const STATES: Words = {
  draft: { Draft: msg`Draft` },
  submitted: { Submitted: msg`Submitted` },
  locked: { Locked: msg`Locked` },
  signed: { Signed: msg`Signed` },
  in_review: { "In review": msg`In review` },
  approved_once: { "Approved once": msg`Approved once` },
  approved: { Approved: msg`Approved` },
};

const SUBMIT = msg({ message: "Submit", context: "a step of a circuit" });
const TRANSITIONS: Words = {
  submit: { Submit: SUBMIT, "Submit for review": SUBMIT },
  lock: { Lock: msg`Lock` },
  unlock: { Unlock: msg`Unlock` },
  sign: { Sign: msg`Sign` },
  approve: { Approve: msg`Approve` },
  approve_first: { "First approval": msg`First approval` },
  approve_second: { "Second approval": msg`Second approval` },
  reject: { Reject: msg`Reject` },
};

const WORDS = {
  template: TEMPLATES,
  state: STATES,
  transition: TRANSITIONS,
} as const;

/**
 * What a template, a state or a transition is called for this reader. One
 * known by its key alone is called as it was shipped.
 */
export function circuitWord(
  i18n: I18n,
  kind: keyof typeof WORDS,
  item: { key: string; label?: string; name?: string },
): string {
  const shipped = ownValue(WORDS[kind], item.key) ?? {};
  const given = item.label ?? item.name;
  const word =
    given === undefined ? Object.values(shipped)[0] : ownValue(shipped, given);
  return word ? i18n._(word) : (given ?? item.key);
}
