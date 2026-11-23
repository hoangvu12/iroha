## Usage and cost

Three read-only routes summarise what went through Iroha over a range, for the Usage page and for agents answering "what did we spend, and what broke?":

- `GET /api/usage/overview`: totals, a series per bucket and model, every model and Caller with its cost, and the movers against the previous period.
- `GET /api/usage/health`: success and failure counts, each failed Request's failure reason, Providers' latency percentiles and Key States, Failure Rules hit, and each Upstream Key's cooling, Model Gap and invalid spans.
- `GET /api/usage/explore?metric=...&group=...&rollup=...`: one metric over the range, per group.

**The range.** `since` is a duration back from now (`24h`, `168h`, `720h`, or `7d`; default `168h`), capped at `retention.history_days` since older Requests are deleted. `range` in every answer says what was used: `from`, `to`, the bucket size (`hour` when since is at most 48h, else `day`, in UTC; explore's `rollup` may choose `week`, from Monday) and every bucket start, so empty buckets can be drawn. The previous period is the same length just before `from`. `caller`, `provider` and `model` filter as on `GET /api/requests` (repeat to match any). To list the Requests behind a bucket, call `GET /api/requests` with the same filters and `from`/`to` set to the bucket's start and end.

**Cost is a list price, never a bill.** It is the Request's tokens times the models.dev list price of the model sent upstream (`wire_model`), priced when you ask with the current catalog, so a later price change re-prices the history. Keyless relays and coding plans are priced the same. The price is the model maker's own: the maker is found in models.dev's maker catalog (`models.json`) by the model name (`openai/gpt-6.1-sol` or `gpt-6.1-sol`), then the price comes from the maker's entry in `api.json` (`openai/gpt-6.1-sol`; GLM's maker `zhipuai` is priced under `zai`, Z.AI's USD prices). A name that matches several makers or entries, or none, is not priced. With token counts as Requests record them (input includes cache reads and writes; output includes reasoning):

```
uncached = max(input - cache_read - cache_write, 0)
cost     = (uncached × input_price + cache_read × (cache_read_price or input_price)
            + cache_write × (cache_write_price or input_price) + output × output_price) / 1e6
```

Context tiers are ignored. Every amount is a JSON number of USD, or `null` when nothing in it could be priced; a model with some priced and some unpriced wire models counts only the priced ones. `models[].prices` shows each wire model's models.dev `entry`, the four prices, tokens, cost and its parts; `models[].unpriced_wire_models` names the rest, and `totals.unpriced_models` counts the models that have any. Requests never sent upstream (no wire model) cost 0 and are not unpriced. `prices` says whether a catalog was loaded (`loaded`, `refreshed_at`, `error`); with models.dev off (`--models-dev none`) every cost is `null`.

**Movers** are Caller and model pairs whose cost changed by at least 50% and $1, or whose Requests changed by at least 50% and 50 Requests, against the previous period; at most 10, the largest change first. `change` is a fraction (`3.56` = +356%) and `null` for a pair new in this range.

**Failure reasons.** Each failed Request (`status=failed` on `GET /api/requests`) has one reason, from its error code and its last Attempt, the first that applies: `caller_left` (error `caller_gone`), `timeout` (rule `upstream-timeout` or error `upstream_timeout`), `out_of_balance` (a `cooling_key` rule whose cooling is the 15 min billing cooling, or rule `payment-required`), `overloaded` (rule `resource-pressure`), `model_gap` (outcome `model_gap` or error `model_unavailable`), `rate_limited` (outcome `cooling_key_model` or `cooling_key`), `invalid_key` (outcome `invalid`), `refused` (outcome `fail_request`), `overloaded` (outcome `retry_elsewhere` with a 5xx, or error `upstream_failed`/`upstream_unavailable`), else `other`. `health.rules` lists each Failure Rule's Attempts in the range and the failed Requests whose last Attempt matched it. Explore's `group=reason` splits failed Requests only.

**Key spans** in `health.keys` come from the `key.state` and `model_gap` log events (read from 24 h before the range, so a span begun earlier is drawn from the range's start): `cooling` (the whole key, or one wire model when `model` is set), `model_gap` (with `model`) and `invalid`, each clipped to the range; a span still open ends at `to`. Log events are kept for `retention.logs_days`, which may be shorter than history. `state` is the key's Key State now.

**Explore.** `metric` is `cost` (USD), `requests`, `tokens` (input + output), `failed`, `success_rate` (succeeded / (succeeded + failed)), `cache_hit_rate` (cache_read / input), `duration` or `first_byte` (ms, `percentile` 50, 90 or 99, over succeeded Requests). `group` is `model` (as the Caller named it), `provider`, `caller`, `upstream_key` (`provider/key`) or `reason`. `rows` is the whole range per group, the top 20 by value then an `other` row for the rest; `series` has the same groups per bucket (empty with `rollup=none`). Examples:

- Spend per model this month: `GET /api/usage/explore?since=720h&metric=cost&group=model&rollup=day`.
- Slowest Providers today: `GET /api/usage/explore?since=24h&metric=duration&percentile=90&group=provider`.
- Why one Caller's Requests fail: `GET /api/usage/health?since=168h&caller=ci`.
