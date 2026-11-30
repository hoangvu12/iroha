# 03: An Endpoint refusing `max_tokens` fails the whole Request

Status: in review (branch `fix/max-completion-tokens`)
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
- A Caller who sent both `max_tokens` and `max_completion_tokens` gets the 400 after one Attempt. If the renamed request is refused the same way again, the Caller gets that 400 after two Attempts.
- Another 400 (e.g. "messages: Expected array") still fails the Request after one Attempt.

## Comments
