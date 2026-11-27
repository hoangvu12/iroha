package gateway_test

import (
	"strings"
	"testing"
	"time"

	"github.com/hoangvu12/iroha/internal/gateway"
	"github.com/hoangvu12/iroha/internal/requests"
	"github.com/hoangvu12/iroha/internal/testkit"
)

func relays(t *testing.T) (*testkit.Server, *testkit.Client, *testkit.Upstream) {
	t.Helper()
	srv := testkit.Start(t)
	dead, live := testkit.NewOpenAIChat(t), testkit.NewOpenAIChat(t)
	srv.Admin.Post("/api/providers", map[string]any{"handle": "relays"}).Expect(201)
	srv.Admin.Patch("/api/providers/relays", map[string]any{"affinity": "off"}).Expect(200)
	srv.Admin.Post("/api/providers/relays/endpoints", map[string]any{"name": "dead", "url": dead.URL(), "shape": "openai-chat", "auth_style": "none"}).Expect(201)
	srv.Admin.Post("/api/providers/relays/endpoints", map[string]any{"name": "live", "url": live.URL(), "shape": "openai-chat", "auth_style": "none"}).Expect(201)
	srv.Admin.Patch("/api/providers/relays/keys/keyless", map[string]any{"name": "dead-key", "endpoints": []string{"dead"}}).Expect(200)
	srv.Admin.Post("/api/providers/relays/keys", map[string]any{"name": "live-key", "secret": "", "endpoints": []string{"live"}}).Expect(201)
	return srv, srv.Client(issue(t, srv, "pi", all)), dead
}

func relayChat(caller *testkit.Client) *testkit.Response {
	return caller.Post("/providers/relays/v1/chat/completions", chat("m")).Expect(200)
}

func untilTried(t *testing.T, srv *testkit.Server, caller *testkit.Client, key string) requests.Request {
	t.Helper()
	for range 4 {
		if r := readRequest(t, srv, relayChat(caller).Header.Get("X-Request-Id")); r.Attempts[0].UpstreamKey == key {
			return r
		}
	}
	t.Fatalf("%s was never tried", key)
	return requests.Request{}
}

func TestAKeylessRelayThatHasNotServedLatelyCools(t *testing.T) {
	srv, caller, dead := relays(t)
	dead.Default(dead.ErrorCode(502, "bad_gateway", "no available server"))

	a := untilTried(t, srv, caller, "dead-key").Attempts[0]
	if a.Outcome != "cooling_key" || !strings.Contains(a.Reason, "keyless relay that has not served here") {
		t.Fatalf("dead relay attempt = %+v", a)
	}
	if s := readKey2(t, srv, "relays", "dead-key"); s != "cooling" {
		t.Fatalf("dead relay key = %s", s)
	}
	for range 3 {
		if r := readRequest(t, srv, relayChat(caller).Header.Get("X-Request-Id")); len(r.Attempts) != 1 || r.Attempts[0].UpstreamKey != "live-key" {
			t.Fatalf("while the relay cools = %+v", r.Attempts)
		}
	}
	if s := readKey2(t, srv, "relays", "live-key"); s != "active" {
		t.Fatalf("live relay key = %s", s)
	}
}

func TestAKeylessRelayThatServedWithinTheGraceKeepsItsState(t *testing.T) {
	srv, caller, dead := relays(t)
	untilTried(t, srv, caller, "dead-key")
	srv.Clock.Advance(gateway.RelayGrace - time.Minute)
	dead.Default(dead.ErrorCode(502, "bad_gateway", "no available server"))

	if a := untilTried(t, srv, caller, "dead-key").Attempts[0]; a.Outcome != "retry_elsewhere" {
		t.Fatalf("attempt within the grace = %+v", a)
	}
	if s := readKey2(t, srv, "relays", "dead-key"); s != "active" {
		t.Fatalf("relay within the grace = %s", s)
	}
}

func TestAKeylessRelayAnswering401Cools(t *testing.T) {
	srv, caller, dead := relays(t)
	dead.Default(dead.ErrorCode(401, "invalid_api_key", "[401]: Missing API key."))

	a := untilTried(t, srv, caller, "dead-key").Attempts[0]
	if a.Outcome != "cooling_key" || !strings.Contains(a.Reason, "no credential was sent") || !strings.Contains(a.Reason, "so it cools") {
		t.Fatalf("401 attempt = %+v", a)
	}
	if s := readKey2(t, srv, "relays", "dead-key"); s != "cooling" {
		t.Fatalf("401 relay key = %s", s)
	}
}

func TestAKeyWithASecretAnswering5xxKeepsItsState(t *testing.T) {
	up := testkit.NewOpenAIChat(t)
	srv := testkit.Start(t, testkit.Options{HTTPClient: up.Client()})
	addProviderAt(t, srv, "acme", up.URLAt("api.example.com"), "sk-test-a", "sk-test-b")
	caller := srv.Client(issue(t, srv, "pi", all))
	up.Enqueue(up.ErrorCode(502, "bad_gateway", "upstream down"), up.Text("Hello"))

	r := readRequest(t, srv, caller.Post(chatPath, chat("m")).Expect(200).Header.Get("X-Request-Id"))
	if a := r.Attempts[0]; a.Outcome != "retry_elsewhere" {
		t.Fatalf("keyed 502 = %+v", a)
	}
	if s := readKey2(t, srv, "acme", r.Attempts[0].UpstreamKey); s != "active" {
		t.Fatalf("keyed key after a 502 = %s", s)
	}
}
