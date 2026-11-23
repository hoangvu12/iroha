import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";
import type { Usage } from "@/pages/requests/api";

/** A token count broken down like `requests.Tokens`: every prompt token in `input`, cache reads and writes as parts of it. */
export type Tokens = Usage & { total: number };

export type Caller = { kind: "gateway_key" | "test"; name: string; gateway_key_id?: string };

/** The window every Usage route answers for. Buckets are UTC hours when `since` ≤ 48h, otherwise UTC days; on explore they follow `rollup`, weeks starting Monday. */
export type UsageRange = {
  since: string;
  from: string;
  to: string;
  bucket: "hour" | "day" | "week";
  buckets: string[];
  history_days: number;
  first_request_at?: string | null;
};

export type Prices = { source: "models.dev"; loaded: boolean; refreshed_at?: string | null; error: string };

/** Money is USD at models.dev list price, or null when nothing in it could be priced. */
export type Money = number | null;

export type OverviewTotals = { cost: Money; requests: number; tokens: Tokens; cache_hit_rate: number; unpriced_models: number };
export type OverviewPrevious = { cost: Money; requests: number; tokens: Tokens; cache_hit_rate: number };

export type OverviewPoint = { bucket: string; model: string; cost: Money; requests: number; tokens: number; input: number; cache_read: number };

/** Prices are USD per 1M tokens; a missing cache price is charged at the input price. */
export type PriceUse = {
  wire_model: string;
  entry: string;
  input: number;
  output: number;
  cache_read?: number | null;
  cache_write?: number | null;
  tokens: Tokens;
  cost: number;
  parts: { input: number; cache_read: number; cache_write: number; output: number };
};

export type ModelUsage = {
  model: string;
  provider: string;
  requests: number;
  tokens: Tokens;
  cost: Money;
  previous_cost: Money;
  previous_requests: number;
  previous_tokens: number;
  prices: PriceUse[];
  unpriced_wire_models: string[];
};

export type CallerUsage = { caller: Caller; requests: number; tokens: Tokens; cost: Money; share: number };

/** `change` is a fraction: 3.56 is +356%; null for a pair new in this range, and those sort first. */
export type Mover = { caller: Caller; model: string; metric: "cost" | "requests"; previous: number; now: number; change: number | null };

export type Overview = {
  range: UsageRange;
  prices: Prices;
  totals: OverviewTotals;
  previous: OverviewPrevious;
  series: OverviewPoint[];
  models: ModelUsage[];
  callers: CallerUsage[];
  movers: Mover[];
};

export const FAILURE_REASONS = ["timeout", "out_of_balance", "overloaded", "model_gap", "rate_limited", "invalid_key", "refused", "caller_left", "other"] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

export type HealthTotals = {
  requests: number;
  succeeded: number;
  failed: number;
  failed_after_200: number;
  retried: number;
  /** 0 when no Request finished. */
  success_rate: number;
  /** Null when no Request succeeded. */
  duration_p50_ms: number | null;
  first_byte_p50_ms: number | null;
};

export type KeyState = "active" | "cooling" | "invalid" | "disabled";

export type ProviderHealth = {
  provider: string;
  requests: number;
  succeeded: number;
  failed: number;
  success_rate: number;
  duration_p50_ms: number | null;
  duration_p90_ms: number | null;
  duration_p99_ms: number | null;
  first_byte_p50_ms: number | null;
  keys: Record<KeyState, number>;
};

export type RuleHits = { rule: string; outcome: string; cooling_seconds: number; attempts: number; failed_requests: number };

/** `model` is the wire model, for a Model Gap or a cooling of one model only. */
export type KeySpan = { kind: "cooling" | "model_gap" | "invalid"; from: string; to: string; model?: string };
export type KeyTimeline = { provider: string; upstream_key_id: string; upstream_key: string; state: KeyState; spans: KeySpan[] };

export type Health = {
  range: UsageRange;
  totals: HealthTotals;
  previous: HealthTotals;
  failures: { bucket: string; reason: FailureReason; requests: number }[];
  reasons: { reason: FailureReason; requests: number }[];
  providers: ProviderHealth[];
  rules: RuleHits[];
  keys: KeyTimeline[];
  keys_total: number;
};

export type Metric = "cost" | "requests" | "tokens" | "failed" | "success_rate" | "cache_hit_rate" | "duration" | "first_byte";
export type Percentile = 50 | 90 | 99;
export type Group = "model" | "provider" | "caller" | "upstream_key" | "reason";
export type Rollup = "hour" | "day" | "week" | "none";

/**
 * Values are USD for cost, ms for durations and fractions for rates, null when they can't be computed. `rows` holds the top 20 groups by value, then `other`.
 * An empty group without a split is every Request; with one, it is Requests no Provider or key was tried for. `range.bucket` follows `rollup`.
 */
export type Explore = {
  range: UsageRange;
  metric: Metric;
  percentile?: Percentile;
  group?: Group | "";
  rollup: Rollup;
  series: { group: string; bucket: string; value: number | null }[];
  rows: { group: string; value: number | null; requests: number }[];
};

export type Filters = { caller: string[]; provider: string[]; model: string[] };
export type UsageQuery = Filters & { since: string };
export type ExploreQuery = UsageQuery & { metric: Metric; percentile?: Percentile; group?: Group; rollup?: Rollup };

export const usageKeys = {
  all: ["usage"] as const,
  overview: (q: UsageQuery) => ["usage", "overview", q] as const,
  health: (q: UsageQuery) => ["usage", "health", q] as const,
  explore: (q: ExploreQuery) => ["usage", "explore", q] as const,
};

export const fetchOverview = (q: UsageQuery, signal?: AbortSignal) => api.get<Overview>("/api/usage/overview", { signal, query: q });
export const fetchHealth = (q: UsageQuery, signal?: AbortSignal) => api.get<Health>("/api/usage/health", { signal, query: q });
export const fetchExplore = (q: ExploreQuery, signal?: AbortSignal) => api.get<Explore>("/api/usage/explore", { signal, query: q });

export function useOverview(q: UsageQuery) {
  return useQuery({ queryKey: usageKeys.overview(q), queryFn: ({ signal }) => fetchOverview(q, signal), placeholderData: keepPreviousData });
}

export function useHealth(q: UsageQuery, enabled = true) {
  return useQuery({ queryKey: usageKeys.health(q), queryFn: ({ signal }) => fetchHealth(q, signal), placeholderData: keepPreviousData, enabled });
}

export function useExplore(q: ExploreQuery, enabled = true) {
  return useQuery({ queryKey: usageKeys.explore(q), queryFn: ({ signal }) => fetchExplore(q, signal), placeholderData: keepPreviousData, enabled });
}
