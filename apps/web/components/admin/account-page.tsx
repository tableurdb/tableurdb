import { useEntityTab } from "./entity-tab";
import { AccountAttributes } from "./account-attributes";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  entityHeading,
  Label,
  Loading,
  partHeading,
  SkeletonSections,
  Textarea,
  textLink,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { LockKeyhole, MoreHorizontal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { unreadable } from "../../lib/failed-reads";
import { useNeeds } from "../../lib/form-needs";
import { useChangeIdentity } from "../../lib/identity";
import { useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { useWhen } from "../../lib/i18n";
import { Refusal, useRefusal } from "../shell/dialogs";
import { DrawnTogether } from "../shell/drawn-together";
import { LoadFailed } from "../shell/load-failed";
import {
  actionsOn,
  useAccountActions,
  type AccountAction,
  type AccountTarget,
} from "./account-actions";
import { AccountBases } from "./account-bases";
import { AccountExport } from "./account-export";
import { AccountInstanceRoles } from "./account-instance-roles";
import { AccountTokens } from "./account-tokens";
import { useAuthLabels } from "./auth-labels";
import { RightsAt } from "./rights-at";
import { BackLink } from "../shell/back-link";

/** The everyday actions, in view at the top of the page (ROADMAP #13). */
const IN_VIEW: readonly AccountAction[] = [
  "edit",
  "reset",
  "disable",
  "delete",
];

/**
 * One account in Administration (ROADMAP #19): who it is, where it comes
 * from and how it signs in, its bases and roles (and the group that gives
 * each), sessions, API tokens, and last sign-ins, with every action in
 * view or in its menu, as in the accounts list.
 */
export function AccountAdminPage({ userId }: { userId: string }) {
  const { t } = useLingui();
  const date = useWhen().instant;
  const api = useTRPC();
  const session = useSession();
  const navigate = useNavigate();
  const labels = useAuthLabels();
  const [opening, setOpening] = useState(false);
  const detail = useQuery(api.admin.account.queryOptions({ userId }));
  useEntityTab(detail.data?.displayName);
  const actions = useAccountActions({
    mails: detail.data?.smtpReady ?? false,
    onChanged: (action) => {
      if (action === "delete") {
        void navigate({ to: "/admin/people/accounts" });
      }
    },
  });
  const back = <BackLink to="/admin/people/accounts">{t`Accounts`}</BackLink>;
  if (unreadable(detail)) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <LoadFailed error={detail.error} />
      </div>
    );
  }
  if (!detail.data)
    return (
      <Loading>
        <SkeletonSections />
      </Loading>
    );
  const account = detail.data;
  const self = account.id === session.data?.id;
  const isAdmin = session.data?.isAdmin === true;
  // Nobody signs in to it: what its page says of signing in is left out.
  const program = account.origin === "program";
  const target: AccountTarget = {
    id: account.id,
    displayName: account.displayName,
    email: account.email,
    isAdmin: account.isAdmin,
    isSupport: account.isSupport,
    isAuditor: account.isAuditor,
    instanceRoles: account.instanceRoles,
    disabled: account.disabledAt !== null,
    locked: account.lock !== null,
    hasPassword: account.hasPassword,
    signOn: account.identities.length > 0,
    managed: account.provisioned && !account.deprovisioned,
    program,
  };
  const origin =
    account.origin === "scim"
      ? account.deprovisioned
        ? t`Provisioned by the identity provider (SCIM), then removed by it`
        : t`Managed by your identity provider (SCIM)`
      : account.origin === "sso"
        ? t`Bound to single sign-on`
        : program
          ? t`Made for a program`
          : t`Made here`;
  const signsIn = program
    ? t`Nobody: a program acts with its API tokens`
    : account.hasPassword
      ? t`With a password`
      : account.origin === "local"
        ? t`No password yet: the first link sets one`
        : t`Through the identity provider only`;
  const reached = [...account.bases, ...account.tableBases];
  return (
    <div className="flex flex-col gap-5">
      {back}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className={entityHeading()}>{account.displayName}</h2>
          <p className="text-sm break-words text-muted-foreground">
            {account.email}
          </p>
          <p className="mt-1 flex flex-wrap gap-1 text-xs">
            {program ? <Badge>{t`Program`}</Badge> : null}
            {account.isAdmin ? <Badge>{t`Administrator`}</Badge> : null}
            {account.isSupport ? <Badge>{t`Support`}</Badge> : null}
            {account.isAuditor ? <Badge>{t`Auditor`}</Badge> : null}
            {account.instanceRoles.includes("account_manager") ? (
              <Badge>{t`Account manager`}</Badge>
            ) : null}
            {account.instanceRoles.includes("source_manager") ? (
              <Badge>{t`Source manager`}</Badge>
            ) : null}
            {self ? <Badge>{t`You`}</Badge> : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {isAdmin &&
          !self &&
          !program &&
          !account.isAdmin &&
          !account.isSupport &&
          !account.isAuditor &&
          account.instanceRoles.length === 0 &&
          !account.disabledAt ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setOpening(true)}
            >
              {t`Act as this person`}
            </Button>
          ) : null}
          {IN_VIEW.map((action) => actions.button(action, target))}
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={t`More actions`}
              className="rounded p-1 hover:bg-muted"
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {actionsOn(target).map((action) =>
                actions.menuItem(action, target),
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <Facts>
        <Fact label={t`Status`}>
          {account.disabledAt ? (
            <span className="text-danger">
              {account.disabledReason === "inactive"
                ? t`Disabled on ${{ date: date(account.disabledAt) }}, unused`
                : t`Disabled on ${{ date: date(account.disabledAt) }}`}
            </span>
          ) : (
            t({ message: "Active", context: "account" })
          )}
          {account.lock ? (
            <span className="mt-0.5 flex items-start gap-1 text-warning">
              <LockKeyhole
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                aria-hidden
              />
              {account.lock.until
                ? t`Locked until ${{ date: date(account.lock.until) }}`
                : t`Locked until unlocked`}
            </span>
          ) : null}
        </Fact>
        <Fact label={t`Origin`}>{origin}</Fact>
        <Fact label={t`Signs in`}>{signsIn}</Fact>
        {program ? null : (
          <Fact label={t`Second factor`}>
            {account.factors.length > 0
              ? account.factors.map(labels.method).join(", ")
              : t({ message: "None", context: "second factor" })}
          </Fact>
        )}
        <Fact label={t`Created`}>{date(account.createdAt)}</Fact>
      </Facts>

      {/* The attributes, the rights of the day and what they did are read
          after the account: shown with the rest, they move nothing. */}
      <DrawnTogether>
        <div className="flex flex-col gap-5">
          {program ? (
            // Before all else: without a token it does nothing.
            <AccountTokens
              userId={account.id}
              tokens={account.tokens}
              bases={reached}
              makes={isAdmin && !account.disabledAt}
              canChange={isAdmin}
            />
          ) : (
            <AccountInstanceRoles
              userId={account.id}
              held={[
                ...(account.isAdmin ? (["administrator"] as const) : []),
                ...(account.isSupport ? (["support"] as const) : []),
                ...(account.isAuditor ? (["auditor"] as const) : []),
                ...account.instanceRoles,
              ]}
              ends={account.roleEnds}
              canChange={isAdmin}
            />
          )}

          <AccountBases
            userId={account.id}
            name={account.displayName}
            bases={account.bases}
            tableBases={account.tableBases}
            program={program}
            canChange={isAdmin}
          />

          {isAdmin || session.data?.isAuditor === true ? (
            <AccountAttributes
              userId={account.id}
              managed={account.provisioned && !account.deprovisioned}
              signedOn={account.identities.some(
                (identity) => identity.provider !== "github",
              )}
              canChange={isAdmin}
            />
          ) : null}

          <RightsAt userId={account.id} />
          {program ? null : <AccountExport userId={account.id} />}

          {account.identities.length > 0 ? (
            <Part title={t`Single sign-on`} empty={null}>
              <ul className="text-xs text-muted-foreground">
                {account.identities.map((identity) => (
                  <li key={`${identity.provider}:${identity.issuer}`}>
                    {identity.provider.toUpperCase()} · {identity.issuer} ·{" "}
                    {t`last seen ${{ date: date(identity.lastSeenAt) }}`}
                  </li>
                ))}
              </ul>
            </Part>
          ) : null}

          {program ? null : (
            <>
              <Part
                title={t`Sessions`}
                empty={
                  account.sessions.length === 0
                    ? t`No session open right now.`
                    : null
                }
              >
                <ul className="text-xs text-muted-foreground">
                  {account.sessions.map((row) => (
                    <li key={row.id}>
                      {t`Opened ${{ opened: date(row.createdAt) }}, ends ${{ ends: date(row.expiresAt) }}`}
                    </li>
                  ))}
                </ul>
              </Part>
              <AccountTokens
                userId={account.id}
                tokens={account.tokens}
                bases={reached}
                makes={false}
                canChange={isAdmin}
              />
            </>
          )}

          <Part
            title={t`Last sign-in events`}
            empty={
              account.signIns.length === 0 ? t`No sign-in event yet.` : null
            }
          >
            <ul className="text-xs text-muted-foreground">
              {account.signIns.map((event) => (
                <li key={event.id}>
                  {date(event.occurredAt)} · {labels.action(event.action)}
                  {event.method ? ` · ${labels.method(event.method)}` : ""}
                  {event.ip ? ` · ${event.ip}` : ""}
                </li>
              ))}
            </ul>
            <Link
              to="/admin/trails/sign-ins"
              search={{ user: account.id }}
              className={textLink("mt-1 w-fit text-xs")}
            >
              {t`Their whole sign-in trail`}
            </Link>
          </Part>
        </div>
      </DrawnTogether>

      {actions.dialogs}
      {opening ? (
        <ActAsDialog account={account} onClose={() => setOpening(false)} />
      ) : null}
    </div>
  );
}

/**
 * Asks why the administrator acts as someone, then starts. Drawn only
 * while open, so each opening asks again: a reason given up is not
 * offered for the next, whoever that is for.
 */
function ActAsDialog(props: {
  account: { id: string; displayName: string };
  onClose: () => void;
}) {
  const { t } = useLingui();
  const changeIdentity = useChangeIdentity();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const needs = useNeeds();
  const refusal = useRefusal();
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent
        title={t`Act as ${props.account.displayName}`}
        description={t`For 30 minutes you see and do what they can. Every change is recorded under your name, as you acting as them. They are told.`}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="act-as-reason">{t`Reason`}</Label>
          <Textarea
            id="act-as-reason"
            aria-invalid={needs.invalid("act-as-reason")}
            maxLength={200}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <Refusal text={needs.said ?? refusal.text} />
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            {t`Cancel`}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              const given = needs.met([
                {
                  missing: !reason.trim(),
                  say: t`Say why you act as them: they are told.`,
                  field: "act-as-reason",
                },
              ]);
              if (!given) return;
              refusal.clear();
              setBusy(true);
              void changeIdentity(() =>
                trpc.admin.startActing.mutate({
                  userId: props.account.id,
                  reason,
                }),
              )
                .catch((cause: unknown) => refusal.say(cause))
                .finally(() => setBusy(false));
            }}
          >
            {t`Act as this person`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full bg-muted px-2 py-0.5 font-medium">
      {children}
    </span>
  );
}

function Facts({ children }: { children: ReactNode }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 rounded-sm border border-border p-3 text-sm sm:grid-cols-2">
      {children}
    </dl>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="flex flex-col">{children}</dd>
    </div>
  );
}

/** A part of the page: its title, then its list or what stands in for it. */
function Part({
  title,
  empty,
  children,
}: {
  title: string;
  empty: string | null;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5 text-sm">
      <h3 className={partHeading()}>{title}</h3>
      {empty === null ? (
        children
      ) : (
        <p className="text-xs text-muted-foreground">{empty}</p>
      )}
    </section>
  );
}
