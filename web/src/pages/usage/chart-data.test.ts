import { expect, test } from "vitest";
import type { Explore } from "./api";
import { exploreChart, failuresChart, OTHER, overviewChart } from "./chart-data";
import { toCsv } from "./csv";
import { bucketWindow, modelNames, secondsAxis, unitPrice } from "./format";
import { SAMPLE_EXPLORE, SAMPLE_HEALTH, SAMPLE_OVERVIEW } from "./samples";

const RANGE = SAMPLE_OVERVIEW.range;

test("the Overview chart draws the top three models by cost and adds every other model into Other", () => {
  const c = overviewChart(SAMPLE_OVERVIEW, "requests");
  const models = SAMPLE_OVERVIEW.models.map((m) => m.model);
  expect(c.series.map((s) => s.key)).toEqual([...models.slice(0, 3), OTHER]);
  expect(c.series.at(-1)!.label).toBe(`Other, ${models.length - 3} models`);
  expect(c.members[OTHER]).toEqual(models.slice(3));

  const day = SAMPLE_OVERVIEW.range.buckets[2];
  const rest = SAMPLE_OVERVIEW.series.filter((p) => p.bucket === day && models.slice(3).includes(p.model)).reduce((a, p) => a + p.requests, 0);
  expect(c.rows[2][OTHER]).toBe(rest);
  const total = SAMPLE_OVERVIEW.series.reduce((a, p) => a + p.requests, 0);
  expect(c.rows.reduce((a, r) => a + Object.values(r).reduce<number>((b, v) => b + (v ?? 0), 0), 0)).toBe(total);
});

test("with three models or fewer there is no Other, and cache hit rate is one bar per bucket", () => {
  const three = { ...SAMPLE_OVERVIEW, models: SAMPLE_OVERVIEW.models.slice(0, 3) };
  expect(overviewChart(three, "cost").series.map((s) => s.key)).not.toContain(OTHER);
  expect(overviewChart(SAMPLE_OVERVIEW, "cache_hit_rate").series.map((s) => s.key)).toEqual(["rate"]);
});

test("buckets before the first Request are blank, not zero", () => {
  const o = { ...SAMPLE_OVERVIEW, range: { ...SAMPLE_OVERVIEW.range, first_request_at: "2026-11-19T09:00:00Z" } };
  const rows = overviewChart(o, "cost").rows;
  expect(Object.values(rows[0]).every((v) => v === null)).toBe(true);
  expect(Object.values(rows[3]).some((v) => v !== null)).toBe(true);
});

test("failures chart keeps the three most common reasons and puts the rest, Other included, together", () => {
  const c = failuresChart(SAMPLE_HEALTH);
  const named = SAMPLE_HEALTH.reasons.filter((r) => r.reason !== "other").slice(0, 3);
  expect(c.series.map((s) => s.key)).toEqual([...named.map((r) => r.reason), OTHER]);
  expect(c.members[OTHER]).toContain("other");
  const total = SAMPLE_HEALTH.reasons.reduce((a, r) => a + r.requests, 0);
  expect(c.rows.reduce((a, r) => a + Object.values(r).reduce<number>((b, v) => b + (v ?? 0), 0), 0)).toBe(total);
});

test("CSV quotes what needs quoting and leaves missing values empty", () => {
  expect(toCsv(["Model", "Cost"], [["a, b", 1.5], ['say "hi"', null]])).toBe('Model,Cost\r\n"a, b",1.5\r\n"say ""hi""",\r\n');
});

const hours = ["2026-11-23T10:00:00Z", "2026-11-23T11:00:00Z", "2026-11-23T12:00:00Z", "2026-11-23T13:00:00Z"];
const sparse = (metric: Explore["metric"]): Explore => ({
  ...SAMPLE_EXPLORE,
  range: { ...RANGE, from: "2026-11-23T09:30:00Z", to: "2026-11-23T13:40:00Z", bucket: "hour", buckets: ["2026-11-23T09:00:00Z", ...hours] },
  metric,
  group: "caller",
  rollup: "hour",
  series: [
    { group: "Vu", bucket: hours[0], value: 3 },
    { group: "Vu", bucket: hours[3], value: 5 },
    { group: "manh", bucket: hours[3], value: 2 },
  ],
  rows: [
    { group: "Vu", value: 8, requests: 8 },
    { group: "manh", value: 2, requests: 2 },
  ],
});

test("Explore's time axis is every bucket of the range, not only the ones with data", () => {
  const c = exploreChart(sparse("requests"), "requests");
  expect(c.buckets).toEqual(sparse("requests").range.buckets);
  expect(c.rows).toHaveLength(5);
});

test("a bucket without Requests is 0 for adding metrics and blank for rates and percentiles", () => {
  const counts = exploreChart(sparse("requests"), "requests").rows;
  expect(counts.map((r) => r.Vu)).toEqual([0, 3, 0, 0, 5]);
  expect(counts.map((r) => r.manh)).toEqual([0, 0, 0, 0, 2]);
  const p90 = exploreChart(sparse("duration"), "duration").rows;
  expect(p90.map((r) => r.Vu)).toEqual([null, 3, null, null, 5]);
});

test("models whose short names collide keep their full names, in the chart too", () => {
  const name = modelNames([
    { model: "deepai/glm-5.3", provider: "deepai" },
    { model: "zai/glm-5.3", provider: "zai" },
    { model: "gpt/gpt-6.1-sol", provider: "gpt" },
  ]);
  expect([name("deepai/glm-5.3"), name("zai/glm-5.3"), name("gpt/gpt-6.1-sol")]).toEqual(["deepai/glm-5.3", "zai/glm-5.3", "gpt-6.1-sol"]);

  const twin = { ...SAMPLE_OVERVIEW.models[1], model: "zai/glm-5.3", provider: "zai" };
  const o = { ...SAMPLE_OVERVIEW, models: [SAMPLE_OVERVIEW.models[0], SAMPLE_OVERVIEW.models[1], twin] };
  expect(overviewChart(o, "requests").series.map((s) => s.label)).toEqual(["gpt-6.1-sol", "deepai/glm-5.3", "zai/glm-5.3"]);
});

test("unit prices keep up to four decimals instead of rounding to cents", () => {
  expect([unitPrice(0.125), unitPrice(0.0375), unitPrice(0.015), unitPrice(2), unitPrice(1.4)]).toEqual(["$0.125", "$0.0375", "$0.015", "$2.00", "$1.40"]);
});

test("the current bucket's window runs to the bucket's end, so Requests after the page loaded still list", () => {
  expect(bucketWindow(RANGE.buckets.at(-1)!, "day", RANGE)).toEqual({ from: "2026-11-23T00:00:00.000Z", to: "2026-11-24T00:00:00.000Z" });
  expect(bucketWindow("2026-11-16T00:00:00Z", "day", RANGE).from).toBe("2026-11-16T14:20:00.000Z");
});

test("a duration axis under a second reads in milliseconds", () => {
  expect([0, 250, 800, 1500, 12000].map(secondsAxis)).toEqual(["0 s", "250 ms", "800 ms", "1.5 s", "12 s"]);
});
