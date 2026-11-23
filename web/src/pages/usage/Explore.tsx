import { useMemo, type ReactNode } from "react";
import { Download } from "lucide-react";
import { useIsPhone } from "@/lib/media";
import type { FilterOptions } from "@/pages/requests/api";
import { Button } from "@/ui/Button";
import { Bars, type ChartRow } from "@/ui/charts/Bars";
import { SeriesChart } from "@/ui/charts/Series";
import { cn } from "@/ui/cn";
import { columnsFor, DataTable, type DataColumn } from "@/ui/DataTable";
import { Segmented } from "@/ui/Segmented";
import { Select } from "@/ui/Select";
import { Skeleton } from "@/ui/Skeleton";
import { ErrorState } from "@/ui/States";
import { useExplore, type Explore, type Group, type Metric, type Percentile, type Rollup } from "./api";
import { AddFilter, FilterChips, Swatch } from "./bits";
import { exploreChart, groupLabel, type ExploreModel } from "./chart-data";
import { downloadCsv, toCsv } from "./csv";
import { additive, bucketLabels, bucketTitle, metricAxis, metricValue, unfinished } from "./format";
import { SAMPLE_EXPLORE } from "./samples";
import { NoTraffic, trafficOf, useReportHistory } from "./states";
import { CHART_KINDS, GROUPS, hasPercentile, METRICS, PERCENTILES, type RangeOption, ROLLUPS, type ChartKind, type UsageUrl } from "./url-state";

type Props = { url: UsageUrl; range: RangeOption; options?: FilterOptions; onHistory: (days: number) => void };

const ALL = "all";
const sameTime = (a: string, b: string) => Date.parse(a) === Date.parse(b);
const metricLabel = (m: Metric) => METRICS.find((x) => x.id === m)!.label;
const groupName = (g?: Group | "") => GROUPS.find((x) => x.id === (g ?? ""))?.label ?? "";
const UNIT: Record<Metric, string> = { cost: " (USD)", requests: "", tokens: "", failed: "", success_rate: " (fraction)", cache_hit_rate: " (fraction)", duration: " (ms)", first_byte: " (ms)" };
const ROLLUP_PHRASE: Record<Rollup, string> = { hour: "per hour", day: "per day", week: "per week", none: "over the whole range" };

/** "Duration P90 by Provider, per day" */
export function exploreTitle(metric: Metric, percentile: Percentile | undefined, group: Group | "" | undefined, rollup: Rollup): string {
  let s = metricLabel(metric);
  if (hasPercentile(metric)) s += ` P${percentile ?? 50}`;
  if (group) s += ` by ${groupName(group)}`;
  return `${s}, ${ROLLUP_PHRASE[rollup]}`;
}

export type ExploreTable = { header: string[]; rows: (string | number | null)[][] };

/** The legend table as plain values, in the order it shows: group, the whole range, then each bucket. */
export function exploreTable(e: Explore, model: ExploreModel, range: RangeOption): ExploreTable {
  const what = `${metricLabel(e.metric)}${hasPercentile(e.metric) ? ` P${e.percentile ?? 50}` : ""}${UNIT[e.metric]}`;
  const header = [groupName(e.group) || "Requests", `${what}, ${range.short}`, "Requests", ...model.buckets];
  const rows = e.rows.map((r) => [groupLabel(r.group, e.group), r.value, r.requests, ...model.buckets.map((b) => e.series.find((p) => p.group === r.group && sameTime(p.bucket, b))?.value ?? null)]);
  return { header, rows };
}

export function ExploreTab({ url, range, options, onHistory }: Props) {
  const phone = useIsPhone();
  const query = url.exploreQuery(range.since);
  const q = useExplore(query);
  useReportHistory(q.data?.range, onHistory);
  const kind: ChartKind = query.rollup === "none" ? "bar" : url.chart;

  return (
    <>
      <QueryRow url={url} rollup={query.rollup!} kind={kind} onExport={q.data ? () => exportCsv(q.data!, range) : undefined} phone={phone} />
      <FilterChips url={url} add={<AddFilter url={url} options={options} />} />
      {q.isError && !q.data ? (
        <ErrorState title="Couldn't run this query" error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <Skeleton data={q.data} sample={SAMPLE_EXPLORE} id={phone ? "usage-explore:phone" : "usage-explore"} label="Loading the chart" hold="long">
          {(e) => {
            const requests = e.rows.reduce((a, r) => a + r.requests, 0);
            const traffic = trafficOf(requests, e.range, url);
            if (traffic !== "some") return <NoTraffic kind={traffic} url={url} range={range} historyDays={e.range.history_days} />;
            return <ExploreBody e={e} kind={kind} range={range} phone={phone} refetching={q.isPlaceholderData} />;
          }}
        </Skeleton>
      )}
    </>
  );
}

function exportCsv(e: Explore, range: RangeOption) {
  const t = exploreTable(e, exploreChart(e, e.metric), range);
  downloadCsv(`iroha-${e.metric}${e.group ? `-by-${e.group}` : ""}-${range.id}.csv`, toCsv(t.header, t.rows));
}

function Pick({ width, children }: { width: string; children: ReactNode }) {
  return <div className={cn("shrink-0", width)}>{children}</div>;
}

function QueryRow({ url, rollup, kind, onExport, phone }: { url: UsageUrl; rollup: Rollup; kind: ChartKind; onExport?: () => void; phone: boolean }) {
  const word = "text-[14px] text-fg-muted";
  return (
    <div className={cn("mb-3 flex flex-wrap items-center gap-2", !phone && "-mt-1")}>
      <Pick width="w-36">
        <Select
          aria-label="Metric"
          value={url.metric}
          onValueChange={(v) => url.setExplore({ metric: v === "cost" ? undefined : v })}
          items={METRICS.map((m) => ({ value: m.id, label: m.label }))}
        />
      </Pick>
      {hasPercentile(url.metric) && (
        <Pick width="w-20">
          <Select
            aria-label="Percentile"
            value={String(url.percentile)}
            onValueChange={(v) => url.setExplore({ p: v === "50" ? undefined : v })}
            items={PERCENTILES.map((p) => ({ value: String(p), label: `P${p}` }))}
          />
        </Pick>
      )}
      <span className={word}>by</span>
      <Pick width="w-40">
        <Select
          aria-label="Group by"
          value={url.group ?? ALL}
          onValueChange={(v) => url.setExplore({ group: v === "model" ? undefined : v === ALL ? "" : v })}
          items={GROUPS.map((g) => ({ value: g.id || ALL, label: g.label }))}
        />
      </Pick>
      <span className={word}>per</span>
      <Pick width="w-36">
        <Select aria-label="Per" value={rollup} onValueChange={(v) => url.setExplore({ per: v })} items={ROLLUPS.map((r) => ({ value: r.id, label: r.label }))} />
      </Pick>
      <div className={cn("flex items-center gap-2", phone ? "w-full justify-between" : "ml-auto")}>
        {rollup !== "none" && (
          <Segmented<ChartKind> label="Chart" value={kind} onChange={(v) => url.setExplore({ chart: v === "bar" ? undefined : v })} items={CHART_KINDS.map((c) => ({ value: c.id, label: c.label }))} />
        )}
        <Button icon={Download} onClick={onExport} disabled={!onExport}>
          Export CSV
        </Button>
      </div>
    </div>
  );
}

function ExploreBody({ e, kind, range, phone, refetching }: { e: Explore; kind: ChartKind; range: RangeOption; phone: boolean; refetching: boolean }) {
  const model = useMemo(() => exploreChart(e, e.metric), [e]);
  const whole = e.rollup === "none";
  const format = metricAxis(e.metric);
  const value = (v: number | null | undefined) => metricValue(e.metric, v);
  const labels = useMemo(() => bucketLabels(model.buckets, e.rollup, e.range.to, phone), [model.buckets, e.rollup, e.range.to, phone]);
  const last = model.buckets.length - 1;
  const hatched = (i: number) => !whole && i === last && unfinished(model.buckets[i], e.rollup, e.range.to);

  const hover = (i: number) => {
    const row = model.rows[i];
    const items = model.series.map((s) => ({ ...s, v: row[s.key] })).sort((a, b) => (b.v ?? -1) - (a.v ?? -1));
    return (
      <>
        <p className="mb-1.5 font-medium">{whole ? range.label : bucketTitle(model.buckets[i], e.rollup)}</p>
        <ul className="space-y-0.5">
          {items.map((s) => (
            <li key={s.key} className="flex items-center gap-2">
              <Swatch color={s.color} className="rounded-full" />
              <span className="min-w-0 flex-1 truncate text-fg-muted">{s.label}</span>
              <span className="tabular font-medium">{value(s.v)}</span>
            </li>
          ))}
        </ul>
      </>
    );
  };

  const wholeRows: ChartRow[] = whole ? model.series.map((s) => Object.fromEntries(model.series.map((x) => [x.key, x.key === s.key ? (model.rows[0][s.key] ?? null) : 0]))) : [];
  const aspect = phone ? "4 / 3" : "3.4 / 1";

  return (
    <>
      <div className="rounded-xl border border-border px-3 pb-4 pt-4 md:px-5">
        <h2 className="mb-3 text-[15px] font-semibold">{exploreTitle(e.metric, e.percentile, e.group, e.rollup)}</h2>
        {whole ? (
          <Bars rows={wholeRows} labels={model.series.map((s) => s.label)} series={model.series} format={format} refetching={refetching} aspectRatio={aspect} hover={phone ? undefined : (i) => hoverWhole(i)} />
        ) : kind === "bar" ? (
          <Bars
            rows={model.rows}
            labels={labels}
            series={model.series}
            stacked={additive(e.metric)}
            format={format}
            hatched={hatched}
            refetching={refetching}
            aspectRatio={aspect}
            hover={phone ? undefined : hover}
          />
        ) : (
          <SeriesChart
            kind={kind}
            rows={model.rows}
            dates={model.buckets.map((b) => new Date(b))}
            labels={labels}
            series={model.series}
            format={format}
            refetching={refetching}
            aspectRatio={aspect}
            tooltip={hover}
          />
        )}
      </div>
      <LegendTable e={e} model={model} range={range} labels={labels} refetching={refetching} phone={phone} />
    </>
  );

  function hoverWhole(i: number) {
    const s = model.series[i];
    return (
      <p className="flex items-center gap-6">
        <span className="flex items-center gap-2">
          <Swatch color={s.color} className="rounded-full" />
          {s.label}
        </span>
        <span className="tabular font-medium">{value(model.rows[0][s.key])}</span>
      </p>
    );
  }
}

type TableRow = Explore["rows"][number];

function LegendTable({ e, model, range, labels, refetching, phone }: { e: Explore; model: ExploreModel; range: RangeOption; labels: string[]; refetching: boolean; phone: boolean }) {
  const col = columnsFor<TableRow>();
  const shape = additive(e.metric) && e.rollup !== "none" && !phone ? "square" : "line";
  const perBucket = model.buckets.length <= 14 && !phone;
  const columns = col.columns([
    col.display({
      id: "group",
      header: groupName(e.group) || "Requests",
      cell: ({ row }) => {
        const color = model.colorOf(row.original.group);
        return (
          <span className="flex min-w-0 items-center gap-3">
            {color ? <Swatch color={color} shape={shape} /> : <span aria-hidden className="w-3 shrink-0" />}
            <span className="truncate font-medium" title={row.original.group}>
              {groupLabel(row.original.group, e.group)}
            </span>
          </span>
        );
      },
    }),
    col.display({ id: "total", header: range.short, cell: ({ row }) => <span className="tabular font-semibold">{metricValue(e.metric, row.original.value)}</span>, meta: { align: "right" } }),
    ...(perBucket
      ? model.buckets.map(
          (b, i): DataColumn<TableRow> =>
            col.display({
              id: `b${i}`,
              header: labels[i],
              cell: ({ row }) => <span className="tabular text-fg-muted">{metricValue(e.metric, e.series.find((p) => p.group === row.original.group && sameTime(p.bucket, b))?.value)}</span>,
              meta: { align: "right" },
            }),
        )
      : []),
  ]);
  return (
    <div className="mt-8">
      <DataTable
        id="usage-explore-table"
        label={exploreTitle(e.metric, e.percentile, e.group, e.rollup)}
        columns={columns}
        data={e.rows}
        sample={SAMPLE_EXPLORE.rows}
        getRowId={(r) => r.group || ALL}
        rowName={(r) => groupLabel(r.group, e.group)}
        paging={{ mode: "none" }}
        dimmed={refetching}
        phoneRow={(r) => {
          const color = model.colorOf(r.group);
          return (
            <div className="flex min-w-0 flex-1 items-center gap-3 px-1 text-[16px]">
              {color ? <Swatch color={color} shape={shape} /> : <span aria-hidden className="w-3 shrink-0" />}
              <span className="min-w-0 flex-1 truncate">{groupLabel(r.group, e.group)}</span>
              <span className="tabular font-medium">{metricValue(e.metric, r.value)}</span>
            </div>
          );
        }}
      />
    </div>
  );
}
