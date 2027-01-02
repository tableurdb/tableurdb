import {
  Button,
  type CalendarDate,
  Checkbox,
  DatePicker,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
  getLocalTimeZone,
  Input,
  Label,
  ListPicker,
  Loading,
  SkeletonRows,
  SkeletonText,
  Spinner,
  toCalendarDate,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { unreadable } from "../../lib/failed-reads";
import { useNeeds } from "../../lib/form-needs";
import { useWhen } from "../../lib/i18n";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { endAfter, lastDayOf } from "../settings/role-end";
import { Refusal, useAction } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { BaseName, useBaseChoices, type BaseChoice } from "./base-choices";
import { RepeatChoice } from "./review-repeat";
import type { ReviewRepeat } from "@tableurdb/core";

type Review = RouterOutputs["admin"]["reviews"]["list"]["reviews"][number];

/** The most bases one review names; past them, every base is reviewed. */
const BASES_NAMED = 500;

/** A review's progress, in one line. */
export function useReviewProgress() {
  const { t } = useLingui();
  return (
    review: Pick<
      Review,
      "lines" | "toAnswer" | "kept" | "removed" | "closedAt"
    >,
  ) => {
    const { lines, toAnswer, kept, removed } = review;
    return [
      review.closedAt
        ? t`${plural(toAnswer, {
            one: "# role not reviewed",
            other: "# roles not reviewed",
          })}`
        : t`${plural(toAnswer, {
            one: "# role to answer",
            other: "# roles to answer",
          })}`,
      t`${plural(kept, { one: "# kept", other: "# kept" })}`,
      t`${plural(removed, { one: "# removed", other: "# removed" })}`,
      t`${plural(lines, { one: "of # role", other: "of # roles" })}`,
    ].join(" · ");
  };
}

/**
 * Reviews of who has access (ADR 0150): each one asks whoever could change
 * each role to keep it or remove it, and is kept with its answers.
 */
export function ReviewsTab() {
  const { t } = useLingui();
  const api = useTRPC();
  const when = useWhen();
  const progress = useReviewProgress();
  const reviews = useQuery(api.admin.reviews.list.queryOptions());
  const [starting, setStarting] = useState(false);
  if (unreadable(reviews)) {
    return <LoadFailed error={reviews.error} />;
  }
  if (!reviews.data)
    return (
      <Loading>
        <SkeletonRows />
      </Loading>
    );
  const zone = getLocalTimeZone();
  return (
    <div className="flex max-w-3xl flex-col gap-4 text-sm">
      <RuledSection
        title={t`Access reviews`}
        description={t`A review lists every role held when it starts. Whoever manages each base's members keeps each role or removes it, by the review's last day; you answer the roles of Administration, and any other. Closed, it is kept with who answered what and when, to export.`}
      >
        <div className="mb-3 flex justify-end">
          <Button size="sm" onClick={() => setStarting(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            {t`Start a review`}
          </Button>
        </div>
        {reviews.data.reviews.length === 0 ? (
          <p className="text-muted-foreground">{t`No review yet.`}</p>
        ) : (
          <ul className="divide-y divide-border rounded-sm border border-border">
            {reviews.data.reviews.map((review) => {
              const day = when.day(lastDayOf(review.dueAt, zone).toDate(zone));
              return (
                <li key={review.id} className="flex flex-col gap-0.5 px-3 py-2">
                  <Link
                    to="/admin/people/reviews/$reviewId"
                    params={{ reviewId: review.id }}
                    className="font-medium underline-offset-2 hover:underline"
                  >
                    {review.name}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {review.closedAt
                      ? t`Closed on ${{ day: when.day(review.closedAt) }}`
                      : t`Open until ${{ day }}`}
                    {" · "}
                    {progress(review)}
                    {review.startsAgainAt
                      ? ` · ${t`Starts again on ${{ again: when.day(review.startsAgainAt) }}`}`
                      : null}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </RuledSection>
      {starting ? (
        <StartReviewDialog onClose={() => setStarting(false)} />
      ) : null}
    </div>
  );
}

/** What a review covers, its name and its last day, before it starts. */
function StartReviewDialog({ onClose }: { onClose: () => void }) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const zone = getLocalTimeZone();
  const [name, setName] = useState("");
  const [day, setDay] = useState<CalendarDate | null>(null);
  const [every, setEvery] = useState(true);
  const [chosen, setChosen] = useState<BaseChoice[]>([]);
  const [administration, setAdministration] = useState(true);
  const [repeatMonths, setRepeatMonths] = useState<ReviewRepeat | null>(null);
  const [typed, setTyped] = useState("");
  const bases = useBaseChoices(typed, !every);
  const needs = useNeeds();
  const { run, refusal } = useAction();
  const [busy, setBusy] = useState(false);
  const toggle = (baseId: string) => {
    if (chosen.some((base) => base.id === baseId)) {
      setChosen((current) => current.filter((base) => base.id !== baseId));
      return;
    }
    const base = bases.found.find((row) => row.id === baseId);
    if (base && chosen.length < BASES_NAMED) {
      setChosen((current) => [...current, base]);
    }
  };

  async function start() {
    const ready = needs.met([
      {
        missing: !name.trim(),
        say: t`Name the review.`,
        field: "review-name",
      },
      {
        missing: day === null,
        say: t`Choose the review's last day.`,
        field: "review-day-field",
      },
      {
        missing: !every && chosen.length === 0,
        say: t`Choose the bases it covers, or every base.`,
        field: "review-bases",
      },
    ]);
    if (!ready || day === null) return;
    setBusy(true);
    await run(async () => {
      const started = await trpc.admin.reviews.start.mutate({
        name: name.trim(),
        dueAt: endAfter(day, zone),
        baseIds: every ? null : chosen.map((base) => base.id),
        administration,
        repeatMonths,
      });
      await queryClient.invalidateQueries({
        queryKey: api.admin.reviews.list.queryKey(),
      });
      onClose();
      void navigate({
        to: "/admin/people/reviews/$reviewId",
        params: { reviewId: started.id },
      });
    });
    setBusy(false);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t`Start a review`}
        description={t`It lists the roles held now in what it covers. Whoever has roles to answer is told now, and again three days before its last day.`}
      >
        {/* Looking for a base among them all is no choice made yet. */}
        <DialogDraft
          changed={
            day !== null ||
            chosen.length > 0 ||
            !administration ||
            repeatMonths !== null
          }
        />
        <div className="flex flex-col gap-3">
          <form
            id="start-review"
            noValidate
            className="flex flex-col gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              void start();
            }}
          >
            <Label htmlFor="review-name">{t`Name`}</Label>
            <Input
              id="review-name"
              maxLength={200}
              autoComplete="off"
              aria-invalid={needs.invalid("review-name")}
              placeholder={t`Fourth quarter`}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                needs.clear();
              }}
            />
          </form>
          <div className="flex flex-col gap-1">
            <Label id="review-day">{t`Last day`}</Label>
            <DatePicker
              id="review-day-field"
              aria-labelledby="review-day"
              className="w-56"
              isInvalid={needs.invalid("review-day-field")}
              value={day}
              onChange={(next) => {
                setDay(next ? toCalendarDate(next) : null);
                needs.clear();
              }}
            />
          </div>
          <fieldset id="review-bases" className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t`Bases`}</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="review-covers"
                checked={every}
                onChange={() => setEvery(true)}
              />
              {t`Every base`}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="review-covers"
                checked={!every}
                onChange={() => setEvery(false)}
              />
              {t`The bases chosen`}
            </label>
            {every ? null : (
              <>
                {chosen.length > 0 ? (
                  <ul className="flex flex-col gap-1.5">
                    {chosen.map((base) => (
                      <li key={base.id} className="flex items-center gap-2">
                        <span className="min-w-0 flex-1">
                          <BaseName
                            name={base.name}
                            owners={base.owners.join(", ")}
                          />
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t`Remove ${{ base: base.name }}`}
                          onClick={() => toggle(base.id)}
                        >
                          <X className="h-4 w-4" aria-hidden />
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="flex flex-col rounded-sm border border-border">
                  <ListPicker
                    label={t`Find a base`}
                    listLabel={t`Bases of the instance`}
                    inputValue={typed}
                    onInputChange={setTyped}
                    options={bases.options}
                    selectionMode="multiple"
                    selected={chosen.map((base) => base.id)}
                    onToggle={(baseId) => {
                      toggle(baseId);
                      needs.clear();
                    }}
                    className="max-h-48"
                    empty={
                      bases.loading ? (
                        <Loading>
                          <SkeletonText lines={2} />
                        </Loading>
                      ) : (
                        bases.empty
                      )
                    }
                  />
                </div>
              </>
            )}
          </fieldset>
          <label className="flex items-center gap-2">
            <Checkbox
              checked={administration}
              onChange={(event) => setAdministration(event.target.checked)}
            />
            {t`The roles of Administration too: support, auditors, account and source managers`}
          </label>
          <div className="flex flex-col gap-1">
            <Label htmlFor="review-repeat">{t`Starts again`}</Label>
            <RepeatChoice
              id="review-repeat"
              className="w-56"
              value={repeatMonths}
              onChange={setRepeatMonths}
            />
            {repeatMonths === null ? null : (
              <p className="text-xs text-muted-foreground">
                {t`By itself, that long after this one starts: the same name, the same bases, as many days to answer. This one is closed then, if it is still open.`}
              </p>
            )}
          </div>
        </div>
        <Refusal text={needs.said ?? refusal} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t`Cancel`}
          </Button>
          <Button type="submit" form="start-review" disabled={busy}>
            {busy ? <Spinner /> : null}
            {t`Start the review`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
