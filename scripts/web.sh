#!/bin/sh
# The website's live demo (site/demo/): 9/UX in a browser tab, on h9's
# browser host (hyper9's design/0012-browser-host.md and 0120-browser-gfx.md).
#
#   scripts/web.sh [OUT]    build it into OUT (default .local/web/demo)
#
# The browser host runs 9front's 386 programs on h86, h9's own 386 CPU
# compiled to wasm, so this:
#
#  1. builds h9's browser host at H9_WEB_REV (scripts/pins.sh) into
#     .local/web/hyper9, with the release's 386 ISO unpacked into a root
#     tree there (zig build isoroot);
#  2. builds 9/UX with mk on h9 (scripts/h9.sh), natively first, for the
#     resources the build makes by running its own tools, then for 386
#     with the 386 root's /386 bound in (the amd64 root's compilers
#     cross-compile);
#  3. packs the demo's root archive, root.h9a: what h9's own demo archive
#     holds (its src/web/root.list), what web/root.list adds, and the
#     9/UX tree at /9ux (the binaries, resources and web/*.rc);
#  4. packs the Glenda demo's archives (site/glenda.html): glenda.h9a,
#     stacked over root.h9a, with glenda/ (the session's scripts, her
#     home, her documents, and glenda itself, built with Go for Linux
#     386), docs/, and the rc apps she learns from; and linux.h9a, the
#     Linux root on #L that she runs in;
#  5. copies h9's page runtime, the archives, and site/demo/ into OUT.
#
# site/progrium.html runs the same build from demo/, with a GitHub
# repository's files added at runtime.
#
# H9_WEB_SRC=/path/to/hyper9 uses that checkout as it is instead of
# cloning one. Needs Zig (scripts/zig.sh), Go, and, on Linux x86_64
# without KVM, everything scripts/h9.sh needs.
set -eu
top=$(cd "$(dirname "$0")/.." && pwd)
. "$top/scripts/pins.sh"

out=${1:-$top/.local/web/demo}
case $out in /*) ;; *) out="$PWD/$out" ;; esac
local="$top/.local/web"
mkdir -p "$local"
zig=$("$top/scripts/zig.sh" --path)
export PATH="$(dirname "$zig"):$PATH"

# 1. h9's browser host, and the 386 root.
if [ -n "${H9_WEB_SRC:-}" ]; then
	src=$H9_WEB_SRC
else
	src="$local/hyper9"
	if [ ! -d "$src/.git" ]; then
		mkdir -p "$src"
		git -C "$src" init -q
		git -C "$src" remote add origin "$H9_REPO"
	fi
	if [ "$(git -C "$src" rev-parse -q --verify HEAD || true)" != "$H9_WEB_REV" ]; then
		git -C "$src" fetch -q --depth 1 origin "$H9_WEB_REV"
		git -C "$src" checkout -q "$H9_WEB_REV"
	fi
fi
root386="$src/.local/9front/root386"
(
	cd "$src"
	. scripts/env.sh
	if [ ! -x "$root386/386/bin/rc" ]; then
		scripts/fetch.sh iso386 >/dev/null
		. scripts/pins.sh
		zig build isoroot -- ".local/9front/9front-$NINEFRONT_RELEASE.386.iso" "$root386"
	fi
	# The pinned wasm-opt (binaryen, from npm), which the web build runs
	# on h9.wasm; it's not on a CI runner's PATH.
	scripts/fetch.sh binaryen >/dev/null
	# No root archive from h9 (no such -Dweb-root): step 3 packs its own.
	zig build web -Doptimize=ReleaseSafe -Dweb-root=/nonexistent
) >&2

# 2. 9/UX, natively and then for 386. The 386 pass makes only each
# component's programs: mk's default targets would also run the 386
# rescomp to remake sample.rsrc, which the native pass already made.
"$top/scripts/h9.sh" --rc 'mk' >&2
# h9 shows a shared host path at /mnt/term/PATH, unless it's in the cwd.
case $root386 in
"$top"/*) g386="/mnt/term/cwd/${root386#"$top"/}/386" ;;
*) g386="/mnt/term$root386/386" ;;
esac
"$top/scripts/h9.sh" --readable "$root386/386" --rc "
	bind $g386 /386
	objtype=386
	@{ cd libux && mk } || exit 1
	for(d in rio uxd uxmeta clipd apps/sample apps/runcmd uxkit) @{ cd \$d && mk 8.out } || exit 1
	@{ cd resfs && mk 8.resfs } || exit 1
	@{ cd desktop && mk 8.desktop } || exit 1
" >&2

# 3. The archive: a tree of hard links to the 386 root, with /9ux added.
stage="$local/stage"
rm -rf "$stage"
cp -al "$root386" "$stage" 2>/dev/null || cp -a "$root386" "$stage"
ux="$stage/9ux"
mkdir -p "$ux"
cp_tree() { # cp_tree PATH...: from the checkout into /9ux, keeping paths
	for p in "$@"; do
		mkdir -p "$ux/$(dirname "$p")"
		cp -R "$top/$p" "$ux/$p"
	done
}
cp_tree rio/8.out uxd/8.out uxmeta/8.out clipd/8.out resfs/8.resfs \
	desktop/8.desktop apps/sample/8.out apps/sample/sample.rsrc \
	apps/runcmd/8.out apps/runcmd/runcmd.rsrc uxkit/8.out \
	assets/gen/system.rsrc assets/gen/patterns web/boot.rc web/session.rc \
	web/desktop.rc web/sample.rc web/home web/apps
list="$local/root.list"
{
	cat "$src/src/web/root.list"
	cat "$top/web/root.list"
	echo 9ux
} >"$list"
"$zig" run -OReleaseSafe "$src/tools/webroot.zig" -- "$stage" "$list" "$local/root.h9a" >&2

# 4. The Glenda demo's archives. glenda.h9a holds /9ux paths only, so
# stacked on / it adds to the tree root.h9a has there.
gstage="$local/glenda-stage"
rm -rf "$gstage"
ux="$gstage/9ux"
mkdir -p "$ux/glenda/bin"
cp_tree glenda/boot.rc glenda/start.rc glenda/apps glenda/home glenda/doc \
	glenda/prompt.md docs test/uxkit libux/test/sample.rc
(cd "$top/glenda" && CGO_ENABLED=0 GOOS=linux GOARCH=386 go build -trimpath -ldflags=-s -o "$ux/glenda/bin/glenda" .) >&2
echo 9ux >"$local/glenda.list"
"$zig" run -OReleaseSafe "$src/tools/webroot.zig" -- "$gstage" "$local/glenda.list" "$local/glenda.h9a" >&2
# The Linux root: glenda is static, so the directories the Linux view
# binds over and a passwd file are all it needs.
lstage="$local/linux-stage"
rm -rf "$lstage"
mkdir -p "$lstage/etc"
printf 'root:x:0:0:root:/root:/bin/sh\nglenda:x:1000:1000:glenda:/9/usr/glenda:/bin/sh\n' >"$lstage/etc/passwd"
printf 'root:x:0:\nglenda:x:1000:\n' >"$lstage/etc/group"
{
	for d in 9 bin dev proc sys tmp root mnt/term/cwd; do echo "$d/"; done
	echo etc
} >"$local/linux.list"
"$zig" run -OReleaseSafe "$src/tools/webroot.zig" -- "$lstage" "$local/linux.list" "$local/linux.h9a" >&2

# 5. The site's demo directory.
rm -rf "$out"
mkdir -p "$out"
w="$src/zig-out/web"
cp "$w/h9-web.js" "$w/statictree.js" "$w/worker.js" "$w/executor.js" "$w/wasi-mem.js" "$w/h9.wasm" "$out/"
cp "$src/LICENSE" "$out/LICENSE.h9"
cp "$src/third_party/drawterm/LICENSE" "$out/LICENSE.drawterm"
cp "$local/root.h9a" "$local/glenda.h9a" "$local/linux.h9a" "$out/"
cp -R "$top/site/demo/." "$out/"
ls -l "$out" >&2
