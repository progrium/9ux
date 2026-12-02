//! Linux programs in Run Command, through h9's window consoles
//! (hyper9's design/linux-window-tty.md): a Linux program on Run
//! Command's console gets a pty, so tty, stty, ash's line editing, ^C,
//! and full-screen programs (busybox vi and top, htop, vim, nano, less)
//! work, and a resize reaches them as SIGWINCH.
//!
//! Needs a Linux root at .local/linux/alpine with htop, vim, nano, less,
//! ncurses and python3 installed (Alpine 3.22's minirootfs plus
//! `apk add`), and libux, resfs and apps/runcmd built (`mk` at the top).
const std = @import("std");
const harness = @import("harness");
const rect = harness.rect;
const pt = harness.pt;
const Key = harness.Key;
const gpa = std.testing.allocator;

const start = "rc /mnt/term/cwd/test/runcmd/runcmd.rc";
const sv = "/tmp/rc/win/main/scroll";
const t = sv ++ "/text";

fn waitRc(s: *harness.Session, cmd: []const u8) !void {
    s.waitRc(cmd, 30_000) catch |e| {
        s.saveScreen("linux-fail");
        s.rcQuiet("cat " ++ t ++ "/value; echo ---; cat " ++ t ++ "/screen; cat $work/runcmd.err") catch {};
        return e;
    };
}

fn waitIn(s: *harness.Session, file: []const u8, re: []const u8) !void {
    const cmd = try std.fmt.allocPrint(gpa, "grep -s '{s}' {s}/{s}", .{ re, t, file });
    defer gpa.free(cmd);
    try waitRc(s, cmd);
}

fn shot(s: *harness.Session, name: []const u8) !void {
    harness.sleepMs(800);
    try s.settle();
    s.saveScreen(name);
}

/// Esc, then a pause, so a program that reads escape sequences (vi)
/// doesn't take the next key as part of one, as a person's typing wouldn't.
fn esc(s: *harness.Session) !void {
    harness.sleepMs(300);
    try s.key(Key.esc);
    harness.sleepMs(600);
}

fn ctl(s: *harness.Session, c: u8) !void {
    try s.key(c & 0x1f);
}

test "linux: programs that want a terminal, in Run Command" {
    var s = try harness.Session.start(.{
        .name = "linux-runcmd",
        .rio_args = &.{"-u"},
        .linux_root = ".local/linux/alpine",
        .timeout_s = 900,
    });
    defer s.stop();
    var win = rect(24, 30, 1000, 740);
    try s.openWindow(win, start);
    gpa.free(try s.waitWindows(1));
    try s.waitRc("test -e /srv/ux.$user.runcmd", 15_000);
    _ = try s.rc("mkdir -p /tmp/rc && mount /srv/ux.$user.runcmd /tmp/rc");
    try waitIn(s, "value", "^% ");
    s.click(pt(500, 400), .left);
    harness.sleepMs(200);

    // A Linux program run from rc sees a terminal: the window's pty, its size, and TERM
    try s.typeText("'#L/bin/busybox' sh -c 'echo tty `tty`; echo size `stty size`; echo TERM=$TERM'\n");
    try waitIn(s, "value", "^tty /dev/pts/[0-9]");
    try waitIn(s, "value", "^size [1-9][0-9]* [1-9][0-9]*$");
    try waitIn(s, "value", "^TERM=xterm-256color");
    // and rc has the window back, cooked, afterwards
    try s.typeText("echo back in rc\n");
    try waitIn(s, "value", "^back in rc$");

    // An interactive ash, started from rc
    try s.typeText("HOME=/tmp PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin '#L/bin/busybox' sh\n");
    try waitIn(s, "value", " # *$");
    try s.typeText("uname -sm; cat /etc/alpine-release; ls --color=always /usr/bin | head -4\n");
    try waitIn(s, "value", "^Linux x86_64$");
    try waitIn(s, "value", "^3\\.22");
    // line editing: Up recalls the line, and ^C kills a sleep
    try s.typeText("echo history works\n");
    try waitIn(s, "value", "^history works$");
    try s.key(Key.up);
    harness.sleepMs(300);
    try s.key('\n');
    try waitRc(s, "~ `{grep -c '^history works$' " ++ t ++ "/value} 2");
    // Backspace in a canonical read, which the pty's line discipline edits
    try s.typeText("read x; echo got $x\n");
    harness.sleepMs(500);
    try s.typeText("abcX");
    try s.key(Key.backspace);
    try s.typeText("\n");
    try waitIn(s, "value", "^got abc$");
    // ^C while ash reads a line: devpty's ISIG makes it SIGINT, and ash
    // drops the line
    try s.typeText("echo this line is dropped");
    harness.sleepMs(300);
    try ctl(s, 'c');
    harness.sleepMs(500);
    try s.typeText("echo after ctl-c at the prompt\n");
    try waitIn(s, "value", "^after ctl-c at the prompt$");
    // ^C while a program runs and nothing reads the terminal
    try s.typeText("sleep 6; echo ctl-c status $?\n");
    harness.sleepMs(1500);
    try ctl(s, 'c');
    try waitIn(s, "value", "^ctl-c status [0-9]*$");
    // Delete, Run Command's interrupt key, while a program runs
    try s.typeText("sleep 60; echo not interrupted\n");
    harness.sleepMs(1500);
    try s.key(Key.del);
    // Keys typed in the moment the program dies can arrive out of order
    // (h9's bridge has a read of the window in flight), so wait for ash.
    harness.sleepMs(1000);
    try s.typeText("echo interrupted, status $?\n");
    try waitIn(s, "value", "^interrupted, status 130$");
    try s.typeText("tput colors; python3 -c 'import os,sys; print(\"python\", sys.version.split()[0], os.get_terminal_size(), os.isatty(0))'\n");
    try waitIn(s, "value", "^256$");
    try waitIn(s, "value", "^python 3.* True$");
    try shot(s, "linux-01-shell");

    // busybox vi: insert, Esc, and :wq
    try s.typeText("vi /tmp/note.txt\n");
    try waitIn(s, "screen", "note.txt");
    try s.typeText("iHello from busybox vi in 9/UX");
    try esc(s);
    try s.typeText("othe second line");
    try esc(s);
    harness.sleepMs(300);
    try waitIn(s, "screen", "second line");
    try shot(s, "linux-02-busybox-vi");
    try s.typeText(":wq\n");
    try waitIn(s, "value", "# *$");
    try s.typeText("cat /tmp/note.txt\n");
    try waitIn(s, "value", "^the second line$");

    // vim with syntax colouring
    _ = try s.rc("cp /mnt/term/cwd/test/linux/demo.py /tmp/demo.py");
    try s.typeText("vim -c 'syntax on' -c 'set number' /tmp/demo.py\n");
    // h9 has no timer_create, so vim says it can't set its timeout
    // (E1286) and waits for Enter: once as it starts, and again from the
    // matchparen plugin each time the cursor moves.
    try waitIn(s, "screen", "Press ENTER|def fib");
    try shot(s, "linux-03a-vim-e1286");
    try s.typeText(":q!\n");
    try waitIn(s, "value", "# *$");
    harness.sleepMs(500);
    // without matchparen, and with no time limit on syntax, vim doesn't ask for one
    try s.typeText("vim --cmd 'let g:loaded_matchparen=1' -c 'set redrawtime=0' -c 'syntax on' -c 'set number' /tmp/demo.py\n");
    try waitIn(s, "screen", "Press ENTER|def fib");
    if (s.waitRc("grep -s 'Press ENTER' " ++ t ++ "/screen", 1000)) |_| try s.key('\n') else |_| {}
    try waitIn(s, "screen", "def fib");
    try s.typeText("Gofor n in range(10): print(fib(n))");
    try esc(s);
    try waitIn(s, "screen", "range.10. *: print");
    try shot(s, "linux-03-vim");
    try s.typeText(":wq\n");
    try waitIn(s, "value", "# *$");
    try s.typeText("python3 /tmp/demo.py | tr '\\n' ' '; echo\n");
    try waitIn(s, "value", "^0 1 1 2 3 5 8 13 21 34");

    // nano
    try s.typeText("nano /tmp/nano.txt\n");
    try waitIn(s, "screen", "GNU nano");
    try s.typeText("Typed in nano, a Linux program in a 9front window.");
    try waitIn(s, "screen", "Typed in nano");
    try shot(s, "linux-04-nano");
    try ctl(s, 'x');
    try waitIn(s, "screen", "Save modified");
    try s.typeText("y");
    harness.sleepMs(500);
    try s.key('\n');
    try waitIn(s, "value", "# *$");
    try s.typeText("cat /tmp/nano.txt\n");
    try waitIn(s, "value", "^Typed in nano");

    // less
    try s.typeText("less /etc/services\n");
    try waitIn(s, "screen", "Network services");
    try s.typeText("/http\n");
    harness.sleepMs(500);
    try shot(s, "linux-05-less");
    try s.typeText("q");
    try waitIn(s, "value", "# *$");

    // htop, then a resize that it redraws for
    try s.typeText("htop\n");
    try waitIn(s, "screen", "F10Quit");
    harness.sleepMs(2500);
    try shot(s, "linux-06-htop");
    s.drag(pt(win.max.x - 8, win.max.y - 8), pt(win.max.x - 248, win.max.y - 168), .left);
    win.max = .{ .x = win.max.x - 240, .y = win.max.y - 160 };
    harness.sleepMs(3000);
    try shot(s, "linux-07-htop-resized");
    try s.typeText("q");
    try waitIn(s, "value", "# *$");

    // after the resize the pty has Run Command's new size, and LINES
    // from when ash started doesn't override it (ncurses and busybox
    // take LINES over TIOCGWINSZ)
    try s.typeText("[ \"`stty size`\" = \"`cat /9/env/LINES` `cat /9/env/COLS`\" ] && echo size follows ${LINES-without LINES}\n");
    try waitIn(s, "value", "^size follows without LINES$");

    // busybox top, which draws on the main screen
    try s.typeText("top\n");
    try waitIn(s, "value", "^Mem:");
    harness.sleepMs(1500);
    try shot(s, "linux-08-busybox-top");
    try s.typeText("q");
    try waitIn(s, "value", "# *$");

    // and out of ash, back to rc
    try s.typeText("stty size; exit\n");
    harness.sleepMs(500);
    try s.typeText("echo rc again\n");
    try waitIn(s, "value", "^rc again$");
    try shot(s, "linux-09-back-to-rc");
}

test "linux: btop and Claude Code in Run Command" {
    // scripts/alpine.sh installs both; an older root has neither.
    std.Io.Dir.cwd().access(std.testing.io, ".local/linux/alpine/usr/local/bin/claude", .{}) catch return error.SkipZigTest;
    std.Io.Dir.cwd().access(std.testing.io, ".local/linux/alpine/usr/bin/btop", .{}) catch return error.SkipZigTest;
    var s = try harness.Session.start(.{
        .name = "linux-tui",
        .rio_args = &.{"-u"},
        .linux_root = ".local/linux/alpine",
        .timeout_s = 900,
    });
    defer s.stop();
    const win = rect(24, 30, 1000, 740);
    try s.openWindow(win, start);
    gpa.free(try s.waitWindows(1));
    try s.waitRc("test -e /srv/ux.$user.runcmd", 15_000);
    _ = try s.rc("mkdir -p /tmp/rc && mount /srv/ux.$user.runcmd /tmp/rc");
    try waitIn(s, "value", "^% ");
    s.click(pt(500, 400), .left);
    harness.sleepMs(200);
    try s.typeText("LANG=C.UTF-8 HOME=/tmp PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin '#L/bin/busybox' sh\n");
    try waitIn(s, "value", " # *$");

    // btop
    try s.typeText("btop\n");
    harness.sleepMs(6000);
    try shot(s, "linux-10-btop");
    try s.typeText("q");
    harness.sleepMs(1500);
    try s.typeText("echo btop status $?\n");
    try waitIn(s, "value", "^btop status");

    // Claude Code, with no account: its first-run screens
    // (behind a TLS-intercepting proxy, put its CA at /etc/ssl/extra-ca.crt in the root)
    try s.typeText("[ -f /etc/ssl/extra-ca.crt ] && export NODE_EXTRA_CA_CERTS=/etc/ssl/extra-ca.crt; cd /tmp && claude\n");
    harness.sleepMs(15000);
    try shot(s, "linux-11-claude");
    try s.key('\n');
    harness.sleepMs(5000);
    try shot(s, "linux-12-claude-next");
    try s.key(Key.down);
    harness.sleepMs(1500);
    try shot(s, "linux-12b-claude-down");
    try s.key(Key.up);
    harness.sleepMs(1000);
    try s.key('\n');
    harness.sleepMs(5000);
    try shot(s, "linux-12c-claude-next");
    try ctl(s, 'c');
    harness.sleepMs(500);
    try ctl(s, 'c');
    harness.sleepMs(1500);
    try s.typeText("echo claude status $?\n");
    try waitIn(s, "value", "^claude status");
    try shot(s, "linux-13-after-claude");
}
