# Writing a 9/UX app in rc

There's no compiler in this system, but an app can be written as an rc
script. `uxkit` is a uitree host: it serves an empty node tree at `$ui`
(mounted at `/mnt/ui`), runs your script, and with `-d` draws the tree
in its window with libux's controls. The script makes the window by
writing to `$ui/ctl`, then reads `$ui/events` and answers what a person
does. Everything a C app can show, the script can, and the app's tree
appears under `/mnt/ux/apps/NAME-N` like any other app's.

The example to start from is the To Do app, `/usr/glenda/todo/todo.rc`.
Others, each a whole app: `/9ux/test/uxkit/demo.rc` (a mail screen with
svg icons and styled text), `form.rc` (fields, a list, a table and a
confirm dialog), `widgets.rc` and `tools.rc`. The reference is
`/9ux/docs/protocols/uitree.md`; each node type's props, verbs and
events are in its spec, `/mnt/ux/apps/APPID/types/TYPE/spec`.

## Running one

    window -m -r 300 80 700 520 rc -c 'uxkit -d rc /usr/glenda/todo/todo.rc >[2]/tmp/todo.err'

`window -m` gives it a new window in this namespace (plain `window`
hangs when run from Run Command), and `-r x0 y0 x1 y1` places it.
uxkit names the app after the script: `todo.rc` is `todo-1` in
`/mnt/ux/apps`. To change an app, edit the script, close the app's
window (`echo close >/mnt/ux/apps/todo-1/win/main/ctl`, or `quit` on
the app's own ctl) and start it again. Closing the window doesn't end
the script, which is still reading events, so the old app stays in
`/mnt/ux/apps` with no window and the new one is `todo-2`.

When something goes wrong, the app's `trace` file lists the last ctl
lines and what each did, and a failing write's error names the line.
The script's and uxkit's errors go to the new window's console, which
the app draws over, so the command above keeps them in
`/tmp/todo.err`. The `>[2]` has to be inside the `rc -c '...'`: after
the whole `window` command it applies to `window`, which only starts the
window, and catches nothing. `uxkit -d rc SCRIPT` needs the `rc`;
`uxkit -d SCRIPT` starts nothing and says nothing. A ctl write that
fails (an unknown style word, say) makes nothing from that write, so
the window comes up empty or half built: look for `echo: write error`
in the err file, or `grep '^error' /mnt/ux/apps/todo-1/trace`.

## Building a window live

Before there's a script, a window can be built by hand, one write at a
time, as the uitree demo videos do. `uxkit -n NAME -s NAME` hosts an
empty app, posts its tree in `/srv/NAME`, and runs a client that only
has to stay up; mounting `/srv/NAME` gives you the app's own tree, where
`new`, `delete` and every prop file work (through `/mnt/ux` they don't).

    window -m -r 420 80 760 340 rc -c 'uxkit -d -n hello -s hello rc -c ''cat $ui/events >/tmp/hello.ev'' >[2]/tmp/hello.err'
    for(i in `{seq 100}) if(! test -e /srv/hello) sleep 0.1
    mkdir -p /n/hello
    mount /srv/hello /n/hello
    echo window main 'title=Hello' >/n/hello/ctl
    echo show >/n/hello/win/main/ctl

    w=/n/hello/win/main
    echo 'set . : v-flex size-full p=16 gap=12 bg=background' >$w/ctl
    echo 'new text msg text=''Hello from rc'' : text-xl font-bold' >$w/ctl
    echo 'new div row : h-flex gap=8' >$w/ctl
    echo 'new button row/ok tag=ok label=OK' >$w/ctl
    echo 'set row/ok ''label=Press me''' >$w/ctl
    echo 'Hello, 9front' >$w/msg/text
    echo delete row >$w/ctl
    cat $w/tree

The client logs every event to `/tmp/hello.ev`, so a click on screen,
or `echo click >/mnt/ux/apps/hello-1/win/main/row/ok/ctl`, can be read
back with a plain `cat`. `cat $w/tree >hello.tree` saves the window as a
document, and writing that to a window's `tree` file
(`cat hello.tree >$r/tree`) rebuilds it, so a script can start from what
was built live. `echo quit >/n/hello/ctl` ends the app and frees the
name; then `unmount /n/hello`.

## The window

    r=$ui/win/main
    echo window main 'title=''To Do''' 'size=360,420' >$ui/ctl
    echo 'set . : v-flex size-full p=10 gap=8 bg=background
    new text title text=''Things to do'' : text-lg font-bold
    new div add : h-flex items-center gap=6
    new input add/what tag=what placeholder=''Something to do'' : flex-1
    new button add/go tag=add label=Add' >$r/ctl

- `window NAME props` on `$ui/ctl` makes (or, the first time, claims)
  a window. The first one is `main`.
- `new TYPE PATH prop=value... : style` makes a node. PATH is relative
  to the node whose `ctl` you write, and the parent must exist. A
  node's directory is its PATH: `$r/add/what/value` is that input's text.
- `set PATH prop=value... : style` changes one. `delete PATH` removes
  one and everything under it.
- Several lines in one write happen together, or not at all.
- Quoting: the whole line is one rc word in single quotes, so a quote
  meant for uitree is doubled: `text=''Things to do''` reaches uitree as
  `text='Things to do'`.

**Types** you'll use: `div` (a box for layout), `text`, `button`,
`input`, `textarea`, `checkbox`, `switch`, `select`, `slider`, `list`,
`table`, `tabs` with `tab`, `styled-text`, `svg`, `spacer`,
`alert-dialog`. `ls /mnt/ux/apps/todo-1/types` lists them all.

**Style words** are flexbox and design tokens, as in Tailwind: `h-flex`,
`v-flex`, `flex-1`, `items-center`, `justify-end`, `gap=8`, `p=10`,
`w=176`, `h=96`, `size-full`, `border-1`, `border-color=border`,
`bg=background`, `bg=muted`, `bg=accent`, `text-sm`, `text-lg`,
`text-xl`, `font-bold`, `text-color=primary`. `cat $ui/style/words` lists
every word the host takes.

**Props as files.** Text-like props are files: write `$r/title/text`
to change a label's text, read `$r/add/what/value` to get an input's.
A list's `items` file is one `ID<TAB>label` line per item.

## Events

    cat $ui/events | while(l=`{read}){
        switch($l(1)){
        case click
            switch($l(2)){
            case add
                add
            }
        case submit
            add
        case change
            if(~ $l(2) done) count
        }
    }

A line is `EVENT TAG PATH attrs... seq=N`, so `$l(1)` is the event and
`$l(2)` the node's tag (set with `tag=`; a node without one reports its
nearest tagged ancestor's). Read through `cat`, which keeps each message
whole. Buttons send `click`; inputs send `change` as you type and
`submit` on Return; checkboxes, switches and selects send `change` with
`value=`. A div reports clicks if it's made with `on=click`.

The same events reach `/mnt/ux/apps/todo-1/events`, and a `click` written
there (`echo click >.../win/main/add/go/ctl`) is the same event as a
person's, with `via=ctl`.

## Things to know

- uxd lets other programs `set` and click, but not `new` or `delete`:
  only the app itself changes its own shape. A window you host with
  `uxkit -s` (Building a window live) is yours, so try a layout there,
  then put it in the script.
- A node's `bounds` file says where it was laid out, which helps when
  a layout looks wrong.
- The app's working directory is wherever it was started; `todo.rc`
  finds its own directory with `basename -d $0`.
