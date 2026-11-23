import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router";
import { Activity, BarChart3, CalendarDays, Check, ListFilter, Plus } from "lucide-react";
import { createMenuController, MenuTrigger as SdkMenuTrigger } from "@ui-sdk/react/menu";
import type { FilterOptions } from "@/pages/requests/api";
import { buttonClass } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { Menu, MenuCheckboxItem, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger, SubMenu } from "@/ui/Menu";
import { Chip, type FilterChip } from "@/ui/States";
import { Tab, TabList } from "@/ui/Tabs";
import type { LegendItem } from "./chart-data";
import { FILTER_KEYS, FILTER_LABEL, type FilterKey, type RangeOption, rangesFor, type UsageUrl } from "./url-state";

export function Swatch({ color, shape = "square", className }: { color: string; shape?: "square" | "line"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block shrink-0", shape === "line" ? "h-0.5 w-3 rounded-full" : "size-2.5 rounded-[3px]", className)}
      style={{ background: color }}
    />
  );
}

export function Legend({ items, className }: { items: LegendItem[]; className?: string }) {
  return (
    <ul className={cn("flex flex-wrap items-center gap-x-6 gap-y-1.5 text-[13.5px]", className)}>
      {items.map((it) => (
        <li key={it.key} className="flex items-center gap-2">
          <Swatch color={it.color} />
          <span className="text-fg">{it.label}</span>
          {it.value && <span className="tabular text-fg-muted">{it.value}</span>}
        </li>
      ))}
    </ul>
  );
}

export type HeroCell<T extends string> = { id: T; label: string; value: string; change: string; title?: string };

/** The metric tabs on top of a chart card: each shows its value and change, and picks what the chart draws. */
export function HeroTabs<T extends string>({ label, cells }: { label: string; cells: HeroCell<T>[] }) {
  return (
    <TabList label={label} variant="cards" className="border-b border-border">
      {cells.map((c) => (
        <Tab key={c.id} value={c.id}>
          <span className="whitespace-nowrap text-[13.5px]">{c.label}</span>
          <span className="whitespace-nowrap text-[26px] font-semibold leading-tight tracking-tight tabular text-fg">{c.value}</span>
          <span className="whitespace-nowrap text-[13px] tabular text-fg-muted" title={c.title}>
            {c.change}
          </span>
        </Tab>
      ))}
    </TabList>
  );
}

export function Section({ title, meta, actions, children, id }: { title: string; meta?: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="mt-12 scroll-mt-6" aria-label={title}>
      <div className="mb-3 flex min-h-9 items-center gap-3">
        <h2 className="text-[16px] font-semibold">{title}</h2>
        {meta && <span className="text-[13.5px] text-fg-muted">{meta}</span>}
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export type BarTarget = { index: number; series?: string };

export type BarMenuInfo = {
  title: string;
  color?: string;
  when: string;
  facts: [string, string][];
  requests?: string;
  explore: string;
};

/** The menu a bar opens: what it holds, then View Requests and Open in Explore. One menu serves every bar. */
export function useBarMenu(describe: (t: BarTarget) => BarMenuInfo) {
  const [controller] = useState(() => createMenuController());
  const [active, setActive] = useState<BarTarget | null>(null);
  const [open, setOpen] = useState(false);
  const info = active ? describe(active) : null;

  const openAt = (t: BarTarget, anchor: Element) => {
    setActive(t);
    void controller.open({ anchor });
  };

  const target = (label: (index: number) => string) => (index: number, style: CSSProperties) => (
    <SdkMenuTrigger
      key={index}
      controller={controller}
      aria-label={label(index)}
      onClick={() => setActive({ index })}
      style={style}
      className="pointer-events-none rounded-md opacity-0 outline-none focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-info"
    />
  );

  const menu = (
    <Menu controller={controller} onOpenChange={setOpen}>
      <MenuContent align="start" className="min-w-60">
        {info && (
          <>
            <div className="px-2 pb-1.5 pt-1.5">
              <div className="flex items-center gap-2">
                {info.color && <Swatch color={info.color} />}
                <span className="min-w-0 flex-1 truncate font-medium">{info.title}</span>
                <span className="shrink-0 text-[12.5px] text-fg-muted">{info.when}</span>
              </div>
              <dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-6 gap-y-0.5 text-[13px]">
                {info.facts.map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-fg-muted">{k}</dt>
                    <dd className="tabular text-right">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <MenuSeparator />
            {info.requests && (
              <MenuItem icon={Activity} render={<Link to={info.requests} />}>
                View Requests
              </MenuItem>
            )}
            <MenuItem icon={BarChart3} render={<Link to={info.explore} />}>
              Open in Explore
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );

  return { menu, openAt, target, active, open };
}

export function RangeMenu({ url, historyDays, compact }: { url: UsageUrl; historyDays?: number; compact?: boolean }) {
  const options = rangesFor(historyDays);
  const current = url.range(historyDays);
  return (
    <Menu>
      <MenuTrigger className={buttonClass("secondary", "md", "gap-2")} aria-label={`Range: ${current.label}`}>
        {!compact && <CalendarDays size={15} aria-hidden className="text-fg-muted" />}
        {compact ? current.short : current.label}
      </MenuTrigger>
      <MenuContent className="min-w-56">
        <MenuRadioGroup value={current.id} onValueChange={url.setRange}>
          {options.map((r: RangeOption) => (
            <MenuRadioItem key={r.id} value={r.id}>
              {r.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {historyDays !== undefined && (
          <>
            <MenuSeparator />
            <MenuLabel>Requests are kept for {historyDays} days</MenuLabel>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

export function filterChips(url: UsageUrl): FilterChip[] {
  return FILTER_KEYS.flatMap((k) => url.filters[k].map((v) => ({ label: `${FILTER_LABEL[k]} is ${v}`, onRemove: () => url.removeFilter(k, v) })));
}

export function FilterChips({ url, add }: { url: UsageUrl; add?: ReactNode }) {
  const chips = filterChips(url);
  if (chips.length === 0 && !add) return null;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {chips.map((c) => (
        <Chip key={String(c.label)} {...c} />
      ))}
      {add}
    </div>
  );
}

function FilterItems({ url, options }: { url: UsageUrl; options?: FilterOptions }) {
  const lists: Record<FilterKey, { name: string; requests?: number }[]> = {
    caller: options?.callers ?? [],
    provider: options?.providers ?? [],
    model: options?.models ?? [],
  };
  return (
    <>
      {FILTER_KEYS.map((k) => {
        const chosen = url.filters[k];
        const names = [...new Set([...chosen, ...lists[k].map((o) => o.name)])];
        return (
          <SubMenu key={k} label={FILTER_LABEL[k]} value={chosen.length ? chosen.join(", ") : undefined}>
            {names.length === 0 && <MenuLabel>None in this range</MenuLabel>}
            {names.map((n) => (
              <MenuCheckboxItem key={n} value={n} checked={chosen.includes(n)} onCheckedChange={() => url.toggleFilter(k, n)} count={lists[k].find((o) => o.name === n)?.requests}>
                {n}
              </MenuCheckboxItem>
            ))}
          </SubMenu>
        );
      })}
      {url.filterCount > 0 && (
        <>
          <MenuSeparator />
          <MenuItem icon={Check} onSelect={url.clearFilters}>
            Clear filters
          </MenuItem>
        </>
      )}
    </>
  );
}

export function FilterMenu({ url, options }: { url: UsageUrl; options?: FilterOptions }) {
  return (
    <Menu>
      <MenuTrigger className={buttonClass()}>
        <ListFilter size={16} aria-hidden className="shrink-0" />
        Filter
        {url.filterCount > 0 && <span className="tabular text-fg-muted">{url.filterCount}</span>}
      </MenuTrigger>
      <MenuContent align="end" className="min-w-56">
        <FilterItems url={url} options={options} />
      </MenuContent>
    </Menu>
  );
}

export function AddFilter({ url, options }: { url: UsageUrl; options?: FilterOptions }) {
  return (
    <Menu>
      <MenuTrigger className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13.5px] font-medium text-info hover:bg-info-tint">
        <Plus size={15} aria-hidden />
        Add filter
      </MenuTrigger>
      <MenuContent align="start" className="min-w-56">
        <FilterItems url={url} options={options} />
      </MenuContent>
    </Menu>
  );
}

/** "studyon sent nothing to gemini in the last 7 days." */
export function nothingLine(url: UsageUrl, range: RangeOption): string {
  const f = url.filters;
  const who = f.caller.length ? f.caller.join(" or ") : "No one";
  const parts = [`${who} sent ${f.caller.length ? "nothing" : "anything"}`];
  if (f.model.length) parts.push(`for ${f.model.join(" or ")}`);
  if (f.provider.length) parts.push(`to ${f.provider.join(" or ")}`);
  parts.push(`in the ${range.label.toLowerCase()}`);
  return parts.join(" ") + ".";
}
