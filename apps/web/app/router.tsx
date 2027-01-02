/**
 * Every page of the app (ADR 0011). Paths and search parameters are typed:
 * a link to a page that does not exist, or a search value of the wrong
 * shape, is a compile error. Pages read their parameters here and hand
 * them to components as props, so components do not depend on the router.
 */
import { SIGN_ON_REFUSALS } from "@tableurdb/core";
import { Loading, Skeleton, SkeletonText } from "@tableurdb/ui";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  useRouter,
  type RouteComponent,
} from "@tanstack/react-router";
import { useCallback } from "react";
import { z } from "zod";
import { accountsSearchSchema } from "../components/admin/accounts-search";
import { dashboardSearchSchema } from "../components/dashboards/dashboard-filter-model";
import { figureSearchSchema } from "../components/dashboards/figure-address";
import {
  logsSearchSchema,
  parseLogsSearch,
  type LogsSearch,
} from "../components/admin/logs-search";
import {
  changesSearchSchema,
  parseChangesSearch,
  parseSignInSearch,
  signInSearchSchema,
  type ChangesSearch,
  type SignInSearch,
} from "../components/admin/trail-search";
import {
  addressText,
  parseSearch,
  stringifySearch,
} from "../lib/address-search";
import { lostPieces } from "../lib/lost-pieces";
import { drawing, page } from "../lib/page-code";
import { useRememberedSearch } from "../lib/remembered-search";
import { AuthPage } from "../components/auth/auth-page";
import { InBase } from "../components/shell/in-base";
import { NotFound } from "../components/shell/not-found";
import { DrawnTogether } from "../components/shell/drawn-together";
import { notebookFrame } from "../components/shell/notebook-page";
import { RouteFailed } from "../components/shell/route-failed";
import { reportFailure } from "../lib/report-failure";

const AppShell = page(() =>
  import("../components/shell/app-shell").then((module) => module.AppShell),
);
const HomePage = page(() =>
  import("../components/shell/home-page").then((module) => module.HomePage),
);
const WelcomePage = page(() =>
  import("../components/shell/welcome-page").then(
    (module) => module.WelcomePage,
  ),
);
const BaseHome = page(() =>
  import("../components/shell/base-home").then((module) => module.BaseHome),
);
const AdminShell = page(() =>
  import("../components/admin/admin-shell").then((module) => module.AdminShell),
);
const AdminOverview = page(() =>
  import("../components/admin/admin-overview").then(
    (module) => module.AdminOverview,
  ),
);
const AccountsTab = page(() =>
  import("../components/admin/accounts-tab").then(
    (module) => module.AccountsTab,
  ),
);
const AccountAdminPage = page(() =>
  import("../components/admin/account-page").then(
    (module) => module.AccountAdminPage,
  ),
);
const SessionsTab = page(() =>
  import("../components/admin/sessions-tab").then(
    (module) => module.SessionsTab,
  ),
);
const GroupsTab = page(() =>
  import("../components/admin/groups-tab").then((module) => module.GroupsTab),
);
const RolesTab = page(() =>
  import("../components/admin/roles-tab").then((module) => module.RolesTab),
);
const AttributesTab = page(() =>
  import("../components/admin/attributes-tab").then(
    (module) => module.AttributesTab,
  ),
);
const ReviewsTab = page(() =>
  import("../components/admin/reviews-tab").then((module) => module.ReviewsTab),
);
const ReviewAdminPage = page(() =>
  import("../components/admin/review-page").then(
    (module) => module.ReviewAdminPage,
  ),
);
const ManagedReviewPage = page(() =>
  import("../components/reviews/managed-review-page").then(
    (module) => module.ManagedReviewPage,
  ),
);
const GroupAdminPage = page(() =>
  import("../components/admin/group-page").then(
    (module) => module.GroupAdminPage,
  ),
);
const ScimTab = page(() =>
  import("../components/admin/scim-tab").then((module) => module.ScimTab),
);
const ApiTokensTab = page(() =>
  import("../components/admin/api-tokens-tab").then(
    (module) => module.ApiTokensTab,
  ),
);
const OauthClientsTab = page(() =>
  import("../components/admin/oauth-clients-tab").then(
    (module) => module.OauthClientsTab,
  ),
);
const RelaxationsPage = page(() =>
  import("../components/admin/relaxations-tab").then(
    (module) => module.RelaxationsPage,
  ),
);
const SecurityPage = page(() =>
  import("../components/admin/security-tab").then(
    (module) => module.SecurityPage,
  ),
);
const IntegrationsTab = page(() =>
  import("../components/admin/integrations-tab").then(
    (module) => module.IntegrationsTab,
  ),
);
const NotificationsTab = page(() =>
  import("../components/admin/notifications-tab").then(
    (module) => module.NotificationsTab,
  ),
);
const SourcesTab = page(() =>
  import("../components/admin/sources-tab").then((module) => module.SourcesTab),
);
const SourcePage = page(() =>
  import("../components/admin/source-page").then((module) => module.SourcePage),
);
const BasesTab = page(() =>
  import("../components/admin/bases-tab").then((module) => module.BasesTab),
);
const BaseAdminPage = page(() =>
  import("../components/admin/base-admin-page").then(
    (module) => module.BaseAdminPage,
  ),
);
const WebhooksTab = page(() =>
  import("../components/admin/webhooks-tab").then(
    (module) => module.WebhooksTab,
  ),
);
const AccessesTab = page(() =>
  import("../components/admin/accesses-tab").then(
    (module) => module.AccessesTab,
  ),
);
const ChangesTrail = page(() =>
  import("../components/admin/trails").then((module) => module.ChangesTrail),
);
const SignInTrail = page(() =>
  import("../components/admin/sign-in-trail").then(
    (module) => module.SignInTrail,
  ),
);
const SettingsTab = page(() =>
  import("../components/admin/settings-tab").then(
    (module) => module.SettingsTab,
  ),
);
const IdentityTab = page(() =>
  import("../components/admin/identity-tab").then(
    (module) => module.IdentityTab,
  ),
);
const HealthTab = page(() =>
  import("../components/admin/health-tab").then((module) => module.HealthTab),
);
const LimitsTab = page(() =>
  import("../components/admin/limits-tab").then((module) => module.LimitsTab),
);
const LogsTab = page(() =>
  import("../components/admin/logs-tab").then((module) => module.LogsTab),
);
const SupportTab = page(() =>
  import("../components/admin/support-tab").then((module) => module.SupportTab),
);
const AccountSettings = page(() =>
  import("../components/settings/account-settings").then(
    (module) => module.AccountSettings,
  ),
);
const ApiDocs = page(() =>
  import("../components/settings/api-docs").then((module) => module.ApiDocs),
);
const BaseSettings = page(() =>
  import("../components/settings/base-settings").then(
    (module) => module.BaseSettings,
  ),
);
const BaseActivity = page(() =>
  import("../components/shell/base-activity").then(
    (module) => module.BaseActivity,
  ),
);
const BaseDiagram = page(() =>
  import("../components/shell/base-diagram").then(
    (module) => module.BaseDiagram,
  ),
);
const DashboardList = page(() =>
  import("../components/dashboards/dashboard-list").then(
    (module) => module.DashboardList,
  ),
);
const DashboardBoard = page(() =>
  import("../components/dashboards/dashboard-board").then(
    (module) => module.DashboardBoard,
  ),
);
const NewBasePage = page(() =>
  import("../components/shell/new-base-page").then(
    (module) => module.NewBasePage,
  ),
);
const NewWorkspacePage = page(() =>
  import("../components/shell/new-workspace-page").then(
    (module) => module.NewWorkspacePage,
  ),
);
const WorkspacePage = page(() =>
  import("../components/shell/workspace-page").then(
    (module) => module.WorkspacePage,
  ),
);
const TableAutomations = page(() =>
  import("../components/table/table-pages").then(
    (module) => module.TableAutomations,
  ),
);
const TableCircuit = page(() =>
  import("../components/table/table-pages").then(
    (module) => module.TableCircuit,
  ),
);
const TableImport = page(() =>
  import("../components/table/table-pages").then(
    (module) => module.TableImport,
  ),
);
const BaseImport = page(() =>
  import("../components/table/table-pages").then((module) => module.BaseImport),
);
const TableWorkspace = page(() =>
  import("../components/table/table-workspace").then(
    (module) => module.TableWorkspace,
  ),
);
const InvitationPage = page(() =>
  import("../components/public/invitation-page").then(
    (module) => module.InvitationPage,
  ),
);
const ResetPasswordPage = page(() =>
  import("../components/auth/reset-page").then(
    (module) => module.ResetPasswordPage,
  ),
);
const ConfirmSignupPage = page(() =>
  import("../components/auth/confirm-signup-page").then(
    (module) => module.ConfirmSignupPage,
  ),
);
const UnsubscribePage = page(() =>
  import("../components/public/unsubscribe-page").then(
    (module) => module.UnsubscribePage,
  ),
);
const PublicView = page(() =>
  import("../components/public/public-view").then(
    (module) => module.PublicView,
  ),
);
const PublicDashboard = page(() =>
  import("../components/public/public-dashboard").then(
    (module) => module.PublicDashboard,
  ),
);
const PublicBase = page(() =>
  import("../components/public/public-base").then(
    (module) => module.PublicBase,
  ),
);

/**
 * What takes a page's place while its code loads. The router keeps the
 * page before for the wait's first moments (`defaultPendingMs`), so the
 * shape is drawn at once.
 */
function Pending() {
  return (
    <Loading waited className="flex-1 overflow-hidden">
      <div className={notebookFrame()}>
        <Skeleton className="h-8 w-56" />
        <SkeletonText lines={2} className="mt-2 max-w-xl" />
      </div>
    </Loading>
  );
}

const rootRoute = createRootRoute({
  component: Outlet,
  notFoundComponent: NotFound,
});

/** Where to go after signing in: a path of this app, never another site. */
const nextSearch = z.object({
  next: z.string().optional().catch(undefined),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: nextSearch.extend({
    /** Back from single sign-on with a second step to do (ADR 0043). */
    mfa: z.coerce.number().optional().catch(undefined),
    /** Back from single sign-on refused: what the page says. */
    refused: z.enum(SIGN_ON_REFUSALS).optional().catch(undefined),
  }),
  component: function Login() {
    const { next, mfa, refused } = loginRoute.useSearch();
    return (
      <AuthPage
        mode="login"
        next={next}
        secondStep={mfa === 1}
        refused={refused}
      />
    );
  },
});

const signupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/signup",
  validateSearch: nextSearch,
  component: function Signup() {
    const { next } = signupRoute.useSearch();
    return <AuthPage mode="signup" next={next} />;
  },
});

const invitationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invite/$token",
  component: drawing([InvitationPage], function Invitation() {
    const { token } = invitationRoute.useParams();
    return <InvitationPage token={token} />;
  }),
});

const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset/$token",
  component: drawing([ResetPasswordPage], function Reset() {
    const { token } = resetRoute.useParams();
    return <ResetPasswordPage token={token} />;
  }),
});

/** A mail's unsubscribe link (ADR 0123): no session. */
const unsubscribeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/notify/unsubscribe/$token",
  component: drawing([UnsubscribePage], function Unsubscribe() {
    const { token } = unsubscribeRoute.useParams();
    return <UnsubscribePage token={token} />;
  }),
});

/** The link a sign-up mails to prove its address (ADR 0058). */
const confirmSignupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/signup/$token",
  component: drawing([ConfirmSignupPage], function ConfirmSignup() {
    const { token } = confirmSignupRoute.useParams();
    return <ConfirmSignupPage token={token} />;
  }),
});

const shareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/s/$token",
  // What fills a form's fields, as it is given, and the answer it corrects.
  validateSearch: z.looseObject({
    correct: z.uuid().optional().catch(undefined),
  }),
  component: drawing([PublicView], function Share() {
    const { token } = shareRoute.useParams();
    const { correct } = shareRoute.useSearch();
    return (
      <PublicView
        key={`${token} ${correct ?? ""}`}
        token={token}
        answer={correct}
      />
    );
  }),
});

const baseShareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/s/b/$token",
  component: drawing([PublicBase], function BaseShare() {
    const { token } = baseShareRoute.useParams();
    return <PublicBase key={token} token={token} />;
  }),
});

const dashboardShareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/s/d/$token",
  // What its visitor chose in its filters, as on the dashboard itself.
  validateSearch: dashboardSearchSchema,
  component: drawing([PublicDashboard], function DashboardShare() {
    const { token } = dashboardShareRoute.useParams();
    const { filters } = dashboardShareRoute.useSearch();
    return <PublicDashboard key={token} token={token} choices={filters} />;
  }),
});

/** Pages behind a session, inside the sidebar shell. */
export const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: drawing([AppShell], function App() {
    return (
      <AppShell>
        <Outlet />
      </AppShell>
    );
  }),
});

const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: HomePage,
});

/**
 * Administration: a first page, then six sections named by task, every
 * page at an address of its own (ROADMAP #49).
 */
const adminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin",
  component: drawing([AdminShell], function Admin() {
    return (
      <div className="flex-1 overflow-y-auto">
        <AdminShell />
      </div>
    );
  }),
});

function adminPage<const Path extends string>(
  path: Path,
  component: RouteComponent,
) {
  return createRoute({ getParentRoute: () => adminRoute, path, component });
}

const adminIndexRoute = adminPage("/", AdminOverview);

/** A section's address opens its first page. */
const adminPeopleRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "people",
  component: function People() {
    return <Navigate to="/admin/people/accounts" replace />;
  },
});

/** Webhooks and automations' address until 0.22, kept answering. */
const adminSharingAccessRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "sharing/access",
  component: function SharingAccess() {
    return <Navigate to="/admin/sharing/webhooks" replace />;
  },
});

const adminAccountsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "people/accounts",
  validateSearch: accountsSearchSchema,
  component: drawing([AccountsTab], function Accounts() {
    const search = adminAccountsRoute.useSearch();
    const navigate = adminAccountsRoute.useNavigate();
    const router = useRouter();
    return (
      <AccountsTab
        search={search}
        onSearch={(update) => {
          // A search typed just before leaving the list does not bring
          // the person back to it.
          if (router.state.location.pathname !== "/admin/people/accounts") {
            return;
          }
          void navigate({ search: update, replace: true });
        }}
      />
    );
  }),
});

const adminAccountRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "people/accounts/$userId",
  component: drawing([AccountAdminPage], function Account() {
    const { userId } = adminAccountRoute.useParams();
    return <AccountAdminPage userId={userId} />;
  }),
});

/** A source's connection: a page, since it holds more than a screen. */
const adminNewSourceRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "sources/new",
  component: drawing([SourcePage], function NewSource() {
    return <SourcePage sourceId={null} />;
  }),
});

const adminSourceRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "sources/$sourceId",
  component: drawing([SourcePage], function Source() {
    const { sourceId } = adminSourceRoute.useParams();
    return <SourcePage key={sourceId} sourceId={sourceId} />;
  }),
});

const basesSearchSchema = z.object({
  ownerless: z.enum(["yes"]).optional().catch(undefined),
});

const adminBasesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "bases",
  validateSearch: basesSearchSchema,
  component: drawing([BasesTab], function Bases() {
    const search = adminBasesRoute.useSearch();
    const navigate = adminBasesRoute.useNavigate();
    return (
      <BasesTab
        ownerless={search.ownerless === "yes"}
        onOwnerless={(ownerless) =>
          void navigate({
            search: ownerless ? { ownerless: "yes" } : {},
            replace: true,
          })
        }
      />
    );
  }),
});

const adminGroupRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "people/groups/$groupId",
  component: drawing([GroupAdminPage], function Group() {
    const { groupId } = adminGroupRoute.useParams();
    return <GroupAdminPage groupId={groupId} />;
  }),
});

const adminReviewRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "people/reviews/$reviewId",
  component: drawing([ReviewAdminPage], function Review() {
    const { reviewId } = adminReviewRoute.useParams();
    return <ReviewAdminPage reviewId={reviewId} />;
  }),
});

const adminBaseRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "bases/$baseId",
  component: drawing([BaseAdminPage], function Base() {
    const { baseId } = adminBaseRoute.useParams();
    return <BaseAdminPage baseId={baseId} />;
  }),
});

const adminChangesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "trails",
  validateSearch: changesSearchSchema,
  component: drawing([ChangesTrail], function Changes() {
    const url = adminChangesRoute.useSearch();
    const navigate = adminChangesRoute.useNavigate();
    const go = useCallback(
      (next: ChangesSearch) => {
        void navigate({ search: next, replace: true });
      },
      [navigate],
    );
    const search = useRememberedSearch(
      "tableurdb.admin.changes",
      parseChangesSearch,
      url,
      go,
    );
    return (
      <ChangesTrail
        search={search}
        onSearch={(update) => {
          go(update(search));
        }}
      />
    );
  }),
});

const adminSignInsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "trails/sign-ins",
  validateSearch: signInSearchSchema,
  component: drawing([SignInTrail], function SignIns() {
    const url = adminSignInsRoute.useSearch();
    const navigate = adminSignInsRoute.useNavigate();
    const go = useCallback(
      (next: SignInSearch) => {
        void navigate({ search: next, replace: true });
      },
      [navigate],
    );
    const search = useRememberedSearch(
      "tableurdb.admin.sign-ins",
      parseSignInSearch,
      url,
      go,
    );
    return (
      <SignInTrail
        search={search}
        onSearch={(update) => {
          go(update(search));
        }}
      />
    );
  }),
});

const adminLogsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "instance/logs",
  validateSearch: logsSearchSchema,
  component: drawing([LogsTab], function Logs() {
    const url = adminLogsRoute.useSearch();
    const navigate = adminLogsRoute.useNavigate();
    const go = useCallback(
      (next: LogsSearch) => {
        void navigate({ search: next, replace: true });
      },
      [navigate],
    );
    const search = useRememberedSearch(
      "tableurdb.admin.logs",
      parseLogsSearch,
      url,
      go,
    );
    return (
      <LogsTab
        search={search}
        onSearch={(update) => {
          go(update(search));
        }}
      />
    );
  }),
});

const adminRoutes = [
  adminIndexRoute,
  adminPeopleRoute,
  adminAccountsRoute,
  adminAccountRoute,
  adminPage("people/groups", GroupsTab),
  adminPage("people/roles", RolesTab),
  adminPage("people/attributes", AttributesTab),
  adminGroupRoute,
  adminPage("people/reviews", ReviewsTab),
  adminReviewRoute,
  adminPage("people/sessions", SessionsTab),
  adminPage("people/provisioning", ScimTab),
  adminPage("security", SecurityPage),
  adminPage("security/relaxed", RelaxationsPage),
  adminPage("connections", IntegrationsTab),
  adminPage("connections/notifications", NotificationsTab),
  adminPage("connections/api", ApiTokensTab),
  adminPage("connections/applications", OauthClientsTab),
  adminPage("sources", SourcesTab),
  adminNewSourceRoute,
  adminSourceRoute,
  adminBasesRoute,
  adminBaseRoute,
  adminPage("sharing", AccessesTab),
  adminPage("sharing/webhooks", WebhooksTab),
  adminSharingAccessRoute,
  adminChangesRoute,
  adminSignInsRoute,
  adminPage("instance", SettingsTab),
  adminPage("instance/identity", IdentityTab),
  adminPage(
    "instance/health",
    drawing([HealthTab], function Health() {
      // Six sections, each its own reads: shown once they came.
      return (
        <DrawnTogether>
          <HealthTab />
        </DrawnTogether>
      );
    }),
  ),
  adminPage("instance/limits", LimitsTab),
  adminLogsRoute,
  adminPage("instance/support", SupportTab),
];

const accountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  validateSearch: nextSearch,
  component: drawing([AccountSettings], function Account() {
    const { next } = accountRoute.useSearch();
    return (
      <div className="flex-1 overflow-y-auto">
        <AccountSettings next={next} />
      </div>
    );
  }),
});

/** An access review as whoever manages a base's members answers it. */
const reviewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/reviews/$reviewId",
  component: drawing([ManagedReviewPage], function Review() {
    const { reviewId } = reviewRoute.useParams();
    return <ManagedReviewPage reviewId={reviewId} />;
  }),
});

const OauthConsentPage = page(() =>
  import("../components/oauth/consent-page").then(
    (module) => module.OauthConsentPage,
  ),
);

const oauthConsentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/oauth/consent",
  // Written by the application, and its `state` given back as it came.
  validateSearch: z.object({
    client_id: addressText.default(""),
    redirect_uri: addressText.default(""),
    code_challenge: addressText.default(""),
    state: addressText.optional(),
    refused: addressText.optional(),
  }),
  component: drawing([OauthConsentPage], function OauthConsent() {
    const search = oauthConsentRoute.useSearch();
    return (
      <div className="flex-1 overflow-y-auto">
        <OauthConsentPage search={search} />
      </div>
    );
  }),
});

/** A new account's first page: protect it, then bring data. */
const welcomeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/welcome",
  component: WelcomePage,
});

/**
 * A base: each of its pages lies under this one, which draws it once the
 * reader's catalog holds the base, and says so when it does not.
 */
export const inBaseRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/b/$baseId",
  component: function OfBase() {
    const { baseId } = inBaseRoute.useParams();
    return (
      <InBase baseId={baseId}>
        <Outlet />
      </InBase>
    );
  },
});

const baseRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/",
  component: drawing([BaseHome], function Base() {
    const { baseId } = baseRoute.useParams();
    // A column, so the page's own spinner stays in the middle.
    return (
      <div className="flex flex-1 flex-col overflow-y-auto">
        <BaseHome baseId={baseId} />
      </div>
    );
  }),
});

const baseApiRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/api",
  component: drawing([ApiDocs], function BaseApi() {
    const { baseId } = baseApiRoute.useParams();
    return (
      <div className="flex-1 overflow-y-auto">
        <ApiDocs baseId={baseId} />
      </div>
    );
  }),
});

const baseSettingsRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/settings",
  component: drawing([BaseSettings], function BaseSettingsPage() {
    const { baseId } = baseSettingsRoute.useParams();
    return (
      <div className="flex-1 overflow-y-auto">
        <BaseSettings baseId={baseId} />
      </div>
    );
  }),
});

const baseActivityRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/activity",
  component: drawing([BaseActivity], function BaseActivityPage() {
    const { baseId } = baseActivityRoute.useParams();
    return (
      <div className="flex-1 overflow-y-auto">
        <BaseActivity baseId={baseId} />
      </div>
    );
  }),
});

const baseDiagramRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/diagram",
  validateSearch: z.object({
    /** The table the diagram keeps to, with those it is linked to. */
    table: z.uuid().optional().catch(undefined),
  }),
  component: drawing([BaseDiagram], function BaseDiagramPage() {
    const { baseId } = baseDiagramRoute.useParams();
    const { table } = baseDiagramRoute.useSearch();
    const navigate = baseDiagramRoute.useNavigate();
    return (
      <div className="flex-1 overflow-y-auto">
        <BaseDiagram
          baseId={baseId}
          about={table}
          onAbout={(next) =>
            void navigate({
              search: next ? { table: next } : {},
              replace: true,
            })
          }
        />
      </div>
    );
  }),
});

const dashboardsRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/dashboards",
  validateSearch: z.object({
    /** The table a new one begins from, asked on that table's page. */
    table: z.uuid().optional().catch(undefined),
  }),
  component: drawing([DashboardList], function Dashboards() {
    const { baseId } = dashboardsRoute.useParams();
    const { table } = dashboardsRoute.useSearch();
    return (
      <div className="flex-1 overflow-y-auto">
        <DashboardList key={table} baseId={baseId} from={table} />
      </div>
    );
  }),
});

const dashboardRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/dashboards/$dashboardId",
  // What its reader chose in its filters, so that a link shows the same.
  validateSearch: dashboardSearchSchema,
  component: drawing([DashboardBoard], function Dashboard() {
    const { baseId, dashboardId } = dashboardRoute.useParams();
    const { filters, dates } = dashboardRoute.useSearch();
    return (
      <DashboardBoard
        baseId={baseId}
        dashboardId={dashboardId}
        choices={filters}
        dates={dates}
      />
    );
  }),
});

const tableRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/t/$tableId/{-$viewId}",
  validateSearch: z.object({
    /** A record to open in the side panel, from a link or a notification. */
    row: addressText.optional(),
    /** The tab of the panel that row opens on: a notice of a proposal. */
    on: z.enum(["proposals"]).optional().catch(undefined),
    /** The rows a link names alone: its field, and the row that holds it. */
    by: z.uuid().optional().catch(undefined),
    of: addressText.optional(),
    /** The rows behind a dashboard's figure, and no other (ADR 0295). */
    behind: figureSearchSchema,
  }),
  component: drawing([TableWorkspace], function Table() {
    const { baseId, tableId, viewId } = tableRoute.useParams();
    const { row, on, by, of, behind } = tableRoute.useSearch();
    return (
      <TableWorkspace
        // Opened on a figure's rows, it is set for them alone.
        key={`${tableId} ${behind ? JSON.stringify(behind) : ""}`}
        baseId={baseId}
        tableId={tableId}
        viewId={viewId}
        rowId={row}
        rowTab={on}
        linked={{ by, of, behind }}
      />
    );
  }),
});

/** A new base: where it starts, then its name, each at its own address. */
const newBaseRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/bases/new",
  validateSearch: z.object({
    step: z.enum(["start", "name"]).optional().catch(undefined),
    from: z
      .enum(["start", "backup", "spreadsheet", "airtable"])
      .optional()
      .catch(undefined),
    workspace: z.uuid().optional().catch(undefined),
  }),
  component: drawing([NewBasePage], function NewBase() {
    const { step, from, workspace } = newBaseRoute.useSearch();
    return <NewBasePage step={step} from={from} workspaceId={workspace} />;
  }),
});

const newWorkspaceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/workspaces/new",
  component: drawing([NewWorkspacePage], function NewWorkspace() {
    return (
      <div className="flex-1 overflow-y-auto">
        <NewWorkspacePage />
      </div>
    );
  }),
});

const workspaceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/w/$workspaceId",
  component: drawing([WorkspacePage], function Workspace() {
    const { workspaceId } = workspaceRoute.useParams();
    return <WorkspacePage workspaceId={workspaceId} />;
  }),
});

/** The steps of an import, each at its own address. */
const importSearch = z.object({
  step: z
    .enum(["file", "fields", "preview", "result"])
    .optional()
    .catch(undefined),
});

const baseImportRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/import",
  validateSearch: importSearch,
  component: drawing([BaseImport], function BaseImportPage() {
    const { baseId } = baseImportRoute.useParams();
    const { step } = baseImportRoute.useSearch();
    return <BaseImport baseId={baseId} step={step} />;
  }),
});

const tableImportRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/t/$tableId/import",
  validateSearch: importSearch,
  component: drawing([TableImport], function TableImportPage() {
    const { baseId, tableId } = tableImportRoute.useParams();
    const { step } = tableImportRoute.useSearch();
    return <TableImport baseId={baseId} tableId={tableId} step={step} />;
  }),
});

const tableCircuitRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/t/$tableId/circuit",
  component: drawing([TableCircuit], function TableCircuitPage() {
    const { baseId, tableId } = tableCircuitRoute.useParams();
    return <TableCircuit baseId={baseId} tableId={tableId} />;
  }),
});

const tableAutomationsRoute = createRoute({
  getParentRoute: () => inBaseRoute,
  path: "/t/$tableId/automations/{-$automationId}",
  validateSearch: z.object({
    /** The automation's runs rather than its settings. */
    runs: z.boolean().optional().catch(undefined),
    /** The automation a new one is copied from. */
    from: z.uuid().optional().catch(undefined),
  }),
  component: drawing([TableAutomations], function TableAutomationsPage() {
    const { baseId, tableId, automationId } = tableAutomationsRoute.useParams();
    const { runs, from } = tableAutomationsRoute.useSearch();
    return (
      <TableAutomations
        baseId={baseId}
        tableId={tableId}
        automationId={automationId}
        runs={runs === true}
        from={from}
      />
    );
  }),
});

/**
 * The controls' gallery (components/dev/ui-gallery.tsx): in development,
 * and in the build the screens' captures make (`VITE_UI_GALLERY`,
 * scripts/ui-shots.sh). A release is built without either, and holds
 * neither the page nor its code.
 */
const galleryRoutes =
  import.meta.env.DEV || import.meta.env.VITE_UI_GALLERY === "1"
    ? [
        createRoute({
          getParentRoute: () => rootRoute,
          path: "/dev/ui",
          component: page(() =>
            import("../components/dev/ui-gallery").then(
              (module) => module.UiGallery,
            ),
          ),
        }),
      ]
    : [];

const routeTree = rootRoute.addChildren([
  ...galleryRoutes,
  loginRoute,
  signupRoute,
  invitationRoute,
  confirmSignupRoute,
  resetRoute,
  unsubscribeRoute,
  shareRoute,
  baseShareRoute,
  dashboardShareRoute,
  appRoute.addChildren([
    homeRoute,
    adminRoute.addChildren(adminRoutes),
    accountRoute,
    reviewRoute,
    oauthConsentRoute,
    welcomeRoute,
    inBaseRoute.addChildren([
      baseRoute,
      baseApiRoute,
      baseSettingsRoute,
      baseActivityRoute,
      baseDiagramRoute,
      dashboardsRoute,
      dashboardRoute,
      baseImportRoute,
      tableImportRoute,
      tableCircuitRoute,
      tableAutomationsRoute,
      tableRoute,
    ]),
    newBaseRoute,
    newWorkspaceRoute,
    workspaceRoute,
  ]),
]);

export const router = createRouter({
  routeTree,
  parseSearch,
  stringifySearch,
  defaultPendingComponent: Pending,
  // A page's code loads with its route (`page`): the page before stays
  // for these first moments, as any wait draws nothing during them, and
  // code that came by then is drawn with no wait shown. Once shown, a
  // wait stays as long as React keeps one, and no longer.
  defaultPendingMs: 150,
  defaultPendingMinMs: 0,
  defaultErrorComponent: RouteFailed,
  // The operator learns of a page that could not be drawn, and not of one
  // that waits for the server or for the version it now runs.
  defaultOnCatch: (error) => {
    const report = () => reportFailure("render", error);
    const fate = lostPieces.fateOf(error);
    if (!fate) report();
    else void fate.then((known) => known === "leave" && report());
  },
  // Every page reads its data through TanStack Query, which caches it.
  defaultPreload: false,
  scrollRestoration: false,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
