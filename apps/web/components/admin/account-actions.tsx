import type { InstanceRole } from "@tableurdb/core";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DropdownMenuItem,
  Input,
  Label,
  Textarea,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useCopy } from "../../lib/clipboard";
import { useErrorText } from "../../lib/errors";
import { useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog, Refused } from "../shell/dialogs";
import { AccountHandoff } from "./account-handoff";
import { useRefreshAccount } from "./refresh-account";
import { sayAndReport } from "../../lib/act";

/** What an account action needs to know of the account it acts on. */
export type AccountTarget = {
  id: string;
  displayName: string;
  email: string;
  isAdmin: boolean;
  isSupport: boolean;
  isAuditor: boolean;
  /** The parts of Administration given to the account apart (ADR 0126). */
  instanceRoles: readonly InstanceRole[];
  disabled: boolean;
  locked: boolean;
  hasPassword: boolean;
  signOn: boolean;
  /** Managed by an identity provider through SCIM, and not removed by it. */
  managed: boolean;
  /** An account a program acts as: nobody signs in to it (ADR 0269). */
  program: boolean;
};

/** Every action on an account, in the order the page and the menu list them. */
export const ACCOUNT_ACTIONS = [
  "edit",
  "reset",
  "disable",
  "unlock",
  "admin",
  "support",
  "auditor",
  "accountManager",
  "sourceManager",
  "sessions",
  "factors",
  "signOn",
  "tokens",
  "handoff",
  "delete",
] as const;
export type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

/** What there is to do on an account a program acts as. */
const PROGRAM_ACTIONS: readonly AccountAction[] = [
  "edit",
  "disable",
  "tokens",
  "handoff",
  "delete",
];

/** The actions its menu lists: a program's has none of signing in. */
export function actionsOn({ program }: AccountTarget) {
  return program ? PROGRAM_ACTIONS : ACCOUNT_ACTIONS;
}

/** What one dialog confirms: handing over has a dialog of its own. */
type ConfirmedAction = Exclude<AccountAction, "handoff">;

/** Actions Support may take as well as an administrator (ADR 0054). */
const SUPPORT_ACTIONS = new Set<AccountAction>([
  "reset",
  "unlock",
  "sessions",
  "factors",
  "signOn",
  "tokens",
]);

/** Actions an account manager may take as well (ADR 0126). */
const MANAGER_ACTIONS = new Set<AccountAction>([
  ...SUPPORT_ACTIONS,
  "edit",
  "disable",
]);

/** The part of Administration each of these actions gives or takes. */
const PART_OF: Partial<Record<AccountAction, InstanceRole>> = {
  accountManager: "account_manager",
  sourceManager: "source_manager",
};

/** Whether an account holds a role of Administration, of any kind. */
function holdsRole(target: AccountTarget): boolean {
  return (
    target.isAdmin ||
    target.isSupport ||
    target.isAuditor ||
    target.instanceRoles.length > 0
  );
}

type Availability = { ok: true } | { ok: false; reason: string };

/**
 * Account actions in one place: whether each applies to an account, and
 * why not when it does not (an action is never hidden, only disabled with
 * its reason), the words for it, and the dialogs that confirm it. The
 * accounts list and an account's page share them.
 */
export function useAccountActions({
  mails,
  onChanged,
}: {
  /** Whether the instance mails links: what the reset dialog says. */
  mails: boolean;
  /** After an action went through: the page of a deleted account leaves. */
  onChanged?: (action: AccountAction) => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const refreshAccount = useRefreshAccount();
  const session = useSession();
  const copy = useCopy();
  const viewerIsAdmin = session.data?.isAdmin === true;
  const viewerIsSupport = session.data?.isSupport === true;
  const viewerManagesAccounts =
    session.data?.instanceRoles.includes("account_manager") === true;
  const [open, setOpen] = useState<{
    target: AccountTarget;
    action: ConfirmedAction;
  } | null>(null);
  const [handed, setHanded] = useState<{ name: string; link: string } | null>(
    null,
  );
  const [edit, setEdit] = useState({ displayName: "", email: "" });
  const [handoff, setHandoff] = useState<AccountTarget | null>(null);
  const [erase, setErase] = useState<{
    soleOwnerBases: Array<{ id: string; name: string }>;
    typed: string;
    successor: string;
    reason: string;
  } | null>(null);
  // An owner's role an administrator gives themselves asks why (ADR 0074).
  const takesBases =
    erase !== null &&
    erase.soleOwnerBases.length > 0 &&
    erase.successor.trim().toLowerCase() === session.data?.email.toLowerCase();

  const label = (action: AccountAction, target: AccountTarget): string =>
    ({
      edit: target.program ? t`Edit the name` : t`Edit name and email`,
      reset: target.hasPassword
        ? t`Send a password reset link`
        : t`Send the first link`,
      disable: target.disabled ? t`Enable` : t`Disable`,
      unlock: t`Unlock`,
      admin: target.isAdmin ? t`Remove administration` : t`Make administrator`,
      support: target.isSupport
        ? t`Remove the support role`
        : t`Give the support role`,
      auditor: target.isAuditor
        ? t`Remove the auditor role`
        : t`Give the auditor role`,
      accountManager: target.instanceRoles.includes("account_manager")
        ? t`Remove the account manager role`
        : t`Give the account manager role`,
      sourceManager: target.instanceRoles.includes("source_manager")
        ? t`Remove the source manager role`
        : t`Give the source manager role`,
      sessions: t`Sign out everywhere`,
      factors: t`Remove their second factors`,
      signOn: t`Unlink single sign-on`,
      tokens: target.program
        ? t`Revoke its API tokens`
        : t`Revoke their API tokens`,
      handoff: target.program
        ? t`Hand over what it owns…`
        : t`Hand over what they own…`,
      delete: t`Delete account…`,
    })[action];

  const availability = (
    action: AccountAction,
    target: AccountTarget,
  ): Availability => {
    const self = target.id === session.data?.id;
    // Support and an account manager have their own actions; an auditor
    // has none (ADR 0054, 0071, 0126).
    if (
      !viewerIsAdmin &&
      !(viewerIsSupport && SUPPORT_ACTIONS.has(action)) &&
      !(viewerManagesAccounts && MANAGER_ACTIONS.has(action))
    ) {
      return { ok: false, reason: t`Administrators only` };
    }
    if (self && action !== "edit") {
      return { ok: false, reason: t`Your own account: from your settings` };
    }
    // Support helps people sign in, never someone who holds a role of
    // Administration: that would hand it their access.
    if (!viewerIsAdmin && holdsRole(target)) {
      return {
        ok: false,
        reason: t`Holds a role of Administration: administrators only`,
      };
    }
    switch (action) {
      case "edit":
        return target.managed
          ? { ok: false, reason: t`Managed by your identity provider` }
          : { ok: true };
      case "reset":
        return !target.hasPassword && (target.signOn || target.managed)
          ? { ok: false, reason: t`Signs in through its identity provider` }
          : { ok: true };
      case "unlock":
        return target.locked
          ? { ok: true }
          : { ok: false, reason: t`Not locked` };
      case "support":
        // Support helps people sign in (ADR 0054): an administrator can
        // already do all of it.
        return target.isAdmin && !target.isSupport
          ? { ok: false, reason: t`An administrator already can` }
          : { ok: true };
      case "auditor":
        // An auditor reads Administration: an administrator already does.
        return target.isAdmin && !target.isAuditor
          ? { ok: false, reason: t`An administrator already can` }
          : { ok: true };
      case "accountManager":
      case "sourceManager": {
        const role = PART_OF[action];
        return target.isAdmin &&
          role !== undefined &&
          !target.instanceRoles.includes(role)
          ? { ok: false, reason: t`An administrator already can` }
          : { ok: true };
      }
      case "signOn":
        return target.signOn
          ? { ok: true }
          : { ok: false, reason: t`Not linked to single sign-on` };
      case "delete":
        return target.managed
          ? {
              ok: false,
              reason: t`Managed by your identity provider: remove it there first`,
            }
          : { ok: true };
      default:
        return { ok: true };
    }
  };

  async function refresh(target: AccountTarget, action: AccountAction) {
    await Promise.all([
      refreshAccount(),
      queryClient.invalidateQueries({
        queryKey: api.admin.authAudit.queryKey(),
      }),
      // One's own name or address shows in the app's corner.
      target.id === session.data?.id
        ? queryClient.invalidateQueries({
            queryKey: api.session.current.queryKey(),
          })
        : null,
    ]);
    onChanged?.(action);
  }

  async function start(target: AccountTarget, action: AccountAction) {
    if (!availability(action, target).ok) return;
    if (action === "handoff") {
      // Its own dialog: it reads what there is before anything is asked.
      setHandoff(target);
      return;
    }
    if (action === "edit") {
      setEdit({ displayName: target.displayName, email: target.email });
    }
    if (action === "delete") {
      try {
        const info = await trpc.admin.eraseInfo.query({ userId: target.id });
        setErase({
          soleOwnerBases: info.soleOwnerBases,
          typed: "",
          successor: "",
          reason: "",
        });
      } catch (cause) {
        sayAndReport(cause, errorText);
        return;
      }
    }
    setOpen({ target, action });
  }

  /** The action as a menu item: always listed, disabled with its reason. */
  function menuItem(action: AccountAction, target: AccountTarget): ReactNode {
    const state = availability(action, target);
    const text = label(action, target);
    return (
      <DropdownMenuItem
        key={action}
        danger={action === "delete"}
        disabled={!state.ok}
        textValue={text}
        onSelect={() => void start(target, action)}
      >
        <span className="flex flex-col">
          <span>{text}</span>
          {state.ok ? null : (
            <span className="text-xs text-muted-foreground">
              {state.reason}
            </span>
          )}
        </span>
      </DropdownMenuItem>
    );
  }

  /** The words on a button in view, where the account is already named. */
  const shortLabel = (action: AccountAction, target: AccountTarget): string =>
    action === "edit"
      ? t`Edit`
      : action === "delete"
        ? t`Delete`
        : action === "reset" && target.hasPassword
          ? t`Send a reset link`
          : label(action, target);

  /**
   * The action as a button in view, for the everyday ones (ROADMAP #13).
   * One that does not apply is left out: the menu says why.
   */
  function button(action: AccountAction, target: AccountTarget): ReactNode {
    if (!actionsOn(target).includes(action)) return null;
    if (!availability(action, target).ok) return null;
    return (
      <Button
        key={action}
        size="sm"
        variant="ghost"
        className={action === "delete" ? "text-danger" : undefined}
        onClick={() => void start(target, action)}
      >
        {shortLabel(action, target)}
      </Button>
    );
  }

  /**
   * What the dialog confirms. A refusal of the server is thrown on to the
   * dialog, which says it and stays open (a proof given up included);
   * what is said here (a name typed wrong) answers `false`, and the dialog
   * stays open too.
   */
  async function confirm(): Promise<boolean | undefined> {
    if (!open) return;
    const { target, action } = open;
    const userId = target.id;
    switch (action) {
      case "edit": {
        // What was not typed is not sent: someone else may have set it since.
        const displayName = edit.displayName.trim();
        const email = edit.email.trim();
        await trpc.admin.updateAccount.mutate({
          userId,
          ...(displayName === target.displayName ? {} : { displayName }),
          ...(email === target.email ? {} : { email }),
        });
        break;
      }
      case "reset": {
        const result = await trpc.admin.sendPasswordReset.mutate({ userId });
        if (result.sent) {
          toast.success(t`Link sent to ${{ to: result.to }}`);
        } else {
          setHanded({ name: target.displayName, link: result.link });
        }
        break;
      }
      case "disable":
        await trpc.admin.setDisabled.mutate({
          userId,
          disabled: !target.disabled,
        });
        break;
      case "unlock":
        await trpc.admin.unlock.mutate({ userId });
        break;
      case "admin":
        // Giving or taking away administration asks for the proof.
        await trpc.admin.setAdmin.mutate({ userId, admin: !target.isAdmin });
        break;
      case "support":
        await trpc.admin.setSupport.mutate({
          userId,
          support: !target.isSupport,
        });
        break;
      case "auditor":
        await trpc.admin.setAuditor.mutate({
          userId,
          auditor: !target.isAuditor,
        });
        break;
      case "accountManager":
      case "sourceManager": {
        const role = PART_OF[action];
        if (!role) return;
        await trpc.admin.setInstanceRole.mutate({
          userId,
          role,
          granted: !target.instanceRoles.includes(role),
        });
        break;
      }
      case "sessions":
        await trpc.admin.endUserSessions.mutate({ userId });
        toast.success(t`Sessions ended for ${{ name: target.displayName }}`);
        break;
      case "factors":
        await trpc.admin.clearFactors.mutate({ userId });
        toast.success(
          t`Second factors removed for ${{ name: target.displayName }}`,
        );
        break;
      case "signOn":
        await trpc.admin.unlinkSignOn.mutate({ userId });
        toast.success(
          t`Single sign-on unlinked for ${{ name: target.displayName }}`,
        );
        break;
      case "tokens":
        await trpc.admin.revokeTokens.mutate({ userId });
        toast.success(
          t`API tokens revoked for ${{ name: target.displayName }}`,
        );
        break;
      case "delete": {
        if (!erase) return;
        if (erase.typed.trim().toLowerCase() !== target.email.toLowerCase()) {
          throw new Refused(t`Type the account's email to confirm`);
        }
        const handsOver = erase.soleOwnerBases.length > 0;
        if (handsOver && erase.successor.trim() === "") {
          throw new Refused(t`Type the new owner's email`);
        }
        if (takesBases && erase.reason.trim() === "") {
          throw new Refused(t`Say why you take these bases`);
        }
        await trpc.admin.erase.mutate({
          userId,
          email: erase.typed.trim(),
          successorEmail: handsOver ? erase.successor.trim() : undefined,
          reason: takesBases ? erase.reason.trim() : undefined,
        });
        toast.success(t`Account deleted`);
        break;
      }
    }
    await refresh(target, action);
  }

  const close = (next: boolean) => {
    if (!next) {
      setOpen(null);
      setErase(null);
    }
  };

  function dialogText(action: ConfirmedAction, target: AccountTarget) {
    const name = target.displayName;
    if (target.program && action === "edit") {
      return {
        title: t`Edit ${{ name }}'s account`,
        description: t`The name others see beside what it does.`,
        confirm: t`Save`,
      };
    }
    if (target.program && action === "disable") {
      return target.disabled
        ? {
            title: t`Enable ${{ name }}'s account again?`,
            description: t`Its API tokens work again, those not expired or revoked.`,
            confirm: t`Enable`,
          }
        : {
            title: t`Disable ${{ name }}'s account?`,
            description: t`Its API tokens stop working at once, until it is enabled again. Its roles and its history are kept.`,
            confirm: t`Disable`,
          };
    }
    if (target.program && action === "delete") {
      return {
        title: t`Delete ${{ name }}'s account?`,
        description: t`This cannot be undone. Its API tokens stop working; its history stays under “Erased account”; row values in bases are kept.`,
        confirm: t`Delete`,
      };
    }
    switch (action) {
      case "edit":
        return {
          title: t`Edit ${{ name }}'s account`,
          description: t`The name others see and the address they sign in with. A new address ends the reset links sent to the old one.`,
          confirm: t`Save`,
        };
      case "reset":
        return {
          title: target.hasPassword
            ? t`Send ${{ name }} a password reset link?`
            : t`Send ${{ name }} a new first link?`,
          description: mails
            ? t`The link sets a password once, within a day; their second factors stay. It goes to their address and you never see it.`
            : t`The link sets a password once, within a day; their second factors stay. Email is not set up, so you get the link to pass on: only to them, as it opens their account.`,
          confirm: mails ? t`Send` : t`Create the link`,
        };
      case "disable":
        return target.disabled
          ? {
              title: t`Enable ${{ name }}'s account again?`,
              description: t`The person will be able to sign in again.`,
              confirm: t`Enable`,
            }
          : {
              title: t`Disable ${{ name }}'s account?`,
              description: t`Their sessions end and their API tokens stop working. Their data and audit history are kept. When someone may come back, disable the account; delete it only when their identity must leave the instance.`,
              confirm: t`Disable`,
            };
      case "unlock":
        return {
          title: t`Unlock ${{ name }}'s account?`,
          description: t`The person can sign in again now, and their count of failed attempts starts over.`,
          confirm: t`Unlock`,
        };
      case "admin":
        return target.isAdmin
          ? {
              title: t`Remove ${{ name }}'s administration?`,
              description: t`They keep their account and their bases, and lose Administration. The instance always keeps one active administrator.`,
              confirm: t`Remove`,
            }
          : {
              title: t`Make ${{ name }} an administrator?`,
              description: t`They will manage every account, the instance's settings, and who sees which base. Their next action asks for a second factor.`,
              confirm: t`Make administrator`,
            };
      case "support":
        return target.isSupport
          ? {
              title: t`Remove ${{ name }}'s support role?`,
              description: t`They keep their account and their bases, and no longer open Administration.`,
              confirm: t`Remove`,
            }
          : {
              title: t`Give ${{ name }} the support role?`,
              description: t`They open the accounts, the sessions and the trails of Administration to help a person sign in again: send a link, unlock, sign out, remove second factors, unlink single sign-on, revoke tokens. They change no setting, give no role, and open no base they are not a member of.`,
              confirm: t`Give the role`,
            };
      case "auditor":
        return target.isAuditor
          ? {
              title: t`Remove ${{ name }}'s auditor role?`,
              description: t`They keep their account and their bases, and no longer open Administration.`,
              confirm: t`Remove`,
            }
          : {
              title: t`Give ${{ name }} the auditor role?`,
              description: t`They read every page of Administration: the accounts and their sign-ins, the groups, the bases and who reaches them, the sources, the settings, the trails. They change nothing there, and open no base they are not a member of. They may export the trails and the access report: each export is on the change trail under their name.`,
              confirm: t`Give the role`,
            };
      case "accountManager":
        return target.instanceRoles.includes("account_manager")
          ? {
              title: t`Remove ${{ name }}'s account manager role?`,
              description: t`They keep their account and their bases, and no longer manage accounts and groups.`,
              confirm: t`Remove`,
            }
          : {
              title: t`Give ${{ name }} the account manager role?`,
              description: t`They add people, change their name and address, disable them, send them a link, and manage the groups and who is in them. Only on accounts that hold no role of Administration: they can then sign in as any of those, so give it as you would give their passwords. They make no administrator, give no role on a base, delete no account, and change no setting.`,
              confirm: t`Give the role`,
            };
      case "sourceManager":
        return target.instanceRoles.includes("source_manager")
          ? {
              title: t`Remove ${{ name }}'s source manager role?`,
              description: t`They keep their account and their bases, and no longer manage the client databases.`,
              confirm: t`Remove`,
            }
          : {
              title: t`Give ${{ name }} the source manager role?`,
              description: t`They connect client databases, and bring their tables into the bases they own. They open no account, no setting, and no base they are not a member of.`,
              confirm: t`Give the role`,
            };
      case "sessions":
        return {
          title: t`Sign ${{ name }} out everywhere?`,
          description: t`Every session of this account ends now. The person can sign in again.`,
          confirm: t`Sign out`,
        };
      case "factors":
        return {
          title: t`Remove ${{ name }}'s second factors?`,
          description: t`Their authenticator, passkeys, and backup codes are removed, and their sessions end. They sign in with their password and set up a second factor again. For a lost phone or key.`,
          confirm: t`Remove`,
        };
      case "signOn":
        return {
          title: t`Unlink ${{ name }} from single sign-on?`,
          description: t`The account forgets which identity of the provider it belongs to. The next sign-on with its address binds it again. For an account made again at the provider; otherwise someone else with that address there could take it.`,
          confirm: t`Unlink`,
        };
      case "tokens":
        return {
          title: t`Revoke ${{ name }}'s API tokens?`,
          description: t`Scripts and tools using these tokens stop working at once.`,
          confirm: t`Revoke`,
        };
      case "delete":
        return {
          title: t`Delete ${{ name }}'s account?`,
          description: t`This cannot be undone. Their email and factors are removed; audit history and comments stay under “Erased account”; row values in bases are kept. An active account is disabled first, in the same step.`,
          confirm: t`Delete`,
        };
    }
  }

  const text = open ? dialogText(open.action, open.target) : null;
  const dialogs = (
    <>
      {open && text ? (
        <ConfirmDialog
          open
          danger={
            open.action === "delete" ||
            open.action === "factors" ||
            open.action === "tokens" ||
            (open.action === "disable" && !open.target.disabled)
          }
          onOpenChange={close}
          title={text.title}
          description={text.description}
          confirmLabel={text.confirm}
          onConfirm={confirm}
        >
          {open.action === "edit" ? (
            <div className="flex flex-col gap-2 pb-3">
              <Label htmlFor="account-edit-name">{t`Display name`}</Label>
              <Input
                id="account-edit-name"
                autoComplete="off"
                maxLength={80}
                value={edit.displayName}
                onChange={(event) =>
                  setEdit({ ...edit, displayName: event.target.value })
                }
              />
              {open.target.program ? null : (
                <>
                  <Label htmlFor="account-edit-email">{t`Email`}</Label>
                  <Input
                    id="account-edit-email"
                    type="email"
                    autoComplete="off"
                    maxLength={254}
                    value={edit.email}
                    onChange={(event) =>
                      setEdit({ ...edit, email: event.target.value })
                    }
                  />
                </>
              )}
            </div>
          ) : null}
          {open.action === "delete" && erase ? (
            <div className="flex flex-col gap-2">
              {erase.soleOwnerBases.length > 0 ? (
                <>
                  <p className="text-sm">
                    {t`No one else owns these bases: ${{ bases: erase.soleOwnerBases.map((base) => base.name).join(", ") }}. Name the active account that takes them.`}
                  </p>
                  <Label htmlFor="account-delete-successor">
                    {t`New owner's email`}
                  </Label>
                  <Input
                    id="account-delete-successor"
                    type="email"
                    autoComplete="off"
                    value={erase.successor}
                    onChange={(event) =>
                      setErase({ ...erase, successor: event.target.value })
                    }
                  />
                  {takesBases ? (
                    <>
                      <Label htmlFor="account-delete-reason">
                        {t`Why you take these bases`}
                      </Label>
                      <Textarea
                        id="account-delete-reason"
                        rows={2}
                        maxLength={500}
                        value={erase.reason}
                        onChange={(event) =>
                          setErase({ ...erase, reason: event.target.value })
                        }
                      />
                      <p className="text-xs text-muted-foreground">
                        {t`It is kept on the change trail and sent to those who run the bases.`}
                      </p>
                    </>
                  ) : null}
                </>
              ) : null}
              <Label htmlFor="account-delete-email">
                {t`Type ${{ email: open.target.email }} to confirm`}
              </Label>
              <Input
                id="account-delete-email"
                type="email"
                autoComplete="off"
                value={erase.typed}
                onChange={(event) =>
                  setErase({ ...erase, typed: event.target.value })
                }
              />
            </div>
          ) : null}
        </ConfirmDialog>
      ) : null}
      <HandedLink handed={handed} onClose={() => setHanded(null)} copy={copy} />
      <AccountHandoff target={handoff} onClose={() => setHandoff(null)} />
    </>
  );

  return {
    availability,
    label,
    menuItem,
    button,
    start,
    dialogs,
    /** Shows a link made without email, to pass on by hand. */
    hand: setHanded,
  };
}

/** A link the instance cannot mail, shown once to pass on by hand. */
function HandedLink({
  handed,
  onClose,
  copy,
}: {
  handed: { name: string; link: string } | null;
  onClose: () => void;
  copy: (text: string, done: string) => void;
}) {
  const { t } = useLingui();
  if (!handed) return null;
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        title={t`Link for ${{ name: handed.name }}`}
        description={t`Email is not set up, so pass this link on yourself, to this person only: it lets whoever has it choose the account's password, once.`}
      >
        <textarea
          readOnly
          rows={2}
          aria-label={t`Link`}
          className="w-full resize-none rounded-md border border-border bg-muted px-3 py-2 font-mono text-xs break-all focus-visible:outline-2 focus-visible:outline-ring"
          value={handed.link}
          onFocus={(event) => event.target.select()}
        />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t`Done`}
          </Button>
          <Button onClick={() => copy(handed.link, t`Link copied`)}>
            {t`Copy the link`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
