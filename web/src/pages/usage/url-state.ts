import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";
import type { ExploreQuery, Filters, Group, Metric, Percentile, Rollup, UsageQuery } from "./api";

export const TABS = [
  { id: "overview", label: "Overview" },
  { id: "health", label: "Health" },
  { id: "explore", label: "Explore" },
] as const;
export type TabId = (typeof TABS)[number]["id"];

export const RANGES = [
  { id: "24h", days: 1, label: "Last 24 hours", short: "24 hours", since: "24h" },
  { id: "7d", days: 7, label: "Last 7 days", short: "7 days", since: "168h" },
  { id: "30d", days: 30, label: "Last 30 days", short: "30 days", since: "720h" },
] as const;
export type RangeId = (typeof RANGES)[number]["id"];
export type RangeOption = { id: string; days: number; label: string; short: string; since: string };
export const DEFAULT_RANGE: RangeId = "7d";

/** The ranges Iroha can answer: those inside the history it keeps, and that history itself when it's shorter than the longest. */
export function rangesFor(historyDays: number | undefined): RangeOption[] {
  if (!historyDays) return [...RANGES];
  const fit: RangeOption[] = RANGES.filter((r) => r.days <= historyDays);
  if (historyDays < 30 && !fit.some((r) => r.days === historyDays))
    fit.push({ id: `${historyDays}d`, days: historyDays, label: `Last ${historyDays} days`, short: `${historyDays} days`, since: `${historyDays * 24}h` });
  return fit;
}

export const FILTER_KEYS = ["caller", "provider", "model"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export const FILTER_LABEL: Record<FilterKey, string> = { caller: "Caller", provider: "Provider", model: "Model" };

export const METRICS: { id: Metric; label: string }[] = [
  { id: "cost", label: "Cost" },
  { id: "requests", label: "Requests" },
  { id: "tokens", label: "Tokens" },
  { id: "failed", label: "Failed" },
  { id: "success_rate", label: "Success rate" },
  { id: "cache_hit_rate", label: "Cache hit rate" },
  { id: "duration", label: "Duration" },
  { id: "first_byte", label: "First token" },
];
export const PERCENTILES: Percentile[] = [50, 90, 99];
export const GROUPS: { id: Group | ""; label: string }[] = [
  { id: "", label: "Nothing" },
  { id: "model", label: "Model" },
  { id: "provider", label: "Provider" },
  { id: "caller", label: "Caller" },
  { id: "upstream_key", label: "Upstream Key" },
  { id: "reason", label: "Failure reason" },
];
export const ROLLUPS: { id: Rollup; label: string }[] = [
  { id: "hour", label: "Hour" },
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "none", label: "Whole range" },
];
export const CHART_KINDS = [
  { id: "bar", label: "Bar" },
  { id: "line", label: "Line" },
  { id: "dot", label: "Dot" },
] as const;
export type ChartKind = (typeof CHART_KINDS)[number]["id"];

export const hasPercentile = (m: Metric) => m === "duration" || m === "first_byte";

export function defaultRollup(since: string): Rollup {
  return Number.parseInt(since, 10) <= 48 ? "hour" : "day";
}

const pick = <T extends string>(v: string | null, ids: readonly T[], fallback: T): T => (v && (ids as readonly string[]).includes(v) ? (v as T) : fallback);

export function useUsageUrl() {
  const [params, setParams] = useSearchParams();

  const tab = pick(params.get("tab"), TABS.map((t) => t.id), "overview");
  const rangeParam = params.get("range") ?? DEFAULT_RANGE;
  const filters = useMemo<Filters>(
    () => ({ caller: params.getAll("caller"), provider: params.getAll("provider"), model: params.getAll("model") }),
    [params],
  );
  const filterCount = filters.caller.length + filters.provider.length + filters.model.length;

  const metric = pick(params.get("metric"), METRICS.map((m) => m.id), "cost");
  const percentile = Number(pick(params.get("p"), PERCENTILES.map(String), "50")) as Percentile;
  const group = pick(params.get("group"), GROUPS.map((g) => g.id), "model");
  const chart = pick(params.get("chart"), CHART_KINDS.map((c) => c.id), "bar");
  const rollupParam = params.get("per");

  const update = useCallback(
    (fn: (p: URLSearchParams) => void) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          fn(next);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  const range = useCallback(
    (historyDays?: number): RangeOption => {
      const options = rangesFor(historyDays);
      return options.find((r) => r.id === rangeParam) ?? options.find((r) => r.id === DEFAULT_RANGE) ?? options[options.length - 1];
    },
    [rangeParam],
  );

  return {
    params,
    tab,
    rangeParam,
    range,
    filters,
    filterCount,
    metric,
    percentile,
    group: group || undefined,
    chart,
    rollup: (rollupParam && ROLLUPS.some((r) => r.id === rollupParam) ? rollupParam : undefined) as Rollup | undefined,
    query: (since: string): UsageQuery => ({ ...filters, since }),
    exploreQuery: (since: string): ExploreQuery => ({
      ...filters,
      since,
      metric,
      percentile: hasPercentile(metric) ? percentile : undefined,
      group: group || undefined,
      rollup: rollupParam && ROLLUPS.some((r) => r.id === rollupParam) ? (rollupParam as Rollup) : defaultRollup(since),
    }),
    tabHref: (t: TabId) => {
      const next = new URLSearchParams(params);
      if (t !== tab) next.delete("metric");
      if (t === "overview") next.delete("tab");
      else next.set("tab", t);
      const s = next.toString();
      return s ? `?${s}` : "?";
    },
    setRange: (id: string) => update((p) => (id === DEFAULT_RANGE ? p.delete("range") : p.set("range", id))),
    toggleFilter: (k: FilterKey, v: string) =>
      update((p) => {
        const all = p.getAll(k);
        p.delete(k);
        for (const x of all.includes(v) ? all.filter((x) => x !== v) : [...all, v]) p.append(k, x);
      }),
    removeFilter: (k: FilterKey, v: string) =>
      update((p) => {
        const rest = p.getAll(k).filter((x) => x !== v);
        p.delete(k);
        for (const x of rest) p.append(k, x);
      }),
    clearFilters: () => update((p) => FILTER_KEYS.forEach((k) => p.delete(k))),
    setExplore: (patch: Partial<Record<"metric" | "p" | "group" | "per" | "chart", string | undefined>>) =>
      update((p) => {
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) p.delete(k);
          else p.set(k, v);
        }
      }),
  };
}

export type UsageUrl = ReturnType<typeof useUsageUrl>;

/** A link to Explore with these settings, keeping the range. */
export function exploreHref(o: { range?: string; metric?: Metric; group?: Group; filters?: Partial<Filters>; per?: Rollup }): string {
  const p = new URLSearchParams({ tab: "explore" });
  if (o.range && o.range !== DEFAULT_RANGE) p.set("range", o.range);
  if (o.metric) p.set("metric", o.metric);
  if (o.group) p.set("group", o.group);
  if (o.per) p.set("per", o.per);
  for (const k of FILTER_KEYS) for (const v of o.filters?.[k] ?? []) p.append(k, v);
  return `/usage?${p}`;
}

/** A link to the Requests feed for one bucket, filtered the way the bar was. */
export function requestsHref(o: { from: string; to: string; model?: string; provider?: string; caller?: string; failed?: boolean }): string {
  const p = new URLSearchParams();
  if (o.caller) p.set("caller", o.caller);
  if (o.provider) p.set("provider", o.provider);
  if (o.model) p.set("model", o.model);
  if (o.failed) p.set("status", "failed");
  p.set("from", o.from);
  p.set("to", o.to);
  return `/requests?${p}`;
}
