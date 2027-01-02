import { ownValue } from "@tableurdb/core";
import type { CircuitDefinition } from "@tableurdb/core";

export type DraftState = CircuitDefinition["states"][number];
export type DraftStep = CircuitDefinition["steps"][number];

/**
 * A key a new state or step is stored under, made of its name: letters
 * without their accents, digits and underscores, starting with a letter,
 * and not one the circuit already has.
 */
export function keyFrom(
  label: string,
  taken: ReadonlySet<string>,
  fallback: string,
): string {
  // Words of letters and digits, joined by one underscore, from the first
  // that starts with a letter: no quantifier the lint finds slow.
  const words = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]/)
    .filter((word) => word !== "");
  const start = words.findIndex((word) => /^[a-z]/.test(word));
  const plain =
    start === -1 ? fallback : words.slice(start).join("_").slice(0, 48);
  let key = plain;
  for (let n = 2; taken.has(key); n += 1) key = `${plain}_${n}`;
  return key;
}

/**
 * The states rows may be in: those of the circuit `opened`, and any that the
 * one in place has no longer, where an earlier version left rows. One that
 * someone added since is neither: it is theirs, until theirs is read.
 */
export function statesHeld<S extends { key: string }>(
  opened: readonly S[],
  counts: Readonly<Record<string, number>>,
  inPlace: ReadonlyArray<{ key: string }> = opened,
): Array<S | { key: string }> {
  const known = new Set([...opened, ...inPlace].map(({ key }) => key));
  return [
    ...opened,
    ...Object.keys(counts)
      .filter((key) => !known.has(key))
      .map((key) => ({ key })),
  ];
}

/**
 * A new state, writable and deletable, after the others. It takes the key of
 * none that rows may be in (`statesHeld`): given one that the draft removed,
 * it would take its rows without a question.
 */
export function addState(
  draft: CircuitDefinition,
  label: string,
  held: ReadonlyArray<{ key: string }> = [],
): CircuitDefinition {
  const key = keyFrom(
    label,
    new Set([...draft.states, ...held].map((state) => state.key)),
    "state",
  );
  return {
    ...draft,
    states: [
      ...draft.states,
      {
        key,
        label,
        initial: draft.states.length === 0,
        writable: true,
        writableFields: null,
        delete: true,
        seal: false,
      },
    ],
  };
}

/**
 * The circuit without a state, and without the steps that led to it or
 * left it. Removing the first state makes the next one first.
 */
export function removeState(
  draft: CircuitDefinition,
  key: string,
): CircuitDefinition {
  const states = draft.states.filter((state) => state.key !== key);
  const first = states.some((state) => state.initial);
  return {
    ...draft,
    states: states.map((state, index) =>
      first ? state : { ...state, initial: index === 0 },
    ),
    steps: draft.steps.filter((step) => step.from !== key && step.to !== key),
  };
}

/** One state first, the others not. */
export function makeInitial(
  draft: CircuitDefinition,
  key: string,
): CircuitDefinition {
  return {
    ...draft,
    states: draft.states.map((state) => ({
      ...state,
      initial: state.key === key,
    })),
  };
}

/** A state's rules: a sealed state neither writes nor deletes. */
export function setStateRules(
  draft: CircuitDefinition,
  key: string,
  rules: Partial<Pick<DraftState, "writable" | "delete" | "seal" | "label">>,
): CircuitDefinition {
  return {
    ...draft,
    states: draft.states.map((state) => {
      if (state.key !== key) return state;
      const next = { ...state, ...rules };
      return next.seal ? { ...next, writable: false, delete: false } : next;
    }),
  };
}

/**
 * A new step between the first two states, taken by owners and editors. Its
 * key is no other step's, whatever state each leaves, nor one of `saved`, the
 * circuit in place, which an automation may name.
 */
export function addStep(
  draft: CircuitDefinition,
  label: string,
  saved?: Pick<CircuitDefinition, "steps">,
): CircuitDefinition {
  const [from, to] = draft.states;
  if (!from || !to) return draft;
  const key = keyFrom(
    label,
    new Set([...draft.steps, ...(saved?.steps ?? [])].map((step) => step.key)),
    "step",
  );
  return {
    ...draft,
    steps: [
      ...draft.steps,
      {
        key,
        label,
        from: from.key,
        to: to.key,
        reason: false,
        fields: [],
        signature: "none",
        fourEyes: false,
        roles: ["owner", "editor"],
        madeRoles: [],
      },
    ],
  };
}

/**
 * The step leaves another state. Two steps of one key may not leave the same:
 * the one moved there takes a key of its own, as a new one does (`addStep`).
 */
export function leaveFrom(
  draft: CircuitDefinition,
  index: number,
  from: string,
  saved?: Pick<CircuitDefinition, "steps">,
): CircuitDefinition {
  const moved = draft.steps[index];
  if (!moved) return draft;
  const others = draft.steps.filter((_, at) => at !== index);
  const met = others.some(
    (step) => step.from === from && step.key === moved.key,
  );
  const taken = [...others, ...(saved?.steps ?? [])].map((step) => step.key);
  const key = met ? keyFrom(moved.key, new Set(taken), "step") : moved.key;
  return {
    ...draft,
    steps: draft.steps.map((step, at) =>
      at === index ? { ...step, from, key } : step,
    ),
  };
}

/** Of the states `held`, those rows are in and the draft lacks, counted. */
export function statesToMove<S extends { key: string }>(
  held: readonly S[],
  draft: CircuitDefinition,
  counts: Readonly<Record<string, number>>,
): Array<S & { rows: number }> {
  const kept = new Set(draft.states.map((state) => state.key));
  return held
    .map((state) => ({ ...state, rows: ownValue(counts, state.key) ?? 0 }))
    .filter((state) => !kept.has(state.key) && state.rows > 0);
}

/**
 * Where the rows of each state `held` that goes are moved, as it was chosen:
 * to a state the draft still has.
 */
export function movesSent(
  held: ReadonlyArray<{ key: string }>,
  draft: CircuitDefinition,
  moves: Readonly<Record<string, string>>,
): Record<string, string> {
  const kept = new Set(draft.states.map((state) => state.key));
  return Object.fromEntries(
    held.flatMap(({ key }) => {
      const to = ownValue(moves, key);
      return !kept.has(key) && to && kept.has(to) ? [[key, to]] : [];
    }),
  );
}

/**
 * What the draft added, under keys that are none of theirs. Two people who
 * each add a thing have it start on the same key: of another name, theirs is
 * another thing, and would be taken for this one.
 */
function keyedApart<Item extends { key: string; label: string }>(
  items: readonly Item[],
  opened: ReadonlyArray<{ key: string }>,
  theirs: ReadonlyArray<{ key: string; label?: string }>,
  fallback: string,
): Item[] {
  const before = new Set(opened.map(({ key }) => key));
  const taken = new Set([...items, ...opened, ...theirs].map(({ key }) => key));
  return items.map((item) => {
    const met = theirs.filter(({ key }) => key === item.key);
    const same = met.some(({ label }) => label?.trim() === item.label.trim());
    if (before.has(item.key) || met.length === 0 || same) return item;
    const key = keyFrom(item.label, taken, fallback);
    taken.add(key);
    return { ...item, key };
  });
}

type Changed = { draft: CircuitDefinition; moves: Record<string, string> };
type Parts = Pick<CircuitDefinition, "states" | "steps">;

/**
 * What was changed on the circuit `opened`, to save over the one someone else
 * saved since: rows are in `theirs`, its states and any it has no longer
 * (`statesHeld`), and a rule may follow their steps.
 */
export function overTheirs(
  { draft, moves }: Changed,
  opened: Parts,
  theirs: {
    states: ReadonlyArray<{ key: string; label?: string }>;
    steps: Parts["steps"];
  },
): Changed {
  const states = keyedApart(
    draft.states,
    opened.states,
    theirs.states,
    "state",
  );
  const now = new Map(
    draft.states.map(({ key }, at) => [key, states[at]?.key ?? key]),
  );
  const named = (key: string) => now.get(key) ?? key;
  return {
    draft: {
      ...draft,
      states,
      steps: keyedApart(draft.steps, opened.steps, theirs.steps, "step").map(
        (step) => ({ ...step, from: named(step.from), to: named(step.to) }),
      ),
    },
    moves: Object.fromEntries(
      Object.entries(moves).map(([from, to]) => [from, named(to)]),
    ),
  };
}

/**
 * The circuit with a state of the one in place put back, for the rows sealed
 * in it, which no change of circuit moves. The steps that left it come with
 * it when they lead to a state still there: it is how a row gets out.
 */
export function keepState(
  draft: CircuitDefinition,
  saved: CircuitDefinition,
  key: string,
): CircuitDefinition {
  const state = saved.states.find((item) => item.key === key);
  if (!state || draft.states.some((item) => item.key === key)) return draft;
  const there = new Set(draft.states.map((item) => item.key));
  return {
    ...draft,
    states: [...draft.states, { ...state, initial: false }],
    steps: [
      ...draft.steps,
      ...saved.steps.filter((step) => step.from === key && there.has(step.to)),
    ],
  };
}
