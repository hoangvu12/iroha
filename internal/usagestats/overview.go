package usagestats

import (
	"cmp"
	"context"
	"math"
	"net/url"
	"slices"
	"time"

	"github.com/hoangvu12/iroha/internal/modelmeta"
	"github.com/hoangvu12/iroha/internal/requests"
	"github.com/hoangvu12/iroha/internal/store"
)

type Overview struct {
	Range    Range          `json:"range"`
	Prices   Prices         `json:"prices"`
	Totals   Totals         `json:"totals"`
	Previous PreviousTotals `json:"previous" doc:"The same sums over the previous period."`
	Series   []SeriesPoint  `json:"series" doc:"One point per bucket and model with traffic, oldest bucket first."`
	Models   []ModelUsage   `json:"models" doc:"Every model Callers named in the range, by cost (null last), then Requests."`
	Callers  []CallerUsage  `json:"callers" doc:"Every Caller in the range, by cost (null last), then Requests."`
	Movers   []Mover        `json:"movers" doc:"Caller and model pairs whose cost or Requests rose or fell by at least 50% against the previous period, and by at least $1 or 50 Requests; at most 10, the largest change first (new pairs, change null, before all)."`
}

type Totals struct {
	Cost           *float64        `json:"cost" doc:"USD at list price; null when nothing could be priced."`
	Requests       int             `json:"requests" doc:"Every Request in the range, in progress included (as GET /api/requests/stats counts them)."`
	Tokens         requests.Tokens `json:"tokens"`
	CacheHitRate   float64         `json:"cache_hit_rate" doc:"tokens.cache_read / tokens.input; 0 with no input."`
	UnpricedModels int             `json:"unpriced_models" doc:"How many entries of models have a wire model the catalog has no price for."`
}

type PreviousTotals struct {
	Cost         *float64        `json:"cost"`
	Requests     int             `json:"requests"`
	Tokens       requests.Tokens `json:"tokens"`
	CacheHitRate float64         `json:"cache_hit_rate"`
}

type SeriesPoint struct {
	Bucket    time.Time `json:"bucket" doc:"Start of the bucket."`
	Model     string    `json:"model" doc:"The model as the Caller named it."`
	Cost      *float64  `json:"cost"`
	Requests  int       `json:"requests"`
	Tokens    int64     `json:"tokens" doc:"input + output."`
	Input     int64     `json:"input"`
	CacheRead int64     `json:"cache_read"`
}

type ModelUsage struct {
	Model              string          `json:"model" doc:"The model as the Caller named it: the same value as the Requests model= filter."`
	Provider           string          `json:"provider" doc:"Handle of the Provider that served most of its Requests; empty when none was tried."`
	Requests           int             `json:"requests"`
	Tokens             requests.Tokens `json:"tokens"`
	Cost               *float64        `json:"cost" doc:"Sum of prices[].cost; null when no wire model of it is priced."`
	PreviousCost       *float64        `json:"previous_cost"`
	PreviousRequests   int             `json:"previous_requests"`
	PreviousTokens     int64           `json:"previous_tokens" doc:"input + output in the previous period."`
	Prices             []WirePrice     `json:"prices" doc:"Per priced wire model (the model sent upstream), most cost first."`
	UnpricedWireModels []string        `json:"unpriced_wire_models" doc:"Wire models the catalog has no price for; their tokens cost nothing in cost."`
}

type WirePrice struct {
	WireModel  string          `json:"wire_model"`
	Entry      string          `json:"entry" doc:"The models.dev api.json entry priced: brand/model, the maker's own brand."`
	Input      float64         `json:"input" doc:"USD per million input tokens."`
	Output     float64         `json:"output" doc:"USD per million output tokens."`
	CacheRead  *float64        `json:"cache_read" doc:"USD per million cache-read tokens; null: priced as input."`
	CacheWrite *float64        `json:"cache_write" doc:"USD per million cache-write tokens; null: priced as input."`
	Tokens     requests.Tokens `json:"tokens"`
	Cost       float64         `json:"cost"`
	Parts      modelmeta.Cost  `json:"parts" doc:"cost by part; input is the uncached input."`
}

type CallerUsage struct {
	Caller   requests.Caller `json:"caller"`
	Requests int             `json:"requests"`
	Tokens   requests.Tokens `json:"tokens"`
	Cost     *float64        `json:"cost"`
	Share    float64         `json:"share" doc:"Fraction of the range's cost; of its Requests when nothing is priced."`
}

type Mover struct {
	Caller   requests.Caller `json:"caller"`
	Model    string          `json:"model"`
	Metric   string          `json:"metric" enum:"cost,requests"`
	Previous float64         `json:"previous"`
	Now      float64         `json:"now"`
	Change   *float64        `json:"change" doc:"(now - previous) / previous: +3.56 is +356%; null when previous is 0 (new)."`
}

const (
	maxMovers         = 10
	moverChange       = 0.5
	moverCost         = 1.0
	moverRequests     = 50
	metricCostName    = "cost"
	metricRequestName = "requests"
)

type callerKey struct{ kind, name string }

type modelAcc struct {
	requests  int
	tokens    requests.Tokens
	cost      money
	providers map[string]int
	wires     map[string]*wireAcc
	prev      prevAcc
}

type wireAcc struct {
	price  modelmeta.Price
	priced bool
	tokens requests.Tokens
	parts  modelmeta.Cost
}

type prevAcc struct {
	requests int
	tokens   requests.Tokens
	cost     money
}

type callerAcc struct {
	caller   requests.Caller
	requests int
	tokens   requests.Tokens
	cost     money
}

type pairAcc struct {
	caller    requests.Caller
	model     string
	now, prev prevAcc
}

func (s *stats) overview(ctx context.Context, q url.Values) (Overview, error) {
	var out Overview
	w, err := s.window(ctx, q, "")
	if err != nil {
		return out, err
	}
	if out.Range, err = s.rangeOf(ctx, w); err != nil {
		return out, err
	}
	pr, prices := s.prices(ctx)
	out.Prices = prices
	now, err := s.groups(ctx, w.current(), w.unit, by{model: true, provider: true, wire: true, caller: true})
	if err != nil {
		return out, err
	}
	before, err := s.groups(ctx, w.previous(), unitNone, by{model: true, wire: true, caller: true})
	if err != nil {
		return out, err
	}

	var total prevAcc
	type seriesKey struct {
		bucket int64
		model  string
	}
	series := map[seriesKey]*SeriesPoint{}
	seriesCost := map[seriesKey]*money{}
	models := map[string]*modelAcc{}
	callers := map[callerKey]*callerAcc{}
	pairs := map[[3]string]*pairAcc{}
	pair := func(g group) *pairAcc {
		k := [3]string{g.callerKind, g.callerName, g.model}
		p := pairs[k]
		if p == nil {
			p = &pairAcc{caller: g.caller(), model: g.model}
			pairs[k] = p
		}
		return p
	}
	model := func(name string) *modelAcc {
		m := models[name]
		if m == nil {
			m = &modelAcc{providers: map[string]int{}, wires: map[string]*wireAcc{}}
			models[name] = m
		}
		return m
	}

	for _, g := range now {
		parts, m := pr.cost(g.wire, g.tokens)
		total.requests += g.requests
		addTokens(&total.tokens, g.tokens)
		total.cost.add(m)

		k := seriesKey{g.bucket, g.model}
		p := series[k]
		if p == nil {
			p = &SeriesPoint{Bucket: store.FromMillis(g.bucket), Model: g.model}
			series[k], seriesCost[k] = p, &money{}
		}
		p.Requests += g.requests
		p.Tokens += g.tokens.Input + g.tokens.Output
		p.Input += g.tokens.Input
		p.CacheRead += g.tokens.CacheRead
		seriesCost[k].add(m)

		ma := model(g.model)
		ma.requests += g.requests
		addTokens(&ma.tokens, g.tokens)
		ma.cost.add(m)
		if g.provider != "" {
			ma.providers[g.provider] += g.requests
		}
		if g.wire != "" {
			wa := ma.wires[g.wire]
			if wa == nil {
				wa = &wireAcc{}
				wa.price, wa.priced = pr.price(g.wire)
				ma.wires[g.wire] = wa
			}
			addTokens(&wa.tokens, g.tokens)
			wa.parts = wa.parts.Plus(parts)
		}

		ck := callerKey{g.callerKind, g.callerName}
		ca := callers[ck]
		if ca == nil {
			ca = &callerAcc{caller: g.caller()}
			callers[ck] = ca
		}
		ca.requests += g.requests
		addTokens(&ca.tokens, g.tokens)
		ca.cost.add(m)
		if ca.caller.GatewayKeyID == "" {
			ca.caller.GatewayKeyID = g.caller().GatewayKeyID
		}

		pa := pair(g)
		pa.now.requests += g.requests
		pa.now.cost.add(m)
	}

	var prevTotal prevAcc
	for _, g := range before {
		_, m := pr.cost(g.wire, g.tokens)
		prevTotal.requests += g.requests
		addTokens(&prevTotal.tokens, g.tokens)
		prevTotal.cost.add(m)
		if ma, ok := models[g.model]; ok {
			ma.prev.requests += g.requests
			addTokens(&ma.prev.tokens, g.tokens)
			ma.prev.cost.add(m)
		}
		pa := pair(g)
		pa.prev.requests += g.requests
		pa.prev.cost.add(m)
	}

	out.Totals = Totals{Cost: total.cost.value(), Requests: total.requests, Tokens: total.tokens,
		CacheHitRate: ratio(float64(total.tokens.CacheRead), float64(total.tokens.Input))}
	out.Previous = PreviousTotals{Cost: prevTotal.cost.value(), Requests: prevTotal.requests, Tokens: prevTotal.tokens,
		CacheHitRate: ratio(float64(prevTotal.tokens.CacheRead), float64(prevTotal.tokens.Input))}

	out.Series = make([]SeriesPoint, 0, len(series))
	for k, p := range series {
		p.Cost = seriesCost[k].value()
		out.Series = append(out.Series, *p)
	}
	slices.SortFunc(out.Series, func(a, b SeriesPoint) int {
		return cmp.Or(a.Bucket.Compare(b.Bucket), cmp.Compare(a.Model, b.Model))
	})

	out.Models = make([]ModelUsage, 0, len(models))
	modelCost := map[string]money{}
	for name, ma := range models {
		mu := ModelUsage{Model: name, Requests: ma.requests, Tokens: ma.tokens, Cost: ma.cost.value(),
			PreviousCost: ma.prev.cost.value(), PreviousRequests: ma.prev.requests, PreviousTokens: ma.prev.tokens.Input + ma.prev.tokens.Output,
			Provider: busiest(ma.providers), Prices: []WirePrice{}, UnpricedWireModels: []string{}}
		modelCost[name] = ma.cost
		for wire, wa := range ma.wires {
			if !wa.priced {
				mu.UnpricedWireModels = append(mu.UnpricedWireModels, wire)
				continue
			}
			mu.Prices = append(mu.Prices, WirePrice{WireModel: wire, Entry: wa.price.Entry, Input: wa.price.Input, Output: wa.price.Output,
				CacheRead: wa.price.CacheRead, CacheWrite: wa.price.CacheWrite, Tokens: wa.tokens, Cost: *usd(wa.parts.Total()), Parts: roundCost(wa.parts)})
		}
		slices.SortFunc(mu.Prices, func(a, b WirePrice) int {
			return cmp.Or(cmp.Compare(b.Cost, a.Cost), cmp.Compare(a.WireModel, b.WireModel))
		})
		slices.Sort(mu.UnpricedWireModels)
		if len(mu.UnpricedWireModels) > 0 {
			out.Totals.UnpricedModels++
		}
		out.Models = append(out.Models, mu)
	}
	slices.SortFunc(out.Models, func(a, b ModelUsage) int {
		return cmp.Or(byCost(a.Cost, b.Cost), cmp.Compare(b.Requests, a.Requests), cmp.Compare(a.Model, b.Model))
	})

	out.Callers = make([]CallerUsage, 0, len(callers))
	byRequests := !total.cost.priced
	for _, ca := range callers {
		cu := CallerUsage{Caller: ca.caller, Requests: ca.requests, Tokens: ca.tokens, Cost: ca.cost.value()}
		if byRequests {
			cu.Share = ratio(float64(ca.requests), float64(total.requests))
		} else {
			cu.Share = ratio(ca.cost.sum, total.cost.sum)
		}
		out.Callers = append(out.Callers, cu)
	}
	slices.SortFunc(out.Callers, func(a, b CallerUsage) int {
		return cmp.Or(byCost(a.Cost, b.Cost), cmp.Compare(b.Requests, a.Requests), cmp.Compare(a.Caller.Name, b.Caller.Name), cmp.Compare(a.Caller.Kind, b.Caller.Kind))
	})

	out.Movers = movers(pairs)
	return out, nil
}

func roundCost(c modelmeta.Cost) modelmeta.Cost {
	return modelmeta.Cost{Input: *usd(c.Input), CacheRead: *usd(c.CacheRead), CacheWrite: *usd(c.CacheWrite), Output: *usd(c.Output)}
}

func byCost(a, b *float64) int {
	switch {
	case a == nil && b == nil:
		return 0
	case a == nil:
		return 1
	case b == nil:
		return -1
	}
	return cmp.Compare(*b, *a)
}

func busiest(m map[string]int) string {
	best, n := "", 0
	for k, v := range m {
		if v > n || v == n && k < best {
			best, n = k, v
		}
	}
	return best
}

func movers(pairs map[[3]string]*pairAcc) []Mover {
	out := []Mover{}
	for _, p := range pairs {
		if p.now.cost.known() && p.prev.cost.known() {
			if m, ok := mover(p, metricCostName, p.prev.cost.sum, p.now.cost.sum, moverCost); ok {
				out = append(out, m)
			}
		}
		if m, ok := mover(p, metricRequestName, float64(p.prev.requests), float64(p.now.requests), moverRequests); ok {
			out = append(out, m)
		}
	}
	slices.SortFunc(out, func(a, b Mover) int {
		ca, cb := math.Inf(1), math.Inf(1)
		if a.Change != nil {
			ca = math.Abs(*a.Change)
		}
		if b.Change != nil {
			cb = math.Abs(*b.Change)
		}
		return cmp.Or(cmp.Compare(cb, ca), cmp.Compare(math.Abs(b.Now-b.Previous), math.Abs(a.Now-a.Previous)),
			cmp.Compare(a.Metric, b.Metric), cmp.Compare(a.Caller.Name, b.Caller.Name), cmp.Compare(a.Model, b.Model))
	})
	if len(out) > maxMovers {
		out = out[:maxMovers]
	}
	return out
}

func mover(p *pairAcc, metric string, prev, now, least float64) (Mover, bool) {
	delta := now - prev
	if math.Abs(delta) < least {
		return Mover{}, false
	}
	m := Mover{Caller: p.caller, Model: p.model, Metric: metric, Previous: prev, Now: now}
	if metric == metricCostName {
		m.Previous, m.Now = *usd(prev), *usd(now)
	}
	if prev > 0 {
		change := delta / prev
		if math.Abs(change) < moverChange {
			return Mover{}, false
		}
		m.Change = usd(change)
	}
	return m, true
}
