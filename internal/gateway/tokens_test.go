package gateway_test

import (
	"strings"
	"testing"

	"github.com/hoangvu12/iroha/internal/testkit"
)

const maxTokensRefusal = `{"error":{"message":"[400]: Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.","type":"bad_request"}}`

func TestAnEndpointRefusingMaxTokensIsAskedAgainWithMaxCompletionTokens(t *testing.T) {
	srv := testkit.Start(t)
	up := testkit.NewOpenAIChat(t)
	addCachingProvider(t, srv, "openai-chat", up.URL(), nil)
	srv.Admin.Patch("/api/providers/acme", map[string]any{"max_attempts": 1}).Expect(200)
	up.Enqueue(testkit.Raw(400, "application/json", maxTokensRefusal), up.Text("hello"))

	req := chatBody("m")
	req["max_tokens"] = 300
	resp := srv.Client(issue(t, srv, "pi", all)).WithHeader("Iroha-Session", "s-1").Post(chatPath, req).Expect(200)

	if !strings.Contains(string(resp.Body), "hello") {
		t.Fatalf("answer %s", resp.Body)
	}
	reqs := up.Requests()
	if len(reqs) != 2 {
		t.Fatalf("%d upstream calls", len(reqs))
	}
	first, retry := reqs[0].Map(t), reqs[1].Map(t)
	if first["max_tokens"] != float64(300) || first["max_completion_tokens"] != nil {
		t.Fatalf("first body %s", reqs[0].Body)
	}
	if retry["max_completion_tokens"] != float64(300) || retry["max_tokens"] != nil || sentKey(t, reqs[1].Body) != sentKey(t, reqs[0].Body) ||
		reqs[1].Bearer() != reqs[0].Bearer() {
		t.Fatalf("retry body %s, bearer %s", reqs[1].Body, reqs[1].Bearer())
	}
	r := readRequest(t, srv, resp.Header.Get("X-Request-Id"))
	if len(r.Attempts) != 2 || r.Attempts[0].Outcome != "retry_elsewhere" || !strings.Contains(r.Attempts[0].Action, "max_completion_tokens") {
		t.Fatalf("attempts %+v", r.Attempts)
	}
}

func TestATranslatedMaxTokensIsRenamedToo(t *testing.T) {
	srv := testkit.Start(t)
	up := testkit.NewOpenAIChat(t)
	addCachingProvider(t, srv, "openai-chat", up.URL(), nil)
	up.Enqueue(testkit.Raw(400, "application/json", maxTokensRefusal), up.Text("hello"))

	claudeCaller(t, srv).Post(messagesPath, messages("gpt-x")).Expect(200)

	if got := up.Last().Map(t); got["max_completion_tokens"] != float64(256) || got["max_tokens"] != nil {
		t.Fatalf("retry body %s", up.Last().Body)
	}
}

func TestTheMaxTokensRefusalFailsTheRequestWhenRenamingChangesNothing(t *testing.T) {
	srv := testkit.Start(t)
	up := testkit.NewOpenAIChat(t)
	addCachingProvider(t, srv, "openai-chat", up.URL(), map[string]any{"send_prompt_cache_key": "off"})
	caller := srv.Client(issue(t, srv, "pi", all))

	both := chatBody("m")
	both["max_tokens"], both["max_completion_tokens"] = 300, 300
	up.Enqueue(testkit.Raw(400, "application/json", maxTokensRefusal), up.Text("hello"))
	if resp := caller.Post(chatPath, both); resp.Status != 400 || up.Count() != 1 {
		t.Fatalf("status %d after %d upstream calls", resp.Status, up.Count())
	}

	up.Reset()
	renamed := chatBody("m")
	renamed["max_tokens"] = 300
	up.Enqueue(testkit.Raw(400, "application/json", maxTokensRefusal), testkit.Raw(400, "application/json", maxTokensRefusal), up.Text("hello"))
	if resp := caller.Post(chatPath, renamed); resp.Status != 400 || up.Count() != 2 {
		t.Fatalf("status %d after %d upstream calls", resp.Status, up.Count())
	}
}
