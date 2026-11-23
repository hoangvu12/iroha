package modelmeta_test

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"github.com/hoangvu12/iroha/internal/modelmeta"
)

func recordedCatalog(t *testing.T) *modelmeta.Catalog {
	t.Helper()
	api, err := os.ReadFile("testdata/prices-api.json")
	if err != nil {
		t.Fatal(err)
	}
	makers, err := os.ReadFile("testdata/prices-models.json")
	if err != nil {
		t.Fatal(err)
	}
	cat, err := modelmeta.NewCatalog(api, makers)
	if err != nil {
		t.Fatal(err)
	}
	return cat
}

func priceJSON(p modelmeta.Price, ok bool) string {
	if !ok {
		return "none"
	}
	b, _ := json.Marshal(p)
	return string(b)
}

func TestPriceIsTheMakersOwnListPrice(t *testing.T) {
	cat := recordedCatalog(t)
	const (
		minimax  = `{"entry":"minimax/MiniMax-M3.1-Flash","input":0.15,"output":0.6,"cache_read":0.015,"cache_write":null}`
		openai   = `{"entry":"openai/gpt-6.1-sol","input":2,"output":10,"cache_read":0.1,"cache_write":2.5}`
		zai      = `{"entry":"zai/glm-5.3","input":1.4,"output":4.4,"cache_read":0.26,"cache_write":0}`
		moonshot = `{"entry":"moonshotai/kimi-k3.1-pro","input":2,"output":10,"cache_read":0.2,"cache_write":2}`
		deepseek = `{"entry":"deepseek/deepseek-v4-pro","input":0.66,"output":1.98,"cache_read":0.022,"cache_write":null}`
		google   = `{"entry":"google/gemini-2.5-flash","input":0.3,"output":2.5,"cache_read":0.03,"cache_write":null}`
	)
	cases := []struct{ name, model, want string }{
		{"minimax", "MiniMax-M3.1-Flash", minimax},
		{"openai, context tiers ignored", "gpt-6.1-sol", openai},
		{"zhipuai's GLM priced at Z.AI's USD list price", "glm-5.3", zai},
		{"moonshotai", "kimi-k3.1-pro", moonshot},
		{"deepseek", "deepseek-v4-pro", deepseek},
		{"google", "gemini-2.5-flash", google},

		{"maker-qualified ID: the maker's price, not a reseller's", "openai/gpt-6.1-sol", openai},
		{"OpenRouter-style maker prefix", "z-ai/glm-5.3", zai},
		{"another host's maker prefix: model part", "MiniMaxAI/MiniMax-M3.1-Flash", minimax},
		{"routing variant ignored", "minimax/minimax-m3.1-flash:free", minimax},
		{"case ignored", "GLM-5.3", zai},
		{"dashed version read as dotted", "glm-5-3", zai},
		{"sibling model priced as itself", "gemini-2.5-flash-lite", `{"entry":"google/gemini-2.5-flash-lite","input":0.1,"output":0.4,"cache_read":0.01,"cache_write":null}`},

		{"maker catalog lacks it: no price even when a brand lists it", "kimi-k3.1-pro-highspeed", "none"},
		{"unknown model", "theos-1", "none"},
		{"no fuzzy prefix", "gemini-2.5", "none"},
		{"empty", "", "none"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := priceJSON(cat.Price(c.model)); got != c.want {
				t.Fatalf("Price(%q)\n got %s\nwant %s", c.model, got, c.want)
			}
		})
	}
	var none *modelmeta.Catalog
	if _, ok := none.Price("gpt-6.1-sol"); ok {
		t.Fatal("a nil catalog priced a model")
	}
}

func TestPriceGivesNothingWhenAmbiguous(t *testing.T) {
	api := `{
	  "first": {"models": {"shared": {"id": "shared", "cost": {"input": 1, "output": 2}}}},
	  "second": {"models": {"shared": {"id": "shared", "cost": {"input": 3, "output": 4}}}},
	  "twin": {"models": {"twin": {"id": "twin", "cost": {"input": 1, "output": 2}}}},
	  "x": {"models": {
	    "model-4.7": {"id": "model-4.7", "cost": {"input": 1, "output": 2}},
	    "model-4-7": {"id": "model-4-7", "cost": {"input": 5, "output": 6}},
	    "muse-spark-1.1": {"id": "muse-spark-1.1", "cost": {"input": 1, "output": 2}},
	    "muse-spark-1.2": {"id": "muse-spark-1.2", "cost": {"input": 3, "output": 4}},
	    "muse-wonder-1.0": {"id": "muse-wonder-1.0", "cost": {"input": 7, "output": 8}},
	    "dup-a": {"id": "dup", "cost": {"input": 1, "output": 2}},
	    "dup-b": {"id": "dup", "cost": {"input": 1, "output": 3}},
	    "free": {"id": "free", "cost": {"input": 0, "output": 0}},
	    "no-output": {"id": "no-output", "cost": {"input": 1}},
	    "no-cost": {"id": "no-cost", "limit": {"context": 1000}}
	  }},
	  "meta-brandless": {"models": {"orphan": {"id": "orphan", "cost": {"input": 1, "output": 1}}}}
	}`
	makers := `{
	  "first/shared": {"id": "first/shared", "limit": {"context": 1000}},
	  "second/shared": {"id": "second/shared", "limit": {"context": 2000}},
	  "twin/twin": {"id": "twin/twin", "limit": {"context": 1000}},
	  "x/model-4.7": {"id": "x/model-4.7", "limit": {"context": 1000}},
	  "x/muse-spark-1.1": {"id": "x/muse-spark-1.1", "limit": {"context": 1000}},
	  "x/muse-spark-1.2": {"id": "x/muse-spark-1.2", "limit": {"context": 1000}},
	  "x/muse-wonder-1.0": {"id": "x/muse-wonder-1.0", "limit": {"context": 1000}},
	  "x/dup": {"id": "x/dup", "limit": {"context": 1000}},
	  "x/free": {"id": "x/free", "limit": {"context": 1000}},
	  "x/no-output": {"id": "x/no-output", "limit": {"context": 1000}},
	  "x/no-cost": {"id": "x/no-cost", "limit": {"context": 1000}},
	  "nobrand/orphan": {"id": "nobrand/orphan", "limit": {"context": 1000}}
	}`
	cat, err := modelmeta.NewCatalog([]byte(api), []byte(makers))
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct{ model, want string }{
		{"shared", "none"},
		{"first/shared", `{"entry":"first/shared","input":1,"output":2,"cache_read":null,"cache_write":null}`},
		{"twin", `{"entry":"twin/twin","input":1,"output":2,"cache_read":null,"cache_write":null}`},
		{"model-4.7", `{"entry":"x/model-4.7","input":1,"output":2,"cache_read":null,"cache_write":null}`},
		{"dup", "none"},
		{"muse-spark", "none"},
		{"muse-wonder", `{"entry":"x/muse-wonder-1.0","input":7,"output":8,"cache_read":null,"cache_write":null}`},
		{"free", `{"entry":"x/free","input":0,"output":0,"cache_read":null,"cache_write":null}`},
		{"no-output", "none"},
		{"no-cost", "none"},
		{"orphan", "none"},
	}
	for _, c := range cases {
		if got := priceJSON(cat.Price(c.model)); got != c.want {
			t.Errorf("Price(%q)\n got %s\nwant %s", c.model, got, c.want)
		}
	}
}

func TestCostPricesCacheReadsAndWritesApartFromInput(t *testing.T) {
	read, write := 0.1, 2.5
	full := modelmeta.Price{Input: 2, Output: 10, CacheRead: &read, CacheWrite: &write}
	plain := modelmeta.Price{Input: 2, Output: 10}
	cases := []struct {
		name                       string
		p                          modelmeta.Price
		in, out, cacheRead, cacheW int64
		want                       modelmeta.Cost
	}{
		{"uncached only", full, 1_000_000, 500_000, 0, 0, modelmeta.Cost{Input: 2, Output: 5}},
		{"reads and writes at their prices", full, 1_000_000, 0, 600_000, 200_000, modelmeta.Cost{Input: 0.4, CacheRead: 0.06, CacheWrite: 0.5}},
		{"no cache prices: input price", plain, 1_000_000, 0, 600_000, 200_000, modelmeta.Cost{Input: 0.4, CacheRead: 1.2, CacheWrite: 0.4}},
		{"uncached floored at zero", full, 100, 0, 300, 0, modelmeta.Cost{CacheRead: 0.00003}},
		{"nothing", full, 0, 0, 0, 0, modelmeta.Cost{}},
	}
	for _, c := range cases {
		got := c.p.Cost(c.in, c.out, c.cacheRead, c.cacheW)
		if !near(got.Input, c.want.Input) || !near(got.CacheRead, c.want.CacheRead) || !near(got.CacheWrite, c.want.CacheWrite) || !near(got.Output, c.want.Output) ||
			!near(got.Total(), c.want.Total()) {
			t.Errorf("%s: cost = %+v, want %+v", c.name, got, c.want)
		}
	}
}

func near(a, b float64) bool { return math.Abs(a-b) < 1e-12 }
