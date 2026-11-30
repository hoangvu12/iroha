# 03: An Endpoint refusing `max_tokens` fails the whole Request

Status: done (merged into `main`)
Blocked by: none

## Why

Production, 2026-11-24: a Pi client sent an OpenAI chat request with `max_tokens` for `gpt/gpt-6-astra`. Attempts:

1. `ai.plooza.ru` / keyless-21 → 401 → retry_elsewhere.
2. `116.203.190.123` / keyless-29 → 400; read as a refused `prompt_cache_key` (the passthrough fallback: the only change Iroha made), asked again on the same key without it.
3. Same Endpoint and key → `400 [400]: Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.` → `bad-request`, `fail_request`. The Caller got the 400.

Cause in the code: no Failure Rule knows this refusal, so it falls to the catch-all 4xx → `fail_request` (`budget.go` `applyDecision`, `retry.go` `Record` stops the Request on `FailRequest`), and Iroha never changes a Caller's field other than the model. Other relays in the `gpt` pool accept `max_tokens`, and `max_tokens` is a valid OpenAI chat field; only the relay Iroha happened to pick wants the newer name.

## Options weighed

- **Endpoint `renames`**: only maps model names. Renaming body fields per Endpoint would be a new setting the Owner must set on each relay; keyless relays come and go, so it would always lag.
- **Failure Rule → `retry_elsewhere`**: moves on to another relay, but spends an Attempt of the budget, gets no answer from a relay that would serve the request with the field renamed, and fails when the pool has only such relays. For a keyless key that serves only that relay, `keylessDecision` would also cool it.
- **Ask again on the same key with the field renamed** (chosen): the same pattern as the cache retry (`caching.go` `askAgainWithoutCacheAdditions`). Needs no configuration, works on any relay as it appears, gets the answer from the relay already picked, and costs no Attempt of the budget.

## What changed

- `gateway/tokens.go`: `refusedMaxTokens` matches a 400/422 from an OpenAI Chat Endpoint whose body names `max_tokens`, `max_completion_tokens` and "supported", when the body sent had `max_tokens` and no `max_completion_tokens`. It is checked before the Failure Rules and the cache retry.
- `gateway/retry.go`: the cache retry's step kind is now `askAgain`, and the per-Endpoint flag is a set of `adjustments` (`withoutCacheAdditions`, `maxCompletionTokens`). A refusal queues an `askAgain` step on the same key (outside `max_attempts`) and every later Attempt to that Endpoint in the Request gets the adjustment.
- `gateway/attempt.go`: with `maxCompletionTokens`, the outbound body has `max_tokens` renamed to `max_completion_tokens` (`jsonedit.go` `renameField`, value and position unchanged). This covers passthrough and requests translated to OpenAI Chat.
- The first Attempt records outcome `retry_elsewhere`, reason "the Endpoint refused max_tokens and asked for max_completion_tokens", action "Asked again at once on the same key with max_tokens renamed to max_completion_tokens."; the key's state is unchanged.
- Docs: skill `20_gateway.md`, chat route description, `docs/agents/architecture.md`.

Not done: the rename is remembered per Request only, so each new Request to that relay pays one extra (free) Attempt. Remembering it per Endpoint would need stored state; left for later if the logs show it matters.

## Verify

- A Provider with one OpenAI Chat Endpoint whose fake answers `400 {"error":{"message":"[400]: Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.","type":"bad_request"}}` and then succeeds: a Caller's chat request with `max_tokens: 300` gets 200 and the answer, also with the Provider's `max_attempts` at 1. The fake receives two requests on the same key: the first with `max_tokens: 300`, the second with `max_completion_tokens: 300` and no `max_tokens`. `GET /api/requests/<id>` shows the first Attempt `retry_elsewhere` with the action above.
- The same through an Anthropic Messages Caller translated to the OpenAI Chat Endpoint: the retry carries `max_completion_tokens`.
- With the Endpoint's `send_prompt_cache_key` off (otherwise each failing 400 first gets the free retry without `prompt_cache_key`, one Attempt more): a Caller who sent both `max_tokens` and `max_completion_tokens` gets the 400 after one Attempt. If the renamed request is refused the same way again, the Caller gets that 400 after two Attempts.
- Another 400 (e.g. "messages: Expected array") still fails the Request after one Attempt.

## Comments

### Verification of 03-max-tokens-refusal: PASS+NOTES (verifier agent, 2026-11-30)

Ran `go build -o $TEMP/iroha-verify-run-mct/iroha-dev.exe ./cmd/iroha-dev` and started that binary on `fix/max-completion-tokens` at `7ee4bed` (dirty: only untracked `.scratch/HANDOFF.md`). Seed was demo; the UI was not built because no pages were needed. Setup: Provider `vmt` (`max_attempts: 1`), one Endpoint `chat` (openai-chat, on the openai-chat fake), and keys `k1`, `k2`. Every Caller request used Gateway Key `laptop` and model `vmt/gpt-6-astra`. Each case reset the fake first, then queued replies with `POST <control>/next?reply=400&status=400&message=[400]: Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.`. Bodies come from `GET <control>/requests` `raw`, and records from `GET /api/requests/<id>`.

1. A chat Caller with `max_tokens: 300` gets 200 when `max_attempts` is 1: **PASS**. `POST /v1/chat/completions` → `200`, `"content":"Hello from the fake openai-chat upstream."`, `req_iqiyivfierniksr3`.
   - Fake, request #1 (key `...bbbbb2` = k2): `"max_tokens": 300`.
   - Fake, request #2 (same key): `"max_completion_tokens": 300`, with no `max_tokens` in raw. The value and position are unchanged.
   - Record: `attempt_count: 2`. `#1 k2 400 outcome=retry_elsewhere reason="the Endpoint refused max_tokens and asked for max_completion_tokens" action="Asked again at once on the same key with max_tokens renamed to max_completion_tokens."` was followed by `#2 k2 200`.
   - Afterwards `GET /api/providers/vmt/keys` shows k1 and k2 `active`, "Added; no Attempt has failed since."
2. Anthropic Messages Caller translated to the OpenAI Chat Endpoint: **PASS**. `POST /v1/messages` with `max_tokens: 300` → `200` and an Anthropic `type: message` answer (`req_3gcp6dbrbicjimde`). The fake got `{"max_tokens":300,...}` and then `{"max_completion_tokens":300,...}` on k1 both times. The record shows `#1 k1 400 retry_elsewhere` (same reason and action) and `#2 k1 200`.
3. The Caller sent both `max_tokens` and `max_completion_tokens`, so Iroha passes the refusal on: **PASS**. With the Endpoint's `send_prompt_cache_key: off`, the Caller got `400 upstream_rejected` after 1 Attempt (`req_x6w3gonbv6xmkcf5`). The record shows `#1 k1 400 rule=bad-request outcome=fail_request`, and the fake got one request with both fields unchanged.
4. The renamed request is refused the same way again: **PASS**. With cache key off: `400 upstream_rejected` after 2 Attempts (`req_u6edgcewp5p6ynhs`). The record shows `#1 k2 400 retry_elsewhere` (max_tokens reason) and `#2 k2 400 rule=bad-request fail_request`. The fake got `max_tokens: 300`, then `max_completion_tokens: 300`. No third Attempt was made.
5. Another 400 (`messages: Expected array`) still fails the Request: **PASS**. With cache key off: `400 upstream_rejected` after 1 Attempt (`req_utycyjukz2rzvcbf`). The record shows `#1 k2 400 rule=bad-request outcome=fail_request reason="400 bad_request: messages: Expected array"`, and the fake got `max_tokens: 300` with no rename.

Beyond the Verify list:
- **Streaming chat Caller:** `200` SSE (`req_bci7fvqddy2avros`). The retry carried `max_completion_tokens` and kept `stream_options`.
- **422 refusal:** handled the same way (`req_ycdqptl5pwusw4tz`: `#1 k2 422 retry_elsewhere`, `#2 k2 200`).
- **The rename lasts for the rest of the Request:** with `max_attempts: 3` and replies of refusal, then 500 (`req_whtjtpbhqec6aagi`), the attempts were `#1 k2 400 retry_elsewhere`, `#2 k2 500 server-error retry_elsewhere` (sent as `max_completion_tokens`) and `#3 k1 200`. The failover to k1 was also sent as `max_completion_tokens`.

Notes:
- **Attempt counts with prompt caching on.** Checks 3–5 match the ticket's Attempt counts only when Iroha adds nothing for the prompt cache. With the Endpoint's defaults (`send_prompt_cache_key` on), each failing 400 first gets the documented free cache retry:
  - Case 3a: 2 Attempts, `#1 retry_elsewhere` "refused the request with prompt_cache_key added by Iroha…", then `#2 fail_request`.
  - Case 3b: 3 Attempts. Rename, then the cache retry, then `fail_request`.
  - Case 4: 2 Attempts.

  In every case the Caller still gets the 400 and no other key is tried. The max_tokens check runs before the cache retry, as the ticket says. The "after one/two Attempts" in Verify assumes no cache additions; the ticket should say so.
- The fake's error body has `type: invalid_request_error` and `code: bad_request`, not the ticket's `type: bad_request`. Detection depends on the message, and it matched.
