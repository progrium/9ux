# What 9/UX needs from h9

Gaps found while building 9/UX on h9 (pinned in `scripts/pins.sh`). Each
entry says who found it, what happens, the workaround in this repo, and
what h9 would need. They are taken upstream to
[hyper9](https://github.com/progrium/hyper9); entries it has dealt with move to "Resolved" at
the end.

## isoroot trees lack the kernel's mount points

- **Found by:** S0 (harness and CI), at H9_REV b27cacd, native backend.
- **What happens:** a root unpacked from the release's amd64 ISO with
  `zig build isoroot` has no `/dev`, `/env`, `/mnt/term`, `/srv` and the
  other directories the 9front kernel supplies, so the first run fails
  with `bind #y /dev: file does not exist: '/dev'`. `zig build mkroot`
  adds them (its `mount_points` list); isoroot doesn't.
  The ISO also leaves out the empty directories an install has under
  `/mnt` and `/n` (`/mnt/plumb`, `/mnt/factotum`, ...; see
  `sys/lib/sysconfig/proto/portproto`), so the plumber and factotum
  can't mount themselves.
- **Workaround:** `scripts/h9.sh` makes both sets of directories (on
  every run, so older trees get them), and drops the installer payload
  in `dist/`.
- **h9 would need:** isoroot to add `mount_points` as mkroot does, and
  the empty directories from portproto (and perhaps skip `dist/`), so an
  ISO tree is a usable `--root` as is.

## h9 can't be a fetched Zig package

- **Found by:** S0, at H9_REV b27cacd.
- **What happens:** h9's `build.zig.zon` `paths` leave out
  `third_party/` (drawterm) and `scripts/` (the pins), so a URL or hash
  dependency on h9 doesn't build. h9's docs/embedding.md says so.
- **Workaround:** `test/harness/build.zig.zon` depends on h9 by path,
  `../../.local/hyper9`, the checkout `scripts/h9.sh` keeps at `H9_REV`.
  The harness therefore needs `scripts/h9.sh --setup` first.
- **h9 would need:** the package paths to include what the build reads,
  so `zig fetch --save git+https://github.com/progrium/hyper9#REV` works
  and the pin can live in `build.zig.zon`.

## No headless screen from the command line

- **Found by:** S0.
- **What happens:** the headless gfx backend and its hooks (inject keys
  and mouse, read pixels and the clipboard, close the window) exist only
  in `-Dgfx=headless` builds of the library, so a GUI test has to be a
  Zig program embedding h9. `h9 --gfx` on Linux needs an X11 build and a
  display.
- **Workaround:** the Zig harness in `test/harness`, with an rc agent
  inside rio so tests can still be mostly rc commands.
- **h9 would need:** a CLI switch for a headless screen, with input
  injection and screenshots through files or a control socket, so tests
  for 9/UX components could be plain rc (as development.md hoped). Not
  urgent: the harness covers it.

## --serve exports the plan's namespace, not the program's

- **Found by:** S0, checking development.md's assumption that rio's
  `/dev/ux` could be exported with `--serve` while rio runs.
- **What happens:** as the manual says, a `--serve` client sees the
  namespace h9 built, not binds the program made later, so rio's
  `/dev/wsys` and `/dev/ux` aren't there. The machine's `/srv` is,
  though (checked: a file posted in `/srv` by the program shows up in
  the client's mount of the export), and rio posts its file server as
  `/srv/rio.USER.PID`.
- **Workaround:** none needed yet. A host-side client reaches rio by
  mounting the exported tree and then the posted `/srv/rio.*` (with a
  window id or `none` as the attach spec). The harness doesn't use
  `--serve`; its agent runs inside rio.
- **h9 would need:** nothing, unless tests want a host-side 9P client;
  then a way to export a named process's namespace would be simpler.

## A GUI session once failed to start under load

- **Found by:** S0, running five GUI test binaries at once (each a
  machine running rio) on a 4-core container, native backend.
- **What happens:** one session's rio was running but its `-i` command
  hadn't run after 60 seconds. Seen once in about ten runs; not
  reproduced since.
- **Workaround:** the harness runs test binaries one after another, and
  saves the screen as `start-failed.png` if a start times out.
- **h9 would need:** to be looked at if it happens again; record the
  run here.

## A refused attach hangs the mount

- **Found by:** `scripts/run.sh`, at H9_REV 178dcfb, native backend,
  under `--gfx` (X11).
- **What happens:** web/boot.rc used to set `user=glenda`, and the
  plumber names itself and checks attaches by `$user`, while the
  machine's user is the host's. The plumber answers the mount's attach
  with `Rerror`; h9 prints `unexpected reply tag 30976; type 107` and
  the `mount` (so `plumber` itself) never returns, so session.rc stopped
  before Desktop and the screen stayed gray.
- **Workaround:** boot.rc keeps the machine's `$user` when it has one.
- **h9 would need:** an `Rerror` to a mount's attach to fail the mount
  with that error, as on 9front.

## Linux programs in Run Command: what linux-window-tty leaves

- **Found by:** test/linux, at H9_REV 7bfb0ef (linux-window-tty), sud
  engine, Alpine 3.22.
- **^C while nothing reads the terminal.** ^C reaches a Linux program's
  line discipline only while the bridge reads the window, which is while
  something on the pty reads or polls it. During `sleep 60` the window
  is cooked, Run Command keeps ^C as text, and the program runs on.
  **Workaround:** Delete, Run Command's interrupt key, posts `interrupt`,
  which h9 turns into SIGINT. **h9 would need:** a way to see ^C while
  the window is cooked, such as holding raw mode while the pty's
  foreground group isn't rc's, or Run Command posting `interrupt` for ^C
  when a bridge holds consctl.
- **vim's timeout.** h9 has no `timer_create`, so vim says "E1286: Could
  not set timeout: Function not implemented" and waits for Enter when it
  starts, and again from the matchparen plugin each time the cursor
  moves. **Workaround:** `vim --cmd 'let g:loaded_matchparen=1' -c 'set
  redrawtime=0'`. **h9 would need:** POSIX timers (`timer_create`,
  `timer_settime`, `timer_delete`) with SIGEV_SIGNAL and SIGEV_THREAD_ID.
- **Keys typed as a program exits.** A key typed in the moment a
  program dies can reach ash after the keys that followed it (the
  bridge has a read of the window in flight). **Workaround:** the test
  waits a second before typing. **h9 would need:** the flushed read's
  bytes put back in front, as the proposal's "The bridge's loops" says.
- **No LANG.** Neither h9 nor Run Command sets `LANG`, and btop refuses
  to start without a UTF-8 locale. **Workaround:** `LANG=C.UTF-8`.
  **h9 would need:** `LANG=C.UTF-8` as a default for Linux programs, as
  it has PATH and HOME (9front is UTF-8 throughout).
- **Smaller things.** htop shows CPU% as N/A and btop's CPU graph stays
  empty, there's no `/sys/class/net` or `/proc/net/dev` (btop's net
  box shows nothing), and the bridge's three
  kernel processes appear in `ps` and htop as Linux processes named
  `wtty`.

## A directory gets a new device when the overlay copies it up

- **Found by:** the Glenda page ("the home drive goes offline"), at
  H9_REV e523e2b, on the browser host and natively with
  `--write=ephemeral`.
- **What happens:** a directory from a read-only tree (the page's
  archives, or a host directory under `--write=ephemeral`) stats as
  type `U` (dev 2 or 3) until something in it is written. From then on
  it stats as type `O`, h9's overlay, with another dev:

  ```
  % ls -ld /usr/glenda; echo x >/usr/glenda/t; ls -ld /usr/glenda
  d-rwxr-xr-x U 2 root root 4096 Dec  3 06:55 /usr/glenda
  d-rwxr-xr-x O 3 root root 0 Dec  3 06:55 /usr/glenda
  ```

  Desktop remembers a volume's type and dev so it can tell when its
  mount is replaced, so the first file written in the home folder
  (by Glenda, the To Do app, or an editor) put the home volume offline
  for good.
- **Workaround:** web/boot.rc writes and removes a file in `$home`
  before Desktop starts, so Desktop learns the overlay's identity.
- **h9 would need:** a directory to keep its type and dev (and ideally
  its qid path) when the overlay copies it up, as a 9front bind does.

## Desktop volumes sometimes come up offline

- **Found by:** the Glenda page, at H9_WEB_REV d61daaf, browser host.
- **What happens:** twice in many runs, Desktop showed its volumes
  offline and a folder window said "can't read this folder: not found",
  while Glenda's archive, the root and Glenda's model requests were all
  loading at once. It didn't happen again, with the same build.
- **Workaround:** none; reloading the page fixes it.
- **h9 would need:** to be looked at once it can be reproduced; it may
  be the same as "A GUI session once failed to start under load". A
  volume that went offline after a write, rather than at the start, was
  "A directory gets a new device when the overlay copies it up", and a
  volume that went offline later, with programs failing to start, was
  "Host files stop opening after about 4,100 opens" under Resolved.

## Resolved

Fixed in h9 by [progrium/hyper9#153](https://github.com/progrium/hyper9/pull/153),
or found not to be a gap.

- **Host files stop opening after about 4,100 opens** (the Glenda page,
  at H9_WEB_REV d0e2113 and before: "the home drive goes offline", and
  a Linux program's fourth exec failing with `exec format error`). The
  browser host's WASI (`wasi-mem.js`) never reused an fd number, and
  h9's `fscheck.c` noted fd paths in a table of 4096, so every host
  file open after that was refused as "file does not exist". Programs
  then failed with `exec header invalid`, and Desktop's check of the
  home folder failed, so it showed the volume offline. Desktop opens
  the folder every second, so it happened at what looked like random
  times, and Glenda's commands brought it on within about a dozen.
  [progrium/hyper9#430](https://github.com/progrium/hyper9/pull/430)
  reuses closed fd numbers and grows the table; at H9_WEB_REV ecdee1f
  the page ran 40 of her commands with the volume online.

- **A Linux program running 9front programs: exec and kill** (the Glenda
  page, at H9_REV d61daaf). Go's `os/exec` vforks, and h9 released a
  vfork parent only when its child exec'd a Linux program or exited, so
  Glenda froze for the whole of each rc command; and `kill(-pgid, …)`
  from a Linux process didn't reach a 9front rc or its children.
  [progrium/hyper9#413](https://github.com/progrium/hyper9/pull/413)
  releases the parent at a 9front exec and gives 9front processes the
  process group of the Linux program that exec'd them, with SIGKILL and
  SIGTERM posted as a `kill` note. At H9_REV e523e2b Glenda's rc tool is
  pi's own again: the `execRC` copy of glenda and the `killTree`
  timeout were removed from `glenda/tools.go`.

- **Linux programs get no terminal in a 9front window** (Run Command's
  xterm work, progrium/9ux#29). A Linux program on a window's
  `/dev/cons` got `ENOTTY` from every terminal ioctl, so vim, less and
  htop couldn't go raw or read the size. hyper9's `linux-window-tty`
  (progrium/hyper9#397) connects a `#τ` pty to the window on the first
  terminal call, and progrium/hyper9#398 fixed Backspace, the height
  after a resize, and the host's interface names. test/linux runs ash,
  vi, vim, nano, less, htop, btop and Claude Code in Run Command; what's
  left is above, under "Linux programs in Run Command".

- **Occasional faults on fresh heap pages under load** (S2, S9). The
  guess was right. When one process of an `RFMEM` group grew the shared
  data segment, the native backend only queued the new mapping for the
  other processes' stubs. It carried the mapping out when each next
  entered h9. A libthread proc that stayed in user mode and touched
  memory another proc's malloc had just got faulted (`sys: trap: fault
  write` in `blocksetsize`). h9 now reruns a fault when mappings changed
  while the guest ran. Its fixture `tests/fixtures/rfmem/rfgrow.c`
  failed on every run before and passes 20/20 after. It also grows past
  400 MB: a process's memory is limited only by the machine's
  `--memory` (1 GB by default), and the "about 64 MB" limit didn't
  reproduce. The "write error: Bad address" from rc's `echo` in the same
  run wasn't reproduced or explained (it's the host's EFAULT string); if
  it comes back with the new pin, record the run here.
- **DMEXCL isn't enforced** (S5). h9's overlays (the root, `/tmp`,
  ephemeral paths) now refuse a second open of a `DMEXCL` file with
  "file is locked", as ramfs does, until the first is closed. Host
  directories (`#U`, such as the cwd or `--writable` paths) can't keep
  the bit, so a `DMEXCL` create there is an ordinary file (documented in
  h9's MANUAL.md). uxmeta's `/srv` lock stays: it works on either.
- **--gfx on X11 crashes when /dev/mouse is bound before /dev/draw**
  (S3). h9's X11 cursor calls now wait for the screen to open, without
  touching the vendored backend. `h9 --gfx rio` under Xvfb crashed at
  once before and runs after. The local `setcursor` patch isn't needed
  any more.
- **Writing `stop` to /proc/N/ctl never returns** (S4). Not a gap.
  `stop`, `start`, `startstop` and `waitstop` are implemented, and `stop`
  returns once the target stops (checked against a spinning process).
  Like 9front, a process stops only when it next leaves the kernel, so
  against `sleep 100` the write waits out the sleep, on 9front too.
  uxd's srvfs-based stall test is still the right way to test an app
  that stops answering.
