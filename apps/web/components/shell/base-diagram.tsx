import {
  Button,
  Checkbox,
  cn,
  Label,
  listHeading,
  Select,
  Tooltip,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  type LucideIcon,
  Maximize2,
  Minus,
  Plus,
  Table2,
} from "lucide-react";
import {
  type PointerEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { intlLocale } from "../../lib/format";
import { placed } from "../../lib/graph-layout";
import { useLocale } from "../../lib/i18n";
import { useCatalog } from "../../lib/session";
import { tableAddress } from "../../lib/table-address";
import type { CatalogTable } from "../../lib/types";
import { FieldIcon } from "../fields/field-meta";
import {
  BOX,
  boxOf,
  type DrawnBox,
  type DrawnLink,
  linesOf,
  linksOf,
  mark,
  pathOf,
  scaleBeside,
  scaleFor,
  tablesAround,
} from "./base-diagram-model";
import { EmptyState, NotebookPage } from "./notebook-page";

const GAPS = { across: 88, down: 24 };
/** The room kept around the drawing, the marks of its lines included. */
const EDGE = 16;

/**
 * The tables of a base and what links them, as its reader sees them: drawn,
 * then written, link by link, for whoever does not see the drawing or reads
 * it on a phone. `about` keeps to one table and those it is linked to.
 */
export function BaseDiagram({
  baseId,
  about,
  onAbout,
}: {
  baseId: string;
  about: string | undefined;
  onAbout: (tableId: string | undefined) => void;
}) {
  const { t } = useLingui();
  const catalog = useCatalog();
  const [every, setEvery] = useState(false);
  const aboutId = useId();
  const base = catalog.data?.find((item) => item.id === baseId);
  // Drawn inside `InBase`: the catalog is read, and holds the base.
  if (!base) return null;
  const tables = tablesAround(base.tables, linksOf(base.tables), about);
  const links = linksOf(tables);
  const held = base.tables.some((table) => table.id === about);

  return (
    <NotebookPage
      title={t`Tables and links of ${{ name: base.name }}`}
      width="wide"
    >
      {base.tables.length === 0 ? (
        <EmptyState
          title={t`This base is empty.`}
          description={t`This base has no tables yet.`}
        />
      ) : (
        <>
          <div className="mt-3 mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="flex min-w-0 items-center gap-2">
              <Label htmlFor={aboutId}>{t`Show`}</Label>
              <Select
                id={aboutId}
                className="w-auto max-w-64 min-w-0"
                value={held ? about : ""}
                onChange={(event) =>
                  onAbout(event.target.value ? event.target.value : undefined)
                }
              >
                <option value="">{t`The whole base`}</option>
                {base.tables.map((table) => (
                  <option key={table.id} value={table.id}>
                    {t`${{ table: table.name }} and what it is linked to`}
                  </option>
                ))}
              </Select>
            </div>
            <label className="flex min-h-6 items-center gap-2 text-sm">
              <Checkbox
                checked={every}
                onChange={(event) => setEvery(event.target.checked)}
              />
              {t`Every field`}
            </label>
          </div>
          <Drawing
            baseId={baseId}
            tables={tables}
            links={links}
            every={every}
            key={about}
          />
          <WrittenLinks baseId={baseId} tables={tables} links={links} />
        </>
      )}
    </NotebookPage>
  );
}

function Drawing({
  baseId,
  tables,
  links,
  every,
}: {
  baseId: string;
  tables: readonly CatalogTable[];
  links: readonly DrawnLink[];
  every: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const sheet = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const [asked, setAsked] = useState<number>();
  /** The table pointed at, or the keyboard is on: its links stand out. */
  const [lit, setLit] = useState<string>();
  useLayoutEffect(() => {
    const element = sheet.current;
    if (!element) return;
    const measure = () => setRoom(element.clientWidth - 2 * EDGE);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const boxes = tables.map((table) => boxOf(table, links, every));
  const drawn = placed(boxes, linesOf(links), Math.max(room, BOX.width), GAPS);
  const byId = new Map(boxes.map((box) => [box.id, box]));
  const scale = asked ?? scaleFor(room, drawn.width);
  const percent = new Intl.NumberFormat(intlLocale(locale), {
    style: "percent",
  });
  const [closer, further] = [scaleBeside(scale, 1), scaleBeside(scale, -1)];
  const paths = links.flatMap((link) => {
    const path = pathOf(link, byId, drawn.places);
    const near = link.from.tableId === lit || link.to.tableId === lit;
    return path ? [{ id: link.id, path, near }] : [];
  });
  // The lines of the table pointed at are drawn over the others.
  paths.sort((a, b) => Number(a.near) - Number(b.near));

  return (
    <section aria-label={t`Diagram`} className="relative">
      <div
        ref={sheet}
        className="max-h-[70vh] cursor-grab overflow-auto rounded-md border border-border bg-background p-4 active:cursor-grabbing low:max-h-none"
        onPointerDown={carrySheet}
      >
        <div
          className="relative mx-auto"
          style={{
            width: drawn.width * scale,
            height: drawn.height * scale,
          }}
        >
          <div
            className="absolute top-0 left-0 origin-top-left"
            style={{
              width: drawn.width,
              height: drawn.height,
              transform: `scale(${scale})`,
            }}
          >
            <svg
              className="pointer-events-none absolute inset-0 overflow-visible"
              width={drawn.width}
              height={drawn.height}
              fill="none"
              stroke="currentColor"
              aria-hidden
            >
              {paths.map(({ id, path, near }) => (
                <path
                  key={id}
                  d={path}
                  className={near ? "text-primary" : "text-muted-foreground"}
                  strokeWidth={near ? 2.25 : 1.25}
                />
              ))}
            </svg>
            <ul aria-label={t`Tables`}>
              {boxes.map((box) => (
                <TableBox
                  key={box.id}
                  baseId={baseId}
                  box={box}
                  place={drawn.places.get(box.id) ?? { x: 0, y: 0 }}
                  lit={box.id === lit}
                  onLit={setLit}
                />
              ))}
            </ul>
          </div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
        {/* What the ends of a line say, which the list below says in words. */}
        <p
          aria-hidden
          className="flex flex-wrap gap-x-4 text-xs text-muted-foreground"
        >
          {[false, true].map((several) => (
            <span key={String(several)} className="flex items-center gap-1.5">
              <svg width="24" height="12" fill="none" stroke="currentColor">
                <path
                  d={`M0 6H24${mark({ x: 24, y: 6, way: -1 }, several)}`}
                  strokeWidth="1.25"
                />
              </svg>
              {several ? t`several rows` : t`one row`}
            </span>
          ))}
        </p>
        <div
          role="group"
          aria-label={t`Size of the diagram`}
          className="ml-auto flex items-center gap-1"
        >
          <span className="mr-1 text-xs text-muted-foreground tabular-nums">
            {percent.format(scale)}
          </span>
          <SizeButton
            label={t`Zoom out`}
            icon={Minus}
            onPress={
              further === undefined ? undefined : () => setAsked(further)
            }
          />
          <SizeButton
            label={t`Zoom in`}
            icon={Plus}
            onPress={closer === undefined ? undefined : () => setAsked(closer)}
          />
          <SizeButton
            label={t`Fit the width`}
            icon={Maximize2}
            onPress={
              asked === undefined ? undefined : () => setAsked(undefined)
            }
          />
        </div>
      </div>
    </section>
  );
}

function SizeButton({
  label,
  icon: Icon,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
  /** Unset where there is no further to go. */
  onPress: (() => void) | undefined;
}) {
  return (
    <Tooltip content={label}>
      <Button
        size="icon"
        variant="outline"
        aria-label={label}
        disabled={!onPress}
        onClick={onPress}
      >
        <Icon className="h-4 w-4" aria-hidden />
      </Button>
    </Tooltip>
  );
}

/** The sheet follows a mouse that drags it by where nothing is drawn. */
function carrySheet(event: PointerEvent<HTMLDivElement>) {
  const sheet = event.currentTarget;
  const on = event.target;
  if (
    event.pointerType !== "mouse" ||
    event.button !== 0 ||
    (on instanceof Element && on.closest("li") !== null)
  ) {
    return;
  }
  // On the sheet's own bars, the pointer moves them.
  const { left, top } = sheet.getBoundingClientRect();
  if (
    event.clientX - left > sheet.clientWidth ||
    event.clientY - top > sheet.clientHeight
  ) {
    return;
  }
  const from = {
    x: event.clientX + sheet.scrollLeft,
    y: event.clientY + sheet.scrollTop,
  };
  const follow = (move: globalThis.PointerEvent) =>
    sheet.scrollTo({ left: from.x - move.clientX, top: from.y - move.clientY });
  const leave = () => {
    sheet.removeEventListener("pointermove", follow);
    sheet.removeEventListener("pointerup", leave);
    sheet.removeEventListener("pointercancel", leave);
  };
  sheet.setPointerCapture(event.pointerId);
  sheet.addEventListener("pointermove", follow);
  sheet.addEventListener("pointerup", leave);
  sheet.addEventListener("pointercancel", leave);
}

function TableBox({
  baseId,
  box,
  place,
  lit,
  onLit,
}: {
  baseId: string;
  box: DrawnBox<CatalogTable>;
  place: { x: number; y: number };
  lit: boolean;
  onLit: (tableId: string | undefined) => void;
}) {
  const { t } = useLingui();
  const { table, fields, more } = box;
  return (
    <li
      className={cn(
        "absolute cursor-auto overflow-hidden rounded-md border bg-card",
        lit ? "border-primary" : "border-strong-border",
      )}
      style={{
        left: place.x,
        top: place.y,
        width: box.width,
        height: box.height,
      }}
      onPointerEnter={() => onLit(table.id)}
      onPointerLeave={() => onLit(undefined)}
      onFocus={() => onLit(table.id)}
      onBlur={() => onLit(undefined)}
    >
      <Link
        to="/b/$baseId/t/$tableId/{-$viewId}"
        params={tableAddress(baseId, table.id)}
        className="flex items-center gap-2 border-b border-rule bg-head px-2.5 text-sm font-semibold hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        style={{ height: BOX.head }}
      >
        <Table2 className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <span className="truncate">{table.name}</span>
      </Link>
      {fields.length > 0 ? (
        <ul>
          {fields.map((field) => (
            <li
              key={field.id}
              className="flex items-center gap-2 px-2.5 text-xs"
              style={{ height: BOX.field }}
            >
              <FieldIcon fieldType={field.fieldType} />
              <span className="truncate">{field.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {more > 0 ? (
        <p
          className="flex items-center px-2.5 text-xs text-muted-foreground"
          style={{ height: BOX.foot }}
        >
          {fields.length > 0
            ? t`${plural(more, { one: "# other field", other: "# other fields" })}`
            : t`${plural(more, { one: "# field", other: "# fields" })}`}
        </p>
      ) : null}
    </li>
  );
}

/** Each link in words: from which table, by which field, to which. */
function WrittenLinks({
  baseId,
  tables,
  links,
}: {
  baseId: string;
  tables: readonly CatalogTable[];
  links: readonly DrawnLink[];
}) {
  const { t } = useLingui();
  const byId = new Map(tables.map((table) => [table.id, table]));
  const labels = new Map(
    tables.flatMap((table) =>
      table.columns.map((column) => [column.id, column.label]),
    ),
  );
  const nameOf = (table: CatalogTable) => (
    <Link
      to="/b/$baseId/t/$tableId/{-$viewId}"
      params={tableAddress(baseId, table.id)}
      className="inline-flex min-h-6 min-w-0 items-center font-medium break-words hover:underline"
    >
      {table.name}
    </Link>
  );
  return (
    <section aria-label={t`Links`} className="mt-8 max-w-208">
      <h2 className={listHeading()}>{t`Links`}</h2>
      {links.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">
          {t`No table here is linked to another yet. A field “Link to rows” joins the rows of two tables.`}
        </p>
      ) : (
        <ul>
          {links.map(({ id, from, to, many }) => {
            const [one, two] = [byId.get(from.tableId), byId.get(to.tableId)];
            if (!one || !two) return null;
            const field = labels.get(from.columnId ?? "");
            const back = labels.get(to.columnId ?? "");
            return (
              <li key={id} className="border-b border-rule py-2 text-sm">
                <p className="flex flex-wrap items-center gap-x-2">
                  {nameOf(one)}
                  <ArrowRight
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  {nameOf(two)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {[
                    field,
                    many ? t`several rows` : t`one row`,
                    back && t`shown there in ${{ field: back }}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
