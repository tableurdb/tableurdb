import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  Input,
  Label,
} from "@tableurdb/ui";
import {
  useEffect,
  useRef,
  useState,
  type SubmitEvent,
  type ReactNode,
} from "react";
import { useLingui } from "@lingui/react/macro";
import { refusedAs, useErrorText } from "../../lib/errors";
import { useNeeds } from "../../lib/form-needs";
import { NoFault } from "../../lib/no-fault";
import { reportFailure } from "../../lib/report-failure";

/**
 * What a dialog's action refuses in its own words, before asking the
 * server: said in the dialog like what the server refuses, and told to
 * nobody else.
 */
export class Refused extends NoFault {}

/**
 * What the server refused, kept to be said inside the dialog that asked,
 * just above its buttons. A toast in the window's corner lay over a wide
 * dialog's Save, and stayed there while the pointer went to the button.
 * Anything that is not the server's answer is told to the instance too,
 * as a page that failed.
 */
export function useRefusal() {
  const errorText = useErrorText();
  const [text, setText] = useState<string | null>(null);
  const [meanwhile, setMeanwhile] = useState(false);
  return {
    text,
    /** Someone else saved it since the editor opened (`SavedMeanwhile`). */
    meanwhile: meanwhile && text !== null,
    say: (cause: unknown) => {
      // Theirs could not be read: which of the two is kept is still asked.
      setMeanwhile((was) => was || refusedAs(cause, "saved_meanwhile"));
      if (cause instanceof Refused) {
        setText(cause.message);
        return;
      }
      setText(errorText(cause));
      reportFailure("error", cause);
    },
    /** A refusal written by the dialog itself. */
    show: (message: string) => {
      setMeanwhile(false);
      setText(message);
    },
    clear: () => {
      setMeanwhile(false);
      setText(null);
    },
  };
}

/** A dialog's refusal, where its reader looks: above the buttons. */
export function Refusal(props: { text: string | null; className?: string }) {
  if (!props.text) return null;
  return (
    <p role="alert" className={cn("mt-3 text-sm text-danger", props.className)}>
      {props.text}
    </p>
  );
}

/**
 * The refusal of an editor that saves something whole (ADR 0311). What was
 * typed stays; where someone else saved the thing since the editor opened,
 * whoever is typing says which of the two is kept.
 */
export function SavedMeanwhile({
  refusal,
  className,
  ...choice
}: {
  refusal: ReturnType<typeof useRefusal>;
  className?: string;
} & Parameters<typeof MineOrTheirs>[0]) {
  return (
    <div className={className}>
      <Refusal text={refusal.text} />
      {refusal.meanwhile ? <MineOrTheirs {...choice} /> : null}
    </div>
  );
}

/** What holds a button, the nearest first, up to the form or section it is in. */
function around(button: Element): Element[] {
  const last = button.closest("form, section");
  const places: Element[] = [];
  let at = last && button.parentElement;
  while (at) {
    places.push(at);
    at = at === last ? null : at.parentElement;
  }
  return places;
}

/** The control to go on from in there: what saves it, or the first. */
const controlOf = (place: Element) =>
  place.querySelector<HTMLElement>("button[type=submit]:enabled") ??
  place.querySelector<HTMLElement>(
    "select:enabled, input:enabled, textarea:enabled, button:enabled",
  );

/**
 * Which of the two is kept, what was typed or what someone else saved: asked
 * where whoever saved is looking, in a form taller than the window too. On a
 * page, the button pressed goes with its answer: the keyboard returns to the
 * nearest control, or it would begin again from the page's top. A dialog
 * keeps it by itself (`backToDialog`).
 */
export function MineOrTheirs(props: {
  busy: boolean;
  onMine: () => unknown;
  onTheirs: () => unknown;
}) {
  const { t } = useLingui();
  const asked = useRef<HTMLDivElement>(null);
  useEffect(() => {
    asked.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const choose = (button: HTMLElement, answer: unknown) => {
    if (!(answer instanceof Promise)) return;
    const places = around(button);
    void answer.then(() => {
      setTimeout(() => {
        if (document.activeElement !== document.body) return;
        const left = places.filter((place) => place.isConnected);
        left.map(controlOf).find(Boolean)?.focus();
      }, 50);
    });
  };
  return (
    <div ref={asked} className="mt-2 flex flex-wrap gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={props.busy}
        onClick={(event) => choose(event.currentTarget, props.onMine())}
      >
        {t`Save mine over it`}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={props.busy}
        onClick={(event) => choose(event.currentTarget, props.onTheirs())}
      >
        {t`Drop mine and read theirs`}
      </Button>
    </div>
  );
}

/**
 * The keyboard goes back to a dialog that stays once it was answered. The
 * button that had it waited, disabled or gone since, and lost it: left on
 * the page, which is inert behind a dialog, neither Escape nor Tab reached
 * the dialog again. It returns to what held it when that takes it back,
 * or to the dialog on top; whoever went on to something else keeps it there.
 */
export function backToDialog(held: Element | null = null): void {
  setTimeout(() => {
    // While the answer is awaited, the dialog itself may have taken it.
    const now = document.activeElement;
    if (now !== document.body && !(held && now?.contains(held))) return;
    if (held instanceof HTMLElement && held.isConnected) held.focus();
    if (document.activeElement !== document.body) return;
    const open = document.querySelectorAll<HTMLElement>('[role="dialog"]');
    open[open.length - 1]?.focus();
  }, 50);
}

/**
 * What an editor asks of the server, one thing at a time: a refusal is said
 * in it (`SavedMeanwhile`), and what was typed stays.
 */
export function useAsking() {
  const refusal = useRefusal();
  const [busy, setBusy] = useState(false);
  return {
    refusal,
    busy,
    ask: (action: () => Promise<void>) => {
      const held = document.activeElement;
      setBusy(true);
      return action()
        .catch((cause: unknown) => refusal.say(cause))
        .finally(() => {
          setBusy(false);
          backToDialog(held);
        });
    },
  };
}

/**
 * Runs a dialog's action and says whether the dialog may close.
 *
 * An action that throws is said in the dialog (`refusal`, drawn by
 * `Refusal`), and the dialog stays open to be tried again. An action
 * that answers `false` did not go through and has said why itself (a
 * name typed wrong, a proof given up): the dialog stays open too.
 * Anything else it answers closes it.
 */
export function useAction(): {
  run: (action: () => unknown) => Promise<boolean>;
  refusal: string | null;
} {
  const refusal = useRefusal();
  return {
    run: async (action) => {
      refusal.clear();
      const held = document.activeElement;
      let done = false;
      try {
        done = (await action()) !== false;
      } catch (cause) {
        refusal.say(cause);
      }
      if (!done) backToDialog(held);
      return done;
    },
    refusal: refusal.text,
  };
}

/**
 * A dialog's own submit. React hands it on to the form the dialog is
 * written in, over the page between them: that form is not sent with it.
 */
function keepSubmit(event: SubmitEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

type PromptProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  label: string;
  initial?: string;
  submitLabel?: string;
  /** Throws what it could not do; answers `false` once it said why itself. */
  onSubmit: (value: string) => unknown;
  /** What to show between the field and the buttons. */
  children?: ReactNode;
  /**
   * What to show under the buttons: a list that comes once it is read moves
   * none of them from under the pointer there.
   */
  under?: ReactNode;
  /** An empty value is submitted too: it clears what was there. */
  optional?: boolean;
  /** Several lines of text. */
  multiline?: boolean;
  /**
   * What the text holds at most, as the server keeps it: a name's length, a
   * reason's. Several lines without one hold a view's description.
   */
  maxLength?: number;
};

export function PromptDialog(props: PromptProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent disposable={!props.multiline} title={props.title}>
        {/* Mounted while open only: each opening starts from `initial`. */}
        <PromptForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

function PromptForm(props: PromptProps) {
  const { t } = useLingui();
  const [value, setValue] = useState(props.initial ?? "");
  const [busy, setBusy] = useState(false);
  const { run, refusal } = useAction();
  const needs = useNeeds();
  async function submit(event: SubmitEvent) {
    keepSubmit(event);
    const filled = needs.met([
      {
        missing: !value.trim() && !props.optional,
        // Its label may be a whole sentence: the field is marked instead.
        say: t`This cannot be empty.`,
        field: "prompt-value",
      },
    ]);
    if (!filled) return;
    setBusy(true);
    const done = await run(() => props.onSubmit(value.trim()));
    setBusy(false);
    if (done) props.onOpenChange(false);
  }
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-2">
      <Label htmlFor="prompt-value">{props.label}</Label>
      {props.multiline ? (
        <textarea
          id="prompt-value"
          autoFocus // NOSONAR: a prompt opens with the caret in its field
          rows={4}
          maxLength={props.maxLength ?? 1_000}
          aria-invalid={needs.invalid("prompt-value")}
          className="w-full resize-y rounded-md border border-border bg-card px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      ) : (
        <Input
          id="prompt-value"
          autoFocus // NOSONAR: a prompt opens with the caret in its field
          aria-invalid={needs.invalid("prompt-value")}
          maxLength={props.maxLength}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      )}
      {props.children}
      <Refusal text={needs.said ?? refusal} />
      <DialogFooter>
        <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
          {t`Cancel`}
        </Button>
        <Button type="submit" disabled={busy}>
          {props.submitLabel ?? t`Save`}
        </Button>
      </DialogFooter>
      {props.under}
    </form>
  );
}

type ConfirmProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  /** Whether what it shows says it cannot be done as things are. */
  blocked?: boolean;
  /** Throws what it could not do; answers `false` once it said why itself. */
  onConfirm: () => unknown;
  /** What to show between the description and the buttons: Enter in a field
      of it confirms, as the button does. */
  children?: ReactNode;
};

export function ConfirmDialog(props: ConfirmProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        disposable
        title={props.title}
        description={props.description}
      >
        {/* Mounted while open only: a refusal goes with the dialog it was said in. */}
        <ConfirmForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

function ConfirmForm(props: ConfirmProps) {
  const { t } = useLingui();
  const [busy, setBusy] = useState(false);
  const { run, refusal } = useAction();
  async function confirm(event: SubmitEvent) {
    keepSubmit(event);
    if (busy) return;
    setBusy(true);
    const done = await run(props.onConfirm);
    setBusy(false);
    if (done) props.onOpenChange(false);
  }
  return (
    <form noValidate onSubmit={(event) => void confirm(event)}>
      {props.children}
      <Refusal text={refusal} className="mt-0 mb-3" />
      <DialogFooter className="mt-0">
        <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
          {t`Cancel`}
        </Button>
        <Button
          type="submit"
          variant={props.danger ? "danger" : "default"}
          disabled={busy || props.blocked}
        >
          {props.confirmLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
