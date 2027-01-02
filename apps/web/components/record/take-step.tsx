import { msg } from "@lingui/core/macro";
import type { StatusCircuit, StatusTransition } from "@tableurdb/core";
import { stateByKey } from "@tableurdb/core";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  Input,
  Label,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import {
  type ReactNode,
  type SubmitEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { refusedAs, useErrorText } from "../../lib/errors";
import { SaidNoFault } from "../../lib/no-fault";
import { useSession } from "../../lib/session";
import { trpc } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import type { Keep } from "../../lib/undo-stack";
import {
  backToDialog,
  ConfirmDialog,
  PromptDialog,
  Refusal,
  useRefusal,
} from "../shell/dialogs";
import { useTable } from "../table/table-context";
import { blankFields } from "./blank-fields";
import { circuitWord } from "./circuit-labels";
import { signatureAsks, type SignatureAsks } from "./signature-asks";
import { sayAndReport } from "../../lib/act";

/** A step to take: of which row, along which circuit, which one. */
type Step = {
  row: RowItem;
  circuit: StatusCircuit;
  transition: StatusTransition;
  /** Told whether the row has taken it; the first answer stands. */
  settle: (taken: boolean) => void;
};

/** A step that makes a sealed row writable again is confirmed first. */
function reopens(step: Step): boolean {
  const from =
    typeof step.row.tableurdb_status === "string"
      ? stateByKey(step.circuit, step.row.tableurdb_status)
      : undefined;
  const to = stateByKey(step.circuit, step.transition.toStateKey);
  return (
    step.transition.key === "unlock" ||
    (from?.seal === true && to?.rowWritable === true)
  );
}

/** What a step asks before it is taken, if anything. */
function asks(step: Step): "reason" | "sign" | "confirm" | null {
  // A signed step asks its reason, when it needs one, with the proof.
  if (step.transition.signature !== "none") return "sign";
  if (step.transition.requireReason) return "reason";
  return reopens(step) ? "confirm" : null;
}

/**
 * Takes a step of a row's circuit with what the step asks (ADR 0124,
 * 0130): the fields it wants filled, a reason, a signature, a confirmation
 * when it makes a sealed row writable again. What the server refuses is
 * said in the dialog that asked, which keeps what was typed. `take` starts
 * it, from the row's panel or a kanban's drop, and says in the end whether
 * the row has taken it; `dialogs` draws what it asks, where the caller puts
 * it. Only another step takes one back: undoing it says so, and changes
 * nothing. It is a gesture of its own, or part of the one whose `keep` it is
 * given. `shown` is the row of a panel, which the view may not have.
 */
export function useTakeStep(shown?: RowItem): {
  take: (
    row: RowItem,
    circuit: StatusCircuit,
    transition: StatusTransition,
    keep?: Keep,
  ) => Promise<boolean>;
  busy: boolean;
  /** Whether a dialog of it is there, which what is under it waits for. */
  asking: boolean;
  dialogs: ReactNode;
} {
  const { t, i18n } = useLingui();
  const table = useTable();
  const { rowsById } = table;
  const errorText = useErrorText();
  const [step, setStep] = useState<Step | null>(null);
  const [asking, setAsking] = useState<ReturnType<typeof asks>>(null);
  const [busy, setBusy] = useState(false);
  // The step whose dialog is there, and whether it is on its way.
  const open = useRef<{ step: Step; sent: boolean } | null>(null);

  /**
   * Its dialog goes. Unanswered, the step is not taken; on its way, the
   * server's answer says whether it is (`confirm`).
   */
  function leave(left: Step | undefined) {
    const dialog = open.current;
    if (!dialog || dialog.step !== left) return;
    open.current = null;
    if (!dialog.sent) left.settle(false);
  }
  const unmounted = useEffectEvent(() => leave(open.current?.step));
  useEffect(() => () => unmounted(), []);

  async function send(current: Step, input: Signed = {}): Promise<void> {
    setBusy(true);
    try {
      await trpc.rows.transition.mutate({
        tableId: table.table.id,
        rowId: current.row.id,
        transitionKey: current.transition.key,
        ...input,
      });
    } catch (error: unknown) {
      setBusy(false);
      throw error;
    }
    setBusy(false);
    current.settle(true);
  }

  /** Sends a step answered: refused, its dialog says why, while it is there. */
  async function confirm(current: Step, input?: Signed): Promise<void> {
    const dialog = open.current;
    if (dialog?.step === current) dialog.sent = true;
    try {
      await send(current, input);
    } catch (error: unknown) {
      if (dialog && open.current === dialog) dialog.sent = false;
      else {
        toast.error(errorText(error));
        current.settle(false);
      }
      throw error;
    }
  }

  function ask(
    row: RowItem,
    circuit: StatusCircuit,
    transition: StatusTransition,
  ): Promise<boolean> {
    const blank = blankFields(row, transition, table.table.columns);
    if (blank.length > 0) {
      // Known here: nobody writes a reason or signs for a step that waits.
      const name = circuitWord(i18n, "transition", transition);
      const fields = blank.join(", ");
      toast.error(t`“${name}” needs a value in: ${fields}`);
      return Promise.resolve(false);
    }
    return new Promise((settle) => {
      const next = { row, circuit, transition, settle };
      const question = asks(next);
      if (!question) {
        send(next).catch((cause: unknown) => {
          settle(false);
          sayAndReport(cause, errorText);
        });
        return;
      }
      open.current = { step: next, sent: false };
      setStep(next);
      setAsking(question);
    });
  }

  function take(
    row: RowItem,
    circuit: StatusCircuit,
    transition: StatusTransition,
    part?: Keep,
  ): Promise<boolean> {
    const taking = async (keep: Keep) => {
      const taken = await ask(row, circuit, transition);
      if (taken) {
        const step = circuitWord(i18n, "transition", transition);
        const stays = () =>
          Promise.reject(
            new SaidNoFault(
              msg`“${{ step: step }}” is a step of the circuit: Undo does not take it back, only another step does.`,
            ),
          );
        keep({ label: step, undo: stays, redo: stays });
      }
      return taken;
    };
    return part ? taking(part) : table.gesture(taking);
  }

  const close = () => {
    // The dialog of a step taken since is not this one's to close.
    if (open.current?.step !== step) return;
    leave(step);
    setAsking(null);
  };
  const label = step ? circuitWord(i18n, "transition", step.transition) : "";
  const reopening = !step
    ? ""
    : step.row.tableurdb_status === "signed"
      ? t`The row goes back to a writable state and can be changed again. Its signature stays in the history.`
      : t`The row goes back to a writable state and can be changed again.`;
  // Someone else may take a step of the row while this one's is being written:
  // what was typed stays, and the dialog says where the row now is.
  const now =
    step && (shown?.id === step.row.id ? shown : rowsById.get(step.row.id));
  const moved =
    now && !busy && now.tableurdb_status !== step.row.tableurdb_status
      ? step.circuit.states.find(({ key }) => key === now.tableurdb_status)
      : undefined;
  const movedOn = (
    <p role="status" className="text-sm text-warning empty:hidden">
      {moved
        ? t`Someone moved this row on meanwhile: it is now “${{ state: circuitWord(i18n, "state", moved) }}”.`
        : null}
    </p>
  );
  const dialogs = step ? (
    <>
      <PromptDialog
        open={asking === "reason"}
        onOpenChange={close}
        title={label}
        label={t`This transition needs a reason, kept in the audit trail.`}
        submitLabel={t`Confirm`}
        maxLength={500}
        onSubmit={(reason) => confirm(step, { reason })}
      >
        {reopens(step) ? (
          <p className="text-sm text-muted-foreground">{reopening}</p>
        ) : null}
        {movedOn}
      </PromptDialog>
      <SignDialog
        open={asking === "sign"}
        onOpenChange={close}
        transition={step.transition}
        onConfirm={(signed) => confirm(step, signed)}
      >
        {movedOn}
      </SignDialog>
      <ConfirmDialog
        open={asking === "confirm"}
        onOpenChange={close}
        title={label}
        description={reopening}
        confirmLabel={label}
        onConfirm={() => confirm(step)}
      >
        {movedOn}
      </ConfirmDialog>
    </>
  ) : null;
  return { take, busy, asking: asking !== null, dialogs };
}

/** What a signed step sends: its meaning, its proof, and its reason. */
type Signed = {
  reason?: string;
  meaning?: string;
  password?: string;
  factorCode?: string;
};

function SignDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transition: StatusTransition;
  onConfirm: (signed: Signed) => Promise<void>;
  /** What to show over its buttons. */
  children: ReactNode;
}) {
  const { t, i18n } = useLingui();
  const account = useSession().data;
  const asks = signatureAsks(
    account ?? { hasPassword: true, mfaMethods: [] },
    props.transition.signature === "step_up" ? "step_up" : "password",
  );
  const description: Record<SignatureAsks, string> = {
    password: t`Your signature commits you: enter your password again.`,
    password_or_code: t`Your signature commits you: enter your password again, or a code of your authenticator.`,
    code: t`Your signature commits you: enter a code of your authenticator.`,
    sign_in: t`Your signature commits you: your sign-in is its proof, when it is less than ten minutes old. Otherwise sign out, sign in again, and sign.`,
  };
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        title={circuitWord(i18n, "transition", props.transition)}
        description={description[asks]}
      >
        {props.open ? (
          <SignForm
            transition={props.transition}
            asks={asks}
            onOpenChange={props.onOpenChange}
            onConfirm={props.onConfirm}
          >
            {props.children}
          </SignForm>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function SignForm(props: {
  transition: StatusTransition;
  asks: SignatureAsks;
  onOpenChange: (open: boolean) => void;
  onConfirm: (signed: Signed) => Promise<void>;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const [meaning, setMeaning] = useState("");
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const refusal = useRefusal();
  const byPassword =
    props.asks === "password" || props.asks === "password_or_code";
  const byCode = props.asks === "password_or_code" || props.asks === "code";
  const asksReason = props.transition.requireReason;
  const typed =
    (byPassword && password.length >= 12) ||
    (byCode && code.trim().length >= 6);
  const proved = props.asks === "sign_in" || typed;
  const ready =
    meaning.trim() !== "" && proved && (!asksReason || reason.trim() !== "");
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!ready) return;
    refusal.clear();
    setBusy(true);
    const signed: Signed = {
      meaning: meaning.trim(),
      ...(asksReason ? { reason: reason.trim() } : {}),
      ...(props.asks === "sign_in"
        ? {}
        : byPassword && password.length >= 12
          ? { password }
          : { factorCode: code.trim() }),
    };
    try {
      await props.onConfirm(signed);
      props.onOpenChange(false);
    } catch (error: unknown) {
      // Its meaning and its reason stay; its proof is given again.
      setPassword("");
      setCode("");
      // The account is known here: the sentence for signing in names an email.
      if (refusedAs(error, "invalid_credentials")) {
        refusal.show(t`Wrong password or code`);
      } else {
        refusal.say(error);
      }
      backToDialog();
    }
    setBusy(false);
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Label htmlFor="sign-meaning">{t`Meaning`}</Label>
      <Input
        id="sign-meaning"
        autoFocus
        placeholder={t`For example: Approved, Verified, Reviewed`}
        value={meaning}
        maxLength={500}
        onChange={(event) => setMeaning(event.target.value)}
      />
      {asksReason ? (
        <>
          <Label htmlFor="sign-reason">{t`Reason`}</Label>
          <Input
            id="sign-reason"
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
          />
        </>
      ) : null}
      {byPassword ? (
        <>
          <Label htmlFor="sign-password">{t`Password`}</Label>
          <Input
            id="sign-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </>
      ) : null}
      {byCode ? (
        <>
          <Label htmlFor="sign-code">
            {byPassword
              ? t`Or a code of your authenticator`
              : t`Code of your authenticator`}
          </Label>
          <Input
            id="sign-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            maxLength={64}
            onChange={(event) => setCode(event.target.value)}
          />
        </>
      ) : null}
      {props.children}
      <Refusal text={refusal.text} />
      <DialogFooter>
        <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
          {t`Cancel`}
        </Button>
        <Button type="submit" disabled={busy || !ready}>
          {t`Sign`}
        </Button>
      </DialogFooter>
    </form>
  );
}
