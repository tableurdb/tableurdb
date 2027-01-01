/**
 * A whole number a form is set with, or none: how many answers its links
 * take, for how many days one is corrected.
 */
import { cn, Label } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { intlLocale } from "../../lib/format";
import { wholeNumberIn } from "../grid/whole-number";
import { SavedInput } from "./saved-text";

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
  const numberIn = (text: string) => wholeNumberIn(text, 1, most);
  return (
    <>
      <Label htmlFor={id} className="mt-1">
        {label}
      </Label>
      <SavedInput
        id={id}
        inputMode="numeric"
        placeholder={none}
        aria-invalid={bad}
        aria-describedby={`${id}-said`}
        stored={value?.toString()}
        onSave={(text) => onValue(numberIn(text ?? "") ?? undefined)}
        // Kept in its field until it is one, as an address is.
        refuses={(text) => {
          const refused = text !== "" && numberIn(text) === null;
          setBad(refused);
          return refused;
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
