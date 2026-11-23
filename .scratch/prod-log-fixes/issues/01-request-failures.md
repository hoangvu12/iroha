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
