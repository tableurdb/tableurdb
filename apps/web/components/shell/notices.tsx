import { Button, cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronUp,
  CloudOff,
  Megaphone,
  UserRoundCog,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { useWhen } from "../../lib/i18n";
import { useChangeIdentity } from "../../lib/identity";
import { useConnectionDown, useReconnect } from "../../lib/realtime";
import { useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import {
  announcementShown,
  DISMISSED_KEY,
  orderNotices,
  type NoticeKind,
} from "./notices-model";

type Notice = {
  kind: NoticeKind;
  icon: LucideIcon;
  text: string;
  action?: ReactNode;
};

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

/**
 * The one place the app speaks to everyone in it (ADR 0042, 0049, 0091):
 * acting as someone, maintenance, a lost connection, the instance's
 * announcement, in that order. One line of 36 px shows the first; "+ n"
 * opens the others, and a line cut short opens whole the same way. The
 * announcement is dismissed in this browser until its text changes.
 */
export function Notices() {
  const { t } = useLingui();
  const session = useSession();
  const changeIdentity = useChangeIdentity();
  const api = useTRPC();
  const instance = useQuery({
    ...api.auth.instance.queryOptions(),
    refetchInterval: 60_000,
  });
  const down = useConnectionDown();
  const reconnect = useReconnect();
  const when = useWhen();
  const [stopping, setStopping] = useState(false);
  const [dismissed, setDismissed] = useState(readDismissed);
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  // The first line says when it is cut short, as its width or text changes.
  const measure = useCallback((element: HTMLParagraphElement | null) => {
    if (!element) return;
    const check = () =>
      setClipped(element.scrollWidth > element.clientWidth + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const notices: Notice[] = [];
  const acting = session.data?.actingAs;
  if (acting) {
    const until = when.clock(acting.until);
    notices.push({
      kind: "acting",
      icon: UserRoundCog,
      text: t`You are acting as ${acting.displayName} until ${until}.`,
      action: (
        <Button
          size="xs"
          variant="outline"
          disabled={stopping}
          onClick={() => {
            setStopping(true);
            void changeIdentity(() => trpc.admin.stopActing.mutate()).finally(
              () => setStopping(false),
            );
          }}
        >
          {t`Stop`}
        </Button>
      ),
    });
  }
  if (instance.data?.maintenance) {
    notices.push({
      kind: "maintenance",
      icon: Wrench,
      text: t`Maintenance is on: only administrators can sign in.`,
    });
  }
  if (down) {
    notices.push({
      kind: "connection",
      icon: CloudOff,
      text: t`Connection lost: changes made by others will show once it is back.`,
      action: (
        <Button size="xs" variant="outline" onClick={reconnect}>
          {t`Reconnect now`}
        </Button>
      ),
    });
  }
  const banner = instance.data?.banner;
  if (announcementShown(banner, dismissed)) {
    notices.push({
      kind: "announcement",
      icon: Megaphone,
      text: banner,
      action: (
        <Button
          size="xs"
          variant="ghost"
          aria-label={t`Dismiss the announcement`}
          onClick={() => {
            try {
              window.localStorage.setItem(DISMISSED_KEY, banner);
            } catch {
              // Storage can be blocked: it stays away on this page only.
            }
            setDismissed(banner);
          }}
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </Button>
      ),
    });
  }

  const ordered = orderNotices(notices);
  const [first] = ordered;
  if (!first) return null;
  const more = ordered.length - 1;
  const shown = open ? ordered : [first];
  const toggle =
    more > 0 || clipped || open ? (
      <Button
        size="xs"
        variant="ghost"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {more > 0 && !open ? <span>+ {more}</span> : null}
        {open ? (
          <ChevronUp className="h-3.5 w-3.5" aria-hidden />
        ) : (
          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
        )}
        <span className="sr-only">
          {open ? t`Show one line` : t`Show every notice`}
        </span>
      </Button>
    ) : null;
  return (
    <div
      role="status"
      aria-label={t`Notices`}
      className="shrink-0 border-b border-border text-sm"
    >
      {shown.map((notice, index) => {
        const Icon = notice.icon;
        return (
          <div
            key={notice.kind}
            className={cn(
              "flex items-center gap-2 px-4",
              open ? "min-h-9 py-1.5" : "h-9",
              notice.kind === "announcement"
                ? "bg-muted"
                : "bg-warning-surface",
              index > 0 && "border-t border-border",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            <p
              key={`${notice.kind}:${notice.text}`}
              ref={index === 0 && !open ? measure : undefined}
              className={cn(
                "min-w-0 flex-1",
                open ? "whitespace-pre-line" : "truncate",
              )}
            >
              {notice.text}
            </p>
            {notice.action}
            {index === 0 ? toggle : null}
          </div>
        );
      })}
    </div>
  );
}
