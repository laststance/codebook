import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { BASH_DEBUG_HELPER } from '../bashDebugHelperPath'
import { scanBashLines } from '../utils/scanBashLines'

import {
  BASHES,
  folderWith,
  runPlainly,
  runUnderDebugger,
} from './utils/bashUnderDebugger'

/** Scripts that change the shell the debugger works in, or read something it could change. Each is paused on every command. */
const SCRIPTS: ReadonlyArray<{
  what: string
  lines: string[]
  files?: Record<string, string>
  /** How long each pause lasts. */
  pauseMs?: number
}> = [
  {
    // `"$1o"` is `$1` with an o behind it; the debugger looked for a variable of that name, and Bash ended the script.
    what: 'builds the names of its commands under set -eu',
    lines: [
      'set -eu',
      'set -- ech tru',
      '"$1o" test',
      '"${2}e" && "$1"o "${1}o"',
      'tool=printf',
      '$tool "%s\\n" plain; "$tool" "%s\\n" quoted; "${tool}" "%s\\n" braces',
      '"${missing:-echo}" default',
      'words=(echo "a  b" c); "${words[@]}"; ${words[*]}',
      './"$1"o 2>/dev/null || echo "no such file"',
      '"$3" 2>/dev/null',
      'echo never',
    ],
  },
  {
    what: 'runs other code through eval, in functions and with its own lines',
    lines: [
      'eval "$(printf \'one() { echo one; }\\nPATH_COPY=$PATH\\n\')"',
      'one; echo "${PATH_COPY%%:*}"',
      "eval 'for i in 1 2; do",
      '  echo "in eval $i"',
      "done'",
      'define() { eval "$1() { echo \\"$1 \\$*\\"; return 3; }"; }',
      'define made; made x y; echo "$?"',
      'command eval "echo command"; "ev"al "echo quoted"; e=eval; $e "echo by value"',
      'eval \'false\'; echo "$? ${PIPESTATUS[*]}"',
      "eval 'exit 4'",
    ],
  },
  {
    what: 'sets handlers for signals, errors and its end, which call functions and read files',
    lines: [
      'set -E',
      'count=0',
      'note() { count=$((count + 1)); echo "$1 $count"; }',
      "trap 'note err' ERR",
      "trap 'note usr' USR1",
      "builtin trap 'note end; . ./late.sh; late' EXIT",
      'false',
      'kill -USR1 $$; echo "after usr"',
      '(trap - ERR; false; echo "in a subshell $?")',
      'trap -p USR1',
      'trap - ERR; false',
      'exit 5',
    ],
    files: { 'late.sh': 'late() {\n  echo "late $count"\n}\n' },
  },
  {
    what: 'moves, copies and removes its own files while it runs',
    lines: [
      '. ./part.sh; part',
      'mv part.sh kept.sh; echo "part() { echo other; }" > part.sh; . ./part.sh; rm part.sh; mv kept.sh part.sh',
      'part',
      'cp part.sh copy.sh; . ./copy.sh; rm copy.sh; part',
      'mkdir sub; mv part.sh sub; cd sub; . ./part.sh; part',
      'cd ..; mv run.sh elsewhere.sh; echo "moved"; mv elsewhere.sh run.sh',
      'part; echo "$PWD" | grep -c .',
    ],
    files: { 'part.sh': 'part() {\n  echo "part of ${BASH_SOURCE[0]}"\n}\n' },
  },
  {
    // Bash 3.2 pauses before `grep` while it still builds the pipeline: the list of the locals waited for the loop, and the loop for this pause.
    what: 'pipes a loop into a loop over several rows, in a function',
    lines: [
      'total() {',
      '  local sum=0 n',
      '  for n in 1 2 3; do echo "$n"; done |',
      '    while read -r n; do echo "$((n * 2))"; done |',
      '    grep -v 4 |',
      '    sort -n',
      '}',
      'x=$(total)',
      'echo "$x ${PIPESTATUS[*]}"',
      'total | { . ./last.sh; tail -n 1 | show; }',
      'echo "${PIPESTATUS[*]}"',
    ],
    files: { 'last.sh': 'show() {\n  sed "s/^/last: /"\n}\n' },
  },
  {
    what: 'unsets PWD, HOME, PATH, OLDPWD, LINENO and IFS under set -u',
    lines: [
      'set -u',
      'unset PWD',
      'echo one',
      'unset HOME PATH OLDPWD IFS',
      'echo two',
      'unset LINENO',
      'echo three',
    ],
  },
  {
    what: 'keeps values of its own in LINENO and unsets FUNCNAME under set -u',
    lines: [
      'set -u',
      'say() { echo "said $1"; }',
      'say one',
      'unset FUNCNAME',
      'say two',
      'unset LINENO',
      'LINENO=third',
      'say three',
      'LINENO=12345678901',
      'say four',
    ],
  },
  {
    what: 'changes IFS to a slash, a digit, a bar, letters and nothing',
    lines: [
      'list="a b/c1d|e"',
      'show() { printf "<%s>" "$@"; echo; }',
      'IFS=/; show $list',
      'IFS=1234567890; show $list',
      "IFS='|'; show $list",
      'IFS=gor; show $list',
      'IFS=; show $list',
      'all=(a "b c" d)',
      'show "${all[@]}"',
      'show "${all[*]}"',
      'unset IFS; show $list',
    ],
  },
  {
    what: 'makes IFS, REPLY and TMOUT readonly',
    lines: [
      "readonly IFS=$'\\n\\t'",
      'REPLY=kept',
      'readonly REPLY',
      'TMOUT=30; readonly TMOUT',
      'f() { local inside="x y"; echo $inside "$REPLY"; }',
      'f',
      'echo $?',
    ],
  },
  {
    what: 'changes LC_ALL, with text that is not valid in it',
    lines: [
      'text="日本語 é"',
      'echo "${#text}"',
      'LC_ALL=C; echo "${#text}"',
      'f() { local word="$1"; echo "${word:0:2}"; }',
      'f "$text"',
      'LC_ALL=en_US.UTF-8; echo "${#text}"',
    ],
  },
  {
    what: 'goes into a folder and removes it',
    lines: [
      'set -eu',
      'here=$PWD',
      'mkdir gone',
      'cd gone',
      'rmdir ../gone',
      'echo "still ${PWD#"$here"/}"',
      '. "$here/lib.sh"',
      'say end',
      'cd "$here"',
    ],
    files: { 'lib.sh': 'say() {\n  echo "said $1"\n}\n' },
  },
  {
    what: 'gives its functions the names of builtins',
    lines: [
      'printf() { echo "my printf $1"; }',
      'read() { echo "my read"; }',
      'local() { echo "my local"; }',
      'exit() { echo "my exit $1"; }',
      'return() { echo "my return"; }',
      'eval() { echo "my eval"; }',
      'set() { echo "my set"; }',
      'export() { echo "my export"; }',
      ':() { echo "my colon"; }',
      'printf x',
      'false | true',
      'exit 3',
      ': done',
      'builtin exit 4',
    ],
  },
  {
    what: 'waits longer at a pause than its TMOUT',
    lines: ['TMOUT=1', 'echo one', 'echo two'],
    pauseMs: 1_300,
  },
  {
    what: 'exports everything and lists its environment',
    lines: [
      'set -a',
      'one=1',
      'true | true',
      '. ./lib.sh',
      'env | grep -c codebook',
      'env | grep -c "^one="',
      'export -p | grep -c codebook; declare -x | grep -c codebook',
      'set +a',
      'bash -c "echo inner \\$one"',
    ],
    files: { 'lib.sh': 'two=2\n' },
  },
  {
    what: 'reads $_, PIPESTATUS and BASH_REMATCH after each command',
    lines: [
      'echo "first ${_##*/}"',
      'echo a b >/dev/null; echo "$_"',
      '[[ abc =~ b(.) ]]',
      'echo "${BASH_REMATCH[1]}"',
      'true | false | true',
      'echo "${PIPESTATUS[@]}"',
      'mkdir folder',
      'echo "$_"',
      'false | true',
      '. ./lib.sh || echo "said no"',
      'echo "$_ $?"',
    ],
    files: { 'lib.sh': 'echo "${PIPESTATUS[@]}"\nreturn 3\n' },
  },
  {
    what: 'sets an ERR trap that functions inherit, under pipefail',
    lines: [
      'set -E -o pipefail',
      `trap 'echo "failed: $BASH_COMMAND ($?) at $LINENO"' ERR`,
      'f() { false; echo "in f"; }',
      'f',
      'true | false',
      'g() { local x=1; return 5; }',
      'g',
      'if false; then echo no; fi',
      'echo end',
    ],
  },
  {
    what: 'ends at a failing command of a function under set -euo pipefail',
    lines: [
      'set -euo pipefail',
      'trap \'echo "left with $?" >&2\' EXIT',
      'f() { local part; part=$(false | true); echo "$part"; }',
      'f || echo "caught"',
      'f',
      'echo never',
    ],
  },
  {
    what: 'turns on noclobber, noglob, nullglob, failglob and posix names',
    lines: [
      'set -C',
      'echo a >new',
      'echo b >new || echo "kept $(cat new)"',
      'shopt -s nullglob failglob nocasematch extglob',
      'echo none',
      'set -f; echo *; set +f',
      'POSIXLY_CORRECT=1',
      'f() { local a="x y"; echo "$a"; }',
      'f',
    ],
  },
  {
    what: 'expands aliases',
    lines: [
      'shopt -s expand_aliases',
      "alias say='echo said'",
      "alias exit='echo no exit'",
      'say it',
      'true | true',
      'exit',
    ],
  },
  {
    what: 'moves its outputs with exec, also through tee',
    lines: [
      'exec 3>&1',
      'exec > >(sed "s/^/tee: /")',
      'echo one',
      'exec 1>&3 3>&-',
      'sleep 0.3',
      'echo two',
      'exec 2>&-',
      'echo three',
      'exec 2>errors',
      'echo four >&2; cat errors',
      'exec printf "%s\\n" last',
    ],
  },
  {
    what: 'reads files with every form of the source command',
    lines: [
      '. ./lib.sh',
      'source ./lib.sh a b',
      'builtin . ./lib.sh',
      'command source ./lib.sh',
      '\\. ./lib.sh',
      'mark=1 . ./lib.sh',
      'run() { "$@"; }',
      'run source ./lib.sh',
      'load=source; $load ./lib.sh',
      "eval '. ./lib.sh'",
      '( . ./lib.sh; hello subshell )',
      'text=$(. ./lib.sh; hello substitution); echo "$text"',
      '. ./missing.sh || echo "missing: $?"',
      '. ./broken.sh || echo "broken: $?"',
      'hello end',
      'echo "$#"',
    ],
    files: {
      'lib.sh': 'hello() {\n  echo "hello $1 $#"\n}\n',
      'broken.sh': 'echo before\nif\n',
    },
  },
  {
    what: 'starts background jobs and waits for them',
    // Pauses may change which job ends first. So each job writes to its own file, and the last one started is waited for by its number: a
    // plain "wait" alone leaves that one in Bash's list of jobs if it ended before the others.
    lines: [
      'job() { sleep 0.0$1; echo "job $1" > "job$1"; }',
      'job 1 & first=$!',
      'wait "$first"; echo "$?"',
      'job 2 & job 5 & job 9 &',
      'wait "$!"; wait',
      'cat job1 job2 job5 job9',
      'echo "$(jobs -p | wc -l | tr -d " ")"',
      '(exit 7) & wait $!; echo "$?"',
    ],
  },
  {
    what: 'reads the codes of long pipelines, also of equal commands, and $! after them',
    lines: [
      'sleep 0.05 & job=$!',
      'false | true | false | true | (exit 9) | true | false | true',
      'echo "${PIPESTATUS[@]} $? $LINENO"',
      'true | false | true',
      'echo "${PIPESTATUS[@]} $?"',
      'echo in | { cat | cat | cat; }; echo "${PIPESTATUS[@]}"',
      '! false | true; echo "${PIPESTATUS[@]} $?"',
      '[ "$job" = "$!" ] && wait "$!"; echo "$?"',
    ],
  },
  {
    // Bash 3.2 forgets the first commands of a pipeline when the debugger starts a process before the last one.
    what: 'ends at a pipeline over rows with a comment in it, after a background job, under set -eo pipefail',
    lines: [
      'true &',
      'wait',
      'trap "echo left" EXIT',
      'false | true; echo "${PIPESTATUS[*]}"',
      'set -eo pipefail',
      'false |',
      '  # nothing here',
      '',
      '  true',
      'echo never',
    ],
  },
  {
    // Their values are emptied for a moment while Bash lists the locals.
    what: 'keeps secrets in references, read-only variables, numbers and texts with blanks',
    lines: [
      'other="a value" i=0 list=(p q r s)',
      'keep() {',
      '  declare -n token=other 2>/dev/null',
      "  declare -n next_token='list[i++]' 2>/dev/null",
      '  local -r fixed_secret=x',
      '  local -i session=4',
      '  local pass=" a  b " cookie',
      '  echo "$other ${token-} $fixed_secret $session $pass ${cookie-unset}"',
      '}',
      'keep; echo "$other $i ${list[*]}"',
      'gather() {',
      '  local -i session=4',
      '  local pass=" a  b " cookie',
      '  echo "$session $pass ${cookie-unset}"',
      '}',
      'gather',
    ],
  },
  {
    // Under set -e the attempt to empty a read-only variable ended the script.
    what: 'keeps a read-only secret in a function under set -e',
    lines: [
      'set -e',
      'deploy() {',
      '  local -r token=abc',
      '  local target=here',
      '  echo "deploying to $target"',
      '}',
      'deploy',
      'echo done',
    ],
  },
  {
    // The line that asks for the places of functions ends with a slash.
    what: 'reads a file of functions while IFS is a slash and a blank',
    lines: [
      'IFS=" /"',
      '. ./lib.sh',
      'hello x',
      'IFS=/; . ./lib.sh',
      'hello y',
    ],
    files: { 'lib.sh': 'hello() {\n  echo "hello $1"\n}\n' },
  },
  {
    // To read such a variable runs what stands in the brackets.
    what: 'makes references of variables that Bash keeps',
    lines: [
      'i=0; a=(zero one two)',
      'unset BASH_SUBSHELL BASHPID FUNCNAME',
      "declare -n BASH_SUBSHELL='a[i++]' BASHPID='a[i++]' FUNCNAME='a[i++]'",
      'say() { echo "$1 $i"; }',
      'say one',
      '(say two)',
      'echo "$i"',
    ],
  },
  {
    what: 'uses getopts, shift, select-free loops and a here-document',
    lines: [
      'set -- -a -b value rest',
      'while getopts ab: option; do echo "$option ${OPTARG-}"; done',
      'shift $((OPTIND - 1)); echo "$1 $#"',
      'for ((i = 0; i < 2; i++)); do echo "$i"; done',
      'while read -r line; do echo "<$line>"; done <<TEXT',
      '  two words ',
      'TEXT',
      'until [ "${n:=0}" -ge 2 ]; do n=$((n + 1)); done; echo "$n"',
    ],
  },
]

/** The scripts' own name for the shell differs in messages between versions, never between the two runs. */
for (const bash of BASHES)
  for (const { what, lines, files = {}, pauseMs = 0 } of SCRIPTS) {
    // A debugger that changes the result would explain a run the learner never gets; each of these changed one before.
    test(
      `${bash.label} gives the same output and exit code paused on every line of a script that ${what}`,
      { skip: bash.skip },
      async () => {
        // Arrange
        const text = ['#!/bin/bash', ...lines, ''].join('\n')
        const all = { ...files, 'run.sh': text }
        const alone = await folderWith(all)
        const paused = await folderWith(all)
        const commandLines = (source: string): number[] =>
          (scanBashLines(source) ?? []).flatMap((line, index) =>
            line.kind === 'command' ? [index + 1] : [],
          )

        // Act
        const plain = await runPlainly({
          bash: bash.path,
          folder: alone.folder,
          script: 'run.sh',
        })
        const debugged = await runUnderDebugger({
          bash: bash.path,
          folder: paused.folder,
          script: 'run.sh',
          breakpoints: Object.fromEntries(
            Object.entries(all).map(([name, source]) => [
              name,
              commandLines(source),
            ]),
          ),
          async onPause(pause) {
            for (const scope of [
              'Script variables',
              'Locals',
              'Arguments',
              'Shell',
              'Globals and Callers',
              'Environment',
            ])
              await pause.scope(scope)
            await new Promise((resolve) => setTimeout(resolve, pauseMs))
          },
        })
        await alone.dispose()
        await paused.dispose()

        // Assert
        const sameFolder = (output: string): string =>
          output.replaceAll(alone.folder, paused.folder)
        assert.equal(debugged.stdout, sameFolder(plain.stdout))
        assert.equal(debugged.stderr, sameFolder(plain.stderr))
        assert.equal(debugged.exitCode, plain.exitCode)
        assert.ok(debugged.stops.length > 2)
      },
    )

    // The same for a learner who walks through the script: while a step is open, every command passes the debugger. The editor reads the
    // values at each pause: in Bash 3.2 that made a pipeline forget the exit codes of its first commands.
    test(
      `${bash.label} gives the same output and exit code stepped into at every command of a script that ${what}`,
      { skip: bash.skip },
      async () => {
        // Arrange
        const all = {
          ...files,
          'run.sh': ['#!/bin/bash', 'true', ...lines, ''].join('\n'),
        }
        const alone = await folderWith(all)
        const paused = await folderWith(all)
        const run = { bash: bash.path, script: 'run.sh' }

        // Act
        const plain = await runPlainly({ ...run, folder: alone.folder })
        const debugged = await runUnderDebugger({
          ...run,
          folder: paused.folder,
          breakpoints: { 'run.sh': [2] },
          async onPause(pause) {
            await pause.scope('Locals')
            return 'stepIn'
          },
        })
        await alone.dispose()
        await paused.dispose()

        // Assert
        const sameFolder = (output: string): string =>
          output.replaceAll(alone.folder, paused.folder)
        assert.equal(debugged.stdout, sameFolder(plain.stdout))
        assert.equal(debugged.stderr, sameFolder(plain.stderr))
        assert.equal(debugged.exitCode, plain.exitCode)
        assert.ok(debugged.stops.length > 2)
      },
    )
  }

// Every process the debugger started inside its trap cost a script something: Bash 3.2 forgot the pipeline it was building, and with that its exit codes.
test('the half of the debugger that runs in the script starts no process', () => {
  // Arrange
  const rows = readFileSync(BASH_DEBUG_HELPER, 'utf8')
    .split('\n')
    .filter((row) => !/^\s*#/.test(row))
  /** `$( … )`, backticks, `<( … )`, `( … )`, a pipeline, a background job, and a program by its path. */
  const STARTS_PROCESS =
    /\$\((?!\()|`|[<>]\(|(?:^\s*|[;&|{]\s*)\((?!\()|[^|"')*]\s\|\s|[^&>]\s&\s*(?:$|;)|\/(?:usr|bin)\//

  // Act
  const starting = rows.filter((row) => STARTS_PROCESS.test(row))

  // Assert
  assert.ok(rows.length > 200)
  assert.deepEqual(starting, [])
  assert.equal(STARTS_PROCESS.test('  x=$(builtin pwd)'), true)
  assert.equal(STARTS_PROCESS.test('  (builtin set -e)'), true)
  assert.equal(STARTS_PROCESS.test('  builtin trap -p | read'), true)
})
