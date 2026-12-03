# rc for bash users

rc is Plan 9's shell, and the only shell here. It looks like sh at a
glance and differs in most details. This is what changes, then a table
of bash habits and their rc spellings. The full reference is rc(1);
`/sys/doc/rc.ms` is Tom Duff's paper, if the system has it.

## The big differences

**Quoting is single quotes only.** There are no double quotes and no
backslash escapes. Inside quotes everything is literal, `$` included,
and a quote is written twice:

    echo 'it''s $5'            # it's $5
    echo 'line one
    line two'                  # a newline inside quotes is fine

**Variables are lists.** Every variable is a list of words, and a list
is never split again after it's made, so there's no word splitting and
no need to quote `$x` to protect spaces.

    x=(a b 'c d')
    echo $#x                   # 3: the number of elements
    echo $x(3)                 # c d: one element, from 1
    echo $x(2-)                # b c d: elements 2 to the end
    echo $"x                   # a b c d: joined with spaces, one word
    y=()                       # the empty list; $#y is 0
    echo $#undefined           # 0: unset is the same as empty

**`^` joins words.** It's explicit concatenation. A word next to a
variable is joined to it for you, but not to another variable:

    f=main
    echo $f.c                  # main.c (free carets)
    echo $f^_test.c            # main_test.c
    echo (a b)^.c              # a.c b.c: pairwise with a list
    echo $a^$b                 # needs the ^

**Command substitution is `` `{cmd} ``**, and it splits the output on
spaces, tabs and newlines into a list. To keep lines whole, name
the separators between the backquote and the brace:

    files=`{ls}
    nl='
    '
    lines=`$nl{cat list.txt}    # one element per line

**`=` in an argument must be quoted.** `echo a=b` is a syntax error
(rc reads it as an assignment). Quote it: `echo 'a=b'`. This matters
for 9/UX, whose ctl lines are full of `name=value`:

    echo set name 'value=hello' >ctl
    echo set name 'value=''hello, world''' >ctl   # the file gets: set name 'value=hello, world'

**Status is a string.** `$status` is empty for success and the error
string otherwise, such as `rm 2131: file does not exist`. There are
no numeric exit codes and no `$?`.

**Conditions use `~` and `test`.** `~ subject pattern...` succeeds if
the subject matches any pattern (shell globs, not regular
expressions, and never quoted patterns unless you mean them literally):

    if(~ $1 -v --verbose) echo verbose
    if(~ $f *.c) echo C source
    if(~ $#* 0) echo no arguments
    if(! ~ $x '') echo x is not empty
    if(test -d $d) echo directory

## Control flow

    if(cond) cmd               # one command, or a { } block
    if not cmd                 # the else, on its own line, right after
    
    if(test -e $f){
        echo found
    }
    if not {
        echo missing
    }
    
    for(f in *.c) echo $f
    for(i in `{seq 1 10}) echo $i
    for(a) echo $a             # over $*, the arguments
    
    while(! test -e /tmp/ready) sleep 0.2
    
    switch($1){
    case -h --help
        echo usage
    case *.txt
        echo text
    case *
        echo other
    }
    
    fn greet { echo hello $1 }  # functions take $1, $*, $#*
    greet world

There's no `elif`: write `if not if(...)`. There's no `break`; use a
flag variable, or `exit` inside `@{ }`. `&&`, `||` and `!` work as in
sh. `{ }` groups commands in this shell, `@{ }` runs them in a
subshell, so a `cd` in one doesn't last.

## Redirection

    cmd >file                  # standard output
    cmd >>file                 # append
    cmd <file
    cmd >[2]file               # standard error to a file
    cmd >[2=1]                 # standard error to where output goes
    cmd >[2]/dev/null          # discard errors
    cmd >file >[2=1]           # both into file (order: >file first)
    cmd <>[3]file              # open read-write on fd 3
    cmd <{other}               # other's output as a file name (process substitution)
    cmd <<'EOF'                # a here document; quote the word to stop $ expansion
    text
    EOF

## bash to rc

| bash | rc |
|---|---|
| `"$x"` | `$x` (no quoting needed) |
| `"hello $name"` | `'hello '^$name` or `hello $name` (two words, as echo prints them) |
| `$(cmd)` | `` `{cmd} `` |
| `x="a b"` | `x='a b'` (one element) or `x=(a b)` (two) |
| `arr=(a b); ${arr[0]}` | `arr=(a b); $arr(1)` |
| `${#arr[@]}` | `$#arr` |
| `"$@"` / `$#` | `$*` / `$#*` |
| `$?` | `$status` (a string; empty is success) |
| `export X=1` | `X=1` (every variable is in the environment) |
| `X=1 cmd` | `X=1 cmd` (the same) |
| `if [ "$a" = "$b" ]; then ... fi` | `if(~ $a $b){ ... }` |
| `if [ -f f ]; then ... else ... fi` | `if(test -f f) ...` then `if not ...` |
| `[[ $f == *.c ]]` | `~ $f *.c` |
| `[ -z "$x" ]` | `~ $#x 0` or `~ $x ''` |
| `for f in *; do ...; done` | `for(f in *){ ... }` |
| `while read line; do ...; done <f` | `cat f | while(l=`{read}){ ... }` (`l` is the line's words) |
| `case $x in a) ...;; esac` | `switch($x){ case a; ... }` |
| `f() { ...; }` | `fn f { ... }` |
| `cmd 2>/dev/null` | `cmd >[2]/dev/null` |
| `cmd 2>&1` | `cmd >[2=1]` |
| `cmd &>file` | `cmd >file >[2=1]` |
| `$((a + b))` | `` `{echo $a + $b | hoc} `` |
| `cmd &; wait $!` | `cmd &; wait $apid` |
| `$$` | `$pid` |
| `source f` / `. f` | `. f` |
| `which cmd` / `type cmd` | `whatis cmd` |
| `echo -e 'a\tb'` | `echo 'a	b'` (type the tab), or `awk 'BEGIN{printf "a\tb\n"}'` |
| `printf` | `awk 'BEGIN { printf ... }'`; there's no printf command |
| `head -n 5` | `sed 5q` |
| `tail -n 5` | `tail -5` |
| `find . -name '*.c'` | `walk -f . | grep '\.c$'` |
| `sed -i 's/a/b/' f` | `sed 's/a/b/' f >/tmp/x && mv /tmp/x f` (no -i), or the edit tool |
| `grep -q` | `grep -s` |
| `grep -r pat dir` | `grep -n pat `{walk -f dir}` |
| `ls -F` | `ls -p` (names only) or `ls -l` |
| `ps aux` / `kill PID` | `ps` / `echo kill >/proc/PID/note` |
| `pkill name` | `kill name | rc` (kill prints the commands) |
| `timeout 5 cmd` | `cmd & pid=$apid; sleep 5; echo kill >/proc/$pid/note` |
| `env` | `ls /env`, or `whatis` for everything rc knows |
| `cd -` | (none) |
| `$HOME`, `$PATH`, `$USER` | `$home`, `$path` (a list), `$user` |
| `~/x` | `$home/x` |
| `od -c`, `hexdump` | `xd -c`, `xd` |

## Things that bite

- **`=` anywhere in a word is an assignment or a syntax error**: quote
  `'k=v'`. `echo a=b` fails; `echo 'a=b'` works.
- **`#` starts a comment anywhere outside quotes**, even inside a word:
  `echo a#b` prints `a`. Quote it: `echo 'a#b'`.
- **A pattern is quoted if you mean it literally.** `~ $x '*'` tests for
  a lone star; `~ $x *` matches anything.
- **`if not` must follow the `if` directly**, with nothing between.
- **Globs that match nothing stay as they are**, as in sh: `ls *.foo`
  passes `*.foo`. Check with `test -e`.
- **`` `{} `` splits on spaces**, so a file name with a space becomes two
  words. Split on newlines alone (`` `$nl{cmd} ``, as above) for one per line.
- **`read` reads one line from standard input**, and `` l=`{read} `` gets
  its words. On a 9P stream such as an `events` file, read through a pipe
  from `cat`, which keeps each message whole.
- **There is no `$((...))`.** Use `hoc` or `awk` for arithmetic, and
  `seq` for ranges.
- **`$x(2-)`** is everything from the second element; `$x(2-3)` is a range.

## The system's own tools

9front's commands live in `/bin`, and most take fewer flags than GNU's.
`ls /bin` lists them. Some worth knowing: `walk` (find), `du -a`,
`grep`, `sed`, `awk`, `tr`, `sort`, `uniq`, `comm`, `cmp`, `diff`,
`wc`, `xd`, `hoc` (arithmetic), `seq`, `date`, `sleep` (seconds, with a
fraction), `basename` and `basename -d` (dirname), `cleanname`,
`mkdir -p`, `rm -rf`, `cp -r`, `tar`, `ns` (the namespace), `bind`,
`mount`, `ps`, `kill`, `plumb`, `window`, `wc`. `man` isn't available
here, and neither are bash, python or a compiler.
