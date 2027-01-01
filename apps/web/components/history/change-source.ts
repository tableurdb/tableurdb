import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { type ChangeSource, changeSourceOf } from "@tableurdb/core";

/**
 * What a change came through, in the words that end its line. One the server
 * writes and this lacks does not compile.
 */
export const CHANGE_SOURCE_WORDS: Record<ChangeSource, MessageDescriptor> = {
  web: msg`in the application`,
  api: msg`by the API`,
  import: msg`by an import`,
  automation: msg`by an automation`,
  form: msg`by a form`,
  proposal: msg`a proposed change, accepted`,
  revert: msg`put back`,
  restore: msg`taken out of the trash`,
  trash: msg`by deleting a field for good`,
  purge: msg`by emptying the trash`,
  duplicate: msg`by a copy`,
  template: msg`from a template`,
  snapshot: msg`from a base's file or a restore point`,
  conversion: msg`by a change of a field's type`,
  circuit: msg`by a change of the circuit`,
  schedule: msg`on a schedule`,
  external: msg`in the client's database`,
  check: msg`by a check of the seals`,
  oauth: msg`by a connected application`,
  sso: msg`by single sign-on`,
  scim: msg`by provisioning (SCIM)`,
  signup: msg`by a request for an account`,
  invitation: msg`by an invitation`,
  review: msg`by an access review`,
  ended: msg`at its end date`,
  retention: msg`at the end of its retention`,
  worker: msg`by the instance itself`,
  command: msg`by a command on the server`,
  operator: msg`by a repair run on the server`,
  environment: msg`by the instance's configuration`,
  demo: msg`with the demonstration`,
  refused: msg`refused to its writer, and taken back`,
};

/** Those words, or what a later version wrote, without its identifier. */
export function changeSourceWord(
  source: string,
  say: (word: MessageDescriptor) => string,
): string {
  const known = changeSourceOf(source);
  return known
    ? say(CHANGE_SOURCE_WORDS[known])
    : (source.split(":", 1)[0] ?? source);
}
