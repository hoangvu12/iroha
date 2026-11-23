import { PopoverTitle } from "@ui-sdk/react/popover";
import { InfoCard } from "@/ui/InfoCard";
import { cn } from "@/ui/cn";
import type { ModelUsage, PriceUse } from "./api";
import { compact, shortModel, unitPrice, usd } from "./format";

function Lines({ p }: { p: PriceUse }) {
  const uncached = Math.max(0, p.tokens.input - p.tokens.cache_read - p.tokens.cache_write);
  const lines = [
    { label: "Input", tokens: uncached, price: p.input, cost: p.parts.input },
    { label: "Cache read", tokens: p.tokens.cache_read, price: p.cache_read ?? p.input, cost: p.parts.cache_read },
    { label: "Cache write", tokens: p.tokens.cache_write, price: p.cache_write ?? p.input, cost: p.parts.cache_write },
    { label: "Output", tokens: p.tokens.output, price: p.output, cost: p.parts.output },
  ].filter((l) => l.tokens > 0);
  return (
    <dl className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1">
      {lines.map((l) => (
        <div key={l.label} className="contents">
          <dt className="text-fg-muted">{l.label}</dt>
          <dd className="tabular text-right text-fg-muted">
            {compact(l.tokens, 2)} × {unitPrice(l.price)}
          </dd>
          <dd className="tabular text-right">{usd(l.cost)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Entry({ p, many }: { p: PriceUse; many: boolean }) {
  return (
    <div className="px-3.5 py-3">
      <p className={cn("text-fg-muted", many && "sr-only")}>{many ? `For ${p.wire_model}` : "Price used, from models.dev"}</p>
      <p className="mb-2.5 font-mono text-[12.5px] text-fg">{p.entry}</p>
      <Lines p={p} />
    </div>
  );
}

function PricedCard({ m }: { m: ModelUsage }) {
  const many = m.prices.length > 1;
  return (
    <div>
      <PopoverTitle className="sr-only">How the cost of {m.model} is priced</PopoverTitle>
      {many && <p className="px-3.5 pt-3 text-fg-muted">Prices used, from models.dev</p>}
      <div className="divide-y divide-border">
        {m.prices.map((p) => (
          <Entry key={p.entry + p.wire_model} p={p} many={many} />
        ))}
      </div>
      {m.unpriced_wire_models.length > 0 && (
        <p className="border-t border-border px-3.5 py-2.5 text-fg-muted">
          No price on models.dev for {m.unpriced_wire_models.join(", ")}: those Requests aren't in the cost.
        </p>
      )}
      <div className="flex items-center justify-between border-t border-border px-3.5 py-2.5 font-medium">
        <span>Cost at list price</span>
        <span className="tabular">{usd(m.cost ?? 0)}</span>
      </div>
    </div>
  );
}

function UnpricedCard({ m }: { m: ModelUsage }) {
  const wire = m.unpriced_wire_models.length ? m.unpriced_wire_models : [shortModel(m.model, m.provider)];
  const looked = [...new Set([...wire, ...wire.map((w) => `${m.provider}/${w}`)])];
  return (
    <div className="px-3.5 py-3">
      <PopoverTitle className="mb-1.5 text-[13px] font-semibold text-fg">No price on models.dev</PopoverTitle>
      <p className="text-fg-muted">
        No models.dev entry is named {wire.join(" or ")}, so its {compact(m.tokens.total)} tokens aren't in Cost at list price. They still count in Requests and Tokens.
      </p>
      <p className="mt-2 font-mono text-[12px] text-fg-muted">Looked for: {looked.join(", ")}</p>
    </div>
  );
}

/** The cost of a model at list price, opening the prices and token counts it came from. Without a loaded catalog nothing is priced, so it shows "–" rather than calling every model unpriced. */
export function CostCell({ m, label, pricesLoaded = true }: { m: ModelUsage; label: string; pricesLoaded?: boolean }) {
  if (!pricesLoaded) return <span className="tabular text-fg-muted" aria-label={`${label}: prices not loaded`}>–</span>;
  if (m.cost === null) {
    return (
      <InfoCard label={`${label}: unpriced`} card={<UnpricedCard m={m} />} className="text-warning decoration-warning">
        Unpriced
      </InfoCard>
    );
  }
  return (
    <InfoCard label={`${label}: ${usd(m.cost)} at list price`} card={<PricedCard m={m} />}>
      {usd(m.cost)}
    </InfoCard>
  );
}
