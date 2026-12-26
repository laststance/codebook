import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { BashFieldReader } from '../pausedBashShell'

import {
  BASHES,
  type DebuggedResult,
  folderWith,
  runUnderDebugger,
} from './utils/bashUnderDebugger'

/** What the learner presses at each pause, in order; Continue at every later one. */
type Presses = ReadonlyArray<'next' | 'stepIn' | 'stepOut' | 'continue'>

/** Runs `run.sh` with breakpoints and presses one button at each pause. */
async function walk(
  context: TestContext,
  options: {
    bash: string
    files: Record<string, string[]>
    breakpoints: Record<string, number[]>
    presses: Presses
  },
): Promise<DebuggedResult> {
  const repository = await folderWith(
    Object.fromEntries(
      Object.entries(options.files).map(([name, lines]) => [
        name,
        [...lines, ''].join('\n'),
      ]),
    ),
  )
  context.after(() => repository.dispose())
  return runUnderDebugger({
    bash: options.bash,
    folder: repository.folder,
    script: 'run.sh',
    breakpoints: options.breakpoints,
    onPause: async (_pause, count) => options.presses[count - 1] ?? 'continue',
  })
}

/** A script with a function, a file it sources and a subshell. */
const TOOL = {
  'run.sh': [
    '#!/bin/bash',
    'greet() {',
    '  local who=$1',
    '  echo "hello $who"',
    '}',
    '. ./lib.sh',
    'greet ada',
    'name=$(shout ada)',
    'echo "$name"',
    'exit 3',
  ],
  'lib.sh': ['shout() {', '  echo "$1!"', '}', 'ready=1'],
}

for (const bash of BASHES) {
  // The editor shows the buttons beside every pause; each of them only answered that Codebook does not step through Bash yet.
  test(
    `${bash.label}: Step Over shows the next command and runs a function, a file and a subshell as one`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: TOOL,
        breakpoints: { 'run.sh': [6] },
        presses: ['next', 'next', 'next', 'next'],
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:6',
        'main run.sh:7',
        'main run.sh:8',
        'main run.sh:9',
        'main run.sh:10',
      ])
      assert.deepEqual(run.reasons, [
        'breakpoint',
        'step',
        'step',
        'step',
        'step',
      ])
      assert.equal(run.stdout, 'hello ada\nada!\n')
      assert.equal(run.exitCode, 3)
      assert.equal(run.console, '')
    },
  )

  test(
    `${bash.label}: Step Into goes into a file, a function and a subshell, and Step Out goes on behind the call`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: TOOL,
        breakpoints: { 'run.sh': [6] },
        presses: [
          // . ./lib.sh, then ready=1 in it
          'stepIn',
          'stepOut',
          // greet ada, then its two commands
          'stepIn',
          'stepIn',
          'stepOut',
          // name=$(shout ada): its command in the subshell, then the function
          'stepIn',
          'stepIn',
          'stepOut',
        ],
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:6',
        'source lib.sh:4',
        'main run.sh:7',
        'greet run.sh:3',
        'greet run.sh:4',
        'main run.sh:8',
        'main run.sh:8 in a subshell',
        'shout lib.sh:2 in a subshell',
        'main run.sh:9',
      ])
      assert.equal(run.stdout, 'hello ada\nada!\n')
      assert.equal(run.exitCode, 3)
      assert.equal(run.console, '')
    },
  )

  // A stop the article asks for must be recorded as that stop, also when a step runs into it.
  test(
    `${bash.label}: a breakpoint inside the function that is stepped over pauses as the breakpoint it is`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: TOOL,
        breakpoints: { 'run.sh': [7, 4] },
        presses: ['next', 'next'],
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:7',
        'greet run.sh:4',
        'main run.sh:8',
      ])
      assert.deepEqual(run.reasons, ['breakpoint', 'breakpoint', 'step'])
    },
  )

  // The shell that waits for a $( … ) hears of no step; a later breakpoint must still pause it, and as that breakpoint.
  test(
    `${bash.label}: steps in a subshell that a breakpoint paused end with it, and the next breakpoint behind it pauses`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: TOOL,
        breakpoints: { 'lib.sh': [2], 'run.sh': [10] },
        presses: ['next', 'continue'],
      })

      // Assert
      assert.deepEqual(run.stops, [
        'shout lib.sh:2 in a subshell',
        'main run.sh:10',
      ])
      assert.deepEqual(run.reasons, ['breakpoint', 'breakpoint'])
      assert.equal(run.stdout, 'hello ada\nada!\n')
      assert.equal(run.exitCode, 3)
    },
  )

  // In Bash 3.2 the shell of a <( … ) looks like the script's own: it took the step away, and the script ran on to its end.
  test(
    `${bash.label}: Step Over stays in the script while a <( … ) runs beside it`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'echo start',
            'while read -r name; do',
            '  echo "$name"',
            "done < <(printf '%s\\n' ada bob)",
            'echo end',
          ],
        },
        breakpoints: { 'run.sh': [2] },
        presses: ['next', 'next', 'next', 'next', 'next', 'next'],
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:2',
        'main run.sh:3',
        'main run.sh:4',
        'main run.sh:3',
        'main run.sh:4',
        'main run.sh:3',
        'main run.sh:6',
      ])
      assert.equal(run.stdout, 'start\nada\nbob\nend\n')
    },
  )

  // Whichever of the two shells Step Into meets first, the learner must come back to the script behind it.
  test(
    `${bash.label}: Step Into comes back to the script after a <( … ) and a background job`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'echo start',
            "read -r name < <(printf '%s\\n' ada)",
            'echo job >/dev/null &',
            'wait',
            'echo "$name"',
          ],
        },
        breakpoints: { 'run.sh': [2] },
        presses: Array.from({ length: 12 }, () => 'stepIn' as const),
      })

      // Assert
      const ofScript = [2, 3, 5, 6].map((line) => `main run.sh:${line}`)
      assert.deepEqual(
        ofScript.filter((stop) => !run.stops.includes(stop)),
        [],
      )
      assert.equal(run.stops.at(-1), 'main run.sh:6')
      assert.equal(run.stdout, 'start\nada\n')
    },
  )

  // Continue means the next breakpoint, also when it is pressed in a function that was being stepped over.
  test(
    `${bash.label}: Continue at a breakpoint inside a call that is stepped over ends the step`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: TOOL,
        breakpoints: { 'run.sh': [8], 'lib.sh': [2] },
        presses: ['next', 'continue'],
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:8',
        'shout lib.sh:2 in a subshell',
      ])
      assert.deepEqual(run.reasons, ['breakpoint', 'breakpoint'])
      assert.equal(run.exitCode, 3)
    },
  )

  // Bash numbers such a command by its last line, on which only a bracket stands.
  test(
    `${bash.label}: a step shows a command of several lines where it begins, and passes the entry of a function without a word`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'work()',
            '{',
            '  echo "$1"',
            '}',
            'echo start',
            'size=$(',
            '  echo 1',
            '  echo 2',
            ')',
            'work "$size"',
          ],
        },
        breakpoints: { 'run.sh': [6] },
        presses: ['next', 'next', 'stepIn'],
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:6',
        'main run.sh:7',
        'main run.sh:11',
        'work run.sh:4',
      ])
      assert.deepEqual(run.reasons, ['breakpoint', 'step', 'step', 'step'])
      assert.equal(run.stdout, 'start\n1\n2\n')
    },
  )

  // The shells of a pipeline and the shell that started them all still know of the step; none of them may pause for a step that is over.
  test(
    `${bash.label}: after a step into a subshell, Continue there runs on to the end`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'part() {',
            '  while read -r line; do echo "$1 $line"; done',
            '}',
            'echo one | part a | part b',
            'echo two',
          ],
        },
        breakpoints: { 'run.sh': [5] },
        presses: ['stepIn', 'continue'],
      })

      // Assert
      assert.equal(run.stops.length, 2)
      assert.equal(run.stdout, 'b a one\ntwo\n')
    },
  )

  // Bash numbers the code of an eval by lines of the script on which other commands stand.
  test(
    `${bash.label}: a step passes the code of an eval and says that it did, and why`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            String.raw`eval $'echo a\necho b'`,
            'echo c',
            'echo d',
          ],
        },
        breakpoints: { 'run.sh': [2] },
        presses: ['next', 'next'],
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:2',
        'main run.sh:3',
        'main run.sh:4',
      ])
      assert.deepEqual(run.reasons, [
        'breakpoint',
        'Paused on step, behind 2 commands that could not be shown for certain',
        'step',
      ])
      assert.equal(
        run.console,
        "2 commands of this step could not be shown for certain: the command that ran under this line's number may be another one, because Bash numbers the code of an eval, of a trap handler, and of a $( … ) or <( … ) of several lines by other lines of the script.\n",
      )
      assert.equal(run.stdout, 'a\nb\nc\nd\n')
    },
  )

  // Bash 3.2 numbers the trap's text by the line the script ended on: `[[ -n $x ]]` was shown as line 5, which says something else.
  test(
    `${bash.label}: a step passes the commands of an EXIT trap instead of showing them on the script's last line`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            `trap '[[ -n "$x" ]] || echo '"'left'"'; [[ -d / ]] && echo cleaned' EXIT`,
            'echo work',
            'if true; then',
            '  [[ -z $missing ]] && exit 4',
            'fi',
          ],
        },
        breakpoints: { 'run.sh': [3] },
        presses: ['next', 'next', 'next', 'next', 'next', 'next'],
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:3',
        'main run.sh:4',
        'main run.sh:5',
        'main run.sh:5',
      ])
      assert.equal(run.stdout, 'work\nleft\ncleaned\n')
      assert.equal(run.exitCode, 4)
      assert.match(run.console, /could not be shown for certain/)
    },
  )

  // Newer versions name `false` all through the trap, on its line: it was shown twice.
  test(
    `${bash.label}: a failing command that sets off an ERR trap is shown once, in the script and in a function`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            "trap 'x=1; echo error' ERR",
            'set -E',
            'try() {',
            '  false',
            '  echo tried',
            '}',
            'false',
            'try',
            'echo end',
          ],
        },
        breakpoints: { 'run.sh': [3] },
        presses: Array.from({ length: 12 }, () => 'stepIn' as const),
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:3',
        'main run.sh:8',
        'main run.sh:9',
        'try run.sh:5',
        'try run.sh:6',
        'main run.sh:10',
      ])
      assert.equal(run.stdout, 'error\nerror\ntried\nend\n')
    },
  )

  // Without the name of the function nobody can tell its line from the trap's text.
  test(
    `${bash.label}: after the script unset FUNCNAME no command of a function is shown, and the console says why`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'unset FUNCNAME',
            'set -E',
            "trap 'echo error' ERR",
            'work() {',
            '  false',
            '}',
            'work || :',
            'work',
            'echo end',
          ],
        },
        breakpoints: { 'run.sh': [2] },
        presses: Array.from({ length: 12 }, () => 'stepIn' as const),
      })

      // Assert
      assert.deepEqual(run.stops, [
        'main run.sh:2',
        'main run.sh:3',
        'main run.sh:4',
        // work, then the colon
        'main run.sh:8',
        'main run.sh:8',
        'main run.sh:9',
        'main run.sh:10',
      ])
      assert.match(run.console, /could not be shown for certain/)
    },
  )

  // The debugger counted with the text, and the script printed 1.
  test(
    `${bash.label}: a step evaluates nothing that a script keeps in BASH_SUBSHELL`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'keep() {',
            '  unset BASH_SUBSHELL',
            '  n=0',
            "  BASH_SUBSHELL='n++'",
            '  : done',
            '}',
            'keep',
            'echo "$n $BASH_SUBSHELL"',
          ],
        },
        breakpoints: { 'run.sh': [3] },
        presses: ['stepIn', 'stepIn', 'stepIn', 'stepOut', 'next'],
      })

      // Assert
      assert.equal(run.stdout, '0 n++\n')
      assert.equal(run.exitCode, 0)
    },
  )

  // Bash 3.2 was thought to report such a command twice for one pipeline, and the second one was passed without a word.
  test(
    `${bash.label}: each of two equal commands on a line, and each round of a loop on one line, is a step of its own`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'echo start',
            'echo same; echo same',
            'for n in 1 2 3; do echo round; done',
            'echo end',
          ],
        },
        breakpoints: { 'run.sh': [2] },
        presses: Array.from({ length: 14 }, () => 'next' as const),
      })

      // Assert
      assert.deepEqual(
        run.stops.filter((stop) => stop === 'main run.sh:3'),
        ['main run.sh:3', 'main run.sh:3'],
      )
      const loop = run.stops.filter((stop) => stop === 'main run.sh:4')
      // The head of the loop is a command of its own in each round.
      assert.equal(loop.length, 6)
      assert.equal(run.stops.at(-1), 'main run.sh:5')
      assert.equal(run.stdout, 'start\nsame\nsame\nround\nround\nround\nend\n')
    },
  )

  // Bash tells no line any more. The debugger took that for a broken connection and ended the script; then nobody said why the step did not stop.
  test(
    `${bash.label}: a step in a script that unsets LINENO runs on to its end, and the console says why`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'unset LINENO',
            'LINENO=7',
            'echo one',
            'echo two',
            'exit 0',
            // The line the script made up: it never runs.
            'echo two',
          ],
        },
        breakpoints: { 'run.sh': [2, 7] },
        presses: ['next'],
      })

      // Assert
      assert.deepEqual(run.stops, ['main run.sh:2'])
      assert.equal(run.stdout, 'one\ntwo\n')
      assert.equal(run.stderr, '')
      assert.equal(run.exitCode, 0)
      assert.match(
        run.console,
        /^4 commands of this step could not be shown for certain: /,
      )
    },
  )

  // While a step is open every command passes the debugger; a script that is not stepped through, or no longer, must not pay for it.
  test(
    `${bash.label}: Codebook hears of no command before a step and of none after it`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      let reports = 0
      const next = BashFieldReader.prototype.next
      context.mock.method(
        BashFieldReader.prototype,
        'next',
        async function (this: BashFieldReader) {
          const field = await next.call(this)
          if (field === 'stop') reports += 1
          return field
        },
      )

      // Act
      const run = await walk(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'for count in {1..200}; do',
            '  echo "$count" >/dev/null',
            'done',
            'echo here',
            'echo there',
            'for count in {1..200}; do',
            '  echo "$count" >/dev/null',
            'done',
          ],
        },
        breakpoints: { 'run.sh': [5] },
        presses: ['next', 'continue'],
      })

      // Assert
      assert.deepEqual(run.stops, ['main run.sh:5', 'main run.sh:6'])
      assert.equal(reports, 2)
    },
  )
}
