import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { scanBashLines } from '../utils/scanBashLines'

import {
  BASHES,
  bashVersionOf,
  folderWith,
  runPlainly,
  runUnderDebugger,
} from './utils/bashUnderDebugger'

/** Ways a script can come to read a second file of the same name, or to look as if it did. `one/lib.sh` was read before, and the shell stands in `two`. */
const SECOND_READS = [
  'command source ./lib.sh -v',
  'command -p . ./lib.sh',
  'builtin . ./lib.sh',
  "'source' ./lib.sh",
  '\\. ./lib.sh',
  's=source; $s ./lib.sh',
  '"${nothing:-source}" ./lib.sh',
  '"${nothing:=.}" ./lib.sh',
  '"${foo:-echo}" test',
  'words=(source ./lib.sh); "${words[@]}"',
  'set -- . ./lib.sh; "$@"',
  '$(echo source) ./lib.sh',
  'x=1 . ./lib.sh',
  'x="$( ((1)); echo ok)" source ./lib.sh',
  'x=$(case y in y) echo;; esac) . ./lib.sh',
  'names=(a "b )" c); . ./lib.sh',
  'eval ". ./lib.sh"',
  "eval '. ./lib.sh' '; :'",
  '. ./lib.sh >/dev/null 2>&1',
  '2>/dev/null . ./lib.sh',
  '{ . ./lib.sh; } 2>/dev/null',
  'if . ./lib.sh; then :; fi',
  '. ./lib.sh || true',
  '! . ./lib.sh',
  'for f in ./*.sh; do . "$f"; done',
  'while read -r f; do . "$f"; done <<< ./lib.sh',
  'load() { source "$@"; }; load ./lib.sh',
  'source() { builtin source "$@"; }; source ./lib.sh',
  "trap '. ./lib.sh' USR1; kill -USR1 $$; trap - USR1",
  'again() { . ./lib.sh; }; trap again ERR; false; trap - ERR',
  "builtin trap '. ./lib.sh' USR1; kill -USR1 $$; trap - USR1",
  "t=trap; $t '. ./lib.sh' USR1; kill -USR1 $$; trap - USR1",
  "x=1 trap '. ./lib.sh' USR1; kill -USR1 $$; trap - USR1",
  "trap 'false' INT EXIT; trap '. ./lib.sh; say' EXIT",
  '. ./lib.sh & wait',
  '(. ./lib.sh; say)',
  'out=$(. ./lib.sh; say); echo "$out"',
  '. <(cat ./lib.sh)',
  'shopt -s nocasematch; x=1 Source ./lib.sh 2>/dev/null; x=1 source ./lib.sh; shopt -u nocasematch',
  'shopt -s expand_aliases\nalias load=source\nload ./lib.sh',
  'cd ../one; mv lib.sh old.sh; cp ../two/lib.sh lib.sh; . ./lib.sh',
  'cd ../one; cat ../two/lib.sh > lib.sh; . ./lib.sh',
  'cd ../one; mv lib.sh kept; cp ../two/lib.sh lib.sh; . ./lib.sh; rm lib.sh; mv kept lib.sh',
  "trap '. ./lib.sh' USR1; kill -USR1 $$; trap - USR1; mv lib.sh gone.sh",
  'eval "say() { local who=two\n:\necho \"\$who\"\n}"',
  '. ../two/lib.sh',
  'PATH=.:$PATH; . lib.sh',
  'cd ..; ln -s two three; cd three; . ./lib.sh',
  'cat <<X\n. ./lib.sh\nX',
  "text='\n. ./lib.sh\n'",
]
/** The same with a form only newer versions of Bash know. */
const NEWER_SECOND_READS = ['x=${ . ./lib.sh; }', '${ echo source; } ./lib.sh']

/** A file whose function runs the same line in every folder; the local says which one it is. With `hasCommand` Bash also stands inside the file for a moment. */
const libraryOf = (folder: string, hasCommand: boolean): string =>
  [
    'say() {',
    `  local who=${folder}`,
    '  echo "$who"',
    '}',
    ...(hasCommand ? ['loaded=yes'] : []),
    '',
  ].join('\n')

for (const bash of BASHES) {
  // A stop in one/lib.sh showed a value of two/lib.sh. Whatever way a script reads its files, a pause must stand in the file whose text runs, or not be there.
  test(
    `${bash.label}: a function is never shown in another file of the same name, however the script read the second one`,
    { skip: bash.skip },
    async () => {
      // Arrange
      const isNewer = !bashVersionOf(bash.path).startsWith('3.')
      const lines = [...SECOND_READS, ...(isNewer ? NEWER_SECOND_READS : [])]
      const cases = lines.flatMap((line) =>
        [false, true].map((hasCommand) => ({ line, hasCommand })),
      )
      const wrong: string[] = []
      const shown = new Set<string>()

      // Act
      for (const { line, hasCommand } of cases) {
        const files = {
          'run.sh': `#!/bin/bash\ncd one; . ./lib.sh; cd ../two\n${line}\nsay\n`,
          'one/lib.sh': libraryOf('one', hasCommand),
          'two/lib.sh': libraryOf('two', hasCommand),
        }
        const alone = await folderWith(files)
        const paused = await folderWith(files)
        const run = { bash: bash.path, script: 'run.sh' }
        const plain = await runPlainly({ ...run, folder: alone.folder })
        const debugged = await runUnderDebugger({
          ...run,
          folder: paused.folder,
          breakpoints: { 'one/lib.sh': [3], 'two/lib.sh': [3] },
          async onPause(pause) {
            const { stackFrames } = await pause.request<{
              stackFrames: DebugProtocol.StackFrame[]
            }>('stackTrace', { threadId: 1 })
            const { who } = await pause.scope('Locals')
            const folder = stackFrames[0]?.source?.path?.split('/').at(-2)
            shown.add(line)
            if (who !== JSON.stringify(folder))
              wrong.push(`${line}: ${folder} shows ${String(who)}`)
          },
        })
        const isSame =
          debugged.stdout === plain.stdout &&
          debugged.stderr.replaceAll(paused.folder, '') ===
            plain.stderr.replaceAll(alone.folder, '') &&
          debugged.exitCode === plain.exitCode
        if (!isSame) wrong.push(`${line}: another output`)
        await alone.dispose()
        await paused.dispose()
      }

      // Assert
      assert.deepEqual(wrong, [])
      // Where nothing speaks for a second file, the first one is shown.
      for (const line of [
        '"${foo:-echo}" test',
        '(. ./lib.sh; say)',
        'cat <<X\n. ./lib.sh\nX',
        '. ../two/lib.sh',
      ])
        assert.ok(shown.has(line), line)
    },
  )

  // The code of an eval took the breakpoint of a line that had not run, and the line itself then ran without a pause.
  test(
    `${bash.label}: a line pauses with its own command, also when an eval ran other code under its number`,
    { skip: bash.skip },
    async () => {
      // Arrange
      const evaluated = ['echo b', 'n=5', '((n = 5))', '[[ $n ]]', '> b.txt']
      const lines = [
        ["echo $'two'", String.raw`echo $'two'`],
        ['>out.txt', '> out.txt'],
        ['((n += 1))', '((n += 1))'],
        ['x=$(echo two)', 'x=$(echo two)'],
        ['[[ -n $n && $n ]]', '[[ -n $n && -n $n ]]'],
        ['echo "two"', 'echo "two"'],
      ] as const
      const wrong: string[] = []

      // Act
      for (const code of evaluated)
        for (const [line, printed] of lines) {
          const { folder, dispose } = await folderWith({
            // Bash numbers the second line of the evaluated code as line 3.
            'run.sh': String.raw`#!/bin/bash
eval "$(printf 'n=1\n%s\n%s\n' '${code}' '${code}')"
${line}
`,
          })
          const commands: unknown[] = []
          await runUnderDebugger({
            bash: bash.path,
            folder,
            script: 'run.sh',
            breakpoints: { 'run.sh': [3] },
            async onPause(pause) {
              const { BASH_COMMAND: command } = await pause.scope('Shell')
              commands.push(String(command).replace('" ', '"'))
            },
          })
          const isOwn =
            commands.length === 1 &&
            [printed, printed.replaceAll("$'", "'")].some(
              (own) => commands[0] === JSON.stringify(own),
            )
          if (!isOwn) wrong.push(`${line} after ${code}: ${commands.join()}`)
          await dispose()
        }

      // Assert
      assert.deepEqual(wrong, [])
    },
  )

  // The call through a variable looked like that of a trap handler, and after an eval the breakpoint was skipped although its command stands on the line.
  test(
    `${bash.label}: a function that is also a trap handler pauses when the script calls it by a variable`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const { folder, dispose } = await folderWith({
        'run.sh':
          '#!/bin/bash\nsay() {\n  echo said\n}\ntrap say INT\neval \'hook=say\'\n"$hook"\n',
      })
      context.after(() => dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
      })

      // Assert
      assert.deepEqual(run.stops, ['say run.sh:3'])
      assert.equal(run.stdout, 'said\n')
    },
  )

  // Bash numbers the functions an eval defines from the eval's own line on; the console said of a line that had paused that it was not shown.
  test(
    `${bash.label}: a line that has paused is not reported as lost when a function from an eval runs under its number`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const script = [
        '#!/bin/bash',
        String.raw`eval "$(printf 'say() {\n  echo inside\n}\n')"`,
        'echo three',
        'say',
        '',
      ].join('\n')
      const { folder, dispose } = await folderWith({ 'run.sh': script })
      context.after(() => dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3, 4] },
      })

      // Assert
      assert.deepEqual(run.stops, ['main run.sh:3', 'main run.sh:4'])
      assert.equal(run.stdout, 'three\ninside\n')
      assert.equal(run.console, '')
    },
  )

  // Newer versions name the interrupted command all through a handler, so only the first command of the line was taken for its own.
  test(
    `${bash.label}: a line of an EXIT handler that has paused is not reported as lost at its next command`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const { folder, dispose } = await folderWith({
        'run.sh':
          '#!/bin/bash\ncleanup() { rm -f part; echo bye; }\ntrap cleanup EXIT\necho work\n',
      })
      context.after(() => dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [2] },
      })

      // Assert
      assert.equal(run.stops[0], 'cleanup run.sh:2')
      assert.equal(run.stdout, 'work\nbye\n')
      assert.equal(run.console, '')
    },
  )

  // Bash names the command behind `coproc`, which was taken for another one than the line's.
  test(
    `${bash.label}: the commands of a coprocess pause`,
    {
      skip:
        bash.skip ||
        (bashVersionOf(bash.path).startsWith('3.') &&
          'Bash 3.2 has no coprocess'),
    },
    async (context) => {
      // Arrange
      const files = {
        'run.sh': [
          '#!/bin/bash',
          'coproc cat',
          'echo one >&"${COPROC[1]}"; read -r answer <&"${COPROC[0]}"; echo "$answer"',
          'eval "exec ${COPROC[1]}>&-"; wait',
          'coproc READER { read -r line; echo "got $line"; }',
          'echo two >&"${READER[1]}"; read -r answer <&"${READER[0]}"; echo "$answer"',
          '',
        ].join('\n'),
      }
      const alone = await folderWith(files)
      const paused = await folderWith(files)
      context.after(() => Promise.all([alone.dispose(), paused.dispose()]))
      const run = { bash: bash.path, script: 'run.sh' }

      // Act
      const plain = await runPlainly({ ...run, folder: alone.folder })
      const debugged = await runUnderDebugger({
        ...run,
        folder: paused.folder,
        breakpoints: { 'run.sh': [2, 5] },
      })

      // Assert
      assert.deepEqual(debugged.stops, [
        'main run.sh:2 in a subshell',
        'main run.sh:5 in a subshell',
      ])
      assert.equal(plain.stdout, 'one\ngot two\n')
      assert.equal(debugged.stdout, plain.stdout)
      assert.equal(debugged.stderr, plain.stderr)
      assert.equal(debugged.exitCode, plain.exitCode)
      assert.equal(debugged.console, '')
    },
  )

  // "Another command ran under this line's number" about the line's own command took the stop away.
  test(
    `${bash.label}: every line of a script with odd commands pauses`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const script = [
        '#!/bin/bash',
        'a="x y" e="" n=5 list=(1 2)',
        '>out.txt',
        '2>/dev/null >>out.txt',
        '1>out.txt',
        '0</dev/null',
        '((n += 2, n > 3))',
        '(( (n) ))',
        '[[ $a ]]',
        '[[ $a == x* && -n $n || ! $n -lt 3 ]]',
        '[[ $a =~ ^x\\ (y|z)$ ]]',
        'answer="$( ((1)); echo ok)"',
        'm="$a $n" k=$((n + 1))',
        'list+=("a b" c)',
        'list[1]="q r"',
        'for ((i = 0; i<1; i++)); do : "$i"; done',
        'case $a in x*) : star;; esac',
        "echo $'tab\\tx' $'\\x41\\u3042' \"a\\$b\" 'q' >/dev/null 2>&1",
        'echo "$( echo in;echo two | cat )" `echo tick`',
        'cat <(echo psub) >/dev/null',
        'cat <<E "/dev/null"',
        'text $a',
        'E',
        'cat <<<"here $a"',
        'f() { echo in f; }; f 1',
        'time : t 2>/dev/null',
        '! : neg',
        '{ : group; }',
        '( : sub )',
        'echo one \\',
        '  two |& cat 2>/dev/null || :',
        "eval 'echo ev1'",
        'echo ~/x {1..2} ${a#x } "${a/x/z}" *.none ?(x) 2>/dev/null || :',
        'export Z="1 2"; declare -a dd=(1 2)',
        '日本=\'x\'; echo "日本 $a"',
        'echo "last"',
        '',
      ].filter(
        (line) =>
          !/\|&|\?\(x\)|日本='|^text|^E$|^cat <<E/.test(line) || line === '',
      )
      const repository = await folderWith({ 'run.sh': script.join('\n') })
      context.after(() => repository.dispose())
      const lines = (scanBashLines(script.join('\n')) ?? []).flatMap(
        (line, index) => (line.kind === 'command' ? [index + 1] : []),
      )

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': lines },
      })

      // Assert
      const reached = new Set(
        run.stops.map((stop) => Number(/:(\d+)/.exec(stop)?.[1])),
      )
      assert.ok(lines.length > 20)
      assert.deepEqual(
        lines.filter((line) => !reached.has(line)),
        [],
      )
      assert.equal(run.console, '')
      // The line's own command comes before the ones in its `$( … )`.
      const line = script.indexOf('answer="$( ((1)); echo ok)"') + 1
      assert.equal(
        run.stops.find((stop) => stop.includes(`:${line}`)),
        `main run.sh:${line}`,
      )
    },
  )
}
