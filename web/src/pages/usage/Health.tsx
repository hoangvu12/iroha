import { useMemo } from "react";
import { Link } from "react-router";
import { Button as SdkButton } from "@ui-sdk/react/button";
import { formatNumber } from "@/lib/format";
import { useIsPhone } from "@/lib/media";
import { OUTCOME_KEY, type Outcome } from "@/lib/outcomes";
import type { FilterOptions } from "@/pages/requests/api";
import { ProviderLogo } from "@/pages/requests/bits";
import { rec, RecordLink } from "@/sheets/RecordLink";
import { Status } from "@/ui/bits";
import { Bars, type ChartRow, type ChartSeries } from "@/ui/charts/Bars";
import { cn } from "@/ui/cn";
import { columnsFor, DataTable } from "@/ui/DataTable";
import { Disclosure } from "@/ui/Disclosure";
import { Skeleton } from "@/ui/Skeleton";
import { ErrorState } from "@/ui/States";
import { TabPanel, Tabs } from "@/ui/Tabs";
import { useExplore, useHealth, type Health, type KeySpan, type KeyTimeline, type Metric, type ProviderHealth, type RuleHits } from "./api";
import { FilterChips, HeroTabs, Legend, Section, Swatch, useBarMenu, type BarTarget, type HeroCell } from "./bits";
import { failuresChart, OTHER } from "./chart-data";
import { bucketLabels, bucketTitle, bucketWindow, changeOf, changeText, compact, dayName, pct, pctAxis, pointsText, reasonLabel, seconds, secondsAxis, unfinished } from "./format";
import { SAMPLE_HEALTH } from "./samples";
import { NoTraffic, PartialHistory, trafficOf, useReportHistory } from "./states";
import { defaultRollup, exploreHref, type RangeOption, requestsHref, type UsageUrl } from "./url-state";

type Props = { url: UsageUrl; range: RangeOption; options?: FilterOptions; onHistory: (days: number) => void };

export const HEALTH_METRICS = ["failed", "succeeded", "failed_after_200", "retried", "duration"] as const;
export type HealthMetric = (typeof HEALTH_METRICS)[number];

function pickMetric(v: string | null): HealthMetric {
  return HEALTH_METRICS.includes(v as HealthMetric) ? (v as HealthMetric) : "failed";
}

const EXPLORE_OF: Record<"succeeded" | "duration", Metric> ={ succeeded: "success_rate", duration: "duration" };

export function HealthTab({ url, range, onHistory }: Props) {
  const phone = useIsPhone();
  const q = useHealth(url.query(range.since));
  useReportHistory(q.data?.range, onHistory);
  if (q.isError && !q.data) return <ErrorState title="Couldn't load health" error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      <FilterChips url={url} />
      <Skeleton data={q.data} sample={SAMPLE_HEALTH} id={phone ? "usage-health:phone" : "usage-health"} label="Loading health" hold="long">
        {(h) => {
          const traffic = trafficOf(h.totals.requests, h.range, url);
          if (traffic !== "some") return <NoTraffic kind={traffic} url={url} range={range} historyDays={h.range.history_days} />;
          return <HealthBody h={h} url={url} range={range} phone={phone} refetching={q.isPlaceholderData} />;
        }}
      </Skeleton>
    </>
  );
}

function heroCells(h: Health): HeroCell<HealthMetric>[] {
  const t = h.totals;
  const p = h.previous;
  const has = p.requests > 0;
  return [
    { id: "failed", label: "Failed", value: formatNumber(t.failed), change: changeText(changeOf(t.failed, p.failed)) },
    { id: "succeeded", label: "Succeeded", value: pct(t.success_rate), change: has ? pointsText(t.success_rate, p.success_rate) : "–" },
    { id: "failed_after_200", label: "Failed after 200", value: formatNumber(t.failed_after_200), change: changeText(changeOf(t.failed_after_200, p.failed_after_200)) },
    { id: "retried", label: "Retried", value: formatNumber(t.retried), change: changeText(changeOf(t.retried, p.retried)) },
    { id: "duration", label: "Duration p50", value: seconds(t.duration_p50_ms), change: changeText(changeOf(t.duration_p50_ms, p.duration_p50_ms)) },
  ];
}

function HealthBody({ h, url, range, phone, refetching }: { h: Health; url: UsageUrl; range: RangeOption; phone: boolean; refetching: boolean }) {
  const metric = pickMetric(url.params.get("metric"));
  return (
    <>
      <PartialHistory range={h.range} />
      <div className="overflow-hidden rounded-xl border border-border">
        <Tabs value={metric} onValueChange={(v) => url.setExplore({ metric: v === "failed" ? undefined : String(v) })}>
          <HeroTabs label="What the chart shows" cells={heroCells(h)} />
          <TabPanel value={metric} className="px-3 pb-4 pt-5 md:px-5">
            {metric === "failed" ? (
              <FailuresChart h={h} url={url} range={range} phone={phone} refetching={refetching} />
            ) : metric === "succeeded" || metric === "duration" ? (
              <ExploreBackedChart h={h} url={url} range={range} phone={phone} metric={EXPLORE_OF[metric]} />
            ) : (
              <TotalOnly h={h} metric={metric} range={range} />
            )}
          </TabPanel>
        </Tabs>
      </div>
      <Providers h={h} refetching={refetching} phone={phone} />
      <div className="mt-10 space-y-5">
        <KeysOverTime h={h} allCallers={url.filters.caller.length > 0} />
        <Rules h={h} />
      </div>
    </>
  );
}

function useBuckets(h: Health, phone: boolean) {
  const labels = useMemo(() => bucketLabels(h.range.buckets, h.range.bucket, h.range.to, phone), [h.range, phone]);
  const last = h.range.buckets.length - 1;
  const hatched = (i: number) => i === last && unfinished(h.range.buckets[i], h.range.bucket, h.range.to);
  return { labels, hatched };
}

function FailuresChart({ h, url, range, phone, refetching }: { h: Health; url: UsageUrl; range: RangeOption; phone: boolean; refetching: boolean }) {
  const chart = useMemo(() => failuresChart(h), [h]);
  const { labels, hatched } = useBuckets(h, phone);
  const single = (k: "caller" | "provider" | "model") => (url.filters[k].length === 1 ? url.filters[k][0] : undefined);
  const reasonsIn = (i: number) =>
    h.failures
      .filter((f) => f.bucket === h.range.buckets[i] && f.requests > 0)
      .sort((a, b) => (a.reason === "other" ? 1 : b.reason === "other" ? -1 : b.requests - a.requests));
  const failedIn = (i: number) => reasonsIn(i).reduce((a, f) => a + f.requests, 0);

  const bar = useBarMenu((t: BarTarget) => {
    const bucket = h.range.buckets[t.index];
    const win = bucketWindow(bucket, h.range.bucket, h.range);
    const members = t.series ? chart.members[t.series] : undefined;
    const rows = reasonsIn(t.index).filter((f) => !members || members.includes(f.reason));
    const s = chart.series.find((x) => x.key === t.series);
    return {
      title: s ? (t.series === OTHER ? "Other reasons" : s.label) : "Failed",
      color: s?.color,
      when: labels[t.index] === "Today" || labels[t.index] === "Now" ? labels[t.index] : bucketTitle(bucket, h.range.bucket),
      facts: (rows.length ? rows : []).map((f) => [reasonLabel(f.reason), formatNumber(f.requests)] as [string, string]),
      requests: requestsHref({ ...win, failed: true, caller: single("caller"), provider: single("provider"), model: single("model") }),
      explore: exploreHref({ range: range.id, metric: "failed", group: "reason", filters: url.filters }),
    };
  });

  const hover = (i: number) => (
    <>
      <p className="mb-1.5 flex items-center gap-6 font-medium">
        <span className="flex-1">{bucketTitle(h.range.buckets[i], h.range.bucket)}</span>
        <span className="tabular">{formatNumber(failedIn(i))} failed</span>
      </p>
      <ul className="space-y-0.5">
        {reasonsIn(i).map((f) => (
          <li key={f.reason} className="flex items-center gap-2">
            <Swatch color={chart.series.find((s) => s.key === f.reason)?.color ?? "var(--chart-5)"} className="rounded-full" />
            <span className="min-w-0 flex-1 truncate text-fg-muted">{reasonLabel(f.reason)}</span>
            <span className="tabular">{formatNumber(f.requests)}</span>
          </li>
        ))}
      </ul>
    </>
  );

  return (
    <>
      <Bars
        rows={chart.rows}
        labels={labels}
        series={chart.series}
        format={compact}
        hatched={hatched}
        refetching={refetching}
        aspectRatio={phone ? "4 / 3" : "4 / 1"}
        hover={phone || bar.open ? undefined : hover}
        onBarClick={(i, s, el) => bar.openAt({ index: i, series: s }, el)}
        target={bar.target((i) => `${bucketTitle(h.range.buckets[i], h.range.bucket)}: ${formatNumber(failedIn(i))} failed`)}
      />
      {bar.menu}
      <Legend items={chart.legend} className={cn("mt-2", phone ? "gap-x-4 text-[13px]" : "pl-12")} />
    </>
  );
}

function ExploreBackedChart({ h, url, range, phone, metric }: { h: Health; url: UsageUrl; range: RangeOption; phone: boolean; metric: Metric }) {
  const q = useExplore({ ...url.query(range.since), metric, percentile: metric === "duration" ? 50 : undefined, rollup: defaultRollup(range.since) });
  const { labels, hatched } = useBuckets(h, phone);
  const series: ChartSeries[] = [{ key: "v", label: metric === "duration" ? "Duration p50" : "Succeeded", color: metric === "duration" ? "var(--chart-1)" : "var(--chart-2)" }];
  const rows: ChartRow[] = h.range.buckets.map((b) => ({ v: q.data?.series.find((s) => s.bucket === b && !s.group)?.value ?? null }));
  const format = metric === "duration" ? secondsAxis : pctAxis;
  const value = (v: number | null) => (v == null ? "–" : metric === "duration" ? seconds(v) : pct(v));
  if (q.isError && !q.data) return <ErrorState title="Couldn't load this chart" error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div aria-busy={q.isLoading || undefined}>
      <Bars
        rows={rows}
        labels={labels}
        series={series}
        stacked={false}
        format={format}
        hatched={hatched}
        refetching={q.isLoading || q.isPlaceholderData}
        aspectRatio={phone ? "4 / 3" : "4 / 1"}
        hover={
          phone
            ? undefined
            : (i) => (
                <p className="flex items-center gap-6">
                  <span className="flex-1 font-medium">{bucketTitle(h.range.buckets[i], h.range.bucket)}</span>
                  <span className="tabular">{value(rows[i].v)}</span>
                </p>
              )
        }
      />
      <Legend items={series} className={cn("mt-2", phone ? "text-[13px]" : "pl-12")} />
    </div>
  );
}

function TotalOnly({ h, metric, range }: { h: Health; metric: "failed_after_200" | "retried"; range: RangeOption }) {
  const now = h.totals[metric];
  const before = h.previous[metric];
  const what = metric === "retried" ? "Requests needed more than one Attempt" : "Requests failed after the Provider had answered 200";
  return (
    <div className="flex min-h-48 flex-col items-center justify-center gap-1 text-center">
      <p className="text-[15px] text-fg">
        {formatNumber(now)} {what} in the {range.label.toLowerCase()}.
      </p>
      <p className="text-[13.5px] text-fg-muted">
        {formatNumber(before)} in the previous {range.short}. Usage doesn't chart this by {h.range.bucket} yet.
      </p>
    </div>
  );
}

function RequestsLink({ n, href, label }: { n: number; href: string; label: string }) {
  return (
    <SdkButton render={<Link to={href} />} aria-label={label} className="tabular rounded-sm text-fg underline decoration-border-strong underline-offset-[3px] hover:decoration-fg">
      {formatNumber(n)}
    </SdkButton>
  );
}

function Count({ n, tone }: { n: number; tone: "warning" | "danger" }) {
  return <span className={cn("tabular", n > 0 ? (tone === "warning" ? "font-medium text-warning" : "font-medium text-danger-text") : "text-fg-muted")}>{n}</span>;
}

function Providers({ h, refetching, phone }: { h: Health; refetching: boolean; phone: boolean }) {
  const col = columnsFor<ProviderHealth>();
  const win = { from: h.range.from, to: h.range.to };
  const low = (r: number) => r < 0.9;
  const columns = col.columns([
    col.display({
      id: "provider",
      header: "Provider",
      cell: ({ row }) => (
        <span className="flex items-center gap-3">
          <ProviderLogo handle={row.original.provider} />
          <RecordLink record={rec.provider(row.original.provider)}>{row.original.provider}</RecordLink>
        </span>
      ),
    }),
    col.display({
      id: "requests",
      header: "Requests",
      cell: ({ row }) => <RequestsLink n={row.original.requests} href={requestsHref({ ...win, provider: row.original.provider })} label={`Requests to ${row.original.provider}`} />,
      meta: { align: "right" },
    }),
    col.display({
      id: "succeeded",
      header: "Succeeded",
      cell: ({ row }) => <span className={cn("tabular", low(row.original.success_rate) && "font-medium text-danger-text")}>{pct(row.original.success_rate)}</span>,
      meta: { align: "right" },
    }),
    col.display({ id: "p50", header: "Duration p50", cell: ({ row }) => seconds(row.original.duration_p50_ms), meta: { align: "right" } }),
    col.display({ id: "p90", header: "p90", cell: ({ row }) => seconds(row.original.duration_p90_ms), meta: { align: "right" } }),
    col.display({ id: "active", header: "Active", cell: ({ row }) => <span className="tabular">{row.original.keys.active}</span>, meta: { align: "right" } }),
    col.display({ id: "cooling", header: "Cooling", cell: ({ row }) => <Count n={row.original.keys.cooling} tone="warning" />, meta: { align: "right" } }),
    col.display({ id: "invalid", header: "Invalid", cell: ({ row }) => <Count n={row.original.keys.invalid} tone="danger" />, meta: { align: "right" } }),
  ]);
  return (
    <Section title="Providers" meta="Keys as of now">
      <DataTable
        id="usage-providers"
        label="Providers"
        columns={columns}
        data={h.providers}
        sample={SAMPLE_HEALTH.providers}
        getRowId={(p) => p.provider}
        rowName={(p) => p.provider}
        paging={{ mode: "none" }}
        dimmed={refetching}
        phoneRow={
          phone
            ? (p) => (
                <div className="min-w-0 flex-1 px-1">
                  <div className="flex items-center gap-3 text-[16px]">
                    <ProviderLogo handle={p.provider} />
                    <span className="min-w-0 flex-1 truncate">{p.provider}</span>
                    <span className={cn("tabular", low(p.success_rate) && "font-medium text-danger-text")}>{pct(p.success_rate)}</span>
                  </div>
                  <div className="mt-0.5 flex gap-3 pl-8 text-[14px] text-fg-muted">
                    <span>{formatNumber(p.requests)} Requests</span>
                    <span>p50 {seconds(p.duration_p50_ms)}</span>
                    {p.keys.cooling > 0 && <span className="text-warning">{p.keys.cooling} cooling</span>}
                    {p.keys.invalid > 0 && <span className="text-danger-text">{p.keys.invalid} invalid</span>}
                  </div>
                </div>
              )
            : undefined
        }
      />
    </Section>
  );
}

const SPAN: Record<KeySpan["kind"], { label: string; className: string }> = {
  cooling: { label: "Cooling", className: "bg-warning" },
  model_gap: { label: "Model Gap", className: "bg-info" },
  invalid: { label: "Invalid", className: "bg-danger" },
};

function DisclosureTitle({ title, meta }: { title: string; meta: string }) {
  return (
    <span className="flex items-baseline gap-2.5 pl-1">
      <span className="text-[16px] font-semibold text-fg">{title}</span>
      <span className="text-[13.5px] text-fg-muted">{meta}</span>
    </span>
  );
}

function KeysOverTime({ h, allCallers }: { h: Health; allCallers: boolean }) {
  const from = Date.parse(h.range.from);
  const span = Date.parse(h.range.to) - from;
  const at = (iso: string) => Math.min(100, Math.max(0, ((Date.parse(iso) - from) / span) * 100));
  const ticks = h.range.bucket === "day" ? h.range.buckets.filter((b) => Date.parse(b) >= from) : h.range.buckets.filter((_, i) => i % 6 === 0);
  const count = h.keys.length;
  return (
    <Disclosure summary={<DisclosureTitle title="Upstream Keys over time" meta={`${count} of ${h.keys_total} keys had trouble${allCallers ? ", for all Callers" : ""}`} />} triggerClassName="py-1">
      <div className="pb-2 pt-4">
        {count === 0 ? (
          <p className="text-[14px] text-fg-muted">Every Upstream Key stayed usable in this range.</p>
        ) : (
          <div className="grid grid-cols-[minmax(8rem,14rem)_1fr] items-center gap-x-4 gap-y-2.5 text-[14px] max-md:grid-cols-1">
            {h.keys.map((k) => (
              <KeyRow key={k.upstream_key_id} k={k} at={at} />
            ))}
            <span aria-hidden className="max-md:hidden" />
            <div aria-hidden className="relative h-5 text-[12.5px] text-fg-muted">
              {ticks.map((b) => (
                <span key={b} className="absolute top-0 -translate-x-1/2 whitespace-nowrap" style={{ left: `${at(b)}%` }}>
                  {h.range.bucket === "day" ? dayName(b) : bucketTitle(b, "hour").split(", ")[1]}
                </span>
              ))}
            </div>
          </div>
        )}
        {count > 0 && (
          <ul className="mt-3 flex gap-5 text-[13px] text-fg-muted">
            {Object.values(SPAN).map((s) => (
              <li key={s.label} className="flex items-center gap-2">
                <span aria-hidden className={cn("h-2 w-3 rounded-[2px]", s.className)} />
                {s.label}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Disclosure>
  );
}

const STATE_TONE = { active: "green", cooling: "amber", invalid: "red", disabled: "gray" } as const;
const STATE_LABEL = { active: "Active", cooling: "Cooling", invalid: "Invalid", disabled: "Disabled" } as const;

function KeyRow({ k, at }: { k: KeyTimeline; at: (iso: string) => number }) {
  const what = (s: KeySpan) => `${SPAN[s.kind].label}${s.model ? ` for ${s.model}` : ""}, ${bucketTitle(s.from, "hour")} to ${bucketTitle(s.to, "hour")}`;
  const described = k.spans.map(what).join("; ");
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <ProviderLogo handle={k.provider} size={18} />
        <RecordLink record={rec.key(k.provider, k.upstream_key)} className="font-mono text-[13px]">
          {k.upstream_key}
        </RecordLink>
      </span>
      <div className="flex items-center gap-3">
        <div role="img" aria-label={`${k.upstream_key}: ${described}`} className="relative h-3 min-w-0 flex-1 overflow-hidden rounded-[3px] bg-muted">
          {k.spans.map((s) => (
            <span
              key={`${s.kind}${s.from}`}
              title={what(s)}
              className={cn("absolute inset-y-0", SPAN[s.kind].className)}
              style={{ left: `${at(s.from)}%`, width: `${Math.max(0.6, at(s.to) - at(s.from))}%` }}
            />
          ))}
        </div>
        <span className="w-20 shrink-0 text-[13px]">
          <Status tone={STATE_TONE[k.state]}>{STATE_LABEL[k.state]}</Status>
        </span>
      </div>
    </>
  );
}

function Rules({ h }: { h: Health }) {
  const col = columnsFor<RuleHits>();
  const attempts = h.rules.reduce((a, r) => a + r.attempts, 0);
  const columns = col.columns([
    col.display({ id: "rule", header: "Failure Rule", cell: ({ row }) => <span className="font-mono text-[13px]">{row.original.rule}</span> }),
    col.display({
      id: "outcome",
      header: "Does to the key",
      cell: ({ row }) => {
        const o = OUTCOME_KEY[row.original.outcome as Outcome];
        if (!o) return row.original.outcome;
        const cool = row.original.cooling_seconds > 0 ? ` for ${coolFor(row.original.cooling_seconds)}` : "";
        return (
          <Status tone={o.tone}>
            {o.short}
            {o.short === "Cooling" ? cool : ""}
          </Status>
        );
      },
    }),
    col.display({ id: "attempts", header: "Attempts", cell: ({ row }) => <span className="tabular">{formatNumber(row.original.attempts)}</span>, meta: { align: "right" } }),
    col.display({ id: "failed", header: "Failed Requests", cell: ({ row }) => <span className="tabular">{formatNumber(row.original.failed_requests)}</span>, meta: { align: "right" } }),
  ]);
  return (
    <Disclosure
      summary={<DisclosureTitle title="Failure Rules" meta={`${h.rules.length} ${h.rules.length === 1 ? "rule" : "rules"} matched ${formatNumber(attempts)} Attempts`} />}
      triggerClassName="py-1"
    >
      <div className="pt-3">
        <DataTable
          id="usage-rules"
          label="Failure Rules"
          columns={columns}
          data={h.rules}
          sample={SAMPLE_HEALTH.rules}
          getRowId={(r) => r.rule}
          rowName={(r) => r.rule}
          paging={{ mode: "none" }}
          empty={<p className="py-3 text-[14px] text-fg-muted">No Failure Rule matched in this range.</p>}
        />
      </div>
    </Disclosure>
  );
}

function coolFor(s: number): string {
  if (s % 86400 === 0) return `${s / 86400} ${s === 86400 ? "day" : "days"}`;
  if (s % 3600 === 0) return `${s / 3600} h`;
  if (s % 60 === 0) return `${s / 60} min`;
  return `${s} s`;
}
