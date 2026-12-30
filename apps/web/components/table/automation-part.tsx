/** The parts of an automation's editor that say what they still need. */
import { useLingui } from "@lingui/react/macro";
import { createContext, use } from "react";
import {
  partControl,
  problemKey,
  type AutomationPart,
} from "./automation-problems";

/** The parts still missing, by `problemKey`, once a save was refused here. */
export const Problems = createContext<ReadonlySet<string>>(new Set());

/**
 * What a control of part `part` at `at` carries: its id, and, while the
 * part is missing, that it is invalid and why.
 */
export function usePart(at: string, part: AutomationPart) {
  const missing = use(Problems).has(problemKey(at, part));
  const id = partControl(at, part);
  return {
    id,
    missing,
    props: missing
      ? {
          id,
          "aria-invalid": true as const,
          "aria-describedby": `${id}-problem`,
        }
      : { id },
  };
}

/** What a part still needs, under its control. */
export function PartMissing(props: {
  at: string;
  part: Exclude<AutomationPart, "condition" | "header">;
  /** What is wrong with what is there, when something is. */
  wrong?: string | undefined;
}) {
  const { t } = useLingui();
  const { id, missing } = usePart(props.at, props.part);
  if (!missing) return null;
  const text: Record<typeof props.part, string> = {
    name: t`Give the automation a name.`,
    values: t`Choose a field to fill.`,
    to: t`Give at least one recipient.`,
    cc: t`One of these is not an email address.`,
    replyTo: t`Give one email address, or a field that holds one.`,
    subject: t`Give a subject.`,
    url: t`Give an address that starts with https://.`,
    message: t`Write the message.`,
    users: t`Choose at least one person to notify.`,
    code: t`Scripts are turned off on this instance: choose another action.`,
    clock: t`A file is imported on a schedule, or when the automation's address is called: choose one of these triggers, or another action.`,
    fileUrl: t`Give the file's address: it starts with https://.`,
    columns: t`Name each column of the file once, as its first row does, and the field it fills.`,
    key: t`Choose the field that finds each row again: it must be one of the fields filled.`,
    row: t`This action needs a row, and this trigger gives none: choose another action, or another trigger.`,
    until: t`This trigger gives no row to match: untick the box above, or choose another trigger.`,
    called: t`Choose the automation to call.`,
    form: t`Choose the form the link opens.`,
    dashboard: t`Choose the dashboard to read.`,
    status: t`Give a status from 200 to 299 or from 400 to 599, other than 204 and 205.`,
    caller: t`Only a call to the automation's address is answered: choose that trigger, or another action.`,
    last: t`The answer ends the automation: remove what follows it, or this action.`,
    slow: t`A caller does not wait for a file to be imported: remove this action, and the call is answered at once that the run is queued.`,
    waits: t`A caller does not wait that long: remove this action, and the call is answered at once that the run is queued.`,
    after: t`A wait is for the actions after it: add one, or remove this one.`,
    aside: t`Every action is set aside: put one back, or switch the automation off.`,
    secretName: t`A secret's name starts with a letter, holds only letters, digits and _, and is given once.`,
    secretHost: t`Give the host alone, such as api.example.com.`,
    secretValue: t`Give the secret's value.`,
    proofHeader: t`Give the header's name: letters, digits and dashes.`,
    proofSecret: t`Give the secret the call proves itself with, or make one.`,
    figureValue: t`Give the value the figure is to pass.`,
  };
  return (
    <p id={`${id}-problem`} className="text-xs text-danger">
      {props.wrong ?? text[props.part]}
    </p>
  );
}
