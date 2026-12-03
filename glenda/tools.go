package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/sky-valley/pi/agent"
	"github.com/sky-valley/pi/ai"
	"github.com/sky-valley/pi/coding"
)

// Glenda is a Linux program, but she works in 9front: her shell is rc and
// every path she reads, writes or names is a 9front path. Under h9 a Linux
// program sees the 9front root at /9, so the file tools add that prefix to
// an absolute path, and rc runs in the 9front view, where it isn't needed.
// On a host with no /9 (plan9port's rc on a Unix box, for working on Glenda
// herself) nine is "" and paths are left alone.

// view is where the 9front root is in this process's view, and where rc is.
type view struct {
	nine string // "/9" under h9, "" when paths are the host's own
	rc   string // the rc binary, as this process execs it
}

func findView() (view, error) {
	v := view{nine: os.Getenv("GLENDA_NINE"), rc: os.Getenv("GLENDA_RC")}
	if v.nine == "" {
		if fi, err := os.Stat("/9/bin/rc"); err == nil && !fi.IsDir() {
			v.nine = "/9"
		}
	}
	if v.nine == "none" {
		v.nine = ""
	}
	if v.rc == "" {
		if v.nine != "" {
			v.rc = v.nine + "/bin/rc"
		} else if p, err := exec.LookPath("rc"); err == nil {
			v.rc = p
		} else {
			return v, fmt.Errorf("no rc: not under h9 (no /9/bin/rc) and none on PATH; set GLENDA_RC")
		}
	}
	return v, nil
}

// local turns a 9front path into this process's: /usr/glenda/x is
// /9/usr/glenda/x. A path already under /9 and a relative one are left
// as they are.
func (v view) local(p string) string {
	if v.nine == "" || !path.IsAbs(p) || p == v.nine || strings.HasPrefix(p, v.nine+"/") {
		return p
	}
	return v.nine + path.Clean(p)
}

// nineDir is a directory of this process's as rc sees it: /9/usr/glenda is
// /usr/glenda.
func (v view) nineDir(p string) string {
	if v.nine == "" {
		return p
	}
	if p == v.nine {
		return "/"
	}
	if strings.HasPrefix(p, v.nine+"/") {
		return strings.TrimPrefix(p, v.nine)
	}
	return p
}

// fileTool wraps one of pi's file tools so that its path arguments are
// 9front paths.
func (v view) fileTool(name, cwd string) (agent.AgentTool, error) {
	t, err := coding.CreateTool(name, cwd)
	if err != nil {
		return t, err
	}
	prep := t.PrepareArguments
	t.PrepareArguments = func(raw map[string]any) map[string]any {
		if prep != nil {
			raw = prep(raw)
		}
		out := make(map[string]any, len(raw))
		for k, val := range raw {
			if s, ok := val.(string); ok && (k == "path" || k == "file_path") {
				val = v.local(s)
			}
			out[k] = val
		}
		return out
	}
	return t, nil
}

const rcDescription = `Run rc, the Plan 9 shell, in the 9front system, starting in your working directory. ` +
	`Takes one rc script (several lines are fine) and returns its standard output and error. ` +
	`rc is not sh: no double quotes or backslash escapes ('it''s' quotes a quote), ` +
	"command substitution is `{cmd}, variables are lists, if not is the else, ~ compares strings, " +
	`and a word containing = must be quoted. Each call is a new rc; cd and variables don't carry over. ` +
	`Output is truncated to the last %d lines or %dKB; the full output is saved to a file. ` +
	`Give a timeout in seconds for anything that may not end, such as reading an events file.`

// rcTool is pi's shell tool, running rc: pi's output handling, truncation
// and timeout, with the command given to rc -c in the 9front view.
func (v view) rcTool(cwd string) agent.AgentTool {
	off := false
	shell := v.rc
	var hook coding.BashSpawnHook
	if v.nine != "" {
		// Under h9, the shell is this program, which execs rc (execRC).
		if self, err := os.Executable(); err == nil {
			// Started by a 9front program, she may have a 9front path.
			if _, err := os.Stat(self); err != nil {
				self = v.local(self)
			}
			shell = self
			hook = func(c coding.BashSpawnContext) coding.BashSpawnContext {
				c.Env = append(c.Env, execRCEnv+"="+v.rc)
				return c
			}
		}
	}
	t := coding.CreateBashTool(cwd, &coding.BashToolOptions{
		ShellPath:                shell,
		SpawnHook:                hook,
		CommandPrefix:            v.rcPrefix(cwd),
		ExposeSessionEnvironment: &off,
	})
	if v.nine != "" {
		t.Execute = v.killable(t.Execute)
	}
	t.Name = "rc"
	t.Label = "rc"
	t.Description = fmt.Sprintf(rcDescription, coding.DefaultMaxLines, coding.DefaultMaxBytes/1024)
	t.Parameters = ai.Object(
		ai.Prop("command", ai.String("The rc script to run")),
		ai.Opt("timeout", ai.Number("Timeout in seconds (optional; none by default)")),
	)
	return t
}

// rcPrefix is the line before every command: each call starts in the
// working directory, as rc sees it. Under h9, rc also gets 9front's
// $path and $home, which a Linux program's environment doesn't carry.
func (v view) rcPrefix(cwd string) string {
	p := "cd " + rcQuote(v.nineDir(cwd))
	if v.nine != "" {
		p += "; path=(. /bin); home=" + rcQuote(nineHome(v, cwd))
	}
	return p
}

// execRCEnv names rc for a copy of this program that is to become rc.
//
// A Linux program that starts a 9front one under h9 (at d61daaf) stays
// stopped in its vfork until the 9front program exits, so Go's os/exec,
// which uses vfork, would freeze Glenda for the whole command: no output
// as it comes, no timeout, and no interrupt. A Linux program it starts is
// let go as usual. So the rc tool starts a copy of Glenda, which lets her
// go when it execs, and that copy execs rc in its place, keeping its pid.
const execRCEnv = "GLENDA_EXEC_RC"

// execRC becomes rc, when this process is the rc tool's copy (above).
func execRC() {
	rc := os.Getenv(execRCEnv)
	if rc == "" || len(os.Args) < 2 || os.Args[1] != "-c" {
		return
	}
	os.Unsetenv(execRCEnv)
	err := syscall.Exec(rc, append([]string{"rc"}, os.Args[1:]...), os.Environ())
	fmt.Fprintf(os.Stderr, "glenda: exec %s: %v\n", rc, err)
	os.Exit(1)
}

// killable makes the rc tool's timeout and interrupt work under h9, where
// pi's way, a signal to the command's process group, doesn't reach a
// 9front program (nor does a note to its note group: h9 at d61daaf gives
// rc -c 'rfork n' no group of its own, so it would reach Glenda too).
// Each command writes its rc's pid to a file first; to stop it, Glenda
// posts kill to that rc and every 9front process under it.
func (v view) killable(exec func(context.Context, string, map[string]any, agent.ToolUpdateFunc) (agent.AgentToolResult, error)) func(context.Context, string, map[string]any, agent.ToolUpdateFunc) (agent.AgentToolResult, error) {
	var n atomic.Int64
	return func(ctx context.Context, id string, params map[string]any, onUpdate agent.ToolUpdateFunc) (agent.AgentToolResult, error) {
		pidfile := fmt.Sprintf("/tmp/glenda/rc.%d.%d", os.Getpid(), n.Add(1))
		os.MkdirAll(v.local("/tmp/glenda"), 0o777)
		defer os.Remove(v.local(pidfile))
		p := make(map[string]any, len(params))
		for k, val := range params {
			p[k] = val
		}
		cmd, _ := params["command"].(string)
		p["command"] = "echo $pid >" + pidfile + "\n" + cmd
		var timeout time.Duration
		if s, ok := params["timeout"].(float64); ok && s > 0 {
			timeout = time.Duration(s * float64(time.Second))
			delete(p, "timeout")
		}

		done := make(chan struct{})
		var timedOut atomic.Bool
		go func() {
			var tc <-chan time.Time
			if timeout > 0 {
				t := time.NewTimer(timeout)
				defer t.Stop()
				tc = t.C
			}
			select {
			case <-done:
				return
			case <-ctx.Done():
			case <-tc:
				timedOut.Store(true)
			}
			v.killTree(pidfile)
		}()
		res, err := exec(ctx, id, p, onUpdate)
		close(done)
		if timedOut.Load() {
			out := strings.TrimSpace(resultText(res))
			if err != nil {
				out = strings.TrimSpace(err.Error())
			}
			msg := fmt.Sprintf("Command timed out after %s seconds", strconv.FormatFloat(timeout.Seconds(), 'g', -1, 64))
			if out != "" {
				msg = out + "\n\n" + msg
			}
			return agent.AgentToolResult{}, errors.New(msg)
		}
		return res, err
	}
}

// resultText is a tool result's text.
func resultText(r agent.AgentToolResult) string {
	var b strings.Builder
	for _, c := range r.Content {
		switch t := c.(type) {
		case ai.TextContent:
			b.WriteString(t.Text)
		case *ai.TextContent:
			b.WriteString(t.Text)
		}
	}
	return b.String()
}

// killTree posts kill to the rc whose pid is in pidfile, and to every
// process under it, the deepest first.
func (v view) killTree(pidfile string) {
	b, err := os.ReadFile(v.local(pidfile))
	if err != nil {
		return
	}
	root := strings.TrimSpace(string(b))
	kids := map[string][]string{}
	ms, _ := filepath.Glob(v.local("/proc/*/ppid"))
	for _, m := range ms {
		pp, err := os.ReadFile(m)
		if err != nil {
			continue
		}
		parent := strings.TrimSpace(string(pp))
		kids[parent] = append(kids[parent], filepath.Base(filepath.Dir(m)))
	}
	tree := []string{root}
	for i := 0; i < len(tree) && len(tree) < 1000; i++ {
		tree = append(tree, kids[tree[i]]...)
	}
	for i := len(tree) - 1; i >= 0; i-- {
		os.WriteFile(v.local("/proc/"+tree[i]+"/note"), []byte("kill"), 0)
	}
}

// nineHome is $home for rc: /usr/$user, or the working directory.
func nineHome(v view, cwd string) string {
	if u := os.Getenv("user"); u != "" {
		return "/usr/" + u
	}
	return v.nineDir(cwd)
}

// rcQuote quotes a word for rc.
func rcQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}
