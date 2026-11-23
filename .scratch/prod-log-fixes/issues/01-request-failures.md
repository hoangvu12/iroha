# 01: Request failures found in production logs

Status: in review (branch `fix/request-failures-from-prod-logs`)
Blocked by: none

## Why

Three days of ms02's journal (2026-11-20 to 23, 3,541 Requests) showed:

1. A stream that failed after its 200 was committed (e.g. `upstream_timeout` after keep-alives) is recorded `status 200` with an error code, and was counted and shown as a success: green "200 OK", missing from `status=failed`, in `succeeded` of `/api/requests/stats` and `/api/overview`.
2. 11 Requests panicked in `failAll` (`index out of range [-1]`): a ~4 MB body uploaded over 60-90 s (nginx `proxy_request_buffering off`) used the whole first-byte budget, which counted from arrival, so no Attempt was made.
3. A Caller that left during its upload was recorded as `400 invalid_request`; one that left while the Provider was being looked up as `500 internal`, with no cause logged.
4. deepai `theos_request_too_large` (the key's balance is too small for this request) used the 5-Attempt budget: 41 Requests failed after 5 such refusals.

## What changed

1. A completed Request with an error code is failed everywhere (`requests.SucceededCond`, `FailedCond`; filter, stats, overview, last served model). UI: red "Failed after 200" badge/pill and one line saying the status and stream headers were already sent.
2. The first-byte budget, its 95 s ceiling, the 10 s stream commit and the non-stream padding count from when the body has been read (`exchange.bodyRead`). `duration_ms`, `first_byte_ms` stay from arrival. If no Attempt fits, `failAll` answers `upstream_timeout` "was never asked" instead of panicking.
3. Errors while reading the body or routing become `499 caller_gone` when the Caller has gone; unexpected routing errors are logged. Admin routes the client cancelled are not logged as errors.
4. Failure Rules gain `free` (not for `fail_request`): the Attempt uses none of `max_attempts`, at most 20 per Request, time budget unchanged. Built-in `deepai-request-too-large` is free.

## Verify

- A streaming Request whose fake upstream stays silent past 60 s: the stream ends with an `upstream_timeout` error event; the Request shows status 200 with the error, is listed by `status=failed`, counted in `failed` by `/api/requests/stats`; the Requests page shows it red as "Failed after 200" (feed row, drawer pill, route view header and End panel, Details banner).
- A large body uploaded slowly (more than 60 s before the last byte) is answered normally; the first-byte budget still ends a silent upstream 60 s after the body arrived.
- `GET /api/rules`: `deepai-request-too-large` has `free: true`; `free: true` with `fail_request` is refused (400). A Provider whose fake answers `400 {"error":{"code":"theos_request_too_large",...}}` several times and then succeeds answers the Caller, with more Attempts than `max_attempts`.

## Comments

### Verification of 01-request-failures: PASS+NOTES (verifier agent, 2026-11-23)

Ran `iroha-dev.exe` (built with `go build ./cmd/iroha-dev`, no flags) on `fix/request-failures-from-prod-logs` at `0ab6bdd` (dirty: only the untracked `.scratch/HANDOFF.md`); seed demo, UI built (`npm --prefix web ci && npm --prefix web run build`, `"ui": true`). Fresh records for the checks: Gateway Key `verify` (all), Providers `v-stream` (Chat fake, 1 key), `v-upload` (Anthropic fake, 1 key), `v-upload-hang` (Responses fake, 1 key), `v-theos` (Chat fake, keys k1-k6, `max_attempts` 2). Uploads were driven by a small node client that writes the body in pieces over N seconds and timestamps every chunk of the answer.

`go vet ./...` → exit 0. `go test ./...` → exit 0 (36 packages ok).

1. A silent upstream on a stream ends with an `upstream_timeout` error event: **PASS**. `POST <chat control>/next?reply=hang`, then `POST /v1/chat/completions {"model":"v-stream/stream-test","stream":true}` → `t=10.0s response 200 content-type=text/event-stream`, `: keep-alive` at 10/25/40/55 s, `t=60.0s chunk: data: {"error":{"code":"upstream_timeout",...` then end (`req_hibf34w2msgne3jd`).
2. The Request records status 200 with the error, and is listed by `status=failed`: **PASS**. `GET /api/requests/req_hibf34w2msgne3jd` → `state completed, status 200, error.code upstream_timeout, duration_ms 60001`; `GET /api/requests?status=failed&provider=v-stream` → `[('req_hibf34w2msgne3jd', 200, 'upstream_timeout')]`.
3. It counts as `failed` in stats (and the overview): **PASS**. `GET /api/requests/stats?provider=v-stream` → `requests 1, succeeded 0, failed 1`; `GET /api/overview` → `v-stream: requests 1, succeeded 0, failed 1`.
4. The Requests page shows it as "Failed after 200" in red: **PASS** (see Notes for the feed row). `screenshot.cjs` (extended copy that also reads text and classes) → drawer pill `Failed after 200` (`bg-danger-tint text-danger-text`) and the line `Failed after 200: Iroha had already sent the status and stream headers, so the Caller got this error as a stream event.`; route view header badge `Failed after 200` (red), End card `Failed after 200`, End panel red pill plus `Status: Iroha had already sent the status and stream headers...`; Details banner with the same line. Feed row: red dot and `200` on a red-tinted row, with the title `Failed after 200. Iroha had already sent...`; the stats card reads `Succeeded 0.0%`. `problems: []` on all five pages.
5. A large body uploaded slowly (over 60 s) is answered normally: **PASS**. 4,185,114-byte body to `/providers/v-upload/v1/messages` written over 65 s → `t=65.2s body sent`, `t=65.3s response 200`, Anthropic message body; `GET /api/requests/req_mcjruq66ouxb5t55` → `status 200, error none, duration_ms 65258, first_byte_ms 65257, attempts 1` (durations still count from arrival).
6. The first-byte budget still ends a silent upstream 60 s after the body arrived: **PASS**. `POST <responses control>/next?reply=hang`, then a 4,185,067-byte body to `/v1/responses` (`v-upload-hang/resp-test`) over 65 s → `t=65.2s body sent`, `t=125.2s (+60.0s after body) response 504`, `upstream_timeout`, attempt reason `timeout: no response within the time budget (1m0s)`; the fake received the full body (`raw` 4,185,111 bytes); `duration_ms 125200`. No panic in `iroha-dev.log` (`grep -ci panic` → 0); `GET /api/logs?level=error&since=30m` → 0 entries.
7. `deepai-request-too-large` has `free: true`: **PASS**. `GET /api/rules` → `{"name":"deepai-request-too-large","code":["theos_request_too_large"],"outcome":"retry_elsewhere","free":true,"source":"builtin","enabled":true}`.
8. `free: true` with `fail_request` is refused: **PASS**. `POST /api/rules {"name":"v-free-fail","code":["x_test"],"outcome":"fail_request","free":true}` → `HTTP 400 invalid_request: rule "v-free-fail": free applies only to outcomes that try another key, not fail_request`. The same answer comes from `PATCH` to `fail_request` with `free: true` on a free rule; `PATCH {"outcome":"fail_request"}` alone clears `free` (after: `free` absent). `free` with `retry_elsewhere` (dry run) → 200.
9. Several theos refusals then a success answer the Caller, with more Attempts than `max_attempts`: **PASS**. `v-theos` `max_attempts` 2; `POST <chat control>/next?reply=400&count=4&code=theos_request_too_large`, then `POST /v1/chat/completions {"model":"v-theos/test-model"}` → `HTTP 200` with the fake's answer; `GET /api/requests/req_hb6zn6rxzrke7qhf` → `attempt_count 5`: #1-#4 (k3, k1, k6, k2) `400 deepai-request-too-large retry_elsewhere`, #5 k4 `200`. Control run: 4 queued `500`s → `HTTP 502 upstream_failed`, `attempt_count 2`, `stopped: all 2 Attempts of the budget used`.
10. Outside "Verify" (What changed 3): a Caller that leaves during its upload is `499 caller_gone`: **PASS**. I killed the upload client 3 s into a 30 s upload to `/providers/v-upload/v1/messages` → `GET /api/requests?limit=5` → `req_rgrjnydiyusi7m7j completed 499 caller_gone 3025ms`, and no error log entry.

Screenshots (outside the repo, deleted with the run dir at cleanup): `1-feed.png` (feed filtered to v-stream: red dot `200`, Succeeded 0.0%), `2-drawer.png` (drawer: red `Failed after 200` pill and the explanation line), `3-route.png` (route view: red header badge, End card `Failed after 200`), `4-route-end.png` (End panel selected: red pill and the `Status` row), `5-details.png` (Details banner).
Notes:
- In the feed row the status column shows a red dot and `200`; the words "Failed after 200" appear only in its hover title. Every other place the ticket lists shows the label itself. That matches the code (`StatusCell` keeps the number and adds the title), but "shows it red as 'Failed after 200' (feed row...)" is only true for the feed row when you hover it.
- `?status=200` still lists the failed stream (its status is 200), and `status=succeeded` is not a filter value (`400: Use an HTTP status such as 429, a class such as 5xx, or failed.`), so the feed has no "succeeded only" filter. I did not check this further.
- A nearby oddity, not from this change: the failed single-key `v-stream` Request's "Key choice" reads "This conversation's key couldn't serve; its next key was tried (prompt's start)" (`affinity.preferred_served: false`), but that Provider has no next key.
- Unchecked: an unexpected routing error being logged, and admin routes cancelled by the client not being logged as errors. The launcher can't make the store fail or cancel admin calls on cue. A Caller leaving *while routing* (as opposed to during its upload) was not driven, because routing finishes in milliseconds locally. These rely on `go test` only.
- Last served model and Provider success rates were not checked beyond `/api/overview`'s succeeded/failed counts.
