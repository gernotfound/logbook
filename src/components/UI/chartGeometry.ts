export interface ChartPoint { x: number; y: number }

const MAX_TICKS = 11;

/** Rounds a step up to 1, 2, 5 or 10 times a power of ten. */
function niceStep(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  const fraction = value / power;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
}

/** Evenly spaced round values covering the data; the first and last are the axis limits. */
export function axisTicks(values: ReadonlyArray<number | null>, fromZero: boolean): number[] {
  const known = values.filter((value): value is number => value !== null && Number.isFinite(value));
  let min = known.length ? Math.min(...known) : 0;
  let max = known.length ? Math.max(...known) : 1;
  if (fromZero) {
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  if (min === max) {
    // A flat series still needs a visible range around its only value.
    const margin = Math.abs(max * 0.05) || 1;
    max += margin;
    if (!fromZero) min -= margin;
  }
  let step = niceStep((max - min) / (MAX_TICKS - 1));
  const spaces = Math.ceil(max / step) - Math.floor(min / step);
  if (spaces > MAX_TICKS - 1) step = niceStep(spaces * step / (MAX_TICKS - 1));
  const first = Math.floor(min / step);
  const last = Math.ceil(max / step);
  // Multiplying a decimal step leaves binary noise such as 80.60000000000001.
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)));
}

const CURVE_TENSION = 0.35;

/** Smooth line through the points; its handles never leave the plot height. */
export function curvePath(points: readonly ChartPoint[], top: number, bottom: number): string {
  const cap = (y: number) => Math.min(bottom, Math.max(top, y));
  const at = (x: number, y: number) => `${x.toFixed(1)} ${y.toFixed(1)}`;
  const handles = points.map((point, index) => {
    const previous = points[index - 1] ?? point;
    const next = points[index + 1] ?? point;
    const before = Math.hypot(point.x - previous.x, point.y - previous.y);
    const after = Math.hypot(next.x - point.x, next.y - point.y);
    const total = before + after || 1;
    const dx = CURVE_TENSION * (next.x - previous.x) / total;
    const dy = CURVE_TENSION * (next.y - previous.y) / total;
    return {
      before: at(point.x - dx * before, cap(point.y - dy * before)),
      after: at(point.x + dx * after, cap(point.y + dy * after)),
    };
  });
  return points.map((point, index) => index === 0
    ? `M${at(point.x, point.y)}`
    : `C${handles[index - 1].after} ${handles[index].before} ${at(point.x, point.y)}`).join('');
}
