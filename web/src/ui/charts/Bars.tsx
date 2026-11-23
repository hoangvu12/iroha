import { useId, useMemo, type CSSProperties, type ReactNode } from "react";
import { Bar } from "./bklit/components/charts/bar";
import { BarChart } from "./bklit/components/charts/bar-chart";
import { Grid } from "./bklit/components/charts/grid";
import { useChartMotion } from "./motion";
import { AxisLabels, ColumnTargets, HatchDefs, HoverCard, ValueAxis } from "./parts";
import { cn } from "@/ui/cn";

export type ChartSeries = { key: string; label: string; color: string };
export type ChartRow = Record<string, number | null>;

export const SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)"] as const;
export const OTHER_COLOR = "var(--chart-5)";

/** Bklit's bar chart in Iroha's look: stacked or side by side, value labels on the grid, an unfinished bucket hatched, bars that open something when pressed. */
export function Bars({
  rows,
  labels,
  series,
  stacked = true,
  format,
  hatched,
  onBarClick,
  hover,
  target,
  refetching,
  aspectRatio = "4 / 1",
  ticks = 4,
  className,
}: {
  rows: ChartRow[];
  labels: string[];
  series: ChartSeries[];
  stacked?: boolean;
  format: (v: number) => string;
  hatched?: (index: number) => boolean;
  onBarClick?: (index: number, series: string, element: SVGRectElement) => void;
  hover?: (index: number) => ReactNode;
  target?: (index: number, style: CSSProperties) => ReactNode;
  refetching?: boolean;
  aspectRatio?: string;
  ticks?: number;
  className?: string;
}) {
  const motion = useChartMotion();
  const hatchId = `hatch-${useId().replace(/:/g, "")}`;
  const data = useMemo(() => rows.map((r, i) => ({ ...r, _x: String(i) })), [rows]);
  return (
    <div
      className={cn("transition-opacity duration-fade ease-out", className)}
      style={{ opacity: refetching ? "var(--chart-refetching)" : 1, transitionDelay: refetching ? "var(--duration-fade)" : "0ms" }}
    >
      <BarChart
        data={data}
        xDataKey="_x"
        stacked={stacked}
        stackGap={stacked ? 2 : 0}
        valueTicks={ticks}
        barGap={stacked ? 0.42 : 0.3}
        aspectRatio={aspectRatio}
        animationDuration={motion.enterMs}
        enterTransition={motion.enter}
        margin={{ top: 12, right: 4, bottom: 32, left: 48 }}
      >
        <HatchDefs id={hatchId} />
        <Grid horizontal numTicksRows={ticks} stroke="var(--chart-grid)" strokeDasharray="3,4" fadeHorizontal={false} />
        {series.map((s) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            fill={s.color}
            stroke={s.color}
            lineCap={1}
            stackGap={stacked ? 2 : 0}
            groupGap={2}
            staggerDelay={0}
            fadedOpacity={0.3}
            animationType={motion.reduced ? "fade" : "grow"}
            morphTransition={motion.reduced ? undefined : motion.morph}
            hatched={hatched}
            hatchFill={`url(#${hatchId})`}
            onBarClick={onBarClick && ((i, el) => onBarClick(i, s.key, el))}
          />
        ))}
        <ValueAxis key="values" ticks={ticks} format={format} />
        <AxisLabels key="labels" labels={labels} />
        {hover && <HoverCard key="hover" render={hover} />}
        {target && <ColumnTargets key="targets" render={target} />}
      </BarChart>
    </div>
  );
}
