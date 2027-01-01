import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLingui } from "@lingui/react/macro";
import { trpc, useTRPC } from "../../lib/trpc";
import { ChannelChoices } from "../settings/channel-choices";
import { RuledSection } from "../shell/notebook-page";

/**
 * Instance defaults for person notification preferences (ADR 0123).
 */
export function NotificationDefaultsSection() {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const queryKey = api.admin.notificationDefaults.get.queryKey();
  const defaults = useQuery(api.admin.notificationDefaults.get.queryOptions());
  return (
    <RuledSection
      title={t`Person notification defaults`}
      description={t`What each account inherits until they change their own preferences. Security notices keep immediate email.`}
      className="text-sm"
    >
      <ChannelChoices
        label={t`Person notification defaults`}
        read={defaults}
        save={async (event, channels) => {
          await trpc.admin.notificationDefaults.set.mutate({ event, channels });
          await queryClient.invalidateQueries({ queryKey });
        }}
      />
    </RuledSection>
  );
}
