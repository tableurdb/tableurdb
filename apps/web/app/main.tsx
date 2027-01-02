import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { openForNext, openForOneself } from "../components/shell/forget-page";
import { activateLocale, initialLocale } from "../lib/i18n";
import { endEditsOnBack } from "../lib/edit-ends-on-back";
import { refuseStrayFiles } from "../lib/file-drop";
import { startFirstPage } from "../lib/first-page";
import { firstSessionRead, tableNamed } from "../lib/first-reads";
import { showLoadFailure } from "../lib/load-failure";
import { lostPieces } from "../lib/lost-pieces";
import { pagePerson } from "../lib/page-person";
import { watchPressAfterDrag } from "../lib/press-after-drag";
import { reportFailure, reportUncaught } from "../lib/report-failure";
import { followTranslation } from "../lib/translated-page";
import { queryClient, reads, trpc } from "../lib/trpc";
import { hasUnsentChanges } from "../lib/unsent-changes";
import { Providers } from "./providers";
import { appRoute, router } from "./router";
import "./globals.css";

// The press that follows a drag and drop reaches every control.
watchPressAfterDrag(window);
// What the app draws is seen where the browser translates the page.
followTranslation(window);
// What is being typed is kept when one goes back.
endEditsOnBack(router.history, document);
// A file let go beside what takes it does not take the page's place.
refuseStrayFiles(window);

// A piece of the app that fails to load: a tab opened before an update is
// reloaded once to get the new page, and one whose server is away keeps the
// app and waits for it (`LostPieces`). The failure is left to what is drawn
// in the piece's place, which says it.
window.addEventListener("beforeunload", (event) => {
  // A change the page would lose asks first, and the page may stay.
  if (hasUnsentChanges()) {
    event.preventDefault();
    return;
  }
  lostPieces.leaving();
});
window.addEventListener("vite:preloadError", (event) => {
  lostPieces.lost(event.payload);
});

// Somebody else may sign in from another tab: the page then opens for them.
pagePerson.follow(
  () => queryClient.getQueryData(reads.session.current.queryKey()),
  (anew) => (anew.own ? openForOneself(anew) : openForNext(queryClient)),
);

const root = document.getElementById("root");
if (!root) throw new Error("The page has no root element");

reportUncaught();

// The first render already speaks the person's language: its words are
// asked for first, and what the page needs after them beside them.
const words = activateLocale(initialLocale());
const [firstRoutes, firstParams] = router.getMatchedRoutes(
  window.location.pathname,
);
startFirstPage({
  routes: firstRoutes,
  sessionRoute: appRoute,
  code: (route) => router.loadRouteChunk(route),
  instance: () => queryClient.query(reads.auth.instance.queryOptions()),
  session: () =>
    queryClient.query(
      firstSessionRead({
        api: reads,
        cache: queryClient,
        ask: (input) => trpc.firstPage.read.query(input),
        again: () => trpc.session.current.query(),
        tableId: tableNamed(firstParams),
      }),
    ),
  // The reads leave together with the page's next task.
  onceSent: (run) => setTimeout(run, 0),
});

// Without its words there is nothing to draw: say so, rather than leave
// a blank page.
try {
  await words;
} catch (error) {
  showLoadFailure(root, initialLocale());
  void lostPieces.fateOf(error)?.then((fate) => {
    if (fate === "wait")
      return lostPieces.reloadOnceBack(new AbortController().signal);
  });
  reportFailure("error", error);
  throw error;
}

createRoot(root).render(
  <StrictMode>
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  </StrictMode>,
);
