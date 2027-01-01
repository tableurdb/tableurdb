import {
  type CircuitDefinition,
  definitionOf,
  isWritableType,
  roleGrants,
  ownValue,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  Input,
  Label,
  Loading,
  Select,
  SkeletonSections,
  Spinner,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Plus, Trash2 } from "lucide-react";
import { useState, type SubmitEvent } from "react";
import { useNeeds } from "../../lib/form-needs";
import { trpc, useTRPC } from "../../lib/trpc";
import { circuitWord } from "../record/circuit-labels";
import { Refusal, useRefusal } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { SaveState } from "../shell/save-state";
import {
  addState,
  addStep,
  keepState,
  leaveFrom,
  type DraftStep,
  makeInitial,
  removeState,
  setStateRules,
  statesToMove,
} from "./circuit-draft";
import { useTableFrame } from "./table-page";

/**
 * The table's status circuit, edited by whoever manages its structure
 * (ADR 0124, 0130): its states and what each lets a row do, its steps and
 * what each asks and whom it names. It starts from the circuit in place
 * or from a shipped one; nothing changes until it is saved, and rows of a
 * state that goes are moved where the editor says.
 */
export function CircuitPage() {
  const { t } = useLingui();
  const api = useTRPC();
  const frame = useTableFrame();
  const tableId = frame.table.id;
  // A client's rows are named by a key: a table without one has no states
  // (ADR 0137), and the page says why rather than offer a circuit.
  const external = frame.table.external;
  const keyless = external != null && !external.keyed;
  const circuit = useQuery({
    ...api.catalog.getCircuit.queryOptions({ tableId }),
    enabled: !keyless,
  });
  const counts = useQuery({
    ...api.catalog.circuitCounts.queryOptions({ tableId }),
    enabled: !keyless,
  });
  // What the form offers: drawn without them, it would offer no template
  // and no role to take a step.
  const templates = useQuery({
    ...api.catalog.listCircuitTemplates.queryOptions({}),
    enabled: !keyless,
  });
  const made = useQuery({
    ...api.catalog.madeRoles.queryOptions(),
    enabled: !keyless,
  });
  if (keyless) {
    return (
      <p className="text-sm text-muted-foreground">
        {t`This table has no primary key: TableurDB cannot tell its rows apart, so they have no states. Once its database gives it one, refresh its fields, and its rows take a circuit.`}
      </p>
    );
  }
  const reads = [circuit, counts, templates, made];
  const failed = reads.find((read) => read.isError && !read.data);
  if (failed) return <LoadFailed error={failed.error} />;
  return reads.every((read) => read.data) && circuit.data && counts.data ? (
    <CircuitForm tableId={tableId} saved={circuit.data} counts={counts.data} />
  ) : (
    <Loading>
      <SkeletonSections sections={3} />
    </Loading>
  );
}

type Saved = Parameters<typeof definitionOf>[0];

/** The boxes of a state's and of a step's name, by their place. */
const stateNameId = (index: number) => `circuit-state-${index}-name`;
const stepNameId = (index: number) => `circuit-step-${index}-name`;

function CircuitForm(props: {
  tableId: string;
  saved: Saved;
  counts: Record<string, number>;
}) {
  const { t, i18n } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const table = useTableFrame();
  const refusal = useRefusal();
  const needs = useNeeds();
  const templates = useQuery(api.catalog.listCircuitTemplates.queryOptions({}));
  const made = useQuery(api.catalog.madeRoles.queryOptions());
  const [draft, setDraft] = useState<CircuitDefinition>(() =>
    definitionOf(props.saved, circuitWord(i18n, "template", props.saved)),
  );
  const [moves, setMoves] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  // What the page holds that was not saved: leaving it asks first.
  const shown = JSON.stringify({ draft, moves });
  const [kept, setKept] = useState(shown);
  const leave = useLeaveGuard(shown !== kept);
  const navigate = useNavigate();
  const toMove = statesToMove(props.saved.states, draft, props.counts);
  const fields = table.table.columns.filter((column) =>
    isWritableType(column.fieldType),
  );
  // A client's table: what TableurDB holds back, and what it only watches.
  const external = table.table.external ?? null;
  const written =
    external !== null &&
    (external.writes.update ||
      external.writes.delete ||
      table.table.columns.some((column) => column.side));
  // Only who takes steps at all may be named on one.
  const takers = (made.data?.roles ?? []).filter((role) =>
    roleGrants(role, "rows.transition"),
  );
  const stateName = (key: string) =>
    circuitWord(
      i18n,
      "state",
      draft.states.find((state) => state.key === key) ?? { key },
    );
  // Rows sealed in a state are let out by a step alone: it stays, sealed.
  const sealedRows = (key: string) =>
    props.saved.states.some((state) => state.key === key && state.seal)
      ? (ownValue(props.counts, key) ?? 0)
      : 0;
  const setStep = (index: number, change: Partial<DraftStep>) =>
    setDraft({
      ...draft,
      steps: draft.steps.map((step, at) =>
        at === index ? { ...step, ...change } : step,
      ),
    });

  /**
   * A draft whose states or steps are no longer at the same places. A name
   * found missing is marked by its place: another would take its mark.
   */
  function reshape(next: CircuitDefinition) {
    setDraft(next);
    needs.clear();
  }

  function startFrom(key: string) {
    const template = templates.data?.find((item) => item.key === key);
    if (template) {
      reshape(definitionOf(template, circuitWord(i18n, "template", template)));
    } else if (key === "") {
      reshape(
        definitionOf(props.saved, circuitWord(i18n, "template", props.saved)),
      );
    }
    setMoves({});
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    refusal.clear();
    const named = needs.met(
      [
        { field: "circuit-name", name: draft.name },
        ...draft.states.map((state, index) => ({
          field: stateNameId(index),
          name: circuitWord(i18n, "state", state),
        })),
        ...draft.steps.map((step, index) => ({
          field: stepNameId(index),
          name: circuitWord(i18n, "transition", step),
        })),
      ].map(({ field, name }) => ({
        missing: !name.trim(),
        say: t`This cannot be empty.`,
        field,
      })),
    );
    if (!named) return;
    setBusy(true);
    const remap = Object.fromEntries(
      toMove.flatMap((state) => {
        const to = ownValue(moves, state.key);
        return to ? [[state.key, to]] : [];
      }),
    );
    try {
      await trpc.catalog.saveCircuit.mutate({
        tableId: props.tableId,
        circuit: draft,
        remap,
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: api.catalog.getCircuit.queryKey({ tableId: props.tableId }),
        }),
        queryClient.invalidateQueries({
          queryKey: api.catalog.circuitCounts.queryKey({
            tableId: props.tableId,
          }),
        }),
      ]);
      // The rows of a state that went are moved: nothing is left to move.
      setMoves({});
      setKept(JSON.stringify({ draft, moves: {} }));
      setSavedAt(new Date());
    } catch (error: unknown) {
      refusal.say(error);
    }
    setBusy(false);
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-5">
      {leave.guard}
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="circuit-start">{t`Start from`}</Label>
          <Select
            id="circuit-start"
            className="w-56"
            defaultValue=""
            onChange={(event) => startFrom(event.target.value)}
          >
            <option value="">{t`The circuit in place`}</option>
            {(templates.data ?? []).map((template) => (
              <option key={template.key} value={template.key}>
                {circuitWord(i18n, "template", template)}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <Label htmlFor="circuit-name">{t`Name`}</Label>
          <Input
            id="circuit-name"
            aria-required
            aria-invalid={needs.invalid("circuit-name")}
            value={draft.name}
            maxLength={60}
            onChange={(event) =>
              setDraft({ ...draft, name: event.target.value })
            }
          />
        </div>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t`States`}</legend>
        {external ? (
          <p className="text-sm text-muted-foreground">
            {t`This table lives in a client's database: each row's state is kept beside it, and TableurDB refuses its own changes a state forbids. Other applications are not stopped; a sealed state keeps a fingerprint of the row, and a change made elsewhere is found and told.`}
            {written
              ? ""
              : ` ${t`TableurDB writes none of its rows: “Rows change” and “Rows are deleted” hold nothing back here.`}`}
          </p>
        ) : null}
        {draft.states.map((state, index) => (
          <div
            key={state.key}
            className="flex flex-wrap items-center gap-3 rounded-md border border-border px-2 py-1.5 text-sm"
          >
            <Input
              id={stateNameId(index)}
              aria-label={t`Name of state ${{ n: index + 1 }}`}
              aria-required
              aria-invalid={needs.invalid(stateNameId(index))}
              className="h-8 w-44"
              value={circuitWord(i18n, "state", state)}
              maxLength={100}
              onChange={(event) =>
                setDraft(
                  setStateRules(draft, state.key, {
                    label: event.target.value,
                  }),
                )
              }
            />
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="circuit-initial"
                className="accent-primary"
                checked={state.initial}
                onChange={() => setDraft(makeInitial(draft, state.key))}
              />
              {t`First`}
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={state.writable}
                disabled={state.seal}
                onChange={(event) =>
                  setDraft(
                    setStateRules(draft, state.key, {
                      writable: event.target.checked,
                    }),
                  )
                }
              />
              {t`Rows change`}
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={state.delete}
                disabled={state.seal}
                onChange={(event) =>
                  setDraft(
                    setStateRules(draft, state.key, {
                      delete: event.target.checked,
                    }),
                  )
                }
              />
              {t`Rows are deleted`}
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={state.seal}
                disabled={state.seal && sealedRows(state.key) > 0}
                onChange={(event) =>
                  setDraft(
                    setStateRules(draft, state.key, {
                      seal: event.target.checked,
                    }),
                  )
                }
              />
              {t`Sealed`}
            </label>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="ml-auto"
              aria-label={t`Remove the state ${{ state: stateName(state.key) }}`}
              disabled={draft.states.length === 1}
              onClick={() => reshape(removeState(draft, state.key))}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={draft.states.length >= 30}
          onClick={() =>
            setDraft(
              addState(draft, t`New state`, [
                ...props.saved.states.map((state) => state.key),
                ...Object.keys(props.counts),
              ]),
            )
          }
        >
          <Plus className="h-4 w-4" aria-hidden />
          {t`Add a state`}
        </Button>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t`Steps`}</legend>
        {draft.steps.map((step, index) => (
          <div
            key={`${step.from} ${step.key} ${index}`}
            className="flex flex-col gap-2 rounded-md border border-border px-2 py-2 text-sm"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={stepNameId(index)}
                aria-label={t`Name of step ${{ n: index + 1 }}`}
                aria-required
                aria-invalid={needs.invalid(stepNameId(index))}
                className="h-8 w-44"
                value={circuitWord(i18n, "transition", step)}
                maxLength={100}
                onChange={(event) =>
                  setStep(index, { label: event.target.value })
                }
              />
              <Select
                aria-label={t({
                  message: "From",
                  context: "a step of a circuit",
                })}
                className="h-8 w-40"
                value={step.from}
                onChange={(event) =>
                  setDraft(leaveFrom(draft, index, event.target.value))
                }
              >
                {draft.states.map((state) => (
                  <option key={state.key} value={state.key}>
                    {circuitWord(i18n, "state", state)}
                  </option>
                ))}
              </Select>
              <ArrowRight
                className="h-4 w-4 text-muted-foreground"
                aria-hidden
              />
              <Select
                aria-label={t({
                  message: "To",
                  context: "a step of a circuit",
                })}
                className="h-8 w-40"
                value={step.to}
                onChange={(event) => setStep(index, { to: event.target.value })}
              >
                {draft.states.map((state) => (
                  <option key={state.key} value={state.key}>
                    {circuitWord(i18n, "state", state)}
                  </option>
                ))}
              </Select>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="ml-auto"
                aria-label={t`Remove the step ${{ step: circuitWord(i18n, "transition", step) }}`}
                onClick={() =>
                  reshape({
                    ...draft,
                    steps: draft.steps.filter((_, at) => at !== index),
                  })
                }
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5">
                <Checkbox
                  checked={step.reason}
                  onChange={(event) =>
                    setStep(index, { reason: event.target.checked })
                  }
                />
                {t`Asks a reason`}
              </label>
              <label className="flex items-center gap-1.5">
                <Checkbox
                  checked={step.fourEyes}
                  onChange={(event) =>
                    setStep(index, { fourEyes: event.target.checked })
                  }
                />
                {t`Four eyes`}
              </label>
              <Select
                aria-label={t`Signature`}
                className="h-8 w-64"
                value={step.signature}
                onChange={(event) =>
                  setStep(index, {
                    signature: event.target.value as DraftStep["signature"],
                  })
                }
              >
                <option value="none">{t`No signature`}</option>
                <option value="password">{t`Signed with the password`}</option>
                <option value="step_up">
                  {t`Signed with the password or a second factor`}
                </option>
              </Select>
            </div>
            <fieldset className="flex flex-wrap items-center gap-3">
              <legend className="mb-1 text-xs text-muted-foreground">
                {t`Who takes it`}
              </legend>
              {(["owner", "editor", "contributor", "validator"] as const).map(
                (role) => (
                  <label key={role} className="flex items-center gap-1.5">
                    <Checkbox
                      checked={step.roles.includes(role)}
                      onChange={(event) =>
                        setStep(index, {
                          roles: event.target.checked
                            ? [...step.roles, role]
                            : step.roles.filter((item) => item !== role),
                        })
                      }
                    />
                    {
                      {
                        owner: t`Owners`,
                        editor: t`Editors`,
                        contributor: t`Contributors`,
                        validator: t`Validators`,
                      }[role]
                    }
                  </label>
                ),
              )}
              {takers.map((role) => (
                <label key={role.id} className="flex items-center gap-1.5">
                  <Checkbox
                    checked={step.madeRoles.includes(role.id)}
                    onChange={(event) =>
                      setStep(index, {
                        madeRoles: event.target.checked
                          ? [...step.madeRoles, role.id]
                          : step.madeRoles.filter((id) => id !== role.id),
                      })
                    }
                  />
                  {role.name}
                </label>
              ))}
            </fieldset>
            {fields.length > 0 ? (
              <fieldset className="flex flex-wrap items-center gap-3">
                <legend className="mb-1 text-xs text-muted-foreground">
                  {t`Fields it needs filled`}
                </legend>
                {fields.map((column) => (
                  <label
                    key={column.name}
                    className="flex items-center gap-1.5"
                  >
                    <Checkbox
                      checked={step.fields.includes(column.name)}
                      onChange={(event) =>
                        setStep(index, {
                          fields: event.target.checked
                            ? [...step.fields, column.name]
                            : step.fields.filter(
                                (name) => name !== column.name,
                              ),
                        })
                      }
                    />
                    {column.label}
                  </label>
                ))}
              </fieldset>
            ) : null}
          </div>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={draft.states.length < 2 || draft.steps.length >= 60}
          onClick={() =>
            setDraft(addStep(draft, t`New step`, definitionOf(props.saved)))
          }
        >
          <Plus className="h-4 w-4" aria-hidden />
          {t`Add a step`}
        </Button>
      </fieldset>

      {toMove.length > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">
            {t`Rows of the states that go`}
          </legend>
          {toMove.map((state) =>
            "seal" in state && state.seal ? (
              <div
                key={state.key}
                className="flex flex-wrap items-center gap-2 text-sm"
              >
                {t`Rows are sealed in “${{ state: circuitWord(i18n, "state", state) }}” (${{ count: state.rows }}): the circuit keeps this state.`}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setDraft(
                      keepState(draft, definitionOf(props.saved), state.key),
                    )
                  }
                >
                  {t`Put it back`}
                </Button>
              </div>
            ) : (
              <label
                key={state.key}
                className="flex flex-wrap items-center gap-2 text-sm"
              >
                {t`Rows in “${{ state: circuitWord(i18n, "state", state) }}” (${{ count: state.rows }}) move to`}
                <Select
                  className="h-8 w-48"
                  value={ownValue(moves, state.key) ?? ""}
                  onChange={(event) =>
                    setMoves({ ...moves, [state.key]: event.target.value })
                  }
                >
                  <option value="">—</option>
                  {draft.states.map((kept) => (
                    <option key={kept.key} value={kept.key}>
                      {stateName(kept.key)}
                    </option>
                  ))}
                </Select>
              </label>
            ),
          )}
        </fieldset>
      ) : null}

      <Refusal text={needs.said ?? refusal.text} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <SaveState
          status={busy ? "saving" : savedAt ? "saved" : "idle"}
          savedAt={savedAt}
        />
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            // Cancel leaves what was changed on purpose: nothing to ask.
            leave.release();
            void navigate({
              to: "/b/$baseId/t/$tableId/{-$viewId}",
              params: { baseId: table.baseId, tableId: props.tableId },
            });
          }}
        >
          {t`Cancel`}
        </Button>
        <Button
          type="submit"
          disabled={busy || toMove.some((state) => !ownValue(moves, state.key))}
        >
          {busy ? <Spinner /> : null}
          {t`Save`}
        </Button>
      </div>
    </form>
  );
}
