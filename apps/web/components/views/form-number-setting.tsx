/**
 * A whole number a form is set with, or none: how many answers its links
 * take, for how many days one is corrected.
 */
import { cn, Input, Label } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { intlLocale } from "../../lib/format";
import { wholeNumberIn } from "../grid/whole-number";

export function FormNumberSetting({
  id,
  label,
  none,
  most,
  value,
  said,
  onValue,
}: {
  id: string;
  label: string;
  /** What an empty field stands for. */
  none: string;
  most: number;
  value: number | undefined;
  /** What the number does, under it. */
  said: string;
  onValue: (value: number | undefined) => void;
}) {
  const { t, i18n } = useLingui();
  const [bad, setBad] = useState(false);
  return (
    <>
      <Label htmlFor={id} className="mt-1">
        {label}
      </Label>
      <Input
        id={id}
        inputMode="numeric"
        placeholder={none}
        defaultValue={value ?? ""}
        aria-invalid={bad}
        aria-describedby={`${id}-said`}
        onBlur={(event) => {
          const typed = event.target.value.trim();
          const next = wholeNumberIn(typed, 1, most);
          // Kept in its field until it is one, as an address is.
          setBad(typed !== "" && next === null);
          if (typed !== "" && next === null) return;
          if ((next ?? undefined) !== value) onValue(next ?? undefined);
        }}
      />
      <p
        id={`${id}-said`}
        className={cn("text-xs", bad ? "text-danger" : "text-muted-foreground")}
      >
        {bad
          ? t`Write a whole number, from 1 to ${{ most: most.toLocaleString(intlLocale(i18n.locale)) }}.`
          : said}
      </p>
    </>
  );
}
