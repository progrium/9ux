#!/bin/sh
# 9/UX on a Raspberry Pi 5 or Pi 500, on Raspberry Pi OS (docs/pi.md).
#
# 9front doesn't boot on the Pi 5 family yet (no BCM2712 or RP1 support
# in its bcm64 kernel), so this runs 9front's own arm64 binaries under h9
# on Raspberry Pi OS Lite, with KVM, in an X session that has nothing
# else in it: the Pi boots straight into the 9/UX desktop.
#
#   scripts/pi.sh check     what's missing, changing nothing
#   scripts/pi.sh setup     packages, 4 KiB pages, KVM, then h9, the 9front
#                           root and the 9/UX tree (sudo for the first part)
#   scripts/pi.sh kiosk     log in on tty1 and start 9/UX at boot
#   scripts/pi.sh unkiosk   undo kiosk
#   scripts/pi.sh session   what the kiosk's X session runs; also works from
#                           a desktop session, as a window
#
# The home folder is $NINEUX_HOME (~/9ux-home by default) and lasts
# across sessions: scripts/run.sh -p.
set -eu
top=$(cd "$(dirname "$0")/.." && pwd)
cd "$top"

home9=${NINEUX_HOME:-$HOME/9ux-home}
config=/boot/firmware/config.txt
[ -e $config ] || config=/boot/config.txt
mark='# 9ux (scripts/pi.sh)'
pkgs='git curl ca-certificates xz-utils qemu-system-arm qemu-utils libx11-dev libxt-dev
	xserver-xorg xinit x11-xserver-utils matchbox-window-manager'

say() { echo "pi.sh: $*" >&2; }
die() { say "$*"; exit 1; }

model() { tr -d '\0' </proc/device-tree/model 2>/dev/null || echo unknown; }

# Raspberry Pi OS boots kernel_2712.img on the Pi 5 family, which uses
# 16 KiB pages. h9's KVM engine maps guest memory in 4 KiB pages, so ask
# for kernel8.img (the same kernel built for 4 KiB pages) instead.
pagesize_ok() { [ "$(getconf PAGESIZE)" = 4096 ]; }

check() {
	bad=0
	say "model: $(model)"
	[ "$(uname -m)" = aarch64 ] || { say "not a 64-bit Arm system: $(uname -m)"; bad=1; }
	if pagesize_ok; then say 'pages: 4 KiB'
	else say "pages: $(getconf PAGESIZE) bytes; setup adds kernel=kernel8.img to $config (then reboot)"; bad=1; fi
	if [ -e /dev/kvm ]; then
		if [ -r /dev/kvm ] && [ -w /dev/kvm ]; then say 'kvm: usable'
		else say 'kvm: /dev/kvm is there, but you need to be in the kvm group (setup adds you; log in again)'; bad=1; fi
	else say 'kvm: no /dev/kvm in this kernel'; bad=1; fi
	missing=
	for p in $pkgs; do
		dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'ok installed' || missing="$missing $p"
	done
	if [ -n "$missing" ]; then say "packages missing:$missing"; bad=1; else say 'packages: all there'; fi
	if [ -x .local/hyper9/zig-out/bin/h9 ]; then say 'h9: built'; else say 'h9: not built yet'; bad=1; fi
	return $bad
}

setup() {
	[ "$(uname -m)" = aarch64 ] || die "needs 64-bit Raspberry Pi OS (uname -m says $(uname -m))"
	case $(model) in
	*'Raspberry Pi 5'* | *'Raspberry Pi 500'* | *'Compute Module 5'*) ;;
	*) say "not a Pi 5 family board ($(model)); carrying on, untested" ;;
	esac

	say 'installing packages'
	sudo apt-get update
	# shellcheck disable=SC2086
	sudo apt-get install -y $pkgs

	if ! pagesize_ok; then
		if ! grep -q "^kernel=kernel8.img" $config; then
			say "adding kernel=kernel8.img to $config (a copy is in $config.9ux-bak)"
			sudo cp $config $config.9ux-bak
			printf '\n%s\n[all]\nkernel=kernel8.img\n' "$mark" | sudo tee -a $config >/dev/null
		fi
		reboot=1
	fi

	if ! id -nG | tr ' ' '\n' | grep -qx kvm; then
		say "adding $USER to the kvm group"
		sudo usermod -aG kvm "$USER"
		reboot=1
	fi

	if [ "${reboot:-0}" = 1 ]; then
		say 'reboot, then run scripts/pi.sh setup again to build h9 and the 9front root'
		exit 0
	fi
	[ -w /dev/kvm ] || die 'no usable /dev/kvm after reboot; see docs/pi.md, "KVM"'

	# h9 with its X11 window, its 9front root (zig build mkroot boots the
	# release's arm64 image in QEMU, with KVM, to copy the tree out), then
	# the 9/UX tree with 9front's own mk.
	say 'building h9 and the 9front root (the first time takes a while)'
	H9_BUILD_FLAGS=${H9_BUILD_FLAGS:--Dgfx=x11} scripts/h9.sh --setup
	scripts/h9.sh --rc 'mk'
	mkdir -p "$home9"
	say "done; try scripts/pi.sh session from a desktop, or scripts/pi.sh kiosk"
}

xinitrc=$HOME/.xinitrc
profile=$HOME/.bash_profile

kiosk() {
	[ -x .local/hyper9/zig-out/bin/h9 ] || die 'run scripts/pi.sh setup first'
	if [ -e "$xinitrc" ] && ! grep -q "$mark" "$xinitrc"; then
		say "keeping your $xinitrc as $xinitrc.9ux-bak"
		mv "$xinitrc" "$xinitrc.9ux-bak"
	fi
	cat >"$xinitrc" <<EOF
#!/bin/sh
$mark
exec "$top/scripts/pi.sh" session
EOF
	if ! grep -q "$mark" "$profile" 2>/dev/null; then
		# A new .bash_profile stops bash reading .profile, so read it here.
		[ -e "$profile" ] || echo '[ -f "$HOME/.profile" ] && . "$HOME/.profile"' >"$profile"
		cat >>"$profile" <<EOF

$mark: start 9/UX on tty1; other consoles (ctl-alt-F2) stay a shell
if [ -z "\${DISPLAY:-}" ] && [ "\$(tty)" = /dev/tty1 ]; then
	startx 2>"\$HOME/.9ux-x.log"
fi
EOF
	fi
	# Console autologin, as raspi-config's System Options > Boot does.
	if command -v raspi-config >/dev/null; then
		sudo raspi-config nonint do_boot_behaviour B2
	else
		say 'no raspi-config: turn on console autologin for this user yourself'
	fi
	say 'reboot to start 9/UX; quitting rio ends the session; ctl-alt-F2 is a shell'
}

unkiosk() {
	if [ -e "$xinitrc" ] && grep -q "$mark" "$xinitrc"; then
		rm "$xinitrc"
		[ -e "$xinitrc.9ux-bak" ] && mv "$xinitrc.9ux-bak" "$xinitrc"
	fi
	if [ -e "$profile" ] && grep -q "$mark" "$profile"; then
		# The block is the mark line and the three after it.
		sed -i "\\|^$mark: start|,+3d" "$profile"
	fi
	command -v raspi-config >/dev/null && sudo raspi-config nonint do_boot_behaviour B1
	say 'kiosk off: console login at boot'
}

session() {
	# In the kiosk's own X server: no screen blanking, and a window
	# manager that gives h9's window the whole screen with no title bar.
	# From a desktop (DISPLAY set by someone else), just the window.
	if [ "${1:-}" != window ] && ! pgrep -u "$USER" -x 'labwc|wayfire|lxsession|openbox' >/dev/null; then
		xset s off -dpms s noblank 2>/dev/null || true
		matchbox-window-manager -use_titlebar no &
	fi
	exec scripts/run.sh -p "$home9"
}

case ${1:-} in
check) check ;;
setup) setup ;;
kiosk) kiosk ;;
unkiosk) unkiosk ;;
session) shift; session "$@" ;;
*) sed -n '2,/^set -eu/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 2 ;;
esac
