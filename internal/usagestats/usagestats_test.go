package usagestats_test

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/hoangvu12/iroha/internal/gatewaykeys"
	"github.com/hoangvu12/iroha/internal/requests"
	"github.com/hoangvu12/iroha/internal/testkit"
	"github.com/hoangvu12/iroha/internal/usagestats"
)

func withPrices(t *testing.T) *testkit.Server {
	t.Helper()
	md := testkit.NewModelsDev(t)
	md.SetProvider("openai", map[string]any{
		"gpt-6.1-sol": map[string]any{"id": "gpt-6.1-sol", "cost": map[string]any{"input": 2, "output": 10, "cache_read": 0.1, "cache_write": 2.5,
			"tiers": []any{map[string]any{"input": 4, "output": 15, "tier": map[string]any{"type": "context", "size": 272000}}}}},
	})
	md.SetProvider("deepseek", map[string]any{
		"deepseek-v4-pro": map[string]any{"id": "deepseek-v4-pro", "cost": map[string]any{"input": 0.66, "output": 1.98}},
	})
	md.SetProvider("openrouter", map[string]any{
		"openai/gpt-6.1-sol": map[string]any{"id": "openai/gpt-6.1-sol", "cost": map[string]any{"input": 1, "output": 1}},
	})
	md.SetModel("openai/gpt-6.1-sol", map[string]any{"id": "openai/gpt-6.1-sol", "limit": map[string]any{"context": 1050000}})
	md.SetModel("deepseek/deepseek-v4-pro", map[string]any{"id": "deepseek/deepseek-v4-pro", "limit": map[string]any{"context": 1048576}})
	return testkit.Start(t, testkit.Options{ModelsDev: md.URL})
}

func addProvider(t *testing.T, srv *testkit.Server, handle, url string, keys int) {
	t.Helper()
	srv.Admin.Post("/api/providers", map[string]any{"handle": handle}).Expect(201)
	srv.Admin.Post("/api/providers/"+handle+"/endpoints", map[string]any{"url": url, "shape": "openai-chat"}).Expect(201)
	for i := 1; i <= keys; i++ {
		srv.Admin.Post("/api/providers/"+handle+"/keys", map[string]any{"name": fmt.Sprintf("key-%d", i), "secret": fmt.Sprintf("sk-%s-%d", handle, i)}).Expect(201)
	}
}

func caller(t *testing.T, srv *testkit.Server, name string) *testkit.Client {
	t.Helper()
	var out gatewaykeys.GatewayKeyResult
	srv.Admin.Post("/api/gateway-keys", map[string]any{"name": name, "scope": map[string]any{"all": true}}).Expect(201).JSON(&out)
	return srv.Client(out.GatewayKey.Secret)
}

func chat(model string) string {
	return `{"model":"` + model + `","messages":[{"role":"user","content":"hi"}]}`
}

func answer(prompt, completion, cached, written int) testkit.Responder {
	return testkit.JSON(200, map[string]any{
		"id": "c", "object": "chat.completion", "model": "m",
		"choices": []any{map[string]any{"index": 0, "message": map[string]any{"role": "assistant", "content": "ok"}, "finish_reason": "stop"}},
		"usage": map[string]any{"prompt_tokens": prompt, "completion_tokens": completion,
			"prompt_tokens_details": map[string]any{"cached_tokens": cached, "cache_write_tokens": written}},
	})
}

func path(handle string) string { return "/providers/" + handle + "/v1/chat/completions" }

func get[T any](t *testing.T, srv *testkit.Server, route string) T {
	t.Helper()
	var v T
	srv.Admin.Get(route).Expect(200).JSON(&v)
	return v
}

func near(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

func cost(t *testing.T, what string, got *float64, want float64) {
	t.Helper()
	if got == nil || !near(*got, want) {
		t.Errorf("%s = %v, want %v", what, show(got), want)
	}
}

func show(v *float64) any {
	if v == nil {
		return "null"
	}
	return *v
}

func TestOverviewPricesTokensAtListPriceAndAgreesWithRequestStats(t *testing.T) {
	srv := withPrices(t)
	up := testkit.NewOpenAIChat(t)
	addProvider(t, srv, "acme", up.URL(), 1)
	srv.NoConversationIDs("acme")
	alice, bob := caller(t, srv, "alice"), caller(t, srv, "bob")

	up.Enqueue(answer(1_000_000, 200_000, 600_000, 100_000), answer(1_000_000, 200_000, 600_000, 100_000), answer(1_000_000, 100_000, 500_000, 0))
	alice.Post(path("acme"), chat("gpt-6.1-sol")).Expect(200)
	alice.Post(path("acme"), chat("gpt-6.1-sol")).Expect(200)
	alice.Post(path("acme"), chat("deepseek-v4-pro")).Expect(200)
	up.Enqueue(answer(1000, 10, 0, 0), up.Error(400, "bad messages"))
	bob.Post(path("acme"), chat("theos-1")).Expect(200)
	bob.Post(path("acme"), chat("gpt-6.1-sol")).Expect(400)

	o := get[usagestats.Overview](t, srv, "/api/usage/overview")
	st := get[requests.Stats](t, srv, "/api/requests/stats?since=168h")
	if o.Totals.Requests != st.Requests || o.Totals.Requests != 5 || o.Totals.Tokens != st.Tokens {
		t.Fatalf("totals %+v, stats %+v", o.Totals, st)
	}
	if !o.Prices.Loaded || o.Prices.Source != "models.dev" || o.Prices.Error != "" || o.Prices.RefreshedAt == nil || !o.Prices.RefreshedAt.Equal(testkit.Epoch) {
		t.Fatalf("prices = %+v", o.Prices)
	}
	const sol = 2 * 2.91
	const ds = 0.33 + 0.33 + 0.198
	cost(t, "totals.cost", o.Totals.Cost, sol+ds)
	if o.Totals.UnpricedModels != 1 || !near(o.Totals.CacheHitRate, float64(1_700_000)/3_001_000) {
		t.Errorf("totals = %+v", o.Totals)
	}
	if o.Range.Since != "168h" || o.Range.Bucket != "day" || len(o.Range.Buckets) != 8 || !o.Range.To.Equal(testkit.Epoch) ||
		!o.Range.From.Equal(testkit.Epoch.Add(-168*time.Hour)) || o.Range.HistoryDays != 30 || o.Range.FirstRequestAt == nil {
		t.Errorf("range = %+v", o.Range)
	}

	if len(o.Models) != 3 || o.Models[0].Model != "gpt-6.1-sol" || o.Models[1].Model != "deepseek-v4-pro" || o.Models[2].Model != "theos-1" {
		t.Fatalf("models = %+v", o.Models)
	}
	m := o.Models[0]
	cost(t, "gpt-6.1-sol cost", m.Cost, sol)
	if m.Provider != "acme" || m.Requests != 3 || len(m.Prices) != 1 || len(m.UnpricedWireModels) != 0 {
		t.Fatalf("gpt-6.1-sol = %+v", m)
	}
	p := m.Prices[0]
	if p.WireModel != "gpt-6.1-sol" || p.Entry != "openai/gpt-6.1-sol" || p.Input != 2 || p.Output != 10 || *p.CacheRead != 0.1 || *p.CacheWrite != 2.5 ||
		!near(p.Cost, sol) || !near(p.Parts.Input, 1.2) || !near(p.Parts.CacheRead, 0.12) || !near(p.Parts.CacheWrite, 0.5) || !near(p.Parts.Output, 4) ||
		p.Tokens.Input != 2_000_000 || p.Tokens.CacheRead != 1_200_000 {
		t.Errorf("gpt-6.1-sol price = %+v (parts %+v)", p, p.Parts)
	}
	d := o.Models[1]
	cost(t, "deepseek-v4-pro cost (cache read at the input price)", d.Cost, ds)
	if len(d.Prices) != 1 || d.Prices[0].CacheRead != nil || !near(d.Prices[0].Parts.CacheRead, 0.33) {
		t.Errorf("deepseek-v4-pro = %+v", d.Prices)
	}
	if u := o.Models[2]; u.Cost != nil || len(u.UnpricedWireModels) != 1 || u.UnpricedWireModels[0] != "theos-1" || len(u.Prices) != 0 || u.Requests != 1 {
		t.Errorf("theos-1 = %+v", u)
	}

	if len(o.Callers) != 2 || o.Callers[0].Caller.Name != "alice" || o.Callers[0].Caller.GatewayKeyID == "" || o.Callers[0].Share != 1 ||
		o.Callers[1].Caller.Name != "bob" || o.Callers[1].Requests != 2 || o.Callers[1].Share != 0 {
		t.Fatalf("callers = %+v", o.Callers)
	}
	cost(t, "alice", o.Callers[0].Cost, sol+ds)
	cost(t, "bob (a failed priced Request costs 0; theos-1 is unpriced)", o.Callers[1].Cost, 0)

	var points int
	for _, s := range o.Series {
		if !s.Bucket.Equal(testkit.Epoch) {
			t.Errorf("series bucket %s", s.Bucket)
		}
		points += s.Requests
		if s.Model == "theos-1" && s.Cost != nil || s.Model == "gpt-6.1-sol" && (s.Cost == nil || !near(*s.Cost, sol) || s.Input != 2_000_000 || s.CacheRead != 1_200_000) {
			t.Errorf("series point %+v (cost %v)", s, show(s.Cost))
		}
	}
	if len(o.Series) != 3 || points != 5 {
		t.Errorf("series = %+v", o.Series)
	}
	if o.Previous.Requests != 0 || o.Previous.Cost == nil || *o.Previous.Cost != 0 || len(o.Movers) != 1 || o.Movers[0].Change != nil ||
		o.Movers[0].Model != "gpt-6.1-sol" || o.Movers[0].Metric != "cost" || o.Movers[0].Previous != 0 || !near(o.Movers[0].Now, sol) {
		t.Errorf("previous %+v movers %+v", o.Previous, o.Movers)
	}

	f := get[usagestats.Overview](t, srv, "/api/usage/overview?caller=bob&model=theos-1")
	if f.Totals.Requests != 1 || f.Totals.Cost != nil || len(f.Models) != 1 {
		t.Errorf("filtered totals = %+v", f.Totals)
	}
}

func TestOverviewWithoutModelsDevPricesNothing(t *testing.T) {
	srv := testkit.Start(t)
	up := testkit.NewOpenAIChat(t)
	addProvider(t, srv, "acme", up.URL(), 1)
	up.Enqueue(answer(1000, 10, 0, 0))
	caller(t, srv, "alice").Post(path("acme"), chat("gpt-6.1-sol")).Expect(200)
	o := get[usagestats.Overview](t, srv, "/api/usage/overview?since=24h")
	if o.Prices.Loaded || o.Prices.RefreshedAt != nil || !strings.Contains(o.Prices.Error, "off") || o.Totals.Cost != nil || o.Totals.UnpricedModels != 1 ||
		o.Range.Bucket != "hour" || len(o.Range.Buckets) != 25 || o.Callers[0].Share != 1 {
		t.Fatalf("overview = %+v", o)
	}
	empty := get[usagestats.Overview](t, srv, "/api/usage/overview?model=nothing")
	if empty.Totals.Requests != 0 || empty.Totals.Cost == nil || *empty.Totals.Cost != 0 || len(empty.Models) != 0 || empty.Series == nil || empty.Callers == nil || empty.Movers == nil {
		t.Fatalf("empty overview = %+v", empty)
	}
}

func TestOverviewComparesWithThePreviousPeriod(t *testing.T) {
	srv := withPrices(t)
	up := testkit.NewOpenAIChat(t)
	addProvider(t, srv, "acme", up.URL(), 1)
	alice, bob := caller(t, srv, "alice"), caller(t, srv, "bob")

	up.Enqueue(answer(1_000_000, 200_000, 600_000, 100_000))
	alice.Post(path("acme"), chat("gpt-6.1-sol")).Expect(200)
	for range 60 {
		bob.Post(path("acme"), chat("theos-1")).Expect(200)
	}
	srv.Clock.Advance(169 * time.Hour)
	up.Enqueue(answer(1_000_000, 200_000, 600_000, 100_000), answer(1_000_000, 200_000, 600_000, 100_000))
	alice.Post(path("acme"), chat("gpt-6.1-sol")).Expect(200)
	alice.Post(path("acme"), chat("gpt-6.1-sol")).Expect(200)
	bob.Post(path("acme"), chat("theos-1")).Expect(200)

	o := get[usagestats.Overview](t, srv, "/api/usage/overview?since=168h")
	if o.Totals.Requests != 3 || o.Previous.Requests != 61 {
		t.Fatalf("totals %+v previous %+v", o.Totals, o.Previous)
	}
	cost(t, "previous cost", o.Previous.Cost, 2.91)
	if o.Range.FirstRequestAt == nil || !o.Range.FirstRequestAt.Equal(testkit.Epoch) {
		t.Errorf("first_request_at = %v", o.Range.FirstRequestAt)
	}
	sol := o.Models[0]
	if sol.Model != "gpt-6.1-sol" || sol.PreviousRequests != 1 || sol.PreviousTokens != 1_200_000 {
		t.Fatalf("model = %+v", sol)
	}
	cost(t, "previous_cost", sol.PreviousCost, 2.91)
	if len(o.Movers) != 2 {
		t.Fatalf("movers = %+v", o.Movers)
	}
	rise, fall := o.Movers[0], o.Movers[1]
	if rise.Metric != "cost" || rise.Model != "gpt-6.1-sol" || rise.Caller.Name != "alice" || !near(rise.Previous, 2.91) || !near(rise.Now, 5.82) || rise.Change == nil || !near(*rise.Change, 1) {
		t.Errorf("rising = %+v (change %v)", rise, show(rise.Change))
	}
	if fall.Metric != "requests" || fall.Model != "theos-1" || fall.Caller.Name != "bob" || fall.Previous != 60 || fall.Now != 1 || fall.Change == nil || !near(*fall.Change, -59.0/60) {
		t.Errorf("falling = %+v (change %v)", fall, show(fall.Change))
	}
}

type outcome struct {
	status int
	code   string
}

func TestHealthClassifiesFailuresAndDrawsKeyCooling(t *testing.T) {
	srv := testkit.Start(t)
	ups := map[string]*testkit.Upstream{}
	for _, h := range []string{"slow", "gone", "picky", "gappy", "broke", "busy", "fine"} {
		ups[h] = testkit.NewOpenAIChat(t)
		addProvider(t, srv, h, ups[h].URL(), 1)
	}
	srv.NoConversationIDs("picky")
	alice := caller(t, srv, "alice")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	ups["slow"].Enqueue(testkit.Hang())
	done := make(chan *testkit.Response, 1)
	go func() { done <- alice.Post(path("slow"), chat("m")) }()
	ups["slow"].Await(1)
	if err := srv.Clock.BlockUntilDue(ctx, srv.Clock.Now().Add(60*time.Second)); err != nil {
		t.Fatal(err)
	}
	srv.Clock.Advance(60 * time.Second)
	(<-done).Expect(504)

	ups["gone"].Enqueue(ups["gone"].Error(503, "overloaded").Header("Retry-After", "30"))
	leave, stop := context.WithCancel(context.Background())
	key := alice.Token
	go func() {
		req, _ := http.NewRequestWithContext(leave, http.MethodPost, srv.URL+path("gone"), strings.NewReader(chat("m")))
		req.Header.Set("Authorization", "Bearer "+key)
		if resp, err := http.DefaultClient.Do(req); err == nil {
			resp.Body.Close()
		}
	}()
	ups["gone"].Await(1)
	if err := srv.Clock.BlockUntilDue(ctx, srv.Clock.Now().Add(30*time.Second)); err != nil {
		t.Fatal(err)
	}
	stop()
	waitFinished(t, srv, "gone")

	ups["picky"].Enqueue(ups["picky"].Error(400, "bad messages"))
	alice.Post(path("picky"), chat("m")).Expect(400)
	ups["gappy"].Enqueue(ups["gappy"].Error(404, "The model `m` does not exist"))
	alice.Post(path("gappy"), chat("m")).Expect(404)
	ups["broke"].Enqueue(ups["broke"].ErrorCode(429, "insufficient_quota", "You exceeded your current quota"))
	broke := alice.Post(path("broke"), chat("m"))
	ups["busy"].Enqueue(ups["busy"].Error(429, "slow down").Header("Retry-After", "60"))
	busy := alice.Post(path("busy"), chat("m"))
	if broke.Status < 400 || busy.Status < 400 {
		t.Fatalf("broke %d, busy %d", broke.Status, busy.Status)
	}
	ups["fine"].Enqueue(answer(100, 10, 0, 0))
	alice.Post(path("fine"), chat("m")).Expect(200)
	at := srv.Clock.Now()
	srv.Clock.Advance(10 * time.Second)

	h := get[usagestats.Health](t, srv, "/api/usage/health?since=24h")
	st := get[requests.Stats](t, srv, "/api/requests/stats?since=24h")
	if h.Totals.Requests != st.Requests || h.Totals.Succeeded != st.Succeeded || h.Totals.Failed != st.Failed || h.Totals.Retried != st.Retried ||
		h.Totals.Requests != 7 || h.Totals.Failed != 6 || !near(h.Totals.SuccessRate, 1.0/7) ||
		h.Totals.DurationP50Ms == nil || st.MedianDurationMs == nil || *h.Totals.DurationP50Ms != *st.MedianDurationMs {
		t.Fatalf("totals %+v, stats %+v", h.Totals, st)
	}
	want := map[string]int{"timeout": 1, "caller_left": 1, "refused": 1, "model_gap": 1, "out_of_balance": 1, "rate_limited": 1}
	got := map[string]int{}
	for _, r := range h.Reasons {
		got[r.Reason] = r.Requests
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("reasons = %v, want %v", got, want)
	}
	var failures int
	for _, f := range h.Failures {
		if !f.Bucket.Equal(testkit.Epoch) {
			t.Errorf("failure bucket %s", f.Bucket)
		}
		failures += f.Requests
	}
	if failures != 6 {
		t.Errorf("failures = %+v", h.Failures)
	}

	rules := map[string]usagestats.RuleHits{}
	for _, r := range h.Rules {
		rules[r.Rule] = r
	}
	if r := rules["upstream-timeout"]; r.Attempts != 1 || r.FailedRequests != 1 || r.Outcome != "retry_elsewhere" {
		t.Errorf("upstream-timeout = %+v", r)
	}
	if r := rules["insufficient-quota"]; r.Attempts != 1 || r.FailedRequests != 1 || r.Outcome != "cooling_key" || r.CoolingSeconds != 900 {
		t.Errorf("insufficient-quota = %+v", r)
	}
	if r := rules["rate-limited"]; r.Outcome != "cooling_key_model" || r.FailedRequests != 1 {
		t.Errorf("rate-limited = %+v", r)
	}

	if h.KeysTotal != 7 {
		t.Errorf("keys_total = %d", h.KeysTotal)
	}
	strips := map[string]usagestats.KeyStrip{}
	for _, k := range h.Keys {
		strips[k.Provider+"/"+k.UpstreamKey] = k
	}
	end := at.Add(10 * time.Second)
	if k := strips["broke/key-1"]; k.State != "cooling" || len(k.Spans) != 1 || k.Spans[0].Kind != "cooling" || k.Spans[0].Model != "" ||
		!k.Spans[0].From.Equal(at) || !k.Spans[0].To.Equal(end) {
		t.Errorf("broke/key-1 = %+v", k)
	}
	if k := strips["busy/key-1"]; k.State != "active" || len(k.Spans) != 1 || k.Spans[0].Kind != "cooling" || k.Spans[0].Model != "m" ||
		!k.Spans[0].From.Equal(at) || !k.Spans[0].To.Equal(end) {
		t.Errorf("busy/key-1 (a 429 cools the key for the model) = %+v", k)
	}
	if k := strips["gappy/key-1"]; len(k.Spans) != 1 || k.Spans[0].Kind != "model_gap" || k.Spans[0].Model != "m" {
		t.Errorf("gappy/key-1 = %+v", k)
	}
	if _, ok := strips["fine/key-1"]; ok || len(h.Keys) != 3 {
		t.Errorf("keys = %+v", h.Keys)
	}
	provs := map[string]usagestats.ProviderHealth{}
	for _, p := range h.Providers {
		provs[p.Provider] = p
	}
	if p := provs["broke"]; p.Requests != 1 || p.Failed != 1 || p.SuccessRate != 0 || p.Keys.Cooling != 1 || p.DurationP50Ms != nil {
		t.Errorf("broke = %+v", p)
	}
	if p := provs["fine"]; p.Succeeded != 1 || p.SuccessRate != 1 || p.DurationP50Ms == nil || p.DurationP99Ms == nil || p.Keys.Active != 1 {
		t.Errorf("fine = %+v", p)
	}

	h = get[usagestats.Health](t, srv, "/api/usage/health?since=24h&provider=broke")
	if h.KeysTotal != 1 || len(h.Keys) != 1 || len(h.Providers) != 1 || len(h.Reasons) != 1 || h.Reasons[0].Reason != "out_of_balance" {
		t.Errorf("health of broke = %+v", h)
	}
	srv.Clock.Advance(24 * time.Hour)
	h = get[usagestats.Health](t, srv, "/api/usage/health?since=24h")
	if h.Previous.Requests != 7 || h.Previous.Failed != 6 || h.Totals.Requests != 0 || len(h.Reasons) != 0 || len(h.Keys) != 3 {
		t.Fatalf("a day later: totals %+v previous %+v keys %+v", h.Totals, h.Previous, h.Keys)
	}
	if k := h.Keys[0]; k.Provider != "broke" || len(k.Spans) != 1 || !k.Spans[0].From.Equal(h.Range.From) || !k.Spans[0].To.Equal(at.Add(15*time.Minute)) {
		t.Errorf("a cooling begun before the range is clipped to it and ends at its until: %+v", k)
	}
}

func waitFinished(t *testing.T, srv *testkit.Server, provider string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		var page requests.RequestPage
		srv.Admin.Get("/api/requests?provider=" + provider).Expect(200).JSON(&page)
		if len(page.Requests) == 1 && page.Requests[0].State == requests.StateCompleted {
			if e := page.Requests[0].Error; e == nil || e.Code != "caller_gone" {
				t.Fatalf("request = %+v", page.Requests[0])
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("no finished Request on %s within 10s", provider)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func timedRequest(t *testing.T, srv *testkit.Server, c *testkit.Client, up *testkit.Upstream, handle string, n int, took time.Duration) {
	t.Helper()
	hold := make(chan struct{})
	up.Enqueue(answer(100, 10, 0, 0).HoldUntil(hold))
	done := make(chan *testkit.Response, 1)
	go func() { done <- c.Post(path(handle), chat("m")) }()
	up.Await(n)
	srv.Clock.Advance(took)
	close(hold)
	(<-done).Expect(200)
}

func TestExploreChartsPercentilesPerGroup(t *testing.T) {
	srv := testkit.Start(t)
	fast, lazy := testkit.NewOpenAIChat(t), testkit.NewOpenAIChat(t)
	addProvider(t, srv, "fast", fast.URL(), 1)
	addProvider(t, srv, "lazy", lazy.URL(), 1)
	alice := caller(t, srv, "alice")
	for i, d := range []time.Duration{time.Second, 2 * time.Second, 4 * time.Second} {
		timedRequest(t, srv, alice, fast, "fast", i+1, d)
	}
	timedRequest(t, srv, alice, lazy, "lazy", 1, 8*time.Second)

	e := get[usagestats.Explore](t, srv, "/api/usage/explore?metric=duration&percentile=90&group=provider&rollup=day")
	if e.Metric != "duration" || e.Percentile != 90 || e.Group != "provider" || e.Rollup != "day" || e.Range.Bucket != "day" {
		t.Fatalf("explore = %+v", e)
	}
	if len(e.Rows) != 2 || e.Rows[0].Group != "lazy" || *e.Rows[0].Value != 8000 || e.Rows[0].Requests != 1 ||
		e.Rows[1].Group != "fast" || *e.Rows[1].Value != 3600 || e.Rows[1].Requests != 3 {
		t.Fatalf("rows = %+v", e.Rows)
	}
	if len(e.Series) != 2 || e.Series[0].Group != "lazy" || *e.Series[0].Value != 8000 || !e.Series[0].Bucket.Equal(testkit.Epoch) || *e.Series[1].Value != 3600 {
		t.Fatalf("series = %+v", e.Series)
	}
	e = get[usagestats.Explore](t, srv, "/api/usage/explore?metric=duration")
	if e.Percentile != 50 || e.Group != "" || len(e.Rows) != 1 || e.Rows[0].Group != "" || *e.Rows[0].Value != 3000 || e.Rows[0].Requests != 4 {
		t.Fatalf("median = %+v", e.Rows)
	}
	e = get[usagestats.Explore](t, srv, "/api/usage/explore?metric=first_byte&percentile=99&group=upstream_key&rollup=hour")
	if len(e.Rows) != 2 || e.Rows[0].Group != "lazy/key-1" || e.Rows[1].Group != "fast/key-1" || len(e.Series) != 2 {
		t.Fatalf("first byte by key = %+v", e)
	}
	e = get[usagestats.Explore](t, srv, "/api/usage/explore?metric=success_rate&group=caller&rollup=none")
	if len(e.Rows) != 1 || e.Rows[0].Group != "alice" || *e.Rows[0].Value != 1 || e.Percentile != 0 || len(e.Series) != 0 || e.Series == nil {
		t.Fatalf("success rate = %+v", e)
	}
	e = get[usagestats.Explore](t, srv, "/api/usage/explore?metric=cost")
	if len(e.Rows) != 1 || e.Rows[0].Value != nil || len(e.Series) != 0 {
		t.Fatalf("cost without models.dev = %+v", e)
	}

	for q, code := range map[string]string{"metric=speed": "metric", "group=colour": "group", "percentile=75&metric=duration": "percentile", "rollup=month": "rollup", "since=soon": "since", "since=-1h": "since"} {
		if e := srv.Admin.Get("/api/usage/explore?" + q).Expect(400).Err(); e.Hint == "" || !strings.Contains(e.Message, code) {
			t.Errorf("%s: %+v", q, e)
		}
	}
}

func TestExploreKeepsTheTop20GroupsAndSumsTheRestAsOther(t *testing.T) {
	srv := withPrices(t)
	up := testkit.NewOpenAIChat(t)
	addProvider(t, srv, "acme", up.URL(), 1)
	srv.NoConversationIDs("acme")
	alice := caller(t, srv, "alice")
	for i := 1; i <= 22; i++ {
		alice.Post(path("acme"), chat(fmt.Sprintf("m%02d", i))).Expect(200)
	}
	alice.Post(path("acme"), chat("m01")).Expect(200)
	up.Enqueue(up.Error(400, "bad"))
	alice.Post(path("acme"), chat("m02")).Expect(400)

	e := get[usagestats.Explore](t, srv, "/api/usage/explore?metric=requests&group=model")
	if len(e.Rows) != 21 || e.Rows[0].Group != "m01" || *e.Rows[0].Value != 2 || e.Rows[1].Group != "m02" || e.Rows[19].Group != "m20" ||
		e.Rows[20].Group != "other" || *e.Rows[20].Value != 2 || e.Rows[20].Requests != 2 {
		t.Fatalf("rows = %+v", e.Rows)
	}
	var other int
	for _, s := range e.Series {
		if s.Group == "other" {
			other++
		}
	}
	if len(e.Series) != 21 || other != 1 {
		t.Fatalf("series = %+v", e.Series)
	}
	e = get[usagestats.Explore](t, srv, "/api/usage/explore?metric=failed&group=reason")
	if len(e.Rows) != 1 || e.Rows[0].Group != "refused" || *e.Rows[0].Value != 1 {
		t.Fatalf("failed by reason = %+v", e.Rows)
	}
	e = get[usagestats.Explore](t, srv, "/api/usage/explore?metric=tokens&model=m01")
	if len(e.Rows) != 1 || e.Rows[0].Requests != 2 || e.Rows[0].Value == nil {
		t.Fatalf("tokens of m01 = %+v", e.Rows)
	}
}

func TestSinceIsCappedAtHistoryDays(t *testing.T) {
	srv := testkit.Start(t)
	srv.Admin.Put("/api/settings/retention.history_days", map[string]any{"value": 2}).Expect(200)
	o := get[usagestats.Overview](t, srv, "/api/usage/overview?since=720h")
	if o.Range.Since != "48h" || o.Range.HistoryDays != 2 || o.Range.Bucket != "hour" || len(o.Range.Buckets) != 49 ||
		!o.Range.From.Equal(testkit.Epoch.Add(-48*time.Hour)) || o.Range.FirstRequestAt != nil {
		t.Fatalf("range = %+v", o.Range)
	}
	if h := get[usagestats.Health](t, srv, "/api/usage/health?since=30d"); h.Range.Since != "48h" {
		t.Fatalf("health range = %+v", h.Range)
	}
	if e := get[usagestats.Explore](t, srv, "/api/usage/explore?since=720h&rollup=week"); e.Range.Since != "48h" || e.Range.Bucket != "week" ||
		len(e.Range.Buckets) != 1 || e.Range.Buckets[0].Weekday() != time.Monday {
		t.Fatalf("explore range = %+v", e.Range)
	}
	if o := get[usagestats.Overview](t, srv, "/api/usage/overview?since=36h"); o.Range.Since != "36h" {
		t.Fatalf("range = %+v", o.Range)
	}
}

func TestRequestsTakeAFromToWindow(t *testing.T) {
	srv := testkit.Start(t)
	up := testkit.NewOpenAIChat(t)
	addProvider(t, srv, "acme", up.URL(), 1)
	alice := caller(t, srv, "alice")
	alice.Post(path("acme"), chat("early")).Expect(200)
	srv.Clock.Advance(2 * time.Hour)
	alice.Post(path("acme"), chat("late")).Expect(200)

	mid := url.QueryEscape(testkit.Epoch.Add(time.Hour).Format(time.RFC3339))
	start := url.QueryEscape(testkit.Epoch.Format(time.RFC3339))
	for q, want := range map[string]string{
		"from=" + mid:                  "late",
		"to=" + mid:                    "early",
		"from=" + start + "&to=" + mid: "early",
	} {
		page := get[requests.RequestPage](t, srv, "/api/requests?"+q)
		if len(page.Requests) != 1 || page.Requests[0].Model != want {
			t.Errorf("%s: %+v", q, page.Requests)
		}
		if st := get[requests.Stats](t, srv, "/api/requests/stats?"+q); st.Requests != 1 {
			t.Errorf("stats?%s: %d Requests", q, st.Requests)
		}
		if f := get[requests.FilterOptions](t, srv, "/api/requests/filters?"+q); len(f.Models) != 1 || f.Models[0].Name != want {
			t.Errorf("filters?%s: %+v", q, f.Models)
		}
	}
	if e := srv.Admin.Get("/api/requests?from=yesterday").Expect(400).Err(); e.Hint == "" {
		t.Error("a bad from has no hint")
	}
}
