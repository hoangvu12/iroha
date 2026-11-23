import { formatDuration, formatNumber } from "@/lib/format";
import type { FailureReason, Metric, UsageRange } from "./api";

const MINUS = "−";

const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdAxisFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const compactFmt = [1, 2].map((d) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: d }));

export function usd(n: number): string {
  if (n > 0 && n < 0.005) return "<$0.01";
  return usdFmt.format(n);
}

/** A price per million tokens as the catalog gives it: cents always, up to four decimals when the price has them ($0.125, $0.0375), never rounded to cents. */
export function unitPrice(n: number): string {
  const digits = Math.min(4, Math.max(2, (String(n).split(".")[1] ?? "").length));
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: digits }).format(n);
}

export const usdAxis = (n: number) => usdAxisFmt.format(n);

export function compact(n: number, digits: 1 | 2 = 1): string {
  return n < 10_000 ? formatNumber(Math.round(n)) : compactFmt[digits - 1].format(n);
}

export function pct(ratio: number, digits = 1): string {
  return `${(ratio * 100).toFixed(digits)}%`;
}

export const pctAxis = (ratio: number) => `${Math.round(ratio * 100)}%`;

export function signed(text: string, n: number): string {
  if (n > 0) return `+${text}`;
  if (n < 0) return `${MINUS}${text}`;
  return text;
}

/** "+38%" for a fraction 0.38; "–" when there is nothing to compare with. */
export function changeText(change: number | undefined): string {
  if (change === undefined || !Number.isFinite(change)) return "–";
  const p = Math.abs(change * 100);
  return signed(`${p < 10 && p !== 0 ? p.toFixed(1).replace(/\.0$/, "") : Math.round(p)}%`, Math.round(change * 1000));
}

export function changeOf(now: number | null | undefined, previous: number | null | undefined): number | undefined {
  if (now == null || previous == null || previous === 0) return undefined;
  return (now - previous) / previous;
}

/** "−3.1 pts" between two rates. */
export function pointsText(now: number, previous: number): string {
  const d = (now - previous) * 100;
  return signed(`${Math.abs(d).toFixed(1)} pts`, Math.round(d * 10));
}

export function seconds(ms: number | null | undefined): string {
  return ms == null ? "–" : formatDuration(ms);
}

export function secondsAxis(ms: number): string {
  if (ms === 0) return "0 s";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${Number((ms / 1000).toFixed(1))} s`;
}

export const REASON_LABEL: Record<FailureReason, string> = {
  timeout: "Timeout",
  out_of_balance: "Key out of balance",
  overloaded: "Provider error",
  model_gap: "Model Gap",
  rate_limited: "Rate limited",
  invalid_key: "Invalid key",
  refused: "Refused",
  caller_left: "Caller left",
  other: "Other",
};

export function reasonLabel(r: string): string {
  return REASON_LABEL[r as FailureReason] ?? r;
}

/** The model a Caller named, without the Provider prefix it repeats. */
export function shortModel(model: string, provider?: string): string {
  if (provider && model.startsWith(`${provider}/`)) return model.slice(provider.length + 1);
  return model;
}

/** Each model's name on the page: without its Provider prefix, unless another model would then read the same, in which case it keeps the full name. */
export function modelNames(models: { model: string; provider?: string }[]): (model: string) => string {
  const short = new Map(models.map((m) => [m.model, shortModel(m.model, m.provider)]));
  const seen = new Map<string, number>();
  for (const s of short.values()) seen.set(s, (seen.get(s) ?? 0) + 1);
  return (model) => {
    const s = short.get(model) ?? model;
    return (seen.get(s) ?? 0) > 1 ? model : s;
  };
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function bucketMs(kind: string): number {
  return kind === "hour" ? HOUR : kind === "week" ? 7 * DAY : DAY;
}

/** A bucket as RFC 3339, from where the range starts in it to the bucket's end, so the current bucket keeps listing Requests that arrive after the page loaded. */
export function bucketWindow(bucket: string, kind: string, range: Pick<UsageRange, "from">): { from: string; to: string } {
  const start = Date.parse(bucket);
  const from = Math.max(start, Date.parse(range.from));
  return { from: new Date(from).toISOString(), to: new Date(start + bucketMs(kind)).toISOString() };
}

export function unfinished(bucket: string, kind: string, to: string): boolean {
  return Date.parse(bucket) + bucketMs(kind) > Date.parse(to);
}

const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const dayOnlyFmt = new Intl.DateTimeFormat("en-US", { day: "numeric", timeZone: "UTC" });
const longDayFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const hourFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const longHourFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Labels under the chart: days as "Nov 17" (or "17" on phones), hours as "14:00", the unfinished bucket as "Today" or "Now". */
export function bucketLabels(buckets: string[], kind: string, to: string, phone = false): string[] {
  return buckets.map((b, i) => {
    const last = i === buckets.length - 1 && unfinished(b, kind, to);
    if (kind === "hour") return last ? "Now" : hourFmt.format(new Date(b));
    if (kind === "day" && last) return "Today";
    return (phone ? dayOnlyFmt : dayFmt).format(new Date(b));
  });
}

/** The bucket in a tooltip: "Sat, Nov 21", "Nov 22, 14:00", "Week of Nov 17". */
export function bucketTitle(bucket: string, kind: string): string {
  const d = new Date(bucket);
  if (kind === "hour") return longHourFmt.format(d);
  if (kind === "week") return `Week of ${dayFmt.format(d)}`;
  return longDayFmt.format(d);
}

export function dayName(iso: string): string {
  return dayFmt.format(new Date(iso));
}

export function metricValue(metric: Metric, v: number | null | undefined): string {
  if (v == null) return "–";
  switch (metric) {
    case "cost":
      return usd(v);
    case "requests":
    case "failed":
      return formatNumber(Math.round(v));
    case "tokens":
      return compact(v);
    case "success_rate":
    case "cache_hit_rate":
      return pct(v);
    case "duration":
    case "first_byte":
      return `${(v / 1000).toFixed(1)} s`;
  }
}

export function metricAxis(metric: Metric): (v: number) => string {
  switch (metric) {
    case "cost":
      return usdAxis;
    case "success_rate":
    case "cache_hit_rate":
      return pctAxis;
    case "duration":
    case "first_byte":
      return secondsAxis;
    default:
      return compact;
  }
}

/** Whether values of this metric add up across groups, so bars may stack and the rest may be summed into Other. */
export const additive = (m: Metric) => m === "cost" || m === "requests" || m === "tokens" || m === "failed";
