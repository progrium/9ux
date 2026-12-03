# 9/UX on a Raspberry Pi 500

The goal is a Pi 500 that boots straight into the 9/UX desktop. 9front
can't boot the Pi 5 family yet, so for now the Pi runs Raspberry Pi OS
Lite underneath and h9 runs 9front's own arm64 binaries, with KVM, in an
X session that has nothing else in it. Everything you see and use is
9front's rio (the 9/UX fork), Desktop and the libux apps; Linux supplies
the kernel, drivers and display.

`scripts/pi.sh` does the setup. It should work the same on a Pi 5 or a
CM5, but nobody has run it on hardware yet: see [Status](#status).

## Why not native 9front

9front 11952 (July 2026), the release 9/UX pins, has Raspberry Pi
kernels for the Pi 1 to 4 only. Its `pi3` image has `9pi3` and `9pi4`
and the BCM2711 device tree, and `sys/src/9/bcm64` has no BCM2712 or RP1
code. In February 2025, on 9fans, Jacob Moody said 9front "does not run
on the rpi5 and there hasn't been anyone interested so far in doing the
port work", and there's no newer work we know of.

A port would need, in roughly the order a Pi 500 needs them:

| Part | What 9front has to start from |
|---|---|
| Firmware load, BCM2712 memory map, Cortex-A76 cores | `bcm64` (Pi 4); the A76 is ARMv8.2 |
| GIC-400 and the generic timer | `bcm64/gic.c`, `clock.c` (same IP as the Pi 4) |
| PL011 debug UART (the 3-pin JST port) | `uartpl011`, at a new address |
| SD card (BCM2712's own SDHCI) | `bcm64/sdhc.c` (Pi 4 emmc2) |
| Framebuffer through the firmware mailbox | `bcm/screen.c`, `vcore.c` |
| PCIe root complex, with RP1 behind it | `bcm64/pcibcm.c` (Pi 4's brcmstb PCIe, for the VL805) |
| RP1: its BARs and its interrupt routing (MSI-X into the PCIe MSI controller) | nothing; new |
| USB, which is the **Pi 500's keyboard**: RP1's two DWC3 controllers in xHCI mode | `usbxhcipci` (generic xHCI) |
| Ethernet: RP1's Cadence GEM | `zynq/etherzynq.c` drives a Cadence GEM |
| Wi-Fi (CYW43455 on SDIO) | `ether4330` |

The keyboard is the hard part: it's on USB, and USB is behind PCIe and
RP1, so nothing typed reaches the kernel until the PCIe, RP1 and xHCI
work is all done. Bringing it up needs the hardware and a serial console
(the Raspberry Pi Debug Probe on the JST UART port), so it's a project
of its own. When a native kernel exists, 9/UX installs onto it the way
it installs onto any 9front system.

## What you need

- A Raspberry Pi 500 (or Pi 5 with a keyboard), a display, and a mouse.
  The Pi 500 has 8 GB, which is plenty.
- A microSD card of 16 GB or more.
- Network on the Pi, for packages and the 9front release.

## Setup

1. **Flash Raspberry Pi OS Lite (64-bit)** with Raspberry Pi Imager.
   In its settings, set a user name and password, Wi-Fi, and SSH if you
   want to do the rest from another machine. Lite is enough: the kiosk
   brings its own X server. (The full desktop works too, and
   `scripts/pi.sh session` then opens 9/UX in a window.)

2. **Get the checkout** on the Pi, and check what's missing:

   ```sh
   sudo apt-get install -y git
   git clone https://github.com/progrium/9ux
   cd 9ux
   scripts/pi.sh check
   ```

3. **Run setup twice.** The first run installs packages (X, a window
   manager, QEMU for building the 9front root, and the X11 headers h9
   links), switches the kernel to 4 KiB pages, and adds you to the `kvm`
   group, then asks for a reboot. The second run builds h9, the 9front
   root and the 9/UX tree:

   ```sh
   scripts/pi.sh setup
   sudo reboot
   cd 9ux && scripts/pi.sh setup
   ```

   The second run takes a while the first time: it fetches Zig and the
   9front release, and `zig build mkroot` boots the release's arm64
   image in QEMU to copy its tree out.

4. **Make it boot into 9/UX:**

   ```sh
   scripts/pi.sh kiosk
   sudo reboot
   ```

   The Pi logs you in on the first console and starts X with the 9/UX
   session full screen. Quitting rio ends it and leaves you at a shell;
   ctl-alt-F2 is another console at any time. `scripts/pi.sh unkiosk`
   undoes it.

Your files live in `~/9ux-home` on the Pi (set `NINEUX_HOME` to change
it), which is `/usr/glenda` in the session and the **home** volume on the
desktop. The first session fills an empty folder with the demo's files.
The rest of the 9front root is a copy-on-write overlay, so changes
outside home go when the session ends. Desktop's window layout and
preferences are in memory too, for now.

## What the scripts change

| Where | Change | Undo |
|---|---|---|
| `/boot/firmware/config.txt` | `kernel=kernel8.img` at the end, when pages aren't 4 KiB; the old file is kept as `config.txt.9ux-bak` | delete the lines after `# 9ux (scripts/pi.sh)` |
| groups | you're added to `kvm` | `sudo gpasswd -d $USER kvm` |
| packages | see `pkgs` in `scripts/pi.sh` | `apt-get remove` |
| `~/.xinitrc`, `~/.bash_profile` | kiosk only, marked `# 9ux (scripts/pi.sh)`; an old `.xinitrc` is kept as `.xinitrc.9ux-bak` | `scripts/pi.sh unkiosk` |
| boot behaviour | kiosk turns on console autologin (raspi-config's B2) | `unkiosk` sets B1 |

### Pages

Raspberry Pi OS boots `kernel_2712.img` on the Pi 5 family, which uses
16 KiB pages. h9's KVM engine maps guest memory in 4 KiB pages, so setup
switches to `kernel8.img`, the same kernel built with 4 KiB pages, which
the Pi 5 firmware also boots. (Other software that assumes 4 KiB pages,
such as some emulators, needs the same switch.) It hasn't been tried
whether h9 would also work on 16 KiB pages.

### KVM

Raspberry Pi OS kernels have KVM built in, and the Pi 5's Cortex-A76
supports it, so `/dev/kvm` should be there. If `scripts/pi.sh check`
says it isn't, check `dmesg | grep -i kvm`: the firmware has to start
the kernel at EL2, which it does by default. Without KVM, h9 falls back
to its emulator, which works but is much slower.

## Status

Checked on Linux x86\_64 without a Pi, on 2026-12-03:

| Piece | Result |
|---|---|
| `boot.rc -h dir`, with the flags `run.sh -p` passes h9, on `--gfx=headless` | works: the session reaches `ready`, an empty folder gets web/home's files on the host, a non-empty one is left as it is, and a missing one stops with `no folder` |
| `boot.rc` without `-h` (the web demo's session) | unchanged: reaches `ready` |
| `pi.sh kiosk` / `unkiosk` file edits | tested against a scratch home, without raspi-config |
| `run.sh -p` with a window, and everything on a Pi 500 | **not run yet** |

Things to watch for on the first run on hardware, in the order they'd
show up:

1. `zig build mkroot` on Linux arm64 with KVM: documented by h9, but
   9/UX has only used it on macOS.
2. h9's KVM engine on the A76 with `kernel8.img`.
3. h9's X11 window on the Pi's Xorg (vc4 KMS), and matchbox giving it
   the whole screen. The window follows resizes, as drawterm's does.
4. The Pi 500's keyboard layout: X takes it from `/etc/default/keyboard`
   (set in Imager), and h9 passes keys through as drawterm does.

## Other ways in

- **Real 9front, under QEMU with KVM**, on the same Raspberry Pi OS:
  `scripts/vm.sh` boots the release's arm64 image (the QEMU line for
  arm64 is a sketch so far; see [vm.md](vm.md)), with `mk install`
  still to do. Truer to 9front, but the display is QEMU's.
- **A Pi 4 or Pi 400** boots 9front natively from the release's
  `9front-11952.pi3.img`, and 9/UX builds there with `mk` like on any
  9front system. Not tried yet either.
