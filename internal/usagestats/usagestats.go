// Package usagestats answers the Usage page: what went through Iroha, what
// it would cost at models.dev list price, and how healthy it was.
package usagestats

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/hoangvu12/iroha/internal/api"
	"github.com/hoangvu12/iroha/internal/logs"
	"github.com/hoangvu12/iroha/internal/modelmeta"
	"github.com/hoangvu12/iroha/internal/requests"
	"github.com/hoangvu12/iroha/internal/retention"
	"github.com/hoangvu12/iroha/internal/rules"
	"github.com/hoangvu12/iroha/internal/store"
)

type Options struct {
	DB *store.DB
	// Prices is the models.dev catalog; nil or off: nothing is priced.
	Prices *modelmeta.Source
	// Rules is the live Failure Rule set, for each rule's outcome and cooling.
	Rules func() *rules.Set
	// Logs is flushed before key.state and model_gap events are read.
	Logs *logs.Log
}

type stats struct {
	Options
}

const DefaultSince = 168 * time.Hour

const (
	unitHour = "hour"
	unitDay  = "day"
	unitWeek = "week"
	unitNone = "none"
)

// Range is the window every Usage route answers for.
type Range struct {
	Since          string      `json:"since" doc:"Length of the range, after the cap at retention.history_days, e.g. 168h."`
	From           time.Time   `json:"from" doc:"Start of the range: now minus since. The previous period is [from - since, from)."`
	To             time.Time   `json:"to" doc:"End of the range: now."`
	Bucket         string      `json:"bucket" enum:"hour,day,week" doc:"Size of the buckets of series: hour when since is at most 48h, else day (UTC); on explore, the rollup."`
	Buckets        []time.Time `json:"buckets" doc:"Start of every bucket from the one holding from to the one holding to, oldest first, so empty buckets can be drawn."`
	HistoryDays    int         `json:"history_days" doc:"retention.history_days: Requests older than this are deleted, so since is capped at it."`
	FirstRequestAt *time.Time  `json:"first_request_at" doc:"Start of the oldest Request kept (any filter aside); null when there is none."`
}

type window struct {
	since       time.Duration
	from, to    time.Time
	prevFrom    time.Time
	unit        string
	historyDays int
	filter      requests.Filter
	providers   []string
}

var rangeParams = append([]api.Param{
	{Name: "since", Description: "Length of the range back from now: a duration such as 24h, 168h or 720h (or 7d). Default 168h; capped at retention.history_days."},
}, requests.FilterParams("caller", "provider", "model")...)

func parseSince(s string) (time.Duration, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return DefaultSince, nil
	}
	if n, ok := strings.CutSuffix(s, "d"); ok {
		if days, err := strconv.Atoi(n); err == nil && days > 0 {
			return time.Duration(days) * 24 * time.Hour, nil
		}
	}
	d, err := time.ParseDuration(s)
	if err != nil || d <= 0 {
		return 0, api.BadRequest("Use a duration such as 24h, 168h or 720h.", "since %q is not a duration.", s)
	}
	return d, nil
}

func (s *stats) window(ctx context.Context, q url.Values, unit string) (window, error) {
	var w window
	since, err := parseSince(q.Get("since"))
	if err != nil {
		return w, err
	}
	days, err := retention.HistoryDays.Get(ctx, s.DB)
	if err != nil {
		return w, err
	}
	w.historyDays = int(days)
	if limit := time.Duration(days) * 24 * time.Hour; since > limit {
		since = limit
	}
	only := url.Values{}
	for _, name := range []string{"caller", "provider", "model"} {
		if v := q[name]; len(v) > 0 {
			only[name] = v
		}
	}
	if w.filter, err = requests.ParseFilter(only, s.DB.Clock()); err != nil {
		return w, err
	}
	for _, p := range q["provider"] {
		if p = strings.TrimSpace(p); p != "" {
			w.providers = append(w.providers, p)
		}
	}
	w.since = since
	w.to = s.DB.Clock().Now().UTC().Truncate(time.Millisecond)
	w.from = w.to.Add(-since)
	w.prevFrom = w.from.Add(-since)
	w.unit = unit
	if w.unit == "" || w.unit == unitNone {
		w.unit = defaultUnit(since)
	}
	return w, nil
}

func defaultUnit(since time.Duration) string {
	if since <= 48*time.Hour {
		return unitHour
	}
	return unitDay
}

func (w window) current() requests.Filter {
	return w.filter.And("started_at >= ?", store.Millis(w.from))
}

func (w window) previous() requests.Filter {
	return w.filter.And("started_at >= ? AND started_at < ?", store.Millis(w.prevFrom), store.Millis(w.from))
}

func (s *stats) rangeOf(ctx context.Context, w window) (Range, error) {
	r := Range{Since: formatDuration(w.since), From: w.from, To: w.to, Bucket: w.unit, Buckets: []time.Time{}, HistoryDays: w.historyDays}
	step := unitLength(w.unit)
	for b := floor(w.from, w.unit); !b.After(w.to); b = b.Add(step) {
		r.Buckets = append(r.Buckets, b)
	}
	var first sql.NullInt64
	if err := s.DB.QueryRowContext(ctx, `SELECT min(started_at) FROM requests`).Scan(&first); err != nil {
		return r, err
	}
	if first.Valid {
		at := store.FromMillis(first.Int64)
		r.FirstRequestAt = &at
	}
	return r, nil
}

func formatDuration(d time.Duration) string {
	if d%time.Hour == 0 {
		return fmt.Sprintf("%dh", d/time.Hour)
	}
	return d.String()
}

const (
	hourMs        = int64(time.Hour / time.Millisecond)
	dayMs         = 24 * hourMs
	weekMs        = 7 * dayMs
	firstMondayMs = 4 * dayMs
)

func unitLength(unit string) time.Duration {
	switch unit {
	case unitHour:
		return time.Hour
	case unitWeek:
		return 7 * 24 * time.Hour
	}
	return 24 * time.Hour
}

func bucketSQL(unit string) string {
	switch unit {
	case unitHour:
		return fmt.Sprintf("(started_at / %d) * %d", hourMs, hourMs)
	case unitDay:
		return fmt.Sprintf("(started_at / %d) * %d", dayMs, dayMs)
	case unitWeek:
		return fmt.Sprintf("((started_at - %d) / %d) * %d + %d", firstMondayMs, weekMs, weekMs, firstMondayMs)
	}
	return "0"
}

func floor(t time.Time, unit string) time.Time {
	ms := store.Millis(t)
	switch unit {
	case unitHour:
		ms = ms / hourMs * hourMs
	case unitWeek:
		ms = (ms-firstMondayMs)/weekMs*weekMs + firstMondayMs
	default:
		ms = ms / dayMs * dayMs
	}
	return store.FromMillis(ms)
}

type money struct {
	sum              float64
	priced, unpriced bool
}

func (m *money) add(o money) {
	m.sum += o.sum
	m.priced = m.priced || o.priced
	m.unpriced = m.unpriced || o.unpriced
}

func (m money) known() bool { return m.priced || !m.unpriced }

func (m money) value() *float64 {
	if !m.known() {
		return nil
	}
	return usd(m.sum)
}

func usd(v float64) *float64 {
	v = math.Round(v*1e9) / 1e9
	return &v
}

func ratio(num, den float64) float64 {
	if den == 0 {
		return 0
	}
	return num / den
}

type pricer struct {
	cat   *modelmeta.Catalog
	known map[string]*modelmeta.Price
}

func newPricer(cat *modelmeta.Catalog) *pricer {
	return &pricer{cat: cat, known: map[string]*modelmeta.Price{}}
}

func (p *pricer) price(wire string) (modelmeta.Price, bool) {
	if pr, ok := p.known[wire]; ok {
		if pr == nil {
			return modelmeta.Price{}, false
		}
		return *pr, true
	}
	pr, ok := p.cat.Price(wire)
	if !ok {
		p.known[wire] = nil
		return pr, false
	}
	p.known[wire] = &pr
	return pr, true
}

func (p *pricer) cost(wire string, t requests.Tokens) (modelmeta.Cost, money) {
	if wire == "" {
		return modelmeta.Cost{}, money{}
	}
	pr, ok := p.price(wire)
	if !ok {
		return modelmeta.Cost{}, money{unpriced: true}
	}
	c := pr.Cost(t.Input, t.Output, t.CacheRead, t.CacheWrite)
	return c, money{sum: c.Total(), priced: true}
}

func addTokens(a *requests.Tokens, b requests.Tokens) {
	a.Input += b.Input
	a.Output += b.Output
	a.CacheRead += b.CacheRead
	a.CacheWrite += b.CacheWrite
	a.CacheWriteLong += b.CacheWriteLong
	a.Reasoning += b.Reasoning
	a.Total = a.Input + a.Output
}

type group struct {
	bucket                             int64
	model, provider, wire              string
	callerKind, callerName, gatewayKey string
	keyID, keyName                     string
	requests, succeeded, inProgress    int
	retried, failedAfter200            int
	tokens                             requests.Tokens
}

func (g group) failed() int { return g.requests - g.inProgress - g.succeeded }

func (g group) caller() requests.Caller {
	c := requests.Caller{Kind: g.callerKind, Name: g.callerName}
	if c.Kind == requests.CallerGatewayKey {
		c.GatewayKeyID = g.gatewayKey
	}
	return c
}

const failedAfter200 = "state = '" + requests.StateCompleted + "' AND status >= 100 AND status < 400 AND error_code != ''"

type by struct{ model, provider, wire, caller, key bool }

func (s *stats) groups(ctx context.Context, f requests.Filter, unit string, cols by) ([]group, error) {
	sel := []string{bucketSQL(unit) + " AS b"}
	grouped := []string{"b"}
	pick := func(on bool, expr ...string) {
		for _, e := range expr {
			if on {
				sel = append(sel, e)
				if !strings.HasPrefix(e, "max(") {
					grouped = append(grouped, e)
				}
			} else {
				sel = append(sel, "''")
			}
		}
	}
	pick(cols.model, "model")
	pick(cols.provider, "provider_handle")
	pick(cols.wire, "wire_model")
	pick(cols.caller, "caller_kind", "caller_name", "max(CASE WHEN caller_kind = '"+requests.CallerGatewayKey+"' THEN gateway_key_id ELSE '' END)")
	pick(cols.key, "upstream_key_id", "max(upstream_key_name)")
	rows, err := s.DB.QueryContext(ctx, `SELECT `+strings.Join(sel, ", ")+`,
		count(*), coalesce(sum(`+requests.SucceededCond+`), 0), coalesce(sum(state = '`+requests.StateInProgress+`'), 0),
		coalesce(sum(attempt_count > 1), 0), coalesce(sum(`+failedAfter200+`), 0),
		coalesce(sum(input_tokens), 0), coalesce(sum(output_tokens), 0), coalesce(sum(cache_read_tokens), 0),
		coalesce(sum(cache_write_tokens), 0), coalesce(sum(cache_write_long_tokens), 0), coalesce(sum(reasoning_tokens), 0)
		FROM requests`+f.Where()+`
		GROUP BY `+strings.Join(grouped, ", "), f.Args()...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []group
	for rows.Next() {
		var g group
		t := &g.tokens
		if err := rows.Scan(&g.bucket, &g.model, &g.provider, &g.wire, &g.callerKind, &g.callerName, &g.gatewayKey, &g.keyID, &g.keyName,
			&g.requests, &g.succeeded, &g.inProgress, &g.retried, &g.failedAfter200,
			&t.Input, &t.Output, &t.CacheRead, &t.CacheWrite, &t.CacheWriteLong, &t.Reasoning); err != nil {
			return nil, err
		}
		t.Total = t.Input + t.Output
		out = append(out, g)
	}
	return out, rows.Err()
}

type timing struct {
	bucket            int64
	label             string
	duration, firstMs sql.NullInt64
}

func (s *stats) timings(ctx context.Context, f requests.Filter, unit, col string) ([]timing, error) {
	f = f.And(requests.SucceededCond)
	rows, err := s.DB.QueryContext(ctx, `SELECT `+bucketSQL(unit)+`, `+col+`, duration_ms, first_byte_ms FROM requests`+f.Where(), f.Args()...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []timing
	for rows.Next() {
		var t timing
		if err := rows.Scan(&t.bucket, &t.label, &t.duration, &t.firstMs); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func percentile(values []int64, p int) *int64 {
	if len(values) == 0 {
		return nil
	}
	slices.Sort(values)
	rank := float64(p) / 100 * float64(len(values)-1)
	lo := int(math.Floor(rank))
	v := values[lo]
	if lo+1 < len(values) {
		v += int64(float64(values[lo+1]-values[lo]) * (rank - float64(lo)))
	}
	return &v
}

// Prices says which models.dev catalog priced the answer.
type Prices struct {
	Source      string     `json:"source" enum:"models.dev"`
	Loaded      bool       `json:"loaded" doc:"false: no catalog could be read (models.dev is off or unreachable since start), so every cost is null."`
	RefreshedAt *time.Time `json:"refreshed_at" doc:"When the catalog was last read successfully; null when never."`
	Error       string     `json:"error" doc:"Why the last read failed, or why models.dev is not read; empty when it worked."`
}

func (s *stats) prices(ctx context.Context) (*pricer, Prices) {
	out := Prices{Source: "models.dev"}
	if !s.Prices.Enabled() {
		out.Error = "models.dev is off: Iroha was started with --models-dev none."
		return newPricer(nil), out
	}
	snap := s.Prices.Snapshot(ctx)
	out.Loaded = snap.Catalog != nil
	if !snap.RefreshedAt.IsZero() {
		at := snap.RefreshedAt.UTC()
		out.RefreshedAt = &at
	}
	if snap.Err != nil {
		out.Error = snap.Err.Error()
	}
	return newPricer(snap.Catalog), out
}

func Routes(o Options) []api.Route {
	s := &stats{o}
	const tag = "Usage"
	common := "The range is the last `since` (default 168h, capped at retention.history_days) up to now; the previous period is the same length just before it. " +
		"Buckets are hourly when since is at most 48h, else daily, in UTC. Filters `caller`, `provider` and `model` mean what they mean on GET /api/requests."
	return []api.Route{
		{
			Method: http.MethodGet, Path: "/api/usage/overview", Tag: tag,
			Summary: "Summarise traffic and its cost at models.dev list price, per model and Caller, against the previous period",
			Description: common + "\n\nCost is tokens times the models.dev list price of the model sent upstream (wire_model), priced when asked with the current catalog: " +
				"it is a list price, never a bill, and keyless relays are priced the same. A model the catalog lacks is listed in unpriced_wire_models, and money with nothing priced is null.",
			Query:    rangeParams,
			Response: Overview{},
			Handle:   func(c *api.Call) (any, error) { return s.overview(c.R.Context(), c.R.URL.Query()) },
		},
		{
			Method: http.MethodGet, Path: "/api/usage/health", Tag: tag,
			Summary:     "Show success rates, failure reasons, Failure Rules hit and Upstream Key cooling over a range",
			Description: common + "\n\nEach failed Request gets one failure reason from its error code and its last Attempt. keys draws each Upstream Key's cooling, Model Gap and invalid spans from the key.state and model_gap log events (log retention may be shorter than history).",
			Query:       rangeParams,
			Response:    Health{},
			Handle:      func(c *api.Call) (any, error) { return s.health(c.R.Context(), c.R.URL.Query()) },
		},
		{
			Method: http.MethodGet, Path: "/api/usage/explore", Tag: tag,
			Summary:     "Chart one metric over a range, optionally per group",
			Description: common + "\n\nrows holds the whole range per group (the top 20 by value, then an `other` row for the rest); series holds the same groups per rollup bucket and is empty with rollup=none. Cost is in USD, durations in ms, rates are fractions.",
			Query: append(slices.Clone(rangeParams),
				api.Param{Name: "metric", Enum: metrics, Description: "What to chart. Default cost. duration and first_byte are percentiles over succeeded Requests; success_rate is succeeded / (succeeded + failed); cache_hit_rate is cache_read / input."},
				api.Param{Name: "percentile", Type: "integer", Enum: []string{"50", "90", "99"}, Description: "For duration and first_byte: 50 (default), 90 or 99."},
				api.Param{Name: "group", Enum: groupings, Description: "Split by model (as the Caller named it), provider, caller, upstream_key or reason (failed Requests only, by failure reason). Default: no split."},
				api.Param{Name: "rollup", Enum: []string{unitHour, unitDay, unitWeek, unitNone}, Description: "Bucket size of series: hour, day, week (from Monday, UTC) or none (no series). Default hour when since is at most 48h, else day."},
			),
			Response: Explore{},
			Handle:   func(c *api.Call) (any, error) { return s.explore(c.R.Context(), c.R.URL.Query()) },
		},
	}
}
