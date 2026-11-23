package modelmeta

import (
	"encoding/json"
	"math"
	"strings"
)

// Price is a model's list price on models.dev, in USD per million tokens.
// CacheRead and CacheWrite are nil when models.dev names none; those tokens
// are then priced as input.
type Price struct {
	Entry      string   `json:"entry" doc:"The models.dev api.json entry the price comes from: brand/model, e.g. openai/gpt-6.1-sol."`
	Input      float64  `json:"input" doc:"USD per million input tokens."`
	Output     float64  `json:"output" doc:"USD per million output tokens (reasoning included)."`
	CacheRead  *float64 `json:"cache_read" doc:"USD per million tokens read from the prompt cache; null: priced as input."`
	CacheWrite *float64 `json:"cache_write" doc:"USD per million tokens written to the prompt cache; null: priced as input."`
}

// Cost is what a group of tokens costs at a Price, in USD, by part.
type Cost struct {
	Input      float64 `json:"input" doc:"Uncached input: input minus cache reads and writes."`
	CacheRead  float64 `json:"cache_read"`
	CacheWrite float64 `json:"cache_write"`
	Output     float64 `json:"output" doc:"Output, reasoning included."`
}

func (c Cost) Total() float64 { return c.Input + c.CacheRead + c.CacheWrite + c.Output }

func (c Cost) Plus(o Cost) Cost {
	return Cost{Input: c.Input + o.Input, CacheRead: c.CacheRead + o.CacheRead, CacheWrite: c.CacheWrite + o.CacheWrite, Output: c.Output + o.Output}
}

// Cost prices token counts in the Requests convention: input holds every
// prompt token, cache reads and writes included, so the uncached part is
// input - cacheRead - cacheWrite, floored at 0; output holds reasoning.
func (p Price) Cost(input, output, cacheRead, cacheWrite int64) Cost {
	uncached := max(input-cacheRead-cacheWrite, 0)
	read, write := p.Input, p.Input
	if p.CacheRead != nil {
		read = *p.CacheRead
	}
	if p.CacheWrite != nil {
		write = *p.CacheWrite
	}
	return Cost{
		Input:      float64(uncached) * p.Input / 1e6,
		CacheRead:  float64(cacheRead) * read / 1e6,
		CacheWrite: float64(cacheWrite) * write / 1e6,
		Output:     float64(output) * p.Output / 1e6,
	}
}

func samePrice(a, b Price) bool {
	return a.Input == b.Input && a.Output == b.Output && sameRate(a.CacheRead, b.CacheRead) && sameRate(a.CacheWrite, b.CacheWrite)
}

func sameRate(a, b *float64) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }

// brandOf names the api.json brand holding a maker's own prices where the
// two IDs differ. models.json files GLM under zhipuai (and OpenRouter-style
// IDs under z-ai), while the USD list prices are Z.AI's (zai); zhipuai's
// api.json entry is the bigmodel.cn price converted from CNY.
var brandOf = map[string]string{
	"z-ai":    "zai",
	"zhipuai": "zai",
}

// Price finds model's list price: its maker, found in the maker catalog
// (models.json) as Lookup finds a model there (the full maker/model ID, or
// the model part alone), then the model in the maker's own api.json brand.
// A model whose maker or brand entry is missing or ambiguous has no price.
func (c *Catalog) Price(model string) (Price, bool) {
	if c == nil {
		return Price{}, false
	}
	id := strings.ToLower(strings.TrimSpace(model))
	if id == "" {
		return Price{}, false
	}
	var key string
	found := false
	if strings.Contains(id, "/") {
		key, found = c.makers.keyByMakerModel.find(stripVariant(id), sameKey)
	}
	if !found {
		key, found = c.makers.keyByModel.find(modelPart(id), sameKey)
	}
	if !found {
		return Price{}, false
	}
	maker, part, _ := strings.Cut(key, "/")
	brand := maker
	if b, ok := brandOf[maker]; ok {
		brand = b
	}
	prices := c.brands.prices[brand]
	for _, name := range []string{part, modelPart(id)} {
		if p, ok := prices.find(name, samePrice); ok {
			return p, true
		}
	}
	return Price{}, false
}

// priceEntry reads an api.json model's cost: input and output are needed;
// context tiers are ignored.
func priceEntry(brand, key string, raw json.RawMessage) (string, Price, bool) {
	var m struct {
		ID   string `json:"id"`
		Cost *struct {
			Input      *float64 `json:"input"`
			Output     *float64 `json:"output"`
			CacheRead  *float64 `json:"cache_read"`
			CacheWrite *float64 `json:"cache_write"`
		} `json:"cost"`
	}
	if json.Unmarshal(raw, &m) != nil || m.Cost == nil || !rate(m.Cost.Input) || !rate(m.Cost.Output) {
		return "", Price{}, false
	}
	p := Price{Entry: brand + "/" + key, Input: *m.Cost.Input, Output: *m.Cost.Output}
	if rate(m.Cost.CacheRead) {
		p.CacheRead = m.Cost.CacheRead
	}
	if rate(m.Cost.CacheWrite) {
		p.CacheWrite = m.Cost.CacheWrite
	}
	id := key
	if strings.TrimSpace(m.ID) != "" {
		id = m.ID
	}
	return strings.ToLower(strings.TrimSpace(id)), p, true
}

func rate(v *float64) bool { return v != nil && *v >= 0 && !math.IsInf(*v, 0) && !math.IsNaN(*v) }
