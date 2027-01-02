import { ownValue } from "@tableurdb/core";
import {
  Avatar,
  Button,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
  Label,
  Loading,
  SkeletonText,
  Spinner,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type SubmitEvent } from "react";
import { useAct } from "../../lib/act";
import { cellDisplay, formatInstant } from "../../lib/format";
import { useBegunForm, useKeptForm } from "../../lib/kept-form";
import { useSession } from "../../lib/session";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import { PromptDialog } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { answersHolding } from "../table/new-row-fields";
import { valuesSeen } from "../table/row-writes";
import { useTable } from "../table/table-context";
import type { ReasonAnswer } from "../table/use-reason";
import { AnswerFields } from "../views/answer-fields";
import { valuesChanged } from "../views/form-answers";
import { type Answers, useAnswers } from "../views/use-answers";
import {
  mayPropose,
  proposalAnswer,
  proposalFields,
} from "./row-proposal-model";

export type Proposal = RouterOutputs["rows"]["proposals"]["proposals"][number];

/** A proposal as its session ended under it. */
type BegunProposal = ReturnType<Answers["answered"]> & { note: string };

const proposalForm = (rowId: string) => `proposal:${rowId}`;

/** Whether the session ended under a change being proposed to this row. */
export function useBegunProposal(rowId: string | undefined): boolean {
  return useBegunForm(proposalForm(rowId ?? "")) !== undefined;
}

/** Whoever may propose a change to rows of this table (ADR 0237). */
export function useMayPropose(): boolean {
  const { table, role } = useTable();
  return mayPropose(role, table);
}

/** Reads again what a proposal made or answered changes on the page. */
function useProposalsRead(tableId: string) {
  const api = useTRPC();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.rows.proposals.queryKey({ tableId }),
      }),
      // How many wait, said on the panel's tab.
      queryClient.invalidateQueries({
        queryKey: api.rows.proposalCounts.pathKey(),
      }),
    ]);
}

/**
 * The form of a proposal: the row's fields as they are, to change. Only
 * what its reader changed is sent, with a word on why.
 */
export function ProposeDialog(props: {
  row: RowItem;
  onClose: () => void;
  /** Once it is made: the panel shows it waiting. */
  onProposed?: () => void;
}) {
  const { t } = useLingui();
  const { table, people, peopleFailed, locale } = useTable();
  const readAgain = useProposalsRead(table.id);
  const fields = proposalFields(table.columns, props.row);
  const asked = fields.map((column) => ({
    column,
    label: column.label,
    required: false,
  }));
  const opens = answersHolding(fields, props.row, locale);
  const begun = useBegunForm(proposalForm(props.row.id)) as
    BegunProposal | undefined;
  const answers = useAnswers({ given: {}, opens, locale, ...begun });
  const [note, setNote] = useState(begun?.note ?? "");
  const changed = answers.changed || note.trim() !== "";
  useKeptForm(
    proposalForm(props.row.id),
    changed ? { ...answers.answered(), note } : undefined,
  );
  const [nothing, setNothing] = useState(false);
  const { busy, run } = useAct(readAgain);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const written = answers.read(asked);
    if (!written) return;
    const values = valuesChanged(fields, opens, answers.values, written);
    if (Object.keys(values).length === 0) {
      setNothing(true);
      return;
    }
    const sent = await run(() =>
      trpc.rows.propose.mutate({
        tableId: table.id,
        rowId: props.row.id,
        values: values as Record<string, string>,
        ...(note.trim() ? { note } : {}),
      }),
    );
    if (!sent) return;
    props.onClose();
    props.onProposed?.();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        fullOnPhone
        title={t`Propose a change`}
        description={t`Change the fields as they should be. Nothing is written in the row until someone who may edit it accepts.`}
      >
        <DialogDraft changed={changed} />
        <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
          <AnswerFields
            asked={asked}
            answers={{
              ...answers,
              answer: (name, value) => {
                setNothing(false);
                answers.answer(name, value);
              },
            }}
            people={people}
            peopleFailed={peopleFailed}
            send={() => Promise.reject(new Error("no file in a proposal"))}
          />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="proposal-note">{t`Why (optional)`}</Label>
            <textarea
              id="proposal-note"
              rows={3}
              maxLength={2_000}
              className="w-full resize-y rounded-md border border-border bg-card px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          {nothing ? (
            <p role="alert" className="text-sm text-danger">
              {t`Change at least one field: this proposes nothing yet.`}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              {t`Cancel`}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Spinner /> : null}
              {t`Propose`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The changes proposed to a row, the latest first: who proposed what and
 * why, what the row holds now beside it, and how each was answered. Who
 * may edit the row accepts or declines; who proposed takes theirs back.
 */
export function RowProposals(props: {
  row: RowItem;
  /** Asks why, when a field touched wants a reason for every change. */
  askReason: (touched: readonly string[]) => Promise<ReasonAnswer>;
  /** Opens the form of a change to propose. */
  onPropose: () => void;
  /** The one being declined, and a word on why typed: the panel holds it. */
  declining: Proposal | null;
  onDeclining: (proposal: Proposal | null) => void;
  /** Told once its list is drawn: the panel then shows it whole. */
  onRead?: () => void;
}) {
  const { row, onRead, declining, onDeclining: setDeclining } = props;
  const { t } = useLingui();
  const api = useTRPC();
  const context = useTable();
  const { table, locale, people, states } = context;
  const session = useSession();
  const mayPropose = useMayPropose();
  const place = { tableId: table.id, rowId: row.id };
  const proposals = useQuery(api.rows.proposals.queryOptions(place));
  const read = proposals.data !== undefined;
  useEffect(() => {
    if (read) onRead?.();
  }, [read, onRead]);
  const refresh = useProposalsRead(table.id);
  const { busy, run } = useAct(refresh);
  const byName = new Map(table.columns.map((column) => [column.name, column]));
  const show = (name: string, value: unknown) => {
    const column = byName.get(name);
    // A field the page's catalogue does not hold yet is not written out.
    const text = column ? cellDisplay(value, column, locale, people) : "…";
    return text === "" ? t`empty` : text;
  };
  const held = (name: string): unknown =>
    ownValue(row as unknown as Record<string, unknown>, name) ?? null;
  // Theirs to answer: every field of it is one they may change on this
  // row, or would while its state did not hold it.
  const answerOf = (proposal: Proposal) =>
    proposalAnswer({
      role: context.role,
      partial: proposal.partial,
      names: Object.keys(proposal.values),
      columns: table.columns,
      row,
      states,
    });

  const accept = (proposal: Proposal) =>
    run(async () => {
      const names = Object.keys(proposal.values);
      const reason = await props.askReason(names);
      if (reason === false) return;
      const [seen] = valuesSeen(
        [
          {
            rowId: row.id,
            values: {},
            seen: Object.fromEntries(names.map((name) => [name, held(name)])),
          },
        ] as Parameters<typeof valuesSeen>[0],
        [],
        table.columns,
      );
      await trpc.rows.acceptProposal.mutate({
        proposalId: proposal.id,
        seen: seen ?? {},
        ...(reason ? { reason } : {}),
      });
    });

  const list = proposals.data?.proposals ?? [];
  const answered = (proposal: Proposal) => {
    const when = proposal.decidedAt
      ? formatInstant(proposal.decidedAt, locale)
      : "";
    const name = proposal.decidedByName ?? t`Someone`;
    switch (proposal.decision) {
      case "accepted":
        return t`Accepted by ${name} · ${when}`;
      case "declined":
        return t`Declined by ${name} · ${when}`;
      case "withdrawn":
        return t`Taken back · ${when}`;
      default:
        return t`Waiting for an answer`;
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {mayPropose ? (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          onClick={props.onPropose}
        >
          {t`Propose a change`}
        </Button>
      ) : null}
      <ul className="flex flex-col gap-3">
        {list.map((proposal) => {
          const open = proposal.decision === null;
          return (
            <li key={proposal.id} className="flex gap-2">
              <Avatar name={proposal.proposedByName} />
              <div className="min-w-0 flex-1">
                <p className="text-xs">
                  <span className="font-medium">{proposal.proposedByName}</span>{" "}
                  <span className="text-muted-foreground">
                    {formatInstant(proposal.createdAt, locale)}
                  </span>
                </p>
                {proposal.note ? (
                  <p className="text-sm whitespace-pre-wrap break-words">
                    {proposal.note}
                  </p>
                ) : null}
                <ul className="mt-1 flex flex-col gap-1">
                  {Object.entries(proposal.values).map(([name, value]) => (
                    <li
                      key={name}
                      className="rounded bg-muted px-2 py-1 text-xs break-words"
                    >
                      <span className="font-medium">
                        {t`${{ field: byName.get(name)?.label ?? name }}:`}
                      </span>{" "}
                      {open ? (
                        <>
                          <span className="text-muted-foreground line-through">
                            {show(name, held(name))}
                          </span>{" "}
                          →{" "}
                        </>
                      ) : null}
                      <span className="text-primary">{show(name, value)}</span>
                    </li>
                  ))}
                </ul>
                {proposal.partial ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t`It also changes fields you do not see: someone who sees them all answers it.`}
                  </p>
                ) : null}
                <p className="mt-1 text-xs text-muted-foreground">
                  {answered(proposal)}
                </p>
                {proposal.answer ? (
                  <p className="text-sm whitespace-pre-wrap break-words">
                    {proposal.answer}
                  </p>
                ) : null}
                {open && answerOf(proposal) === "decline" ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t`The row does not take this change in the state it is in: decline it, or accept it once the row can change again.`}
                  </p>
                ) : null}
                {open ? (
                  <div className="mt-1 flex flex-wrap gap-2">
                    {answerOf(proposal) === "both" ? (
                      <Button
                        size="sm"
                        aria-disabled={busy || undefined}
                        onClick={() => void accept(proposal)}
                      >
                        {t`Accept`}
                      </Button>
                    ) : null}
                    {answerOf(proposal) === "none" ? null : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDeclining(proposal)}
                      >
                        {t`Decline`}
                      </Button>
                    )}
                    {proposal.proposedBy === session.data?.id ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-disabled={busy || undefined}
                        onClick={() =>
                          void run(() =>
                            trpc.rows.withdrawProposal.mutate({
                              proposalId: proposal.id,
                            }),
                          )
                        }
                      >
                        {t`Take it back`}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
        {proposals.isPending ? (
          <li>
            <Loading>
              <SkeletonText lines={2} />
            </Loading>
          </li>
        ) : proposals.isError && !proposals.data ? (
          <li>
            <LoadFailed error={proposals.error} part />
          </li>
        ) : list.length === 0 ? (
          <li className="text-sm text-muted-foreground">
            {t`No change proposed`}
          </li>
        ) : null}
      </ul>
      {declining ? (
        <PromptDialog
          open
          optional
          multiline
          maxLength={2_000}
          onOpenChange={(open) => {
            if (!open) setDeclining(null);
          }}
          title={t`Decline this change?`}
          label={t`A word for ${{ name: declining.proposedByName }}, who is told (optional)`}
          submitLabel={t`Decline`}
          onSubmit={async (answer) => {
            await trpc.rows.declineProposal.mutate({
              proposalId: declining.id,
              ...(answer ? { answer } : {}),
            });
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}
