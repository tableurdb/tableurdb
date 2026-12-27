import { ReadOnly } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useSession } from "../../lib/session";
import { BackLink } from "../shell/back-link";
import { NotebookPage } from "../shell/notebook-page";
import { AdminNav } from "./admin-nav";
import { locate, outsideOwnPart, useAdminSections } from "./admin-sections";
import { EntityTab } from "./entity-tab";
import { useSoughtSetting } from "./seek-setting";
import { ProofGate } from "./step-up";

/** Where support acts (ADR 0054): accounts, sessions, and the trails. */
const SUPPORT_PAGES = [
  "/admin/people/accounts",
  "/admin/people/sessions",
  "/admin/trails",
];

/** Where an account manager acts (ADR 0126). */
const ACCOUNT_MANAGER_PAGES = [
  "/admin/people/accounts",
  "/admin/people/groups",
  "/admin/people/sessions",
];

/**
 * Administration: a first page of what needs action, then sections named
 * by task, each page at an address of its own (ROADMAP #49), all of them
 * in one rail beside the page (ADR 0190). The pages are links, so a page
 * can be shared, reloaded, and gone back to.
 */
export function AdminShell() {
  const { t } = useLingui();
  const session = useSession();
  const sections = useAdminSections();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const [entity, setEntity] = useState<string>();
  useSoughtSetting();
  if (!session.data) return null;
  if (session.data.actingAs) {
    return (
      <NotebookPage title={t`Administration`}>
        <p className="text-sm">
          {t`Administration is closed while you are acting as ${session.data.actingAs.displayName}. Stop from the banner to come back.`}
        </p>
      </NotebookPage>
    );
  }
  if (sections.length === 0) {
    return (
      <NotebookPage title={t`Administration`}>
        <p className="text-sm text-muted-foreground">
          {t`This page is for instance administrators.`}
        </p>
      </NotebookPage>
    );
  }
  // A source manager has no first page: its part is the sources.
  const [first] = sections;
  if (
    pathname === "/admin" &&
    first &&
    !sections.some((section) => section.id === "overview")
  ) {
    return <Navigate to={first.pages[0]?.to ?? "/admin"} replace />;
  }
  // An auditor reads every page and changes none (ADR 0071): each
  // control of a page is off unless it only reads. One who is support
  // too keeps what support does, on the pages where support does it.
  const auditor = session.data.isAuditor && !session.data.isAdmin;
  const roles = session.data.instanceRoles;
  const within = (pages: readonly string[]) =>
    pathname === "/admin" || pages.some((page) => pathname.startsWith(page));
  const helping =
    (session.data.isSupport && within(SUPPORT_PAGES)) ||
    (roles.includes("account_manager") && within(ACCOUNT_MANAGER_PAGES)) ||
    (roles.includes("source_manager") && pathname.startsWith("/admin/sources"));
  const reading = auditor && !helping;
  const here = locate(sections, pathname);
  // Each page is headed by its own name, as its tab and the rail name it,
  // with Administration over it as the way back to the first page. Without
  // a first page (a source manager's), the page heads itself alone.
  const home = here === null || here.page.to === "/admin";
  const outside = outsideOwnPart(
    sections,
    pathname,
    session.data.isAdmin || session.data.isAuditor,
  );
  const overview = sections.some((section) => section.id === "overview");
  return (
    <NotebookPage
      width="wide"
      title={home ? t`Administration` : here.page.label}
      back={
        !home && overview ? (
          <BackLink to="/admin">{t`Administration`}</BackLink>
        ) : undefined
      }
      tab={[entity, here?.page.label, t`Administration`]}
      description={
        home && !outside
          ? t`People, security, connections, sources, trails, and the instance itself.`
          : undefined
      }
    >
      <ProofGate />
      {auditor && !session.data.isSupport ? (
        <p
          role="note"
          className="mt-3 rounded-sm border border-border bg-muted px-3 py-2 text-sm"
        >
          {t`You read Administration as an auditor: every page is open to you, and nothing in it can be changed. What you export is written to the change trail under your name.`}
        </p>
      ) : null}
      <div className="mt-6 flex flex-col gap-6 xl:flex-row xl:items-start">
        <AdminNav
          sections={sections}
          pathname={pathname}
          here={here?.page ?? null}
        />
        <div className="min-w-0 flex-1">
          {outside ? (
            <p className="text-sm">
              {t`This page of Administration is not part of your role. Yours are in the list: ask an administrator for this one.`}
            </p>
          ) : (
            <EntityTab value={setEntity}>
              <ReadOnly when={reading}>
                <Outlet />
              </ReadOnly>
            </EntityTab>
          )}
        </div>
      </div>
    </NotebookPage>
  );
}
