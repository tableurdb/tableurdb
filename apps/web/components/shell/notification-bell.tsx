import {
  Button,
  Checkbox,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  textLink,
} from "@tableurdb/ui";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { useEffect, useState } from "react";
import { useErrorText } from "../../lib/errors";
import { useChannel } from "../../lib/realtime";
import { mayRead, useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  NOTIFICATION_ICONS,
  noticeAbout,
  useDescribeNotification,
  useOpenNotification,
  type NotificationItem,
} from "./notification-items";
import { firstOfEarlier, latestPage } from "./notification-pages";
import { useWhen } from "../../lib/i18n";
import { LoadFailed } from "./load-failed";
import { sayAndReport } from "../../lib/act";

const OPEN_EVENT = "tdb:notifications";

/** Opens the notification list, from the home page's count of the rest. */
export function openNotifications() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** Unread count, list, and live updates on the user's own channel. */
export function NotificationBell() {
  const { t } = useLingui();
  const errorText = useErrorText();
  const when = useWhen();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const session = useSession();
  const describe = useDescribeNotification();
  const openNotification = useOpenNotification();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);
  const [unreadOnly, setUnreadOnly] = useState(false);
  // The latest first; each earlier page is asked for from where the one
  // before it ended.
  const list = useInfiniteQuery({
    ...api.notifications.list.infiniteQueryOptions(
      { limit: 30, unreadOnly },
      { getNextPageParam: (page) => page.next },
    ),
    enabled: mayRead(session.data),
    placeholderData: keepPreviousData,
  });
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.notifications.list.pathKey(),
    });
  /** What the list is read again from: its latest page. */
  const startAgain = () =>
    queryClient.setQueriesData(
      { queryKey: api.notifications.list.infiniteQueryKey() },
      latestPage,
    );
  useChannel(session.data?.id, {
    message: (message) => {
      if (message.type === "notification") void refresh();
    },
    resync: () => {
      void refresh();
    },
  });
  // Until the first read, the badge stays off: a missing count is not zero.
  const pages = list.data?.pages ?? [];
  const unread = pages[0]?.unread;
  const many = unread !== undefined && unread > 99;
  const shown = many ? "99+" : String(unread ?? "");
  const items = pages.flatMap((page) => page.notifications);
  const takesKeyboard = firstOfEarlier(pages);

  /** Opened or closed, the list is every notification, from the latest. */
  function show(opened: boolean) {
    setOpen(opened);
    setUnreadOnly(false);
    startAgain();
  }

  function openItem(item: NotificationItem) {
    show(false);
    openNotification(item);
  }

  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverTrigger>
        <Button
          size="icon"
          variant="ghost"
          className="relative shrink-0"
          // The name says the count the badge shows, as a word of its own
          // (WCAG 2.5.3, label in name): "(1" is not "1" to a reader.
          aria-label={
            unread !== undefined && unread > 0
              ? many
                ? t`Notifications, ${{ count: shown }} unread`
                : plural(unread, {
                    one: "Notifications, # unread",
                    other: "Notifications, # unread",
                  })
              : t`Notifications`
          }
        >
          <Bell className="h-4 w-4" aria-hidden />
          {unread !== undefined && unread > 0 ? (
            <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-primary px-1 text-micro leading-4 font-semibold text-primary-foreground">
              {shown}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border px-3 py-2">
          <span className="w-full text-sm font-semibold">{t`Notifications`}</span>
          <label className="flex min-h-6 items-center gap-2 text-xs">
            <Checkbox
              checked={unreadOnly}
              onChange={(event) => {
                setUnreadOnly(event.target.checked);
                startAgain();
              }}
            />
            {t`Unread only`}
          </label>
          {unread !== undefined && unread > 0 ? (
            <button
              type="button"
              className={textLink("text-xs")}
              onClick={async () => {
                try {
                  await trpc.notifications.markRead.mutate({});
                  void refresh();
                } catch (cause) {
                  sayAndReport(cause, errorText);
                }
              }}
            >
              {t`Mark all as read`}
            </button>
          ) : null}
        </div>
        <ul className="max-h-96 overflow-y-auto">
          {items.map((item) => {
            const Icon = NOTIFICATION_ICONS[item.kind];
            const about = noticeAbout(item);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  autoFocus={takesKeyboard.has(item.id)} // NOSONAR: it follows the button that asked for it
                  onClick={() => openItem(item)}
                  className={cn(
                    "flex w-full gap-2 px-3 py-2 text-left text-sm hover:bg-muted",
                    !item.read && "bg-accent/40",
                  )}
                >
                  <Icon
                    className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block">{describe(item)}</span>
                    {about ? (
                      <span className="block truncate font-medium">
                        {about}
                      </span>
                    ) : null}
                    <span className="text-xs text-muted-foreground">
                      {when.instant(item.createdAt)}
                    </span>
                  </span>
                  {!item.read ? (
                    <span
                      className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary"
                      aria-label={t`Unread`}
                    />
                  ) : null}
                </button>
              </li>
            );
          })}
          {list.isLoading ? (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              {t`Loading`}
            </li>
          ) : null}
          {list.isError && !list.data ? (
            <li className="px-3 py-4">
              <LoadFailed error={list.error} part />
            </li>
          ) : list.data && items.length === 0 ? (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              {unreadOnly ? t`No unread notifications` : t`No notifications`}
            </li>
          ) : null}
          {list.isFetchNextPageError ? (
            <li className="px-3 py-2">
              <LoadFailed error={list.error} part />
            </li>
          ) : null}
          {list.hasNextPage ? (
            <li className="px-3 py-2">
              <Button
                size="sm"
                variant="outline"
                className="w-full"
                // It keeps the keyboard while it waits: disabled, it lost it.
                aria-disabled={list.isFetchingNextPage || undefined}
                onClick={() => {
                  if (!list.isFetchingNextPage) void list.fetchNextPage();
                }}
              >
                {list.isFetchingNextPage ? t`Loading` : t`Show earlier`}
              </Button>
            </li>
          ) : null}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
