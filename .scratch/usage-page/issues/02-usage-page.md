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
