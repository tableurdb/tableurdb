import { Button, partHeading, Select } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { trpc } from "../../lib/trpc";
import type { Given } from "../../lib/types";
import { givenValue, useRoleLabel } from "../settings/role-label";
import { RoleEnd, RoleEndText } from "../settings/role-end";
import { RoleOptions } from "../settings/role-options";
import { ConfirmDialog } from "../shell/dialogs";
import { useGiveBaseRole } from "./give-base-role";
import { GiveRoleOnBase } from "./give-role";
import { EffectiveRights } from "./effective-rights";
import { useRefreshAccount } from "./refresh-account";
import { sayAndReport } from "../../lib/act";

type Membership = {
  id: string;
  name: string;
  role: Given | null;
  /** The group that gives the role; null for the person's own. */
  viaGroup: string | null;
  /** When the role ends (ADR 0146), or null. */
  endsAt: string | null;
};

/** A base's name, which opens what the person may do in it. */
function RightsToggle({
  name,
  open,
  onToggle,
}: {
  name: string;
  open: boolean;
  onToggle: () => void;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      className="flex min-w-32 flex-1 items-center gap-1 text-left hover:underline"
      aria-expanded={open}
      onClick={onToggle}
    >
      <Chevron
        className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <span className="truncate">{name}</span>
    </button>
  );
}

/**
 * A person's bases and roles on their Administration page (ROADMAP #68).
 * An administrator gives a role on any live base, changes the person's
 * own roles, or takes one away, each on the change trail under their name
 * (ADR 0057); a role a group gives is shown, and changes with the group.
 * A base they reach by its tables alone is shown with what they may do
 * there: those roles, and their rules, are the base's owner's to change.
 */
export function AccountBases({
  userId,
  name,
  bases,
  tableBases,
  program,
  canChange,
}: {
  userId: string;
  name: string;
  bases: readonly Membership[];
  /** The bases they reach by a role on some tables alone (ADR 0131). */
  tableBases: readonly { id: string; name: string; tables: number }[];
  /** An account a program acts as: it owns no base (ADR 0269). */
  program: boolean;
  canChange: boolean;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const roleLabel = useRoleLabel();
  const [removing, setRemoving] = useState<Membership | null>(null);
  const [busy, setBusy] = useState(false);
  const [openRights, setOpenRights] = useState<string | null>(null);
  const giving = useGiveBaseRole();
  const own = new Set(
    bases.filter((base) => base.viaGroup === null).map((base) => base.id),
  );

  const refresh = useRefreshAccount();
  async function setOn(baseId: string, next: string): Promise<boolean> {
    setBusy(true);
    try {
      if (!(await giving.give({ userId, baseId, role: next }))) return false;
      await refresh();
      return true;
    } catch (cause) {
      sayAndReport(cause, errorText);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="flex flex-col gap-1.5 text-sm">
      <h3 className={partHeading()}>{t`Bases and roles`}</h3>
      {bases.length === 0 && tableBases.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {canChange
            ? t`No base yet. Give them a role on one below.`
            : t`No base yet.`}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-sm border border-border">
          {bases.map((base) => {
            const rowKey = `${base.id}:${base.viaGroup ?? ""}`;
            const rightsOpen = openRights === rowKey;
            return (
              <li key={rowKey}>
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <RightsToggle
                    name={base.name}
                    open={rightsOpen}
                    onToggle={() => setOpenRights(rightsOpen ? null : rowKey)}
                  />
                  {base.viaGroup !== null ? (
                    <span className="flex flex-col items-end text-xs text-muted-foreground">
                      {t`${{ role: roleLabel(base.role) }}, through the group ${{ group: base.viaGroup }}`}
                      <RoleEndText endsAt={base.endsAt} />
                    </span>
                  ) : canChange ? (
                    <span className="flex flex-wrap items-center gap-1">
                      <Select
                        aria-label={t`Role on ${{ base: base.name }}`}
                        className="w-36"
                        value={givenValue(base.role)}
                        disabled={busy}
                        onChange={(event) => {
                          const next = event.target.value;
                          void setOn(base.id, next);
                        }}
                      >
                        <RoleOptions program={program} />
                      </Select>
                      {givenValue(base.role) !== "owner" ? (
                        <RoleEnd
                          save={(endsAt) =>
                            trpc.admin.setBaseRoleEnd.mutate({
                              baseId: base.id,
                              userId,
                              endsAt,
                            })
                          }
                          endsAt={base.endsAt}
                          of={{ base: base.name }}
                          onChanged={refresh}
                        />
                      ) : (
                        <span className="w-32 max-md:hidden" aria-hidden />
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t`Remove from ${{ base: base.name }}`}
                        onClick={() => setRemoving(base)}
                      >
                        <X className="h-4 w-4" aria-hidden />
                      </Button>
                    </span>
                  ) : (
                    <span className="flex flex-col items-end text-xs text-muted-foreground">
                      {roleLabel(base.role)}
                      <RoleEndText endsAt={base.endsAt} />
                    </span>
                  )}
                </div>
                {rightsOpen ? (
                  <EffectiveRights userId={userId} baseId={base.id} />
                ) : null}
              </li>
            );
          })}
          {tableBases.map((base) => {
            const rightsOpen = openRights === base.id;
            return (
              <li key={base.id}>
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <RightsToggle
                    name={base.name}
                    open={rightsOpen}
                    onToggle={() => setOpenRights(rightsOpen ? null : base.id)}
                  />
                  <span className="text-xs text-muted-foreground">
                    {plural(base.tables, {
                      one: "A role on # table alone",
                      other: "A role on # tables alone",
                    })}
                  </span>
                </div>
                {rightsOpen ? (
                  <EffectiveRights userId={userId} baseId={base.id} />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {canChange ? (
        <GiveRoleOnBase held={own} program={program} give={setOn} />
      ) : null}

      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Remove ${{ name }} from ${{ base: removing.name }}?`}
          description={t`They lose their own role on the base and its tables at once, and their open pages reload. A role a group gives them stays.`}
          confirmLabel={t`Remove`}
          onConfirm={async () => {
            await trpc.admin.removeBaseRole.mutate({
              userId,
              baseId: removing.id,
            });
            await refresh();
          }}
        />
      ) : null}
      {giving.dialogs}
    </section>
  );
}
