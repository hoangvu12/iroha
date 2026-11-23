package modelmeta

import (
	"bytes"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
)

type Catalog struct {
	brands *brands
	makers *makers
}

// brands is api.json: per brand, the facts and the prices of its models.
type brands struct {
	facts  map[string]*index[Facts]
	prices map[string]*index[Price]
}

// makers is models.json: facts and keys (maker/model, lower case) by the
// full ID and by the model part alone.
type makers struct {
	byMakerModel, byModelPart   *index[Facts]
	keyByMakerModel, keyByModel *index[string]
}

func (c *Catalog) Size() int {
	if c == nil {
		return 0
	}
	n := len(c.makers.byMakerModel.exact)
	for _, b := range c.brands.facts {
		n += len(b.exact)
	}
	return n
}

type index[T any] struct {
	exact    map[string][]T
	dashed   map[string][]T
	releases map[bareName][]T
}

func newIndex[T any]() *index[T] {
	return &index[T]{exact: map[string][]T{}, dashed: map[string][]T{}, releases: map[bareName][]T{}}
}

func (x *index[T]) add(id string, v T) {
	x.exact[id] = append(x.exact[id], v)
	x.dashed[dashed(id)] = append(x.dashed[dashed(id)], v)
	for _, base := range releasedAs(id) {
		x.releases[base] = append(x.releases[base], v)
	}
}

func (x *index[T]) find(id string, same func(a, b T) bool) (T, bool) {
	var zero T
	if x == nil {
		return zero, false
	}
	for _, c := range [][]T{x.exact[id], x.dashed[dashed(id)], x.releaseOf(id)} {
		if len(c) == 0 {
			continue
		}
		return unique(c, same)
	}
	return zero, false
}

func (x *index[T]) releaseOf(name string) []T {
	base, ok := asBareName(name)
	if !ok {
		return nil
	}
	return x.releases[base]
}

func unique[T any](c []T, same func(a, b T) bool) (T, bool) {
	for _, v := range c[1:] {
		if !same(c[0], v) {
			var zero T
			return zero, false
		}
	}
	return c[0], true
}

func sameFacts(a, b Facts) bool { return a.String() == b.String() }

func sameKey(a, b string) bool { return a == b }

func dashed(s string) string {
	if !strings.Contains(s, ".") {
		return s
	}
	b := []byte(s)
	for i := 1; i+1 < len(b); i++ {
		if b[i] == '.' && digit(b[i-1]) && digit(b[i+1]) {
			b[i] = '-'
		}
	}
	return string(b)
}

func digit(c byte) bool { return c >= '0' && c <= '9' }

type bareName string

func asBareName(s string) (bareName, bool) {
	parts := strings.Split(s, "-")
	if len(parts) < 2 || numeric(parts[len(parts)-1]) {
		return "", false
	}
	return bareName(s), true
}

func releasedAs(id string) []bareName {
	var out []bareName
	for i := 0; i < len(id); i++ {
		if id[i] != '-' {
			continue
		}
		if base, ok := asBareName(id[:i]); ok && isReleaseNumber(id[i+1:]) {
			out = append(out, base)
		}
	}
	return out
}

func numeric(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if !digit(s[i]) {
			return false
		}
	}
	return true
}

var isReleaseNumber = regexp.MustCompile(`^\d+(?:[.-]\d+)*$`).MatchString

// variants are OpenRouter-style suffixes naming the same model with other
// routing (deepseek-r1:free); they are ignored when looking a model up.
var variants = []string{"free", "beta", "extended", "thinking", "online", "nitro", "floor", "exacto", "latest"}

func modelPart(id string) string {
	id = stripVariant(id)
	if i := strings.LastIndexByte(id, '/'); i >= 0 {
		id = id[i+1:]
	}
	return id
}

// Lookup finds model in models.dev. With a brand, the brand's own entry
// comes first (api.json); the maker catalog (models.json) fills the fields
// it lacks, matched by the full ID (openai/gpt-4o) or by the model part
// alone. Matching is exact, dot-versus-dash, or a bare name with a single
// numbered release; anything ambiguous gives nothing. Case is ignored.
func (c *Catalog) Lookup(brand, model string) Facts {
	if c == nil {
		return Facts{}
	}
	id := strings.ToLower(strings.TrimSpace(model))
	var layers []Facts
	if b := c.brands.facts[strings.ToLower(brand)]; b != nil {
		if f, ok := b.find(id, sameFacts); ok {
			layers = append(layers, f)
		} else if f, ok := b.find(stripVariant(id), sameFacts); ok {
			layers = append(layers, f)
		}
	}
	var maker Facts
	found := false
	if strings.Contains(id, "/") {
		maker, found = c.makers.byMakerModel.find(stripVariant(id), sameFacts)
	}
	if !found {
		maker, found = c.makers.byModelPart.find(modelPart(id), sameFacts)
	}
	if found {
		layers = append(layers, maker)
	}
	return Resolve(layers...)
}

func stripVariant(id string) string {
	if i := strings.LastIndexByte(id, ':'); i >= 0 {
		for _, v := range variants {
			if id[i+1:] == v {
				return id[:i]
			}
		}
	}
	return id
}

var ErrEmpty = errors.New("the catalog names no model")

// parseProviders reads api.json: {"<brand>": {"models": {"<key>": Model}}}.
func parseProviders(body []byte) (*brands, error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(bytes.TrimSpace(body), &top); err != nil {
		return nil, err
	}
	out := &brands{facts: map[string]*index[Facts]{}, prices: map[string]*index[Price]{}}
	n := 0
	for brand, raw := range top {
		var p struct {
			Models map[string]json.RawMessage `json:"models"`
		}
		if json.Unmarshal(raw, &p) != nil || p.Models == nil {
			continue
		}
		brand = strings.ToLower(brand)
		facts, prices := newIndex[Facts](), newIndex[Price]()
		for key, m := range p.Models {
			if id, f, ok := entry(key, m); ok {
				facts.add(id, f)
				n++
			}
			if id, pr, ok := priceEntry(brand, key, m); ok {
				prices.add(id, pr)
				n++
			}
		}
		out.facts[brand], out.prices[brand] = facts, prices
	}
	if n == 0 {
		return nil, ErrEmpty
	}
	return out, nil
}

// parseMakers reads models.json: {"<maker>/<model>": Model}.
func parseMakers(body []byte) (*makers, error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(bytes.TrimSpace(body), &top); err != nil {
		return nil, err
	}
	out := emptyMakers()
	for key, m := range top {
		var obj map[string]any
		if json.Unmarshal(m, &obj) != nil || obj == nil {
			continue
		}
		id := strings.ToLower(strings.TrimSpace(key))
		_, model, found := strings.Cut(id, "/")
		if !found {
			model = id
		}
		if found {
			out.keyByMakerModel.add(id, id)
			out.keyByModel.add(model, id)
		}
		_, f, ok := entry(key, m)
		if !ok {
			continue
		}
		out.byMakerModel.add(id, f)
		out.byModelPart.add(model, f)
	}
	if len(out.byMakerModel.exact) == 0 {
		return nil, ErrEmpty
	}
	return out, nil
}

func entry(key string, raw json.RawMessage) (string, Facts, bool) {
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil || m == nil {
		return "", Facts{}, false
	}
	id := key
	if s, ok := m["id"].(string); ok && strings.TrimSpace(s) != "" {
		id = s
	}
	f := normalize(m)
	if f.IsZero() {
		return "", Facts{}, false
	}
	return strings.ToLower(strings.TrimSpace(id)), f, true
}

// NewCatalog builds a catalog from api.json and models.json bodies; either
// may be nil (that half is then empty).
func NewCatalog(providersJSON, makersJSON []byte) (*Catalog, error) {
	c := emptyCatalog()
	if providersJSON != nil {
		b, err := parseProviders(providersJSON)
		if err != nil {
			return nil, err
		}
		c.brands = b
	}
	if makersJSON != nil {
		m, err := parseMakers(makersJSON)
		if err != nil {
			return nil, err
		}
		c.makers = m
	}
	return c, nil
}

func emptyCatalog() *Catalog {
	return &Catalog{brands: &brands{facts: map[string]*index[Facts]{}, prices: map[string]*index[Price]{}}, makers: emptyMakers()}
}

func emptyMakers() *makers {
	return &makers{byMakerModel: newIndex[Facts](), byModelPart: newIndex[Facts](), keyByMakerModel: newIndex[string](), keyByModel: newIndex[string]()}
}
