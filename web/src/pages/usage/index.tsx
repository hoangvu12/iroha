import { useState } from "react";
import { Link } from "react-router";
import { PageHeader } from "@/app/PageHeader";
import { useIsPhone } from "@/lib/media";
import { useFilterOptions } from "@/pages/requests/api";
import { Tab, TabList, TabPanel, Tabs } from "@/ui/Tabs";
import { FilterMenu, RangeMenu } from "./bits";
import { ExploreTab } from "./Explore";
import { HealthTab } from "./Health";
import { OverviewTab } from "./Overview";
import { TABS, useUsageUrl } from "./url-state";

export default function UsagePage() {
  const url = useUsageUrl();
  const phone = useIsPhone();
  const [historyDays, setHistoryDays] = useState<number>();
  const range = url.range(historyDays);
  const options = useFilterOptions(range.since);
  const shared = { url, range, options: options.data, onHistory: setHistoryDays };

  return (
    <>
      <PageHeader title="Usage" actions={phone ? <RangeMenu url={url} historyDays={historyDays} compact /> : undefined} />
      <Tabs value={url.tab}>
        <div className={phone ? "-mt-4 mb-5" : "-mt-3 mb-6 flex items-end gap-3"}>
          <TabList label="Usage views" variant={phone ? "segmented" : "underline"} className={phone ? "flex w-full" : "min-w-0 flex-1"}>
            {TABS.map((t) => (
              <Tab key={t.id} value={t.id} render={<Link to={url.tabHref(t.id)} replace />}>
                {t.label}
              </Tab>
            ))}
          </TabList>
          {!phone && (
            <div className="flex shrink-0 items-center gap-3 pb-1.5">
              <span className="text-[13.5px] text-fg-muted">vs previous {range.short}</span>
              {url.tab !== "explore" && <FilterMenu url={url} options={options.data} />}
              <RangeMenu url={url} historyDays={historyDays} />
            </div>
          )}
        </div>
        <TabPanel value={url.tab}>
          {url.tab === "overview" && <OverviewTab {...shared} />}
          {url.tab === "health" && <HealthTab {...shared} />}
          {url.tab === "explore" && <ExploreTab {...shared} />}
        </TabPanel>
      </Tabs>
    </>
  );
}
