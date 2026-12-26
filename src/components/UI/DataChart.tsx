import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type TouchEvent } from 'react';
import { axisTicks, curvePath } from './chartGeometry';

export interface ChartSeries {
  kind: 'bar' | 'line';
  /** Name shown in the legend, which appears when there is more than one series. */
  name: string;
  values: Array<number | null>;
  /** CSS colour, normally a `--chart-*` token. */
  color: string;
  fromZero?: boolean;
  /** Radius of the line points. */
  dot?: number;
  formatTick: (value: number) => string;
  describe: (index: number) => string;
}

interface Props {
  ariaLabel: string;
  labels: string[];
  /** One series, or two: the first reads on the left axis, the second on the right. */
  series: [ChartSeries] | [ChartSeries, ChartSeries];
  titleOf: (index: number) => string;
  onSelect?: (index: number) => void;
}

const FONT_SIZE = 12;
/** Advance of the fixed-width font: label sizes are known without measuring them. */
const CHAR_WIDTH = FONT_SIZE * 0.6;
const LABEL_TILT = 50;
const MAX_DATE_LABELS = 7;
const textWidth = (texts: string[]) => Math.max(0, ...texts.map(text => text.length)) * CHAR_WIDTH;

/** Bars and lines drawn as SVG: colours, font and reduced motion come from the stylesheet. */
export default function DataChart({ ariaLabel, labels, series, titleOf, onSelect }: Props) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [[width, height], setSize] = useState([320, 240]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [selected, setSelected] = useState<number | null>(null);

  useLayoutEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    const measure = () => {
      // A kept-alive tab measures zero while hidden: keep the last real size.
      if (plot.clientWidth && plot.clientHeight) setSize([plot.clientWidth, plot.clientHeight]);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(plot);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (selected === null) return;
    const close = (event: PointerEvent) => {
      if (!plotRef.current?.contains(event.target as Node)) setSelected(null);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [selected]);

  const banded = series.some(item => item.kind === 'bar');
  const axes = series.flatMap((item, side) => {
    if (hidden.includes(item.name)) return [];
    const ticks = axisTicks(item.values, item.fromZero ?? false);
    return [{ ...item, right: side === 1, ticks, tickLabels: ticks.map(item.formatTick) }];
  });
  const labelWidth = textWidth(labels);
  const left = Math.max(0, ...axes.filter(axis => !axis.right).map(axis => textWidth(axis.tickLabels))) + 8;
  const right = width - Math.max(banded ? 0 : labelWidth / 2, ...axes.filter(axis => axis.right).map(axis => textWidth(axis.tickLabels) + 8));
  const band = (right - left) / Math.max(1, banded ? labels.length : labels.length - 1);
  // Week labels tilt before being skipped; a daily series only shows a few dates.
  const tilted = banded && labelWidth + 6 > band;
  const labelStep = Math.max(1, Math.ceil((tilted ? FONT_SIZE * 1.6 : labelWidth + 8) / band), banded ? 1 : Math.ceil(labels.length / MAX_DATE_LABELS));
  const top = FONT_SIZE / 2 + 2;
  const bottom = height - (tilted ? labelWidth * Math.sin(LABEL_TILT * Math.PI / 180) + FONT_SIZE : FONT_SIZE + 12);

  const xOf = (index: number) => left + band * (banded ? index + 0.5 : index);
  const yOf = (axis: typeof axes[number], value: number) => {
    const min = axis.ticks[0];
    return bottom - (value - min) / (axis.ticks[axis.ticks.length - 1] - min) * (bottom - top);
  };

  const barsOnly = series.every(item => item.kind === 'bar');
  const indexAt = (clientX: number, clientY: number): number | null => {
    const box = plotRef.current?.getBoundingClientRect();
    if (!box) return null;
    const x = clientX - box.left;
    const y = clientY - box.top;
    if (x < left || x > right || y < top || y > bottom) return null;
    let nearest: number | null = null;
    // Days without a value are skipped, so the closest recorded one answers.
    labels.forEach((_, index) => {
      if (axes.every(axis => axis.values[index] == null)) return;
      if (nearest === null || Math.abs(xOf(index) - x) < Math.abs(xOf(nearest) - x)) nearest = index;
    });
    if (nearest === null || !barsOnly) return nearest;
    const onBar = Math.abs(xOf(nearest) - x) <= band * 0.36 && y > yOf(axes[0], axes[0].values[nearest] ?? 0);
    return onBar ? nearest : null;
  };
  const point = (event: MouseEvent) => setSelected(indexAt(event.clientX, event.clientY));
  const touch = (event: TouchEvent) => setSelected(indexAt(event.touches[0].clientX, event.touches[0].clientY));
  const choose = (event: MouseEvent) => {
    const index = indexAt(event.clientX, event.clientY);
    if (index !== null) onSelect?.(index);
  };

  const shown = selected === null ? [] : axes.filter(axis => axis.values[selected] != null);
  const tipX = selected === null ? 0 : xOf(selected);
  const tipY = selected === null ? 0 : shown.reduce((sum, axis) => sum + yOf(axis, axis.values[selected]!), 0) / Math.max(1, shown.length);

  return (
    <div className="data-chart">
      {series.length > 1 && <div className="data-chart-legend">
        {series.map(item => {
          const visible = !hidden.includes(item.name);
          return <button key={item.name} type="button" aria-pressed={visible}
            onClick={() => setHidden(visible ? [...hidden, item.name] : hidden.filter(name => name !== item.name))}>
            <span className="data-chart-swatch" style={{ background: item.color }} />{item.name}
          </button>;
        })}
      </div>}
      <div className="data-chart-plot" ref={plotRef} onMouseMove={point} onMouseLeave={() => setSelected(null)} onTouchStart={touch} onTouchMove={touch} onClick={choose}>
        <svg role="img" aria-label={ariaLabel} width={width} height={height} fontSize={FONT_SIZE}>
          {axes.map(axis => <g key={axis.name} fill={axis.right ? axis.color : undefined} textAnchor={axis.right ? 'start' : 'end'}>
            {axis.ticks.map((tick, index) => <g key={tick}>
              {!axis.right && <line x1={left} x2={right} y1={yOf(axis, tick)} y2={yOf(axis, tick)} />}
              <text x={axis.right ? right + 8 : left - 8} y={yOf(axis, tick)} dy="0.35em">{axis.tickLabels[index]}</text>
            </g>)}
          </g>)}
          {labels.map((label, index) => index % labelStep === 0 && <text key={index} textAnchor={tilted ? 'end' : 'middle'}
            transform={`translate(${xOf(index)} ${bottom + FONT_SIZE + (tilted ? 4 : 8)})${tilted ? ` rotate(-${LABEL_TILT})` : ''}`}>{label}</text>)}
          <g key={`${labels[0]} ${labels.length}`} className="data-chart-marks" style={{ transformOrigin: `0 ${bottom}px` }}>
            {axes.map(axis => {
              const points = axis.values.flatMap((value, index) => value == null ? [] : [{ index, value, x: xOf(index), y: yOf(axis, value) }]);
              if (axis.kind === 'bar') return <g key={axis.name} fill={axis.color}>
                {points.map(item => <rect key={item.index} data-value={item.value} x={item.x - band * 0.36} width={band * 0.72} y={item.y} height={bottom - item.y} />)}
              </g>;
              return <g key={axis.name} stroke={axis.color} fill={axis.color} strokeWidth={2}>
                <path d={curvePath(points, top, bottom)} fill="none" strokeWidth={2.5} />
                {points.map(item => <circle key={item.index} data-value={item.value} cx={item.x} cy={item.y}
                  r={item.index === selected ? (axis.dot ?? 4) + 2 : axis.dot ?? 4}
                  className={item.index === selected || axis.right ? 'is-hollow' : undefined} />)}
              </g>;
            })}
          </g>
        </svg>
        {/* Sliding the box by the same share as the point keeps it inside the chart. */}
        {selected !== null && shown.length > 0 && <div className="data-chart-tip" aria-hidden="true" style={{
          left: tipX, transform: `translateX(-${tipX / width * 100}%)`,
          ...(tipY > height / 2 ? { bottom: height - tipY + 12 } : { top: tipY + 12 }),
        }}>
          <strong>{titleOf(selected)}</strong>
          {shown.map(axis => <div key={axis.name}>
            {series.length > 1 && <span className="data-chart-swatch" style={{ background: axis.color }} />}{axis.describe(selected)}
          </div>)}
        </div>}
      </div>
    </div>
  );
}
