import { QueryClientProvider } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AriaLocaleProvider, UiTextProvider } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { toast, Toaster } from "sonner";
import { useInstanceIdentity } from "../components/brand/instance-mark";
import { useInstanceTab } from "../lib/page-tab";
import { ErrorBoundary } from "../components/shell/error-boundary";
import { useErrorText } from "../lib/errors";
import { I18nProvider, useLocale } from "../lib/i18n";
import { ThemeProvider, useTheme } from "../lib/theme";
import { createClient, queryClient, TRPCProvider, useTRPC } from "../lib/trpc";
import { intlLocale } from "../lib/format";
import { keepNoticeFocus } from "../lib/notice-focus";
import { languageToTell, useKeepLanguage, useSession } from "../lib/session";
import { sayUncaughtRefusals } from "../lib/uncaught-refusals";
import { useWeekStart } from "../lib/week";

/** The days a week may start on, as React Aria names them. */
const FIRST_DAYS = { monday: "mon", sunday: "sun", saturday: "sat" } as const;

/**
 * The words the shared components say, in the person's language: ours,
 * and React Aria's own (a calendar's buttons, a list's name), which also
 * write dates and numbers as that language does.
 */
function UiTexts({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const weekStart = useWeekStart();
  return (
    <AriaLocaleProvider
      locale={intlLocale(locale)}
      firstDay={FIRST_DAYS[weekStart]}
    >
      <UiTextProvider
        close={t`Close`}
        loading={t`Loading`}
        discardAsk={t`Discard your changes?`}
        discard={t`Discard`}
        keepEditing={t`Keep editing`}
      >
        {children}
      </UiTextProvider>
    </AriaLocaleProvider>
  );
}

/** Applies the instance's default language until the person picks one. */
function InstanceLocale() {
  const api = useTRPC();
  const { adoptDefault } = useLocale();
  const instance = useQuery({
    ...api.auth.instance.queryOptions(),
    staleTime: 5 * 60_000,
  });
  const fallback = instance.data?.defaultLocale;
  useEffect(() => {
    if (fallback) adoptDefault(fallback);
  }, [fallback, adoptDefault]);
  return null;
}

/**
 * The language follows the account (ADR 0241): the page takes the one it
 * keeps once the session is known, and again when another browser changed
 * it. An account that keeps none is told the one shown; one not kept is
 * tried again next time, and said to nobody.
 */
function AccountLocale() {
  const { locale, settled, setLocale } = useLocale();
  const session = useSession().data;
  const kept = session?.locale;
  useEffect(() => {
    if (kept) setLocale(kept);
  }, [kept, setLocale]);
  const told = languageToTell(session, { locale, settled });
  const keep = useKeepLanguage();
  useEffect(() => {
    if (told) keep(told).catch(() => undefined);
  }, [told, keep]);
  return null;
}

/** The browser's tab carries the instance's name (ADR 0072). */
function InstanceTitle() {
  useInstanceTab(useInstanceIdentity().name);
  return null;
}

/**
 * A call to the server that failed where no code said so is said here,
 * once per sentence while it shows: a change sent from a button whose
 * refusal, or a connection lost, otherwise left the page as if nothing
 * had been asked.
 */
function UncaughtRefusals() {
  const errorText = useErrorText();
  useEffect(
    () =>
      sayUncaughtRefusals(window, (cause) => {
        const text = errorText(cause);
        toast.error(text, { id: text });
      }),
    [errorText],
  );
  return null;
}

/** Toasts in the app's theme, which may differ from the system's. */
function ThemedToaster() {
  const { theme } = useTheme();
  const { t } = useLingui();
  const notices = useRef<HTMLElement>(null);
  useEffect(
    () => (notices.current ? keepNoticeFocus(notices.current) : undefined),
    [],
  );
  return (
    <Toaster
      ref={notices}
      richColors
      closeButton
      position="bottom-right"
      theme={theme}
      // The library writes its own font on its list.
      style={{ fontFamily: "inherit" }}
      containerAriaLabel={t`Notifications`}
      toastOptions={{ closeButtonAriaLabel: t`Close the notice` }}
    />
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [trpcClient] = useState(() => createClient());
  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <ThemeProvider>
          <I18nProvider>
            <ErrorBoundary>
              <InstanceLocale />
              <AccountLocale />
              <InstanceTitle />
              <UncaughtRefusals />
              <UiTexts>{children}</UiTexts>
              <ThemedToaster />
            </ErrorBoundary>
          </I18nProvider>
        </ThemeProvider>
      </TRPCProvider>
    </QueryClientProvider>
  );
}
