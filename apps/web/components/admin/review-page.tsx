import {
  Button,
  getLocalTimeZone,
  Label,
  Loading,
  SkeletonRows,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Lock } from "lucide-react";
import { useState } from "react";
import { datedName, downloadCsv } from "../../lib/download";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { useWhen } from "../../lib/i18n";
import { trpc, useTRPC } from "../../lib/trpc";
import {
  type AllReviewShow,
  answerInput,
  LinePager,
  ReviewLines,
  sendAnswer,
  ShowChoice,
  useLinePages,
} from "../reviews/review-lines";
import { lastDayOf } from "../settings/role-end";
import { ConfirmDialog } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { useEntityTab } from "./entity-tab";
import { useReviewProgress } from "./reviews-tab";
import { RepeatChoice } from "./review-repeat";
import { Link } from "@tanstack/react-router";
import { BackLink } from "../shell/back-link";
import { sayAndReport } from "../../lib/act";

/**
 * One review in Administration (ADR 0150): where it stands, every line,
 * any of them answered here with the proof, closed, and taken out as CSV.
 */
export function ReviewAdminPage({ reviewId }: { reviewId: string }) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const when = useWhen();
  const errorText = useErrorText();
  const progress = useReviewProgress();
  const [show, setShow] = useState<AllReviewShow>("to_answer");
  const pages = useLinePages();
  const [closing, setClosing] = useState(false);
  const review = useQuery(api.admin.reviews.get.queryOptions({ reviewId }));
  useEntityTab(review.data?.name);
  const lines = useQuery({
    ...api.admin.reviews.lines.queryOptions({
      reviewId,
      show,
      after: pages.after,
      limit: 100,
    }),
    placeholderData: (previous) => previous,
  });
  if (unreadable(review)) {
    return <LoadFailed error={review.error} />;
  }
  if (!review.data)
    return (
      <Loading>
        <SkeletonRows />
      </Loading>
    );
  const data = review.data;
  const zone = getLocalTimeZone();
  const lastDay = when.day(lastDayOf(data.dueAt, zone).toDate(zone));
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.admin.reviews.get.queryKey({ reviewId }),
      }),
      queryClient.invalidateQueries({
        queryKey: api.admin.reviews.lines.queryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: api.admin.reviews.list.queryKey(),
      }),
    ]);
  return (
    <div className="flex max-w-4xl flex-col gap-4 text-sm">
      <BackLink to="/admin/people/reviews">{t`Access reviews`}</BackLink>
      <RuledSection
        title={data.name}
        description={
          data.closedAt
            ? data.closedBy === null && data.repeatedAs !== null
              ? t`Closed on ${{ day: when.day(data.closedAt) }}, when it started again. Nothing is answered after.`
              : t`Closed on ${{ day: when.day(data.closedAt) }} by ${{ by: data.closedBy ?? "—" }}. Nothing is answered after.`
            : data.startedBy === null && data.repeatOf !== null
              ? t`Open until ${{ day: lastDay }}. Started on ${{ started: when.day(data.startedAt) }}, by itself.`
              : t`Open until ${{ day: lastDay }}. Started on ${{ started: when.day(data.startedAt) }} by ${{ by: data.startedBy ?? "—" }}.`
        }
      >
        <p>{progress(data)}</p>
        {data.administratorsAlone === 0 ? null : (
          <p>
            {plural(data.administratorsAlone, {
              one: "# of the roles left waits for an administrator: nobody who manages members there may answer it.",
              other:
                "# of the roles left wait for an administrator: nobody who manages members there may answer them.",
            })}
          </p>
        )}
        {data.repeatOf === null && data.repeatedAs === null ? null : (
          <p className="flex flex-wrap gap-x-4 gap-y-1">
            {data.repeatOf === null ? null : (
              <Link
                to="/admin/people/reviews/$reviewId"
                params={{ reviewId: data.repeatOf }}
                className="underline underline-offset-2"
              >
                {t`The review before`}
              </Link>
            )}
            {data.repeatedAs === null ? null : (
              <Link
                to="/admin/people/reviews/$reviewId"
                params={{ reviewId: data.repeatedAs }}
                className="underline underline-offset-2"
              >
                {t`The review that started again from it`}
              </Link>
            )}
          </p>
        )}
        {data.repeatedAs === null ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="review-repeat">{t`Starts again`}</Label>
            <RepeatChoice
              id="review-repeat"
              className="w-56"
              value={data.repeatMonths}
              onChange={(months) =>
                void trpc.admin.reviews.repeat
                  .mutate({ reviewId, repeatMonths: months })
                  .then(refresh, (cause: unknown) =>
                    sayAndReport(cause, errorText),
                  )
              }
            />
            {data.startsAgainAt === null ? null : (
              <p className="text-xs text-muted-foreground">
                {t`On ${{ again: when.day(data.startsAgainAt) }}, by itself: the same name, the same bases, as many days to answer. This one is closed then, if it is still open.`}
              </p>
            )}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            reads
            size="sm"
            variant="outline"
            onClick={() =>
              void (async () => {
                try {
                  const file = await trpc.admin.reviews.export.mutate({
                    reviewId,
                  });
                  downloadCsv(
                    datedName("tableurdb-access-review", "csv"),
                    file.csv,
                  );
                } catch (cause) {
                  sayAndReport(cause, errorText);
                }
              })()
            }
          >
            <Download className="h-4 w-4" aria-hidden />
            {t`Export the review`}
          </Button>
          {data.closedAt ? null : (
            <Button size="sm" variant="ghost" onClick={() => setClosing(true)}>
              <Lock className="h-4 w-4" aria-hidden />
              {t`Close the review`}
            </Button>
          )}
        </div>
      </RuledSection>
      <section aria-label={t`Roles reviewed`} className="flex flex-col gap-3">
        <ShowChoice
          show={show}
          onShow={(next) => {
            setShow(next);
            pages.reset();
          }}
          between={
            data.closedAt === null
              ? { value: "administrators", label: t`Administrators only` }
              : undefined
          }
        />
        {unreadable(lines) ? (
          <LoadFailed error={lines.error} />
        ) : lines.data ? (
          <>
            <ReviewLines
              lines={lines.data.lines}
              answering={data.closedAt === null}
              empty={
                show === "to_answer" || show === "administrators"
                  ? t`Nothing left to answer.`
                  : t`No role here.`
              }
              onAnswer={async (line, answer, note) => {
                await sendAnswer(
                  () =>
                    trpc.admin.reviews.answer.mutate(
                      answerInput(line, answer, note),
                    ),
                  answer,
                  (cause) => sayAndReport(cause, errorText),
                );
                await refresh();
              }}
            />
            <LinePager pages={pages} next={lines.data.next} />
          </>
        ) : (
          <Loading>
            <SkeletonRows />
          </Loading>
        )}
      </section>
      <ConfirmDialog
        open={closing}
        onOpenChange={setClosing}
        title={t`Close the review ${{ name: data.name }}?`}
        description={t`Nothing is answered after. A role nobody answered stays as it is, and the review says it was not reviewed.`}
        confirmLabel={t`Close the review`}
        onConfirm={async () => {
          await trpc.admin.reviews.close.mutate({ reviewId });
          await refresh();
        }}
      />
    </div>
  );
}
