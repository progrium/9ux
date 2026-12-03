// Command glenda is a small coding agent built on the Go port of pi
// (github.com/sky-valley/pi), made to run in a 9/UX Run Command window
// under h9: in a browser tab on the 9/UX website's glenda.html, or on a
// host with scripts/glenda.sh.
//
// She is a Linux program, because that is what Go builds for h9, but she
// works in the 9front system beside her: her shell is rc (the rc tool, in
// place of pi's bash), and her file tools take 9front paths (tools.go).
// What she knows about the system is prompt.md, and the documents in
// /9ux/docs and /9ux/glenda/doc, which she reads as she needs them.
//
// The model is one model, DeepSeek V4.1 Flash on Workers AI, at
// GLENDA_BASE_URL (http://10.0.2.2/v1 by default), an address the page
// answers by calling the glenda-api Worker with its own session, so there
// is no key in here. auth.go has the ways to reach a model outside a page.
//
// Usage:
//
//	glenda                 interactive REPL
//	glenda "your prompt"   run one prompt and exit
package main

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"time"

	"github.com/sky-valley/pi/agent"
	"github.com/sky-valley/pi/ai"
	"github.com/sky-valley/pi/coding"
)

// systemPrompt replaces pi's default preamble, tool guidance and docs. pi
// still adds the working directory after it, and any project context files
// (AGENTS.md and the like) it finds there.
//
//go:embed prompt.md
var systemPrompt string

const (
	defaultBaseURL = "http://10.0.2.2/v1"
	defaultModel   = "@cf/deepseek-ai/deepseek-v4.1-flash-1017"
	provider       = "worker"
)

// exit leaves after a short pause. On hyper9's web host a Go program that
// exits while one of its threads is still closing a socket on the mounted
// /net sometimes never finishes exiting (seen about half the time in
// testing, never with the pause), so the last connection gets time to close.
func exit(code int) {
	time.Sleep(200 * time.Millisecond)
	os.Exit(code)
}

func env(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}

// baseURL is the OpenAI-style API's: GLENDA_BASE_URL, or the Worker's
// when GLENDA_API names one (auth.go), or the page's.
func baseURL() string {
	if u := env("GLENDA_BASE_URL", ""); u != "" {
		return u
	}
	if api := env("GLENDA_API", ""); api != "" {
		return strings.TrimRight(api, "/") + "/v1"
	}
	return defaultBaseURL
}

func envInt(name string, def int) int {
	if n, err := strconv.Atoi(os.Getenv(name)); err == nil && n > 0 {
		return n
	}
	return def
}

// workerModel is the one model this CLI talks to. Its request shape is the
// catalog's for DeepSeek V4.1 Flash on Workers AI (openai-completions with
// the deepseek thinking format); the context window and output cap are small
// on purpose, so pi compacts the transcript before the Worker's request-size
// limit refuses it.
func workerModel() *ai.Model {
	compat, _ := json.Marshal(map[string]any{
		"supportsStore":                               false,
		"supportsStrictMode":                          true,
		"supportsLongCacheRetention":                  false,
		"requiresReasoningContentOnAssistantMessages": true,
		"thinkingFormat":                              "deepseek",
	})
	high, max := "high", "max"
	return &ai.Model{
		ID:        env("GLENDA_MODEL", defaultModel),
		Name:      "DeepSeek V4.1 Flash (Workers AI, via this page)",
		Api:       "openai-completions",
		Provider:  provider,
		BaseURL:   baseURL(),
		Reasoning: true,
		ThinkingLevelMap: ai.ThinkingLevelMap{
			"minimal": nil, "low": nil, "medium": nil, "high": &high, "max": &max,
		},
		Input:         []string{"text"},
		ContextWindow: envInt("GLENDA_CONTEXT_WINDOW", 48000),
		MaxTokens:     envInt("GLENDA_MAX_TOKENS", 4096),
		Compat:        compat,
	}
}

func main() {
	execRC()
	var system, cwd, think string
	var prompt []string
	args := os.Args[1:]
	for i := 0; i < len(args); i++ {
		next := func() string {
			if i+1 < len(args) {
				i++
				return args[i]
			}
			return ""
		}
		switch a := args[i]; a {
		case "--system":
			system = next()
		case "-C", "--cwd":
			cwd = next()
		case "--think":
			think = next()
		case "-h", "--help":
			fmt.Print("glenda - a coding agent for 9/UX (the Go port of pi, on h9)\n\n" +
				"  glenda                 interactive REPL\n" +
				"  glenda \"your prompt\"   run one prompt and exit\n\n" +
				"Flags: --system TEXT, -C DIR, --think off|high|max\n")
			return
		default:
			prompt = append(prompt, a)
		}
	}
	v, err := findView()
	if err != nil {
		fmt.Fprintf(os.Stderr, "glenda: %v\n", err)
		exit(1)
	}
	// -C takes a 9front path, as everything else she's given does.
	if cwd == "" {
		cwd, _ = os.Getwd()
	} else {
		cwd = v.local(cwd)
	}
	if system == "" {
		system = systemPrompt
	}

	// One conversation per request: the page's /net is not real TCP, so
	// there is nothing to save by keeping a connection open, and each close
	// then happens right after its response (see exit). pi's clients clone
	// this transport, so the setting carries.
	if t, ok := http.DefaultTransport.(*http.Transport); ok {
		t.DisableKeepAlives = true
	}

	a, err := newAuth()
	if err != nil {
		fmt.Fprintf(os.Stderr, "glenda: %v\n", err)
		exit(1)
	}
	model := workerModel()
	ai.RegisterModel(model)
	maxTokens := model.MaxTokens

	var tools []agent.AgentTool
	for _, name := range []string{"read", "rc", "edit", "write"} {
		if name == "rc" {
			tools = append(tools, v.rcTool(cwd))
			continue
		}
		t, err := v.fileTool(name, cwd)
		if err != nil {
			fmt.Fprintf(os.Stderr, "glenda: %v\n", err)
			exit(1)
		}
		tools = append(tools, t)
	}
	sess, err := coding.NewSession(coding.SessionOptions{
		Model: model,
		// The working directory the prompt names is the 9front one; the
		// tools have this process's.
		Cwd:           v.nineDir(cwd),
		Tools:         tools,
		SystemPrompt:  system,
		ThinkingLevel: agent.ThinkingLevel(think),
		Compaction:    coding.DefaultCompactionSettings(),
		MaxTokens:     &maxTokens,
		MaxRetries:    1,
		Headers:       a.headers,
		OnResponse:    a.onResponse,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "glenda: %v\n", err)
		exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	if len(prompt) > 0 {
		if err := a.fresh(); err != nil {
			fmt.Fprintf(os.Stderr, "glenda: %v\n", err)
			exit(1)
		}
		_, err := sess.RunPrint(ctx, os.Stdout, strings.Join(prompt, " "))
		fmt.Println()
		if err != nil {
			fmt.Fprintf(os.Stderr, "glenda: %v\n", err)
			exit(1)
		}
		exit(0)
	}
	repl(sess, model, a)
	exit(0)
}

func repl(sess *coding.Session, model *ai.Model, a *auth) {
	fmt.Printf("\033[1mglenda\033[0m · %s · in %s\n", model.ID, sess.Cwd)
	fmt.Println("Type a request. /help lists commands, Delete stops a reply, /quit leaves for rc.")
	in := bufio.NewReader(os.Stdin)
	for {
		fmt.Print("\n\033[1m> \033[0m")
		line, err := in.ReadString('\n')
		if err != nil {
			fmt.Println()
			return
		}
		line = strings.TrimSpace(line)
		switch {
		case line == "":
			continue
		case line == "/quit" || line == "/exit":
			return
		case line == "/help":
			fmt.Println("  /new      clear the transcript\n  /think L  reasoning: off, high or max\n  /copy     print the last reply\n  /quit     leave glenda for rc")
			continue
		case line == "/new":
			if err := sess.Reset(); err != nil {
				fmt.Fprintf(os.Stderr, "\033[31m%v\033[0m\n", err)
			} else {
				fmt.Println("started a new transcript")
			}
			continue
		case strings.HasPrefix(line, "/think"):
			level := strings.TrimSpace(strings.TrimPrefix(line, "/think"))
			sess.SetThinkingLevel(agent.ThinkingLevel(level))
			fmt.Printf("thinking level: %s\n", level)
			continue
		case line == "/copy":
			fmt.Println(sess.LastAssistantText())
			continue
		case strings.HasPrefix(line, "/"):
			fmt.Fprintf(os.Stderr, "unknown command %q (try /help)\n", line)
			continue
		}
		// An interrupt (Delete in a 9/UX window, Ctrl-C on a Unix terminal)
		// stops this reply and returns to the prompt.
		if err := a.fresh(); err != nil {
			fmt.Fprintf(os.Stderr, "\033[31m%v\033[0m\n", err)
			continue
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		_, err = sess.RunPrint(ctx, os.Stdout, line)
		stop()
		if err != nil {
			fmt.Fprintf(os.Stderr, "\n\033[31merror: %v\033[0m\n", err)
		}
		fmt.Println()
	}
}
