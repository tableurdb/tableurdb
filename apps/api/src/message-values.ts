/**
 * What a message says of a row: each field as the app shows it, in the
 * instance's language, for a person who reads it elsewhere. A value a step
 * writes, a script reads or a webhook sends stays as it is stored
 * (`templateValues`).
 */
import {
  cellDisplay,
  describeColumns,
  type EngineCatalog,
  formatDate,
  type HeldKeys,
  heldIn,
  type Locale,
  ownValue,
  renderTemplate,
  type ShownColumn,
  statesIn,
  yesOrNo,
} from "@tableurdb/core";
import { moment } from "./mail-i18n.js";

/** How a message is written: its language, and the zone of its instants. */
export type MessageStyle = {
  locale: Locale;
  /**
   * The zone its reader is told the time in, chosen by whoever set the field,
   * the schedule or the instance, and not said; without one, UTC, said.
   */
  timeZone: string | null;
};

/** A message in this language, its hours told in this zone. */
export function messageStyle(locale: Locale, timeZone: string): MessageStyle {
  return { locale, timeZone: timeZone === "UTC" ? null : timeZone };
}

/** A day a message names by how far it is, `{{today_plus_14}}`. */
export function dayText(day: string, locale: Locale): string {
  return formatDate(day, locale, { format: "long" });
}

/** An instant of a message; `timeZone` is the one its field is shown in. */
function instantText(
  value: string,
  format: ShownColumn["config"]["date"],
  { locale, timeZone }: MessageStyle,
): string {
  const zone = format?.timeZone ?? timeZone;
  const text = formatDate(
    value,
    locale,
    { ...format, ...absolute(format), timeZone: zone ?? "UTC" },
    true,
  );
  // Nobody chose UTC: its hour is not taken for the reader's.
  return zone ? text : `${text} UTC`;
}

/** "Tomorrow" is not the same day once the message is read. */
function absolute(format: ShownColumn["config"]["date"]) {
  return format?.format === "relative" ? { format: "long" as const } : {};
}

/** A field's value as a message says it. */
export function valueSaid(
  value: unknown,
  column: ShownColumn,
  people: ReadonlyMap<string, { displayName: string }>,
  style: MessageStyle,
): string {
  const { locale } = style;
  if (typeof value === "boolean") return yesOrNo(value, locale);
  const date = column.config.date ?? column.dateFormat ?? undefined;
  if (column.kind === "datetime" && typeof value === "string") {
    return instantText(value, date, style);
  }
  // The instants a lookup brings, each with its zone.
  if (column.elem === "datetime" && Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => instantText(item, date, style))
      .join(", ");
  }
  const shown = date
    ? {
        ...column,
        config: { ...column.config, date: { ...date, ...absolute(date) } },
      }
    : column;
  return cellDisplay(value, shown, locale, people);
}

/** A table's fields as a message writes them, each by its name. */
export function fieldsWritten(
  engine: EngineCatalog,
): Array<ShownColumn & { name: string }> {
  const described = new Map(
    describeColumns(engine).map((column) => [column.name, column]),
  );
  return engine.table.columns.map((column) => {
    const reads = described.get(column.name);
    const holds: HeldKeys | null = heldIn(engine, column)?.keys ?? null;
    return {
      name: column.name,
      fieldType: column.fieldType,
      kind: reads?.kind ?? "text",
      config: column.config,
      holds,
      duration: reads?.duration ?? null,
      numberFormat: reads?.numberFormat ?? null,
      dateFormat: reads?.dateFormat ?? null,
      elem: reads?.elem ?? null,
      states: statesIn(engine, column) ?? null,
    };
  });
}

/** Each field `row` holds, as a message says it, and when it was sent. */
export function messageValues(
  engine: EngineCatalog,
  row: Readonly<Record<string, unknown>> | null,
  people: ReadonlyMap<string, string>,
  style: MessageStyle,
  now = new Date(),
): Record<string, string> {
  const values: Record<string, string> = {
    now: style.timeZone
      ? instantText(now.toISOString(), { format: "long" }, style)
      : moment({ locale: style.locale, timeZone: "UTC" }, now),
  };
  if (!row) return values;
  const named = new Map(
    [...people].map(([id, displayName]) => [id, { displayName }]),
  );
  for (const column of fieldsWritten(engine)) {
    if (!Object.hasOwn(row, column.name)) continue;
    values[column.name] = valueSaid(
      ownValue(row, column.name),
      column,
      named,
      style,
    );
  }
  return values;
}

const KEY = /\{\{\s*([A-Za-z0-9_]{1,63})\s*\}\}/g;
/** What opens an address in a word: its scheme, or the `www.` people type. */
const OPENS = /:\/\/|\bmailto:|\btel:|\bwww\./i;

/** Whether `text` ends in an address, one it opens or one it carries on. */
function endsInAddress(text: string, already: boolean): boolean {
  const word = text.split(/\s/).at(-1) ?? "";
  return (already && word.length === text.length) || OPENS.test(word);
}

/**
 * A message's text: its keys as a person reads them, but in an address,
 * which a number with its thousands apart would lead elsewhere. A key may
 * hold the address's beginning: `{{site}}/orders/{{number}}`. Each value
 * goes through `escape`, where the message is read by a service that
 * gives some characters a meaning.
 */
export function worded(
  template: string,
  stored: Readonly<Record<string, string>>,
  shown: Readonly<Record<string, string>>,
  escape: (value: string) => string = (value) => value,
): string {
  let text = "";
  let from = 0;
  let address = false;
  for (const match of template.matchAll(KEY)) {
    const before = template.slice(from, match.index);
    address = endsInAddress(before, address);
    text += before + escape(renderTemplate(match[0], address ? stored : shown));
    address ||= endsInAddress(ownValue(stored, match[1] ?? "") ?? "", false);
    from = match.index + match[0].length;
  }
  return text + template.slice(from);
}
