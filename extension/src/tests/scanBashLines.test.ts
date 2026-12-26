import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeBashLine } from '../utils/describeBashLine'
import { scanBashLines } from '../utils/scanBashLines'

/** Each line's number with what Codebook says about a stop there; a line that can hold one reads `ok`, and `ok-<last>` for a command of several lines. */
function judge(text: string): string[] {
  const lines = scanBashLines(text)
  assert.ok(lines, 'the reading did not end clean')
  return lines.map((line, index) => {
    if (line.kind !== 'command')
      return describeBashLine(index + 1, lines) ?? 'no sentence'
    return line.lastLine === index + 1 ? 'ok' : `ok-${line.lastLine}`
  })
}

// Bash never pauses on these lines, so a stop there would never be reached.
test('a comment, an empty line, a keyword, a function name and a case pattern hold no stop', () => {
  // Arrange
  const script = [
    '# what this does',
    '',
    'greet() {',
    '  if [ "$1" = a ]; then',
    '    echo a # said once',
    '  else',
    '    echo b',
    '  fi',
    '}',
    'case "$1" in',
    '  -h|--help)',
    '    greet ;;',
    '  a) greet b ;;',
    'esac',
    'for name in a b; do greet "$name"; done | sort',
  ].join('\n')

  // Act
  const judged = judge(script)

  // Assert
  const keyword =
    'holds only a keyword such as fi, done, else or a bracket, which Bash does not run as a command. Use a line that holds a command'
  assert.deepEqual(judged, [
    'line 1 is a comment. Use a line that holds a command',
    'line 2 is empty. Use a line that holds a command',
    'line 3 only names a function. Use the first command inside the function',
    'ok',
    'ok',
    `line 6 ${keyword}`,
    'ok',
    `line 8 ${keyword}`,
    `line 9 ${keyword}`,
    'ok',
    'line 11 holds only a case pattern. Use the first command below the pattern',
    'ok',
    'ok',
    `line 14 ${keyword}`,
    'ok',
  ])
})

// Bash 3.2 names the last line of such a command and Bash 5 the first, so the whole range belongs to one stop.
test('a command of several lines is one place, and its other lines name its first', () => {
  // Arrange
  const script = [
    "awk '",
    '  { print }',
    "' file",
    'echo one \\',
    '  two',
    'list=( a # first',
    '  b )',
    'if [[ $1 == a &&',
    '  $2 == b ]]; then echo both; fi',
  ].join('\n')

  // Act
  const judged = judge(script)

  // Assert
  assert.deepEqual(judged, [
    'ok-3',
    'line 2 is part of the command that begins on line 1. Use line 1',
    'line 3 is part of the command that begins on line 1. Use line 1',
    'ok-5',
    'line 5 is part of the command that begins on line 4. Use line 4',
    'ok-7',
    'line 7 is part of the command that begins on line 6. Use line 6',
    'ok-9',
    'line 9 is part of the command that begins on line 8. Use line 8',
  ])
})

// The text of a here-document can look like commands; a stop there would wait forever.
test('the lines of a here-document belong to the command that reads it', () => {
  // Arrange
  const script = [
    'cat <<EOF > out',
    'echo "not a command',
    'EOF',
    "cat <<-'END' | sort",
    '\tb $(',
    '\tEND',
    'echo done',
  ].join('\n')

  // Act
  const judged = judge(script)

  // Assert
  const document = (line: number, first: number): string =>
    `line ${line} is text of the here-document that the command on line ${first} reads. Use line ${first}`
  assert.deepEqual(judged, [
    'ok-3',
    document(2, 1),
    document(3, 1),
    'ok-6',
    document(5, 4),
    document(6, 4),
    'ok',
  ])
})

// "Use line 4" led to the next refusal: only the keyword done stands there.
test('the text a loop reads at its end names no line that is refused too', () => {
  // Arrange
  const script = [
    'while read -r name; do',
    '  echo "$name"',
    'done <<END',
    'ada',
    'END',
    'echo last',
  ].join('\n')

  // Act
  const judged = judge(script)

  // Assert
  assert.deepEqual(judged, [
    'ok',
    'ok',
    'line 3 holds only a keyword such as fi, done, else or a bracket, which Bash does not run as a command. Use a line that holds a command',
    'line 4 is text of the here-document that the command on line 3 reads. Use a line that holds a command',
    'line 5 is text of the here-document that the command on line 3 reads. Use a line that holds a command',
    'ok',
  ])
})

// Bash runs the commands of a coprocess in a shell of its own and names no command for the line that only opens it.
test('a line that opens a coprocess holds a stop only with a command behind it', () => {
  // Arrange
  const script = [
    'coproc cat',
    'coproc READER { cat; }',
    'coproc READER {',
    '  cat',
    '}',
    'coproc (',
    '  cat',
    ')',
  ].join('\n')

  // Act
  const lines = scanBashLines(script)

  // Assert
  assert.deepEqual(
    lines?.map(({ kind }) => kind),
    [
      'command',
      'command',
      'none',
      'command',
      'none',
      'none',
      'command',
      'none',
    ],
  )
})

// Bash counts the commands inside from the bracket's last line on, so a stop there would pause somewhere else.
test('lines inside a $( … ) of several lines are refused, and the lines below it are checked by their text', () => {
  // Arrange
  const script = [
    'one="$(',
    '  echo first',
    '  echo second',
    ')"',
    'echo "$one"',
    'echo after',
    'echo far',
    'echo farther',
  ].join('\n')

  // Act
  const lines = scanBashLines(script)

  // Assert
  assert.equal(
    describeBashLine(3, lines ?? []),
    'line 3 stands inside the $( … ) or <( … ) of several lines that begins with the command on line 1, where Bash gives wrong line numbers. Use line 1, or a line of a function that is called there',
  )
  assert.deepEqual(
    lines?.slice(4).map(({ kind }) => kind),
    ['command', 'command', 'command', 'command'],
  )
})

// One quote read wrongly would turn the rest of a long script into text, and refuse every stop below it.
test('quotes, brackets and marks inside words, patterns and expansions do not open anything', () => {
  // Arrange
  const script = [
    `echo "it's" 'say "hi"' \\' \\"`,
    `echo "\${name:-it's}" "\${name#'}'}" \${name//[\\'\\"]/}`,
    'echo $# ${#name} a#b $((16#ff << 2)) $(( (1 + 2) * 3 ))',
    '[[ $name =~ ^[[:space:]]*(a|b)$ ]] && echo match',
    "printf '%s\\n' $'it\\'s' \"$(echo \")\" | tr ')' '(')\"",
    'case $name in (a) echo a ;; *")"*) echo b ;; esac',
    'x=$(case $name in a) echo a ;; esac)',
    'diff <(sort a) <(sort b) >&2',
    'read -r line <<< "$name"',
    'echo `date "+%H"` ; for ((i = 0; i < 3; i++)); do :; done',
    'echo last',
  ].join('\n')

  // Act
  const judged = judge(script)

  // Assert
  assert.deepEqual(
    judged,
    Array.from({ length: 11 }, () => 'ok'),
  )
})

// A reading that lost its way must not refuse a stop the run could reach.
test('a file whose end is still inside something gives no judgement', () => {
  // Act
  const lines = scanBashLines('echo "never closed\necho two\n')

  // Assert
  assert.equal(lines, undefined)
})
