package main

import (
	"embed"
	"fmt"
	"net"
	"net/http"
)

// The fixture is models.dev's api.json and models.json cut down to the demo
// models (taken on 2026-11-23); llama-3.3-70b and deepseek-chat have no
// maker price there, so they stay unpriced.
//
//go:embed prices/api.json prices/models.json
var priceFiles embed.FS

func servePrices() (string, func(), error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", nil, fmt.Errorf("listen for the fixture models.dev catalog: %w", err)
	}
	mux := http.NewServeMux()
	for _, name := range []string{"api.json", "models.json"} {
		body, err := priceFiles.ReadFile("prices/" + name)
		if err != nil {
			ln.Close()
			return "", nil, err
		}
		mux.HandleFunc("GET /"+name, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write(body)
		})
	}
	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()
	return "http://" + ln.Addr().String(), func() { srv.Close() }, nil
}
