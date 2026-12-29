import { ceilingOf } from "@tableurdb/core";
import {
  Button,
  ListPicker,
  Loading,
  Select,
  SkeletonText,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Plus, X } from "lucide-react";
import { useState, type Dispatch, type SetStateAction } from "react";
import { RoleOptions } from "../settings/role-options";
import { BaseName, useBaseChoices } from "./base-choices";

/** A base chosen for a new account, with the role it gets there. */
export type FirstBase = {
  baseId: string;
  name: string;
  owners: string;
  /** One of the four by its key, or a made role by its id. */
  role: string;
};

/** At most this many bases at creation, as the server allows. */
const MAX_BASES = ceilingOf("people.file_bases");

/**
 * The bases a new account reaches from the start, found by name among every
 * live base of the instance (ADR 0057), each with its role.
 */
export function FirstBases({
  chosen,
  onChange,
  hint,
  program,
}: {
  chosen: readonly FirstBase[];
  onChange: Dispatch<SetStateAction<FirstBase[]>>;
  /** What is said while none is chosen. */
  hint: string;
  /** For a program, which owns no base. */
  program?: boolean;
}) {
  const { t } = useLingui();
  const [picking, setPicking] = useState(false);
  const [typed, setTyped] = useState("");
  const bases = useBaseChoices(typed, picking);
  const toggle = (baseId: string) => {
    if (chosen.some((row) => row.baseId === baseId)) {
      onChange((rows) => rows.filter((row) => row.baseId !== baseId));
      return;
    }
    const base = bases.found.find((row) => row.id === baseId);
    if (!base || chosen.length >= MAX_BASES) return;
    const { name, owners } = base;
    onChange((rows) => [
      ...rows,
      { baseId, name, owners: owners.join(", "), role: "viewer" },
    ]);
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{t`Bases`}</legend>
      {chosen.length === 0 ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {chosen.map((row) => (
            <li key={row.baseId} className="flex items-center gap-2">
              <span className="min-w-0 flex-1">
                <BaseName name={row.name} owners={row.owners} />
              </span>
              <Select
                aria-label={t`Role on ${{ base: row.name }}`}
                className="w-36"
                value={row.role}
                onChange={(event) => {
                  const role = event.target.value;
                  onChange((rows) =>
                    rows.map((other) =>
                      other.baseId === row.baseId ? { ...other, role } : other,
                    ),
                  );
                }}
              >
                <RoleOptions program={program} />
              </Select>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t`Remove ${{ base: row.name }}`}
                onClick={() => toggle(row.baseId)}
              >
                <X className="h-4 w-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {picking ? (
        <div className="flex flex-col rounded-sm border border-border">
          <ListPicker
            label={t`Find a base`}
            listLabel={t`Bases of the instance`}
            inputValue={typed}
            onInputChange={setTyped}
            options={bases.options}
            selectionMode="multiple"
            selected={chosen.map((row) => row.baseId)}
            onToggle={toggle}
            className="max-h-48"
            empty={
              bases.loading ? (
                <Loading>
                  <SkeletonText lines={2} />
                </Loading>
              ) : (
                bases.empty
              )
            }
          />
          <Button
            size="sm"
            variant="ghost"
            className="self-end"
            onClick={() => setPicking(false)}
          >
            {t`Done`}
          </Button>
        </div>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          disabled={chosen.length >= MAX_BASES}
          onClick={() => setPicking(true)}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t`Add bases`}
        </Button>
      )}
    </fieldset>
  );
}
