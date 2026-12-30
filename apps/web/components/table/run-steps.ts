/**
 * A run's steps as the log stores them: each one's path and kind, whether
 * it held, and why it failed. Values of a row and secrets never belong
 * here; the engine does not put them on a step.
 */

/** A row a loop was at, as its reader reads it: its title, or null once deleted. */
type LoopRow = { tableId: string; id: string; title: string | null };

export type RunStepShown = {
  type: string;
  ok: boolean;
  error?: string;
  /** How many times it was tried, when the first was not taken. */
  tries?: number;
  /** What an import wrote and refused, as `importReport` reads it. */
  report?: Record<string, unknown>;
  /** The loop's row it failed on. */
  row?: LoopRow;
  /** When the run was to go on, for a wait. */
  until?: string;
  /** When a run that had failed went on from here. */
  since?: string;
  /** How many steps that had failed are done again from there. */
  again?: number;
};

/** Steps the runs query returned, ignoring anything that is not a step. */
export function readRunSteps(steps: unknown): RunStepShown[] {
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((step) => {
    if (!step || typeof step !== "object") return [];
    const { type, ok, error, tries, report, row, until, since, again } =
      step as {
        type?: unknown;
        ok?: unknown;
        error?: unknown;
        tries?: unknown;
        report?: unknown;
        row?: unknown;
        until?: unknown;
        since?: unknown;
        again?: unknown;
      };
    if (typeof type !== "string" || typeof ok !== "boolean") return [];
    return [
      {
        type,
        ok,
        ...(typeof error === "string" && error.length > 0 ? { error } : {}),
        ...(typeof tries === "number" && tries > 1 ? { tries } : {}),
        ...(report && typeof report === "object"
          ? { report: report as Record<string, unknown> }
          : {}),
        ...(row && typeof row === "object" ? { row: row as LoopRow } : {}),
        ...(typeof until === "string" ? { until } : {}),
        ...(typeof since === "string" ? { since } : {}),
        ...(typeof again === "number" ? { again } : {}),
      },
    ];
  });
}

/** Whether a run's last step waits for a condition: it may go on before its time. */
export function mayGoOnBefore(steps: unknown): boolean {
  const last = readRunSteps(steps).at(-1);
  return last !== undefined && stepPlaceAndKind(last.type).detail === "most";
}

/**
 * How many of a run's steps failed: passed over, where the run did not. Those a
 * run was taken up again at were not passed over: they were done once more.
 */
export function failedSteps(steps: unknown): number {
  let failed = 0;
  for (const step of readRunSteps(steps)) {
    failed += step.ok ? -(step.again ?? 0) : 1;
  }
  return failed;
}

/**
 * `1.update_record`, `2.branch:then`, `2[4].3.send_email`: the place in
 * the list, the action's kind, what the kind recorded after a colon, and
 * for a loop's step the row it was at, the loop's place being `loop`.
 */
export function stepPlaceAndKind(type: string): {
  place: string;
  kind: string;
  detail: string | undefined;
  at?: { loop: string; row: number };
} {
  const colon = type.indexOf(":");
  const body = colon === -1 ? type : type.slice(0, colon);
  const detail = colon === -1 ? undefined : type.slice(colon + 1);
  const dot = body.lastIndexOf(".");
  if (dot === -1) return { place: "", kind: body, detail };
  const kind = body.slice(dot + 1);
  const inLoop = /^([^[\]]+)\[(\d+)\](.*)$/.exec(body.slice(0, dot));
  if (!inLoop) return { place: body.slice(0, dot), kind, detail };
  const [, loop = "", row, rest = ""] = inLoop;
  return {
    place: `${loop}${rest}`,
    kind,
    detail,
    at: { loop, row: Number(row) },
  };
}

/** How many rows each loop of these steps took, by its place. */
export function loopSizes(
  steps: ReadonlyArray<{ type: string }>,
): ReadonlyMap<string, number> {
  return new Map(
    steps.flatMap(({ type }) => {
      const { place, kind, detail } = stepPlaceAndKind(type);
      return kind === "for_each" && detail !== undefined
        ? [[place, Number(detail)]]
        : [];
    }),
  );
}
