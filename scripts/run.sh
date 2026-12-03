#!/bin/sh
# Run 9/UX in a host window, as the website's live demo does:
#
#   scripts/run.sh [-d] [-s] [-p dir] [h9 flags...]
#
# Builds the tree with mk (quick when nothing changed), then starts a
# session in an h9 window: the checkout is bound at /9ux and web/boot.rc
# starts the plumber, uxd and uxmeta, then the rio fork in 9/UX mode,
# Desktop with the home and Applications volumes, and the home folder.
# Like the web demo, everything runs on in-memory overlays
# (--write=ephemeral): files made or moved in Desktop are gone when the
# window closes, and the checkout isn't changed.
#
# -d and -s are boot.rc's: -d prints what's running to this terminal,
# -s leaves the home folder closed. Other arguments go to h9 before
# --gfx, such as --gfx-scale 2 on macOS.
#
# -p dir keeps the home folder: the host folder dir (made if it's
# missing, and filled from web/home when it's empty) is the session's
# home, shared read-write with --writable, and the rest of the root is
# h9's default overlay rather than --write=ephemeral. Desktop's layout
# and preferences are still in memory. The Raspberry Pi kiosk
# (scripts/pi.sh, docs/pi.md) runs this.
#
# Uses scripts/h9.sh, so $H9 and $H9ROOT pick your own h9 and root.
# On Linux, h9 must be built with -Dgfx=x11 (docs/development.md).
set -eu
top=$(cd "$(dirname "$0")/.." && pwd)
cd "$top"

flags=
home=
while [ $# -gt 0 ]; do
	case $1 in
	-d | -s) flags="$flags $1"; shift ;;
	-p)
		[ $# -ge 2 ] || { echo "run.sh: -p needs a folder" >&2; exit 2; }
		mkdir -p "$2"
		home=$(cd "$2" && pwd)
		shift 2 ;;
	*) break ;;
	esac
done

write=--write=ephemeral
if [ -n "$home" ]; then
	case $home in
	*[!A-Za-z0-9._/-]*) echo "run.sh: -p: use a folder path without spaces or quotes" >&2; exit 2 ;;
	esac
	write="--write=overlay --writable $home"
	flags="$flags -h /mnt/term$home"
fi

scripts/h9.sh --rc 'mk' >&2
exec scripts/h9.sh "$@" $write --gfx \
	--rc "mkdir -p /9ux && bind /mnt/term/cwd /9ux && rc /9ux/web/boot.rc$flags"
