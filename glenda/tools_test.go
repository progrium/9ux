package main

import "testing"

func TestLocal(t *testing.T) {
	v := view{nine: "/9"}
	for in, want := range map[string]string{
		"/usr/glenda/x":   "/9/usr/glenda/x",
		"/9/usr/glenda/x": "/9/usr/glenda/x",
		"/9":              "/9",
		"/":               "/9/",
		"/90/x":           "/9/90/x",
		"rel/x":           "rel/x",
		"/usr/../tmp":     "/9/tmp",
	} {
		if got := v.local(in); got != want {
			t.Errorf("local(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{"/9/usr/glenda": "/usr/glenda", "/9": "/", "/tmp": "/tmp"} {
		if got := v.nineDir(in); got != want {
			t.Errorf("nineDir(%q) = %q, want %q", in, got, want)
		}
	}
	if got := (view{}).local("/usr/x"); got != "/usr/x" {
		t.Errorf("no nine: local = %q", got)
	}
}
