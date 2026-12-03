//! libux's flexbox layout, svg and styled-text, through the C API
//! (libux/test/layoutapp.c). Not a regression test yet: it checks that
//! the layout put controls where flexbox says, and saves screenshots for
//! people to look at (.local/test/artifacts/layout-*.png). Build libux,
//! resfs and libux/test's $O.layoutapp first.
const std = @import("std");
const harness = @import("harness");
const rect = harness.rect;
const gpa = std.testing.allocator;

const tree = "/tmp/sp/win/main";

/// A node's rectangle, x0 y0 x1 y1, from its bounds wherever it is in the window.
fn ctlRect(s: *harness.Session, id: []const u8) ![4]i32 {
    const cmd = try std.fmt.allocPrint(gpa, "awk '{{print $1, $2, $1+$3, $2+$4}}' `{{du -a " ++ tree ++ " | awk '{{print $2}}' | grep '/win/main/(.*/)?{s}/bounds$' | sed 1q}}", .{id});
    defer gpa.free(cmd);
    const out = try s.rc(cmd);
    defer gpa.free(out);
    var r: [4]i32 = undefined;
    var it = std.mem.tokenizeAny(u8, out, " \n");
    for (&r) |*v| v.* = std.fmt.parseInt(i32, it.next() orelse return error.BadRect, 10) catch |e| {
        std.debug.print("{s}: bad rectangle: {s}\n", .{ id, out });
        return e;
    };
    return r;
}

fn open(s: *harness.Session, win: harness.Rect, args: []const u8) !void {
    const cmd = try std.fmt.allocPrint(gpa, "rc /mnt/term/cwd/test/libux/layout.rc {s}", .{args});
    defer gpa.free(cmd);
    try s.openWindow(win, cmd);
    gpa.free(try s.waitWindows(1));
    s.waitRc("test -e /srv/ux.$user.layout", 15_000) catch |e| {
        s.saveScreen("layout-fail");
        s.rcQuiet("cat $work/layout.err") catch {};
        return e;
    };
    _ = try s.rc("mkdir -p /tmp/sp && mount /srv/ux.$user.layout /tmp/sp");
}

test "layout: a mail screen laid out by flexbox, then narrower" {
    var s = try harness.Session.start(.{ .name = "layout-mail", .rio_args = &.{"-u"} });
    defer s.stop();
    try open(s, rect(40, 40, 900, 600), "");
    try s.settle();
    s.saveScreen("layout-mail");

    // the buttons sit at the bottom right of main, Send last
    const send = try ctlRect(s, "send");
    const cancel = try ctlRect(s, "cancel");
    const main = try ctlRect(s, "main");
    try std.testing.expect(send[0] > cancel[2]);
    try std.testing.expect(main[2] - send[2] == 13); // p=12 and the 1px border
    // the sidebar keeps its w=128
    const side = try ctlRect(s, "side");
    try std.testing.expectEqual(@as(i32, 128), side[2] - side[0]);

    // narrower: main shrinks, the paragraph rewraps, the sidebar doesn't
    const ids = try s.windows();
    defer gpa.free(ids);
    var p: [64]u8 = undefined;
    try s.writeFile(try std.fmt.bufPrint(&p, "/dev/wsys/{d}/wctl", .{ids[0]}), "resize -r 40 40 620 640");
    try s.waitRc("! ~ `{awk '{print $3}' `{du -a " ++ tree ++ " | awk '{print $2}' | grep '/win/main/(.*/)?main/bounds$' | sed 1q}} " ++ "x", 5_000);
    harness.sleepMs(500);
    try s.settle();
    s.saveScreen("layout-mail-narrow");
    const side2 = try ctlRect(s, "side");
    try std.testing.expectEqual(@as(i32, 128), side2[2] - side2[0]);
    const main2 = try ctlRect(s, "main");
    try std.testing.expect(main2[2] - main2[0] < main[2] - main[0]);
}

test "layout: the svg gallery" {
    var s = try harness.Session.start(.{ .name = "layout-svg", .rio_args = &.{"-u"} });
    defer s.stop();
    try open(s, rect(40, 40, 800, 600), "-s svg");
    try s.settle();
    s.saveScreen("layout-svg");
}
