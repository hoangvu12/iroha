import type { FilterOptions } from "@/pages/requests/api";
import type {
  Caller,
  CallerUsage,
  Explore,
  Health,
  HealthTotals,
  ModelUsage,
  Mover,
  Overview,
  OverviewPoint,
  PriceUse,
  Tokens,
  UsageRange,
} from "./api";

const DAYS = ["2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23"];
const SHARE = [0.122, 0.13, 0.138, 0.146, 0.158, 0.186, 0.12];

export const SAMPLE_RANGE: UsageRange = {
  since: "168h",
  from: "2026-11-16T14:20:00Z",
  to: "2026-11-23T14:20:00Z",
  bucket: "day",
  buckets: DAYS.map((d) => `${d}T00:00:00Z`),
  history_days: 30,
  first_request_at: "2026-10-02T08:12:44Z",
};

const M = 1_000_000;

function tokens(uncached: number, cacheRead: number, output: number, cacheWrite = 0): Tokens {
  const input = uncached + cacheRead + cacheWrite;
  return { input, output, cache_read: cacheRead, cache_write: cacheWrite, cache_write_long: 0, reasoning: Math.round(output * 0.3), total: input + output };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function priced(wire: string, entry: string, p: { input: number; output: number; cache_read?: number; cache_write?: number }, t: Tokens): PriceUse {
  const uncached = Math.max(0, t.input - t.cache_read - t.cache_write);
  const parts = {
    input: round2((uncached * p.input) / M),
    cache_read: round2((t.cache_read * (p.cache_read ?? p.input)) / M),
    cache_write: round2((t.cache_write * (p.cache_write ?? p.input)) / M),
    output: round2((t.output * p.output) / M),
  };
  return {
    wire_model: wire,
    entry,
    input: p.input,
    output: p.output,
    cache_read: p.cache_read ?? null,
    cache_write: p.cache_write ?? null,
    tokens: t,
    cost: round2(parts.input + parts.cache_read + parts.cache_write + parts.output),
    parts,
  };
}

type ModelSeed = {
  model: string;
  provider: string;
  requests: number;
  tokens: Tokens;
  price?: PriceUse;
  previous: { cost: number | null; requests: number; tokens: number };
};

function seed(model: string, provider: string, requests: number, t: Tokens, previous: ModelSeed["previous"], price?: { entry: string; input: number; output: number; cache_read?: number; cache_write?: number }): ModelSeed {
  const wire = model.split("/").pop()!;
  return { model, provider, requests, tokens: t, previous, price: price && priced(wire, price.entry, price, t) };
}

const MODELS: ModelSeed[] = [
  seed("gpt/gpt-6.1-sol", "gpt", 953, tokens(17.6 * M, 11.0 * M, 1.082 * M), { cost: 22.2, requests: 512, tokens: 14.1 * M }, { entry: "openai/gpt-6.1-sol", input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 }),
  seed("deepai/glm-5.3", "deepai", 640, tokens(12 * M, 20 * M, 1.445 * M), { cost: 24.03, requests: 571, tokens: 28.9 * M }, { entry: "zai/glm-5.3", input: 1.4, output: 4.4, cache_read: 0.26 }),
  seed("deepai/kimi-k3.1-pro", "deepai", 488, tokens(7.5 * M, 9 * M, 0.668 * M), { cost: 14.32, requests: 301, tokens: 10.4 * M }, { entry: "moonshotai/kimi-k3.1-pro", input: 2, output: 10, cache_read: 0.2, cache_write: 2 }),
  seed("minimax/MiniMax-M3.1-Flash", "minimax", 4571, tokens(40 * M, 60 * M, 8.4 * M), { cost: 10.95, requests: 4120, tokens: 99.2 * M }, { entry: "minimax/MiniMax-M3.1-Flash", input: 0.15, output: 0.6, cache_read: 0.015 }),
  seed("dashscope/deepseek-v4-pro", "dashscope", 204, tokens(2.5 * M, 10 * M, 0.49 * M), { cost: 3.64, requests: 260, tokens: 16.6 * M }, { entry: "deepseek/deepseek-v4-pro", input: 0.66, output: 1.98, cache_read: 0.022 }),
  seed("gemini/gemini-2.5-flash", "gemini", 291, tokens(2 * M, 2 * M, 0.56 * M), { cost: 1.98, requests: 280, tokens: 4.4 * M }, { entry: "google/gemini-2.5-flash", input: 0.3, output: 2.5, cache_read: 0.03 }),
  seed("deepai/theos-1", "deepai", 912, tokens(4 * M, 2 * M, 0.9 * M), { cost: null, requests: 0, tokens: 0 }),
  seed("dashscope/qwen3.6-max-preview", "dashscope", 203, tokens(1.2 * M, 0.5 * M, 0.2 * M), { cost: null, requests: 0, tokens: 0 }),
];

const WOBBLE = [1.04, 0.96, 1.01, 0.97, 1.05, 0.98, 1];

function sampleSeries(): OverviewPoint[] {
  const out: OverviewPoint[] = [];
  MODELS.forEach((m, mi) => {
    DAYS.forEach((d, di) => {
      const w = SHARE[di] * (di === 6 ? 1 : WOBBLE[(di + mi) % 7]);
      out.push({
        bucket: `${d}T00:00:00Z`,
        model: m.model,
        cost: m.price ? round2(m.price.cost * w) : null,
        requests: Math.round(m.requests * w),
        tokens: Math.round(m.tokens.total * w),
        input: Math.round(m.tokens.input * w),
        cache_read: Math.round(m.tokens.cache_read * w),
      });
    });
  });
  return out;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

function totalTokens(list: Tokens[]): Tokens {
  const k = ["input", "output", "cache_read", "cache_write", "cache_write_long", "reasoning", "total"] as const;
  return Object.fromEntries(k.map((key) => [key, sum(list.map((t) => t[key]))])) as Tokens;
}

const scaleTokens = (t: Tokens, f: number): Tokens =>
  Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v * f)])) as Tokens;

const key = (name: string, id: string): Caller => ({ kind: "gateway_key", name, gateway_key_id: id });
const VU = key("Vu", "gk_01JC8Q2V7M");
const MANH = key("manh", "gk_01JC8Q3K1P");
const HP = key("HP-MEDIA", "gk_01JD2B6R4T");
const STUDYON = key("studyon", "gk_01JE5H0W9X");
const TEST: Caller = { kind: "test", name: "Test" };

const ALL_TOKENS = totalTokens(MODELS.map((m) => m.tokens));

function caller(c: Caller, requests: number, cost: number, share: number): CallerUsage {
  return { caller: c, requests, tokens: scaleTokens(ALL_TOKENS, share), cost, share };
}

const MOVERS: Mover[] = [
  { caller: STUDYON, model: "gemini/gemini-2.5-flash", metric: "requests", previous: 0, now: 118, change: null },
  { caller: MANH, model: "gpt/gpt-6.1-sol", metric: "cost", previous: 4.1, now: 18.7, change: 3.56 },
  { caller: VU, model: "deepai/kimi-k3.1-pro", metric: "requests", previous: 41, now: 212, change: 4.17 },
  { caller: VU, model: "minimax/MiniMax-M3.1-Flash", metric: "requests", previous: 1710, now: 2690, change: 0.57 },
  { caller: STUDYON, model: "deepai/glm-5.3", metric: "requests", previous: 690, now: 292, change: -0.58 },
  { caller: HP, model: "deepai/glm-5.3", metric: "cost", previous: 9.8, now: 3.2, change: -0.67 },
];

function overview(): Overview {
  const models: ModelUsage[] = MODELS.map((m) => ({
    model: m.model,
    provider: m.provider,
    requests: m.requests,
    tokens: m.tokens,
    cost: m.price ? m.price.cost : null,
    previous_cost: m.previous.cost,
    previous_requests: m.previous.requests,
    previous_tokens: m.previous.tokens,
    prices: m.price ? [m.price] : [],
    unpriced_wire_models: m.price ? [] : [m.model.split("/").pop()!],
  }));
  const cost = round2(sum(models.map((m) => m.cost ?? 0)));
  const requests = sum(models.map((m) => m.requests));
  return {
    range: SAMPLE_RANGE,
    prices: { source: "models.dev", loaded: true, refreshed_at: "2026-11-23T12:20:00Z", error: "" },
    totals: { cost, requests, tokens: ALL_TOKENS, cache_hit_rate: ALL_TOKENS.cache_read / ALL_TOKENS.input, unpriced_models: 2 },
    previous: { cost: 83.9, requests: 6830, tokens: scaleTokens(ALL_TOKENS, 0.78), cache_hit_rate: ALL_TOKENS.cache_read / ALL_TOKENS.input + 0.031 },
    series: sampleSeries(),
    models,
    callers: [caller(VU, 4088, 58.1, 0.5), caller(MANH, 2700, 39.2, 0.34), caller(HP, 1045, 12.85, 0.11), caller(STUDYON, 292, 5.1, 0.04), caller(TEST, 137, 0.55, 0.01)],
    movers: MOVERS,
  };
}

/** The Overview of a week of traffic: 8 models (2 unpriced), 5 Callers, ~1,200 Requests a day. */
export const SAMPLE_OVERVIEW: Overview = overview();

const FAILURE_DAYS: Record<string, number>[] = [
  { timeout: 22, out_of_balance: 15, overloaded: 12, model_gap: 9, caller_left: 6, rate_limited: 3, invalid_key: 1, refused: 0, other: 1 },
  { timeout: 22, out_of_balance: 17, overloaded: 12, model_gap: 8, caller_left: 6, rate_limited: 3, invalid_key: 1, refused: 1, other: 1 },
  { timeout: 23, out_of_balance: 19, overloaded: 13, model_gap: 8, caller_left: 7, rate_limited: 3, invalid_key: 2, refused: 1, other: 0 },
  { timeout: 24, out_of_balance: 19, overloaded: 14, model_gap: 9, caller_left: 7, rate_limited: 4, invalid_key: 2, refused: 1, other: 0 },
  { timeout: 30, out_of_balance: 23, overloaded: 18, model_gap: 12, caller_left: 9, rate_limited: 2, invalid_key: 1, refused: 1, other: 0 },
  { timeout: 33, out_of_balance: 25, overloaded: 22, model_gap: 9, caller_left: 6, rate_limited: 3, invalid_key: 1, refused: 0, other: 1 },
  { timeout: 15, out_of_balance: 13, overloaded: 13, model_gap: 5, caller_left: 4, rate_limited: 2, invalid_key: 1, refused: 0, other: 0 },
];

function health(): Health {
  const failures = DAYS.flatMap((d, i) =>
    Object.entries(FAILURE_DAYS[i])
      .filter(([, n]) => n > 0)
      .map(([reason, requests]) => ({ bucket: `${d}T00:00:00Z`, reason: reason as Health["reasons"][number]["reason"], requests })),
  );
  const byReason = new Map<string, number>();
  for (const f of failures) byReason.set(f.reason, (byReason.get(f.reason) ?? 0) + f.requests);
  const reasons = [...byReason].map(([reason, requests]) => ({ reason: reason as Health["reasons"][number]["reason"], requests })).sort((a, b) => b.requests - a.requests);
  const failed = sum(reasons.map((r) => r.requests));
  const totals: HealthTotals = {
    requests: 8262,
    succeeded: 8262 - failed,
    failed,
    failed_after_200: 61,
    retried: 812,
    success_rate: (8262 - failed) / 8262,
    duration_p50_ms: 7713,
    first_byte_p50_ms: 1600,
  };
  const previous: HealthTotals = { requests: 6830, succeeded: 6443, failed: 387, failed_after_200: 54, retried: 634, success_rate: 0.946, duration_p50_ms: 7276, first_byte_p50_ms: 1510 };
  const at = (day: number, h: number) => new Date(Date.UTC(2026, 10, day, h)).toISOString();
  return {
    range: SAMPLE_RANGE,
    totals,
    previous,
    failures,
    reasons,
    providers: [
      { provider: "minimax", requests: 4571, succeeded: 4393, failed: 178, success_rate: 0.961, duration_p50_ms: 6100, duration_p90_ms: 14000, duration_p99_ms: 41000, first_byte_p50_ms: 1200, keys: { active: 3, cooling: 1, invalid: 0, disabled: 0 } },
      { provider: "deepai", requests: 2040, succeeded: 1799, failed: 241, success_rate: 0.882, duration_p50_ms: 9400, duration_p90_ms: 26000, duration_p99_ms: 58000, first_byte_p50_ms: 2100, keys: { active: 4, cooling: 0, invalid: 1, disabled: 0 } },
      { provider: "gpt", requests: 953, succeeded: 896, failed: 57, success_rate: 0.94, duration_p50_ms: 11200, duration_p90_ms: 28000, duration_p99_ms: 61000, first_byte_p50_ms: 1900, keys: { active: 2, cooling: 1, invalid: 0, disabled: 0 } },
      { provider: "dashscope", requests: 407, succeeded: 378, failed: 29, success_rate: 0.929, duration_p50_ms: 6800, duration_p90_ms: 17000, duration_p99_ms: 39000, first_byte_p50_ms: 1300, keys: { active: 2, cooling: 0, invalid: 0, disabled: 0 } },
      { provider: "gemini", requests: 291, succeeded: 251, failed: 40, success_rate: 0.863, duration_p50_ms: 4200, duration_p90_ms: 12000, duration_p99_ms: 27000, first_byte_p50_ms: 900, keys: { active: 1, cooling: 0, invalid: 1, disabled: 1 } },
    ],
    rules: [
      { rule: "upstream-timeout", outcome: "retry_elsewhere", cooling_seconds: 0, attempts: 402, failed_requests: 169 },
      { rule: "payment-required", outcome: "cooling_key", cooling_seconds: 86400, attempts: 214, failed_requests: 131 },
      { rule: "resource-pressure", outcome: "retry_elsewhere", cooling_seconds: 0, attempts: 188, failed_requests: 104 },
      { rule: "model-not-found", outcome: "model_gap", cooling_seconds: 0, attempts: 120, failed_requests: 60 },
      { rule: "rate-limited", outcome: "cooling_key_model", cooling_seconds: 60, attempts: 96, failed_requests: 20 },
      { rule: "unauthorized", outcome: "invalid", cooling_seconds: 0, attempts: 32, failed_requests: 9 },
      { rule: "content-policy", outcome: "fail_request", cooling_seconds: 0, attempts: 18, failed_requests: 4 },
    ],
    keys: [
      { provider: "minimax", upstream_key_id: "uk_m3", upstream_key: "m-key-3", state: "cooling", spans: [{ kind: "cooling", from: at(18, 9), to: at(18, 13) }, { kind: "cooling", from: at(23, 11), to: SAMPLE_RANGE.to }] },
      { provider: "deepai", upstream_key_id: "uk_d2", upstream_key: "deepai-team-2", state: "invalid", spans: [{ kind: "invalid", from: at(21, 16), to: SAMPLE_RANGE.to }] },
      { provider: "deepai", upstream_key_id: "uk_d4", upstream_key: "deepai-team-4", state: "active", spans: [{ kind: "model_gap", from: at(17, 2), to: at(19, 20), model: "kimi-k3.1-pro" }] },
      { provider: "gpt", upstream_key_id: "uk_g1", upstream_key: "gpt-main", state: "cooling", spans: [{ kind: "cooling", from: at(20, 6), to: at(20, 18) }, { kind: "cooling", from: at(23, 12), to: SAMPLE_RANGE.to }] },
      { provider: "gemini", upstream_key_id: "uk_ge1", upstream_key: "gemini-free", state: "invalid", spans: [{ kind: "cooling", from: at(19, 0), to: at(19, 10) }, { kind: "invalid", from: at(22, 3), to: SAMPLE_RANGE.to }] },
      { provider: "gemini", upstream_key_id: "uk_ge2", upstream_key: "gemini-paid", state: "disabled", spans: [{ kind: "model_gap", from: at(20, 0), to: at(21, 12), model: "gemini-2.5-pro" }] },
    ],
    keys_total: 21,
  };
}

/** Health for the same week: 545 failed Requests over 9 reasons, 5 Providers, 6 of 21 Upstream Keys with trouble. */
export const SAMPLE_HEALTH: Health = health();

const P90: Record<string, number[]> = {
  deepai: [22000, 24000, 25000, 27000, 29000, 31000, 26000],
  gpt: [25000, 26000, 27000, 28000, 30000, 29000, 28000],
  dashscope: [16000, 17000, 16000, 18000, 17000, 17000, 16000],
  minimax: [13000, 14000, 13500, 14500, 15000, 14000, 13800],
  gemini: [11000, 12000, 12000, 11000, 13000, 12000, 12000],
};
const TOTAL_P90: Record<string, number> = { deepai: 26400, gpt: 27900, dashscope: 16800, minimax: 14100, gemini: 11900 };

/** Duration p90 by Provider, per day. */
export const SAMPLE_EXPLORE: Explore = {
  range: SAMPLE_RANGE,
  metric: "duration",
  percentile: 90,
  group: "provider",
  rollup: "day",
  series: Object.entries(P90).flatMap(([group, values]) => values.map((value, i) => ({ group, bucket: `${DAYS[i]}T00:00:00Z`, value }))),
  rows: [
    { group: "deepai", value: TOTAL_P90.deepai, requests: 2040 },
    { group: "gpt", value: TOTAL_P90.gpt, requests: 953 },
    { group: "dashscope", value: TOTAL_P90.dashscope, requests: 407 },
    { group: "minimax", value: TOTAL_P90.minimax, requests: 4571 },
    { group: "gemini", value: TOTAL_P90.gemini, requests: 291 },
  ],
};

export const SAMPLE_FILTER_OPTIONS: FilterOptions = {
  callers: [
    { name: "Vu", kind: "gateway_key", gateway_key_id: VU.gateway_key_id, requests: 4088 },
    { name: "manh", kind: "gateway_key", gateway_key_id: MANH.gateway_key_id, requests: 2700 },
    { name: "HP-MEDIA", kind: "gateway_key", gateway_key_id: HP.gateway_key_id, requests: 1045 },
    { name: "studyon", kind: "gateway_key", gateway_key_id: STUDYON.gateway_key_id, requests: 292 },
    { name: "Test", kind: "test", requests: 137 },
  ],
  providers: [
    { name: "minimax", requests: 4571 },
    { name: "deepai", requests: 2040 },
    { name: "gpt", requests: 953 },
    { name: "dashscope", requests: 407 },
    { name: "gemini", requests: 291 },
  ],
  pools: [],
  models: MODELS.map((m) => ({ name: m.model, requests: m.requests })),
};
