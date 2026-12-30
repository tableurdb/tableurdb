import type {
  AutomationAction,
  AutomationStep,
  AutomationTrigger,
} from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { toast } from "sonner";

export type TriggerType = AutomationTrigger["type"];
export type ActionType = AutomationAction["type"];
export type StepType = AutomationStep["type"];

/**
 * The kinds a list offers, in this order: a kind the server takes and this
 * list lacks does not compile.
 */
function offered<Kind extends string>(kinds: Record<Kind, true>): Kind[] {
  return Object.keys(kinds) as Kind[];
}

export const TRIGGERS = offered<TriggerType>({
  row_created: true,
  row_updated: true,
  value_changed: true,
  row_deleted: true,
  enters_filter: true,
  figure_passes: true,
  step_taken: true,
  commented: true,
  form_submitted: true,
  schedule: true,
  button: true,
  webhook: true,
  called: true,
});
/** The actions that hold no other. */
const STEPS = offered<StepType>({
  update_record: true,
  delete_record: true,
  create_record: true,
  send_email: true,
  call_webhook: true,
  send_slack: true,
  send_teams: true,
  notify: true,
  read_dashboard: true,
  make_link: true,
  run_script: true,
  call_automation: true,
  answer: true,
});
/** What a branch or a loop holds: a call is answered at the end alone. */
export const HELD_STEPS = STEPS.filter((type) => type !== "answer");
export const ACTIONS: ActionType[] = [
  ...STEPS,
  ...offered<Exclude<ActionType, StepType>>({
    import_file: true,
    wait: true,
    branch: true,
    for_each: true,
  }),
];

/** What a run's history says where one that had failed went on: no action. */
export const TAKEN_UP = "taken_up";
/** And of the rows its loop then left out. */
export const LEFT_OUT = "left_out";

/** An automation's triggers and actions, as its screens name them. */
export function useLabels() {
  const { t } = useLingui();
  const trigger = (type: TriggerType) =>
    ({
      row_created: t`A row is created`,
      row_updated: t`A row is updated`,
      value_changed: t`A field goes from one value to another`,
      enters_filter: t`A row meets a condition`,
      figure_passes: t`A figure passes a value`,
      step_taken: t`A row takes a step of its circuit`,
      commented: t`A row is commented on, or a thread resolved`,
      form_submitted: t`A form is submitted`,
      schedule: t`On a schedule`,
      button: t`A button is clicked`,
      row_deleted: t`A row is deleted`,
      webhook: t`A call to its address (incoming webhook)`,
      called: t`Another automation calls it`,
    })[type];
  const action = (type: ActionType) =>
    ({
      update_record: t`Update the row`,
      delete_record: t`Delete row`,
      create_record: t`Create a row`,
      send_email: t`Send an email`,
      call_webhook: t`Call a URL`,
      send_slack: t`Send to Slack`,
      send_teams: t`Send to Teams`,
      notify: t`Notify collaborators`,
      read_dashboard: t`Read a dashboard`,
      make_link: t`Make a link to complete the row`,
      run_script: t`Run a script`,
      call_automation: t`Call another automation`,
      answer: t`Answer the call`,
      import_file: t`Import a file from an address`,
      wait: t`Wait`,
      branch: t`If… then… otherwise…`,
      for_each: t`For each row of…`,
    })[type];
  /** A step's kind as a run kept it: one this version does not know shows as it is. */
  const step = (kind: string) => {
    if (kind === TAKEN_UP) return t`Taken up again`;
    if (kind === LEFT_OUT)
      return t`Left out: gone, or no longer kept by the filter`;
    const known = ACTIONS.find((type) => type === kind);
    return known ? action(known) : kind;
  };
  /** What started a run: its trigger, or the person who ran it by hand. */
  const started = (by: string) => {
    if (by === "manual") return t`Run by hand`;
    const known = TRIGGERS.find((type) => type === by);
    return known ? trigger(known) : by;
  };
  return { trigger, action, step, started };
}

/**
 * Tells whoever started a run by hand that it did all it could for now.
 * False when it failed, or did nothing: the caller says why.
 */
export function useRan(): (run: {
  status: string;
  passed?: number | undefined;
}) => boolean {
  const { t } = useLingui();
  return ({ status, passed = 0 }) => {
    if (status !== "success" && status !== "waiting") return false;
    if (passed > 0) {
      toast.info(
        plural(passed, {
          one: "It ran, but # action failed: its history says why",
          other: "It ran, but # actions failed: its history says why",
        }),
      );
    } else if (status === "success") toast.success(t`The automation ran`);
    else {
      toast.success(
        t`The automation ran as far as its wait. The rest comes later.`,
      );
    }
    return true;
  };
}
