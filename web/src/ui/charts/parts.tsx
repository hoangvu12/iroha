import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import { useChart, useChartPortalContainer, useChartStable } from "./bklit/components/charts/chart-context";
import { cn } from "@/ui/cn";

type Overlay = { __isPostOverlay?: boolean };

/** Value labels left of the plot, on the grid's lines. */
export function ValueAxis({ ticks = 4, format }: { ticks?: number; format: (v: number) => string }) {
  const { yScale, containerRef, margin } = useChartStable();
  const container = useChartPortalContainer(containerRef);
  if (!yScale || !container) return null;
  return createPortal(
    <div aria-hidden className="pointer-events-none absolute inset-0">
      {yScale.ticks(ticks).map((t) => (
        <span
          key={t}
          className="absolute -translate-x-full -translate-y-1/2 whitespace-nowrap text-xs leading-none tabular text-chart-label"
          style={{ left: margin.left - 12, top: margin.top + yScale(t) }}
        >
          {format(t)}
        </span>
      ))}
    </div>,
    container,
  );
}
(ValueAxis as Overlay).__isPostOverlay = true;

function useColumnX(): (i: number) => number {
  const { barScale, bandWidth, barXAccessor, xScale, xAccessor, data } = useChartStable();
  return (i: number) => {
    const d = data[i];
    if (!d) return 0;
    if (barScale && barXAccessor) return (barScale(barXAccessor(d)) ?? 0) + (bandWidth ?? 0) / 2;
    return xScale(xAccessor(d));
  };
}

/** A dot for each value with no value either side of it: a line breaks at missing values, so alone it would draw nothing there. */
export function LoneDots({ series }: { series: { key: string; color: string }[] }) {
  const { xScale, xAccessor, yScale, data } = useChartStable();
  if (!yScale) return null;
  const at = (i: number, key: string) => {
    const v = data[i]?.[key];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  return (
    <g aria-hidden>
      {series.flatMap((s) =>
        data.map((d, i) => {
          const v = at(i, s.key);
          if (v === null || at(i - 1, s.key) !== null || at(i + 1, s.key) !== null) return null;
          return <circle key={`${s.key}-${i}`} data-lone={s.key} cx={xScale(xAccessor(d))} cy={yScale(v)} r={3} fill={s.color} />;
        }),
      )}
    </g>
  );
}

/** Roughly the room one label under the plot needs, gap included, so labels never run together. */
export const LABEL_SPACE = 56;

/** How many labels fit under a plot this wide, at most `max`. */
export function labelsThatFit(innerWidth: number, max = 12): number {
  return Math.max(2, Math.min(max, Math.floor(innerWidth / LABEL_SPACE)));
}

/** Labels under the plot, as many as fit; the hovered column's label stands out. */
export function AxisLabels({ labels, max = 12 }: { labels: string[]; max?: number }) {
  const { containerRef, margin, height, width, tooltipData, data } = useChart();
  const container = useChartPortalContainer(containerRef);
  const xOf = useColumnX();
  if (!container) return null;
  const step = Math.max(1, Math.ceil(data.length / labelsThatFit(width - margin.left - margin.right, max)));
  const hovered = tooltipData?.index ?? null;
  return createPortal(
    <div aria-hidden className="pointer-events-none absolute inset-0">
      {labels.map((label, i) => {
        const last = i === labels.length - 1;
        if (!last && (i % step !== 0 || labels.length - 1 - i < step / 2)) return null;
        return (
          <span
            key={i}
            className={cn("absolute -translate-x-1/2 whitespace-nowrap text-xs tabular", i === hovered ? "font-medium text-fg" : "text-fg-muted")}
            style={{ left: margin.left + xOf(i), top: height - margin.bottom + 10 }}
          >
            {label}
          </span>
        );
      })}
    </div>,
    container,
  );
}
(AxisLabels as Overlay).__isPostOverlay = true;

/** A card beside the hovered column, shown at once with no slide. */
export function HoverCard({ render }: { render: (index: number) => ReactNode }) {
  const { containerRef, margin, width, tooltipData, bandWidth } = useChart();
  const container = useChartPortalContainer(containerRef);
  const xOf = useColumnX();
  if (!container || !tooltipData) return null;
  const i = tooltipData.index;
  const x = margin.left + xOf(i);
  const half = (bandWidth ?? 0) / 2 + 8;
  const flip = x > width * 0.62;
  return createPortal(
    <div
      aria-hidden
      className="pointer-events-none absolute z-10 w-max min-w-44 max-w-72 rounded-lg border border-border bg-elevated px-3 py-2.5 text-[13px] text-fg shadow-elevated"
      style={{ top: margin.top, left: flip ? undefined : x + half, right: flip ? width - x + half : undefined }}
    >
      {render(i)}
    </div>,
    container,
  );
}
(HoverCard as Overlay).__isPostOverlay = true;

/** Diagonal stripes in the page background, laid over a bar to say its bucket isn't over yet. */
export function HatchDefs({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width={6} height={6} fill="transparent" />
        <line x1={0} y1={0} x2={0} y2={6} stroke="var(--chart-background)" strokeWidth={2.5} strokeOpacity={0.75} />
      </pattern>
    </defs>
  );
}

/** One element over each column, for the keyboard and screen readers: the chart's SVG itself is hidden from them. */
export function ColumnTargets({ render }: { render: (index: number, style: CSSProperties) => ReactNode }) {
  const { containerRef, margin, innerHeight, data, bandWidth } = useChartStable();
  const container = useChartPortalContainer(containerRef);
  const xOf = useColumnX();
  if (!container) return null;
  const w = bandWidth ?? 0;
  return createPortal(
    <div className="pointer-events-none absolute inset-0">
      {data.map((_, i) => render(i, { position: "absolute", left: margin.left + xOf(i) - w / 2 - 4, top: margin.top - 4, width: w + 8, height: innerHeight + 8 }))}
    </div>,
    container,
  );
}
(ColumnTargets as Overlay).__isPostOverlay = true;
