import { useMemo, type ReactNode } from "react";
import { curveMonotoneX } from "d3-shape";
import { Grid } from "./bklit/components/charts/grid";
import { Line, LineChart } from "./bklit/components/charts/line-chart";
import { Scatter, ScatterChart } from "./bklit/components/charts/scatter-chart";
import { ChartTooltip } from "./bklit/components/charts/tooltip";
import type { ChartRow, ChartSeries } from "./Bars";
import { useChartMotion } from "./motion";
import { AxisLabels, LoneDots, ValueAxis } from "./parts";
import { cn } from "@/ui/cn";

/** Bklit's line and scatter charts over buckets in time, in Iroha's look. `rows[i]` belongs to `dates[i]`. */
export function SeriesChart({
  kind,
  rows,
  dates,
  labels,
  series,
  format,
  tooltip,
  refetching,
  aspectRatio = "4 / 1",
  ticks = 4,
}: {
  kind: "line" | "dot";
  rows: ChartRow[];
  dates: Date[];
  labels: string[];
  series: ChartSeries[];
  format: (v: number) => string;
  tooltip?: (index: number) => ReactNode;
  refetching?: boolean;
  aspectRatio?: string;
  ticks?: number;
}) {
  const motion = useChartMotion();
  const data = useMemo(() => rows.map((r, i) => ({ ...r, date: dates[i] })), [rows, dates]);
  const margin = { top: 12, right: 12, bottom: 32, left: 48 };
  const parts = (
    <>
      <Grid key="grid" horizontal numTicksRows={ticks} stroke="var(--chart-grid)" strokeDasharray="3,4" fadeHorizontal={false} />
      <ValueAxis key="values" ticks={ticks} format={format} />
      <AxisLabels key="labels" labels={labels} />
      {tooltip && (
        <ChartTooltip
          key="tooltip"
          showDatePill={false}
          damping={0}
          animateSize={false}
          indicatorDasharray="3,3"
          indicatorFadeEdges="none"
          dotSize={4}
          dotHaloScale={0}
          content={({ index }) => <div className="px-3 py-2.5 text-[13px] text-fg">{tooltip(index)}</div>}
        />
      )}
    </>
  );
  return (
    <div
      className={cn("transition-opacity duration-fade ease-out")}
      style={{ opacity: refetching ? "var(--chart-refetching)" : 1, transitionDelay: refetching ? "var(--duration-fade)" : "0ms" }}
    >
      {kind === "line" ? (
        <LineChart
          data={data}
          aspectRatio={aspectRatio}
          margin={margin}
          animationDuration={motion.enterMs}
          enterTransition={motion.enter}
          yDomainTweenDuration={motion.reduced ? 0 : 250}
          style={{ touchAction: "pan-y" }}
        >
          {series.map((s) => (
            <Line key={s.key} dataKey={s.key} stroke={s.color} strokeWidth={2} curve={curveMonotoneX} fadeEdges={false} showHighlight={false} />
          ))}
          <LoneDots key="lone" series={series} />
          {parts}
        </LineChart>
      ) : (
        <ScatterChart data={data} aspectRatio={aspectRatio} margin={margin} animationDuration={motion.enterMs} enterTransition={motion.enter}>
          {series.map((s) => (
            <Scatter key={s.key} dataKey={s.key} fill={s.color} />
          ))}
          {parts}
        </ScatterChart>
      )}
    </div>
  );
}
