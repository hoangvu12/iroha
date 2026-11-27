package gateway

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"net/http"

	"github.com/hoangvu12/iroha/internal/normalise"
	"github.com/hoangvu12/iroha/internal/requests"
	"github.com/hoangvu12/iroha/internal/rules"
)

// Some Providers answer a failure with 200: OpenRouter with an error object
// in the body or an error event in the stream, Z.ai with an error event first
// in a stream, MiniMax with base_resp in the body.

const maxPeekEvents = 16

func failureBody(resp *http.Response) ([]byte, error) {
	return io.ReadAll(io.LimitReader(resp.Body, requests.MaxFailureBody))
}

func answerFailure(resp *http.Response, stream bool, norm normalise.Set, translated bool) (body []byte, embedded bool) {
	if body := embeddedError(resp, stream); body != nil {
		return body, true
	}
	if stream && isEventStream(resp.Header) {
		return nil, false
	}
	if body := normaliserFailure(resp, norm); body != nil {
		return body, false
	}
	if translated {
		return notJSON(resp), false
	}
	return nil, false
}

func embeddedError(resp *http.Response, stream bool) []byte {
	switch {
	case isEventStream(resp.Header):
		if stream {
			return streamError(resp)
		}
		return nil
	default:
		return bufferedError(resp)
	}
}

// streamError peeks at a stream's first data payloads for an error event.
// Chunks that say nothing (an OpenAI Chat chunk with an empty delta and no
// finish_reason, such as OmniRoute's "omniroute-keepalive" sent before its
// error) are looked past; the first payload that is not one decides. The
// failure body leaves those chunks out, so rules read the error itself.
func streamError(resp *http.Response) []byte {
	br := bufio.NewReaderSize(resp.Body, 32<<10)
	var seen, failure []byte
	for range maxPeekEvents {
		ev, err := readEvent(br)
		seen = append(seen, ev...)
		if payload, ok := firstData(ev); ok {
			if rules.EmbeddedError(payload) {
				return capFailure(append(failure, ev...))
			}
			if !fillerChunk(payload) || err != nil {
				break
			}
			continue
		}
		failure = append(failure, ev...)
		if err != nil {
			break
		}
	}
	resp.Body = readCloser{io.MultiReader(bytes.NewReader(seen), br), resp.Body}
	return nil
}

// fillerChunk reports whether a data payload is an OpenAI Chat chunk that
// carries nothing at all: every choice has no finish_reason and an empty
// delta, and there is no usage. A role chunk is not filler: it reaches the
// Caller at once, as before. Holding a filler chunk cannot leave the Caller
// waiting: the stream still commits StreamCommitAfter the body was read.
func fillerChunk(payload []byte) bool {
	var c struct {
		Choices []struct {
			Delta        map[string]any `json:"delta"`
			FinishReason any            `json:"finish_reason"`
		} `json:"choices"`
		Usage any `json:"usage"`
	}
	if json.Unmarshal(payload, &c) != nil || c.Choices == nil || c.Usage != nil {
		return false
	}
	for _, ch := range c.Choices {
		if ch.FinishReason != nil || len(ch.Delta) > 0 {
			return false
		}
	}
	return true
}

func bufferedError(resp *http.Response) []byte {
	return bufferedFailure(resp, rules.EmbeddedError)
}

func notJSON(resp *http.Response) []byte {
	return bufferedFailure(resp, func(b []byte) bool { return !json.Valid(b) })
}

func bufferedFailure(resp *http.Response, failed func([]byte) bool) []byte {
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxUpstreamBody))
	if err == nil && failed(data) {
		return capFailure(data)
	}
	var rest io.Reader = bytes.NewReader(data)
	if err != nil {
		rest = io.MultiReader(rest, errReader{err})
	} else {
		rest = io.MultiReader(rest, resp.Body)
	}
	resp.Body = readCloser{rest, resp.Body}
	return nil
}

func firstData(ev []byte) ([]byte, bool) {
	for _, line := range bytes.Split(ev, []byte("\n")) {
		if p, ok := bytes.CutPrefix(bytes.TrimRight(line, "\r"), []byte("data:")); ok {
			return bytes.TrimSpace(p), true
		}
	}
	return nil, false
}

func capFailure(b []byte) []byte {
	if len(b) > requests.MaxFailureBody {
		return b[:requests.MaxFailureBody]
	}
	return b
}

type readCloser struct {
	io.Reader
	io.Closer
}

type errReader struct{ err error }

func (e errReader) Read([]byte) (int, error) { return 0, e.err }
