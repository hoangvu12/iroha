# Usage page: spec and API contract

The Owner wants a Usage page with charts of what went through Iroha, what it would cost at models.dev list price, and how healthy it was. Designs: "Iroha v2 — two directions" (Design plugin, Laptop), frames C34–C39. Exports are at `C:\Users\ADMIN\iroha-design\v2-usage-r3\` (C34 overview, C35 dark, C36 health, C37 explore, C38 states, C39 phone). Bklit notes and colour mapping are at `C:\Users\ADMIN\iroha-design\v2-usage-r2\usage-charts-bklit-notes.png`.

Decisions:
- Cost = tokens × the model's price on models.dev. Always labelled "cost at list price", never as a bill. No hand-set prices.
- Keyless relays still show list price.
- Prices are applied when the page is queried, with the current catalog, not stored per Request. A later price change therefore re-prices the history; that's accepted for now.
- The page opens on the last 7 days. Ranges: 24h, 7d, 30d, capped at `retention.history_days`.
- "Rising and falling": change ≥ 50% and at least $1 (cost) or 50 Requests (requests), comparing the range with the previous range of the same length.
- Phone: Usage is a fifth tab, and "Gateway Keys" shows as "Keys" in the phone tab bar.

## Prices (backend, `internal/modelmeta`)

- Parse `cost` from models.dev `api.json` model entries: `input`, `output`, `cache_read`, `cache_write`, all USD per 1M tokens. Ignore context tiers.
- `Catalog.Price(model string) (Price, bool)`:
  - Find the model's maker the way `Lookup` finds a model in the maker catalog: the full `maker/model` ID, or the model part alone.
  - Take the price from the maker's own `api.json` brand entry. Use a small alias map where maker IDs and `api.json` brand keys differ, such as `z-ai` vs `zai`.
  - `Price` carries `Entry`, the `brand/model` key used, e.g. `openai/gpt-6.1-sol`.
  - Ambiguous or missing: no price.
- Table-test with recorded catalog snippets.
- Expected prices, checked against today's catalog:
  - `MiniMax-M3.1-Flash` → minimax $0.15 / $0.60 / cache read $0.015
  - `gpt-6.1-sol` → openai $2 / $10 / $0.10 / cache write $2.5
  - `glm-5.3` → zai $1.40 / $4.40 / $0.26
  - `kimi-k3.1-pro` → moonshotai $2 / $10 / $0.20 / $2
  - `deepseek-v4-pro` → deepseek $0.66 / $1.98 / $0.022
  - `gemini-2.5-flash` → google $0.30 / $2.50 / $0.03
- Cost of a token group: `uncached = input − cache_read − cache_write`, floored at 0.
  - Cost = `uncached×in + cache_read×(cache_read ?? in) + cache_write×(cache_write ?? in) + output×out`, all /1e6.
  - Reasoning is part of output.
- A Request is priced by its `wire_model`, the model sent upstream. Requests with no wire model (never sent) cost nothing and are not "unpriced".

## API (backend, new package `internal/usagestats`, admin routes)

All routes take:
- `since`: a duration such as `24h`, `168h`, `720h`. Default `168h`; capped at `retention.history_days`.
- Optional filters: `caller`, `provider`, `model`, each repeatable, with the same meaning as `/api/requests`.

The previous period is `[now − 2×since, now − since)`. Buckets are hourly when since ≤ 48h, otherwise daily, in UTC. Every amount of money is a JSON number of USD, or null when not priced. Times are RFC 3339.

### `GET /api/usage/overview`
```jsonc
{
  "range": { "since": "168h", "from": "...", "to": "...", "bucket": "day", "buckets": ["2026-11-17T00:00:00Z", "..."],
             "history_days": 30, "first_request_at": "..." },
  "prices": { "source": "models.dev", "loaded": true, "refreshed_at": "...", "error": "" },
  "totals":   { "cost": 115.80, "requests": 8262, "tokens": { /* requests.Tokens */ }, "cache_hit_rate": 0.448, "unpriced_models": 2 },
  "previous": { "cost": 83.9, "requests": 6830, "tokens": { }, "cache_hit_rate": 0.479 },
  "series": [ { "bucket": "...", "model": "gpt/gpt-6.1-sol", "cost": 10.09, "requests": 214, "tokens": 6400000, "input": 1, "cache_read": 1 } ],
  "models": [ {
      "model": "gpt/gpt-6.1-sol", "provider": "gpt", "requests": 953, "tokens": { },
      "cost": 47.12, "previous_cost": 22.2, "previous_requests": 400, "previous_tokens": 1,
      "prices": [ { "wire_model": "gpt-6.1-sol", "entry": "openai/gpt-6.1-sol", "input": 2, "output": 10, "cache_read": 0.1, "cache_write": 2.5,
                    "tokens": { }, "cost": 47.12, "parts": { "input": 35.2, "cache_read": 1.1, "cache_write": 0, "output": 10.82 } } ],
      "unpriced_wire_models": [ "theos-1" ] } ],
  "callers": [ { "caller": { "kind": "gateway_key", "name": "Vu", "gateway_key_id": "..." }, "requests": 4088, "tokens": { }, "cost": 58.10, "share": 0.50 } ],
  "movers": [ { "caller": { }, "model": "gpt/gpt-6.1-sol", "metric": "cost", "previous": 4.10, "now": 18.70, "change": 3.56 } ]
}
```
- `model` is the model as the Caller named it, the same value as the Requests `model=` filter.
- `cache_hit_rate` = cache_read / input.
- `models` is sorted by cost (nulls last), then Requests. `callers` is sorted by cost, then Requests.
- `movers` follows the decision above, with at most 10, largest |change| first. `change` is a fraction: +3.56 = +356%.

### `GET /api/usage/health`
```jsonc
{
  "range": { },
  "totals":   { "requests": 8262, "succeeded": 7717, "failed": 545, "failed_after_200": 61, "retried": 812, "success_rate": 0.934, "duration_p50_ms": 7713, "first_byte_p50_ms": 1600 },
  "previous": { },
  "failures": [ { "bucket": "...", "reason": "timeout", "requests": 30 } ],
  "reasons":  [ { "reason": "timeout", "requests": 169 } ],
  "providers": [ { "provider": "minimax", "requests": 4571, "succeeded": 4393, "failed": 178, "success_rate": 0.961,
                   "duration_p50_ms": 6100, "duration_p90_ms": 14000, "duration_p99_ms": 41000, "first_byte_p50_ms": 1200,
                   "keys": { "active": 3, "cooling": 1, "invalid": 0, "disabled": 0 } } ],
  "rules": [ { "rule": "upstream-timeout", "outcome": "retry_elsewhere", "cooling_seconds": 0, "attempts": 402, "failed_requests": 169 } ],
  "keys": [ { "provider": "minimax", "upstream_key_id": "...", "upstream_key": "m-key-3", "state": "cooling",
              "spans": [ { "kind": "cooling", "from": "...", "to": "..." } ] } ],
  "keys_total": 21
}
```
- **Failure reason** of a failed Request (`requests.FailedCond`), one of `timeout`, `out_of_balance`, `overloaded`, `model_gap`, `rate_limited`, `invalid_key`, `refused`, `caller_left`, `other`, taken from its error code and its last Attempt:
  - error code `caller_gone` → `caller_left`;
  - last Attempt's rule `upstream-timeout`, or error code `upstream_timeout` → `timeout`;
  - outcome `cooling_key` with a billing cooling (the rule's cooling is `rules.BillingCooling`), or rule `payment-required` → `out_of_balance`;
  - outcome `model_gap`, or error code `model_unavailable` → `model_gap`;
  - outcome `cooling_key_model` or `cooling_key` (other) → `rate_limited`;
  - outcome `invalid` → `invalid_key`;
  - outcome `fail_request` → `refused`;
  - outcome `retry_elsewhere` with a 5xx or rule `resource-pressure`, or error code `upstream_failed`/`upstream_unavailable` → `overloaded`;
  - anything else → `other`.
- `keys`:
  - Built from the `key.state` and `model_gap` log events in the range.
  - `kind` ∈ `cooling`, `model_gap`, `invalid`. Spans clipped to the range; an open span ends at `to`.
  - Only keys with at least one span. `state` is the key's Key State now (`active`, `cooling`, `invalid`, `disabled`).
  - Log retention may be shorter than history; that's fine.
- `rules`: attempts per rule in the range, and the failed Requests whose last Attempt matched it.
- Percentiles are over succeeded Requests only.

### `GET /api/usage/explore`
Parameters:
- `metric` ∈ `cost`, `requests`, `tokens`, `failed`, `success_rate`, `cache_hit_rate`, `duration`, `first_byte`
- `percentile` ∈ 50, 90, 99, for duration and first_byte; default 50
- `group` ∈ `model`, `provider`, `caller`, `upstream_key`, `reason`; optional
- `rollup` ∈ `hour`, `day`, `week`, `none`; default from `since`
- the range and filters above

```jsonc
{ "range": { }, "metric": "duration", "percentile": 90, "group": "provider", "rollup": "day",
  "series": [ { "group": "deepai", "bucket": "...", "value": 22000 } ],
  "rows":   [ { "group": "deepai", "value": 26400, "requests": 2040 } ] }
```
- `rows` is the whole range per group: the top 20 by value, then an `other` row when there are more.
- With `rollup=none`, `series` is empty.
- Values: cost in USD, durations in ms, rates as fractions.

### Requests page click-through
`/requests` URL filters gain `from` and `to` (RFC 3339), next to `range`. A link from Usage carries `model`, `provider`, `caller`, `status=failed` where it applies, plus `from`/`to` of the clicked bucket. The `/api/requests` filter already takes `since`; add `from`/`to` there if it doesn't have them (backend ticket).

## UI (frontend)

- **Route:** `/usage`, with tabs Overview, Health and Explore (`?tab=`), and range and filters in the URL. Add a nav item "Usage", key `U`, between Requests and Chat (icon `BarChart3`).
- **Charts:** Bklit UI (https://bklit.com/docs/installation), added from its shadcn registry, e.g. `npx shadcn@latest add @bklit/bar-chart`. That needs a `components.json`; add one pointing at our dirs, or copy the registry JSON's files by hand.
  - Use `@bklit/bar-chart` (stacked), `@bklit/line-chart`, `@bklit/scatter-chart`.
  - Map Bklit's `--chart-*` variables to our tokens, per the colour table in the design report.
  - Motion: first load about 300 ms with no stagger, data morphs on change, and a plain fade under reduced motion.
- **Shared components:** everything else uses `web/src/ui` (DataTable, Tabs, Segmented, Select, Menu, Tooltip, Skeleton, States, Disclosure).
- **States:** as in C38: skeleton after about 1 s, refetch keeps the current content, empty install, models.dev not loaded, unpriced model, no matches.
