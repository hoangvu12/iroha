package usagestats

import (
	"cmp"
	"context"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/hoangvu12/iroha/internal/api"
	"github.com/hoangvu12/iroha/internal/requests"
	"github.com/hoangvu12/iroha/internal/store"
)

type Explore struct {
	Range      Range          `json:"range"`
	Metric     string         `json:"metric" enum:"cost,requests,tokens,failed,success_rate,cache_hit_rate,duration,first_byte"`
	Percentile int            `json:"percentile,omitempty" doc:"For duration and first_byte: the percentile charted."`
	Group      string         `json:"group,omitempty" enum:"model,provider,caller,upstream_key,reason" doc:"Absent without a split."`
	Rollup     string         `json:"rollup" enum:"hour,day,week,none"`
	Series     []ExplorePoint `json:"series" doc:"Per group of rows and bucket with a value, oldest bucket first; empty with rollup=none."`
	Rows       []ExploreRow   `json:"rows" doc:"The whole range per group: the top 20 by value (null last), then other for the rest."`
}

type ExplorePoint struct {
	Group  string    `json:"group" doc:"As in rows; empty without a split."`
	Bucket time.Time `json:"bucket"`
	Value  *float64  `json:"value" doc:"Cost in USD, durations in ms, rates as fractions; null when it has no value (nothing priced, no succeeded Request)."`
}

type ExploreRow struct {
	Group    string   `json:"group" doc:"The model, the Provider handle, the Caller's name, provider/upstream_key, or the failure reason; other for the groups past the top 20; empty without a split or for Requests without one (no Provider or key tried)."`
	Value    *float64 `json:"value"`
	Requests int      `json:"requests" doc:"Requests in the group (with group=reason, failed Requests)."`
}

const (
	metricCost         = "cost"
	metricRequests     = "requests"
	metricTokens       = "tokens"
	metricFailed       = "failed"
	metricSuccessRate  = "success_rate"
	metricCacheHitRate = "cache_hit_rate"
	metricDuration     = "duration"
	metricFirstByte    = "first_byte"
)

var metrics = []string{metricCost, metricRequests, metricTokens, metricFailed, metricSuccessRate, metricCacheHitRate, metricDuration, metricFirstByte}

const (
	groupModel    = "model"
	groupProvider = "provider"
	groupCaller   = "caller"
	groupKey      = "upstream_key"
	groupReason   = "reason"
)

var groupings = []string{groupModel, groupProvider, groupCaller, groupKey, groupReason}

const (
	maxRows    = 20
	otherGroup = "other"
)

type cell struct {
	requests, succeeded, failed int
	tokens                      requests.Tokens
	cost                        money
	values                      []int64
}

func (c *cell) merge(o *cell) {
	c.requests += o.requests
	c.succeeded += o.succeeded
	c.failed += o.failed
	addTokens(&c.tokens, o.tokens)
	c.cost.add(o.cost)
	c.values = append(c.values, o.values...)
}

func (c *cell) value(metric string, pct int) *float64 {
	f := func(v float64) *float64 { return &v }
	switch metric {
	case metricCost:
		return c.cost.value()
	case metricRequests:
		return f(float64(c.requests))
	case metricTokens:
		return f(float64(c.tokens.Input + c.tokens.Output))
	case metricFailed:
		return f(float64(c.failed))
	case metricSuccessRate:
		if c.succeeded+c.failed == 0 {
			return nil
		}
		return f(float64(c.succeeded) / float64(c.succeeded+c.failed))
	case metricCacheHitRate:
		if c.tokens.Input == 0 {
			return nil
		}
		return f(float64(c.tokens.CacheRead) / float64(c.tokens.Input))
	}
	p := percentile(slices.Clone(c.values), pct)
	if p == nil {
		return nil
	}
	return f(float64(*p))
}

func timed(metric string) bool { return metric == metricDuration || metric == metricFirstByte }

func (s *stats) explore(ctx context.Context, q url.Values) (Explore, error) {
	out := Explore{Metric: metricCost, Group: strings.TrimSpace(q.Get("group")), Series: []ExplorePoint{}, Rows: []ExploreRow{}}
	if m := strings.TrimSpace(q.Get("metric")); m != "" {
		if !slices.Contains(metrics, m) {
			return out, api.BadRequest("Use metric="+strings.Join(metrics, ", ")+".", "metric %q is not one of them.", m)
		}
		out.Metric = m
	}
	if out.Group != "" && !slices.Contains(groupings, out.Group) {
		return out, api.BadRequest("Use group="+strings.Join(groupings, ", ")+", or leave it out.", "group %q is not one of them.", out.Group)
	}
	pct := 50
	if p := strings.TrimSpace(q.Get("percentile")); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n != 50 && n != 90 && n != 99 {
			return out, api.BadRequest("Use percentile=50, 90 or 99.", "percentile %q is not 50, 90 or 99.", p)
		}
		pct = n
	}
	if timed(out.Metric) {
		out.Percentile = pct
	}
	rollup := strings.TrimSpace(q.Get("rollup"))
	if rollup != "" && !slices.Contains([]string{unitHour, unitDay, unitWeek, unitNone}, rollup) {
		return out, api.BadRequest("Use rollup=hour, day, week or none.", "rollup %q is not one of them.", rollup)
	}
	w, err := s.window(ctx, q, rollup)
	if err != nil {
		return out, err
	}
	if rollup == "" {
		rollup = w.unit
	}
	out.Rollup = rollup
	if out.Range, err = s.rangeOf(ctx, w); err != nil {
		return out, err
	}
	unit := rollup

	cells := map[string]map[int64]*cell{}
	at := func(label string, bucket int64) *cell {
		byBucket := cells[label]
		if byBucket == nil {
			byBucket = map[int64]*cell{}
			cells[label] = byBucket
		}
		c := byBucket[bucket]
		if c == nil {
			c = &cell{}
			byBucket[bucket] = c
		}
		return c
	}
	pr := newPricer(nil)
	if out.Metric == metricCost {
		pr, _ = s.prices(ctx)
	}

	if out.Group == groupReason {
		set := s.ruleSet()
		fails, err := s.failures(ctx, w.current(), unit)
		if err != nil {
			return out, err
		}
		for _, x := range fails {
			c := at(reasonOf(x.last, set), x.bucket)
			c.requests += x.count
			c.failed += x.count
			addTokens(&c.tokens, x.tokens)
			_, m := pr.cost(x.wire, x.tokens)
			c.cost.add(m)
		}
	} else {
		cols := by{wire: out.Metric == metricCost, model: out.Group == groupModel, provider: out.Group == groupProvider || out.Group == groupKey,
			caller: out.Group == groupCaller, key: out.Group == groupKey}
		groups, err := s.groups(ctx, w.current(), unit, cols)
		if err != nil {
			return out, err
		}
		for _, g := range groups {
			c := at(labelOf(out.Group, g), g.bucket)
			c.requests += g.requests
			c.succeeded += g.succeeded
			c.failed += g.failed()
			addTokens(&c.tokens, g.tokens)
			_, m := pr.cost(g.wire, g.tokens)
			c.cost.add(m)
		}
		if timed(out.Metric) {
			col := map[string]string{"": "''", groupModel: "model", groupProvider: "provider_handle", groupCaller: "caller_name",
				groupKey: "CASE WHEN upstream_key_id = '' THEN '' ELSE provider_handle || '/' || upstream_key_name END"}[out.Group]
			times, err := s.timings(ctx, w.current(), unit, col)
			if err != nil {
				return out, err
			}
			for _, t := range times {
				v := t.duration
				if out.Metric == metricFirstByte {
					v = t.firstMs
				}
				if v.Valid {
					c := at(t.label, t.bucket)
					c.values = append(c.values, v.Int64)
				}
			}
		}
	}

	type row struct {
		label  string
		total  *cell
		value  *float64
		bucket map[int64]*cell
	}
	var all []row
	for label, byBucket := range cells {
		r := row{label: label, total: &cell{}, bucket: byBucket}
		for _, c := range byBucket {
			r.total.merge(c)
		}
		r.value = r.total.value(out.Metric, pct)
		all = append(all, r)
	}
	slices.SortFunc(all, func(a, b row) int {
		return cmp.Or(byCost(a.value, b.value), cmp.Compare(b.total.requests, a.total.requests), cmp.Compare(a.label, b.label))
	})
	if len(all) > maxRows {
		other := row{label: otherGroup, total: &cell{}, bucket: map[int64]*cell{}}
		for _, r := range all[maxRows:] {
			other.total.merge(r.total)
			for b, c := range r.bucket {
				oc := other.bucket[b]
				if oc == nil {
					oc = &cell{}
					other.bucket[b] = oc
				}
				oc.merge(c)
			}
		}
		other.value = other.total.value(out.Metric, pct)
		all = append(all[:maxRows], other)
	}
	for _, r := range all {
		out.Rows = append(out.Rows, ExploreRow{Group: r.label, Value: round(out.Metric, r.value), Requests: r.total.requests})
		if rollup == unitNone {
			continue
		}
		for b, c := range r.bucket {
			if v := c.value(out.Metric, pct); v != nil {
				out.Series = append(out.Series, ExplorePoint{Group: r.label, Bucket: store.FromMillis(b), Value: round(out.Metric, v)})
			}
		}
	}
	order := map[string]int{}
	for i, r := range out.Rows {
		order[r.Group] = i
	}
	slices.SortFunc(out.Series, func(a, b ExplorePoint) int {
		return cmp.Or(a.Bucket.Compare(b.Bucket), cmp.Compare(order[a.Group], order[b.Group]))
	})
	return out, nil
}

func round(metric string, v *float64) *float64 {
	if v == nil || metric != metricCost {
		return v
	}
	return usd(*v)
}

func labelOf(grouping string, g group) string {
	switch grouping {
	case groupModel:
		return g.model
	case groupProvider:
		return g.provider
	case groupCaller:
		return g.callerName
	case groupKey:
		if g.keyID == "" {
			return ""
		}
		return g.provider + "/" + g.keyName
	}
	return ""
}
