import { useEffect, useState } from "react";
import { BarChart3, CircleAlert, Info, Plus, RotateCw } from "lucide-react";
import { timeAgo } from "@/lib/format";
import { CreateDialog } from "@/pages/gateway-keys/CreateDialog";
import { Button, TextButton } from "@/ui/Button";
import { EmptyState, NoResults } from "@/ui/States";
import type { Prices, UsageRange } from "./api";
import { nothingLine } from "./bits";
import { dayName } from "./format";
import { rangesFor, type RangeOption, type UsageUrl } from "./url-state";

export function useReportHistory(range: UsageRange | undefined, onHistory: (days: number) => void) {
  const days = range?.history_days;
  useEffect(() => {
    if (days) onHistory(days);
  }, [days, onHistory]);
}

export type Traffic = "install" | "quiet" | "no-matches" | "some";

/** Which empty it is: a new install, a quiet range, filters that match nothing, or traffic to show. */
export function trafficOf(requests: number, range: UsageRange, url: UsageUrl): Traffic {
  if (requests > 0) return "some";
  if (url.filterCount > 0) return "no-matches";
  return range.first_request_at ? "quiet" : "install";
}

export function NoTraffic({ kind, url, range, historyDays }: { kind: Exclude<Traffic, "some">; url: UsageUrl; range: RangeOption; historyDays?: number }) {
  const [creating, setCreating] = useState(false);
  if (kind === "no-matches")
    return (
      <div className="rounded-xl border border-border">
        <NoResults title="No Requests match these filters" description={nothingLine(url, range)} onClear={url.clearFilters} />
      </div>
    );
  if (kind === "quiet") {
    const longest = rangesFor(historyDays).at(-1)!;
    return (
      <div className="rounded-xl border border-border">
        <EmptyState
          icon={BarChart3}
          title={`No Requests in the ${range.label.toLowerCase()}`}
          description="Usage fills in as Callers send Requests through a Gateway Key."
          action={longest.id !== range.id ? <Button onClick={() => url.setRange(longest.id)}>Show the {longest.label.toLowerCase()}</Button> : undefined}
        />
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-border">
      <EmptyState
        icon={BarChart3}
        title="No Requests yet"
        description="Usage fills in as Callers send Requests through a Gateway Key."
        action={
          <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
            New Gateway Key
          </Button>
        }
      />
      <CreateDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

export function PricesLine({ prices, unpriced, onUnpriced }: { prices: Prices; unpriced: number; onUnpriced: () => void }) {
  return (
    <div className="mt-3 flex items-center gap-4 text-[13.5px] text-fg-muted">
      <span>models.dev prices, refreshed {timeAgo(prices.refreshed_at)}</span>
      {unpriced > 0 && (
        <TextButton onClick={onUnpriced} className="ml-auto shrink-0 whitespace-nowrap font-medium">
          {unpriced} {unpriced === 1 ? "model" : "models"} unpriced
        </TextButton>
      )}
    </div>
  );
}

export function PricesWarning({ prices, onRetry, retrying }: { prices: Prices; onRetry: () => void; retrying: boolean }) {
  return (
    <div role="status" className="mt-3 flex items-start gap-3 rounded-lg bg-warning-tint px-4 py-3 text-[13.5px]">
      <CircleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-warning" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-fg">Couldn't load prices from models.dev</p>
        <p className="mt-0.5 text-fg-muted">Cost at list price shows once they load. Iroha tries again every hour.</p>
        {prices.error && <p className="mt-1 font-mono text-[12px] text-fg-muted">{prices.error}</p>}
      </div>
      <Button size="sm" icon={RotateCw} loading={retrying} onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

/** Says where history starts when the range reaches before the first Request. */
export function PartialHistory({ range }: { range: UsageRange }) {
  const first = range.first_request_at;
  if (!first || Date.parse(first) <= Date.parse(range.from)) return null;
  return (
    <p className="mb-4 flex items-start gap-2 text-[13.5px] text-fg-muted">
      <Info size={15} aria-hidden className="mt-0.5 shrink-0" />
      History starts {dayName(first)}, when Iroha got its first Request. Days before that are blank, not zero, and aren't compared.
    </p>
  );
}
