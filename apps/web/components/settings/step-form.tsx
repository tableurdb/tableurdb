import { useLingui } from "@lingui/react/macro";
import { Button, cn } from "@tableurdb/ui";
import type { ReactNode, SubmitEvent } from "react";
import { Refusal } from "../shell/dialogs";

/**
 * One step of a change of one's account (a second factor, the address): what
 * it asks, what is still wanting said above its buttons, and the way out.
 */
export function StepForm({
  className,
  said,
  send,
  danger,
  busy,
  more,
  onSend,
  onCancel,
  children,
}: {
  className?: string;
  said: string | null;
  /** What the button that sends says. */
  send: ReactNode;
  danger?: boolean;
  /** What was sent waits for its answer. */
  busy?: boolean;
  /** Another button, between the two. */
  more?: ReactNode;
  onSend: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <form
      noValidate
      className={cn("flex max-w-md flex-col gap-3", className)}
      onSubmit={(event: SubmitEvent) => {
        event.preventDefault();
        onSend();
      }}
    >
      {children}
      <Refusal text={said} className="mt-0" />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant={danger ? "danger" : "default"}
          disabled={busy}
        >
          {send}
        </Button>
        {more}
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t`Cancel`}
        </Button>
      </div>
    </form>
  );
}
