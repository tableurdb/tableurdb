/**
 * How far a figure is from the one before it (ADR 0296): in parts of that one,
 * or in points where both are shares. None where one of them is no number, or
 * where there was nothing to be a part of.
 */
export type FigureChange = {
  way: "more" | "less" | "same";
  /** As it is written: whole past ten, to one decimal under. */
  by: number;
  /** Counted in points of a percentage, and not in parts of the one before. */
  points: boolean;
};

const written = (by: number) =>
  by >= 10 ? Math.round(by) : Math.round(by * 10) / 10;

export function figureChange(
  value: unknown,
  before: unknown,
  /** Both are percentages: 20 % after 10 % is ten points, not twice as many. */
  points: boolean,
): FigureChange | null {
  const [now, was] = [value, before].map((read) =>
    typeof read === "number" || (typeof read === "string" && read.trim() !== "")
      ? Number(read)
      : Number.NaN,
  );
  if (now === undefined || was === undefined) return null;
  if (!Number.isFinite(now) || !Number.isFinite(was)) return null;
  if (!points && was === 0) return null;
  const by = written(
    points ? Math.abs(now - was) : (Math.abs(now - was) / Math.abs(was)) * 100,
  );
  return {
    way: by === 0 ? "same" : now > was ? "more" : "less",
    by,
    points,
  };
}

/** Whether it is good news, where the widget says which way is. */
export function changeIs(
  { way }: Pick<FigureChange, "way">,
  rise: unknown,
): "better" | "worse" | null {
  if (way === "same" || (rise !== "better" && rise !== "worse")) return null;
  return (way === "more") === (rise === "better") ? "better" : "worse";
}
