import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getLocalTimeZone } from "@tableurdb/ui";
import {
  AlertTriangle,
  ArchiveX,
  AtSign,
  CalendarClock,
  ClipboardCheck,
  CornerDownRight,
  Crown,
  DoorOpen,
  GitPullRequestArrow,
  UserRound,
  LockKeyhole,
  UserPlus,
  UserRoundX,
  Users,
  Webhook,
  Zap,
} from "lucide-react";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  formatClock,
  formatDay,
  formatInstant,
  intlLocale,
} from "../../lib/format";
import { useErrorText } from "../../lib/errors";
import { useLocale } from "../../lib/i18n";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { tableAddress } from "../../lib/table-address";
import { lastDayOf } from "../settings/role-end";
import { longestWait } from "./longest-wait";
import { useRoleLabel } from "../settings/role-label";

export type NotificationItem =
  RouterOutputs["notifications"]["list"]["notifications"][number];

/** One icon per kind of notification, the bell's and the home page's. */
export const NOTIFICATION_ICONS = {
  mention: AtSign,
  reply: CornerDownRight,
  assigned: UserPlus,
  automation: Zap,
  automation_failed: AlertTriangle,
  webhook_disabled: Webhook,
  webhook_failing: Webhook,
  author_gone: UserRoundX,
  restore_point_failed: ArchiveX,
  row_changed: AlertTriangle,
  proposal: GitPullRequestArrow,
  account_locked: LockKeyhole,
  owner_named: Crown,
  admin_access: DoorOpen,
  acting_as: UserRound,
  acting_as_bases: UserRound,
  role_given: Users,
  role_ending: CalendarClock,
  access_review: ClipboardCheck,
} as const;

/** How many automations and webhooks stopped, and in which tables. */
export function stoppedWork(
  data: Readonly<Record<string, string | undefined>>,
  locale: string,
): { what: string; where: string } {
  const automations = Number(data.automations ?? "0");
  const webhooks = Number(data.webhooks ?? "0");
  const tables = data.tables ?? "—";
  const others = data.more ?? "0";
  return {
    what: new Intl.ListFormat(intlLocale(locale)).format([
      ...(automations > 0
        ? [plural(automations, { one: "# automation", other: "# automations" })]
        : []),
      ...(webhooks > 0
        ? [plural(webhooks, { one: "# webhook", other: "# webhooks" })]
        : []),
    ]),
    where: others === "0" ? tables : `${tables}, +${others}`,
  };
}

/** What a notification says, in one sentence. */
export function useDescribeNotification() {
  const { t } = useLingui();
  const { locale } = useLocale();
  const roleLabel = useRoleLabel();
  const errorText = useErrorText();
  /** A role of Administration by its name. */
  const instanceRoleLabel = (role: string | undefined): string =>
    role === "support"
      ? t`Support`
      : role === "auditor"
        ? t`Auditor`
        : role === "account_manager"
          ? t`Account manager`
          : role === "source_manager"
            ? t`Source manager`
            : (role ?? "—");
  /** What an automation sends, or that its runs were dropped. */
  const describeMessage = (item: NotificationItem, table: string) => {
    if (item.data?.code === "runs_dropped") {
      const name = item.data.name ?? t`Automation`;
      const wait = longestWait(item.data.waitMinutes);
      if (!wait) {
        return t`${{ name }}: runs were dropped after waiting longer than allowed for their turn`;
      }
      let longest: string;
      if ("days" in wait) {
        const days = wait.days;
        longest = plural(days, { one: "# day", other: "# days" });
      } else if ("hours" in wait) {
        const hours = wait.hours;
        longest = plural(hours, { one: "# hour", other: "# hours" });
      } else {
        const minutes = wait.minutes;
        longest = plural(minutes, { one: "# minute", other: "# minutes" });
      }
      return t`${{ name }}: runs were dropped after waiting more than ${{ longest }} for their turn`;
    }
    return item.data?.message
      ? t`${{ name: item.data.name ?? t`Automation` }}: ${{ message: item.data.message }}`
      : t`Automation in ${table}`;
  };
  return (item: NotificationItem) => {
    const actor = item.actorName ?? t`Someone`;
    const table = item.tableName ?? "—";
    switch (item.kind) {
      case "mention":
        return t`${actor} mentioned you in ${table}`;
      case "reply":
        if (item.data?.thread === "followed") {
          return t`${actor} commented on a row you follow, in ${table}`;
        }
        return item.data?.thread === "joined"
          ? t`${actor} replied in a thread you take part in, in ${table}`
          : t`${actor} replied to your comment in ${table}`;
      case "assigned": {
        const field = item.data?.column;
        const count = Number(item.data?.count ?? "1");
        if (count === 1) {
          return t`${actor} assigned you a row in ${table} (${{ field: field ?? "—" }})`;
        }
        const rows = plural(count, { one: "# row", other: "# rows" });
        return field
          ? t`${actor} assigned you ${rows} in ${table} (${{ field }})`
          : t`${actor} assigned you ${rows} in ${table}`;
      }
      case "automation_failed":
        if (item.data?.code === "failed") {
          const name = item.data.name ?? t`Automation`;
          return item.data.error
            ? t`${{ name }} failed in ${table}: ${{ error: errorText(item.data.error) }}`
            : t`${{ name }} failed in ${table}`;
        }
        if (item.data?.code === "step_gone") {
          const name = item.data.name ?? t`Automation`;
          return t`${name} no longer starts: its step was taken out of the circuit of ${table}`;
        }
        return describeMessage(item, table);
      case "automation":
        return describeMessage(item, table);
      case "webhook_disabled":
        return item.data?.reason === "gone"
          ? t`Webhook ${{ name: item.data.name ?? "" }} on ${table} was turned off: its address says it is gone`
          : t`Webhook ${{ name: item.data?.name ?? "" }} on ${table} was turned off after repeated failures`;
      case "webhook_failing":
        return t`Webhook ${{ name: item.data?.name ?? "" }} on ${table} has not got through for two hours: its calls wait, and are tried again`;
      case "author_gone": {
        // What someone made acts with their access: it stopped with it, and
        // whoever saves one again takes it over (ADR 0290).
        const { what, where } = stoppedWork(item.data ?? {}, locale);
        const base = item.data?.base ?? "—";
        const name = item.data?.name;
        return name
          ? t`No longer acting in ${base} (${where}): ${what}, made by ${name}, who no longer has the rights this needs. Whoever saves one again takes it over`
          : t`No longer acting in ${base} (${where}): ${what}, whose author's account is gone. Whoever saves one again takes it over`;
      }
      case "restore_point_failed": {
        const base = item.data?.base ?? "—";
        return item.data?.error
          ? t`${base} could not make its restore point: ${{ error: errorText({ code: item.data.error }) }}`
          : t`${base} could not make its restore point`;
      }
      case "row_changed":
        return t`Locked row ${{ row: item.data?.row ?? item.rowId ?? "—" }} of ${table} changed outside TableurDB`;
      case "proposal":
        if (item.data?.state === "accepted") {
          return t`${actor} accepted the change you proposed in ${table}`;
        }
        if (item.data?.state === "declined") {
          return t`${actor} declined the change you proposed in ${table}`;
        }
        return t`${actor} proposed a change to a row in ${table}`;
      case "account_locked":
        return item.data?.many
          ? t`Many accounts locked within an hour: see the sign-in trail`
          : t`${{ name: item.data?.name ?? "—" }}'s account locked after failed sign-ins`;
      case "owner_named":
        return t`${actor} made ${{ name: item.data?.name ?? "—" }} an owner of ${{ base: item.data?.base ?? "—" }}`;
      case "acting_as": {
        const until = item.data?.until
          ? formatInstant(item.data.until, locale)
          : "—";
        return t`${actor}, an administrator, is acting as you until ${until}. Their reason: ${item.data?.reason ?? "—"}`;
      }
      case "acting_as_bases": {
        const until = item.data?.until
          ? formatClock(item.data.until, locale)
          : "—";
        const person = item.data?.person ?? "—";
        const bases = item.data?.bases ?? "—";
        return t`${actor}, an administrator, is acting as ${person} until ${until} on ${bases}. Their reason: ${item.data?.reason ?? "—"}`;
      }
      case "admin_access": {
        // An administrator let themselves into a base this person owns
        // (ADR 0074): for an hour to read it, or with a role.
        const base = item.data?.base ?? "—";
        if (item.data?.trashedUntil) {
          const day = formatDay(item.data.trashedUntil, locale);
          return t`${actor}, an administrator, put ${base} in the trash. You can restore it from the home page until ${day}`;
        }
        const reason = item.data?.reason ?? "—";
        if (item.data?.until) {
          const until = formatClock(item.data.until, locale);
          return t`${actor}, an administrator, opened ${base} to read it until ${until}. Their reason: ${reason}`;
        }
        const role = roleLabel(item.data?.role ?? "viewer");
        return t`${actor}, an administrator, gave themselves a role on ${base} (${role}). Their reason: ${reason}`;
      }
      case "role_given": {
        // An administrator gave a role on a base this person owns
        // (ROADMAP #91): to someone, to several, or through a group; or
        // changed values of someone that a rule of the base reads (ADR
        // 0143), their own with a reason; or removed such an attribute.
        const base = item.data?.base ?? "—";
        const name = item.data?.name ?? "—";
        const group = item.data?.group;
        const role = roleLabel(item.data?.role);
        const attributes = item.data?.attributes;
        const removed = item.data?.removed;
        if (item.data?.mine === "true") {
          // Whoever may give a role gave this person theirs, on the base or
          // on one of its tables.
          const where = item.data.table ? `${base} › ${item.data.table}` : base;
          return t`${actor} gave you a role on ${where} (${role})`;
        }
        if (removed) {
          return t`${actor}, an administrator, removed the attribute ${removed}, which a rule of ${base} reads: that condition keeps no row now`;
        }
        if (attributes && item.data?.reason) {
          const reason = item.data.reason;
          return t`${actor}, an administrator, changed their own ${attributes}, which a rule of ${base} reads. Their reason: ${reason}`;
        }
        if (attributes) {
          return t`${actor}, an administrator, changed the ${attributes} of ${name}, which a rule of ${base} reads`;
        }
        if (item.data?.count) {
          return t`${actor}, an administrator, gave ${plural(item.data.count, { one: "# person", other: "# people" })} a role on ${base}`;
        }
        if (group && item.data?.name && item.data.scope === "tables") {
          return t`${actor}, an administrator, added ${name} to the group ${group}, which has a role on tables of ${base}`;
        }
        if (group && item.data?.name) {
          return t`${actor}, an administrator, added ${name} to the group ${group}, which has a role on ${base} (${role})`;
        }
        if (group) {
          return t`${actor}, an administrator, gave the group ${group} a role on ${base} (${role})`;
        }
        return t`${actor}, an administrator, gave ${name} a role on ${base} (${role})`;
      }
      case "role_ending": {
        // A role that ends within the week (ADR 0148): told to whom it is
        // given (`mine`), and to whoever may change it.
        const zone = getLocalTimeZone();
        const day = item.data?.endsAt
          ? formatDay(lastDayOf(item.data.endsAt, zone).toDate(zone), locale)
          : "—";
        const name = item.data?.name ?? "—";
        const mine = item.data?.mine === "true";
        if (item.data?.scope === "instance") {
          const role = instanceRoleLabel(item.data.role);
          return mine
            ? t`Your role ${role} lasts until ${day}`
            : t`The role ${role} of ${name} lasts until ${day}`;
        }
        const base = item.data?.base ?? "—";
        const where = item.data?.table ? `${base} › ${item.data.table}` : base;
        const role = roleLabel(item.data?.role);
        const group = item.data?.group;
        if (mine) return t`Your role on ${where} (${role}) lasts until ${day}`;
        if (group) {
          return t`The role of the group ${group} on ${where} (${role}) lasts until ${day}`;
        }
        return t`The role of ${name} on ${where} (${role}) lasts until ${day}`;
      }
      case "access_review": {
        // Roles to review (ADR 0150): when it starts, and three days
        // before its last day.
        const zone = getLocalTimeZone();
        const day = item.data?.dueAt
          ? formatDay(lastDayOf(item.data.dueAt, zone).toDate(zone), locale)
          : "—";
        const review = item.data?.review ?? "—";
        const count = Number(item.data?.count ?? "0");
        const roles = plural(count, { one: "# role", other: "# roles" });
        const said =
          item.data?.when === "reminder"
            ? t`The access review ${review} ends on ${day}: ${roles} still to review`
            : t`The access review ${review} asks you to review ${roles} by ${day}`;
        const alone = Number(item.data?.alone ?? "0");
        return alone > 0
          ? `${said} · ${t`${alone} for an administrator only`}`
          : said;
      }
    }
  };
}

/**
 * The row a notice is about, by its name: several notices of a table said
 * the same words, and only opened told them apart. Nothing for one whose
 * words already name the row.
 */
export function noticeAbout(item: {
  kind: string;
  rowTitle: string | null;
}): string | null {
  return item.kind === "row_changed" ? null : item.rowTitle;
}

/**
 * The row a notice opens, as the table's address names it. A proposal is
 * read and answered on its row's tab: opened on the row alone, the panel
 * showed its comments, and the change asked for was under every field.
 */
export function noticeRow(item: {
  kind: string;
  rowId?: string | null | undefined;
}): { row: string | undefined; on?: "proposals" } {
  const row = item.rowId ?? undefined;
  return item.kind === "proposal" && row ? { row, on: "proposals" } : { row };
}

/**
 * Opens what a notification is about, and marks it read: the row it names,
 * or the page that deals with it.
 */
export function useOpenNotification() {
  const api = useTRPC();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return (item: NotificationItem) => {
    if (!item.read) {
      // What it is about opens without waiting: a mark that fails is said
      // by the app's frame (`UncaughtRefusals`), and stopped nothing.
      void trpc.notifications.markRead.mutate({ ids: [item.id] }).then(() =>
        queryClient.invalidateQueries({
          queryKey: api.notifications.list.pathKey(),
        }),
      );
    }
    if (item.kind === "account_locked" && item.data?.userId) {
      void navigate({
        to: "/admin/people/accounts/$userId",
        params: { userId: item.data.userId },
      });
      return;
    }
    if (item.kind === "account_locked") {
      void navigate({
        to: "/admin/people/accounts",
        search: { status: "locked" },
      });
      return;
    }
    if (item.kind === "access_review" && item.data?.reviewId) {
      // Whoever manages a base's members answers on the review's page; an
      // administrator, in Administration.
      void navigate(
        item.data.to === "administrator"
          ? {
              to: "/admin/people/reviews/$reviewId",
              params: { reviewId: item.data.reviewId },
            }
          : {
              to: "/reviews/$reviewId",
              params: { reviewId: item.data.reviewId },
            },
      );
      return;
    }
    if (item.kind === "role_ending") {
      // The person whose role ends opens what it reaches; whoever may
      // change it opens where it is changed.
      const mine = item.data?.mine === "true";
      if (item.data?.scope === "instance") {
        if (mine) void navigate({ to: "/admin" });
        else if (item.data.userId) {
          void navigate({
            to: "/admin/people/accounts/$userId",
            params: { userId: item.data.userId },
          });
        }
      } else if (item.data?.baseId) {
        void navigate({
          to: mine ? "/b/$baseId" : "/b/$baseId/settings",
          params: { baseId: item.data.baseId },
        });
      }
      return;
    }
    if (item.kind === "role_given" && item.data?.mine === "true") {
      if (item.data.baseId && item.tableId) {
        void navigate({
          to: "/b/$baseId/t/$tableId/{-$viewId}",
          params: tableAddress(item.data.baseId, item.tableId),
        });
      } else if (item.data.baseId) {
        void navigate({
          to: "/b/$baseId",
          params: { baseId: item.data.baseId },
        });
      }
      return;
    }
    if (item.data?.trashedUntil) {
      void navigate({ to: "/" });
      return;
    }
    if (item.kind === "author_gone" && item.data?.baseId && item.data.at) {
      // To the first of them, which says so on its line.
      const { baseId, at: tableId } = item.data;
      if (item.data.of === "webhooks") {
        void navigate({
          to: "/b/$baseId/settings",
          params: { baseId },
          hash: `webhooks-${tableId}`,
        });
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: api.automations.list.queryKey({ tableId }),
      });
      void navigate({
        to: "/b/$baseId/t/$tableId/automations/{-$automationId}",
        params: { baseId, tableId, automationId: undefined },
      });
      return;
    }
    if (
      (item.kind === "owner_named" ||
        item.kind === "admin_access" ||
        item.kind === "restore_point_failed" ||
        item.kind === "role_given") &&
      item.data?.baseId
    ) {
      void navigate({
        to: "/b/$baseId/settings",
        params: { baseId: item.data.baseId },
      });
      return;
    }
    if (!item.baseId || !item.tableId) return;
    if (item.kind === "automation_failed" && item.data?.automationId) {
      // The list this page may hold is from before: the automation may be
      // new to it, and has run since.
      void queryClient.invalidateQueries({
        queryKey: api.automations.list.queryKey({ tableId: item.tableId }),
      });
      void navigate({
        to: "/b/$baseId/t/$tableId/automations/{-$automationId}",
        params: {
          baseId: item.baseId,
          tableId: item.tableId,
          automationId: item.data.automationId,
        },
      });
      return;
    }
    if (item.kind === "webhook_disabled" || item.kind === "webhook_failing") {
      void navigate({
        to: "/b/$baseId/settings",
        params: { baseId: item.baseId },
        hash: `webhooks-${item.tableId}`,
      });
      return;
    }
    void navigate({
      to: "/b/$baseId/t/$tableId/{-$viewId}",
      params: tableAddress(item.baseId, item.tableId),
      search: noticeRow(item),
    });
  };
}
