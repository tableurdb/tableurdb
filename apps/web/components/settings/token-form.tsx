import { Button, Input, Label } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { useAct } from "../../lib/act";
import { useCopy } from "../../lib/clipboard";
import { useNeeds } from "../../lib/form-needs";
import { useSubmitGuard } from "../../lib/submit-guard";
import { Refusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";

/** What a new token is asked with, whoever it is for. */
export type TokenAsked = {
  name: string;
  /** The bases it is kept to: every one its account reaches when absent. */
  baseIds: string[] | undefined;
  readOnly: boolean;
  allowDelete: boolean | undefined;
  days: number | undefined;
};

/**
 * Makes an API token, then shows it once: its own for a person, in their
 * settings, or a program's, on its page of Administration.
 */
export function TokenForm({
  bases,
  basesError,
  maxDays,
  onMake,
}: {
  bases: ReadonlyArray<{ id: string; name: string }>;
  basesError?: unknown;
  /** The most days a token lives on this instance. */
  maxDays: number;
  /** Makes it and gives its secret. */
  onMake: (asked: TokenAsked) => Promise<string>;
}) {
  const { t } = useLingui();
  const copy = useCopy();
  const { run } = useAct();
  const needs = useNeeds();
  // A secret made once per click: a second, made while the first was on
  // its way, would live with a secret nobody was shown.
  const making = useSubmitGuard();
  const [name, setName] = useState("");
  const [days, setDays] = useState("");
  const [baseIds, setBaseIds] = useState<string[]>([]);
  // A new token reads only unless asked, and one that writes does not
  // delete unless asked (ADR 0079).
  const [readOnly, setReadOnly] = useState(true);
  const [allowDelete, setAllowDelete] = useState(false);
  const [made, setMade] = useState("");

  const make = async () => {
    const token = await onMake({
      name,
      baseIds: baseIds.length > 0 ? baseIds : undefined,
      readOnly,
      allowDelete: readOnly ? undefined : allowDelete,
      days: days ? Number(days) : undefined,
    });
    setMade(token);
    setName("");
    setDays("");
    setBaseIds([]);
    setReadOnly(true);
    setAllowDelete(false);
  };

  return (
    <>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const named = needs.met([
            {
              missing: !name.trim(),
              say: t`Give the token a name.`,
              field: "token-name",
            },
          ]);
          if (named) void making.guard(() => run(make));
        }}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="token-name">{t`Token name`}</Label>
          <Input
            id="token-name"
            aria-invalid={needs.invalid("token-name")}
            placeholder={t`Token name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="token-days">{t`Days`}</Label>
          <Input
            id="token-days"
            type="number"
            className="w-28"
            placeholder={t`${{ days: Math.min(30, maxDays) }} days`}
            min={1}
            max={maxDays}
            value={days}
            onChange={(event) => setDays(event.target.value)}
          />
        </div>
        <Button type="submit" disabled={making.busy}>
          {t`Create`}
        </Button>
        <div className="flex w-full flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span>{t`Reachable bases:`}</span>
          {basesError ? (
            <LoadFailed error={basesError} part />
          ) : baseIds.length === 0 ? (
            <span>{t`All bases`}</span>
          ) : null}
          {bases.map((base) => (
            <label key={base.id} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={baseIds.includes(base.id)}
                onChange={(event) =>
                  setBaseIds((current) =>
                    event.target.checked
                      ? [...current, base.id]
                      : current.filter((id) => id !== base.id),
                  )
                }
              />
              {base.name}
            </label>
          ))}
          <label className="ml-auto flex items-center gap-1">
            <input
              type="checkbox"
              checked={readOnly}
              onChange={(event) => {
                setReadOnly(event.target.checked);
                if (event.target.checked) setAllowDelete(false);
              }}
            />
            {t`Read only`}
          </label>
          {readOnly ? null : (
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={allowDelete}
                onChange={(event) => setAllowDelete(event.target.checked)}
              />
              {t`Allow deleting rows`}
            </label>
          )}
        </div>
        <Refusal text={needs.said} className="mt-0 basis-full" />
      </form>
      {made ? (
        <div className="flex flex-col gap-1 rounded-md border border-primary/40 bg-accent/40 p-2">
          <p className="text-xs">
            {t`Copy this token now: it will not be shown again.`}
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate text-xs">{made}</code>
            <Button size="xs" variant="outline" onClick={() => copy(made)}>
              {t`Copy`}
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
