package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/sky-valley/pi/ai"
)

// How Glenda's requests are authorized. In the browser there is nothing to
// do: the page answers 10.0.2.2 and adds its own session token, so the
// Authorization header here is a placeholder it drops. Outside the browser
// (scripts/glenda.sh, on h9 natively) there are two ways to reach a model:
//
//   - GLENDA_API_KEY: a key for an OpenAI-compatible endpoint at
//     GLENDA_BASE_URL, sent as a bearer token.
//   - GLENDA_API: the glenda-api Worker (glenda/worker), which Glenda then
//     uses as the page does: she asks /api/session for a token, sends it
//     with each request, and asks again when it runs out. The Worker only
//     answers pages it lists, so the requests carry GLENDA_ORIGIN, one of
//     its ALLOWED_ORIGINS. A Worker with Turnstile on can't be used this
//     way; `npm run dev:mock` in glenda/worker runs one without it.

type auth struct {
	headers ai.ProviderHeaders
	session *session // nil when there is no session to renew
}

func newAuth() (*auth, error) {
	bearer := "Bearer page-session"
	a := &auth{headers: ai.ProviderHeaders{"Authorization": &bearer}}
	if key := env("GLENDA_API_KEY", ""); key != "" {
		bearer = "Bearer " + key
		return a, nil
	}
	api := strings.TrimRight(env("GLENDA_API", ""), "/")
	if api == "" {
		return a, nil
	}
	origin := env("GLENDA_ORIGIN", "https://progrium.github.io")
	a.headers["Origin"] = &origin
	a.session = &session{api: api, origin: origin, bearer: &bearer}
	return a, a.session.renew()
}

// session is a glenda-api session token, held in the bearer string the
// provider headers point at.
type session struct {
	api, origin string
	mu          sync.Mutex
	bearer      *string
	expires     time.Time
}

func (s *session) renew() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	req, err := http.NewRequest("POST", s.api+"/api/session", bytes.NewReader([]byte("{}")))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", s.origin)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("glenda-api session: %w", err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	var r struct {
		Token     string `json:"token"`
		ExpiresIn int    `json:"expiresIn"`
		Error     struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(body, &r)
	if res.StatusCode != 200 || r.Token == "" {
		msg := r.Error.Message
		if msg == "" {
			msg = strings.TrimSpace(string(body))
		}
		return fmt.Errorf("glenda-api session (%s): %s", res.Status, msg)
	}
	*s.bearer = "Bearer " + r.Token
	s.expires = time.Now().Add(time.Duration(r.ExpiresIn)*time.Second - time.Minute)
	return nil
}

// fresh renews the session before a prompt if it has run out, or is about
// to, or the Worker refused it.
func (a *auth) fresh() error {
	s := a.session
	if s == nil {
		return nil
	}
	s.mu.Lock()
	ok := time.Now().Before(s.expires)
	s.mu.Unlock()
	if ok {
		return nil
	}
	return s.renew()
}

// onResponse notes a refused session, so the next prompt gets a new one.
func (a *auth) onResponse(res ai.ProviderResponse, _ *ai.Model) error {
	if s := a.session; s != nil && res.Status == http.StatusUnauthorized {
		s.mu.Lock()
		s.expires = time.Time{}
		s.mu.Unlock()
	}
	return nil
}
