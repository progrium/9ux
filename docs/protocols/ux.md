# ux: `/mnt/ux`, uxd's registry and policy

**Protocol:** `ux 1.0` · **Server:** uxd (`/mnt/ux`, aggregating the
apps' trees) · **Conventions:** [README.md](README.md)

Every 9/UX application serves its windows and controls as a
[uitree](uitree.md) node tree over 9P (`win/NAME/...`). The on-screen UI
and a shell script see the same objects: reading a file gives a
control's current state, writing a command to its `ctl` acts on it the
way a click or a keystroke would, and reading its `events` follows what
happens to it. uxd finds the running apps and presents them together
under `/mnt/ux/apps`, deciding who may change what. This document is
the reference for that part: `/mnt/ux`, registration, rights, grants
and redaction. The apps' own trees are [uitree.md](uitree.md)'s.

(Before progrium/9ux#25 this document also defined an older app tree,
`windows/N/controls/ID`, which libux served and uxd took beside
uitree's. Every app now serves uitree's, and uxd takes only that.)

## Decisions

1. **The app owns the truth; uxd brokers.** (Design open question 2.)
   Each app's own 9P server, run by libux, is the only place its control
   state lives. uxd keeps no copy: it passes reads, writes and event
   streams through to the app, adding discovery (the `apps` directory and
   the `winid` map) and policy (rights, redaction). If uxd restarts, no
   app state is lost; apps register again.
2. **Only uxd talks to an app's server.** An app hands its server to uxd
   through a one-time `/srv` entry that uxd removes at once (see
   [Registration](#registration-with-uxd)), so the only way in from
   outside is through uxd and its policy. The app's server trusts what
   arrives over that connection.
3. **Reads are open, changes need rights.** Any client of uxd may read
   the tree, except values marked sensitive. Changing anything needs a
   right granted to the client's attach. Secrets (passwords) are served
   only to uxd, the app's one client, which serves them to no one.
4. **Everything is files and lines.** State files are snapshots; every
   change goes through a `ctl` command (or, for long text, a `value`
   write); every object has an `events` stream. All of it follows the
   shared [conventions](README.md).

## Registration with uxd

An app publishes its tree by handing its 9P server to uxd. libux does
all of this; it is written down so other implementations can do the
same.

1. The app makes a pipe, serves its tree on one end, and posts the other
   in `/srv` as `ux.$user.$pid.$nonce`, mode 0600, where `$nonce` is 16
   random hex digits.
2. It opens `/mnt/ux/register` for reading and writing, and writes one
   command:

   ```text
   register name=sketch srv=/srv/ux.glenda.123.0f3a9c2e1b7d4c55 [title=Sketch] [id=sketch-1] [win=9]...
   ```

   `id=` asks for a particular app ID (used when re-registering after
   uxd restarts); uxd grants it if it is free and its name part matches
   `name`. Otherwise uxd assigns `name-N`, so an app that restarts
   without `id=` gets a new `N`. `srv=` must name an entry directly in
   `/srv` whose name starts with `ux.` (`/srv/ux.*`, no further `/`);
   anything else fails with `bad value`.
3. uxd opens the `/srv` entry, removes it, attaches, and reads the app's
   `version`. Its first line must be `uitree 1.x`; anything else
   (another uitree major version, or the older `ux 1.0` app tree) fails
   the write with `version mismatch`. On success the write returns, and a read of the
   same fid returns the app ID and a newline.
4. The app keeps the fid open. Further commands on it: `window winid`
   and `unwindow winid` as windows open and close, and `title text`.
   uxd keeps the `winid` map from these. Before a successful `register`
   on the fid, these fail with `bad value: not registered`.
5. A second read of the fid blocks until the registration ends, then
   returns end of file (or an error, if uxd went away). The registration
   ends when the app closes the fid, when the app's 9P connection hangs
   up, or when uxd exits.

**When uxd restarts**, the app's blocked read fails. libux then waits
for `/srv/uxd.$user` to come back (retrying with backoff from 250 ms up
to 1 s), mounts that public service on `/mnt/ux` again (registering is
open to every attach, so the app needs no more than that), and registers again with `id=` set to its old
ID. Nothing in the app is lost, and its app ID normally doesn't change.

uxd also takes uitree's own form of the command, `register NAME
srv=PATH [id=APPID]`
([policy.md](https://github.com/progrium/scratch/blob/main/uitree/protocols/policy.md#registration)).
The app's tree under `apps/<appid>/` is uitree's (`win/NAME/...`,
[uitree.md](uitree.md)). uxd's `version` says `feature uitree`.

**Without uxd**, an app runs normally and is simply not visible in
`/mnt/ux`. For tests and debugging, libux can instead post its server
permanently as `/srv/ux.$user.$name` (environment `uxpublic=1`), which
anything can mount directly. That bypasses all policy and is never the
default.

## `/mnt/ux`: uxd's tree

uxd posts two entries in `/srv`:

- `/srv/uxd.$user` — the **public** service. Attaching with an empty
  aname gives the `read` right only. Attaching with a grant token as the
  aname gives that grant's rights.
- `/srv/uxd.$user.admin` — the **session** service: every right,
  including `admin`. The session's startup mounts this one at `/mnt/ux`,
  so the user's own shells can drive their apps.

```text
/mnt/ux/
    version            r    ux 1.0, features
    rights             r    this attach's rights, e.g. "read activate"
    register           rw   app registration (above); open to every attach
    windows            r    winid to app map: "window win=9 app=sketch-1" per line
    events             r    stream: apps and windows registering and leaving
    apps/
        <appid>/       the app's tree, passed through (above)
    grants/            only on attaches with the admin right
        new            rw   mint a grant
        list           r    the grants
        ctl            rw   revoke
```

`/mnt/ux/events`:

| Event | Attributes | When |
|---|---|---|
| `register` | `app`, `name` | An app registered |
| `unregister` | `app` | An app's registration ended |
| `window` | `win`, `app` | A window was mapped to an app (`app` absent: unmapped) |

uxd passes the app's files through unchanged: the same contents, the
same `seq` numbers, the same errors. It adds only what the rights below
require. Each open of a file under `apps/` is one open of the app's
file, so every subscriber has its own queue in the app, and a stalled
reader of `/mnt/ux` stalls only itself.

## Rights

| Right | Allows |
|---|---|
| `read` | Reading every file, except the values of `sensitive` nodes, `trace` and `clip`. Every attach has it |
| `sensitive` | Reading the values of nodes marked `sensitive`, and those values in events; the app's `trace` and `clip` |
| `activate` | `ctl` verbs marked `activate`: pressing, choosing, focusing, scrolling, invoking menu actions, `front`, `close`, `quit` |
| `edit` | `ctl` verbs marked `edit`, and writing `value` files: changing text, renaming, moving icons |
| `keys` | Verbs marked `keys` (typing into a control as raw keyboard input; none in 1.0) |
| `clipboard` | Reserved for the typed clipboard service |
| `admin` | The `grants/` directory |

uxd decides what a write needs from the uitree tree it passes through
(policy.md, Rights):

- A `ctl` write anywhere (the app's, a window's, a node's, `over/`'s)
  is checked line by line against that `ctl`'s own help (`verb class`
  lines, read once per file and cached; an unlisted verb, or one whose
  class is `-`, is refused). Nothing is forwarded if any line is
  refused. The lines of a here-value (`prop=<<WORD` up to `WORD`) are a
  value, not commands.
- Verbs of class `author` (`new`, `delete`, `tree`, `window`, `begin`,
  ...) are refused on every attach, the session's included: uxd holds
  the host's whole tree, so its shape stays the app's own.
- Other writes need `edit` for a node's `value` or a window's `bounds`,
  and are refused otherwise, on every attach. Create, remove and wstat
  are refused everywhere under `/mnt/ux`.

Refusals return `permission denied`.

**Sensitive and secret nodes.** A node's flags are words on the first
line of its `tree` document. A node flagged `secret` (a password field)
reads empty in `value`, `items`, `rows` and `query`, on every attach.
A node flagged `sensitive` needs the `sensitive` right for those; without
it, opening them fails with `permission denied`. Event lines from a
secret node, and from a sensitive one without the right, lose `value=`,
`sel=`, `item=`, `items=`, `row=` and `query=` and gain `redacted=on`,
placed before `seq=`, which stays last, so watchers still know it
changed.

Display focus is not authority: a client's rights come only from how it
attached, never from which window has focus.

### Grants

On an admin attach, a grant is made by opening `grants/new`, writing

```text
grant rights=activate,edit [app=pattern] [note=text]
```

and reading back the token (32 hex digits). `app=` limits the grant to
apps whose ID or name matches a pattern with `*` wildcards (default:
all). A client then attaches to `/srv/uxd.$user` with the token as its
aname:

```rc
mount /srv/uxd.$user /n/ux 0f3a9c2e1b7d4c55e1a2b3c4d5e6f708
```

`rights=` may name any right except `admin`, which comes only from the
session service; a grant asking for it fails with `bad value`. A
client's `rights` file lists its rights only, not the grant's `app=`
scope.

`grants/list` lists `grant token=... rights=... app=... note=...` per
line. `grants/ctl` accepts `revoke token`; attaches using a revoked
token keep only `read`, starting with their next request. uxd keeps
grants in `$home/lib/ux/grants` (mode 0600), so they survive restarts.

Policy is a uxd matter: what crosses a namespace or machine boundary is
decided by which uxd service is mounted there. Export or mount the public
service (with a token if needed) for anything less trusted than the
user's own session; never export the admin service.

## Versions and features

uxd's `version` reads `ux 1.0` and its features: `grants` (the
`grants/` directory and token attaches) and `uitree` (it takes uitree
trees). An app's own `version` is uitree's ([uitree.md](uitree.md)).

## Examples in rc

With a libux app:

```rc
ls /mnt/ux/apps
cat /mnt/ux/windows                 # winid to app
a=/mnt/ux/apps/sample-1/win/main
cat $a/name/value
cat $a/save/events &
echo click >$a/save/ctl
echo 'set name ''value=hello, world''' >$a/ctl
```

From a less trusted namespace, with no token:

```rc
mount /srv/uxd.$user /n/ux
cat /n/ux/rights                    # read
echo click >/n/ux/apps/sample-1/win/main/save/ctl
# write error: permission denied
```

## Changes

| Version | Change |
|---|---|
| 1.0 | First version |
| 1.0 | The older `windows/N/controls/ID` app tree is gone; apps' trees are uitree's (no version bump: no app served the old one) |
