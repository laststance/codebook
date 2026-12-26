import assert from 'node:assert/strict'
import { test } from 'node:test'

import { compareBashCommand } from '../utils/compareBashCommand'

/** Rows of a script with the command Bash prints for them; where 3.2 and 5.3 differ, that of 3.2. */
const PRINTED: ReadonlyArray<[rows: string[], command: string]> = [
  [['  if ! grep -q x "$f" 2>&1; then'], 'grep -q x "$f" 2>&1'],
  [['for ((i = 0; i < 2; i++)); do'], '((i = 0))'],
  [['IFS=$\'\\n\' read -r a b <<< "x y"'], 'IFS=\'\n\' read -r a b <<< "x y"'],
  [['printf $\'tab\\t%s\' "$a"'], 'printf \'tab\t%s\' "$a"'],
  [['echo $"translated" x'], 'echo "translated" x'],
  [['part="$home/file.$$"; echo'], 'part="$home/file.$$"'],
  [['files=( # first', '  a # one', '  "b c"', ')'], 'files=(a "b c")'],
  [['>out.txt echo redirected'], 'echo redirected > out.txt'],
  [['set -- a; for word; do'], 'for word in "$@"'],
  [['echo one \\', '  two'], 'echo one two'],
  [['>out.txt'], ' > out.txt'],
  [['1>out.txt'], '> out.txt'],
  [['0</dev/null'], '< /dev/null'],
  [['0<<<"$x" 1>>out.txt'], '<<< "$x" >> out.txt'],
  [['2>/dev/null >>"$log"'], '2> /dev/null >> "$log"'],
  [['type -t say &>/dev/null'], 'type -t say >&/dev/null'],
  [['echo refused >&2'], 'echo refused 1>&2'],
  [['cat <<END >"$page"', 'text', 'END'], 'cat  > "$page" <<END\ntext\nEND\n'],
  [["awk '{ print \\", "  $1 }' file"], "awk '{ print \\\n  $1 }' file"],
  [['case "$a" in x*) echo star ;; esac'], 'case "$a" in '],
  [['text="$(', '  echo inner', ')"'], 'text="$(\n  echo inner\n)"'],
  [['coproc cat'], 'cat'],
  [['coproc READER { read -r x; cat; }'], 'read -r x'],
  [['coproc READER while read -r x; do'], 'read -r x'],
]

// A stop on any of these lines would never pause if Bash's own spelling of the command counted as another command.
test('a command is found on its line although Bash prints it differently', () => {
  // Act
  const lost = PRINTED.filter(
    ([rows, command]) => compareBashCommand(command, rows) !== 'same',
  )

  // Assert
  assert.deepEqual(lost, [])
})

// Each of these commands ran under the number of the line beside it, from an eval or as the call of a function.
test('a command of another text is not taken for the line that has its number', () => {
  // Act
  const compared = [
    compareBashCommand('echo b', ['echo two']),
    compareBashCommand('echo b', ['echo banana']),
    compareBashCommand('echo b', ['echo "b c"', 'echo b c']),
    compareBashCommand('echo "$a"', ["echo '$a'"]),
    compareBashCommand('code_limited "$left" git "$@"', [
      `eval "$(sed -n '/^code_limited() {$/,/^}$/p' scripts/dw)"`,
    ]),
    compareBashCommand('die "no branch"', [
      `die() { printf 'version: %s\\n' "$1" >&2; exit 1; }`,
    ]),
    compareBashCommand('x=$(date)', ['echo two']),
    compareBashCommand('((n += 1))', ['echo two']),
    compareBashCommand('> out.txt', ['echo two']),
  ]

  // Assert
  assert.deepEqual(compared, Array(9).fill('other'))
})

// "Another command ran here" about the very command of the line takes a stop away; where two spellings cannot be compared, Bash's own line number counts.
test('a command without a comparable form is left to the line Bash names', () => {
  // Act
  const compared = [
    compareBashCommand('((n+=2))', ['if ((n += 1)); then']),
    compareBashCommand('[[ -n $a && $b == x ]]', ['while [[ $a && $c ]]; do']),
    compareBashCommand('x=$(date +%s)', ['x=$(date)']),
    compareBashCommand('echo b', ['echo "a']),
    compareBashCommand('echo b; echo c', ['echo b; echo c']),
    compareBashCommand('echo hi > other', ['echo hi >target']),
    compareBashCommand('echo hi', ['echo hi >target']),
  ]

  // Assert
  assert.deepEqual(compared, Array(7).fill('unknown'))
})
