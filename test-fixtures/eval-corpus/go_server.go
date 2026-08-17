// Eval corpus: Go — construct-rich sample for the robustness harness.
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sync"
	"time"
)

// RateLimiter limits how often an operation may run.
type RateLimiter struct {
	mu       sync.Mutex
	interval time.Duration
	last     time.Time
}

func NewRateLimiter(interval time.Duration) *RateLimiter {
	return &RateLimiter{interval: interval}
}

func (r *RateLimiter) Allow() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	if now.Sub(r.last) < r.interval {
		return false
	}
	r.last = now
	return true
}

// Retry runs fn until it succeeds or attempts run out.
func Retry(ctx context.Context, attempts int, fn func() error) error {
	var err error
	for i := 0; i < attempts; i++ {
		err = fn()
		if err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Duration(i) * 100 * time.Millisecond):
		}
	}
	return err
}

// Handler processes an HTTP request and writes a JSON response.
type Handler struct {
	limiter *RateLimiter
	client  *http.Client
}

func NewHandler() *Handler {
	return &Handler{
		limiter: NewRateLimiter(500 * time.Millisecond),
		client:  &http.Client{Timeout: 5 * time.Second},
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !h.limiter.Allow() {
		http.Error(w, "rate limited", http.StatusTooManyRequests)
		return
	}
	switch r.Method {
	case http.MethodGet:
		h.handleGet(w, r)
	case http.MethodPost:
		h.handlePost(w, r)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (h *Handler) handleGet(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query().Get("q")
	if query == "" {
		http.Error(w, "missing query", http.StatusBadRequest)
		return
	}
	resp, err := h.client.Get("https://example.com/search?q=" + query)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	fmt.Fprintf(w, "results for %q: %d", query, resp.StatusCode)
}

func (h *Handler) handlePost(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	value := r.FormValue("value")
	if value == "" {
		http.Error(w, "empty value", http.StatusBadRequest)
		return
	}
	log.Printf("stored %q", value)
	w.WriteHeader(http.StatusCreated)
}

func main() {
	ctx := context.Background()
	err := Retry(ctx, 3, func() error {
		if time.Now().Unix()%2 == 0 {
			return errors.New("even second")
		}
		return nil
	})
	if err != nil {
		log.Fatal(err)
	}
	handler := NewHandler()
	srv := &http.Server{Addr: ":8080", Handler: handler}
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}
