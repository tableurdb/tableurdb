import type {
  PersonChannel,
  PersonChannelsChange,
  PersonEvent,
} from "@tableurdb/core";
import { PERSON_CHANNELS } from "@tableurdb/core";
import { Checkbox, Loading, SkeletonRows, TableScroll } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { inTurn } from "../../lib/in-turn";
import { LoadFailed } from "../shell/load-failed";
import { usePersonEventLabels } from "./person-event-labels";
import { sayAndReport } from "../../lib/act";

type ChannelEvent = {
  id: PersonEvent;
  required: readonly PersonChannel[];
  channels: readonly PersonChannel[];
};

/**
 * By which channels each kind of notice is heard: a person's own choices,
 * and what the instance gives those who made none.
 */
export function ChannelChoices(props: {
  label: string;
  read: {
    data: { events: readonly ChannelEvent[] } | undefined;
    error: unknown;
  };
  /** Saves the channels chosen or left for an event, and reads them again. */
  save: (
    event: PersonEvent,
    channels: PersonChannelsChange,
  ) => Promise<unknown>;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const { events: labels, channels: channelLabel } = usePersonEventLabels();
  const [run] = useState(inTurn);

  async function choose(id: PersonEvent, channel: PersonChannel, on: boolean) {
    try {
      await run(() => props.save(id, { [channel]: on || null }));
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }

  if (!props.read.data) {
    return props.read.error ? (
      <LoadFailed error={props.read.error} part />
    ) : (
      <Loading>
        <SkeletonRows rows={4} columns={3} />
      </Loading>
    );
  }
  return (
    <TableScroll label={props.label}>
      <table className="w-full min-w-[36rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            <th className="py-2 pr-3 font-medium">{t`Event`}</th>
            {PERSON_CHANNELS.map((channel) => (
              <th key={channel} className="px-2 py-2 font-medium">
                {channelLabel[channel]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.read.data.events.map((event) => (
            <tr key={event.id} className="border-b border-border/60">
              <td className="py-2 pr-3 align-middle">
                {labels[event.id]}
                {event.required.length > 0 ? (
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {t`Required on email`}
                  </span>
                ) : null}
              </td>
              {PERSON_CHANNELS.map((channel) => (
                <td key={channel} className="px-2 py-2 align-middle">
                  <Checkbox
                    aria-label={`${labels[event.id]} — ${channelLabel[channel]}`}
                    checked={event.channels.includes(channel)}
                    disabled={event.required.includes(channel)}
                    onChange={(change) =>
                      void choose(event.id, channel, change.target.checked)
                    }
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}
