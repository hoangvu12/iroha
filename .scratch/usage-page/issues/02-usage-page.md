# 02: Usage page (Overview, Health, Explore) with Bklit charts

Status: in progress (branch `feat/usage-ui`)
Blocked by: 01 (API), built against its contract in parallel

## What
The `/usage` page in `web/` per `.scratch/usage-page/spec.md` and the designs C34–C39. Charts from Bklit UI. Requests page URL filters gain `from`/`to`.

## Verify
- Against `iroha-dev` with test traffic: Overview's tabs (Cost, Requests, Tokens, Cache hit rate) switch the stacked chart. Top 3 models plus Other; today's bucket is hatched.
- Clicking a bar opens View Requests / Open in Explore. View Requests opens `/requests` filtered to that model and bucket.
- The cost cell opens the price card on hover, focus and tap. Unpriced models are tagged.
- Health shows failures by reason, the Providers table, and the collapsed Upstream Keys and Failure Rules sections.
- Explore: metric, percentile, group and rollup change the chart and table; Export CSV downloads the table.
- States: loading skeleton, empty install, prices not loaded, no matches. Dark mode. Phone width: Usage tab in the bottom bar.

## Comments

### Verification of 02-usage-page: FAIL (verifier agent, 2026-11-23)

Ran `iroha-dev.exe --prices fixture` (built with `go build ./cmd/iroha-dev`, which is the same as `go run` but avoids an orphaned child on Windows) on `feat/usage-page` at `ca8bfbb` (dirty: only the untracked `.scratch/HANDOFF.md`); seed demo, UI built (`internal/webui/dist` from 18:41, `"ui": true`). Two more launchers were used for the states: `--seed none --prices fixture` and `--prices none`. Traffic on top of the 32 seeded Requests, sent with `POST /v1/chat/completions` through the fakes: new Gateway Keys `vu` (all), `manh` (all) and `studyon` (deepseek, zai, groq). That was 41 successes across gpt-5, claude-sonnet-4-5, claude-haiku-4-5, glm-4.6, glm-4.5-air, gemini-2.5-flash and mistral-small, plus deepseek-chat and llama-3.3-70b, which are unpriced. Then 5 failures: a 429 on both anthropic keys (`503 upstream_unavailable`), 500s on deepseek (`502 upstream_failed`), two 400s on openai (`400 upstream_rejected`), a `hang` on gemini (`504 upstream_timeout` after 60 s), and a `vu` client that gave up after 2 s on a 15 s `slow` reply (`499 caller_gone`). A second batch of 20 Requests with `slow` replies of 150–2500 ms was sent after 12:00 UTC, so the 24 h chart has two hourly buckets and Duration has values. The UI was driven with playwright-core (Chromium) as the Owner.

`go vet ./...` → exit 0. `go test ./...` → exit 0 (37 packages ok, including `usagestats`, `modelmeta` and `requests`). `npm --prefix web test` → `Test Files 84 passed (84)`, `Tests 511 passed (511)`.

1. Overview hero tabs switch the stacked chart: **PASS**. Clicking Requests, Tokens, Cache hit rate and Cost set `metric=requests|tokens|cache_hit_rate` (Cost clears it) and `aria-selected=true`. The chart's axis and legend change with them: Requests `0…80`, `claude-sonnet-4-5 10% | gpt-5 15% | glm-4.6 13% | Other, 17 models 61%`; Tokens `0…6M`, `20% | 35% | 16% | 30%`; Cache hit rate `0%…40%`, one unstacked series `All models`; Cost `$0…$8`, `46% | 41% | 6% | 7%`.
2. Top 3 models plus Other: **PASS**. The legend shows 3 models and `Other, 17 models`. Only the top 3 rows of the Models table have a colour; the rest are grey.
3. Today's bucket is hatched: **PASS**. On 7 d the `Today` bar is filled with `url(#hatch-…)`. On 24 h only the current hour (`Now`) is hatched: once 12:00 UTC began, the 11:00 bar became solid and 12:00 was hatched (`11-hero-*.png`).
4. A bar opens View Requests / Open in Explore, and View Requests opens `/requests` filtered to the model and bucket: **PASS**. Clicking the claude-sonnet-4-5 segment of the `Now` bar opens a menu: `claude-sonnet-4-5 Now`, cost `$3.06`, Requests `4`, Tokens `880K`, then View Requests and Open in Explore. View Requests links to `/requests?model=anthropic%2Fclaude-sonnet-4-5&from=2026-11-23T12:00:00.000Z&to=2026-11-23T12:00:54.596Z` and lands there. The chips read `Model is anthropic/claude-sonnet-4-5` and `Time is Nov 23, 19:00 – 19:00`, and the stats read `Requests 4`, `Tokens 880K`. Open in Explore links to `/usage?tab=explore&range=24h&metric=cost&group=caller&model=anthropic%2Fclaude-sonnet-4-5`. An earlier run on the gpt-5 segment gave `Requests 12` in both the menu and the feed.
5. The price card opens on hover, focus and tap: **PASS**. On hover over `Cost of gpt-5: $3.89 at list price` the card reads `openai/gpt-5`, `Input 1.35M × $1.25 $1.69`, `Cache read 752.56K × $0.13 $0.09`, `Output 210.42K × $10.00 $2.10`, `Cost at list price $3.89`; it closes when the pointer leaves. With keyboard focus (Shift+Tab then Tab onto `Cost of claude-sonnet-4-5`) the card shows `anthropic/claude-sonnet-4-5`, `481.6K × $3.00`, …, `$2.75`, and it closes when focus moves on with Tab. A tap at 390×844 with `hasTouch` opens the same gpt-5 card, and a tap elsewhere closes it.
6. Unpriced models are tagged: **PASS**. deepseek-chat, both llama-3.3-70b rows, deepseek-reasoner and meta-llama/llama-3.3-70b-instruct read `Unpriced`, and `5 models unpriced` is linked (API `totals.unpriced_models: 5`). Hovering deepseek-chat's tag shows `No price on models.dev`, `…so its 796.6K tokens aren't in Cost at list price…`, `Looked for: deepseek-chat, deepseek/deepseek-chat`.
7. Health shows failures by reason, the Providers table, and collapsed Upstream Keys and Failure Rules: **PASS**. The hero reads `Failed 6`, `Succeeded 93.9%`, `Failed after 200 0`, `Retried 5`. The legend reads `Provider error 2 · Timeout 1 · Rate limited 1 · Other 2`. Hovering the bar shows all five reasons: `Provider error 2, Timeout 1, Rate limited 1, Refused 1, Caller left 1`. That matches `GET /api/usage/health?since=24h` → `reasons` overloaded 2, timeout 1, rate_limited 1, refused 1, caller_left 1. The Providers table lists 8 Providers with Requests, Succeeded (mistral `75.0%` in red), p50, p90 and Active/Cooling/Invalid (openrouter `1`/`1`). `Upstream Keys over time 5 of 22 keys had trouble` and `Failure Rules 4 rules matched 11 Attempts` are both `aria-expanded=false`. Expanded, they show 5 key rows (anthropic key-1/2, openrouter key-3 Cooling, key-5 Invalid, zai key-3) and the rules `server-error 5/2`, `rate-limited 3/1`, `bad-request 1/1`, `upstream-timeout 1/1`, which match `health.rules`.
8. Explore: metric, percentile, group and rollup change the chart and table: **PASS** in Bar mode. **The Line chart draws wrong values: see 12.** Changing the selects updates the URL, the title and the table: `Cost by Model, per hour` → `Duration P50 by Model` (`metric=duration`) → `Duration P90 by Model` (`p=90`; gemini-2.5-flash `2.3 s`) → `Duration P90 by Provider` (`group=provider`: gemini `2.2 s`, anthropic `2.1 s`, deepseek `1.6 s`, zai `1.3 s`, openai `0.3 s`) → `…over the whole range` (`per=none`: one bar per Provider, table has the `24 hours` column only). Cost by Caller per hour gives `vu $8.07 | $6.39 | $1.68`, and per day gives `24 hours | Today`.
9. Export CSV downloads the table: **PASS**. `iroha-cost-by-caller-24h.csv` → `vu,8.0694,24,6.389,1.6804`, `manh,4.44225,21,1.28325,3.159`, `studyon,0.0535,19,0.0321,0.0214`, `laptop,0.05169448,24,0.05169448,`, `ci,…`, `friend,,3,`. These are the same rows and values as the table (`vu $8.07 $6.39 $1.68`, …), at full precision and with ISO bucket headers. The CSV also has a `Requests` column that the table doesn't show.
10. States: **PASS**.
    - Loading: with `/api/usage/overview` delayed by 2.5 s the page is blank at 0.4 s and shows the skeleton at 1.6 s (`41-`, `42-loading`).
    - Empty install: the `--seed none` launcher before any traffic shows `No Requests yet`, `Usage fills in as Callers send Requests through a Gateway Key.` and a `New Gateway Key` button.
    - Prices not loaded: the `--prices none` launcher shows `Cost at list price –`, `Prices not loaded`, and the warning `Couldn't load prices from models.dev … models.dev is off: Iroha was started with --models-dev none.` with Try again. Counts still show (`Requests 32`).
    - No matches: `?caller=studyon&provider=gemini` shows the chips, `No Requests match these filters`, `studyon sent nothing to gemini in the last 7 days.` and Clear filters, on Overview, Health and Explore.
11. Dark mode and phone: **PASS**. With `colorScheme: dark` the `html` element gets class `dark` and the body background is `rgb(14, 14, 16)`. Charts, tables, hatch and the warning colours all read on dark (`50-`, `51-dark`). At 390×844 the bottom bar reads `Providers | Keys | Requests | Usage | Chat`, with Usage selected. Overview, Health and Explore lay out as in C39, with the range as a `24 hours` button.
12. Explore Line chart, outside the Verify bullets but part of C37 and the spec (`chart=line`): **FAIL**. A group with no value in a bucket is drawn at the top of the plot instead of being left out. Steps: `/usage?tab=explore&range=24h&group=caller&per=hour&chart=line`. The API gives laptop and ci a 11:00 point only (`laptop 0.0517`, `ci 0.0060`, no 12:00 point). The SVG paths are `var(--chart-4) M0,271.283L1018,0` (laptop) and `var(--chart-5) M0,272.842L1018,0` (Other = ci + friend), so both lines climb from $0 to the $8 gridline at `Now`. The table row next to it reads `laptop $0.05 $0.05 –`. It shows the same way when the page loads with `chart=line` and when you switch Bar → Line (`32-`, `34-explore-direct-line.png`, `35-`). The Dot chart leaves the point out, which is correct (`34-explore-direct-dot.png`). Expected: no point, or a gap, for a null value, as in Dot and the table. As it is, every Caller or model idle for one bucket looks like the top spender on Line. `web/src/ui/charts/Series.tsx` passes `rows` with `null` straight to Bklit's line chart.
13. Cross-check one number: **PASS**.
    - claude-sonnet-4-5, 12:00 UTC bucket: the bar menu reads `$3.06`, `4` Requests and `880K`. `GET /api/usage/overview?since=24h` series gives `cost 3.06, requests 4, tokens 880000, input 800000, cache_read 200000`. `GET /api/requests/stats?model=anthropic/claude-sonnet-4-5&from=2026-11-23T12:00:00Z&to=2026-11-23T13:00:00Z` gives `requests 4`, `tokens.total 880000`. By hand: (600K×$3 + 200K×$0.30 + 80K×$15)/1e6 = $3.06.
    - Totals: the hero reads `$12.62 / 98 / 9.1M / 32.3%`. The API gives `cost 12.62284128, requests 98, tokens 9059000`. `/api/requests/stats?since=24h` gives `requests 98, failed 6, tokens.total 9059000`, and `cache_read/input` = 2676396/8274700 = 32.3%.

Screenshots: `C:\Users\ADMIN\iroha-design\usage-verify\`. They show:
- `01-empty-install`, `02-prices-not-loaded`: the empty install and models.dev off.
- `10-overview-24h`, `12-overview-7d`, `11-hero-*`: the four hero tabs with their charts.
- `13-bar-menu`, `14-view-requests`: the bar menu and where View Requests lands.
- `15`, `16`, `18-price-card-*`: the price card on hover, focus and tap at phone width.
- `17-unpriced-card`.
- `20-health`, `21-health-expanded`, `22-health-hover`.
- `30`–`33-explore-*`, `34-explore-direct-line` and `34-explore-direct-dot` (the bug in 12), `35-explore-switched-line`.
- `40-no-matches`, `41`/`42-loading`.
- `50`/`51-dark-*`.
- `60`–`63-phone-*`.
- `explore-export.csv`.
- The driver scripts, in `scripts/`.

Notes:
- **Blocker:** item 12 above. Everything in "Verify" held. The Line chart shows wrong values whenever a group is missing from a bucket.
- Explore takes its buckets from `series` (`exploreChart`: `new Set(e.series.map(s => s.bucket))`), not from `range.buckets`. So empty buckets are dropped: 24 h per hour drew 1 column (later 2), where `range.buckets` has 25 and Overview draws all 25. On a 7 d or 30 d range with idle days, Explore puts non-adjacent days side by side and its time axis is not linear. Not seen here only because both of my hours were adjacent.
- Overview drops the Provider from model names, so different models show the same name. `glm-4.6` (the Pool) and `zai/glm-4.6`, `gemini-2.5-flash` and `gemini/gemini-2.5-flash`, and `llama-3.3-70b` and `groq/llama-3.3-70b` each appear as two identical rows in Models, and as identical `Cost of glm-4.6: …` button labels. Explore shows the full names.
- On a phone, 24 h ticks run into each other: `18:0021:0000:0003:00…15:00 Now` (`60-`, `62-phone-*`). 7 d is fine (`16 17 … 22 Today`).
- With `--prices none`, each model row reads `Unpriced`, and the API counts `unpriced_models: 19`, although the cause is that no catalog is loaded. The hero and the warning give the right cause.
- The price card rounds unit prices to cents: gpt-5 cache read is $0.125 on models.dev but shows `752.56K × $0.13 = $0.09`, and that product doesn't add up as shown.
- View Requests from the current bucket ends at the time the page fetched, not the bucket's end. Clicked in the first minute of an hour, the chip reads `19:00 – 19:00`, and later Requests from that hour aren't listed.
- Accepted gaps, seen and not breaking anything:
  - Health's Retried and Failed after 200 tabs show no chart.
  - Explore has no "then by" and no Status/Stream chips.
  - The Requests chip shows local time over UTC buckets.
- Only one day of history was available, so the 7 d chart shows a single bar. Movers show `New` with previous `$0.00`, the hero deltas are `–`, and "vs previous" was not exercised with real previous-period data. Durations from the fakes are 1–2 ms except in the second batch, so the Health p50s read `1 ms`.
- Duration axes with values under 1 s read `0 s` on every tick (`31-explore-duration-p90-provider.png`, first batch only).
