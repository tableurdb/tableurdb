import { Loading, SkeletonRows } from "@tableurdb/ui";
import { RowsError } from "../grid/rows-error";
import { CalendarView } from "../views/calendar-view";
import { FormView } from "../views/form-view";
import { GalleryView } from "../views/gallery-view";
import { KanbanView } from "../views/kanban-view";
import { ListView } from "../views/list-view";
import { MapView } from "../views/map-view";
import { TimelineView } from "../views/timeline-view";
import type { ViewProps } from "../views/view-common";
import type { useViewRows } from "./use-view-rows";

/**
 * A view that draws its rows as cards, days, a timeline, a form or a map:
 * every view but the grid, which reads its rows as it scrolls. Each waits
 * for its rows, and says why they could not be read. A form does not wait
 * for a page of rows it does not draw. A calendar and a timeline read
 * others at each step through time: they keep their bar, with the button
 * just pressed in it, and wait inside.
 */
export function RowViews(props: {
  viewType: string;
  viewId: string | undefined;
  view: ViewProps;
  read: ReturnType<typeof useViewRows>;
  /** A client's table, whose fields an administrator may bring in line. */
  clientTableId: string | undefined;
  /** Whether the person may add rows: a form does nothing else. */
  canAdd: boolean;
  /** Whether the person may change the view: a form's fields and copy. */
  canDesign: boolean;
}) {
  const { view, read } = props;
  const { rows } = read;
  const form = props.viewType === "form";
  const periods =
    props.viewType === "calendar" || props.viewType === "timeline";
  if (!form && rows.error) {
    return (
      <RowsError
        error={rows.error}
        onRetry={rows.refresh}
        tableId={props.clientTableId}
      />
    );
  }
  if (!form && !periods && rows.loading) {
    return (
      <Loading className="flex-1 overflow-hidden p-3">
        <SkeletonRows rows={12} columns={6} />
      </Loading>
    );
  }
  let body;
  switch (props.viewType) {
    case "kanban":
      body = <KanbanView {...view} />;
      break;
    case "gallery":
      body = <GalleryView {...view} />;
      break;
    case "list":
      body = <ListView {...view} />;
      break;
    case "calendar":
      body = (
        <CalendarView
          {...view}
          loading={rows.loading}
          today={read.today}
          focus={read.calendarFocus}
          onFocus={read.setCalendarFocus}
          pickedDay={read.pickedDay}
          onPickDay={read.setPickedDay}
          weekendCount={read.weekendCount}
          uncounted={read.daysUncounted}
          countsFailed={read.dayCountsFailed}
          countsError={read.dayCountsError}
          undated={read.undated}
          {...(props.viewId ? { viewId: props.viewId } : {})}
        />
      );
      break;
    case "timeline":
      body = (
        <TimelineView
          {...view}
          loading={rows.loading}
          focus={read.timelineFocus}
          onFocus={read.setTimelineFocus}
          undated={read.undated}
        />
      );
      break;
    case "form":
      body = (
        <FormView
          // Another form of the table begins anew: its own answers, its own trial.
          key={props.viewId}
          {...view}
          canEdit={props.canAdd}
          canDesign={props.canDesign}
          {...(props.viewId ? { viewId: props.viewId } : {})}
        />
      );
      break;
    default:
      body = <MapView {...view} />;
  }
  return body;
}
