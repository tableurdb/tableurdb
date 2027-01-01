import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLingui } from "@lingui/react/macro";
import { trpc, useTRPC } from "../../lib/trpc";
import { useAct } from "../../lib/act";
import { ChannelChoices } from "./channel-choices";
import { RuledSection } from "../shell/notebook-page";

/**
 * Per-event channels and mutes for the signed-in person (ADR 0123).
 */
export function NotificationPreferences() {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const queryKey = api.notifications.preferences.queryKey();
  const preferences = useQuery(api.notifications.preferences.queryOptions());

  const { run } = useAct();

  const mutes = preferences.data?.mutes ?? [];

  return (
    <>
      <RuledSection
        title={t`Notifications`}
        description={t`Choose, for each kind of notice, where you want to hear it. Some security notices cannot leave email.`}
      >
        <ChannelChoices
          label={t`Notifications`}
          read={preferences}
          save={async (event, channels) => {
            await trpc.notifications.setPreference.mutate({ event, channels });
            await queryClient.invalidateQueries({ queryKey });
          }}
        />
      </RuledSection>
      {/* An unread list is no empty one: it waits for its read. */}
      {preferences.data ? (
        <RuledSection
          title={t`Muted places`}
          description={t`No mention, reply, assignment, or similar notice from these bases or tables. Account security notices still arrive.`}
        >
          {mutes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t`Nothing muted. A base's settings mute it, or one of its tables.`}
            </p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {mutes.map((mute) => (
                <li
                  key={mute.id}
                  className="flex items-center justify-between gap-2 py-2"
                >
                  <span>
                    {mute.tableName
                      ? `${mute.baseName ?? "—"} / ${mute.tableName}`
                      : (mute.baseName ?? "—")}
                  </span>
                  <button
                    type="button"
                    className="text-xs underline"
                    aria-label={t`Remove the mute on ${{
                      place: mute.tableName
                        ? `${mute.baseName ?? "—"} / ${mute.tableName}`
                        : (mute.baseName ?? "—"),
                    }}`}
                    onClick={() =>
                      void run(async () => {
                        await trpc.notifications.removeMute.mutate({
                          id: mute.id,
                        });
                        await queryClient.invalidateQueries({ queryKey });
                      })
                    }
                  >
                    {t`Remove`}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </RuledSection>
      ) : null}
    </>
  );
}
