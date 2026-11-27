## Keyless Providers

Some services need no key and no auth header (self-hosted vLLM or Ollama, free relays). Iroha serves them with a **keyless key**: an Upstream Key with no secret. Nothing is ever sent with it, in any auth style: no auth header, no auth query parameter, and a Caller's header in the auth slot is dropped. It is an ordinary key with a Key State and Model Gaps, and it appears in key counts (`keys.keyless` in `GET /api/providers/{provider}/summary` and `GET /api/overview`).

- **One step:** give the Endpoint `"auth_style": "none"`. If the Provider holds no Upstream Keys yet, Iroha adds the keyless key `keyless` in the same change (the response's `keyless_key`; one revert removes both).
- **By hand:** `PUT /api/providers/{provider}/keys/keyless` with `{}` (a name and no secret), for example on a relay whose Endpoint keeps `bearer` but ignores the header.
- A refusal of a keyless Attempt (401, 403) is never `invalid`, because nothing was sent to reject.
- **Dead relays cool.** A keyless key that can reach only one Endpoint (restricted to it, or the Provider's only Endpoint) cools when that Endpoint answers a failure Iroha would otherwise just move past (a 401 or 403, a 5xx, no answer, a timeout; not a `free` refusal) and the key has not served an Attempt there in the last 30 minutes. Cooling starts at 60 s and doubles on each repeat within an hour, up to 1 h; the next success clears it. A relay that served within the 30 minutes keeps its state, so a working relay's passing error does not take it out.
- A static header with an empty value is not sent, and drops the Caller's header of that name.
