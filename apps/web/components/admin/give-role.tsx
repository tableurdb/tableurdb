import {
  Button,
  ListPicker,
  Loading,
  Select,
  SkeletonText,
  type PickerOption,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { RoleOptions } from "../settings/role-options";
import { AccountName, useAccountChoices } from "./account-choices";
import { BaseName, useBaseChoices } from "./base-choices";

type Giving = {
  /** Those who hold one already: their role is changed in the list above. */
  held: ReadonlySet<string>;
  /** For a program, which owns no base. */
  program?: boolean;
  /** Gives it, and says whether it was given: refused, the choice stays. */
  give: (id: string, role: string) => Promise<boolean>;
};

/** Gives an account, or a group, a role on a base found by its name. */
export function GiveRoleOnBase(props: Giving) {
  const { t } = useLingui();
  const [typed, setTyped] = useState<string | null>(null);
  const bases = useBaseChoices(typed ?? "", typed !== null);
  return (
    <GiveRole
      {...props}
      opens={t`Give a role on a base`}
      find={t`Find a base`}
      list={t`Bases of the instance`}
      typed={typed}
      onTyped={setTyped}
      choices={bases}
      shown={(base) => (
        <BaseName name={base.name} owners={base.owners.join(", ")} />
      )}
      roleFor={(base) => t`Role on ${{ base: base.name }}`}
    />
  );
}

/** Gives a role on one base to an account found by its name or address. */
export function GiveRoleToAccount(props: Giving) {
  const { t } = useLingui();
  const [typed, setTyped] = useState<string | null>(null);
  const accounts = useAccountChoices(typed ?? "", typed !== null);
  return (
    <GiveRole
      {...props}
      opens={t`Give a role to someone`}
      find={t`Find an account`}
      list={t`Accounts of the instance`}
      typed={typed}
      onTyped={setTyped}
      choices={accounts}
      shown={(account) => (
        <AccountName name={account.displayName} email={account.email} />
      )}
      roleFor={(account) => t`Role for ${{ name: account.displayName }}`}
    />
  );
}

/**
 * The two steps of a role given from Administration: who or what, then
 * which role. Nothing is given before the last button.
 */
function GiveRole<Choice extends { id: string; program?: boolean }>({
  held,
  program,
  give,
  opens,
  find,
  list,
  typed,
  onTyped,
  choices,
  shown,
  roleFor,
}: Giving & {
  opens: string;
  find: string;
  list: string;
  /** What is searched; null while the picker is closed. */
  typed: string | null;
  onTyped: (typed: string | null) => void;
  choices: {
    found: readonly Choice[];
    options: PickerOption[];
    loading: boolean;
    empty: string;
  };
  shown: (choice: Choice) => ReactNode;
  roleFor: (choice: Choice) => string;
}) {
  const { t } = useLingui();
  const [chosen, setChosen] = useState<Choice | null>(null);
  /** One of the four by its key, or a made role by its id. */
  const [role, setRole] = useState("viewer");
  const [busy, setBusy] = useState(false);

  const close = () => {
    onTyped(null);
    setChosen(null);
    setRole("viewer");
  };
  async function confirm(choice: Choice) {
    setBusy(true);
    const given = await give(choice.id, role);
    setBusy(false);
    if (given) close();
  }

  if (typed === null) {
    return (
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        onClick={() => onTyped("")}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
        {opens}
      </Button>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border p-2">
      {chosen ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1">{shown(chosen)}</span>
          <Select
            aria-label={roleFor(chosen)}
            className="w-36"
            autoFocus // NOSONAR: the list the keyboard was in is gone
            value={role}
            onChange={(event) => setRole(event.target.value)}
          >
            <RoleOptions program={program === true || chosen.program} />
          </Select>
        </div>
      ) : (
        <ListPicker
          label={find}
          listLabel={list}
          inputValue={typed}
          onInputChange={onTyped}
          options={choices.options.filter((option) => !held.has(option.id))}
          selectionMode="single"
          selected={[]}
          onToggle={(id) =>
            setChosen(choices.found.find((choice) => choice.id === id) ?? null)
          }
          className="max-h-48"
          empty={
            choices.loading ? (
              <Loading>
                <SkeletonText lines={2} />
              </Loading>
            ) : (
              choices.empty
            )
          }
        />
      )}
      <div className="flex justify-end gap-1">
        <Button size="sm" variant="ghost" onClick={close}>
          {t`Cancel`}
        </Button>
        {chosen ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void confirm(chosen)}
          >
            {t`Give the role`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
