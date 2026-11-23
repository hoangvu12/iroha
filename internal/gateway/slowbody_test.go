package gateway_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/hoangvu12/iroha/internal/testkit"
)

type slowUpload struct {
	first, rest []byte
	midway      func()
	waited      bool
}

func (s *slowUpload) Read(p []byte) (int, error) {
	if len(s.first) > 0 {
		n := copy(p, s.first)
		s.first = s.first[n:]
		return n, nil
	}
	if !s.waited {
		s.waited = true
		s.midway()
	}
	if len(s.rest) == 0 {
		return 0, io.EOF
	}
	n := copy(p, s.rest)
	s.rest = s.rest[n:]
	return n, nil
}

func uploadTaking(t *testing.T, srv *testkit.Server, d time.Duration, body map[string]any) *slowUpload {
	t.Helper()
	b, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	half := len(b) / 2
	return &slowUpload{first: b[:half], rest: b[half:], midway: func() {
		deadline := time.Now().Add(5 * time.Second)
		for {
			var n int
			if err := srv.App.DB().QueryRow(`SELECT count(*) FROM requests WHERE state = 'in_progress'`).Scan(&n); err != nil {
				t.Error(err)
				return
			}
			if n == 1 {
				break
			}
			if time.Now().After(deadline) {
				t.Error("the Request never started")
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		srv.Clock.Advance(d)
	}}
}

func TestACallerThatLeavesDuringItsUploadIsRecordedAsGone(t *testing.T) {
	srv := testkit.Start(t)
	up := testkit.NewOpenAIChat(t)
	addProvider(t, srv, "acme", up.URL(), "sk-test-a")
	token := issue(t, srv, "pi", all)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	body := chat("gpt-x")
	body["messages"] = []any{map[string]any{"role": "user", "content": strings.Repeat("long context ", 8000)}}
	upload := uploadTaking(t, srv, time.Second, body)
	advance := upload.midway
	upload.midway = func() { advance(); cancel() }
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, srv.URL+chatPath, upload)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if resp, err := http.DefaultClient.Do(req); err == nil {
		resp.Body.Close()
	}

	deadline := time.Now().Add(5 * time.Second)
	for {
		var state, code string
		var status int
		if err := srv.App.DB().QueryRow(`SELECT state, status, error_code FROM requests`).Scan(&state, &status, &code); err != nil {
			t.Fatal(err)
		}
		if state != "in_progress" {
			if status != 499 || code != "caller_gone" {
				t.Fatalf("recorded %s %d %q, want 499 caller_gone", state, status, code)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the Request never finished")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if up.Count() != 0 {
		t.Fatalf("upstream got %d requests", up.Count())
	}
}

func longChat(stream bool) map[string]any {
	body := chat("gpt-x")
	body["messages"] = []any{map[string]any{"role": "user", "content": strings.Repeat("long context ", 8000)}}
	body["stream"] = stream
	return body
}

func TestASlowUploadDoesNotUseTheFirstByteBudget(t *testing.T) {
	for _, stream := range []bool{false, true} {
		t.Run(map[bool]string{false: "buffered", true: "stream"}[stream], func(t *testing.T) {
			srv := testkit.Start(t)
			up := testkit.NewOpenAIChat(t)
			addProvider(t, srv, "acme", up.URL(), "sk-test-a")
			caller := srv.Client(issue(t, srv, "pi", all))

			resp := caller.Open(http.MethodPost, chatPath, uploadTaking(t, srv, 90*time.Second, longChat(stream)))
			got, err := io.ReadAll(resp.Body)
			resp.Body.Close()
			if err != nil {
				t.Fatal(err)
			}
			if resp.StatusCode != http.StatusOK || strings.Contains(string(got), "upstream_timeout") || up.Count() != 1 {
				t.Fatalf("answer %d after a 90 s upload (upstream got %d): %s", resp.StatusCode, up.Count(), got)
			}
			r := readRequest(t, srv, resp.Header.Get("X-Request-Id"))
			if r.Error != nil || r.AttemptCount != 1 || r.DurationMs == nil || *r.DurationMs < 90000 {
				t.Fatalf("request = %+v", r)
			}
		})
	}
}

func TestTheFirstByteBudgetStartsWhenTheBodyHasArrived(t *testing.T) {
	srv := testkit.Start(t)
	up := testkit.NewOpenAIChat(t)
	addProvider(t, srv, "acme", up.URL(), "sk-test-a")
	caller := srv.Client(issue(t, srv, "pi", all))

	up.Enqueue(testkit.Hang())
	done := make(chan *http.Response, 1)
	go func() {
		done <- caller.Open(http.MethodPost, chatPath, uploadTaking(t, srv, 50*time.Second, longChat(false)))
	}()
	up.Await(1)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Clock.BlockUntil(ctx, 1); err != nil {
		t.Fatal(err)
	}
	srv.Clock.Advance(59 * time.Second)
	select {
	case r := <-done:
		t.Fatalf("answered %d before 60 s had passed since the body arrived", r.StatusCode)
	case <-time.After(50 * time.Millisecond):
	}
	srv.Clock.Advance(time.Second)
	resp := <-done
	got, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusGatewayTimeout || !strings.Contains(string(got), "no response within the time budget (1m0s)") {
		t.Fatalf("answer %d: %s", resp.StatusCode, got)
	}
}
