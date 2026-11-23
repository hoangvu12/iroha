import { OTHER_COLOR, SERIES_COLORS, type ChartRow, type ChartSeries } from "@/ui/charts/Bars";
import type { Explore, Health, Metric, Overview } from "./api";
import { additive, bucketMs, modelNames, reasonLabel } from "./format";

export type OverviewMetric = "cost" | "requests" | "tokens" | "cache_hit_rate";
export const OVERVIEW_METRICS: OverviewMetric[] = ["cost", "requests", "tokens", "cache_hit_rate"];

export const OTHER = "__other";

export type LegendItem = { key: string; label: string; color: string; value?: string; models?: string[] };

export type ChartModel = { series: ChartSeries[]; rows: ChartRow[]; legend: LegendItem[]; members: Record<string, string[]> };

const pctShare = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : undefined);

/** The colour each model keeps on the page: the first three by cost get their own, the rest share Other's. */
export function modelColors(o: Overview): Map<string, string> {
  return new Map(o.models.map((m, i) => [m.model, i < 3 ? SERIES_COLORS[i] : OTHER_COLOR]));
}

/** The Overview chart: the top three models by cost each get a bar, every other model adds up into Other. Cache hit rate is one bar per bucket, since rates don't stack. */
export function overviewChart(o: Overview, metric: OverviewMetric): ChartModel {
  const first = o.range.first_request_at;
  const before = (b: string) => !!first && Date.parse(b) + bucketMs(o.range.bucket) <= Date.parse(first);
  if (metric === "cache_hit_rate") {
    const rows = o.range.buckets.map((b) => {
      const pts = o.series.filter((p) => p.bucket === b);
      const input = pts.reduce((a, p) => a + p.input, 0);
      const read = pts.reduce((a, p) => a + p.cache_read, 0);
      return { rate: before(b) || input === 0 ? null : read / input };
    });
    return { series: [{ key: "rate", label: "All models", color: SERIES_COLORS[0] }], rows, legend: [{ key: "rate", label: "All models", color: SERIES_COLORS[0] }], members: { rate: [] } };
  }
  const top = o.models.slice(0, 3).map((m) => m.model);
  const rest = o.models.slice(3).map((m) => m.model);
  const name = modelNames(o.models);
  const series: ChartSeries[] = top.map((m, i) => ({ key: m, label: name(m), color: SERIES_COLORS[i] }));
  if (rest.length > 0) series.push({ key: OTHER, label: `Other, ${rest.length} ${rest.length === 1 ? "model" : "models"}`, color: OTHER_COLOR });
  const value = (p: Overview["series"][number]) => (metric === "cost" ? (p.cost ?? 0) : metric === "requests" ? p.requests : p.tokens);
  const rows = o.range.buckets.map((b) => {
    const row: ChartRow = Object.fromEntries(series.map((s) => [s.key, before(b) ? null : 0]));
    if (before(b)) return row;
    for (const p of o.series) {
      if (p.bucket !== b) continue;
      const key = top.includes(p.model) ? p.model : OTHER;
      if (key in row) row[key] = (row[key] ?? 0) + value(p);
    }
    return row;
  });
  const totals = new Map(series.map((s) => [s.key, rows.reduce((a, r) => a + (r[s.key] ?? 0), 0)]));
  const whole = [...totals.values()].reduce((a, b) => a + b, 0);
  return {
    series,
    rows,
    legend: series.map((s) => ({ ...s, value: pctShare(totals.get(s.key) ?? 0, whole), models: s.key === OTHER ? rest : undefined })),
    members: Object.fromEntries(series.map((s) => [s.key, s.key === OTHER ? rest : [s.key]])),
  };
}

const REASON_COLORS = ["var(--chart-1)", "var(--chart-3)", "var(--chart-4)"];

/** Failed Requests by reason: the three most common reasons, the rest added up into Other. */
export function failuresChart(h: Health): ChartModel {
  const top = h.reasons.filter((r) => r.reason !== "other").slice(0, 3).map((r) => r.reason as string);
  const rest = h.reasons.filter((r) => !top.includes(r.reason));
  const series: ChartSeries[] = top.map((r, i) => ({ key: r, label: reasonLabel(r), color: REASON_COLORS[i] }));
  if (rest.length > 0) series.push({ key: OTHER, label: "Other", color: OTHER_COLOR });
  const rows = h.range.buckets.map((b) => {
    const row: ChartRow = Object.fromEntries(series.map((s) => [s.key, 0]));
    for (const f of h.failures) {
      if (f.bucket !== b) continue;
      const key = top.includes(f.reason) ? f.reason : OTHER;
      row[key] = (row[key] ?? 0) + f.requests;
    }
    return row;
  });
  const count = (key: string) => (key === OTHER ? rest.reduce((a, r) => a + r.requests, 0) : (h.reasons.find((r) => r.reason === key)?.requests ?? 0));
  return {
    series,
    rows,
    legend: series.map((s) => ({ ...s, value: count(s.key).toLocaleString("en-US") })),
    members: Object.fromEntries(series.map((s) => [s.key, s.key === OTHER ? rest.map((r) => r.reason) : [s.key]])),
  };
}

export type ExploreModel = ChartModel & { colorOf: (group: string) => string | undefined; buckets: string[] };

/** Explore's chart and its legend-table colours over every bucket of the range: the first four groups get their own colour, a fifth is drawn in Other's colour; past that, adding metrics sum the rest into Other and the others leave them to the table. A bucket without a value is 0 for adding metrics and blank for rates and percentiles. */
export function exploreChart(e: Explore, metric: Metric): ExploreModel {
  const groups = e.rows.map((r) => r.group);
  const buckets = e.rollup === "none" ? [] : e.range.buckets;
  const sums = additive(metric);
  const named = groups.filter((g) => g !== "other");
  const own = named.slice(0, groups.length > 5 ? 4 : 5);
  const tail = groups.filter((g) => !own.includes(g));
  const series: ChartSeries[] = own.map((g, i) => ({ key: g, label: groupLabel(g, e.group), color: i < 4 ? SERIES_COLORS[i] : OTHER_COLOR }));
  if (tail.length > 0 && sums) series.push({ key: OTHER, label: "Other", color: OTHER_COLOR });
  const colorOf = (g: string) => series.find((s) => s.key === g)?.color ?? (sums && tail.includes(g) ? OTHER_COLOR : undefined);

  let rows: ChartRow[];
  if (e.rollup === "none") {
    rows = [Object.fromEntries(series.map((s) => [s.key, s.key === OTHER ? sumOf(e.rows.filter((r) => tail.includes(r.group)).map((r) => r.value)) : (e.rows.find((r) => r.group === s.key)?.value ?? null)]))];
  } else {
    const at = new Map(buckets.map((b, i) => [Date.parse(b), i]));
    const active = new Set(e.series.filter((p) => p.value != null).map((p) => p.group));
    rows = buckets.map(() => Object.fromEntries(series.map((s) => [s.key, sums && (s.key === OTHER ? tail.some((g) => active.has(g)) : active.has(s.key)) ? 0 : null])));
    for (const p of e.series) {
      const i = at.get(Date.parse(p.bucket));
      if (i === undefined) continue;
      const row = rows[i];
      if (own.includes(p.group)) row[p.group] = p.value;
      else if (sums && tail.includes(p.group) && p.value != null) row[OTHER] = (row[OTHER] ?? 0) + p.value;
    }
  }
  return {
    series,
    rows,
    buckets,
    colorOf,
    legend: series.map((s) => ({ ...s })),
    members: Object.fromEntries(series.map((s) => [s.key, s.key === OTHER ? tail : [s.key]])),
  };
}

function sumOf(xs: (number | null)[]): number | null {
  const n = xs.filter((x): x is number => x != null);
  return n.length ? n.reduce((a, b) => a + b, 0) : null;
}

export function groupLabel(g: string, group?: string): string {
  if (g === "") return group ? "None tried" : "All Requests";
  if (g === "other") return "Other";
  return group === "reason" ? reasonLabel(g) : g;
}
