import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";
import { patchParams } from "@/lib/url-state";
import { useSheets } from "@/sheets/stack";
import type { Query } from "./api";

export const RANGES = [
  { id: "15m", label: "Last 15 minutes", since: "15m", phrase: "in the last 15 minutes" },
  { id: "1h", label: "Last hour", since: "1h", phrase: "in the last hour" },
  { id: "24h", label: "Last 24 hours", since: "24h", phrase: "in the last 24 hours" },
  { id: "7d", label: "Last 7 days", since: "168h", phrase: "in the last 7 days" },
  { id: "30d", label: "Last 30 days", since: "720h", phrase: "in the last 30 days" },
] as const;
export type RangeId = (typeof RANGES)[number]["id"];
export const DEFAULT_RANGE: RangeId = "1h";

export const STATUSES = [
  { id: "failed", label: "Failed" },
  { id: "2xx", label: "2xx" },
  { id: "4xx", label: "4xx" },
  { id: "429", label: "429" },
  { id: "5xx", label: "5xx" },
] as const;

export const COLUMNS = [
  { id: "time", label: "Time" },
  { id: "status", label: "Status" },
  { id: "caller", label: "Caller" },
  { id: "model", label: "Model" },
  { id: "provider", label: "Provider" },
  { id: "key", label: "Key" },
  { id: "shape", label: "Shape" },
  { id: "attempts", label: "Attempts", right: true },
  { id: "first_token", label: "First token", right: true },
  { id: "duration", label: "Duration", right: true },
  { id: "input", label: "Input", right: true },
  { id: "output", label: "Output", right: true },
] as const;
export type ColumnId = (typeof COLUMNS)[number]["id"];

export const FILTER_KEYS = ["q", "caller", "provider", "pool", "model", "status"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

/** A fixed window from a link, such as a bar on the Usage page: `from` inclusive, `to` exclusive. */
export type TimeWindow = { from: string; to: string; label: string };

const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** "Nov 21, 00:00 – 14:20" within a day, "Nov 21, 00:00 – Nov 22, 00:00" across days. */
export function windowLabel(from: Date, to: Date): string {
  const start = `${dayFmt.format(from)}, ${timeFmt.format(from)}`;
  const sameDay = dayFmt.format(from) === dayFmt.format(to);
  return `${start} – ${sameDay ? timeFmt.format(to) : `${dayFmt.format(to)}, ${timeFmt.format(to)}`}`;
}

function readWindow(from: string | null, to: string | null): TimeWindow | undefined {
  if (!from || !to) return undefined;
  const f = new Date(from);
  const t = new Date(to);
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || t <= f) return undefined;
  return { from, to, label: windowLabel(f, t) };
}

export function useRequestsUrl() {
  const [params, setParams] = useSearchParams();

  const range = (RANGES.find((r) => r.id === params.get("range"))?.id ?? DEFAULT_RANGE) as RangeId;
  const fromParam = params.get("from");
  const toParam = params.get("to");
  const window = useMemo(() => readWindow(fromParam, toParam), [fromParam, toParam]);
  const preset = RANGES.find((r) => r.id === range)!;
  const rangeInfo = window ? { id: range, label: window.label, since: undefined, phrase: `between ${window.label}` } : preset;
  const filters = useMemo(() => {
    const f: Partial<Record<FilterKey, string>> = {};
    for (const k of FILTER_KEYS) {
      const v = params.get(k);
      if (v) f[k] = v;
    }
    return f;
  }, [params]);
  const hidden = useMemo(() => new Set((params.get("hide") ?? "").split(",").filter(Boolean)), [params]);
  const sheets = useSheets();
  const first = sheets.stack[0]?.record;
  const selected = first?.kind === "request" ? first.id : undefined;

  const query: Query = useMemo(
    () => (window ? { ...filters, from: window.from, to: window.to } : { ...filters, since: preset.since }),
    [filters, window, preset.since],
  );

  const update = useCallback(
    (changes: Record<string, string | undefined>, push = false) => setParams((p) => patchParams(p, changes), { replace: !push }),
    [setParams],
  );

  return {
    range,
    rangeInfo,
    window,
    filters,
    query,
    hidden,
    selected,
    setFilter: (k: FilterKey, v: string | undefined) => update({ [k]: v }),
    setFilters: (changes: Partial<Record<FilterKey, string | undefined>>) => update(changes),
    clearFilters: () => update({ ...Object.fromEntries(FILTER_KEYS.map((k) => [k, undefined])), from: undefined, to: undefined }),
    clearWindow: () => update({ from: undefined, to: undefined }),
    setRange: (r: RangeId) => update({ range: r === DEFAULT_RANGE ? undefined : r, from: undefined, to: undefined }),
    toggleColumn: (c: ColumnId) => {
      const n = new Set(hidden);
      if (n.has(c)) n.delete(c);
      else n.add(c);
      update({ hide: COLUMNS.filter((x) => n.has(x.id)).map((x) => x.id).join(",") || undefined });
    },
    resetColumns: () => update({ hide: undefined }),
    select: (id: string | undefined) => (id ? sheets.open({ kind: "request", id }) : sheets.close(0)),
  };
}

export type RequestsUrl = ReturnType<typeof useRequestsUrl>;
