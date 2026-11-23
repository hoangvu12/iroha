import { render } from "@testing-library/react";
import { curveLinear } from "d3-shape";
import { afterAll, beforeAll, expect, test } from "vitest";
import { Bars } from "./Bars";
import { SeriesChart } from "./Series";
import { computeSeriesPathPoints, seriesPathFromPoints } from "./bklit/components/charts/series-path-utils";
import { labelsThatFit } from "./parts";

const size = { clientWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth"), clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight") };
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 340 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 200 });
  Object.assign(SVGElement.prototype, { getTotalLength: () => 100, getPointAtLength: () => ({ x: 0, y: 0 }) });
});
afterAll(() => {
  for (const k of ["getTotalLength", "getPointAtLength"]) delete (SVGElement.prototype as unknown as Record<string, unknown>)[k];
  for (const [k, d] of Object.entries(size)) {
    if (d) Object.defineProperty(HTMLElement.prototype, k, d);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
  }
});

test("a line breaks where a value is missing instead of drawing it at the top", () => {
  const data = [1, 2, null, 4, 5].map((v, i) => ({ date: new Date(Date.UTC(2026, 10, 23, i)), v }));
  const points = computeSeriesPathPoints(data, (d) => d.date as Date, (d) => d.getUTCHours() * 10, (v) => 100 - v * 10, "v");
  const d = seriesPathFromPoints(points, curveLinear);
  expect(d.match(/M/g)).toHaveLength(2);
  expect(d).not.toMatch(/,100(?![.\d])/);
});

test("a line chart dots a value with nothing either side, which its broken line can't draw", async () => {
  const values = [null, 0.9, null, null, 1, 0.8, null];
  const dates = values.map((_, i) => new Date(Date.UTC(2026, 10, 23, i)));
  const { container, findAllByText } = render(
    <SeriesChart kind="line" rows={values.map((a) => ({ a }))} dates={dates} labels={dates.map((d) => `${d.getUTCHours()}h`)} series={[{ key: "a", label: "A", color: "red" }]} format={String} />,
  );
  await findAllByText("0h");
  expect(container.querySelectorAll("circle[data-lone]")).toHaveLength(1);
});

test("a narrow chart labels only as many columns as fit", async () => {
  const labels = Array.from({ length: 25 }, (_, i) => `${String(i % 24).padStart(2, "0")}:00`);
  const { container, findAllByText } = render(
    <Bars rows={labels.map((_, i) => ({ a: i }))} labels={labels} series={[{ key: "a", label: "A", color: "red" }]} format={String} />,
  );
  await findAllByText("00:00");
  const shown = [...container.querySelectorAll("span")].filter((s) => /^\d\d:00$/.test(s.textContent ?? ""));
  expect(shown.length).toBeLessThanOrEqual(labelsThatFit(340) + 1);
  expect(shown.length).toBeGreaterThanOrEqual(2);
});
