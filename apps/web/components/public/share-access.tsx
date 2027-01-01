import { Button, Input, Label, Spinner, textLink } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Lock, UserRound } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { refusedAs, useErrorText } from "../../lib/errors";
import { useTRPC } from "../../lib/trpc";
import { LoadFailed } from "../shell/load-failed";

type ProofStorage = Pick<Storage, "getItem" | "setItem">;

function tabStorage(): ProofStorage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** The key a link's proof is kept under for the tab. */
export function shareProofKey(token: string): string {
  return `tableurdb_share_${token.slice(0, 12)}`;
}

/** The proof that a link's password was given, kept for the tab. */
export function readProof(
  key: string,
  storage: ProofStorage | undefined = tabStorage(),
): string | undefined {
  try {
    return storage?.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Keeps a proof for the tab; blocked storage keeps it for this page only. */
export function keepProof(
  key: string,
  access: string,
  storage: ProofStorage | undefined = tabStorage(),
): void {
  try {
    storage?.setItem(key, access);
  } catch {
    // The access proof then lasts for this page only.
  }
}

export type OpenedShare<T extends { locked: boolean }> = {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  data: T | null | undefined;
  /** Asks for the link again, with what was given to open it. */
  refetch: () => Promise<unknown>;
};

export type ShareOpening<T> =
  | { step: "loading" }
  | { step: "failed"; error: unknown }
  | { step: "unknown" }
  | { step: "signed_out" }
  | { step: "locked"; data: T }
  | { step: "open"; data: T };

/**
 * A link that could not be read is not a link that does not exist, and one
 * open stays so while the server does not answer: only
 * the server says that one, or that the address holds no link at all (one
 * cut short when it was copied), which trying again would not change.
 */
export function openingOf<T extends { locked: boolean }>(
  opened: Omit<OpenedShare<T>, "refetch">,
): ShareOpening<T> {
  if (opened.isLoading) return { step: "loading" };
  if (opened.isError && refusedAs(opened.error, "share_signed_out")) {
    return { step: "signed_out" };
  }
  const unread =
    opened.isError &&
    !refusedAs(opened.error, "unknown_share", "invalid_input");
  if (unread && !opened.data) return { step: "failed", error: opened.error };
  if ((opened.isError && !unread) || !opened.data) return { step: "unknown" };
  if (opened.data.locked) return { step: "locked", data: opened.data };
  return { step: "open", data: opened.data };
}

type Unlocked = { locked: boolean; access: string | null };

/** Why a password did not open its link. */
export type Unopened = { why: "wrong" } | { why: "refused"; error: unknown };

/**
 * Gives a link's password. A wrong one is told apart from one the server
 * did not judge (the link locked after too many guesses, the network gone):
 * said wrong, a right password would be looked for elsewhere.
 */
export async function tryPassword(
  ask: () => Promise<Unlocked>,
): Promise<{ why: "opened"; access: string | undefined } | Unopened> {
  try {
    const { locked, access } = await ask();
    if (locked) return { why: "wrong" };
    return { why: "opened", access: access ?? undefined };
  } catch (error) {
    return { why: "refused", error };
  }
}

const afterRefusal = (query: { state: { status: string } }) =>
  query.state.status === "error";

/**
 * How a link's page asks for it: once, and again after a refusal, when its
 * window is come back to, as by someone who signed in beside it, or once the
 * network is back. Opened, it is not asked again by itself: a form that filled
 * up meanwhile would take the place of the answer being written on it, or of
 * the thanks for the last one it took.
 */
export const ASK_LINK = {
  retry: false,
  refetchOnWindowFocus: afterRefusal,
  refetchOnReconnect: afterRefusal,
} as const;

export function useShareAccess(token: string) {
  // An access proof outlives a reload of the tab, not the tab itself.
  const proofKey = shareProofKey(token);
  const [granted, setGranted] = useState(() => readProof(proofKey));
  const [password, setPassword] = useState("");
  const [unopened, setUnopened] = useState<Unopened | null>(null);
  const [checking, setChecking] = useState(false);

  // A link without a password hands out its proof on the first read.
  const accessOf = (handed: string | null | undefined) =>
    granted ?? handed ?? undefined;

  return {
    proofKey,
    granted,
    password,
    setPassword,
    unopened,
    checking,
    accessOf,
    async unlock(ask: (password: string) => Promise<Unlocked>) {
      setChecking(true);
      const answer = await tryPassword(() => ask(password));
      if (answer.why === "opened") {
        setUnopened(null);
        setGranted(answer.access);
      } else {
        setUnopened(answer);
      }
      setChecking(false);
    },
  };
}

/** What the server answers to a page whose link no longer opens as it did. */
export const shutSince = (cause: unknown): boolean =>
  refusedAs(cause, "share_password_asked", "share_signed_out");

/**
 * A link whose password was set or changed while its page was open, or whose
 * reader signed out: whatever the page reads next is refused, and the link is
 * asked for again, which shows what it takes to go on.
 */
function useShutSince(open: boolean, again: () => Promise<unknown>) {
  const client = useQueryClient();
  const asked = useEffectEvent(() => {
    // The link's own refusal is shown for what it is, and asks no more.
    if (open) void again();
  });
  useEffect(
    () =>
      client.getQueryCache().subscribe((event) => {
        if (
          event.type === "updated" &&
          event.action.type === "error" &&
          shutSince(event.action.error)
        ) {
          asked();
        }
      }),
    [client],
  );
}

function useKeptProof(proofKey: string, access: string | undefined) {
  useEffect(() => {
    if (!access) return;
    keepProof(proofKey, access);
  }, [access, proofKey]);
}

export function ShareOpened<
  T extends { locked: boolean; access?: string | null },
>(props: {
  opened: OpenedShare<T>;
  share: ReturnType<typeof useShareAccess>;
  unlock: () => Promise<unknown>;
  children: (
    data: Extract<T, { locked: false }>,
    access: string | undefined,
  ) => ReactNode;
}) {
  const { t } = useLingui();
  const opening = openingOf(props.opened);
  const access = props.share.accessOf(props.opened.data?.access);
  useKeptProof(props.share.proofKey, access);
  useShutSince(opening.step === "open", props.opened.refetch);

  if (opening.step === "loading") {
    return (
      <div className="flex h-screen items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (opening.step === "failed") {
    return <LoadFailed fullScreen error={opening.error} />;
  }
  if (opening.step === "unknown") {
    return (
      <main className="flex h-screen flex-col items-center justify-center gap-3 p-10 text-center">
        <p role="status" className="text-muted-foreground">
          {t`This link does not exist, has expired, or was revoked.`}
        </p>
        <Link className={textLink("text-sm")} to="/login">
          {t`Sign in`}
        </Link>
      </main>
    );
  }
  if (opening.step === "signed_out") return <ShareSignedOut />;
  if (opening.step === "locked") {
    return (
      <ShareLocked
        password={props.share.password}
        onPassword={props.share.setPassword}
        unopened={props.share.unopened}
        checking={props.share.checking}
        onSubmit={() => void props.unlock()}
      />
    );
  }
  return props.children(opening.data as Extract<T, { locked: false }>, access);
}

/**
 * A link kept to signed-in people, opened by nobody signed in. They come back
 * to it as it was given, what fills its form included. Shown in a frame, it
 * opens the sign-in pages beside the site, which no frame may hold.
 */
function ShareSignedOut() {
  const { t } = useLingui();
  const api = useTRPC();
  const client = useQueryClient();
  // The server has just said it: a session the page still remembers would
  // send them back here from the sign-in page.
  useEffect(() => {
    client.setQueryData(api.session.current.queryKey(), null);
  }, [client, api]);
  const framed = window.self !== window.top;
  return (
    <main className="flex h-screen items-center justify-center p-6">
      <div className="flex w-full max-w-sm flex-col gap-3 rounded-sm border border-border bg-card p-6">
        <UserRound className="h-6 w-6 text-primary" aria-hidden />
        <p role="status" className="text-sm">
          {t`This link is for people signed in to this instance.`}
        </p>
        <Button asChild>
          <Link
            to="/login"
            search={{ next: window.location.pathname + window.location.search }}
            target={framed ? "_blank" : undefined}
          >
            {t`Sign in`}
          </Link>
        </Button>
        {framed ? (
          <p className="text-xs text-muted-foreground">
            {t`Once signed in, come back here.`}
          </p>
        ) : null}
      </div>
    </main>
  );
}

/** A link's password asked, before anything it shows. */
function ShareLocked(props: {
  password: string;
  onPassword: (password: string) => void;
  unopened: Unopened | null;
  checking: boolean;
  onSubmit: () => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  return (
    <main className="flex h-screen items-center justify-center p-6">
      <form
        className="flex w-full max-w-sm flex-col gap-3 rounded-sm border border-border bg-card p-6"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSubmit();
        }}
      >
        <Lock className="h-6 w-6 text-primary" aria-hidden />
        <Label htmlFor="share-password">
          {t`This link is password protected.`}
        </Label>
        <Input
          id="share-password"
          type="password"
          autoFocus
          value={props.password}
          onChange={(event) => props.onPassword(event.target.value)}
        />
        {props.unopened ? (
          <p role="alert" className="text-sm text-danger">
            {props.unopened.why === "wrong"
              ? t`Wrong password`
              : errorText(props.unopened.error)}
          </p>
        ) : null}
        <Button type="submit" disabled={props.checking || !props.password}>
          {t`Open`}
        </Button>
      </form>
    </main>
  );
}
