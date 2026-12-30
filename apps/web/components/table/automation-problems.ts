import {
  answerRefusal,
  automationSecretInputSchema,
  callHeaderRefusal,
  callProofOf,
  filterGap,
  isAside,
  isDecimalString,
  leavesToDo,
  isAnswerStatus,
  isEmail,
  ROW_ACTIONS,
  namesRowFields,
  triggerRow,
  type AutomationAction,
  type AutomationStep,
  type AutomationTrigger,
  type FilterGroup,
  type ImportFileAction,
} from "@tableurdb/core";
import { isProofHeader, type ProofSecret } from "./call-proof";

/** A part of an automation that can still be missing. */
export type AutomationPart =
  | "name"
  | "values"
  | "to"
  | "cc"
  | "replyTo"
  | "subject"
  | "url"
  | "header"
  | "message"
  | "users"
  | "code"
  | "row"
  | "until"
  | "clock"
  | "fileUrl"
  | "columns"
  | "key"
  | "called"
  | "form"
  | "dashboard"
  | "status"
  | "caller"
  | "last"
  | "slow"
  | "waits"
  | "after"
  | "aside"
  | "secretName"
  | "secretHost"
  | "secretValue"
  | "proofHeader"
  | "proofSecret"
  | "figureValue"
  | "condition";

/**
 * What a part still needs, and where: `at` is the action's place, `a0`
 * for the first, `a1.then0` for the first step of the second's branch,
 * `a1.otherwise0`, `a2.each0` inside a loop, `a0.h1` for the second
 * header of a call, `s0` for the first secret, `t` for the trigger; the
 * name has none.
 */
export type AutomationProblem = { at: string; part: AutomationPart };

/** Where the first action or step set aside is, if one is. */
function firstAside(actions: readonly AutomationAction[]): string | undefined {
  const among = (list: readonly AutomationStep[], where: string) =>
    list.flatMap((step, place) =>
      isAside(step) ? [`${where}${String(place)}`] : [],
    );
  return actions.flatMap((action, index) => {
    const at = `a${String(index)}`;
    if (isAside(action)) return [at];
    if (action.type === "for_each") return among(action.actions, `${at}.each`);
    if (action.type !== "branch") return [];
    return [
      ...among(action.then, `${at}.then`), // NOSONAR: a stored JSON key holding steps, never a function
      ...among(action.otherwise ?? [], `${at}.otherwise`),
    ];
  })[0];
}

/** The key of a problem, as the editor looks it up. */
export function problemKey(at: string, part: AutomationPart): string {
  return at ? `${at}:${part}` : part;
}

/** The id of the control that holds a part, and of its message (`-problem`). */
export function partControl(at: string, part: AutomationPart): string {
  return at
    ? `automation-${at.replaceAll(".", "-")}-${part}`
    : `automation-${part}`;
}

/**
 * Whether the server could read an address an action posts to: HTTPS, a
 * host, nothing it cannot parse. Whether it is public is the server's to
 * say, once it has looked the name up.
 */
export function isPostAddress(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed.startsWith("https://") || !URL.canParse(trimmed)) return false;
  return new URL(trimmed).hostname !== "";
}

/**
 * Whether a mail's recipients, as typed, are addresses: what a row puts in
 * is not known until it does.
 */
function areRecipients(typed: string): boolean {
  const written = addressesTyped(typed);
  return written.length > 0 && written.every(mayBeAddress);
}

/** One address, or a field's value that will give it. */
function isOneAddress(typed: string): boolean {
  const written = addressesTyped(typed);
  return written.length === 1 && written.every(mayBeAddress);
}

/** The addresses typed, each field's value among them as `{{}}`. */
function addressesTyped(typed: string): string[] {
  return typed
    .replace(/\{\{[^{}]*\}\}/g, "{{}}")
    .split(/[,;\s]+/)
    .filter(Boolean);
}

function mayBeAddress(written: string): boolean {
  return written.includes("{{}}") || isEmail(written);
}

/**
 * A call's headers from the lines typed, and the key each line is kept
 * under (none for an empty one). A name missing, or given twice, keeps a
 * key of its own, which `headerRefusal` refuses: it is said, never lost.
 */
export function headersOfLines(
  lines: ReadonlyArray<readonly [name: string, value: string]>,
): { headers: Record<string, string>; keys: Array<string | undefined> } {
  const headers = new Map<string, string>();
  const keys = lines.map(([typed, value]) => {
    let key = typed.trim();
    if (!key && !value) return undefined;
    while (headers.has(key)) key += " ";
    headers.set(key, value);
    return key;
  });
  return { headers: Object.fromEntries(headers), keys };
}

/** Why a call cannot set the header at `index` among these names. */
export function headerRefusal(
  names: readonly string[],
  index: number,
): "name" | "reserved" | "twice" | null {
  const folded = names.map((name) => name.trim().toLowerCase());
  const name = folded[index] ?? "";
  return (
    callHeaderRefusal(name) ?? (folded.indexOf(name) < index ? "twice" : null)
  );
}

/** Whether an address may be read for a file: HTTPS, or a calendar's own. */
function isFileAddress(url: string): boolean {
  return isPostAddress(url.trim().replace(/^webcals?:\/\//i, "https://"));
}

/** Why an automation cannot answer its caller, as the editor says it. */
const NO_ANSWER = {
  trigger: "caller",
  last: "last",
  import: "slow",
  wait: "waits",
} as const;

/** What an import of a file at an address still needs. */
function importProblems(
  { url, fields, key }: ImportFileAction,
  at: string,
): AutomationProblem[] {
  const headers = fields.map((field) => field.header.trim());
  const problems: AutomationProblem[] = [];
  if (!isFileAddress(url)) problems.push({ at, part: "fileUrl" });
  if (
    fields.length === 0 ||
    headers.includes("") ||
    new Set(headers).size < headers.length
  ) {
    problems.push({ at, part: "columns" });
  }
  if (!fields.some((field) => field.column === key)) {
    problems.push({ at, part: "key" });
  }
  return problems;
}

function stepProblems(
  step: AutomationStep,
  at: string,
  scripts: boolean,
): AutomationProblem[] {
  const missing = (part: AutomationPart, empty: boolean) =>
    empty ? [{ at, part }] : [];
  switch (step.type) {
    case "update_record":
      // An update that writes nothing is a step left half made.
      return missing("values", Object.keys(step.values).length === 0);
    case "send_email":
      return [
        ...missing("to", !areRecipients(step.to)),
        ...missing("cc", step.cc !== undefined && !areRecipients(step.cc)),
        ...missing(
          "replyTo",
          step.replyTo !== undefined && !isOneAddress(step.replyTo),
        ),
        ...missing("subject", !step.subject.trim()),
      ];
    case "call_webhook": {
      const names = Object.keys(step.headers ?? {});
      return [
        ...missing("url", !isPostAddress(step.url)),
        ...names.flatMap((_, index) =>
          headerRefusal(names, index)
            ? [{ at: `${at}.h${String(index)}`, part: "header" as const }]
            : [],
        ),
      ];
    }
    case "send_slack":
    case "send_teams":
      return [
        ...missing("url", !isPostAddress(step.url)),
        ...missing("message", !step.message.trim()),
      ];
    case "notify":
      return [
        ...missing(
          "users",
          step.users.length === 0 && step.columns === undefined,
        ),
        ...missing("message", !step.message.trim()),
      ];
    case "run_script":
      return missing("code", !scripts);
    case "call_automation":
      return missing("called", step.automationId === "");
    case "make_link":
      return missing("form", step.viewId === "");
    case "read_dashboard":
      return missing("dashboard", step.dashboardId === "");
    case "answer":
      return missing("status", !isAnswerStatus(step.status));
    case "delete_record":
    case "create_record":
      return [];
  }
}

/**
 * A filter the server reads as written (`filterGap`): a group without a
 * condition, or a condition still waiting for its value, would let every
 * row through, so it is refused.
 */
function filterProblems(
  group: FilterGroup | undefined,
  at: string,
): AutomationProblem[] {
  return group && filterGap(group) ? [{ at, part: "condition" }] : [];
}

/** A secret as the editor holds it: a kept one may leave its value empty. */
export type SecretDraft = {
  name: string;
  host: string;
  value: string;
  kept: boolean;
};

const SECRET = automationSecretInputSchema.shape;

function secretProblems(
  secrets: readonly SecretDraft[],
  /** The name of the one that proves a call, kept beside them. */
  proving: string | undefined,
): AutomationProblem[] {
  const names = secrets.map((secret) => secret.name.trim());
  return secrets.flatMap((secret, index) => {
    const at = `s${String(index)}`;
    const name = names[index] ?? "";
    return [
      ...(SECRET.name.safeParse(name).success &&
      names.indexOf(name) === index &&
      name !== proving
        ? []
        : [{ at, part: "secretName" as const }]),
      ...(secret.host.trim() && SECRET.host.safeParse(secret.host).success
        ? []
        : [{ at, part: "secretHost" as const }]),
      ...(secret.value || secret.kept
        ? []
        : [{ at, part: "secretValue" as const }]),
    ];
  });
}

/**
 * What an automation still needs before the server can keep it, in the
 * order the editor shows it: what the server would otherwise refuse as
 * "invalid input" without saying which part, and an update that writes
 * nothing, and a condition that would let every row through. `scripts`
 * is whether the instance runs scripts.
 */
export function automationProblems(
  draft: {
    name: string;
    trigger?: AutomationTrigger;
    actions: readonly AutomationAction[];
    secrets?: readonly SecretDraft[];
    /** The secret a call proves itself with, when its trigger asks a proof. */
    proofSecret?: ProofSecret;
  },
  scripts: boolean,
): AutomationProblem[] {
  const found: AutomationProblem[] = draft.name.trim()
    ? []
    : [{ at: "", part: "name" }];
  if (draft.trigger?.type === "enters_filter") {
    found.push(...filterProblems(draft.trigger.filter, "t"));
  }
  if (draft.trigger?.type === "figure_passes") {
    const { value, filter } = draft.trigger;
    if (!isDecimalString(value)) found.push({ at: "t", part: "figureValue" });
    found.push(...filterProblems(filter, "t"));
  }
  const proof = draft.trigger && callProofOf(draft.trigger);
  if (proof && proof.type !== "signed" && !isProofHeader(proof.header)) {
    found.push({ at: "t", part: "proofHeader" });
  }
  if (proof && !draft.proofSecret?.value.trim() && !draft.proofSecret?.kept) {
    found.push({ at: "t", part: "proofSecret" });
  }
  // It would run and do nothing: the first set aside says so, for them all.
  const aside = leavesToDo(draft.actions)
    ? undefined
    : firstAside(draft.actions);
  if (aside) found.push({ at: aside, part: "aside" });
  draft.actions.forEach((action, index) => {
    const at = `a${String(index)}`;
    // A script set aside waits for the instance to run scripts again.
    const runs = (step: AutomationAction) =>
      scripts || isAside(action) || isAside(step);
    // Nothing else it lacks matters until it has a row to act on.
    if (
      draft.trigger &&
      ((triggerRow(draft.trigger.type) !== "row" &&
        ROW_ACTIONS.has(action.type)) ||
        (triggerRow(draft.trigger.type) === "none" && namesRowFields(action)))
    ) {
      found.push({ at, part: "row" });
      return;
    }
    if (action.type === "answer" && draft.trigger) {
      const refusal = answerRefusal({
        trigger: draft.trigger,
        actions: draft.actions,
      });
      if (refusal) {
        found.push({ at, part: NO_ANSWER[refusal] });
        return;
      }
    }
    if (action.type === "import_file") {
      if (draft.trigger && triggerRow(draft.trigger.type) !== "none") {
        found.push({ at, part: "clock" });
        return;
      }
      found.push(...importProblems(action, at));
      return;
    }
    if (action.type === "wait") {
      // Its condition is met by the row that started the run.
      if (
        action.until &&
        draft.trigger &&
        triggerRow(draft.trigger.type) !== "row"
      ) {
        found.push({ at, part: "until" });
        return;
      }
      found.push(...filterProblems(action.until, at));
      // What it waits for is what comes after it.
      if (index === draft.actions.length - 1) found.push({ at, part: "after" });
      return;
    }
    const steps = (list: readonly AutomationStep[], where: string) =>
      list.flatMap((step, place) =>
        stepProblems(step, `${at}.${where}${String(place)}`, runs(step)),
      );
    if (action.type === "branch") {
      found.push(
        ...filterProblems(action.when, at),
        ...steps(action.then, "then"), // NOSONAR: a stored JSON key holding steps, never a function
        ...steps(action.otherwise ?? [], "otherwise"),
      );
    } else if (action.type === "for_each") {
      found.push(
        ...filterProblems(action.filter, at),
        ...steps(action.actions, "each"),
      );
    } else {
      found.push(...stepProblems(action, at, runs(action)));
    }
  });
  return [...found, ...secretProblems(draft.secrets ?? [], proof?.secret)];
}
