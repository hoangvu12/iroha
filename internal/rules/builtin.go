package rules

var Builtin = []Rule{
	{
		Name: "dashscope-arrearage", Host: hostDashScope, Code: []string{"Arrearage"},
		Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "DashScope Arrearage (\"make sure your account is in good standing\"): the account is overdue. Cool the key 15 min; it serves again once the Owner pays.",
	},
	{
		Name: "dashscope-free-tier-spent", Host: hostDashScope, Code: []string{"AllocationQuota.FreeTierOnly"},
		Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "DashScope AllocationQuota.FreeTierOnly: the free quota is spent and paid use is off. Billing, not a refused key: cool the key 15 min.",
	},
	{
		Name: "dashscope-account-standing", Host: hostDashScope, Status: []string{"400", "403"},
		Body:    `good standing|arrear|overdue|add funds`,
		Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "DashScope 400/403 whose message names arrears (\"good standing\", \"overdue\", \"add funds\"): billing. Cool the key 15 min.",
	},
	{
		Name: "dashscope-model-refused", Host: hostDashScope,
		Code:        []string{"model_not_found", "model_not_supported", "Model.AccessDenied"},
		Outcome:     ModelGap,
		Description: "DashScope model_not_found, model_not_supported or Model.AccessDenied: this key's tier cannot use this model, even when its own model list shows it. Record a Model Gap; the key keeps serving other models.",
	},
	{
		Name: "dashscope-model-unsupported", Host: hostDashScope, Status: []string{"400"},
		Code: []string{"invalid_parameter_error"}, Body: "model `[^`]*` is not supported",
		Outcome:     ModelGap,
		Description: "DashScope 400 invalid_parameter_error saying \"model `X` is not supported\": the key's tier lacks the model. Other invalid_parameter_error answers (a bad temperature) still fail the Request.",
	},
	{
		Name: "dashscope-model-access-denied", Host: hostDashScope, Code: []string{"access_denied"},
		Body: `model access denied`, Outcome: ModelGap,
		Description: "DashScope access_denied saying \"Model access denied\": this key may not use this model. (access_denied about the key's own restrictions is left to the generic 403 rules.)",
	},
	{
		Name: "dashscope-product-not-activated", Host: hostDashScope, Status: []string{"400"},
		Code: []string{"invalid_parameter_error"}, Body: `product is not activated`,
		Outcome:     ModelGap,
		Description: "DashScope 400 invalid_parameter_error \"The product is not activated\": the account has not activated the product behind this model (third-party models such as MiniMax/... are sold separately), while the key keeps serving its other models. Record a Model Gap.",
	},
	{
		Name: "dashscope-data-inspection", Host: hostDashScope, Code: []string{"data_inspection_failed"},
		Outcome:     RetryElsewhere,
		Description: "DashScope data_inspection_failed (content moderation): try the next candidate, another key or region may accept it; the key is fine.",
	},

	// Z.ai answers 429 for ten meanings; its numeric error.code decides
	// (FAIL-12). The rules match the code alone, so a code sent as an error
	// event in a 200 stream reads the same.
	{
		Name: "zai-plan-billing", Host: hostZai, Code: []string{"1113", "1309", "1314"},
		Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "Z.ai 1113 (no balance or resource package), 1309 (coding plan expired), 1314 (enterprise plan expired): billing. Cool the key 15 min.",
	},
	{
		Name: "zai-usage-window", Host: hostZai,
		Code:    []string{"1308", "1310", "1316", "1317", "1318", "1319", "1320", "1321"},
		Outcome: CoolingKey, Reset: []string{"json:error.next_flush_time"},
		Description: "Z.ai 1308 (5-hour), 1310 (weekly/monthly), 1316-1321 (5-hour/7-day overage) usage windows: cool the key until error.next_flush_time (Unix ms or a date), else Retry-After, else the default.",
	},
	{
		Name: "zai-rate-limit", Host: hostZai, Code: []string{"1302", "1304"},
		Outcome:     CoolingKey,
		Description: "Z.ai 1302 (rate limit) and 1304 (daily call limit): the limit is the key's, not one model's. Cool the key (60 s, doubling on repeats).",
	},
	{
		Name: "zai-fair-use", Host: hostZai, Code: []string{"1313"},
		Outcome: CoolingKey, CoolingSeconds: 3600,
		Description: "Z.ai 1313 fair-use restriction: lifted only on request to Z.ai, and the quota endpoint does not show it. Cool the key 1 h instead of wasting an Attempt on every Request.",
	},
	{
		Name: "zai-overloaded", Host: hostZai, Code: []string{"1305"},
		Outcome:     RetryElsewhere,
		Description: "Z.ai 1305: the service or model is overloaded. Try the next candidate; the key is fine.",
	},
	{
		Name: "zai-model-not-in-plan", Host: hostZai, Code: []string{"1311"},
		Outcome:     ModelGap,
		Description: "Z.ai 1311: this key's plan does not include the model. Record a Model Gap and try a key whose plan may differ.",
	},
	{
		Name: "zai-wrong-product", Host: hostZai, Code: []string{"1315"},
		Outcome:     Invalid,
		Description: "Z.ai 1315: the key belongs to another Z.ai product (such as an enterprise coding key on this Endpoint). It never works here until the Owner replaces it or restricts it to the right Endpoint.",
	},

	{
		Name: "minimax-insufficient-balance", Host: hostMiniMax, Status: []string{"402"},
		Code:    []string{"insufficient_balance", "insufficient_balance_error", "billing_error", "payment_required"},
		Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "MiniMax 402 insufficient_balance: the account is out of credit. Cool the key 15 min.",
	},
	{
		Name: "minimax-rate-limit", Host: hostMiniMax, Status: []string{"429"},
		Code:        []string{"rate_limit_exceeded", "rate_limit_error"},
		Outcome:     CoolingKey,
		Description: "MiniMax 429 rate_limit_error: the key's window is spent for every model. Cool the key until Retry-After (else the default).",
	},
	{
		Name: "minimax-base-resp-balance", Host: hostMiniMax, Code: []string{"1008"},
		Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "MiniMax base_resp.status_code 1008 (insufficient balance), sent inside a 200 answer: billing. Cool the key 15 min.",
	},
	{
		Name: "minimax-base-resp-rate-limit", Host: hostMiniMax, Code: []string{"1002", "1039"},
		Outcome:     CoolingKey,
		Description: "MiniMax base_resp.status_code 1002 (requests per minute) or 1039 (tokens per minute), sent inside a 200 answer: cool the key.",
	},
	{
		Name: "minimax-base-resp-auth", Host: hostMiniMax, Code: []string{"1004", "2049"},
		Outcome:     Invalid,
		Description: "MiniMax base_resp.status_code 1004 (authentication failed) or 2049 (invalid API key), sent inside a 200 answer: the key is refused.",
	},
	{
		Name: "minimax-base-resp-request", Host: hostMiniMax, Code: []string{"1026", "1027", "2013"},
		Outcome:     FailRequest,
		Description: "MiniMax base_resp.status_code 1026/1027 (sensitive input or output) or 2013 (invalid parameters), sent inside a 200 answer: the request itself is refused.",
	},

	{
		Name: "mistral-billing", Host: hostMistral, Status: []string{"402"}, Code: []string{"billing_*"},
		Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "Mistral 402 with a billing_ type (billing_customer_monthly_spending_limit_reached, code 2300): the monthly spending limit is reached. Cool the key 15 min instead of spending the first Attempt of every Request on it.",
	},

	{
		Name: "nous-insufficient-credits", Host: hostNous, Status: []string{"404"},
		Code: []string{"insufficient_credits_for_paid_model"}, Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "Nous Research 404 insufficient_credits_for_paid_model: the account has no credits. Not a missing model: cool the whole key 15 min (free models are given up with it, as v1 chose).",
	},

	{
		Name: "openrouter-moderation", Host: hostOpenRouter, Status: []string{"403"}, Body: `flagged|moderation`,
		Outcome:     FailRequest,
		Description: "OpenRouter 403 \"requires moderation ... input was flagged\": the content was refused, not the key or the model. Fail the Request with the Provider's message.",
	},

	{
		Name: "insufficient-quota", Code: []string{"insufficient_quota"},
		Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "insufficient_quota (OpenAI's \"You exceeded your current quota\", usually a 429): billing, not a rate limit. Cool the key 15 min.",
	},
	{
		Name: "credit-balance-too-low", Status: []string{"400", "402", "403"}, Body: `credit balance is too low`,
		Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Description: "\"Your credit balance is too low\" (Anthropic answers it as a 400): billing, not a bad request. Cool the key 15 min and try another.",
	},
	{
		Name: "deepai-theos-exhausted", Code: []string{"theos_exhausted"},
		Outcome:     CoolingKeyModel,
		Reset:       []string{`body:They refresh at\s+(\d{4}-\d\d-\d\d[t ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:z|[+-]\d\d:?\d\d)?)`},
		Description: "DeepAI theos_exhausted (\"You've used today's Theos. They refresh at <time>\"): the account's daily allowance is spent. Cool the key for this model until the time the message names, so the router stops trying it before the allowance comes back.",
	},
	{
		Name: "deepai-request-too-large", Code: []string{"theos_request_too_large"},
		Outcome: RetryElsewhere, Free: true,
		Description: "theos_request_too_large (the deepai-proxy's own answer: the request's prompt costs more than the Theos left on this key): the key is healthy, the request is too big for its balance. Try the next key and leave this one as it is; the refusal is instant, so it uses no Attempt of the budget (late in the day most keys are low, and a few such refusals in a row used to fail the Request).",
	},
	{
		Name: "edge-blocked-request", Status: []string{"403"},
		Body:        `blocked access based on your browser's signature|browser_signature_banned|Error 1010`,
		Outcome:     FailRequest,
		Description: "A Cloudflare 1010 (\"The site owner has blocked access based on your browser's signature\"): the edge refused the request, not the key. Fail the Request with the edge's message; another key would be refused the same way.",
	},
	{
		// The deepai-proxy passes the upstream refusal through unchanged (code
		// theos_insufficient, "wait for your Theos to refresh at <time>"); the
		// proxy's own wording, "try again at <time>", is accepted too.
		Name: "deepai-pool-spent", Code: []string{"theos_insufficient", "network_bound"},
		Outcome:     CoolingKeyModel,
		Reset:       []string{`body:(?:try again at|wait for your Theos to refresh at)\s+(\d{4}-\d\d-\d\d[t ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:z|[+-]\d\d:?\d\d)?)`},
		Description: "DeepAI's daily Theos cannot cover this request (\"You do not have enough Theos left for this request. Start a new conversation, or wait for your Theos to refresh at <time>\"): the request is too big for the account's daily allowance, or the allowance is spent. Cool the key for this model until the time the message names, so the router moves on to a key whose allowance can cover the request.",
	},
	{
		Name: "deepai-check-in-refused", Code: []string{"check_in_refused"},
		Outcome:     RetryElsewhere,
		Description: "DeepAI check_in_refused (check-in restarted too often today): the balance is unknown, not spent. Try the next candidate and leave the key as it is.",
	},

	{
		Name: "resource-pressure", Code: []string{"resource_pressure"},
		Outcome: CoolingKey, CoolingSeconds: 30,
		Description: "resource_pressure (a relay's 503 \"Service temporarily unavailable due to resource pressure. Retry shortly.\"): the server behind this key is overloaded. Cool the key 30 s, so the next Requests start on another key instead of spending their first Attempt here.",
	},
	{
		Name: "router-model-unavailable", Status: []string{"400", "404"},
		Body:        `unable to determine provider for model|is not available in the active live catalog|ambiguous model '|invalid model name passed in model=`,
		Outcome:     ModelGap,
		Description: "A router or LiteLLM proxy in front of the Endpoint cannot route this model for this key (\"Unable to determine provider for model\", \"is not available in the active live catalog for provider\", \"Ambiguous model\", \"Invalid model name passed in model=\"): another key's router may have it. Record a Model Gap; the key keeps serving others.",
	},

	{
		Name: "unauthorized", Status: []string{"401"}, Outcome: Invalid,
		Description: "401: the Provider does not accept the key. It stays out until a test passes or its secret changes.",
	},
	{
		Name: "forbidden-model", Status: []string{"403"}, Body: `\bmodels?\b`, Outcome: ModelGap,
		Description: "403 naming a model: this key may not use this model; it keeps serving others.",
	},
	{
		Name: "forbidden-billing", Status: []string{"403"}, Outcome: CoolingKey, CoolingSeconds: BillingCooling,
		Body:        `billing|balance|credit\b|credits|quota|payment|arrear|overdue|add funds|subscription`,
		Description: "403 naming billing (balance, credit, quota, payment, subscription): the account cannot pay. Cool the key 15 min rather than marking it invalid; it serves again once the Owner pays.",
	},
	{
		Name: "forbidden-account", Status: []string{"403"}, Outcome: Invalid,
		Body:        `api.?key|credential|verif|profile|account|suspend|banned|deactivat|disabled|revoked|expired`,
		Description: "403 naming an account condition (suspended, unverified such as ModelScope's \"complete your profile via email verification\", revoked): the key itself is refused.",
	},
	{
		Name: "forbidden", Status: []string{"403"}, Outcome: CoolingKeyModel,
		Description: "Any other 403: cool the key for this model and try another key.",
	},
	{
		Name: "payment-required", Status: []string{"402"}, Outcome: CoolingKey,
		Description: "402: the account behind the key cannot pay; cool the whole key and try another.",
	},
	{
		Name: "model-not-found", Status: []string{"404"}, Body: `\bmodels?\b`, Outcome: ModelGap,
		Description: "404 naming a model: this key cannot serve this model; try another key.",
	},
	{
		Name: "model-code-not-found", Status: []string{"400", "404"}, Code: []string{"model_not_found", "model_not_supported"},
		Outcome:     ModelGap,
		Description: "400 or 404 with the code model_not_found or model_not_supported, whatever the message says (relays send it with \"No active credentials for provider: openai\" or \"not supported when using Codex with a ChatGPT account\"): this key cannot serve this model; try another key.",
	},
	{
		Name: "endpoint-path-not-found", Status: []string{"404"}, Body: `^\s*404 page not found\s*$|<title>\s*404|(?m:^Route [a-z]+:\S* not found$)`, Outcome: RetryElsewhere,
		Description: "404 that is a web server's page (\"404 page not found\" as plain text, an HTML page titled 404, or Fastify's message \"Route POST:/path not found\"): the Endpoint's path is wrong, not the request. Try the next candidate (another Endpoint or key); the key is fine.",
	},
	{
		Name: "endpoint-body-too-large", Status: []string{"413"}, Outcome: RetryElsewhere,
		Description: "413: a proxy in front of this Endpoint limits the body size; another Endpoint may take the request. Try the next candidate; the key is fine.",
	},
	{
		Name: "rate-limited", Status: []string{"429"}, Outcome: CoolingKeyModel,
		Description: "429: cool the key for this model until Retry-After (else 60 s, doubling on repeats up to 1 h). Three models within 5 minutes cool the whole key.",
	},
	{
		Name: "upstream-timeout", Status: []string{"408", "timeout"}, Outcome: RetryElsewhere,
		Description: "No answer in time: try the next key. An Attempt that used up its time is never replayed on the same key.",
	},
	{
		Name: "server-error", Status: []string{"5xx"}, Outcome: RetryElsewhere,
		Description: "5xx (Anthropic's 529 overloaded included): the Provider failed; try the next key without changing this one.",
	},
	{
		Name: "network", Status: []string{"network"}, Outcome: RetryElsewhere,
		Description: "No response at all (connection refused or broken): try the next key.",
	},
	{
		Name: "bad-request", Status: []string{"4xx"}, Outcome: FailRequest,
		Description: "Any other 4xx: the request itself was refused, so another key would fail the same way; the Caller gets the Provider's message.",
	},
}

// BillingCooling is how long built-in billing rules cool a key, in seconds.
const BillingCooling = 900

const (
	hostDashScope  = "aliyuncs.com,qianwenaiapi.com"
	hostZai        = "z.ai,bigmodel.cn"
	hostMiniMax    = "minimax.io,minimaxi.com,minimax.chat"
	hostMistral    = "mistral.ai"
	hostNous       = "nousresearch.com"
	hostOpenRouter = "openrouter.ai"
)

var Default = MustCompile(Builtin)
