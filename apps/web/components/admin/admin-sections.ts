import { trimEndRun } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import {
  Boxes,
  Database,
  LayoutDashboard,
  LockKeyhole,
  Plug,
  ScrollText,
  Server,
  Share2,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useSession } from "../../lib/session";
import { ADMIN_SETTINGS } from "./admin-settings";

/** Every page of Administration that has an address of its own. */
export type AdminPath =
  | "/admin"
  | "/admin/people/accounts"
  | "/admin/people/groups"
  | "/admin/people/roles"
  | "/admin/people/attributes"
  | "/admin/people/reviews"
  | "/admin/people/sessions"
  | "/admin/people/provisioning"
  | "/admin/security"
  | "/admin/security/relaxed"
  | "/admin/connections"
  | "/admin/connections/notifications"
  | "/admin/connections/api"
  | "/admin/connections/applications"
  | "/admin/sources"
  | "/admin/bases"
  | "/admin/sharing"
  | "/admin/sharing/webhooks"
  | "/admin/trails"
  | "/admin/trails/sign-ins"
  | "/admin/instance"
  | "/admin/instance/identity"
  | "/admin/instance/health"
  | "/admin/instance/limits"
  | "/admin/instance/logs"
  | "/admin/instance/support";

export type AdminPage = {
  to: AdminPath;
  label: string;
  /**
   * Other words for what the page holds, comma-separated, in the reader's
   * language: "Find a setting" and the command palette match them.
   */
  keywords?: string;
  /** The settings it holds, by the names it shows (`ADMIN_SETTINGS`). */
  settings?: readonly FoundSetting[];
};

/** A setting as "Find a setting" shows it, and where its link lands. */
export type FoundSetting = { id: string; name: string };

export type AdminSection = {
  id: string;
  label: string;
  icon: LucideIcon;
  /** The section's pages, the first one opened from the section. */
  pages: AdminPage[];
};

/**
 * Administration in sections named by task (ROADMAP #49): the people, how
 * they sign in, what the instance connects to, the client databases, the
 * trails, and the instance itself, after a first page of what needs action.
 * Support (ADR 0054) sees the first page, accounts and sessions, and the
 * trails. An account manager (ADR 0126) sees the first page, the accounts,
 * the groups and the sessions; a source manager, the sources. An auditor
 * (ADR 0071) sees every page, as an administrator does, and changes none.
 */
export function useAdminSections(): AdminSection[] {
  const { t, i18n } = useLingui();
  const session = useSession();
  // What an administrator reads, an auditor reads too.
  const seesAll =
    session.data?.isAdmin === true || session.data?.isAuditor === true;
  const isSupport = session.data?.isSupport === true;
  const roles = session.data?.instanceRoles ?? [];
  const managesAccounts = roles.includes("account_manager");
  const managesSources = roles.includes("source_manager");
  const helpsPeople = isSupport || managesAccounts;
  if (!seesAll && !helpsPeople && !managesSources) return [];
  const overview: AdminSection = {
    id: "overview",
    label: t`Overview`,
    icon: LayoutDashboard,
    pages: [
      {
        to: "/admin",
        label: t`Overview`,
        keywords: t`attention, alerts, usage, new version, update`,
      },
    ],
  };
  const people: AdminSection = {
    id: "people",
    label: t`People`,
    icon: Users,
    pages: [
      {
        to: "/admin/people/accounts",
        label: t`Accounts`,
        keywords: t`people, users, invite, invitations, disable, unlock, administrators, email`,
      },
      ...(seesAll || managesAccounts
        ? ([
            {
              to: "/admin/people/groups",
              label: t`Groups`,
              keywords: t`teams, members`,
            },
          ] as const)
        : []),
      ...(seesAll
        ? ([
            {
              to: "/admin/people/roles",
              label: t`Roles`,
              keywords: t`permissions, rights, owner, editor, viewer`,
            },
            {
              to: "/admin/people/attributes",
              label: t`Attributes`,
              keywords: t`department, claims, row rules`,
            },
            {
              to: "/admin/people/reviews",
              label: t`Access reviews`,
              keywords: t`who has access, recertification, evidence`,
            },
          ] as const)
        : []),
      {
        to: "/admin/people/sessions",
        label: t`Sessions`,
        keywords: t`signed in, devices, sign out`,
      },
      ...(seesAll
        ? [
            {
              to: "/admin/people/provisioning",
              label: t`Provisioning (SCIM)`,
              keywords: t`identity provider, synchronisation, tokens, groups`,
            } as const,
          ]
        : []),
    ],
  };
  const trails: AdminSection = {
    id: "trails",
    label: t`Trails`,
    icon: ScrollText,
    pages: [
      {
        to: "/admin/trails",
        label: t`Changes`,
        keywords: t`change trail, audit, history, export, CSV`,
      },
      {
        to: "/admin/trails/sign-ins",
        label: t`Sign-ins`,
        keywords: t`sign-in trail, failed sign-ins, audit, export`,
      },
    ],
  };
  const sources: AdminSection = {
    id: "sources",
    label: t`Sources`,
    icon: Database,
    pages: [
      {
        to: "/admin/sources",
        label: t`Sources`,
        keywords: t`client databases, PostgreSQL, MySQL, SQL Server, MariaDB, Oracle, TLS, allowed hosts`,
      },
    ],
  };
  if (!seesAll) {
    return [
      ...(helpsPeople ? [overview, people] : []),
      ...(managesSources ? [sources] : []),
      ...(isSupport ? [trails] : []),
    ];
  }
  const all: AdminSection[] = [
    overview,
    people,
    {
      id: "security",
      label: t`Security`,
      icon: LockKeyhole,
      pages: [
        {
          to: "/admin/security",
          label: t`Policy`,
          keywords: t`second factor, passwords, failed sign-ins, lock, sessions, sign-in addresses, API tokens, public links, scripts, retention, trash, restore points, emergency`,
        },
        {
          to: "/admin/security/relaxed",
          label: t`Relaxed requirements`,
          keywords: t`TLS, HTTPS, plaintext, private networks, exceptions, strict`,
        },
      ],
    },
    {
      id: "connections",
      label: t`Connections`,
      icon: Plug,
      pages: [
        {
          to: "/admin/connections",
          label: t`Mail and sign-on`,
          keywords: t`email, SMTP, single sign-on, OpenID Connect, SAML, GitHub, syslog, SIEM, collector, TLS`,
        },
        {
          to: "/admin/connections/notifications",
          label: t`Notifications`,
          keywords: t`channels, heartbeats, integrations, private networks`,
        },
        {
          to: "/admin/connections/api",
          label: t`Administration API`,
          keywords: t`tokens, REST`,
        },
        {
          to: "/admin/connections/applications",
          label: t`Applications`,
          keywords: t`OAuth, MCP, clients, consent`,
        },
      ],
    },
    sources,
    {
      id: "bases",
      label: t`Bases`,
      icon: Boxes,
      pages: [
        {
          to: "/admin/bases",
          label: t`Bases`,
          keywords: t`owners, emergency access, without an owner`,
        },
      ],
    },
    {
      id: "sharing",
      label: t`Sharing`,
      icon: Share2,
      pages: [
        {
          to: "/admin/sharing",
          label: t`Access without sign-in`,
          keywords: t`public links, API tokens, calendar feeds, forms, revoke`,
        },
        {
          to: "/admin/sharing/webhooks",
          label: t`Webhooks and automations`,
          keywords: t`deliveries, switch off`,
        },
      ],
    },
    trails,
    {
      id: "instance",
      label: t`Instance`,
      icon: Server,
      pages: [
        {
          to: "/admin/instance",
          label: t`Settings`,
          keywords: t`maintenance, sign-up, announcement, language, files, extensions, maps`,
        },
        {
          to: "/admin/instance/identity",
          label: t`Name and logo`,
          keywords: t`brand, mail signature, sign-in pages`,
        },
        {
          to: "/admin/instance/health",
          label: t`Health`,
          keywords: t`usage, load, HTTPS, certificate, alerts, backups, storage`,
        },
        {
          to: "/admin/instance/limits",
          label: t`Limits and usage`,
          keywords: t`rate limits, ceilings, import, export, jobs, file size`,
        },
        {
          to: "/admin/instance/logs",
          label: t`Logs`,
          keywords: t`process, errors, lines`,
        },
        {
          to: "/admin/instance/support",
          label: t`Support`,
          keywords: t`jobs, failed deliveries, message accounts, help`,
        },
      ],
    },
  ];
  return all.map((section) => ({
    ...section,
    pages: section.pages.map((page) => ({
      ...page,
      settings: (ADMIN_SETTINGS[page.to] ?? []).map(({ id, name, under }) => ({
        id,
        name: under ? `${i18n._(under)} · ${i18n._(name)}` : i18n._(name),
      })),
    })),
  }));
}

/**
 * Whether an address is a page of Administration outside this person's
 * part: it is said to be so, in place of a page whose every read would be
 * refused. Whoever sees every page is never outside, nor is the address
 * of the people, which opens the first page of them.
 */
export function outsideOwnPart(
  sections: readonly AdminSection[],
  pathname: string,
  seesAll: boolean,
): boolean {
  return (
    !seesAll &&
    trimEndRun(pathname, "/") !== "/admin/people" &&
    locate(sections, pathname) === null
  );
}

/**
 * The section and page an address belongs to: the page whose address is
 * the longest start of it, so an account's page belongs to Accounts.
 */
export function locate(
  sections: readonly AdminSection[],
  pathname: string,
): { section: AdminSection; page: AdminPage } | null {
  const path = trimEndRun(pathname, "/") || "/";
  let found: { section: AdminSection; page: AdminPage } | null = null;
  for (const section of sections) {
    for (const page of section.pages) {
      const matches =
        page.to === "/admin"
          ? path === "/admin"
          : path === page.to || path.startsWith(`${page.to}/`);
      if (matches && (!found || page.to.length > found.page.to.length)) {
        found = { section, page };
      }
    }
  }
  return found;
}
