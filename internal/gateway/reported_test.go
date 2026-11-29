package gateway_test

import (
	"strings"
	"testing"

	"github.com/hoangvu12/iroha/internal/testkit"
)

func TestTheAttemptRecordsTheModelTheUpstreamSaysServedIt(t *testing.T) {
	const snapshot = "gpt-x-2026-01-01"
	srv := testkit.Start(t)
	caller := srv.Client(issue(t, srv, "pi", all))

	type route struct {
		name string
		send func(stream bool) *testkit.Response
	}
	routes := func(handle string) []route {
		return []route{
			{"chat", func(stream bool) *testkit.Response {
				b := chatBody("gpt-x")
				b["stream"] = stream
				return caller.Post("/providers/"+handle+"/v1/chat/completions", b)
			}},
			{"responses", func(stream bool) *testkit.Response {
				return caller.Post("/providers/"+handle+"/v1/responses", map[string]any{"model": "gpt-x", "input": "hi", "stream": stream})
			}},
			{"messages", func(stream bool) *testkit.Response {
				b := messages("gpt-x")
				b["stream"] = stream
				return caller.Post("/providers/"+handle+"/v1/messages", b)
			}},
			{"gemini", func(stream bool) *testkit.Response {
				op := "generateContent"
				if stream {
					op = "streamGenerateContent?alt=sse"
				}
				return caller.Post("/providers/"+handle+"/v1beta/models/gpt-x:"+op, generate("hi"))
			}},
		}
	}

	for _, ep := range []struct {
		shape string
		up    *testkit.Upstream
	}{
		{"openai-chat", testkit.NewOpenAIChat(t)},
		{"openai-responses", testkit.NewOpenAIResponses(t)},
		{"anthropic-messages", testkit.NewAnthropic(t)},
		{"gemini", testkit.NewGemini(t)},
	} {
		handle := strings.ReplaceAll(ep.shape, "-", "")
		addEndpointProvider(t, srv, handle, ep.shape, ep.up.URL(), "sk-test-"+handle)
		ep.up.SetServedModel(snapshot)
		for _, rt := range routes(handle) {
			for _, stream := range []bool{false, true} {
				name := ep.shape + " endpoint, " + rt.name + " caller"
				if stream {
					name += ", streamed"
				}
				resp := rt.send(stream).Expect(200)
				if strings.Contains(resp.Text(), snapshot) || !strings.Contains(resp.Text(), "gpt-x") {
					t.Errorf("%s: the Caller sees %s", name, resp.Text())
				}
				r := readRequest(t, srv, resp.Header.Get("X-Request-Id"))
				if len(r.Attempts) != 1 {
					t.Fatalf("%s: attempts = %+v", name, r.Attempts)
				}
				if a := r.Attempts[0]; a.ReportedModel != snapshot || a.WireModel != "gpt-x" || r.Model != "gpt-x" {
					t.Errorf("%s: model %q, attempt wire %q reported %q", name, r.Model, a.WireModel, a.ReportedModel)
				}
			}
		}
	}
}

func TestKeepaliveFillerChunksDoNotMaskReportedModel(t *testing.T) {
	up := testkit.NewOpenAIChat(t)
	srv := testkit.Start(t)
	addEndpointProvider(t, srv, "acme", "openai-chat", up.URL(), "sk-test-acme")
	caller := srv.Client(issue(t, srv, "pi", all))

	up.Enqueue(testkit.SSE(
		": keep-alive\n\n",
		`data: {"id":"chatcmpl-keepalive","object":"chat.completion.chunk","created":0,"model":"keepalive","choices":[]}`+"\n\n",
		`data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gemini-4-neon-001","choices":[{"index":0,"delta":{"role":"assistant","content":"hi"},"finish_reason":null}]}`+"\n\n",
		`data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gemini-4-neon-001","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"reasoning_tokens":3}}`+"\n\n",
		"data: [DONE]\n\n",
	))
	b := chatBody("auto/gemini")
	b["stream"] = true
	resp := caller.Post("/providers/acme/v1/chat/completions", b).Expect(200)
	r := readRequest(t, srv, resp.Header.Get("X-Request-Id"))
	if len(r.Attempts) != 1 {
		t.Fatalf("attempts = %+v", r.Attempts)
	}
	if got := r.Attempts[0].ReportedModel; got != "gemini-4-neon-001" {
		t.Errorf("reported_model = %q, want gemini-4-neon-001", got)
	}
	if r.Usage == nil || r.Usage.Reasoning != 3 {
		t.Errorf("usage = %+v, want reasoning=3", r.Usage)
	}
}
