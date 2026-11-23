package gateway_test

import (
	"fmt"
	"testing"

	"github.com/hoangvu12/iroha/internal/rules"
	"github.com/hoangvu12/iroha/internal/testkit"
)

func keysNamed(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("sk-test-%02d", i)
	}
	return out
}

func tooFewTheos(up *testkit.Upstream) testkit.Responder {
	return up.ErrorCode(400, "theos_request_too_large", "This request needs about 162.06 Theos and this key has 62.13 left. Shorten the context or use another model.")
}

func TestKeysTooLowForTheRequestUseNoAttemptOfTheBudget(t *testing.T) {
	srv := testkit.Start(t)
	up := testkit.NewOpenAIChat(t)
	addProvider(t, srv, "acme", up.URL(), keysNamed(8)...)
	caller := srv.Client(issue(t, srv, "pi", all))
	roundRobin(t, srv, "acme")

	for range 6 {
		up.Enqueue(tooFewTheos(up))
	}
	up.Enqueue(up.Text("ok"))
	resp := caller.Post(chatPath, chat("gpt-x")).Expect(200)
	if up.Count() != 7 {
		t.Fatalf("upstream got %d requests, want 6 refusals and the answer", up.Count())
	}
	r := readRequest(t, srv, resp.Header.Get("X-Request-Id"))
	if r.AttemptCount != 7 || r.Error != nil {
		t.Fatalf("request = %+v", r)
	}
}

func TestOnlyTwentyFreeAttemptsPerRequest(t *testing.T) {
	srv := testkit.Start(t)
	up := testkit.NewOpenAIChat(t)
	addProvider(t, srv, "acme", up.URL(), keysNamed(rules.MaxFreeAttempts+5)...)
	srv.Admin.Patch("/api/providers/acme", map[string]any{"max_attempts": 1}).Expect(200)
	caller := srv.Client(issue(t, srv, "pi", all))
	roundRobin(t, srv, "acme")

	up.Default(tooFewTheos(up))
	var e callerError
	caller.Post(chatPath, chat("gpt-x")).Expect(502).JSON(&e)
	if got := len(e.Error.Details.Attempts); got != rules.MaxFreeAttempts+1 || up.Count() != rules.MaxFreeAttempts+1 {
		t.Fatalf("%d Attempts, upstream got %d; want %d free and the one of the budget", got, up.Count(), rules.MaxFreeAttempts)
	}
}
