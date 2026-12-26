import assert from 'node:assert/strict'
import { test } from 'node:test'

import { bashCommandReading } from '../utils/bashCommandReading'
import { decodeAnsiCString } from '../utils/decodeAnsiCString'
import { readBashCommands } from '../utils/readBashCommands'

/** The words of every command, a nested one behind the command it stands in. */
const wordsOf = (text: string): string[][] =>
  readBashCommands(text).commands.map(({ words }) =>
    words.map((word) => word.text),
  )

// Every rule about a script (a forbidden trap, a line of a stop, a file that is read) stands on these words.
test('the commands of a piece of Bash are found with their words, however it is written', () => {
  // Arrange
  const pieces: ReadonlyArray<[piece: string, commands: string[][]]> = [
    ['echo a; echo "b c" | cat', [['echo', 'a'], ['echo', 'b c'], ['cat']]],
    ["2>/dev/null >out trap ':' DEBUG", [['trap', ':', 'DEBUG']]],
    ['{fd}<in read -r x <<<"$y"', [['read', '-r', 'x']]],
    [
      'if ! grep -q x f; then echo y; fi',
      [['if', '!', 'grep', '-q', 'x', 'f'], ['then', 'echo', 'y'], ['fi']],
    ],
    ['name() { echo in; }', [['{', 'echo', 'in'], ['}']]],
    ['cat <<END\ntrap x DEBUG\nEND\necho after', [['cat'], ['echo', 'after']]],
    ['echo a # trap x DEBUG', [['echo', 'a']]],
    [
      'x="$( ((1)); echo ok)"; trap x DEBUG',
      [['((1))'], ['echo', 'ok'], ['x=$()'], ['trap', 'x', 'DEBUG']],
    ],
    ["echo $'tab\\there'", [['echo', 'tab\there']]],
    // The bars and brackets of a pattern divide no commands.
    [
      'rm @(a|"b)"|(c))*.txt; trap x DEBUG',
      [
        ['rm', '@(a|b)|(c))*.txt'],
        ['trap', 'x', 'DEBUG'],
      ],
    ],
  ]

  // Act
  const read = pieces.map(([piece]) => wordsOf(piece))

  // Assert
  assert.deepEqual(
    read,
    pieces.map(([, commands]) => commands),
  )
})

// A piece that ends inside a quote must not pass as a command that was understood.
test('a piece with an open quote or bracket is reported as broken', () => {
  // Act
  const broken = [
    'echo "a',
    "echo 'a",
    'echo $(date',
    'files=(a b',
    'ls !(a|b',
    'echo a',
  ].map((piece) => readBashCommands(piece).isBroken)

  // Assert
  assert.deepEqual(broken, [true, true, true, true, true, false])
})

// `never` for a command that reads a file shows a wrong source; `always` for a counter makes every loop slow.
test('a command that may read a file into the shell is told from one that cannot', () => {
  // Act
  const readings = Object.fromEntries(
    [
      '. ./lib.sh',
      "'source' ./lib.sh",
      '\\. ./lib.sh',
      'MODE=quiet . ./lib.sh',
      'builtin source ./lib.sh',
      'command -p . ./lib.sh',
      '$(echo source) ./lib.sh',
      '"${load:-.}" ./lib.sh',
      '"${load:=.}" ./lib.sh',
      'command source ./lib.sh -v',
      'x="$( ((1)); echo ok)" $load ./lib.sh',
      'x=$(case y in y) echo;; esac) . ./lib.sh',
      'names=(a "b c" $x) . ./lib.sh',
      "x='a b' n=$((n + 1)) sort file",
      'names+=("$name" $(list a))',
      'x=$(sed "s/a/$(name "$1")/" <"$file" | head -n 1)',
      'x="$(printf \'%s)\' "$1")" . ./lib.sh',
      'x=$(cat <<E\n)\nE\n) . ./lib.sh',
      'x=$(grep -Fx -- "$only" <<< "$list" | uniq -d)',
      'x=$(echo a # )\n) . ./lib.sh',
      '"$@/tool" x',
      'usage="one \"two\" $x"',
      '$RANDOM ./lib.sh',
      '$load ./lib.sh',
      '"${words[@]}"',
      '"$@"',
      'total=$((total + 1))',
      'names=$(. ./lib.sh; list)',
      '"$here/tool" . x',
      'LC_ALL=C "${0%/*}/tool" x',
      '"$(dirname "$0")/tool" x',
      '$here/tool x',
      '"${parts[@]}/tool" x',
      'command -v source',
      'echo . ./lib.sh',
      '((i++))',
      '[[ -n $a ]]',
      '> out.txt',
      "builtin trap '. ./lib.sh' USR1",
    ].map((command) => [command, bashCommandReading(command)]),
  )

  // Assert
  assert.deepEqual(readings, {
    '. ./lib.sh': 'always',
    "'source' ./lib.sh": 'always',
    '\\. ./lib.sh': 'always',
    'MODE=quiet . ./lib.sh': 'always',
    'builtin source ./lib.sh': 'always',
    'command -p . ./lib.sh': 'always',
    '$(echo source) ./lib.sh': 'always',
    '"${load:-.}" ./lib.sh': 'by-value',
    '"${load:=.}" ./lib.sh': 'always',
    'command source ./lib.sh -v': 'always',
    'x="$( ((1)); echo ok)" $load ./lib.sh': 'always',
    'x=$(case y in y) echo;; esac) . ./lib.sh': 'always',
    'names=(a "b c" $x) . ./lib.sh': 'always',
    "x='a b' n=$((n + 1)) sort file": 'never',
    'names+=("$name" $(list a))': 'never',
    'x=$(sed "s/a/$(name "$1")/" <"$file" | head -n 1)': 'never',
    'x="$(printf \'%s)\' "$1")" . ./lib.sh': 'always',
    'x=$(cat <<E\n)\nE\n) . ./lib.sh': 'always',
    'x=$(grep -Fx -- "$only" <<< "$list" | uniq -d)': 'never',
    'x=$(echo a # )\n) . ./lib.sh': 'always',
    '"$@/tool" x': 'by-value',
    'usage="one \"two\" $x"': 'never',
    '$RANDOM ./lib.sh': 'always',
    '$load ./lib.sh': 'by-value',
    '"${words[@]}"': 'by-value',
    '"$@"': 'by-value',
    'total=$((total + 1))': 'never',
    'names=$(. ./lib.sh; list)': 'never',
    '"$here/tool" . x': 'never',
    'LC_ALL=C "${0%/*}/tool" x': 'never',
    '"$(dirname "$0")/tool" x': 'never',
    '$here/tool x': 'by-value',
    '"${parts[@]}/tool" x': 'by-value',
    'command -v source': 'never',
    'echo . ./lib.sh': 'never',
    '((i++))': 'never',
    '[[ -n $a ]]': 'never',
    '> out.txt': 'never',
    "builtin trap '. ./lib.sh' USR1": 'trap',
  })
})

// Bash prints the character, the script holds the escape; a stop on such a line would never pause.
test("the escapes of $'…' become the text Bash makes of them", () => {
  // Act
  const texts = [
    String.raw`a\tb\n`,
    String.raw`\x41\102\u3042\U1F600`,
    String.raw`\xe2\x97\x8e`,
    String.raw`it\'s \\ \"q\"`,
    String.raw`\cA`,
    String.raw`kept\0lost`,
    String.raw`\q stays`,
  ].map((quoted) => decodeAnsiCString(quoted))

  // Assert
  assert.deepEqual(texts, [
    'a\tb\n',
    'ABあ😀',
    '◎',
    String.raw`it's \ "q"`,
    '\u0001',
    'kept',
    String.raw`\q stays`,
  ])
})
