import type { InstanceRole } from "@tableurdb/core";
import {
  Avatar,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  Input,
  Label,
  Loading,
  ReadOnly,
  Select,
  SkeletonRows,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bot, FileUp, LockKeyhole, MoreHorizontal, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { looksLikeAddress, useNeeds } from "../../lib/form-needs";
import { useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { useWhen } from "../../lib/i18n";
import { SortHeader } from "../sort-header";
import { ConfirmDialog, Refusal, useRefusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import {
  actionsOn,
  useAccountActions,
  type AccountTarget,
} from "./account-actions";
import {
  filtered,
  nextSearch,
  sortSearch,
  usersQuery,
  type AccountsSearch,
} from "./accounts-search";
import {
  ActionsCell,
  ActionsHead,
  adminCell,
  AdminPager,
  AdminTable,
  AdminTableHead,
} from "./admin-list";
import { useAdminPageSize } from "./admin-page-size";
import { AddProgramDialog } from "./add-program-dialog";
import { FirstBases, type FirstBase } from "./first-bases";
import { InvitationsPanel } from "./invitations-panel";
import { PeopleFileDialog } from "./people-file-dialog";
import { ProgramMark } from "./program-mark";
import { useReadsAll } from "./admin-access";

/** The fields an action needs, from a row of the list. */
function accountTarget(user: {
  id: string;
  displayName: string;
  email: string;
  isAdmin: boolean;
  isSupport: boolean;
  isAuditor: boolean;
  instanceRoles: readonly InstanceRole[];
  disabledAt: string | null;
  lock: { until: string | null } | null;
  hasPassword: boolean;
  signOn: boolean;
  provisioned: boolean;
  deprovisioned: boolean;
  origin: string;
}): AccountTarget {
  return {
    id: user.id,
    displayName: user.displayName,
    email: user.email,
    isAdmin: user.isAdmin,
    isSupport: user.isSupport,
    isAuditor: user.isAuditor,
    instanceRoles: user.instanceRoles,
    disabled: user.disabledAt !== null,
    locked: user.lock !== null,
    hasPassword: user.hasPassword,
    signOn: user.signOn,
    managed: user.provisioned && !user.deprovisioned,
    program: user.origin === "program",
  };
}

/**
 * Accounts (ROADMAP #18, #67): add a person, find anyone by name, status,
 * administration, second factor, or origin, sort by a column, open an
 * account's page, and disable or delete from its row; every other action
 * is in the row's menu. The filters live in the address (ROADMAP #49).
 * Pending invitations follow.
 */
export function AccountsTab({
  search,
  onSearch,
}: {
  search: AccountsSearch;
  /** Changes the address from what it holds when the change lands. */
  onSearch: (update: (current: AccountsSearch) => AccountsSearch) => void;
}) {
  const { t } = useLingui();
  const date = useWhen().instant;
  const api = useTRPC();
  const session = useSession();
  const isAdmin = session.data?.isAdmin === true;
  // An account manager adds people and disables them, as an administrator
  // does, on the accounts that hold no role of Administration (ADR 0126).
  const manages =
    isAdmin || session.data?.instanceRoles.includes("account_manager") === true;
  const readsAll = useReadsAll();
  const [adding, setAdding] = useState(false);
  const [addingProgram, setAddingProgram] = useState(false);
  const [fromFile, setFromFile] = useState(false);
  const navigate = useNavigate();
  const [text, setText] = useState(search.q ?? "");
  const [pageSize, setPageSize] = useAdminPageSize();
  const changePageSize = (size: typeof pageSize) => {
    setPageSize(size);
    onSearch((current) => nextSearch(current, { page: undefined }));
  };
  const query = usersQuery(search, pageSize);
  const list = useQuery({
    ...api.admin.users.queryOptions(query),
    placeholderData: keepPreviousData,
  });
  const users = list.data?.users ?? [];
  /** A heading that sorts the whole list, and keeps it in the address. */
  const header = (
    key: NonNullable<AccountsSearch["sort"]>,
    label: string,
    align?: "right",
  ) => (
    <SortHeader
      label={label}
      active={query.sort === key}
      descending={query.sort === key && query.direction === "desc"}
      onSort={() => onSearch((current) => sortSearch(current, key))}
      className={adminCell()}
      align={align}
    />
  );
  // Several accounts ticked, to disable together (ROADMAP #36). Only the
  // accounts on screen count: a tick does not outlive the page it was on.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // The question and its answer are about the accounts ticked when it was
  // asked, whatever the list behind says since.
  const [disabling, setDisabling] = useState(false);
  const [asked, setAsked] = useState<readonly string[]>([]);
  const tickable = (list.data?.users ?? [])
    .filter(
      (user) =>
        user.id !== session.data?.id &&
        !user.disabledAt &&
        (isAdmin ||
          !(
            user.isAdmin ||
            user.isSupport ||
            user.isAuditor ||
            user.instanceRoles.length > 0
          )),
    )
    .map((user) => user.id);
  const chosen = tickable.filter((id) => ticked.has(id));
  const chosenCount = chosen.length;
  const tick = (ids: readonly string[], on: boolean) =>
    setTicked((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  async function disableChosen(): Promise<void> {
    const { disabled, refused } = await trpc.admin.disableAccounts.mutate({
      userIds: [...asked],
    });
    setTicked(new Set());
    await list.refetch();
    // The list says which are disabled; only what was refused is told.
    if (refused > 0) {
      toast.warning(
        t`${disabled} disabled; ${refused} could not be: read the list again.`,
      );
    }
  }
  const actions = useAccountActions({ mails: list.data?.smtpReady ?? false });
  const total = list.data?.total ?? 0;
  const offset = query.offset;
  const page = search.page ?? 1;

  // The box keeps what is typed, spaces included, and the address follows
  // a moment after the last key. A change of address the box did not make
  // (back, a shared link) refills it; the search it sent itself never
  // overwrites what is still being typed.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [sent, setSent] = useState(search.q);
  const [seen, setSeen] = useState(search.q);
  if (search.q !== seen) {
    setSeen(search.q);
    if (search.q !== sent) setText(search.q ?? "");
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  const type = (value: string) => {
    setText(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const q = value.trim() || undefined;
      setSent(q);
      onSearch((current) => nextSearch(current, { q }));
    }, 250);
  };
  const filter = (patch: Partial<AccountsSearch>) =>
    onSearch((current) => nextSearch(current, patch));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p
          className="text-sm whitespace-nowrap text-muted-foreground"
          aria-live="polite"
        >
          {/* Unread is no count of zero. */}
          {list.data
            ? plural(total, { one: "# account", other: "# accounts" })
            : null}
        </p>
        {manages ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {chosenCount > 0 ? (
              <Button
                variant="danger"
                onClick={() => {
                  setAsked(chosen);
                  setDisabling(true);
                }}
              >
                {plural(chosenCount, {
                  one: "Disable # account",
                  other: "Disable # accounts",
                })}
              </Button>
            ) : null}
            {isAdmin ? (
              <>
                <Button variant="outline" onClick={() => setFromFile(true)}>
                  <FileUp className="h-4 w-4" aria-hidden />
                  {t`Add from a file`}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setAddingProgram(true)}
                >
                  <Bot className="h-4 w-4" aria-hidden />
                  {t`Add a program`}
                </Button>
              </>
            ) : null}
            <Button onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" aria-hidden />
              {t`Add a person`}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="accounts-search">{t`Search accounts`}</Label>
          <Input
            reads
            id="accounts-search"
            type="search"
            placeholder={t`Name or email`}
            className="w-56"
            maxLength={100}
            value={text}
            onChange={(event) => type(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="accounts-status">{t`Status`}</Label>
          <Select
            reads
            id="accounts-status"
            value={search.status ?? ""}
            onChange={(event) =>
              filter({
                status: (event.target.value || undefined) as
                  AccountsSearch["status"] | undefined,
              })
            }
          >
            <option value="">
              {t({ message: "All", context: "accounts" })}
            </option>
            <option value="active">
              {t({ message: "Active", context: "account" })}
            </option>
            <option value="disabled">{t`Disabled`}</option>
            <option value="locked">
              {t({ message: "Locked", context: "account" })}
            </option>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="accounts-admin">{t`Administrator`}</Label>
          <Select
            reads
            id="accounts-admin"
            value={search.admin ?? ""}
            onChange={(event) =>
              filter({
                admin: (event.target.value || undefined) as
                  AccountsSearch["admin"] | undefined,
              })
            }
          >
            <option value="">
              {t({ message: "All", context: "accounts" })}
            </option>
            <option value="yes">{t`Administrators`}</option>
            <option value="no">{t`Not administrators`}</option>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="accounts-mfa">{t`Second factor`}</Label>
          <Select
            reads
            id="accounts-mfa"
            value={search.mfa ?? ""}
            onChange={(event) =>
              filter({
                mfa: (event.target.value || undefined) as
                  AccountsSearch["mfa"] | undefined,
              })
            }
          >
            <option value="">
              {t({ message: "All", context: "accounts" })}
            </option>
            <option value="yes">{t`With`}</option>
            <option value="no">{t`Without`}</option>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="accounts-origin">{t`Origin`}</Label>
          <Select
            reads
            id="accounts-origin"
            value={search.origin ?? ""}
            onChange={(event) =>
              filter({
                origin: (event.target.value || undefined) as
                  AccountsSearch["origin"] | undefined,
              })
            }
          >
            <option value="">
              {t({ message: "All", context: "accounts" })}
            </option>
            <option value="local">{t`Made here`}</option>
            <option value="sso">{t`Single sign-on`}</option>
            <option value="scim">{t`Identity provider (SCIM)`}</option>
            <option value="program">{t`Program`}</option>
          </Select>
        </div>
      </div>
      {list.isLoading ? (
        <Loading>
          <SkeletonRows />
        </Loading>
      ) : null}
      {list.error ? <LoadFailed error={list.error} /> : null}
      {list.data && list.data.users.length === 0 ? (
        <p className="rounded-sm border border-dashed border-border p-4 text-sm text-muted-foreground">
          {filtered(search)
            ? t`No account matches these filters. Clear a filter, or add the person.`
            : t`No account yet besides yours. Add a person to bring them in.`}
        </p>
      ) : null}
      {users.length > 0 ? (
        <AdminTable label={t`Accounts`}>
          <AdminTableHead>
            <tr>
              {manages ? (
                <th className="w-8 py-2 pl-3">
                  <Checkbox
                    aria-label={t`Select every account of this page`}
                    disabled={tickable.length === 0}
                    checked={
                      tickable.length > 0 && chosenCount === tickable.length
                    }
                    onChange={(event) => tick(tickable, event.target.checked)}
                  />
                </th>
              ) : null}
              {header("name", t`Account`)}
              {header("email", t`Email`)}
              {header("created", t`Created`)}
              {header("lastSeen", t`Last sign-in`)}
              {header("mfa", t`Second factor`)}
              {header("bases", t`Bases`, "right")}
              {header("status", t`Status`)}
              <ActionsHead />
            </tr>
          </AdminTableHead>
          <tbody>
            {users.map((user) => {
              const target = accountTarget(user);
              const self = user.id === session.data?.id;
              return (
                <tr key={user.id} className="border-t border-border">
                  {manages ? (
                    <td className="w-8 py-2 pl-3">
                      {tickable.includes(user.id) ? (
                        <Checkbox
                          aria-label={t`Select ${{ name: user.displayName }}`}
                          checked={ticked.has(user.id)}
                          onChange={(event) =>
                            tick([user.id], event.target.checked)
                          }
                        />
                      ) : null}
                    </td>
                  ) : null}
                  <td className={adminCell()}>
                    <div className="flex items-center gap-2">
                      <Avatar name={user.displayName} />
                      {/* On a phone a long name takes two lines: the column
                        of the actions, which stays, covered its end. */}
                      <div className="flex min-w-0 items-center gap-2 max-md:w-44 max-md:flex-wrap max-md:gap-y-0.5">
                        <Link
                          to="/admin/people/accounts/$userId"
                          params={{ userId: user.id }}
                          className="block min-w-0 font-medium break-words hover:underline md:truncate"
                        >
                          {user.displayName}
                        </Link>
                        {user.isAdmin ? (
                          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                            {t`Administrator`}
                          </span>
                        ) : null}
                        {target.program ? <ProgramMark /> : null}
                        {/* Beside the name: the status has a column of its
                            own, out of sight until the list is scrolled. */}
                        {user.disabledAt ? (
                          <span className="shrink-0 rounded-full border border-danger/40 px-2 py-0.5 text-xs font-medium text-danger">
                            {t`Disabled`}
                          </span>
                        ) : null}
                        {user.lock ? (
                          <span className="shrink-0 rounded-full border border-warning/40 px-2 py-0.5 text-xs font-medium text-warning">
                            {t({ message: "Locked", context: "account" })}
                          </span>
                        ) : null}
                        {self ? (
                          <span className="text-xs text-muted-foreground md:hidden">
                            {t`You`}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </td>
                  <td className={adminCell("text-xs")}>{user.email}</td>
                  <td className={adminCell("text-xs whitespace-nowrap")}>
                    {date(user.createdAt)}
                  </td>
                  <td className={adminCell("text-xs whitespace-nowrap")}>
                    {date(user.lastSeen)}
                  </td>
                  <td className={adminCell("text-xs")}>
                    {target.program ? "—" : user.mfa ? t`Yes` : t`No`}
                  </td>
                  <td className={adminCell("text-right text-xs tabular-nums")}>
                    {user.bases}
                  </td>
                  <td className={adminCell("text-xs")}>
                    <StatusText user={user} />
                  </td>
                  <ActionsCell>
                    <div className="flex items-center justify-end gap-1">
                      {self ? (
                        <span className="px-2 text-xs text-muted-foreground max-md:hidden">
                          {t`You`}
                        </span>
                      ) : null}
                      {/* The menu alone, which holds every action: two of
                          them beside it covered the columns under them. */}
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          aria-label={t`Actions for ${{ name: user.displayName }}`}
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
                  </ActionsCell>
                </tr>
              );
            })}
          </tbody>
        </AdminTable>
      ) : null}
      {list.data && list.data.users.length > 0 ? (
        <AdminPager
          total={total}
          offset={offset}
          pageSize={pageSize}
          onPageSize={changePageSize}
          onPrev={() => filter({ page: page - 1 })}
          onNext={() => filter({ page: page + 1 })}
        />
      ) : null}

      {readsAll ? (
        <div id="invitations" className="scroll-mt-4">
          {/* Sent again or withdrawn by an administrator alone. */}
          <ReadOnly when={!isAdmin}>
            <InvitationsPanel />
          </ReadOnly>
        </div>
      ) : null}

      {adding ? (
        <AddPersonDialog
          full={isAdmin}
          mails={list.data?.smtpReady ?? false}
          onClose={() => setAdding(false)}
          onHanded={(name, link) => actions.hand({ name, link })}
          onAdded={() => void list.refetch()}
        />
      ) : null}
      {addingProgram ? (
        <AddProgramDialog
          onClose={() => setAddingProgram(false)}
          onAdded={(userId) =>
            void navigate({
              to: "/admin/people/accounts/$userId",
              params: { userId },
            })
          }
        />
      ) : null}
      {fromFile ? (
        <PeopleFileDialog
          mails={list.data?.smtpReady ?? false}
          onClose={() => setFromFile(false)}
          onAdded={() => void list.refetch()}
        />
      ) : null}
      <ConfirmDialog
        open={disabling}
        onOpenChange={setDisabling}
        danger
        title={plural(
          { chosenCount: asked.length },
          {
            one: "Disable # account?",
            other: "Disable # accounts?",
          },
        )}
        description={t`They are signed out at once and their API tokens stop working, until each is enabled again from its row. Nothing they made is deleted.`}
        confirmLabel={t`Disable`}
        onConfirm={disableChosen}
      />
      {actions.dialogs}
    </div>
  );
}

/** Disabled, locked, kept by the identity provider: what the row says. */
function StatusText({
  user,
}: {
  user: {
    disabledAt: string | null;
    disabledReason?: string | null;
    lock: { until: string | null } | null;
    provisioned: boolean;
    deprovisioned: boolean;
  };
}) {
  const { t } = useLingui();
  const date = useWhen().instant;
  return (
    <div className="flex flex-col gap-0.5">
      {user.disabledAt ? (
        <span className="text-danger">
          {user.disabledReason === "inactive"
            ? t`Disabled on ${{ date: date(user.disabledAt) }}, unused`
            : t`Disabled on ${{ date: date(user.disabledAt) }}`}
        </span>
      ) : (
        <span>{t({ message: "Active", context: "account" })}</span>
      )}
      {user.lock ? (
        <span className="flex items-start gap-1 text-warning">
          <LockKeyhole className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {user.lock.until
            ? t`Locked until ${{ date: date(user.lock.until) }}`
            : t`Locked until unlocked`}
        </span>
      ) : null}
      {user.provisioned ? (
        <span className="text-muted-foreground">
          {user.deprovisioned
            ? t`Removed by the identity provider`
            : t`Managed by your identity provider`}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Adding a person (ROADMAP #67): who they are, whether they administer
 * the instance, and the bases they reach from the start, found by name
 * among every live base of the instance (ADR 0057). The first link goes
 * to them by mail, or comes back to pass on.
 */
function AddPersonDialog({
  full,
  mails,
  onClose,
  onHanded,
  onAdded,
}: {
  /** An administrator's: the person may be made one, and given bases. */
  full: boolean;
  mails: boolean;
  onClose: () => void;
  onHanded: (name: string, link: string) => void;
  onAdded: () => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [admin, setAdmin] = useState(false);
  const [memberships, setMemberships] = useState<FirstBase[]>([]);
  const [busy, setBusy] = useState(false);
  const needs = useNeeds();
  const refusal = useRefusal();

  async function add() {
    const displayName = name.trim();
    if (busy) return;
    const ready = needs.met([
      {
        missing: !displayName,
        say: t`Give their display name.`,
        field: "add-person-name",
      },
      {
        missing: !email.trim(),
        say: t`Give their email address.`,
        field: "add-person-email",
      },
      {
        missing: !looksLikeAddress(email.trim()),
        say: t`Enter an address such as name@example.com.`,
        field: "add-person-email",
      },
    ]);
    if (!ready) return;
    refusal.clear();
    setBusy(true);
    try {
      const result = await trpc.admin.createAccount.mutate({
        email: email.trim(),
        displayName,
        admin,
        memberships: memberships.map(({ baseId, role }) => ({
          baseId,
          role,
        })),
      });
      onAdded();
      onClose();
      if (result.sent) {
        toast.success(
          t`${{ name: displayName }} added. Their link went to ${{ to: result.to }}`,
        );
      } else {
        if (result.reason) {
          toast.warning(
            t`${{ name: displayName }} added, but their link did not go by mail: ${errorText({ code: result.reason })}`,
          );
        }
        onHanded(displayName, result.link);
      }
    } catch (cause) {
      refusal.say(cause);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog open onOpenChange={(next) => !next && onClose()}>
        <DialogContent
          title={t`Add a person`}
          description={
            mails
              ? t`They get a link by email to choose their password, valid a week.`
              : t`Email is not set up: you get the link to choose their password, valid a week, to pass on to them.`
          }
        >
          <div className="flex flex-col gap-3">
            {/* Enter in either adds the person: the bases below have a
                search of their own, where Enter takes a base. */}
            <form
              id="add-person"
              noValidate
              className="grid gap-3 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                void add();
              }}
            >
              <div className="flex flex-col gap-1">
                <Label htmlFor="add-person-name">{t`Display name`}</Label>
                <Input
                  id="add-person-name"
                  aria-invalid={needs.invalid("add-person-name")}
                  autoComplete="off"
                  maxLength={80}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="add-person-email">{t`Email`}</Label>
                <Input
                  id="add-person-email"
                  aria-invalid={needs.invalid("add-person-email")}
                  type="email"
                  autoComplete="off"
                  maxLength={254}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
            </form>
            {full ? (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={admin}
                  onChange={(event) => setAdmin(event.target.checked)}
                />
                {t`Administrator of the instance`}
              </label>
            ) : null}
            {full ? (
              <FirstBases
                chosen={memberships}
                onChange={setMemberships}
                hint={t`Optional: the bases they reach from the start, and their role on each. Any base of the instance; each role is on the change trail under your name.`}
              />
            ) : null}
          </div>
          <Refusal text={needs.said ?? refusal.text} />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t`Cancel`}
            </Button>
            <Button type="submit" form="add-person" disabled={busy}>
              {t`Add`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
