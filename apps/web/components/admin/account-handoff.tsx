import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  Label,
  ListPicker,
  Loading,
  notice,
  SkeletonText,
  Textarea,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { unreadable } from "../../lib/failed-reads";
import { useSession } from "../../lib/session";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { Refusal, useRefusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import {
  AccountName,
  useAccountChoices,
  type AccountChoice,
} from "./account-choices";

type Kept = RouterOutputs["admin"]["handOver"]["automations"]["kept"];

/** Automations or webhooks, each with the table and the base it is on. */
function Made({ title, items }: { title: string; items: Kept }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <ul className="mt-1 list-disc pl-4 text-xs">
        {items.map((item) => (
          <li key={item.id}>
            {item.name || "—"} · {item.base} / {item.table}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Hands a leaving person's work to someone who stays (ROADMAP #21): the
 * bases they alone own, and the automations and webhooks they made. It
 * says first what there is, then what moved and what could not: an
 * automation or a webhook runs with its author's rights, so it moves only
 * where the successor may manage its table.
 */
export function AccountHandoff({
  target,
  onClose,
}: {
  target: { id: string; displayName: string } | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      {/* Mounted while open only: each opening starts afresh. */}
      {target ? <HandoffForm target={target} onClose={onClose} /> : null}
    </Dialog>
  );
}

function HandoffForm({
  target,
  onClose,
}: {
  target: { id: string; displayName: string };
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const refusal = useRefusal();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const [successor, setSuccessor] = useState<AccountChoice | null>(null);
  const [revokeTokens, setRevokeTokens] = useState(false);
  const [reason, setReason] = useState("");
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<
    RouterOutputs["admin"]["handOver"] | null
  >(null);
  const info = useQuery(
    api.admin.handoffInfo.queryOptions({ userId: target.id }),
  );
  // Looked up once something is typed: an instance may hold hundreds of
  // accounts, and the one who takes over is known by name.
  const searching = typed.trim() !== "";
  const choices = useAccountChoices(typed, successor === null && searching);
  // A program takes over nobody's bases (ADR 0269).
  const programs = new Set(
    choices.found.flatMap((account) => (account.program ? [account.id] : [])),
  );
  const options = searching
    ? choices.options.filter(
        (option) => option.id !== target.id && !programs.has(option.id),
      )
    : [];
  const name = target.displayName;
  // An owner's role an administrator gives themselves asks why (ADR 0074).
  const asksReason =
    successor !== null &&
    successor.id === session.data?.id &&
    (info.data?.bases.length ?? 0) > 0;

  async function confirm() {
    if (!successor) return;
    refusal.clear();
    setBusy(true);
    try {
      const done = await trpc.admin.handOver.mutate({
        fromUserId: target.id,
        toUserId: successor.id,
        revokeTokens,
        ...(asksReason ? { reason: reason.trim() } : {}),
      });
      setResult(done);
      await Promise.all(
        [api.admin.account, api.admin.users, api.admin.handoffInfo].map(
          (procedure) =>
            queryClient.invalidateQueries({ queryKey: procedure.queryKey() }),
        ),
      );
      toast.success(t`Handed over to ${{ successor: successor.displayName }}`);
    } catch (cause) {
      refusal.say(cause);
    } finally {
      setBusy(false);
    }
  }

  if (result && successor) {
    const kept = result.automations.kept.length + result.webhooks.kept.length;
    return (
      <DialogContent
        className="max-w-md"
        title={t`Handed over to ${{ successor: successor.displayName }}`}
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>
            {plural(result.bases, {
              one: "# base",
              other: "# bases",
            })}
            {", "}
            {plural(result.automations.moved, {
              one: "# automation",
              other: "# automations",
            })}
            {", "}
            {plural(result.webhooks.moved, {
              one: "# webhook",
              other: "# webhooks",
            })}
            {result.tokensRevoked > 0
              ? ` · ${plural(result.tokensRevoked, { one: "# API token revoked", other: "# API tokens revoked" })}`
              : ""}
          </p>
          {kept > 0 ? (
            <>
              <p className={notice()}>
                {t`These stay with ${name}: ${{ successor: successor.displayName }} has no role to manage their tables. They stop working when ${name}'s account is disabled. Give ${{ successor: successor.displayName }} a role on those bases, then hand over again.`}
              </p>
              <Made title={t`Automations`} items={result.automations.kept} />
              <Made title={t`Webhooks`} items={result.webhooks.kept} />
            </>
          ) : null}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>{t`Done`}</Button>
        </DialogFooter>
      </DialogContent>
    );
  }

  const data = info.data;
  const nothing =
    data !== undefined &&
    data.bases.length === 0 &&
    data.automations.length === 0 &&
    data.webhooks.length === 0 &&
    data.tokens === 0;
  return (
    <DialogContent
      className="max-w-md"
      title={t`Hand over what ${name} owns?`}
      description={t`Someone who stays becomes an owner of the bases ${name} alone owns, and the author of the automations and webhooks ${name} made, where they may manage them. ${name}'s account and roles are left as they are.`}
    >
      {unreadable(info) ? (
        <LoadFailed error={info.error} part />
      ) : !data ? (
        <Loading>
          <SkeletonText lines={3} />
        </Loading>
      ) : nothing ? (
        <p className="text-sm text-muted-foreground">
          {t`Nothing to hand over: no base owned alone, no automation, no webhook, no API token.`}
        </p>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          {data.bases.length > 0 ? (
            <div>
              <p className="text-xs font-medium text-muted-foreground">
                {t`Bases owned alone`}
              </p>
              <ul className="mt-1 list-disc pl-4 text-xs">
                {data.bases.map((base) => (
                  <li key={base.id}>{base.name}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <Made title={t`Automations`} items={data.automations} />
          <Made title={t`Webhooks`} items={data.webhooks} />
          {successor ? (
            <div className="flex items-center justify-between gap-2 rounded-sm border border-border px-3 py-2">
              <AccountName
                name={successor.displayName}
                email={successor.email}
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setSuccessor(null)}
              >
                {t`Change`}
              </Button>
            </div>
          ) : (
            <ListPicker
              label={t`Who takes over`}
              listLabel={t`Accounts of the instance`}
              inputValue={typed}
              onInputChange={setTyped}
              options={options}
              selectionMode="single"
              selected={[]}
              onToggle={(id) =>
                setSuccessor(
                  choices.found.find((account) => account.id === id) ?? null,
                )
              }
              className="max-h-40"
              empty={
                !searching ? (
                  t`Type a name or an address`
                ) : choices.loading ? (
                  <Loading>
                    <SkeletonText lines={2} />
                  </Loading>
                ) : (
                  choices.empty
                )
              }
            />
          )}
          {asksReason ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="handoff-reason">
                {t`Why you take these bases`}
              </Label>
              <Textarea
                id="handoff-reason"
                rows={2}
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t`It is kept on the change trail and sent to those who run the bases.`}
              </p>
            </div>
          ) : null}
          {data.tokens > 0 ? (
            <label className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={revokeTokens}
                onChange={(event) => setRevokeTokens(event.target.checked)}
              />
              <span>
                {plural(data.tokens, {
                  one: "Revoke their API token too: a token is never handed over",
                  other:
                    "Revoke their # API tokens too: a token is never handed over",
                })}
              </span>
            </label>
          ) : null}
        </div>
      )}
      <Refusal text={refusal.text} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          {t`Cancel`}
        </Button>
        <Button
          onClick={() => void confirm()}
          disabled={
            busy ||
            !successor ||
            nothing ||
            !data ||
            (asksReason && reason.trim() === "")
          }
        >
          {t`Hand over`}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
