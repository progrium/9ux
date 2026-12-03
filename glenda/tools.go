package main

import (
	"fmt"
	"os"
	"os/exec"
	"path"
	"strings"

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
	t := coding.CreateBashTool(cwd, &coding.BashToolOptions{
		ShellPath:                v.rc,
		CommandPrefix:            v.rcPrefix(cwd),
		ExposeSessionEnvironment: &off,
	})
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
