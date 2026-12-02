#!/bin/sh
# A Linux root for test/linux (Linux programs in Run Command, through h9's
# window consoles): Alpine's minirootfs at .local/linux/alpine, with the
# full-screen programs the test runs installed by apk.static, and Claude
# Code's musl build at /usr/local/bin/claude.
#
#   scripts/alpine.sh [packages...]    (default: htop btop vim nano less ncurses python3)
#
# Linux x86_64 only for now: h9 runs it with the sud engine there. Needs
# curl, tar and network access to dl-cdn.alpinelinux.org.
set -eu
top=$(cd "$(dirname "$0")/.." && pwd)
ver=3.22
rel=3.22.2
arch=$(uname -m)
mirror=https://dl-cdn.alpinelinux.org/alpine
dest="$top/.local/linux/alpine"
work="$top/.local/linux/alpine-dl"
[ $# -gt 0 ] || set -- htop btop vim nano less ncurses python3

mkdir -p "$work"
if [ ! -f "$dest/etc/alpine-release" ]; then
	tgz="$work/alpine-minirootfs-$rel-$arch.tar.gz"
	[ -f "$tgz" ] || curl -fsSL -o "$tgz" "$mirror/v$ver/releases/$arch/alpine-minirootfs-$rel-$arch.tar.gz"
	rm -rf "$dest.tmp" && mkdir -p "$dest.tmp"
	tar -xzf "$tgz" -C "$dest.tmp"
	mv "$dest.tmp" "$dest"
fi

apk="$work/sbin/apk.static"
if [ ! -x "$apk" ]; then
	v=$(curl -fsSL "$mirror/v$ver/main/$arch/APKINDEX.tar.gz" | tar -xzO APKINDEX 2>/dev/null |
		awk '/^P:apk-tools-static$/ { f = 1 } f && /^V:/ { print substr($0, 3); exit }')
	curl -fsSL "$mirror/v$ver/main/$arch/apk-tools-static-$v.apk" | tar -xz -C "$work" 2>/dev/null || true
fi
# --no-scripts: nothing runs as root on the host; the packages above
# need none of their install scripts.
"$apk" --root "$dest" --arch "$arch" --allow-untrusted --no-scripts \
	-X "$mirror/v$ver/main" -X "$mirror/v$ver/community" --update-cache add "$@"

# Claude Code: its npm package's native build for musl, the binary alone.
if [ ! -x "$dest/usr/local/bin/claude" ]; then
	case $arch in x86_64) cc=linux-x64-musl ;; aarch64) cc=linux-arm64-musl ;; *) exit 0 ;; esac
	reg=https://registry.npmjs.org/@anthropic-ai/claude-code-$cc
	v=$(curl -fsSL "$reg/latest" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
	mkdir -p "$work/claude" "$dest/usr/local/bin"
	curl -fsSL "$reg/-/claude-code-$cc-$v.tgz" | tar -xz -C "$work/claude"
	install -m 755 "$work/claude/package/claude" "$dest/usr/local/bin/claude"
fi
