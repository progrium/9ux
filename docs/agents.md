# 9/UX for agents: driving the desktop through files

This guide gives an AI agent (or any script) the context it needs to read and drive a running 9/UX session through its file protocols. It covers uitree, which every app's controls are served as, and the other 9/UX file servers: uxd, rio's `/dev/ux`, uxmeta, resfs and clipd.

It is a working summary. The full references are in [`docs/protocols/`](protocols/), and `docs/protocols/uitree.md` is the canonical one for apps. If this guide and the code disagree, trust the code.

---

## 1. The mental model

9/UX is a Mac-like desktop for 9front (Plan 9). Its central rule is that **every meaningful object is a file**:

- **Every app's windows and controls are a tree of directories.** Read a file to see a control's state. Write a line to a `ctl` file to act, the same way a click or a keystroke would. Read an `events` file to follow what happens.
- **The app owns its state, and uxd brokers access.** Each app serves its own tree. uxd collects them all under `/mnt/ux/apps/` and decides who may change what. uxd keeps no copy, so what you read is the app's live state.
- **A file write and a click are the same event.** `echo click >…/save/ctl` runs the same handler as a person clicking Save. Events from a write say `via=ctl`, and events from a person say `via=user`.
- **Snapshots, then events.** To follow something, open its `events` first. Then read the state files, then apply each event as it arrives. An event carries the new state, not a delta, so applying one twice does no harm.

You work in **rc**, Plan 9's shell. The commands you'll use most are `cat`, `echo … >ctl`, `ls`, `grep`, `sed` and `test -e`.

## 2. Where everything is

| Path | Server | What it is | Protocol doc |
|---|---|---|---|
| `/mnt/ux/` | uxd | Every running 9/UX app, plus registration, rights and grants | `ux.md` |
| `/mnt/ux/apps/APPID/` | each app, through uxd | That app's **uitree** tree | `uitree.md` |
| `/dev/ux/` | rio (the 9/UX fork) | Windows, focus, the menu bar, the theme, the desktop layer, drag and drop | `devux.md` |
| `/dev/wsys/N/`, `/dev/wctl`, `/dev/snarf`, ... | rio | Stock rio window files | `rio.md` |
| `/mnt/meta/` | uxmeta | File associations, volumes, Desktop layout, preferences (ndb) | `meta.md` |
| `/mnt/res/` | resfs | Classic Mac resources: icons, menus, dialogs, strings | `res.md` |
| `/mnt/clip/` | clipd | The typed clipboard, kept in step with rio's snarf | `clip.md` |
| `/mnt/plumb/` | plumber | Opening documents (stock Plan 9) | plumb(4) |

App IDs are `NAME-N`, such as `desktop-1`, `sample-1` and `runcmd-1`. Find them with `ls /mnt/ux/apps`, and match a window to its app with `cat /mnt/ux/windows`.

## 3. Quick start

```rc
ls /mnt/ux/apps                                   # running apps
cat /mnt/ux/windows                               # "window win=9 app=sample-1" per line
a=/mnt/ux/apps/sample-1
cat $a/version                                    # uitree 1.0 …
ls $a/win                                         # the app's windows: main, dialog-1, folder-1…
cat $a/win/main/tree                              # the whole window as a document
cat $a/win/main/name/value                        # one field's value
echo set name 'value=hello' >$a/win/main/ctl      # set it
cat $a/win/main/save/events &                     # follow the Save button
echo click >$a/win/main/save/ctl                  # press it
cat $a/win/main/save/ctl                          # what verbs it takes, and the right each needs
```

To explore an unfamiliar window, read its `tree` first. It shows every node's type, ID, props and style in a single read.

## 4. Text and quoting rules (they bite)

- Everything is UTF-8 lines. A single-value file holds its value plus `\n`.
- **Tokens** follow `tokenize(2)`: words are split on spaces, and a token with a space, quote or `=` is wrapped in single quotes, with a quote inside it doubled (`'it''s'`).
- **Attributes** are `name=value`. The whole token is quoted, not just the value: `'label=Save As…'`.
- **In rc, `=` in an argument is a syntax error**, so always quote attribute tokens. When a value has spaces, the quotes have to reach the file, so double them:
  ```rc
  echo set name 'value=hello'                 >ctl    # one word
  echo 'set name ''value=hello, world'''      >ctl    # a value with spaces
  ```
- A failed write returns an error string that starts with a stable phrase: `unknown command`, `bad syntax`, `bad value`, `not found`, `in use`, `disabled`, `permission denied`, `gone`, `too large`, `short read`, `version mismatch` or `busy`. Match on the phrase, not on the detail after the colon.
- **Reading a `ctl` file lists its verbs** as `verb class` lines, where the class is the right the verb needs. Check this before guessing at a command.
- **`set`'s PATH is relative to the node whose `ctl` you write.** On a window's `ctl` it's the path from the window (`set add/what …`). On a node's own `ctl` it's `.` (`set . 'value=x'`). Leaving the path out, as in `set 'value=x'`, fails with `not found: value=x`, and a window path on a node's `ctl` fails with `not found: add/what`. A `not found` from `set` is about the path, never the prop.

## 5. uitree: an app's tree

### Layout

```text
/mnt/ux/apps/APPID/
    version  ctl  events  trace  keys  clip
    menu/bar, menu/MENUID          the app's menus
    theme/pref, theme/mode         light, dark or system
    types/TYPE/spec                every node type's descriptor
    style/words                    every style word accepted
    debug/inject, debug/windows    test hooks (not writable through uxd)
    win/NAME/                      a window: its root node
        title  state  focus  inner (window-only files)
        CHILD/…                    nodes nest as directories
```

### Windows

The first window of a C app is `main`. Later windows are `KIND-N` (Desktop's folder windows are `folder-1`, `folder-2`, …), and dialogs and alerts are `dialog-N`. A window's root node also has `title`, `state` (`normal`, `min`, `max`, `full` or `hidden`), `focus` (the path of the focused node) and `inner` (`W H`).

### Every node directory has

| File | Meaning |
|---|---|
| `type` | `button`, `input`, `textarea`, `checkbox`, `text`, `list`, `icon-view`, `scroll`, `console`, `file-chooser`, `div`, `select`, `slider`, ... |
| `style` | Layout and style words. C apps place controls with `absolute left= top= w= h=`; rc apps use flexbox words (`h-flex gap=6 p=8`) |
| `bounds` | Where it was laid out, as `x y w h`, window-local |
| `tree` | The node and its subtree as a document |
| `ctl`, `events` | Its verbs and its event stream |
| `tag`, `order`, `on`, `context` | Its event name, the order of its children, the input events it reports, and its key-binding context |
| one file per file-prop | `value` (most types; a button has none), plus `label`, `placeholder`, `text`, `items`, `columns`, `selection`, `dir`, `term`, `screen`, and so on, as the type's spec says |

**Props are not files you can write.** Change any prop with `set PATH prop=value` on a `ctl`. The prop files are for reading, and through uxd the only one you can write is `value` (`echo text >…/value`, with the `edit` right). Writing `label`, `text`, `placeholder` or any other prop file fails with `permission denied`, and props that aren't marked `file` in the type's spec (`disabled`, for one) have no file at all: they appear only in `tree`. A secret node (a password field) reads empty through uxd.

### ctl verbs

On any node's `ctl`:

| Verb | Right | Meaning |
|---|---|---|
| `set PATH prop=value… [: style]` | edit | Change props or style. `.` means this node, and PATH is relative to the node whose ctl you write |
| `new`, `delete`, `tree`, `window`, `begin`… | author | **Refused through uxd, even for the session.** Only the app itself changes its own shape |
| the type's verbs | per spec | `click` (button), `select`/`open` (list, icon-view), `move`/`rename` (icon-view), `cd`/`choose`/`cancel` (file-chooser), `append`/`insert`/`interrupt`/`clear` (console), ... |

A window's root `ctl` also takes `activate` (raise and focus it), `close` (asks the app, as the close box does), `state …` and `show`. The app's root `ctl` takes `quit`, which asks the app, as File > Quit does.

A write's lines are **all or nothing**: if one fails, nothing in that write takes effect.

A type verb on a node with `disabled` on fails with `disabled`.

### Events

```text
resync - - seq=0
click save main/save via=user win=main seq=5
change agree agree value=on via=ctl win=main seq=6
action new - via=menu seq=7
gone - - seq=12
```

- The format is `EVENT TAG PATH attrs… seq=N`. Attributes are sorted, `win=` is among them, and `seq=` always comes last.
- The app's `events` carries everything. A window's carries that window's events, and a node's carries the node's and its descendants'.
- State events (`change`, `select`, `focus`, `scroll`, `theme`, ...) **coalesce** per node, so a slow reader sees the latest state. Actions (`click`, `submit`, `open`, `action`) are never coalesced.
- `gone` means the node or window went away, and end of file follows.
- Each open of an `events` file is its own subscription. To read events in rc:
  ```rc
  cat $a/events | while(l=`{read}) { switch($l(1)) { case click; echo clicked $l(2) } }
  ```
  For a one-shot read of whatever is queued: `dd -quiet 1 -bs 8192 -count 1 <events`. Never use rc's `read` directly on an events file: it reads a byte at a time, and events files need whole-message reads.

### Data formats worth knowing

- **list `items`**: one item per line, `ID<TAB>label`. List IDs number from **1** in the tree. `# Heading` lines are groups and `-` is a separator. With `columns`, an item is `ID<TAB>col1<TAB>col2…`, and `columns` holds one `id<TAB>label<TAB>width` line per column.
- **icon-view `items`**: `ID label=… icon=NAME pos=X,Y [selected]`. Desktop's folder and desktop windows are icon views at `win/NAME/icons`.
- **input/textarea `selection`**: rune offsets `Q0 Q1`. Cut, copy and paste act on it.
- **file-chooser**: `dir`, `items` (`N name`, with a directory ending in `/`), `value`. Verbs `cd PATH`, `choose NAME`, `cancel`.
- **console** (Run Command): `value` is the whole text and `input` is what's typed but not yet sent. `term` reads `xterm-256color` when the console is a terminal. `screen` holds the alternate screen's rows while a full-screen program has it up. `insert TEXT` types text; to run a command, end it with a newline.

## 6. uxd and rights (`/mnt/ux`)

- `/mnt/ux/rights` says what your attach may do, for example `read activate edit sensitive`.
- **The session mount** (`/srv/uxd.$user.admin`, which a session normally mounts at `/mnt/ux`) has every right. **The public mount** (`/srv/uxd.$user`) gives only `read`, or a grant's rights when you attach with the grant's token as the aname.

| Right | Allows |
|---|---|
| `read` | Reading everything except sensitive values |
| `activate` | Verbs of class `activate`: click, select, open, focus, scroll, choose, close, quit |
| `edit` | Verbs of class `edit` (`set`, `rename`, `move`, `insert`) and writing a node's `value` file |
| `sensitive` | Reading values of nodes flagged `sensitive` |
| `admin` | `grants/`, which only the session mount has |

- **Making a grant** (admin attach only): open `/mnt/ux/grants/new`, write `grant rights=activate,edit [app=sample-*] [note=…]`, then read back the 32-hex-digit token. Revoke it with `revoke TOKEN` on `grants/ctl`.
- A refused write fails with `permission denied`. uxd checks a multi-line write line by line, and forwards nothing if any line is refused.
- `/mnt/ux/events` streams `register app= name=`, `unregister app=` and `window win= app=`. Use it to wait for an app to appear.

## 7. rio's `/dev/ux` (window system)

```rc
cat /dev/ux/version                  # devux 1.2, with feature lines
cat /dev/ux/windows                  # every window: win= rect= label= app= state=
cat /dev/ux/ctl                      # mode on, theme light, cmdkey mod4, clock …
echo theme dark >/dev/ux/ctl         # switch the whole desktop's theme
cat /dev/ux/menubar/menus            # every app's registered menus
echo invoke sample-1 new >/dev/ux/menubar/ctl   # choose File > New, as from the bar
cat /dev/ux/events                   # focus, new, delete, rect, theme, … (seq first)
```

- **`invoke APPID ACTIONID [win=WINID]`** on `/dev/ux/menubar/ctl` is how to choose a menu item in any app. It reaches the app as `action ID - via=menu`. An app's own `menu/MENUID` files list its action IDs.
- `/dev/ux` has **no policy**: anyone who can open rio's files can drive the window system. Don't export it.
- Stock window control still works: `echo current >/dev/wsys/N/wctl`, `echo move -minx 30 -miny 40 >…/wctl`.
- `/dev/ux/events` uses the shared stream format, `SEQ event attrs` with the seq **first**, unlike uitree's.

### Themes

`echo theme dark|light >/dev/ux/ctl` switches rio and every app that follows the system setting. One app can choose its own mode with `echo dark >$a/theme/pref`, and `cat $a/theme/mode` reads the mode it's in.

## 8. The other services

**uxmeta (`/mnt/meta`)**: associations, volumes and layout, as ndb records.
```rc
cat /mnt/meta/db                                  # the merged view
{ echo resolve /usr/glenda/notes.txt >[1=3]; cat <[0=3] } <>[3]/mnt/meta/query   # how a file shows and opens (write and read one fid)
echo set folder /usr/glenda/doc view=list >/mnt/meta/ctl              # one transaction per write
```
The query forms are `KIND [KEY] [ATTR=VALUE…]`, `* ATTR=VALUE`, `under KIND PATH`, `resolve PATH` and `explain KIND KEY`. Record kinds are `app`, `ext`, `type`, `volume`, `folder` and `item`. `gen` increases with every change, and `changes` streams them.

**resfs (`/mnt/res`)** is read-only. `/mnt/res/FILE/index` lists the resources in a file. `icon/ID/image` and `small` are decoded icons, `TYPE/ID/text` is the text form of `STR#`, `MENU`, `DLOG`, `DITL` and `ALRT`, and `TYPE/ID/raw` is the raw bytes.

**clipd (`/mnt/clip`)**: `cat /mnt/clip/types` lists what the clipboard holds. `data/TYPE` is each representation, such as `data/text`. Write `data/text` to copy text. For several types at once, write `begin` to `ctl`, write each `data/TYPE`, then write `commit`. Plain text is always mirrored to `/dev/snarf`.

**plumber**: `plumb /path/to/file` opens a document the way a double-click in Desktop does.

## 9. Recipes

**Wait for an app to appear**
```rc
for(i in `{seq 100}) if(! ls -p /mnt/ux/apps | grep -s '^sample-') sleep 0.1
a=/mnt/ux/apps/`{ls -p /mnt/ux/apps | grep '^sample-' | sed 1q}
```

**Open a volume or folder in Desktop, as a double-click would**
```rc
f=/mnt/ux/apps/`{ls -p /mnt/ux/apps | grep '^desktop-' | sed 1q}
d=$f/win/main/icons                    # the desktop's icons
id=`{sed -n 's/^([^ ]+) label=home .*/\1/p' $d/items}   # the icon's ID, by label
echo open $id >$d/ctl                  # opens a folder window: $f/win/folder-N
```

**Fill a form and submit it**
```rc
w=$a/win/main
echo 'set name ''value=Ada Lovelace''' >$w/ctl
echo set agree 'value=on' >$w/ctl
echo click >$w/save/ctl
```

**Drive an app: add items to the To Do app**

The To Do app (`glenda/home/todo/todo.rc`, an rc app run by `uxkit -d`) is a text field, an Add button and a list of checkboxes. Its window tree:

```text
div root  : v-flex size-full p=10 gap=8 bg=background
  text title  text='Things to do'  : text-lg font-bold
  div add  : h-flex items-center gap=6
    input what  tag=what  placeholder='Something to do'  : flex-1
    button go  tag=add  label=Add
  div items  : v-flex flex-1 gap=4
  div foot  : h-flex items-center gap=6
    text left  text='Nothing to do'  : flex-1
    button clear  tag=clear  label='Clear done'
```

Type into the field with `set`, press Add with `click`, and tick an item by setting its checkbox's value. An app answers a write on its own time, so wait for the result of one step (here, Add empties the field) before the next:

```rc
w=/mnt/ux/apps/todo-1/win/main
for(i in 'buy milk' 'water the plant' 'call mum'){
	echo 'set add/what ''value='^$i^'''' >$w/ctl    # type it
	echo click >$w/add/go/ctl                      # press Add
	while(! ~ `{cat $w/add/what/value} '') sleep 0.1
}
cat $w/items/tree            # checkbox n1 tag=done label='buy milk', n2, n3
echo set items/n2 'value=on' >$w/ctl                # tick the second; a checkbox takes no click
cat $w/foot/left/text        # 2 things left
```

The app's events show the same steps a person's clicks would, with `via=ctl`:

```text
change what add/what via=ctl win=main seq=1
click add add/go via=ctl win=main seq=2
change done items/n2 value=on via=ctl win=main seq=10
```

The same moves drive any app: read `tree`, set props with `set` on the window's `ctl`, use the verbs a node's `ctl` lists, and read the tree (or events) again to see what the app did. A text field takes no `submit` through uxd, so press the form's button instead.

**Answer a dialog**: `ls $a/win` shows a new `dialog-N`. Click its button, usually `ok` or `cancel`, or write `close` to the dialog's own `ctl`.

**Run a command in Run Command and read its output**
```rc
c=$a/win/main/scroll/text              # Run Command's console (type console)
echo insert 'ls /tmp
' >$c/ctl                              # the newline sends the line
cat $c/value                           # the whole text, prompt included
```

**Watch everything an app does**: `cat $a/events`.

## 10. Gotchas

- **Paths are names, not window numbers.** Under uxd, uitree trees use `win/main/...`. The older `windows/9/controls/save` shape belongs to ux.md, which only the test fake `fakeapp` still serves.
- **List indexes differ.** Items number from 1 in the tree, and from 0 in libux's C API.
- **Props aren't files you can write.** `echo x >…/label` fails with `permission denied`; only `value` takes a write. Use `set PATH prop=value` on a `ctl` for everything else, with PATH relative to that `ctl`'s node.
- **Acting is asynchronous.** A `ctl` write returns once the app has the event, not once its handler has run. Read the result before a step that depends on it.
- **You can't restructure an app through uxd.** `new`, `delete` and `tree` are author verbs, which uxd refuses. Only `set`, the type verbs and `value` writes get through.
- **`debug/inject` isn't writable through uxd.** Choose menu items with `invoke` on `/dev/ux/menubar/ctl` instead.
- **Rights come from how you attached, not from focus.** A focused window gives you no extra rights.
- **Secret fields always read empty through uxd.** Their events arrive with `redacted=on` and no value.
- **Two event formats.** uitree trees put `seq=` last (`click save main/save via=ctl win=main seq=5`). Everything else (`/dev/ux`, `/mnt/ux/events`, clipd, uxmeta) puts the seq first (`5 focus win=9 app=sample-1`).
- **Read state files from the start.** A state file is a snapshot taken when you open it, so open it again to see a newer value.
- **Paths are per-namespace.** A path in a file chooser or a drag is in the app's namespace and may not mean the same thing in yours.

## 11. Running a session to experiment

From a checkout of progrium/9ux, on a host with h9 (`scripts/h9.sh` sets it up):

```sh
scripts/run.sh                           # the full desktop in a window (needs gfx)
scripts/h9.sh --rc 'mk'                  # build every component
scripts/h9.sh --rc 'cd libux && mk test' # libux's rc suites: good examples of driving apps
```

Without a display, run an app headless with its tree posted directly, bypassing uxd:

```rc
uxheadless=1 uxpublic=1 apps/sample/$O.out &
mount -c /srv/ux.$user.sample /n/app
cat /n/app/win/main/tree
```

Good examples to copy from:
- `libux/test/sample.rc`: every control driven from rc.
- `test/uxkit/form.rc`: a whole app written in rc with `uxkit`.
- `web/session.rc`: Desktop driven through `/mnt/ux`.
- `uxd/test/uitree.rc`: rights and redaction.
