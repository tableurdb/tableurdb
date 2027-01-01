import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

/** What a snapshot's import, or a base's copy, could not bring as it was. */
type SnapshotReport = {
  files: number;
  filesMissing: number;
  /** Absent from a report written before refused file types. */
  filesRefused?: number;
  people: number;
  peopleDropped: number;
  members: number;
  membersMissing: number;
  /** Absent from a report written before restore points. */
  membersLeft?: number;
  /** Absent from a report written before dashboards came over. */
  widgetsLeft?: number;
  /** Present when signed rows came without their signature. */
  signaturesLeft?: number;
  /** Present when a restore point's group roles could not come back. */
  groupsLeft?: number;
  /** Present when a quota had no room for the files of a table's copy. */
  filesNoRoom?: number;
  /** Present when a table's copy cut the names its links became. */
  textsCut?: number;
};

/** What did not come over, kind by kind, in the order it is said. */
const GAPS = [
  "filesMissing",
  "filesRefused",
  "filesNoRoom",
  "signaturesLeft",
  "peopleDropped",
  "membersMissing",
  "membersLeft",
  "groupsLeft",
  "widgetsLeft",
  "textsCut",
] as const;

type Gap = (typeof GAPS)[number];

/**
 * How many of each kind did not come over, in a finished job's result:
 * none when it holds no report, nought for a kind an older report did
 * not count.
 */
export function snapshotGaps(result: unknown): Record<Gap, number> | null {
  if (!result || typeof result !== "object" || !("report" in result)) {
    return null;
  }
  const report = result.report;
  if (!report || typeof report !== "object") return null;
  const given = report as SnapshotReport;
  return Object.fromEntries(
    GAPS.map((gap) => [gap, given[gap] ?? 0]),
  ) as Record<Gap, number>;
}

/** The fields a table's copy in another base lacks, by their labels. */
export function fieldsLeft(result: unknown): string[] {
  if (!result || typeof result !== "object" || !("report" in result)) return [];
  const report = result.report;
  if (!report || typeof report !== "object" || !("fieldsLeft" in report)) {
    return [];
  }
  const { fieldsLeft: left } = report;
  return Array.isArray(left)
    ? left.filter((label): label is string => typeof label === "string")
    : [];
}

/** How many files a finished import left in Airtable, whatever the reason. */
export function filesLeftInAirtable(result: unknown): number {
  if (!result || typeof result !== "object" || !("report" in result)) return 0;
  const lines: unknown[] = Array.isArray(result.report) ? result.report : [];
  let left = 0;
  for (const line of lines) {
    if (!line || typeof line !== "object") continue;
    const { note, count } = line as Record<string, unknown>;
    if (typeof note !== "string" || !note.startsWith("files_")) continue;
    if (typeof count === "number") left += count;
  }
  return left;
}

/** The kinds there is something to say of, in the order they are said. */
export function gapsToSay(report: Record<Gap, number>): Gap[] {
  return GAPS.filter((gap) => report[gap] > 0);
}

/**
 * Says what did not come over, so it is not left to be found: one short
 * sentence per kind, none when everything came.
 */
export function useSnapshotGaps(): (result: unknown) => string[] {
  const { t } = useLingui();
  return (result) => {
    const report = snapshotGaps(result);
    if (!report) return [];
    const widgets = report.widgetsLeft;
    const sentence = (gap: Gap): string => {
      switch (gap) {
        case "filesMissing":
          return t`${plural(report.filesMissing, {
            one: "# file missing or damaged",
            other: "# files missing or damaged",
          })}`;
        case "filesRefused":
          return t`${plural(report.filesRefused, {
            one: "# file of a type this instance refuses, left out",
            other: "# files of a type this instance refuses, left out",
          })}`;
        case "filesNoRoom":
          return t`${plural(report.filesNoRoom, {
            one: "# file left out: no room for it in the base's storage, or in yours",
            other:
              "# files left out: no room for them in the base's storage, or in yours",
          })}`;
        case "signaturesLeft":
          return t`${plural(report.signaturesLeft, {
            one: "# signed row came without its signature",
            other: "# signed rows came without their signature",
          })}`;
        case "peopleDropped":
          return t`${plural(report.peopleDropped, {
            one: "# person without access to the base, left out of Collaborator fields",
            other:
              "# people without access to the base, left out of Collaborator fields",
          })}`;
        case "membersMissing":
          return t`${plural(report.membersMissing, {
            one: "# member without an active account here",
            other: "# members without an active account here",
          })}`;
        case "membersLeft":
          return t`${plural(report.membersLeft, {
            one: "# member who has left the base since, left out",
            other: "# members who have left the base since, left out",
          })}`;
        case "groupsLeft":
          return t`${plural(report.groupsLeft, {
            one: "# role of a group that has left the base or been deleted since, or of a role that changed, left out",
            other:
              "# roles of groups that have left the base or been deleted since, or of roles that changed, left out",
          })}`;
        case "widgetsLeft":
          return t`${plural(widgets, {
            one: "# widget that reads a source's table or a personal view, left out of its dashboard",
            other:
              "# widgets that read a source's table or a personal view, left out of their dashboards",
          })}`;
        case "textsCut":
          return t`${plural(report.textsCut, {
            one: "# cell with more linked names than a text holds, cut",
            other: "# cells with more linked names than a text holds, cut",
          })}`;
      }
    };
    const left = fieldsLeft(result);
    return [
      ...(left.length > 0
        ? [t`Fields the copy does not have: ${{ fields: left.join(", ") }}`]
        : []),
      ...gapsToSay(report).map(sentence),
    ];
  };
}
