import { useMemo, useRef } from "react";
import { Link } from "react-router";
import { Download } from "lucide-react";
import { Button as SdkButton } from "@ui-sdk/react/button";
import { formatNumber } from "@/lib/format";
import { useIsPhone } from "@/lib/media";
import type { FilterOptions } from "@/pages/requests/api";
import { rec, RecordLink } from "@/sheets/RecordLink";
import { Button } from "@/ui/Button";
import { Bars } from "@/ui/charts/Bars";
import { cn } from "@/ui/cn";
import { columnsFor, DataTable } from "@/ui/DataTable";
import { Skeleton } from "@/ui/Skeleton";
import { ErrorState } from "@/ui/States";
import { TabPanel, Tabs } from "@/ui/Tabs";
import type { CallerUsage, ModelUsage, Mover, Overview } from "./api";
import { useOverview } from "./api";
import { FilterChips, HeroTabs, Legend, Section, Swatch, useBarMenu, type BarTarget, type HeroCell } from "./bits";
import { modelColors, OTHER, OVERVIEW_METRICS, overviewChart, type OverviewMetric } from "./chart-data";
import { downloadCsv, toCsv } from "./csv";
import {
  bucketLabels,
  bucketTitle,
  bucketWindow,
  changeOf,
  changeText,
  compact,
  pct,
  pctAxis,
  pointsText,
  modelNames,
  unfinished,
  usd,
  usdAxis,
} from "./format";
import { CostCell } from "./PriceCard";
import { SAMPLE_OVERVIEW } from "./samples";
import { NoTraffic, PartialHistory, PricesLine, PricesWarning, trafficOf, useReportHistory } from "./states";
import { exploreHref, type RangeOption, requestsHref, type UsageUrl } from "./url-state";

type Props = { url: UsageUrl; range: RangeOption; options?: FilterOptions; onHistory: (days: number) => void };

export function OverviewTab({ url, range, onHistory }: Props) {
  const phone = useIsPhone();
  const q = useOverview(url.query(range.since));
  useReportHistory(q.data?.range, onHistory);
  if (q.isError && !q.data) return <ErrorState title="Couldn't load usage" error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      <FilterChips url={url} />
      <Skeleton data={q.data} sample={SAMPLE_OVERVIEW} id={phone ? "usage-overview:phone" : "usage-overview"} label="Loading usage" hold="long">
        {(o) => {
          const traffic = trafficOf(o.totals.requests, o.range, url);
          if (traffic !== "some") return <NoTraffic kind={traffic} url={url} range={range} historyDays={o.range.history_days} />;
          return <OverviewBody o={o} url={url} range={range} phone={phone} refetching={q.isPlaceholderData} retry={() => void q.refetch()} retrying={q.isFetching} />;
        }}
      </Skeleton>
    </>
  );
}

const METRIC_LABEL: Record<OverviewMetric, string> = { cost: "Cost at list price", requests: "Requests", tokens: "Tokens", cache_hit_rate: "Cache hit rate" };

function pickMetric(v: string | null, fallback: OverviewMetric): OverviewMetric {
  return OVERVIEW_METRICS.includes(v as OverviewMetric) ? (v as OverviewMetric) : fallback;
}

function heroCells(o: Overview): HeroCell<OverviewMetric>[] {
  const t = o.totals;
  const p = o.previous;
  const priced = o.prices.loaded && t.cost !== null;
  return [
    { id: "cost", label: METRIC_LABEL.cost, value: priced ? usd(t.cost!) : "–", change: priced ? changeText(changeOf(t.cost, p.cost)) : "Prices not loaded" },
    { id: "requests", label: "Requests", value: formatNumber(t.requests), change: changeText(changeOf(t.requests, p.requests)) },
    { id: "tokens", label: "Tokens", value: compact(t.tokens.total), change: changeText(changeOf(t.tokens.total, p.tokens.total)) },
    { id: "cache_hit_rate", label: "Cache hit rate", value: pct(t.cache_hit_rate), change: p.requests > 0 ? pointsText(t.cache_hit_rate, p.cache_hit_rate) : "–" },
  ];
}

const AXIS: Record<OverviewMetric, (v: number) => string> = { cost: usdAxis, requests: compact, tokens: compact, cache_hit_rate: pctAxis };
const VALUE: Record<OverviewMetric, (v: number) => string> = { cost: usd, requests: (v) => formatNumber(v), tokens: compact, cache_hit_rate: (v) => pct(v) };

function OverviewBody({ o, url, range, phone, refetching, retry, retrying }: { o: Overview; url: UsageUrl; range: RangeOption; phone: boolean; refetching: boolean; retry: () => void; retrying: boolean }) {
  const fallback: OverviewMetric = o.prices.loaded ? "cost" : "requests";
  const metric = pickMetric(url.params.get("metric"), fallback);
  const chart = useMemo(() => overviewChart(o, metric), [o, metric]);
  const colors = useMemo(() => modelColors(o), [o]);
  const name = useMemo(() => modelNames(o.models), [o.models]);
  const labels = useMemo(() => bucketLabels(o.range.buckets, o.range.bucket, o.range.to, phone), [o.range, phone]);
  const last = o.range.buckets.length - 1;
  const hatched = (i: number) => i === last && unfinished(o.range.buckets[i], o.range.bucket, o.range.to);
  const modelsRef = useRef<HTMLElement>(null);
  const single = (k: "caller" | "provider") => (url.filters[k].length === 1 ? url.filters[k][0] : undefined);

  const pointsOf = (i: number, models?: string[]) => o.series.filter((p) => p.bucket === o.range.buckets[i] && (!models || models.includes(p.model)));
  const factsOf = (pts: Overview["series"]): [string, string][] => {
    const priced = pts.some((p) => p.cost !== null);
    return [
      ["Cost at list price", priced ? usd(pts.reduce((a, p) => a + (p.cost ?? 0), 0)) : "Unpriced"],
      ["Requests", formatNumber(pts.reduce((a, p) => a + p.requests, 0))],
      ["Tokens", compact(pts.reduce((a, p) => a + p.tokens, 0))],
    ];
  };

  const bar = useBarMenu((t: BarTarget) => {
    const bucket = o.range.buckets[t.index];
    const when = labels[t.index] === "Today" || labels[t.index] === "Now" ? labels[t.index] : bucketTitle(bucket, o.range.bucket);
    const win = bucketWindow(bucket, o.range.bucket, o.range);
    const base = { caller: single("caller"), provider: single("provider"), ...win };
    if (t.series && t.series !== OTHER && t.series !== "rate") {
      return {
        title: name(t.series),
        color: colors.get(t.series),
        when,
        facts: factsOf(pointsOf(t.index, [t.series])),
        requests: requestsHref({ ...base, model: t.series }),
        explore: exploreHref({ range: range.id, metric: metric, group: "caller", filters: { ...url.filters, model: [t.series] } }),
      };
    }
    if (t.series === OTHER) {
      const members = chart.members[OTHER];
      return { title: `Other, ${members.length} models`, color: "var(--chart-5)", when, facts: factsOf(pointsOf(t.index, members)), explore: exploreHref({ range: range.id, metric, group: "model", filters: url.filters }) };
    }
    return { title: "All models", when, facts: factsOf(pointsOf(t.index)), requests: requestsHref(base), explore: exploreHref({ range: range.id, metric, group: "model", filters: url.filters }) };
  });

  const hover = (i: number) => {
    const row = chart.rows[i];
    return (
      <>
        <p className="mb-1.5 font-medium">{bucketTitle(o.range.buckets[i], o.range.bucket)}</p>
        <ul className="space-y-0.5">
          {chart.series.map((s) => (
            <li key={s.key} className="flex items-center gap-2">
              <Swatch color={s.color} />
              <span className="min-w-0 flex-1 truncate text-fg-muted">{s.label}</span>
              <span className="tabular">{row[s.key] == null ? "–" : VALUE[metric](row[s.key]!)}</span>
            </li>
          ))}
        </ul>
      </>
    );
  };

  const showUnpriced = () => {
    modelsRef.current?.scrollIntoView({ block: "start" });
    modelsRef.current?.querySelector<HTMLElement>("[data-unpriced] button")?.focus();
  };

  return (
    <>
      <PartialHistory range={o.range} />
      <div className="overflow-hidden rounded-xl border border-border">
        <Tabs value={metric} onValueChange={(v) => url.setExplore({ metric: v === fallback ? undefined : String(v) })}>
          <HeroTabs label="What the chart shows" cells={heroCells(o)} />
          <TabPanel value={metric} className="px-3 pb-4 pt-5 md:px-5">
            <Bars
              rows={chart.rows}
              labels={labels}
              series={chart.series}
              stacked={metric !== "cache_hit_rate"}
              format={AXIS[metric]}
              hatched={hatched}
              refetching={refetching}
              aspectRatio={phone ? "4 / 3" : "4 / 1"}
              hover={phone || bar.open ? undefined : hover}
              onBarClick={(i, s, el) => bar.openAt({ index: i, series: s }, el)}
              target={bar.target((i) => `${bucketTitle(o.range.buckets[i], o.range.bucket)}: ${METRIC_LABEL[metric]} ${chart.rows[i] ? VALUE[metric](Object.values(chart.rows[i]).reduce<number>((a, v) => a + (v ?? 0), 0)) : ""}`)}
            />
            <Legend items={chart.legend} className={cn("mt-2", phone ? "gap-x-4 text-[13px]" : "pl-12")} />
          </TabPanel>
        </Tabs>
      </div>
      {bar.menu}
      {o.prices.loaded ? (
        <PricesLine prices={o.prices} unpriced={o.totals.unpriced_models} onUnpriced={showUnpriced} />
      ) : (
        <PricesWarning prices={o.prices} onRetry={retry} retrying={retrying && !refetching} />
      )}
      {phone && <p className="mt-2 text-[13.5px] text-fg-muted">Changes vs previous {range.short}</p>}

      {!phone && <Movers o={o} />}
      <section ref={modelsRef}>
        <Models o={o} colors={colors} range={range} refetching={refetching} />
      </section>
      <Callers o={o} url={url} refetching={refetching} />
    </>
  );
}

const moverCol = columnsFor<Mover>();
const moverColumns = (name: (model: string) => string) => moverCol.columns([
  moverCol.display({ id: "caller", header: "Caller", cell: ({ row }) => <span className="font-medium">{row.original.caller.name}</span>, meta: { width: "w-[16%]" } }),
  moverCol.display({ id: "model", header: "Model", cell: ({ row }) => <span title={row.original.model}>{name(row.original.model)}</span> }),
  moverCol.display({ id: "metric", header: "Metric", cell: ({ row }) => (row.original.metric === "cost" ? "Cost" : "Requests"), meta: { width: "w-[14%]" } }),
  moverCol.display({ id: "previous", header: "Previous", cell: ({ row }) => moverValue(row.original, row.original.previous), meta: { align: "right", className: "text-fg-muted" } }),
  moverCol.display({ id: "now", header: "Now", cell: ({ row }) => moverValue(row.original, row.original.now), meta: { align: "right" } }),
  moverCol.display({
    id: "change",
    header: "Change",
    cell: ({ row }) => {
      const c = row.original.change;
      return <span className={cn((c === null || c > 0) && "font-medium text-warning")}>{c === null ? "New" : changeText(c)}</span>;
    },
    meta: { align: "right" },
  }),
]);

function moverValue(m: Mover, v: number) {
  return m.metric === "cost" ? usd(v) : formatNumber(v);
}

function Movers({ o }: { o: Overview }) {
  return (
    <Section title="Rising and falling" meta="Changed 50% or more, by at least $1 or 50 Requests">
      {o.movers.length === 0 ? (
        <p className="py-3 text-[14px] text-fg-muted">Nothing changed that much against the previous range.</p>
      ) : (
        <DataTable
          id="usage-movers"
          label="Rising and falling"
          columns={moverColumns(modelNames([...o.models, ...o.movers.filter((m) => !o.models.some((x) => x.model === m.model)).map((m) => ({ model: m.model }))]))}
          data={o.movers}
          sample={SAMPLE_OVERVIEW.movers}
          getRowId={(m) => `${m.caller.name}|${m.model}|${m.metric}`}
          rowName={(m) => `${m.caller.name} ${m.model}`}
          paging={{ mode: "none" }}
        />
      )}
    </Section>
  );
}

function RequestsLink({ n, href, label }: { n: number; href: string; label: string }) {
  if (n === 0) return <span className="tabular text-fg-muted">0</span>;
  return (
    <SdkButton render={<Link to={href} />} aria-label={label} className="tabular rounded-sm text-fg underline decoration-border-strong underline-offset-[3px] hover:decoration-fg">
      {formatNumber(n)}
    </SdkButton>
  );
}

function modelsCsv(o: Overview): string {
  return toCsv(
    ["Model", "Provider", "Requests", "Tokens", "Cost at list price (USD)", "Previous cost (USD)"],
    o.models.map((m) => [m.model, m.provider, m.requests, m.tokens.total, m.cost, m.previous_cost]),
  );
}

function Models({ o, colors, range, refetching }: { o: Overview; colors: Map<string, string>; range: RangeOption; refetching: boolean }) {
  const name = modelNames(o.models);
  const col = columnsFor<ModelUsage>();
  const win = { from: o.range.from, to: o.range.to };
  const columns = col.columns([
    col.display({
      id: "model",
      header: "Model",
      cell: ({ row }) => (
        <span className="flex items-center gap-3" title={row.original.model}>
          <Swatch color={colors.get(row.original.model) ?? "var(--chart-5)"} />
          <span className="font-medium">{name(row.original.model)}</span>
        </span>
      ),
    }),
    col.display({
      id: "requests",
      header: "Requests",
      cell: ({ row }) => <RequestsLink n={row.original.requests} href={requestsHref({ ...win, model: row.original.model })} label={`Requests for ${row.original.model}, ${range.label.toLowerCase()}`} />,
      meta: { align: "right" },
    }),
    col.display({ id: "tokens", header: "Tokens", cell: ({ row }) => compact(row.original.tokens.total), meta: { align: "right" } }),
    col.display({
      id: "cost",
      header: "Cost at list price",
      cell: ({ row }) => (
        <span data-unpriced={row.original.cost === null ? "" : undefined}>
          <CostCell m={row.original} pricesLoaded={o.prices.loaded} label={`Cost of ${name(row.original.model)}`} />
        </span>
      ),
      meta: { align: "right" },
    }),
    col.display({
      id: "change",
      header: "vs previous",
      cell: ({ row }) => <span className="text-fg-muted">{row.original.cost === null ? "–" : changeText(changeOf(row.original.cost, row.original.previous_cost))}</span>,
      meta: { align: "right", width: "w-[12%]" },
    }),
  ]);
  return (
    <Section
      title="Models"
      actions={
        <Button icon={Download} onClick={() => downloadCsv(`iroha-models-${range.id}.csv`, modelsCsv(o))}>
          Export CSV
        </Button>
      }
    >
      <DataTable
        id="usage-models"
        label="Models"
        columns={columns}
        data={o.models}
        sample={SAMPLE_OVERVIEW.models}
        getRowId={(m) => m.model}
        rowName={(m) => m.model}
        paging={{ mode: "none" }}
        dimmed={refetching}
        phoneRow={(m) => (
          <div className="flex min-w-0 flex-1 items-center gap-3 px-1 text-[16px]">
            <Swatch color={colors.get(m.model) ?? "var(--chart-5)"} />
            <span className="min-w-0 flex-1 truncate">{name(m.model)}</span>
            <CostCell m={m} pricesLoaded={o.prices.loaded} label={`Cost of ${name(m.model)}`} />
          </div>
        )}
      />
    </Section>
  );
}

function Callers({ o, url, refetching }: { o: Overview; url: UsageUrl; refetching: boolean }) {
  const col = columnsFor<CallerUsage>();
  const win = { from: o.range.from, to: o.range.to };
  const callerParam = (c: CallerUsage["caller"]) => c.gateway_key_id ?? c.name;
  const columns = col.columns([
    col.display({
      id: "caller",
      header: "Caller",
      cell: ({ row }) => {
        const c = row.original.caller;
        return c.gateway_key_id ? (
          <RecordLink record={rec.gatewayKey(c.gateway_key_id)} className="font-medium">
            {c.name}
          </RecordLink>
        ) : (
          <span className="font-medium">{c.name}</span>
        );
      },
    }),
    col.display({
      id: "requests",
      header: "Requests",
      cell: ({ row }) => <RequestsLink n={row.original.requests} href={requestsHref({ ...win, caller: callerParam(row.original.caller) })} label={`Requests from ${row.original.caller.name}`} />,
      meta: { align: "right" },
    }),
    col.display({ id: "tokens", header: "Tokens", cell: ({ row }) => compact(row.original.tokens.total), meta: { align: "right" } }),
    col.display({ id: "cost", header: "Cost at list price", cell: ({ row }) => (row.original.cost === null ? <span className="text-fg-muted">–</span> : usd(row.original.cost)), meta: { align: "right", className: "font-medium" } }),
    col.display({ id: "share", header: "Share", cell: ({ row }) => <Share share={row.original.share} />, meta: { align: "right", width: "w-[16%]" } }),
  ]);
  return (
    <Section title="Callers" meta={url.filterCount > 0 ? "Within these filters" : undefined}>
      <DataTable
        id="usage-callers"
        label="Callers"
        columns={columns}
        data={o.callers}
        sample={SAMPLE_OVERVIEW.callers}
        getRowId={(c) => c.caller.gateway_key_id ?? `${c.caller.kind}:${c.caller.name}`}
        rowName={(c) => c.caller.name}
        paging={{ mode: "none" }}
        dimmed={refetching}
        phoneRow={(c) => (
          <div className="min-w-0 flex-1 px-1">
            <div className="flex items-center gap-3 text-[16px]">
              <span className="min-w-0 flex-1 truncate font-medium">{c.caller.name}</span>
              <span className="tabular">{c.cost === null ? "–" : usd(c.cost)}</span>
            </div>
            <div className="mt-0.5 flex gap-3 text-[14px] text-fg-muted">
              <span>{formatNumber(c.requests)} Requests</span>
              <span>{compact(c.tokens.total)} tokens</span>
              <span className="ml-auto tabular">{pct(c.share, 0)}</span>
            </div>
          </div>
        )}
      />
    </Section>
  );
}

function Share({ share }: { share: number }) {
  return (
    <span className="inline-flex items-center justify-end gap-3">
      <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
        <span className="block h-full rounded-full bg-fg-muted" style={{ width: `${Math.max(2, share * 100)}%` }} />
      </span>
      <span className="w-9 tabular text-fg-muted">{pct(share, 0)}</span>
    </span>
  );
}
