import {
  Button,
  type CalendarDate,
  DatePicker,
  Dialog,
  DialogContent,
  DialogFooter,
  getLocalTimeZone,
  Label,
  parseAbsolute,
  toCalendarDate,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { useNeeds } from "../../lib/form-needs";
import { intlLocale } from "../../lib/format";
import { useWhen } from "../../lib/i18n";
import { trpc } from "../../lib/trpc";
import { Refusal, useAction } from "../shell/dialogs";

/** Whose role on what, as the server is told (ADR 0146). */
export type RoleEndTarget = {
  scope: "base" | "table";
  scopeId: string;
} & ({ userId: string } | { groupId: string });

/** Sets a role's end where the role is given, in the base's settings. */
export function endWhereGiven(target: RoleEndTarget) {
  return (endsAt: string | null) =>
    trpc.catalog.setRoleEnd.mutate({ ...target, endsAt });
}

/**
 * Whose role it is, as its list names it: a person's or a group's (the
 * base's settings), a role on a base (an account's or a group's page in
 * Administration), a role of Administration by its name.
 */
export type RoleEndOf =
  { holder: string } | { base: string } | { role: string };

/** What the control and its dialog are called, for one role. */
function useRoleEndWords(of: RoleEndOf) {
  const { t } = useLingui();
  if ("holder" in of) {
    const name = of.holder;
    return {
      until: (day: string) => t`Until ${{ day }} for the role of ${{ name }}`,
      none: t`No end for the role of ${{ name }}`,
      title: t`When does the role of ${{ name }} end?`,
    };
  }
  if ("base" in of) {
    const base = of.base;
    return {
      until: (day: string) => t`Until ${{ day }} for the role on ${{ base }}`,
      none: t`No end for the role on ${{ base }}`,
      title: t`When does the role on ${{ base }} end?`,
    };
  }
  const role = of.role;
  return {
    until: (day: string) => t`Until ${{ day }} for the role ${{ role }}`,
    none: t`No end for the role ${{ role }}`,
    title: t`When does the role ${{ role }} end?`,
  };
}

/**
 * The last day a role gives: the day before the instant it stops giving
 * anything, in the reader's zone.
 */
export function lastDayOf(endsAt: string, zone: string): CalendarDate {
  return toCalendarDate(
    parseAbsolute(endsAt, zone).subtract({ milliseconds: 1 }),
  );
}

/** The instant a role stops giving: the start of the day after its last. */
export function endAfter(lastDay: CalendarDate, zone: string): string {
  return lastDay.add({ days: 1 }).toDate(zone).toISOString();
}

/**
 * When a role ends (ADR 0146, 0147): "No end", or the last day it gives,
 * set by whoever could give it. An owner's role does not end, nor an
 * administrator's: no control for either.
 */
export function RoleEnd(props: {
  /** Sends the instant the role stops giving, or null for no end. */
  save: (endsAt: string | null) => Promise<unknown>;
  endsAt: string | null;
  of: RoleEndOf;
  onChanged: () => Promise<unknown>;
}) {
  const { t, i18n } = useLingui();
  const words = useRoleEndWords(props.of);
  const when = useWhen();
  const zone = getLocalTimeZone();
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState<CalendarDate | null>(null);
  const { run, refusal } = useAction();
  const needs = useNeeds();
  const last = props.endsAt ? lastDayOf(props.endsAt, zone) : null;
  const shown = last ? when.day(last.toDate(zone)) : null;

  async function save(lastDay: CalendarDate | null) {
    const done = await run(async () => {
      await props.save(lastDay ? endAfter(lastDay, zone) : null);
      await props.onChanged();
    });
    if (done) setOpen(false);
  }

  return (
    <>
      <Button
        size="xs"
        variant="ghost"
        className="w-32 justify-start text-left font-normal text-muted-foreground"
        // Its name starts with what it shows, and says whose role it is.
        aria-label={shown ? words.until(shown) : words.none}
        onClick={() => {
          setDay(last);
          needs.clear();
          setOpen(true);
        }}
      >
        {shown ? t`Until ${{ day: shown }}` : t`No end`}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={words.title}
          description={t`It gives nothing from the day after the last one, and goes within the hour.`}
        >
          <div className="flex flex-col gap-1">
            <Label id="role-end-day">{t`Last day`}</Label>
            <DatePicker
              id="role-end-day-field"
              aria-labelledby="role-end-day"
              locale={intlLocale(i18n.locale)}
              className="w-56"
              isInvalid={needs.invalid("role-end-day-field")}
              value={day}
              onChange={(next) => {
                setDay(next ? toCalendarDate(next) : null);
                needs.clear();
              }}
            />
          </div>
          <Refusal text={needs.said ?? refusal} className="mt-3 mb-0" />
          <DialogFooter>
            {props.endsAt ? (
              <Button variant="ghost" onClick={() => void save(null)}>
                {t`No end`}
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t`Cancel`}
            </Button>
            <Button
              onClick={() => {
                const chosen = needs.met([
                  {
                    missing: day === null,
                    say: t`Choose the last day the role gives.`,
                    field: "role-end-day-field",
                  },
                ]);
                if (chosen) void save(day);
              }}
            >
              {t`Save`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * When a role ends, as text, where it is changed elsewhere (a group's
 * role on a person's page) or by someone else: nothing when it does not.
 */
export function RoleEndText({ endsAt }: { endsAt: string | null }) {
  const { t } = useLingui();
  const when = useWhen();
  if (!endsAt) return null;
  const zone = getLocalTimeZone();
  const day = when.day(lastDayOf(endsAt, zone).toDate(zone));
  return (
    <span className="text-xs text-muted-foreground">{t`Until ${{ day }}`}</span>
  );
}
