package gateway

import (
	"net/http"
	"strings"

	"github.com/hoangvu12/iroha/internal/requests"
	"github.com/hoangvu12/iroha/internal/rules"
	"github.com/hoangvu12/iroha/internal/shape"
)

func renamableMaxTokens(body []byte) bool {
	if _, ok := field(body, "max_completion_tokens"); ok {
		return false
	}
	_, ok := field(body, "max_tokens")
	return ok
}

func withMaxCompletionTokens(body []byte) []byte {
	if !renamableMaxTokens(body) {
		return body
	}
	out, _ := renameField(body, "max_tokens", "max_completion_tokens")
	return out
}

func refusedMaxTokens(sent sentBody, f *rules.Failure) bool {
	if sent.shape != shape.OpenAIChat || (f.Status != http.StatusBadRequest && f.Status != http.StatusUnprocessableEntity) {
		return false
	}
	msg := strings.ToLower(string(f.Body))
	return strings.Contains(msg, "max_tokens") && strings.Contains(msg, "max_completion_tokens") && strings.Contains(msg, "supported") &&
		renamableMaxTokens(sent.body)
}

func askAgainWithMaxCompletionTokens(a requests.Attempt, f *rules.Failure) tried {
	d := rules.Decision{Outcome: rules.RetryElsewhere, Status: f.Status, Reason: "the Endpoint refused max_tokens and asked for max_completion_tokens"}
	a.Outcome, a.Reason = string(d.Outcome), d.Reason
	a.Action = "Asked again at once on the same key with max_tokens renamed to max_completion_tokens."
	return tried{attempt: a, decision: d, failure: f}
}
