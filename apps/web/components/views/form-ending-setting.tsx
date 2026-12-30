import {
  endingFault,
  type FilterEvalContext,
  type FormEndingConfig,
  isReplyAddress,
  MAX_FORM_ENDINGS,
  type ReplyTexts,
} from "@tableurdb/core";
import { Button, Input, Label, Textarea } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Filter, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import type { People } from "../../lib/people";
import type { CatalogColumn } from "../../lib/types";
import { editingOf } from "../fields/field-editing";
import { useConditionWords } from "../table/condition-words";
import { isOwnLink } from "../table/new-row-fields";
import { ConditionPanel } from "./display-condition";
import { MoveItem, newPartName } from "./form-section-setting";

/** What the form says of an answer, and where it leads: its own, or an ending's. */
export function ReplySetting({
  texts,
  keysId,
  onPatch,
}: {
  texts: ReplyTexts;
  /** What says the values its texts may hold. */
  keysId: string;
  onPatch: (next: Partial<ReplyTexts>) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  // What is wrong with the address typed, said under it.
  const [bad, setBad] = useState<string>();
  return (
    <>
      <Label htmlFor={`${id}-message`}>{t`Message after submit`}</Label>
      <Textarea
        id={`${id}-message`}
        className="min-h-14"
        maxLength={1_000}
        aria-describedby={keysId}
        defaultValue={texts.successMessage ?? ""}
        onBlur={(event) =>
          event.target.value !== (texts.successMessage ?? "") &&
          onPatch({ successMessage: event.target.value || undefined })
        }
      />
      <Label htmlFor={`${id}-address`}>{t`Redirect after submit`}</Label>
      <Input
        id={`${id}-address`}
        type="url"
        inputMode="url"
        placeholder="https://"
        maxLength={2_000}
        aria-invalid={bad !== undefined}
        aria-describedby={bad ? `${id}-bad ${keysId}` : keysId}
        defaultValue={texts.redirectUrl ?? ""}
        onBlur={(event) => {
          // Kept in its field until it is one: sent as it is, the server
          // refuses it, and with it all that is set after.
          const address = event.target.value.trim();
          const refused = address !== "" && !isReplyAddress(address);
          setBad(
            !refused
              ? undefined
              : /^https:\/\/[^/?#]*\{\{/i.test(address)
                ? t`Write the site's name itself: an answer fills only what follows it.`
                : t`Give an address that starts with https://.`,
          );
          if (!refused && address !== (texts.redirectUrl ?? "")) {
            onPatch({ redirectUrl: address || undefined });
          }
        }}
      />
      {bad ? (
        <p id={`${id}-bad`} className="text-xs text-danger">
          {bad}
        </p>
      ) : null}
    </>
  );
}

/**
 * What the form says instead of its own message, by what was answered (ADR
 * 0293): the first ending whose condition the answers meet.
 */
export function FormEndingsSetting({
  endings,
  asked,
  context,
  columns,
  people,
  keysId,
  onEndings,
}: {
  endings: readonly FormEndingConfig[];
  /** The fields the form asks: an ending's condition reads their answers. */
  asked: readonly CatalogColumn[];
  /** What their conditions are read with. */
  context: FilterEvalContext;
  /** Every field of the table, for the name of one that is asked no more. */
  columns: readonly CatalogColumn[];
  people: People;
  keysId: string;
  onEndings: (endings: FormEndingConfig[] | undefined) => void;
}) {
  const { t } = useLingui();
  const words = useConditionWords(columns, people);
  const id = useId();
  const names = new Set(asked.map(({ name }) => name));
  // Nobody's people are shown to a stranger: a link asks for none.
  const byLinks = new Set(
    asked.flatMap(({ name, fieldType }) =>
      editingOf(fieldType).by === "people" ? [] : [name],
    ),
  );
  const readable = asked.filter((column) => !isOwnLink(column));
  const set = (next: FormEndingConfig[]) =>
    onEndings(next.length > 0 ? next : undefined);
  const faults = {
    no_condition: t`Without a condition, it is never said.`,
    not_asked: t`Its condition reads a field this form does not ask: it is never said.`,
    says_nothing: t`A part of its condition has no value, or no longer fits its field: it is never said.`,
  };
  const faultOf = (ending: FormEndingConfig): string | undefined => {
    const fault = endingFault(ending, names, context);
    if (fault) return faults[fault];
    return endingFault(ending, byLinks, context)
      ? t`Its condition reads a person: the form's links ask for none, and never say it.`
      : undefined;
  };
  return (
    <div className="flex flex-col gap-2">
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {t`Say something else to some: the first ending whose condition the answers meet is said instead.`}
      </p>
      {endings.map((ending, place) => {
        const name = t`Ending ${{ number: place + 1 }}`;
        const fault = faultOf(ending);
        const condition = words.all(ending.showIf);
        return (
          <fieldset
            key={ending.ending}
            className="flex flex-col gap-2 border-t border-strong-border pt-2"
          >
            <legend className="sr-only">{name}</legend>
            <div className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 font-semibold" aria-hidden>
                {name}
              </span>
              <MoveItem
                name={name}
                place={place}
                items={endings}
                onItems={set}
              />
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6"
                aria-label={t`Remove: ${{ name }}`}
                onClick={() =>
                  set(endings.filter((other) => other.ending !== ending.ending))
                }
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </div>
            <ConditionPanel
              hint={t`Say it when the answers match:`}
              showIf={ending.showIf}
              columns={readable}
              people={people}
              onChange={(showIf) =>
                set(
                  endings.map((other) =>
                    other.ending === ending.ending
                      ? { ...other, showIf }
                      : other,
                  ),
                )
              }
            >
              <Button
                size="sm"
                variant="outline"
                className="h-auto min-h-8 self-start text-left whitespace-normal"
              >
                <Filter className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 break-words">
                  {condition
                    ? t`When ${{ condition }}`
                    : t`Choose when it is said`}
                </span>
              </Button>
            </ConditionPanel>
            {fault ? <p className="text-xs text-danger">{fault}</p> : null}
            <ReplySetting
              texts={ending}
              keysId={keysId}
              onPatch={(next) =>
                set(
                  endings.map((other) =>
                    other.ending === ending.ending
                      ? { ...other, ...next }
                      : other,
                  ),
                )
              }
            />
          </fieldset>
        );
      })}
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        disabled={endings.length >= MAX_FORM_ENDINGS || readable.length === 0}
        aria-describedby={`${id}-hint`}
        onClick={() => set([...endings, { ending: newPartName() }])}
      >
        <Plus className="h-4 w-4" aria-hidden />
        {t`Add an ending`}
      </Button>
    </div>
  );
}
