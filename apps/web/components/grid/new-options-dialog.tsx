import { Button, Dialog, DialogContent, DialogFooter } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { NewOptions } from "../fields/new-options";

/** Makes the options, pastes the rest without them, or gives the paste up. */
export type NewOptionsAnswer = "create" | "leave" | null;

/** How many names of one field are shown: the rest are counted. */
const SHOWN = 12;

/**
 * Asked before a paste is written, of whoever may change the fields: the
 * options made and the cells pasted are then what they saw.
 */
export function NewOptionsDialog(props: {
  asked: readonly NewOptions[];
  onAnswer: (answer: NewOptionsAnswer) => void;
}) {
  const { t } = useLingui();
  const count = props.asked.reduce((sum, { names }) => sum + names.length, 0);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onAnswer(null);
      }}
    >
      <DialogContent
        disposable
        title={t`Create the missing options?`}
        description={t`Some of the pasted values are not options of their field yet.`}
      >
        <dl className="flex flex-col gap-3 text-sm">
          {props.asked.map(({ column, names }) => (
            <div key={column.name}>
              <dt className="font-medium">{column.label}</dt>
              <dd className="mt-1 text-muted-foreground">
                <ul className="flex flex-wrap gap-1">
                  {names.slice(0, SHOWN).map((name) => (
                    <li
                      key={name}
                      className="max-w-full truncate rounded-sm border border-border px-1.5 py-0.5 text-foreground"
                    >
                      {name}
                    </li>
                  ))}
                  {names.length > SHOWN ? (
                    <li className="px-1.5 py-0.5">
                      {plural(names.length - SHOWN, {
                        one: "and # more",
                        other: "and # more",
                      })}
                    </li>
                  ) : null}
                </ul>
              </dd>
            </div>
          ))}
        </dl>
        <DialogFooter>
          <Button variant="ghost" onClick={() => props.onAnswer("leave")}>
            {t`Paste without them`}
          </Button>
          <Button onClick={() => props.onAnswer("create")}>
            {plural(count, {
              one: "Create # option and paste",
              other: "Create # options and paste",
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
