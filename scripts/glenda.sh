#!/bin/sh
# Glenda, the coding agent of the website's glenda.html, on a host: the
# same session (glenda/boot.rc) in an h9 window, with the checkout bound
# at /9ux, as scripts/run.sh runs the plain demo.
#
#   scripts/glenda.sh [-d] [-s] [--mock] [--cli] [h9 flags...]
#
# Builds 9/UX with mk and glenda with Go (for this host, into
# glenda/bin/glenda, which is /9ux/glenda/bin/glenda in the session),
# and a small Linux root for it on #L. Then it runs the desktop with
# Glenda in a Run Command window. Everything runs on in-memory overlays
# (--write=ephemeral), so the checkout isn't changed; edit glenda's
# documents and prompt here, and run again.
#
# Glenda needs a model, given in the environment:
#
#   --mock                   the mock model (glenda/worker/mock-server.mjs,
#                            on Node): canned replies, and a tool call for
#                            a message with mock-tool, mock-desktop or
#                            mock-run: COMMAND in it
#   GLENDA_API=URL           the glenda-api Worker, used as the page does;
#                            requests carry GLENDA_ORIGIN (default
#                            https://progrium.github.io), which the
#                            Worker must list, and Turnstile must be off
#   GLENDA_BASE_URL=URL and GLENDA_API_KEY=KEY
#                            any OpenAI-compatible chat completions API,
#                            with GLENDA_MODEL naming the model
#
# --cli runs glenda alone in this terminal instead, in /usr/glenda, with
# no desktop: quicker when the work is on Glenda herself. -d and -s are
# boot.rc's. Other arguments go to h9, such as --gfx-scale 2 on macOS.
# On Linux, h9 must be built with -Dgfx=x11 (docs/development.md).
set -eu
top=$(cd "$(dirname "$0")/.." && pwd)
cd "$top"

flags=
mock=0
cli=0
while [ $# -gt 0 ]; do
	case $1 in
	-d | -s) flags="$flags $1"; shift ;;
	--mock) mock=1; shift ;;
	--cli) cli=1; shift ;;
	*) break ;;
	esac
done

# glenda, for this host.
case $(uname -m) in
x86_64 | amd64) goarch=amd64 ;;
aarch64 | arm64) goarch=arm64 ;;
*) echo "glenda.sh: no Go build for $(uname -m)" >&2; exit 1 ;;
esac
(cd glenda && CGO_ENABLED=0 GOOS=linux GOARCH=$goarch go build -o bin/glenda .) >&2

# The Linux root: glenda is static, so it needs only the directories the
# Linux view binds over, and a passwd file.
linux="$top/.local/glenda/linux"
mkdir -p "$linux/etc"
for d in 9 bin dev proc sys tmp root mnt/term/cwd; do mkdir -p "$linux/$d"; done
[ -f "$linux/etc/passwd" ] || printf 'root:x:0:0:root:/root:/bin/sh\nglenda:x:1000:1000:glenda:/9/usr/glenda:/bin/sh\n' >"$linux/etc/passwd"
[ -f "$linux/etc/group" ] || printf 'root:x:0:\nglenda:x:1000:\n' >"$linux/etc/group"

# The model.
if [ $mock = 1 ]; then
	port=${GLENDA_MOCK_PORT:-8787}
	node glenda/worker/mock-server.mjs "$port" >"$top/.local/glenda/mock.log" 2>&1 &
	mockpid=$!
	trap 'kill $mockpid 2>/dev/null' EXIT INT TERM
	GLENDA_API=http://127.0.0.1:$port
fi
rcq() { printf "'%s'" "$(printf %s "$1" | sed "s/'/''/g")"; }
vars=
for v in GLENDA_API GLENDA_ORIGIN GLENDA_BASE_URL GLENDA_API_KEY GLENDA_MODEL GLENDA_CONTEXT_WINDOW GLENDA_MAX_TOKENS; do
	eval "val=\${$v:-}"
	[ -n "$val" ] && vars="$vars $v=$(rcq "$val")"
done
if [ -z "$vars" ]; then
	echo "glenda.sh: no model: use --mock, or set GLENDA_API, or GLENDA_BASE_URL and GLENDA_API_KEY" >&2
	exit 1
fi
bind="mkdir -p /9ux && bind /mnt/term/cwd /9ux"

if [ $cli = 1 ]; then
	scripts/h9.sh "$@" --write=ephemeral --dir "$linux:#L" \
		--rc "$bind && user=glenda && bind -c /9ux/glenda/home /usr/glenda && cd /usr/glenda &&$vars /9ux/glenda/bin/glenda"
	exit
fi
scripts/h9.sh --rc 'mk' >&2
scripts/h9.sh "$@" --write=ephemeral --dir "$linux:#L" --gfx \
	--rc "$bind &&$vars rc /9ux/glenda/boot.rc$flags"
