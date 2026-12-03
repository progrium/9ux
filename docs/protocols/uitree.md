# uitree on 9/UX: every app's node tree

**Protocol:** `uitree 1.0` (uitree's file protocol, spec draft 0.2) ·
**Servers:** every libux app, and `uxkit` for rc and other non-C
clients · **Aggregated by:** uxd at `/mnt/ux/apps/APPID/` ·
**Spec:** [uitree](https://github.com/progrium/scratch/tree/main/uitree)
(`core.md`, `components.md`, `policy.md`, `core/types/`) ·
**Extensions:** [libux/types/](../../libux/types/README.md)

This is the one place that says how 9/UX uses uitree: what an app
serves, how libux's C API and the screen map onto the tree, what 9/UX
adds to uitree's types, and how uxd, rio and the tests fit around it.
uitree's own documents are the base spec; this file says only where
9/UX follows them, extends them or hasn't got there yet. Where this file
and the code disagree, the code is right and this file is a bug.

## In one paragraph

A 9/UX app's windows and controls are a tree of **nodes** served over
9P, one directory per node: `win/main/save/` is the Save button in the
window `main`. Reading a node's files gives its state, writing a line
to a `ctl` file changes the tree or acts on a node, and reading an
`events` file follows what happens. The tree is the app's source of
truth: libux's C API makes nodes, the screen is drawn from them, and a
click on screen and an `echo click` from rc are the same event, which
reaches the same handler. uxd puts every app's tree under
`/mnt/ux/apps/` and decides who may change what.

```rc
a=/mnt/ux/apps/sample-1
cat $a/win/main/name/value                      # read a field
echo set name 'value=hello' >$a/win/main/ctl    # change it
cat $a/win/main/save/events &                   # follow the Save button
echo click >$a/win/main/save/ctl                # press it
```

## Who serves what

| Piece | Role | Code |
|---|---|---|
| libux | The uitree host inside every C app (Desktop, Run Command, the sample). Its model, ctl parser, events and 9P server are `libux/t*.c` and [tree.h](../../libux/tree.h); [tapi.c](../../libux/tapi.c) maps the C API onto nodes | `libux/` |
| uxkit | The same host as a program: it serves `$ui` (mounted at `/mnt/ui`) and runs a client in it, so an rc script can build an app out of files. `uxkit -d` draws the tree with libux's controls; without `-d` it is the headless host uitree's conformance suite drives | [uxkit/main.c](../../uxkit/main.c) |
| uxd | Takes each app's tree at registration and serves it under `/mnt/ux/apps/APPID/`, passing reads, writes and events through and adding rights and redaction | [uxd/](../../uxd/README.md), [ux.md](ux.md) |
| rio | Not a uitree server. It draws the menu bar and chrome, routes input, and tells apps about focus and the theme over `/dev/ux` | [devux.md](devux.md) |

The node is the state. uxd keeps no copy. libux's drawing layer keeps
what it draws from, but follows the node: a change from either side
lands in the node first.

## The app's tree

What an app serves at its root (and what appears under
`/mnt/ux/apps/APPID/`):

```text
version          r    uitree 1.0, host, layers, profiles, cmdkey
ctl              rw   app verbs (below); reading it lists "verb class"
events           r    stream: every event in the app
trace            r    recent ctl lines and what they did, newest last
keys             rw   the app's key bindings
clip             rw   the app's own clipboard (uitree's; libux's real clipboard is clipd, below)
menu/
    bar          rw   the menu IDs in the bar, in order
    MENUID       rw   that menu: "item ID label=... key=cmd-K [enabled=off]" and "sep" lines
theme/
    name         rw   default (the only theme)
    tokens       rw   the theme tokens
    pref         rw   system, light or dark: the mode this app asks for
    mode         rw   the effective mode, light or dark
style/
    words        r    every style word the host accepts
types/
    TYPE/spec    r    the type's descriptor (uitree's spec format)
    TYPE/version r
asset/                (empty)
debug/
    inject       w    test hooks (below)
    windows      r    each window's place on screen: "NAME rio-id x0 y0 x1 y1"
win/
    NAME/        a window: its root node, plus the window files
```

`version` reads:

```text
uitree 1.0
host 9ux-uxkit 0.1
layer core 1.0
layer components 1.0
profile core
profile form
profile nav
profile feedback
profile layout
profile data
profile overlay
profile canvas
profile desktop
cmdkey super
```

uxd tells a uitree tree from a ux.md one by that first line.

### Windows

`win/NAME/` is the window's root node (type `div`), with four more
files a child node can't hide unless it takes the same name:

| File | Content |
|---|---|
| `title` | The window's title |
| `state` | `normal`, `min`, `max`, `full` or `hidden` |
| `focus` | The path of the focused node, relative to the window, or empty |
| `inner` | The window's inner size, `W H` |

A window root's `ctl` takes, beyond the node verbs below: `show`,
`activate` (raise and focus it), `state normal|min|max|full|hidden`,
`notify TEXT [type=info|success|warning|error]`, `close` (asks, as the
close box does), `destroy`, `ask close|none`, and `keep` (refuse a
close that was asked).

### Nodes

A node is a directory named by its ID. Its children are
subdirectories, so the path is the nesting:
`win/main/files/icons/` is an icon view inside a scroll view.

| File | Content |
|---|---|
| `type` | The node's type, one word (`button`, `input`, `list`, ...) |
| `style` | Its style words (uitree's portable style vocabulary: `h-flex gap=6 p=8`, `absolute left=80 top=16 w=220 h=20`) |
| `bounds` | Where it was laid out: `x y w h`, window-local |
| `order` | Its children's IDs, in order |
| `tag` | The name its events carry (see Events); defaults to the nearest tagged ancestor's |
| `on` | The input events it reports, from `click hover mouse-down mouse-up move scroll key focus blur drop drag change submit` |
| `context` | The key-binding context it and its descendants are in, which picks bindings from `keys` while it has focus |
| `tree` | The node and everything under it as a document (below). Writing it replaces the subtree |
| `ctl` | Verbs for this node; reading it lists `verb class` per line |
| `events` | A stream of this node's events and its descendants' |
| PROP | One file per prop the type's spec marks `file`, and `value` on most types (not a button): `label`, `placeholder`, `text`, `items`, `columns`, `selection`, `dir`, `term`, `screen`, ... |

**Set props with `set`, not by writing their files.** Every prop is
changed with `set PATH prop=value` on a `ctl`, where PATH is relative to
the node whose `ctl` it is (`.` for that node itself). Props not marked
`file` have no file at all and are read in `tree`. Through uxd the only
prop file that takes a write is `value`; writing `label`, `text` or any
other fails with `permission denied` (see [Through uxd](#through-uxd)).
[agents.md](../agents.md#9-recipes) has a worked example of driving an
app this way, the To Do app. On the app's own server, a prop
file of form `text`, `bytes` or `data` takes effect when it's closed,
so long text can come in several writes; other prop files take effect
on each write. A failed write changes nothing.

### The tree document

`tree` prints a node and its subtree, one line per node, indented two
spaces per level:

```text
input name  placeholder=Name  : absolute left=80 top=16 w=220 h=20
input password  secret  : absolute left=80 top=48 w=220 h=20
```

Each line is the type, the ID (`root` for a window's root), bare words
for flags that are on, `prop=value` for props that aren't the default,
then `:` and the style. A value with newlines is a here-value,
`items=<<END` with its lines and `END` after the node's line. A secret
node's `value` is never printed in `tree` or in `trace`. (The app's own
server still serves its `value` file, since only uxd connects to it;
uxd is what makes it read empty, below.)

### ctl

Every `ctl` follows uitree's grammar (core.md, Commands). The verbs
any node takes:

| Verb | Class | Meaning |
|---|---|---|
| `set PATH prop=value... [: style]` | edit | Change props and style of a node (`.` is this one) |
| `new TYPE PATH prop=value... [: style]` | author | Make a node |
| `delete PATH` | author | Remove a node and its subtree |
| `tree PATH <<END` ... `END` | author | Replace a subtree with a document |

plus the verbs in the node's type spec (`click`, `select`, `open`,
`cd`, `interrupt`, ...), each with its class. A type verb is also an
event with `via=ctl`, which is how `echo click >save/ctl` reaches the
Save button's handler. A type verb on a node with `disabled` on fails
with `disabled`.

The app's own `ctl` takes `window NAME [title= size=W,H min= max= pos=
kind= titlebar= resizable= focus=]` (make or claim a window),
`quit` (asks, as File > Quit does), `ask close|quit|open|none`,
`keep`, `begin`/`commit`/`abort` (a batch: the whole app state is
snapshotted and put back on `abort`), `theme default`,
`theme load FILE`, and `set` with a `win/` path.

**All or nothing.** A write's lines run in order; if one fails, every
line before it is undone (from a snapshot of the app state) and the
events they made are never sent. The write returns the failing line's
error, and an `error` event names it.

Here-values carry text with newlines inside one write: a token
`prop=<<WORD` takes the lines up to `WORD` as its value.

### Events

Every `events` file is a stream with uitree's queue rules:

- Each open is its own subscription. The first line is
  `resync - - seq=N`.
- A line is `NAME KEY PATH attr... seq=N`: the event, the node's tag
  (or `-`), its path relative to the window (or `-`), then attributes
  sorted by name, `win=` among them, and `seq=` last. `seq` comes from
  one counter per app, so the same event has the same number in every
  file.
- The app's `events` has everything; a window's has that window's; a
  node's has that node's and its descendants'.
- **State events coalesce**: a queued `change`, `select`, `focus`,
  `blur`, `resize`, `move`, `scroll`, `hover`, `state` or `theme` for a
  node is replaced by the newer one, so a slow reader sees the latest
  state rather than every step. **Actions** (`click`, `submit`, `open`,
  `action`, ...) are never coalesced. A subscription holds up to
  65,536 of them; past that, new ones are counted and dropped (libux
  doesn't send a `lost` line yet).
- When a node or window goes, its subscriptions get `gone - - seq=N`,
  then end of file.
- A blocked read is answered by a responder proc, so neither the UI
  thread nor a slow reader holds up anyone else.

`via=` says where an event came from: `user` (a person, on screen),
`ctl` (a 9P write), `key` (a shortcut), `menu` (the menu bar) or
`system` (the window system, such as rio's theme).

```text
resync - - seq=0
change notify main/notify value=off via=user win=main seq=4
click save main/buttons/save via=user win=main seq=5
click - save via=ctl win=main seq=6
action new - via=menu seq=7
```

An rc client reads them a line at a time with `cat events | while(l=`{read}) ...`
([test/uxkit/form.rc](../../test/uxkit/form.rc)).

## libux's C API on the tree

A C app never writes a ctl line; [ux.h](../../libux/ux.h) makes the
nodes.

- **Windows.** The first `uxwindow` is `win/main`, the rio window the
  app was started in. Later ones are `KIND-N` (`folder-1`, `info-1`),
  and dialogs and alerts are `dialog-N`.
- **Controls.** A control's node is named by its ID (`save`, `name`).
  Its rectangle becomes `absolute left= top= w= h=` style, relative to
  its parent's node; `uxsetparent` moves it under another node. Without
  a rectangle (`ZR`) and with `uxstyle`/`uxwinstyle`, it is laid out by
  flexbox instead.
- **Setters change the node first**, then the drawn control. A 9P write
  changes the node, and the control follows on the UI thread.
- **Events go one way.** What a person does is emitted as a uitree
  event (`via=user`), and libux's handler for the event calls the app's
  `Uxfn`. An event a script causes takes the same path.

| C API | Node type | Label prop | What a handler gets |
|---|---|---|---|
| `uxwindow`, `uxdialog` | window root (`div`) | `title` | `close` → `UXclose`; `confirm`, `cancel` |
| `uxbutton` | `button` | `label` | `click` → `UXactivate` |
| `uxtextfield` | `input`, or `textarea` with `UXmultiline` | `placeholder` | `change` → `UXvalue`, `submit` → `UXsubmit` |
| `uxcheckbox` | `checkbox` | `label` | `change` → `UXvalue` |
| `uxlabel` | `text` | `text` | |
| `uxgroup` | `group-box` | `title` | |
| `uxlist` | `list` | | `select` → `UXselection`, `open` → `UXopen` |
| `uxiconview` | `icon-view` | | `select`, `open`, `move`, `rename` |
| `uxscrollview` | `scroll` | | `scroll` → `UXscroll` |
| `uxfilechooser` | `file-chooser` | | `choose`, `cancel`, `change dir=` |
| `uxconsole` | `console` | | `submit`, `interrupt`, `resize` |
| `uxdiv`, `uxsvg`, `uxstyledtext` | `div`, `svg`, `styled-text` | | |
| `uxpopup`, `uxradios`, `uxslider`, `uxswitch`, `uxtabbar`, `uxcanvas` | `select`, `radio-group`, `slider`, `switch`, `tabs` (with `tab` children), `canvas` | | `change`, `commit`, the canvas's mouse events |

Two numbering rules to know: a list's items are numbered from 1 in the
tree (`value=2`, `item=3`) and from 0 in the C API; select and
radio-group item keys start at 1.

**Menus** come from `uxmenu`/`uxitem` (or a resource `MENU`) and are
served in `menu/`: `menu/bar` lists them, and each `menu/MENUID` has
`item ID label=... key=cmd-K` lines and `sep` for separators. libux
also registers them with rio's bar ([devux.md](devux.md#menu-bar)). A
choice, from the bar, a shortcut or `debug/inject`, is the app event
`action ID - via=menu [win=NAME]`, and reaches the `uxaction` handler.
Quit and close from 9P (`quit` on the app's `ctl`, `close` on a
window's) go to the app's handlers, so it can ask first.

## Types: uitree's, plus 9/UX's

libux's catalog ([tcatalog.c](../../libux/tcatalog.c)) is generated
from uitree's `core/types/*/spec` for the profiles in `version`, with
[libux/types/](../../libux/types/README.md) laid over them:

```sh
libux/gencatalog.sh UITREE/core/types libux/types \
	core form nav feedback layout data overlay canvas desktop +combobox \
	>libux/tcatalog.c
```

`+combobox` takes combobox by name, since it has no profile upstream
yet. A spec in `libux/types/` replaces uitree's spec of the same name or
adds a type; every change is marked `# 9ux:` so a diff against upstream
shows what to propose. They haven't been sent upstream yet.

| Type | 9/UX's change | Why |
|---|---|---|
| `input`, `textarea` | `prop selection text file`: rune offsets `Q0 Q1`, the caret when equal | So a script can select part of a field, and cut, copy and paste act on that. libux keeps it current as a person types |
| `list` | `prop columns data file`, `file columns format=columns` (table's format, `id label width`) | A Desktop list view shows columns under headers. With columns, an item is a line of tab-separated fields: its id, then each column's text |
| `file-chooser` | a new type, profile `desktop`: props `dir`, `value`, `items` (`N name`, a directory ending in `/`); verbs `cd PATH`, `choose NAME`, `cancel`; events `change dir=`, `choose value=`, `cancel` | A Mac-style Open dialog's file list. A script writing `dir` goes there too |
| `console` | `prop term`, `prop screen` (both read-only files), `event resize kind=state attrs=rows,cols` | A console can be a terminal (below) |

`types/TYPE/spec` serves each descriptor as libux has it, extensions
included, so a client can check what a type takes.

### The console as a terminal

`console` is a shell window's text, as in Run Command: `value` is the
whole text, `input` what's typed and not yet sent, and a line is sent
to the app when it ends in a newline (every key, in raw mode). Verbs:
`append TEXT`, `insert TEXT` (as if typed), `interrupt` (as Delete),
`clear`. Events: `submit n=` (what was sent goes only to the app),
`interrupt`.

With `uxconsvt` (Run Command turns it on and sets
`TERM=xterm-256color`), it is an xterm ([libux/vt.c](../../libux/vt.c)):

- `term` reads `xterm-256color`, so a script knows escape sequences in
  what the app writes are acted on, not shown. `value` holds only the
  text; colours and styles go with each rune.
- A full-screen program's alternate screen (`ESC [ ? 1049 h`) is a grid
  of the terminal's rows and columns in the fixed-width font. While
  it's up, `screen` holds its rows as text, a line each, and `value`
  keeps the main screen's.
- `resize rows= cols=` says the terminal's size changed. Run Command
  also keeps `LINES`, `COLS` and `WINCH` current in rc's environment and
  interrupts rc's note group after a resize once `winchon` is written to
  `consctl`, as vt(1) does. That is what hyper9's `linux-window-tty`
  reads to size a Linux program's pty.

## Themes

rio's theme ([devux.md](devux.md), `theme light|dark`) is uitree's
system appearance. libux reads it from `/dev/ux/ctl` at start and
follows rio's `theme` events; uxkit does the same. An app can choose
its own with `echo dark >theme/pref` (`light`, `dark` or `system`);
`theme/mode` reads the effective mode. When the effective mode changes
the app gets `theme - - mode=dark via=system seq=N` (`via=ctl` when it
came from a write to `theme/pref`), and every window redraws. `theme/tokens` still reports the light defaults.

## Through uxd

libux registers its tree with uxd when `/mnt/ux/register` (or
`/srv/uxd.$user`) is there; [ux.md](ux.md#registration-with-uxd) has
the steps, and uxd also takes policy.md's
`register NAME srv=PATH [id=APPID]`. The app's tree then shows up at
`/mnt/ux/apps/APPID/` and its windows map to rio's `winid`. uxd takes
only uitree trees, and its own `version` says `feature uitree`. With `uxpublic=1` an app instead posts
`/srv/ux.$user.$name` with no policy, for tests; with neither, it runs
unpublished. When uxd restarts, libux registers again with its old app
ID.

uxd's rights ([ux.md](ux.md#rights)) map onto the tree like this:

- A `ctl` write anywhere is checked line by line against that `ctl`'s
  help (`verb class`). Here-value bodies are skipped. Verbs of class
  `author` (`new`, `delete`, `tree`, `window`, `begin`, ...) are refused
  on every attach, the session's too: the tree's shape is the app's.
- Other writes need `edit`, and only a node's `value` or a window's
  `bounds` can be written that way.
- A node with `secret` reads empty in `value`, `items`, `rows` and
  `query`, for everyone. One with `sensitive` needs the `sensitive`
  right. `trace` and `clip` need `sensitive` too.
- Event lines from a secret node (or a sensitive one, without the
  right) lose `value=`, `sel=`, `item=`, `items=`, `row=` and `query=`
  and gain `redacted=on`, before `seq=`.

`set` needs `edit` whatever prop it names; policy.md would let a
descriptor mark some props `activate`, which isn't done.

## Clipboard and drag and drop

uitree's `clip` file is served, but libux's own copy and paste
(`uxedit`, `uxclipput`) go through clipd ([clip.md](clip.md)) or rio's
`/dev/snarf`, and act on a field's `selection`. Drag and drop goes
through rio's broker ([devux.md](devux.md#drag-and-drop)), not uitree's
transfer layer: `drag` on `debug/inject` fails with
`unsupported: no transfer layer`, and that is the one skipped
conformance test.

## Testing hooks

`debug/inject` takes one line per write:

| Line | Does |
|---|---|
| `event NAME win=W node=PATH attr...` | Send an event as if the window system had |
| `menu item=ID [win=NAME]` | Choose a menu item (`action ID - via=menu`) |
| `key ...` | A key press, as uitree's keys spec has it |
| `appearance mode=light\|dark` | Change the system appearance, as rio's `theme` event does |
| `mirror file=F value=V win=W [node=PATH]` | Set what a node shows without an event |
| `bounds win=W node=PATH value=...`, `frame [win=W]`, `tick SECONDS` | Layout and the clock, for the conformance suite |

`debug/windows` gives each window's place on screen for GUI tests that
click. Environment: `uxheadless=1` serves the tree and draws nothing
(`uxwinbase=N` starts its window IDs after N, for tests);
`uxpublic=1` posts the tree in `/srv`; `uxkitdebug=1` leaves a proc
asleep on a failed heap assertion so acid can read it; `uxdrawdebug=1`
prints redraw times.

Where it's tested:

- `libux/test/*.rc` (`mk test` in libux): the sample app headless,
  every control as a node, sets, clicks, lists, icon views, menus,
  dialogs, a stalled reader, menu bar registration, drag, clipboard,
  and through `test/ctlapp.c` the file chooser, columns and the controls
  laid out by style words.
- `test/libux/layout_test.zig`: flexbox layout, `svg` and
  `styled-text` through the C API (`libux/test/layoutapp.c`), with
  screenshots.
- `test/uxkit/`: rc clients (`form.rc`, `widgets.rc`, `tools.rc`,
  `demo.rc`) drawn by `uxkit -d` and driven by `uxkit_test.zig`.
- `uxd/test/*.rc`: uxkit's trees through uxd: registration, pass-through,
  rights, here-values, secrets, redaction, grants and restarts.
- uitree's conformance suite against uxkit:
  `UITREE=../scratch/uitree test/conformance/run.sh` gives 27 passed,
  0 failed, 1 skipped (16 transfer).
- GUI tests that read the tree through uxd: `test/e2e/`,
  `test/desktop/`, `test/runcmd/`, `test/libux/theme_test.zig`.

## Not done yet

- uitree's transfer layer (drag and drop as `drag/N` and `clipdata/`).
- A `lost` line when a subscription's action queue overflows.
- Their own look for hover-card and the layout and feedback types,
  which uxkit draws as plain divs.
- `theme/tokens` for the dark theme.
- Sending `libux/types/` upstream.

## History

libux took on uitree in progrium/9ux#25: a spike of flexbox layout,
`svg` and `styled-text` on libdraw, then uxkit and the conformance
suite, uxd taking uitree apps, and libux's own tree moved over. Before
that, libux served an older `windows/N/controls/ID` tree; uxd took
both until every app had moved, and now takes only uitree's.
