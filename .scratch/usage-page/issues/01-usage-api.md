# 01: Usage API, models.dev prices, Requests time window

Status: in progress (branch `feat/usage-api`)
Blocked by: none

## What
Backend for the Usage page: models.dev prices in `internal/modelmeta`, the new package `internal/usagestats` with `GET /api/usage/overview`, `/health` and `/explore`, and `from`/`to` on the `/api/requests` filters. The contract is `.scratch/usage-page/spec.md`, which is binding: field names, units and semantics. The frontend is built against it in parallel.

## Verify
- `GET /api/usage/overview?since=168h` on a fresh `iroha-dev` after some test traffic: totals match `/api/requests/stats` for the same range. Cost equals tokens × the price for a model the catalog has, and a model it lacks is listed in `unpriced_wire_models`. iroha-dev has models.dev off, so the prices part is shown with a catalog fixture or a test.
- `/health` classifies a timeout, a billing cooling, a `caller_gone` and a `fail_request` into their reasons, and the key strip shows a cooling span after a 429.
- `/explore?metric=duration&percentile=90&group=provider&rollup=day` returns series and rows.
- `/api/requests?from=&to=` limits the feed to the window.

## Comments
