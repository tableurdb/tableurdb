import { Checkbox } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useId } from "react";

/** Who asks a link to be for signed-in people, whatever its maker chooses. */
export type SignInAsked = "instance" | "form" | null;

/**
 * Keeps a public link to the people signed in to the instance (ADR 0261).
 * Where the instance asks it of every link, or the form because it takes one
 * answer from each person (ADR 0291), it is said and not chosen.
 */
export function SignedInOnly({
  checked,
  askedBy,
  form,
  onChange,
}: {
  checked: boolean;
  askedBy: SignInAsked;
  /** Its answers then carry the name of who sends them. */
  form: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useLingui();
  const hint = useId();
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={checked || askedBy !== null}
          disabled={askedBy !== null}
          aria-describedby={hint}
          onChange={(event) => onChange(event.target.checked)}
        />
        {t`Only for signed-in people`}
      </label>
      <p id={hint} className="text-xs text-muted-foreground">
        {askedBy === "instance"
          ? t`An administrator asks it of every public link on this instance.`
          : askedBy === "form"
            ? t`This form takes one answer from each person: its links ask who answers. Each answer is recorded under the name of whoever sends it.`
            : form
              ? t`Anyone with an account on this instance, with or without a role here. Each answer is recorded under the name of whoever sends it.`
              : t`Anyone with an account on this instance, with or without a role here.`}
      </p>
    </div>
  );
}
