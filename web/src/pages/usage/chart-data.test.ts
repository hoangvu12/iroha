import { expect, test } from "vitest";
import { failuresChart, OTHER, overviewChart } from "./chart-data";
import { toCsv } from "./csv";
import { SAMPLE_HEALTH, SAMPLE_OVERVIEW } from "./samples";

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
