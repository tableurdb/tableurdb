import { isLinkArray, type LinkValue } from "@tableurdb/core";
import { sendFile, tableFileUrl } from "../../lib/send-file";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
  getLocalTimeZone,
  Spinner,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState, type SubmitEvent } from "react";
import { Additions } from "../../lib/additions";
import { useSession } from "../../lib/session";
import type { CatalogColumn } from "../../lib/types";
import {
  answersHolding,
  filledRow,
  newRowDefaults,
  newRowFields,
} from "./new-row-fields";
import type { HowAdded } from "./row-writes";
import { useTableLinks } from "./table-links";
import { useTable } from "./table-context";
import { AnswerFields } from "../views/answer-fields";
import { useAnswers } from "../views/use-answers";

/**
 * A new row filled before it is sent: a client's database checks it as a
 * whole (a required value, a linked row), and a table of TableurDB's own
 * with a required field refuses an empty row. A row either would refuse
 * is never tried. What is refused is said under the field it names, or in a
 * message, and the values stay for another try.
 */
export function NewRowDialog(props: {
  open: boolean;
  columns: readonly CatalogColumn[];
  /** A client's table, whose database decides what a new row needs. */
  external: boolean;
  /** Names the table, where it is another than the one in view. */
  title?: string;
  /** Values the view, a card, a day or a template already gives the row. */
  initial?: Readonly<Record<string, unknown>>;
  onClose: () => void;
  /** `additions` names what it adds, sent again from the dialog too. */
  onCreate: (
    values: Record<string, unknown>,
    how: Pick<HowAdded, "refused" | "additions">,
  ) => Promise<string | undefined>;
}) {
  const { t } = useLingui();
  const { people, peopleFailed, locale, table } = useTable();
  const me = useSession().data?.id;
  // A client's database gives its own defaults, which it alone knows.
  const defaults = newRowDefaults(props.external ? [] : props.columns, {
    me: people.members.find(({ id }) => id === me)?.id ?? null,
    timeZone: getLocalTimeZone(),
  });
  const asked = newRowFields(props.columns).map((column) => ({
    column,
    label: column.label,
    ...(defaults.later.has(column.name)
      ? { description: t`Left empty, it takes the moment the row is added.` }
      : {}),
    required: column.required && !defaults.later.has(column.name),
  }));
  const answers = useAnswers({
    given: {},
    opens: answersHolding(
      props.columns,
      { ...defaults.shown, ...props.initial },
      locale,
    ),
    linked: Object.fromEntries(
      Object.entries(props.initial ?? {}).filter(
        (entry): entry is [string, LinkValue[]] => isLinkArray(entry[1]),
      ),
    ),
    locale,
  });
  const links = useTableLinks();
  const [busy, setBusy] = useState(false);
  const [additions] = useState(() => new Additions());

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const answered = answers.read(asked);
    if (!answered) return;
    const out = filledRow(asked, answered, {
      initial: props.initial ?? {},
      emptied: answers.emptied,
    });
    setBusy(true);
    try {
      const id = await props.onCreate(out, {
        refused: (cause) => answers.refusedIn(asked, cause),
        additions,
      });
      if (id) {
        // The row appears in the grid: that is the confirmation.
        answers.clear();
        props.onClose();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        fullOnPhone
        title={props.title ?? t`New row`}
        description={
          props.external
            ? t`The row is added in the client's database, which checks the values. A field left empty takes the database's default.`
            : t`Fields marked with an asterisk need a value before the row is added.`
        }
      >
        <DialogDraft changed={answers.changed} />
        <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
          <AnswerFields
            asked={asked}
            answers={answers}
            people={people}
            peopleFailed={peopleFailed}
            send={(field, file) =>
              sendFile(tableFileUrl(table.id, field.name), file)
            }
            links={links}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              {t`Cancel`}
            </Button>
            <Button type="submit" disabled={busy || answers.sending}>
              {busy ? <Spinner /> : null}
              {t`Add the row`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
