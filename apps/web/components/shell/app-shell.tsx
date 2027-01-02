import { onSignIn, safeNext } from "@tableurdb/core";
import { buttonVariants, Loading, Skeleton, SkeletonText } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Menu } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFullScreen } from "../../lib/full-screen";
import { useGiveBack } from "../../lib/give-back";
import { JobsProvider } from "../../lib/jobs";
import { LargestFile } from "../../lib/largest-file";
import { navigationMode, useFoldedNavigation } from "../../lib/narrow-screen";
import { RealtimeProvider } from "../../lib/realtime";
import { mayRead, useSession } from "../../lib/session";
import { useSessionKept } from "../../lib/session-activity";
import { unsentWords } from "../../lib/unsent-words";
import { InstanceName } from "../brand/instance-mark";
import { CommandPalette } from "./command-palette";
import { ScreenActionsProvider } from "./screen-actions";
import { forgetPage } from "./forget-page";
import { LoadFailed } from "./load-failed";
import { PageInShell } from "./page-crashed";
import { AboutDialog } from "./about-dialog";
import { Notices } from "./notices";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { Sidebar } from "./sidebar";
import { notebookFrame } from "./notebook-page";

/** How long the first screen waits as a shape alone, before words say why. */
const SAID_SLOW_MS = 8_000;

export function AppShell({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Short of a wide screen the navigation folds away and opens over the page.
  const narrow = useFoldedNavigation();
  // Nor does it stand beside a page that was given the whole screen.
  const alone = useFullScreen();
  const folded = narrow || alone;
  const page = useLocation({ select: (location) => location.pathname });
  const [openedOn, setOpenedOn] = useState<string | null>(null);
  const navigation = navigationMode(folded, alone ? null : openedOn, page);
  const menuButton = useRef<HTMLButtonElement>(null);
  const pageMain = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    // Closing gives focus back to the button that opened it.
    if (wasOpen.current && navigation === "closed") menuButton.current?.focus();
    wasOpen.current = navigation === "open";
  }, [navigation]);
  // The page asked for, with its search, to come back to after sign-in.
  // The shell is still drawn while the router leaves for /login: there,
  // `here` is the sign-in page itself (`safeNext` makes it "/"), and a
  // second redirect would write that over the page asked for.
  const here = useLocation({ select: (location) => safeNext(location.href) });
  // Someone writing asks the server nothing: their session is kept while
  // they are at it, and what it ends under is theirs again once they are
  // back.
  const person = session.data?.id;
  useSessionKept(person !== undefined);
  const giveBack = useGiveBack();
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (person === undefined) return;
    wasSignedIn.current = true;
    for (const text of unsentWords.signedIn(person)) giveBack(text);
  }, [person, giveBack]);
  useEffect(() => {
    if (session.isSuccess && !session.data && !onSignIn(page)) {
      if (wasSignedIn.current) forgetPage(queryClient);
      wasSignedIn.current = false;
      void navigate({ to: "/login", search: { next: here }, replace: true });
    }
  }, [session.isSuccess, session.data, navigate, here, page, queryClient]);
  // The policy asks this account for a second factor before anything else
  // (ADR 0043): the account page is where it is set up, and leads from there
  // to the page asked for.
  const mustEnroll = Boolean(session.data) && !mayRead(session.data);
  const onSetup = useLocation({
    select: (location) =>
      location.pathname === "/settings" || location.pathname === "/welcome",
  });
  useEffect(() => {
    if (mustEnroll && !onSetup) {
      void navigate({ to: "/settings", search: { next: here }, replace: true });
    }
  }, [mustEnroll, onSetup, here, navigate]);
  if (!session.data) {
    if (session.isError) {
      return <LoadFailed fullScreen error={session.error} />;
    }
    return <ShellWaiting />;
  }
  return (
    <LargestFile value={session.data.largestFile}>
      <RealtimeProvider enabled={!mustEnroll}>
        <JobsProvider>
          <ScreenActionsProvider>
            <div className="flex h-screen overflow-hidden">
              {/* The keyboard's first stop: past the navigation, which holds
              every base and table, to the page. Drawn once it is reached. */}
              <a
                href="#page"
                className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2 focus-visible:z-menu focus-visible:rounded-md focus-visible:bg-card focus-visible:px-3 focus-visible:py-2 focus-visible:text-sm focus-visible:font-medium focus-visible:shadow-md focus-visible:outline-2 focus-visible:outline-ring"
                onClick={(event) => {
                  event.preventDefault();
                  pageMain.current?.focus();
                }}
              >
                {t`Skip to the content`}
              </a>
              <Sidebar
                user={session.data}
                mode={navigation}
                onClose={() => setOpenedOn(null)}
              />
              {navigation === "open" ? (
                <button
                  type="button"
                  aria-label={t`Close the navigation`}
                  className="fixed inset-0 z-panel bg-foreground/30"
                  onClick={() => setOpenedOn(null)}
                />
              ) : null}
              <div
                className="flex min-w-0 flex-1 flex-col overflow-hidden"
                inert={navigation === "open"}
              >
                {folded && !alone ? (
                  <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-2">
                    <button
                      ref={menuButton}
                      type="button"
                      className={buttonVariants({
                        size: "icon",
                        variant: "ghost",
                      })}
                      aria-label={t`Open the navigation`}
                      aria-expanded={navigation === "open"}
                      data-tour-anchor="nav-menu"
                      onClick={() => setOpenedOn(page)}
                    >
                      <Menu className="h-4 w-4" aria-hidden />
                    </button>
                    <span className="truncate text-sm font-semibold">
                      <InstanceName />
                    </span>
                  </div>
                ) : null}
                <Notices />
                <PageInShell value>
                  <main
                    ref={pageMain}
                    id="page"
                    tabIndex={-1}
                    className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
                  >
                    {children}
                  </main>
                </PageInShell>
              </div>
            </div>
            {mustEnroll ? null : <CommandPalette />}
            <ShortcutsDialog />
            <AboutDialog />
          </ScreenActionsProvider>
        </JobsProvider>
      </RealtimeProvider>
    </LargestFile>
  );
}

/**
 * The shell's shape while the session is read: the navigation's column,
 * folded away on a narrow screen as the shell folds it, and a page. A slow
 * server shows where things will be, not an empty screen; a quick one
 * shows nothing (`Loading`'s first moments).
 */
function ShellWaiting() {
  const { t } = useLingui();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SAID_SLOW_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <>
      <Loading className="flex h-screen overflow-hidden">
        <div className="hidden w-60 shrink-0 flex-col gap-3 border-r border-border px-3 py-3 md:flex">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-7 w-full" />
          <SkeletonText lines={5} className="mt-3" />
        </div>
        <div className={notebookFrame()}>
          <Skeleton className="h-8 w-56" />
          <SkeletonText lines={2} className="mt-2 max-w-xl" />
        </div>
      </Loading>
      <p
        role="status"
        className="fixed inset-x-0 top-1/2 px-6 text-center text-sm md:left-60"
      >
        {slow
          ? t`The server is slow to answer. This page opens as soon as it does.`
          : null}
      </p>
    </>
  );
}
