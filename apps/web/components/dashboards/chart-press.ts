import type { ECharts, ECElementEvent } from "echarts/core";

/** A press as the drawing's own layer tells it. */
type Press = {
  offsetX: number;
  offsetY: number;
  event?: { zrByTouch?: boolean };
};

/**
 * Hears which category of a chart is pressed, and which series: below zero
 * where none is. A bar is pressed itself. A curve is pressed anywhere in its
 * plot, at the category its values are then shown of. A finger is left out:
 * its press is what shows a mark's values there.
 */
export function listenToPresses(
  chart: ECharts,
  curve: boolean,
  onPress: (
    at: number,
    series: number,
    /** Where in the drawing, in pixels. */
    point: { x: number; y: number },
  ) => void,
): () => void {
  // The press last told by a mark, which the plot under it hears after. Its
  // target would not tell: the fill under a curve is one, and no mark.
  let told: unknown;
  const onMark = (mark: ECElementEvent) => {
    const press = mark.event as Press | undefined;
    if (press?.event?.zrByTouch || mark.componentType !== "series") return;
    told = press;
    onPress(mark.dataIndex, Number(mark.seriesId), {
      x: press?.offsetX ?? 0,
      y: press?.offsetY ?? 0,
    });
  };
  const inPlot = ({ offsetX, offsetY }: Press) =>
    chart.containPixel("grid", [offsetX, offsetY]);
  const onPlot = (press: Press) => {
    if (press === told || press.event?.zrByTouch || !inPlot(press)) return;
    const at = chart.convertFromPixel({ xAxisIndex: 0 }, press.offsetX);
    if (Number.isInteger(at)) {
      onPress(at, -1, { x: press.offsetX, y: press.offsetY });
    }
  };
  // A bar says by itself that it is pressed; the plot of a curve does not.
  const onMove = (press: Press) => {
    if (inPlot(press)) chart.getZr().setCursorStyle("pointer");
  };
  chart.on("click", onMark);
  if (curve) {
    chart.getZr().on("click", onPlot);
    chart.getZr().on("mousemove", onMove);
  }
  return () => {
    // Its drawing may be gone first.
    if (chart.isDisposed()) return;
    chart.off("click", onMark);
    chart.getZr().off("click", onPlot);
    chart.getZr().off("mousemove", onMove);
  };
}
