package usagestats

import (
	"cmp"
	"context"
	"encoding/json"
	"net/url"
	"slices"
	"time"

	"github.com/hoangvu12/iroha/internal/keystate"
	"github.com/hoangvu12/iroha/internal/logs"
	"github.com/hoangvu12/iroha/internal/providers"
	"github.com/hoangvu12/iroha/internal/requests"
	"github.com/hoangvu12/iroha/internal/rules"
	"github.com/hoangvu12/iroha/internal/store"
)

type Health struct {
	Range     Range            `json:"range"`
	Totals    HealthTotals     `json:"totals"`
	Previous  HealthTotals     `json:"previous" doc:"The same counts over the previous period."`
	Failures  []FailurePoint   `json:"failures" doc:"Failed Requests per bucket and failure reason, oldest bucket first."`
	Reasons   []ReasonCount    `json:"reasons" doc:"Failed Requests per failure reason over the range, most first."`
	Providers []ProviderHealth `json:"providers" doc:"Every Provider that served or was tried for a Request in the range, most Requests first."`
	Rules     []RuleHits       `json:"rules" doc:"Every Failure Rule an Attempt in the range matched, most Attempts first."`
	Keys      []KeyStrip       `json:"keys" doc:"Upstream Keys with at least one cooling, Model Gap or invalid span in the range, by Provider and key name."`
	KeysTotal int              `json:"keys_total" doc:"Every Upstream Key (of the provider= Providers, when given)."`
}

type HealthTotals struct {
	Requests       int     `json:"requests" doc:"Every Request, in progress included."`
	Succeeded      int     `json:"succeeded" doc:"Finished with a status below 400 and no error."`
	Failed         int     `json:"failed" doc:"Finished with a status from 400, with an error, or interrupted."`
	FailedAfter200 int     `json:"failed_after_200" doc:"Part of failed: a stream that failed after its 200 was sent."`
	Retried        int     `json:"retried" doc:"Requests that needed more than one Attempt."`
	SuccessRate    float64 `json:"success_rate" doc:"succeeded / (succeeded + failed); 0 when none finished."`
	DurationP50Ms  *int64  `json:"duration_p50_ms" doc:"Median duration of succeeded Requests; null when none."`
	FirstByteP50Ms *int64  `json:"first_byte_p50_ms" doc:"Median time to the first token of succeeded Requests; null when none."`
}

type FailurePoint struct {
	Bucket   time.Time `json:"bucket"`
	Reason   string    `json:"reason" enum:"timeout,out_of_balance,overloaded,model_gap,rate_limited,invalid_key,refused,caller_left,other"`
	Requests int       `json:"requests"`
}

type ReasonCount struct {
	Reason   string `json:"reason" enum:"timeout,out_of_balance,overloaded,model_gap,rate_limited,invalid_key,refused,caller_left,other"`
	Requests int    `json:"requests"`
}

type ProviderHealth struct {
	Provider       string    `json:"provider" doc:"Handle."`
	Requests       int       `json:"requests"`
	Succeeded      int       `json:"succeeded"`
	Failed         int       `json:"failed"`
	SuccessRate    float64   `json:"success_rate"`
	DurationP50Ms  *int64    `json:"duration_p50_ms"`
	DurationP90Ms  *int64    `json:"duration_p90_ms"`
	DurationP99Ms  *int64    `json:"duration_p99_ms"`
	FirstByteP50Ms *int64    `json:"first_byte_p50_ms"`
	Keys           KeyCounts `json:"keys" doc:"Its Upstream Keys in each Key State now."`
}

type KeyCounts struct {
	Active   int `json:"active"`
	Cooling  int `json:"cooling"`
	Invalid  int `json:"invalid"`
	Disabled int `json:"disabled"`
}

type RuleHits struct {
	Rule           string `json:"rule"`
	Outcome        string `json:"outcome" enum:"invalid,cooling_key,cooling_key_model,model_gap,retry_elsewhere,fail_request" doc:"The rule's outcome now (as the Attempts recorded it when the rule no longer exists)."`
	CoolingSeconds int    `json:"cooling_seconds" doc:"The rule's fixed cooling; 0 for the default (60 s, doubling)."`
	Attempts       int    `json:"attempts" doc:"Attempts in the range that matched it."`
	FailedRequests int    `json:"failed_requests" doc:"Failed Requests whose last Attempt matched it."`
}

type KeyStrip struct {
	Provider      string `json:"provider"`
	UpstreamKeyID string `json:"upstream_key_id"`
	UpstreamKey   string `json:"upstream_key" doc:"The key's name."`
	State         string `json:"state" enum:"active,cooling,invalid,disabled" doc:"Its Key State now."`
	Spans         []Span `json:"spans" doc:"Oldest first."`
}

type Span struct {
	Kind  string    `json:"kind" enum:"cooling,model_gap,invalid"`
	From  time.Time `json:"from" doc:"Clipped to the range."`
	To    time.Time `json:"to" doc:"Clipped to the range; a span still open ends at the range's to."`
	Model string    `json:"model,omitempty" doc:"For a Model Gap, or a cooling of one model only: the wire model."`
}

const (
	reasonTimeout      = "timeout"
	reasonOutOfBalance = "out_of_balance"
	reasonOverloaded   = "overloaded"
	reasonModelGap     = "model_gap"
	reasonRateLimited  = "rate_limited"
	reasonInvalidKey   = "invalid_key"
	reasonRefused      = "refused"
	reasonCallerLeft   = "caller_left"
	reasonOther        = "other"
)

var reasons = []string{reasonTimeout, reasonOutOfBalance, reasonOverloaded, reasonModelGap, reasonRateLimited, reasonInvalidKey, reasonRefused, reasonCallerLeft, reasonOther}

type lastAttempt struct {
	errorCode, rule, outcome string
	status                   int
}

func reasonOf(a lastAttempt, set map[string]rules.Rule) string {
	outcome := rules.Outcome(a.outcome)
	billing := false
	if r, ok := set[a.rule]; ok && outcome == rules.CoolingKey && r.CoolingSeconds == rules.BillingCooling {
		billing = true
	}
	switch {
	case a.errorCode == "caller_gone":
		return reasonCallerLeft
	case a.rule == "upstream-timeout" || a.errorCode == "upstream_timeout":
		return reasonTimeout
	case billing || a.rule == "payment-required":
		return reasonOutOfBalance
	case a.rule == "resource-pressure":
		return reasonOverloaded
	case outcome == rules.ModelGap || a.errorCode == "model_unavailable":
		return reasonModelGap
	case outcome == rules.CoolingKeyModel || outcome == rules.CoolingKey:
		return reasonRateLimited
	case outcome == rules.Invalid:
		return reasonInvalidKey
	case outcome == rules.FailRequest:
		return reasonRefused
	case outcome == rules.RetryElsewhere && a.status >= 500 && a.status <= 599,
		a.errorCode == "upstream_failed" || a.errorCode == "upstream_unavailable":
		return reasonOverloaded
	}
	return reasonOther
}

type failure struct {
	bucket int64
	last   lastAttempt
	wire   string
	count  int
	tokens requests.Tokens
}

func (s *stats) failures(ctx context.Context, f requests.Filter, unit string) ([]failure, error) {
	f = f.And(requests.FailedCond)
	rows, err := s.DB.QueryContext(ctx, `SELECT r.b, r.error_code, coalesce(a.rule, ''), coalesce(a.outcome, ''), coalesce(a.status, 0), r.wire_model, count(*),
		coalesce(sum(r.input_tokens), 0), coalesce(sum(r.output_tokens), 0), coalesce(sum(r.cache_read_tokens), 0),
		coalesce(sum(r.cache_write_tokens), 0), coalesce(sum(r.cache_write_long_tokens), 0), coalesce(sum(r.reasoning_tokens), 0)
		FROM (SELECT id, `+bucketSQL(unit)+` AS b, error_code, wire_model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
			cache_write_long_tokens, reasoning_tokens FROM requests`+f.Where()+`) r
		LEFT JOIN attempts a ON a.request_id = r.id AND a.seq = (SELECT max(x.seq) FROM attempts x WHERE x.request_id = r.id)
		GROUP BY 1, 2, 3, 4, 5, 6`, f.Args()...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []failure
	for rows.Next() {
		var x failure
		t := &x.tokens
		if err := rows.Scan(&x.bucket, &x.last.errorCode, &x.last.rule, &x.last.outcome, &x.last.status, &x.wire, &x.count,
			&t.Input, &t.Output, &t.CacheRead, &t.CacheWrite, &t.CacheWriteLong, &t.Reasoning); err != nil {
			return nil, err
		}
		t.Total = t.Input + t.Output
		out = append(out, x)
	}
	return out, rows.Err()
}

func (s *stats) ruleSet() map[string]rules.Rule {
	out := map[string]rules.Rule{}
	if s.Rules == nil {
		for _, r := range rules.Builtin {
			out[r.Name] = r
		}
		return out
	}
	for _, r := range s.Rules().Rules() {
		out[r.Name] = r
	}
	return out
}

func (s *stats) health(ctx context.Context, q url.Values) (Health, error) {
	var out Health
	w, err := s.window(ctx, q, "")
	if err != nil {
		return out, err
	}
	if out.Range, err = s.rangeOf(ctx, w); err != nil {
		return out, err
	}
	now, err := s.groups(ctx, w.current(), unitNone, by{provider: true})
	if err != nil {
		return out, err
	}
	before, err := s.groups(ctx, w.previous(), unitNone, by{})
	if err != nil {
		return out, err
	}
	timesNow, err := s.timings(ctx, w.current(), unitNone, "provider_handle")
	if err != nil {
		return out, err
	}
	timesBefore, err := s.timings(ctx, w.previous(), unitNone, "''")
	if err != nil {
		return out, err
	}
	out.Totals, out.Previous = healthTotals(now, timesNow), healthTotals(before, timesBefore)

	set := s.ruleSet()
	fails, err := s.failures(ctx, w.current(), w.unit)
	if err != nil {
		return out, err
	}
	type fk struct {
		bucket int64
		reason string
	}
	perBucket := map[fk]int{}
	perReason := map[string]int{}
	failedByRule := map[string]int{}
	for _, x := range fails {
		r := reasonOf(x.last, set)
		perBucket[fk{x.bucket, r}] += x.count
		perReason[r] += x.count
		if x.last.rule != "" {
			failedByRule[x.last.rule] += x.count
		}
	}
	out.Failures = make([]FailurePoint, 0, len(perBucket))
	for k, n := range perBucket {
		out.Failures = append(out.Failures, FailurePoint{Bucket: store.FromMillis(k.bucket), Reason: k.reason, Requests: n})
	}
	slices.SortFunc(out.Failures, func(a, b FailurePoint) int {
		return cmp.Or(a.Bucket.Compare(b.Bucket), cmp.Compare(slices.Index(reasons, a.Reason), slices.Index(reasons, b.Reason)))
	})
	out.Reasons = make([]ReasonCount, 0, len(perReason))
	for r, n := range perReason {
		out.Reasons = append(out.Reasons, ReasonCount{Reason: r, Requests: n})
	}
	slices.SortFunc(out.Reasons, func(a, b ReasonCount) int {
		return cmp.Or(cmp.Compare(b.Requests, a.Requests), cmp.Compare(slices.Index(reasons, a.Reason), slices.Index(reasons, b.Reason)))
	})

	keys, err := providers.KeyStates(ctx, s.DB, w.to)
	if err != nil {
		return out, err
	}
	if len(w.providers) > 0 {
		keys = slices.DeleteFunc(keys, func(k providers.KeyState) bool { return !slices.Contains(w.providers, k.Provider) })
	}
	out.KeysTotal = len(keys)
	out.Providers = providerHealth(now, timesNow, keys)
	if out.Rules, err = s.ruleHits(ctx, w.current(), w.from, set, failedByRule); err != nil {
		return out, err
	}
	if out.Keys, err = s.keyStrips(ctx, w, keys); err != nil {
		return out, err
	}
	return out, nil
}

func healthTotals(groups []group, times []timing) HealthTotals {
	var t HealthTotals
	for _, g := range groups {
		t.Requests += g.requests
		t.Succeeded += g.succeeded
		t.Failed += g.failed()
		t.FailedAfter200 += g.failedAfter200
		t.Retried += g.retried
	}
	t.SuccessRate = ratio(float64(t.Succeeded), float64(t.Succeeded+t.Failed))
	var dur, first []int64
	for _, x := range times {
		if x.duration.Valid {
			dur = append(dur, x.duration.Int64)
		}
		if x.firstMs.Valid {
			first = append(first, x.firstMs.Int64)
		}
	}
	t.DurationP50Ms, t.FirstByteP50Ms = percentile(dur, 50), percentile(first, 50)
	return t
}

func providerHealth(groups []group, times []timing, keys []providers.KeyState) []ProviderHealth {
	byName := map[string]*ProviderHealth{}
	for _, g := range groups {
		if g.provider == "" {
			continue
		}
		p := byName[g.provider]
		if p == nil {
			p = &ProviderHealth{Provider: g.provider}
			byName[g.provider] = p
		}
		p.Requests += g.requests
		p.Succeeded += g.succeeded
		p.Failed += g.failed()
	}
	dur, first := map[string][]int64{}, map[string][]int64{}
	for _, x := range times {
		if x.duration.Valid {
			dur[x.label] = append(dur[x.label], x.duration.Int64)
		}
		if x.firstMs.Valid {
			first[x.label] = append(first[x.label], x.firstMs.Int64)
		}
	}
	counts := map[string]*KeyCounts{}
	for _, k := range keys {
		c := counts[k.Provider]
		if c == nil {
			c = &KeyCounts{}
			counts[k.Provider] = c
		}
		switch k.State {
		case keystate.Active:
			c.Active++
		case keystate.Cooling:
			c.Cooling++
		case keystate.Invalid:
			c.Invalid++
		case keystate.Disabled:
			c.Disabled++
		}
	}
	out := make([]ProviderHealth, 0, len(byName))
	for name, p := range byName {
		p.SuccessRate = ratio(float64(p.Succeeded), float64(p.Succeeded+p.Failed))
		p.DurationP50Ms, p.DurationP90Ms, p.DurationP99Ms = percentile(dur[name], 50), percentile(dur[name], 90), percentile(dur[name], 99)
		p.FirstByteP50Ms = percentile(first[name], 50)
		if c := counts[name]; c != nil {
			p.Keys = *c
		}
		out = append(out, *p)
	}
	slices.SortFunc(out, func(a, b ProviderHealth) int {
		return cmp.Or(cmp.Compare(b.Requests, a.Requests), cmp.Compare(a.Provider, b.Provider))
	})
	return out
}

func (s *stats) ruleHits(ctx context.Context, f requests.Filter, from time.Time, set map[string]rules.Rule, failed map[string]int) ([]RuleHits, error) {
	f = f.And("requests.id = a.request_id")
	rows, err := s.DB.QueryContext(ctx, `SELECT a.rule, a.outcome, count(*) FROM attempts a
		WHERE a.outcome != '' AND a.rule != '' AND a.started_at >= ? AND EXISTS (SELECT 1 FROM requests`+f.Where()+`)
		GROUP BY a.rule, a.outcome`, append([]any{store.Millis(from)}, f.Args()...)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byName := map[string]*RuleHits{}
	for rows.Next() {
		var name, outcome string
		var n int
		if err := rows.Scan(&name, &outcome, &n); err != nil {
			return nil, err
		}
		h := byName[name]
		if h == nil {
			h = &RuleHits{Rule: name, Outcome: outcome}
			if r, ok := set[name]; ok {
				h.Outcome, h.CoolingSeconds = string(r.Outcome), r.CoolingSeconds
			}
			byName[name] = h
		}
		h.Attempts += n
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]RuleHits, 0, len(byName))
	for name, h := range byName {
		h.FailedRequests = failed[name]
		out = append(out, *h)
	}
	slices.SortFunc(out, func(a, b RuleHits) int {
		return cmp.Or(cmp.Compare(b.Attempts, a.Attempts), cmp.Compare(b.FailedRequests, a.FailedRequests), cmp.Compare(a.Rule, b.Rule))
	})
	return out, nil
}

const (
	spanCooling  = "cooling"
	spanModelGap = "model_gap"
	spanInvalid  = "invalid"
)

const spanLookback = keystate.GapLifetime

type keyEvent struct {
	UpstreamKeyID string `json:"upstream_key_id"`
	UpstreamKey   string `json:"upstream_key"`
	State         string `json:"state"`
	Model         string `json:"model"`
	Until         string `json:"until"`
	Op            string `json:"op"`
}

type openSpan struct {
	kind, model string
	from, until time.Time
}

func (s *stats) keyStrips(ctx context.Context, w window, keys []providers.KeyState) ([]KeyStrip, error) {
	if s.Logs != nil {
		if err := s.Logs.Flush(ctx); err != nil {
			return nil, err
		}
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT logged_at, kind, attrs FROM log_events WHERE kind IN (?, ?) AND logged_at >= ? AND logged_at <= ?
		ORDER BY logged_at, id`, logs.KindKeyState.Name, logs.KindModelGap.Name, store.Millis(w.from.Add(-spanLookback)), store.Millis(w.to))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type slot struct{ key, model, kind string }
	open := map[slot]openSpan{}
	spans := map[string][]Span{}
	finish := func(k slot, at time.Time) {
		o, ok := open[k]
		if !ok {
			return
		}
		delete(open, k)
		end := at
		if !o.until.IsZero() && o.until.Before(end) {
			end = o.until
		}
		if sp, ok := clip(o, end, w); ok {
			spans[k.key] = append(spans[k.key], sp)
		}
	}
	for rows.Next() {
		var ms int64
		var kind, attrs string
		if err := rows.Scan(&ms, &kind, &attrs); err != nil {
			return nil, err
		}
		var e keyEvent
		if json.Unmarshal([]byte(attrs), &e) != nil || e.UpstreamKeyID == "" {
			continue
		}
		at := store.FromMillis(ms)
		until, _ := time.Parse(time.RFC3339, e.Until)
		switch kind {
		case logs.KindModelGap.Name:
			k := slot{e.UpstreamKeyID, e.Model, spanModelGap}
			finish(k, at)
			if e.Op == keystate.GapCreated {
				open[k] = openSpan{kind: spanModelGap, model: e.Model, from: at, until: until}
			}
		default:
			if e.Model != "" {
				k := slot{e.UpstreamKeyID, e.Model, spanCooling}
				finish(k, at)
				if e.State == keystate.Cooling {
					open[k] = openSpan{kind: spanCooling, model: e.Model, from: at, until: until}
				}
				continue
			}
			for _, kk := range []string{spanCooling, spanInvalid} {
				finish(slot{e.UpstreamKeyID, "", kk}, at)
			}
			switch e.State {
			case keystate.Cooling:
				open[slot{e.UpstreamKeyID, "", spanCooling}] = openSpan{kind: spanCooling, from: at, until: until}
			case keystate.Invalid:
				open[slot{e.UpstreamKeyID, "", spanInvalid}] = openSpan{kind: spanInvalid, from: at}
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for k := range open {
		finish(k, w.to)
	}
	out := []KeyStrip{}
	for _, k := range keys {
		sp := spans[k.KeyID]
		if len(sp) == 0 {
			continue
		}
		slices.SortFunc(sp, func(a, b Span) int {
			return cmp.Or(a.From.Compare(b.From), cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.Model, b.Model))
		})
		out = append(out, KeyStrip{Provider: k.Provider, UpstreamKeyID: k.KeyID, UpstreamKey: k.Key, State: k.State, Spans: sp})
	}
	slices.SortFunc(out, func(a, b KeyStrip) int {
		return cmp.Or(cmp.Compare(a.Provider, b.Provider), cmp.Compare(a.UpstreamKey, b.UpstreamKey))
	})
	return out, nil
}

func clip(o openSpan, end time.Time, w window) (Span, bool) {
	from, to := o.from, end
	if from.Before(w.from) {
		from = w.from
	}
	if to.After(w.to) {
		to = w.to
	}
	if !to.After(from) {
		return Span{}, false
	}
	return Span{Kind: o.kind, From: from, To: to, Model: o.model}, true
}
