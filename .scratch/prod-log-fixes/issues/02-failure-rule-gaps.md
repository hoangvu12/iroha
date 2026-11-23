# 02: Failure Rule gaps found in every failed Request

Status: in review (branch `fix/request-failures-from-prod-logs`)
Blocked by: 01

## Why

All 373 failed Requests on ms02 (`status=failed` plus completed Requests with an error under a 2xx, 2026-11-19 to 23) were grouped by error, Provider, last Attempt's rule and reason. Groups where a refusal about one key or one Endpoint fell to `bad-request` (`fail_request`), so the Caller got the error while other keys could have served:

1. 18 Requests (gpt, Caller frost): relays answer `404 {"error":{"code":"model_not_found","message":"No active credentials for provider: openai"}}`. `model-not-found` needs the word "model" in the message, and `\bmodels?\b` does not match inside `model_not_found`. The same applies to `400 model_not_found` "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account" and the deepai-proxy's `400 model_not_found` "Model 'X' is not available on this endpoint."
2. 15 Requests: a router answers `400 bad_request` "Model 'X' is not available in the active live catalog for provider 'Y'" (minimax, gpt, gemini, claude); 3 more "Ambiguous model 'X'. Use provider/model prefix". The Owner's rules `router-model-unknown` ("Unable to determine provider for model") and `litellm-invalid-model` cover two other wordings from the same kind of relay; 10 earlier Requests failed before those rules were added.
3. 2 Requests (HP-MEDIA, dashscope `MiniMax/MiniMax-M3.1-Flash`): `400 invalid_parameter_error` "The product is not activated". The same key served deepseek-v4-pro, glm-5.3 and deepseek-v4.1-flash (68 Attempts with 200 in the journal), so this is about one model.
4. 6 deepai Requests in 12 minutes on 11-20: `404 {"message":"Route POST:/api/errors/not-started not found","error":"Not Found","statusCode":404}`, Fastify's 404 for a route it lacks. The Endpoint misrouted; the request was fine.
5. 118 failed Attempts on gpt and gemini relays: `503 {"error":{"code":"resource_pressure","message":"Service temporarily unavailable due to resource pressure. Retry shortly."}}`. `server-error` leaves the key as it is, so with conversation affinity every Request of a conversation spends its first Attempt on the same overloaded relay.

Reviewed and left alone:
- `404 page not found` (9), relay nginx `413` (2): before `endpoint-path-not-found` and `endpoint-body-too-large` reached production on 11-19.
- Cloudflare 1010 read as `forbidden` (6): before `edge-blocked-request` (11-20 14:17 UTC). deepai `theos_insufficient` read as `forbidden` (6): before `deepai-pool-spent` learned it.
- `500 internal` with no Attempt (2) and `400 invalid_request` "unexpected EOF" (2): Callers that left during their upload or routing, fixed in 01.
- Model IDs `pm_…` sent as model names by the Caller `Test` (8, one scripted `/api/test` sweep on 11-19): the caller's input.
- The rest are as intended: billing cooling (minimax, dashscope, z-ai), invalid keys, Model Gaps, timeouts, Callers leaving, broken upstream streams, Gateway Key scope refusals, one empty Responses input from frost.

## What changed

Built-in Failure Rules (`internal/rules/builtin.go`), each with a recorded production body in `builtin_test.go`:

1. `model-code-not-found`: 400 or 404 with code `model_not_found` or `model_not_supported`, whatever the message → `model_gap`. After `model-not-found`, so a 404 naming the model keeps its rule.
2. `router-model-unavailable`: 400 or 404 saying "Unable to determine provider for model", "is not available in the active live catalog", "Ambiguous model '" or "Invalid model name passed in model=" → `model_gap`. A `bad_request` naming none of these still fails the Request.
3. `dashscope-product-not-activated`: DashScope 400 `invalid_parameter_error` "product is not activated" → `model_gap`.
4. `endpoint-path-not-found` also matches Fastify's "Route <METHOD>:<path> not found" message → `retry_elsewhere`.
5. `resource-pressure`: code `resource_pressure` → `cooling_key` for 30 s (fixed; does not double).

Skill doc `25_key_states.md` lists them. Model Gaps still end after 24 h, on a passing key test, or by hand.

## Verify

- `GET /api/rules` lists the five rules above with these outcomes, `resource-pressure` with `cooling_seconds` 30.
- A Provider with two keys whose fake answers the first Attempt with `404 {"error":{"code":"model_not_found","message":"No active credentials for provider: openai"}}` and then succeeds answers the Caller 200; the first key gets a Model Gap for that model (`GET /api/providers/<handle>/model-gaps`), rule `model-code-not-found`.
- The same with `400 {"error":{"message":"Model 'm' is not available in the active live catalog for provider 'openrouter'.","code":"bad_request"}}` → 200, Model Gap, rule `router-model-unavailable`. With `400 {"error":{"message":"messages: Expected array, received undefined","code":"bad_request"}}` instead the Request fails with that 400 after one Attempt.
- `503 {"error":{"code":"resource_pressure",...}}` then success → 200; the first key is `cooling` for about 30 s, and the next Request starts on the other key.
- `POST /api/providers/<handle>/rules/classify` for a 404 with Fastify's body gives `endpoint-path-not-found`, `retry_elsewhere`.

## Comments
