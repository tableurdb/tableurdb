import type { ImportFileAction } from "@tableurdb/core";
import {
  Button,
  Label,
  Select,
  Spinner,
  getLocalTimeZone,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { trpc } from "../../lib/trpc";
import { Refusal, useRefusal } from "../shell/dialogs";
import {
  followedAutomation,
  followKey,
  type Every,
} from "./follow-address-model";

/**
 * Offered once a file read from an address is in: an automation that reads
 * it again and brings the table up to date (ADR 0227).
 */
export function FollowAddress(props: {
  tableId: string;
  address: { url: string; sheet?: string };
  fields: ImportFileAction["fields"];
  /** The file's column its rows are found by, when it is known. */
  header: string | undefined;
  /** How the person said the file is read. */
  reading: Pick<
    ImportFileAction,
    "addOptions" | "decimalMark" | "dayOrder" | "locale" | "stripTextGuard"
  >;
}) {
  const { t } = useLingui();
  const id = useId();
  const refusal = useRefusal();
  const [key, setKey] = useState(() => followKey(props.fields, props.header));
  const [every, setEvery] = useState<Every>("day");
  const [gone, setGone] = useState<"stay" | "trash">("stay");
  const [busy, setBusy] = useState(false);
  const [followed, setFollowed] = useState(false);
  // Asked again, its answer lost, it is the same automation.
  const [automationId] = useState(() => crypto.randomUUID());
  if (props.fields.length === 0) return null;

  async function follow() {
    refusal.clear();
    setBusy(true);
    try {
      await trpc.automations.create.mutate({
        id: automationId,
        tableId: props.tableId,
        ...followedAutomation({
          name: (host) => t`Follow ${{ host }}`,
          address: props.address,
          fields: props.fields,
          key,
          reading: props.reading,
          gone,
          every,
          now: new Date(),
          timeZone: getLocalTimeZone(),
        }),
      });
      setFollowed(true);
    } catch (cause) {
      refusal.say(cause);
    }
    setBusy(false);
  }

  if (followed) {
    return (
      <p role="status">
        {t`The table now follows this address. Its automations show each reading, and let you change or stop it.`}
      </p>
    );
  }
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-sm border border-border p-3"
    >
      <h3 id={`${id}-title`} className="font-medium">
        {t`Keep the table up to date with this address`}
      </h3>
      <p className="text-xs text-muted-foreground">
        {t`The file is read again on its own. A row found by its key is updated, another is added.`}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-key`}>{t`Find each row by`}</Label>
          <Select
            id={`${id}-key`}
            className="w-56"
            value={key}
            onChange={(event) => setKey(event.target.value)}
          >
            <option value="">{t`Choose a column`}</option>
            {props.fields.map((field) => (
              <option key={field.column} value={field.column}>
                {field.header}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-every`}>{t`Frequency`}</Label>
          <Select
            id={`${id}-every`}
            className="w-40"
            value={every}
            onChange={(event) => setEvery(event.target.value as Every)}
          >
            <option value="hour">{t`Every hour`}</option>
            <option value="day">{t`Every day`}</option>
            <option value="week">{t`Every week`}</option>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-gone`}>{t`Rows gone from the file`}</Label>
          <Select
            id={`${id}-gone`}
            className="w-48"
            value={gone}
            onChange={(event) =>
              setGone(event.target.value as "stay" | "trash")
            }
          >
            <option value="stay">{t`Stay in the table`}</option>
            <option value="trash">{t`Go to the trash`}</option>
          </Select>
        </div>
        <Button
          variant="outline"
          disabled={busy || key === ""}
          onClick={() => void follow()}
        >
          {busy ? <Spinner /> : null}
          {t`Follow this address`}
        </Button>
      </div>
      <Refusal text={refusal.text} />
    </section>
  );
}
