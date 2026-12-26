import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { BashSourceReads } from '../bashSourceReads'
import type { BashFileReport } from '../pausedBashShell'

import {
  BASHES,
  type DebuggedResult,
  folderWith,
  runUnderDebugger,
} from './utils/bashUnderDebugger'

/** What each pause showed: the place and the command about to run. */
type ShownPause = [place: string, command: unknown]

/** Runs `run.sh` of the given files with breakpoints, and keeps the command Bash named at every pause. */
async function shownPauses(
  context: TestContext,
  options: {
    bash: string
    files: Record<string, string[]>
    breakpoints: Record<string, number[]>
    /** The files an article cites, with the text it cites. */
    cites?: string[]
  },
): Promise<DebuggedResult & { shown: ShownPause[] }> {
  const repository = await folderWith(
    Object.fromEntries(
      Object.entries(options.files).map(([name, lines]) => [
        name,
        [...lines, ''].join('\n'),
      ]),
    ),
  )
  context.after(() => repository.dispose())
  const shown: ShownPause[] = []
  const result = await runUnderDebugger({
    bash: options.bash,
    folder: repository.folder,
    script: 'run.sh',
    breakpoints: options.breakpoints,
    target: {
      citedFiles: (options.cites ?? []).map((name) => ({
        realPath: repository.at(name),
        text: [...(options.files[name] ?? []), ''].join('\n'),
      })),
    },
    async onPause(pause) {
      const { BASH_COMMAND: command } = await pause.scope('Shell')
      shown.push([pause.stack[0] ?? '', command])
    },
  })
  return { ...result, shown }
}

/** A tool long enough that a copy of it without the last line is known as one. */
const TOOL = [
  '#!/bin/bash',
  '# A tool whose functions its check script calls one by one, from a copy without the last line.',
  '# The copy keeps every line number, so a stop in the tool is a stop in the copy, also when the copy is gone.',
  'greet() {',
  '  echo hello',
  '}',
  'greet',
]

const TEXT_CHANGED =
  'could not be shown for certain: the file changed after Codebook read it for this run, so the text in it may differ from what Bash ran.\n'

const WHICH_FILE =
  'could not be shown for certain: another file may have been read under the name Bash gives (a relative name means another file in another folder, and nobody sees what a trap handler reads), and Codebook did not see which one Bash read.\n'

/** What Bash tells after a command that may have read a file. */
const reportOf = (report: Partial<BashFileReport>): BashFileReport => ({
  fileReports: [],
  entered: '',
  folder: '/',
  functions: '',
  ...report,
})

/** What a stop tells beside its frames, in a run without trap handlers. */
const stopAfter = (
  ...fileReports: number[]
): Parameters<BashSourceReads['fileOf']>[1] => ({
  fileReports,
  mayRunHandlers: false,
})

// Nobody can read again what a file held that is gone at its own first command, so an earlier file of that name proves nothing any more.
test('a file that is gone when Codebook looks at it takes the proof from an earlier one of its name', async (context) => {
  // Arrange
  const { folder, at, dispose } = await folderWith({
    'run.sh': '. ./lib.sh\n',
    'lib.sh': 'say() { :; }\n',
  })
  context.after(() => dispose())
  const reads = new BashSourceReads({
    script: at('run.sh'),
    scriptName: 'run.sh',
    citedFiles: [],
  })
  const inside = reportOf({ entered: './lib.sh', folder })
  const first = reads.record(inside)
  const proven = reads.fileOf('./lib.sh', stopAfter(first))

  // Act
  await rm(at('lib.sh'))
  const second = reads.record({ ...inside, fileReports: [first] })

  // Assert
  assert.equal('path' in proven && proven.path, at('lib.sh'))
  assert.deepEqual(reads.fileOf('./lib.sh', stopAfter(first, second)), {
    doubt: 'read-unseen',
    paths: [at('lib.sh')],
  })
})

// The one file that was left passed for the one Bash had read: a trap handler had read another, which was renamed by then.
test('a frame has no file because it is the only one left: a relative name needs a read that was seen', async (context) => {
  // Arrange
  const { folder, at, dispose } = await folderWith({
    'run.sh': 'true\n',
    'one/lib.sh': 'one\n',
  })
  context.after(() => dispose())
  const reads = new BashSourceReads({
    script: at('run.sh'),
    scriptName: 'run.sh',
    citedFiles: [],
  })
  reads.watch(at('one/lib.sh'))
  const first = reads.record(
    reportOf({ entered: './lib.sh', folder: at('one') }),
  )

  // Act
  const files = [
    reads.fileOf('./lib.sh', stopAfter()),
    reads.fileOf('./lib.sh', stopAfter(first)),
    reads.fileOf(at('one/lib.sh'), stopAfter()),
    reads.fileOf(join(folder, 'two/lib.sh'), stopAfter()),
  ].map((file) => ('path' in file ? file.path : file.doubt))

  // Assert
  assert.deepEqual(files, [
    'read-unseen',
    at('one/lib.sh'),
    at('one/lib.sh'),
    'read-unseen',
  ])
})

// The function table names the script itself as well, and a second folder has no file of that name: the script's own stop was refused.
test("a script's own functions stay its own when it reads a file from another folder", async (context) => {
  // Arrange
  const { at, dispose } = await folderWith({
    'run.sh': 'own() { :; }\n',
    'lib/tools.sh': 'tool() { :; }\n',
  })
  context.after(() => dispose())
  const reads = new BashSourceReads({
    script: at('run.sh'),
    scriptName: 'run.sh',
    citedFiles: [],
  })

  // Act
  const number = reads.record(
    reportOf({
      folder: at('lib'),
      functions: 'own 1 run.sh\ntool 1 ./tools.sh\n',
    }),
  )

  // Assert
  assert.deepEqual(
    ['run.sh', './tools.sh'].map((name) => {
      const file = reads.fileOf(name, stopAfter(number))
      return 'path' in file ? file.path : file.doubt
    }),
    [at('run.sh'), at('lib/tools.sh')],
  )
})

for (const bash of BASHES) {
  // The replay showed `echo old` for a run that printed "new".
  test(
    `${bash.label}: a file the script rewrites before it reads it is not shown, and the console says why`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            "printf 'say() {\\n  echo new\\n}\\n' > lib.sh",
            '. ./lib.sh',
            'say',
          ],
          'lib.sh': ['say() {', '  echo old', '}'],
        },
        cites: ['lib.sh'],
        breakpoints: { 'lib.sh': [2] },
      })

      // Assert
      assert.deepEqual(run.shown, [])
      assert.equal(run.stdout, 'new\n')
      assert.equal(run.exitCode, 0)
      assert.equal(run.console, `lib.sh line 2 ${TEXT_CHANGED}`)
      assert.deepEqual(
        run.end?.declined.map(({ line, doubt }) => [line, doubt]),
        [[2, 'text-changed']],
      )
    },
  )

  // The editor opens the file as it is now, beside values of the text Bash read before.
  test(
    `${bash.label}: a file the script rewrites after it read it is not shown`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            '. ./lib.sh',
            'echo "say() { :; }" > lib.sh',
            'say',
          ],
          'lib.sh': ['say() {', '  echo old', '}'],
        },
        breakpoints: { 'lib.sh': [2] },
      })

      // Assert
      assert.deepEqual(run.shown, [])
      assert.equal(run.stdout, 'old\n')
      assert.equal(run.console, `lib.sh line 2 ${TEXT_CHANGED}`)
    },
  )

  // Bash reads a script bit by bit, so a script that writes over itself runs lines its first text never had.
  test(
    `${bash.label}: a script that writes over itself is not shown from then on`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'echo one',
            'last() {',
            '  echo last',
            '}',
            "printf '#!/bin/bash\\necho two\\n' > run.sh; last; exit",
          ],
        },
        breakpoints: { 'run.sh': [2, 4] },
      })

      // Assert
      assert.deepEqual(run.shown, [['main run.sh:2', '"echo one"']])
      assert.equal(run.stdout, 'one\nlast\n')
      assert.equal(run.console, `run.sh line 4 ${TEXT_CHANGED}`)
    },
  )

  // `./a.sh` was looked up in the folder of the pause: two/a.sh stood beside a function of one/a.sh.
  test(
    `${bash.label}: a function is shown in the file it was read from, not in one of the same name in the current folder`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const files = {
        'run.sh': ['#!/bin/bash', 'cd one', '. ./a.sh', 'cd ../two', 'from'],
        'one/a.sh': ['from() {', '  echo here', '}'],
        'two/a.sh': ['from() {', '  echo here', '}'],
      }

      // Act
      const inOne = await shownPauses(context, {
        bash: bash.path,
        files,
        breakpoints: { 'one/a.sh': [2] },
      })
      const inTwo = await shownPauses(context, {
        bash: bash.path,
        files,
        breakpoints: { 'two/a.sh': [2] },
      })

      // Assert
      assert.deepEqual(inOne.shown, [['from a.sh:2', '"echo here"']])
      assert.deepEqual(inTwo.shown, [])
      assert.equal(inOne.console + inTwo.console, '')
    },
  )

  // Bash keeps only the name `./a.sh` for both files. A look at the functions chose between them, and chose wrong.
  test(
    `${bash.label}: once two files may have been read under one name, no stop in either is shown, and the console says why`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'cd one; . ./a.sh; from_one',
            'cd ../two; . ./a.sh',
            'from_one; from_two',
          ],
          'one/a.sh': ['from_one() {', '  echo one', '}'],
          'two/a.sh': ['from_two() {', '  echo two', '}'],
        },
        breakpoints: { 'one/a.sh': [2], 'two/a.sh': [2] },
      })

      // Assert
      assert.deepEqual(run.shown, [['from_one a.sh:2', '"echo one"']])
      assert.equal(run.stdout, 'one\none\ntwo\n')
      assert.equal(run.console, `a.sh line 2 ${WHICH_FILE}`)
    },
  )

  // Each of these showed a function in a file it was not in, or in a text it no longer had.
  for (const [what, files] of [
    [
      'a function that reads its own replacement before it goes on',
      {
        'run.sh': ['#!/bin/bash', 'cd one; . ./lib.sh', 'say'],
        'one/lib.sh': [
          'say() {',
          '  local who=one; cd ../two; . ./lib.sh',
          '  echo "$who"',
          '}',
        ],
        'two/lib.sh': ['say() {', '  local who=two', '  echo "$who"', '}'],
      },
    ],
    [
      'a file that was read again with another text and then put back',
      {
        'run.sh': [
          '#!/bin/bash',
          'cd one; . ./lib.sh; cp lib.sh kept',
          'echo "help() { echo new; }" >> lib.sh; . ./lib.sh; mv kept lib.sh',
          'say',
        ],
        'one/lib.sh': ['help() { echo old; }', 'say() {', '  help', '}'],
        'two/lib.sh': [':'],
      },
    ],
    [
      'a shorter function that a trap handler read from a file of the same name',
      {
        'run.sh': [
          '#!/bin/bash',
          'cd one; . ./lib.sh; cd ../two',
          "trap '. ./lib.sh' USR1; kill -USR1 $$",
          'say',
        ],
        'one/lib.sh': [
          'say() {',
          '  :',
          '  echo hi >one.txt',
          '  echo bye',
          '}',
        ],
        'two/lib.sh': ['say() {', '  :', '  echo hi >two.txt', '}'],
      },
    ],
  ] as const)
    test(
      `${bash.label}: ${what} is not shown`,
      { skip: bash.skip },
      async (context) => {
        // Act
        const run = await shownPauses(context, {
          bash: bash.path,
          files: Object.fromEntries(
            Object.entries(files).map(([name, lines]) => [name, [...lines]]),
          ),
          breakpoints: { 'one/lib.sh': [3], 'two/lib.sh': [3] },
        })

        // Assert
        assert.deepEqual(run.shown, [])
        assert.match(
          run.console,
          /^lib\.sh line 3 could not be shown for certain: /,
        )
      },
    )

  // From the folder of the first file, the pause showed the first file's line with the value of the second one's.
  test(
    `${bash.label}: once a handler for a signal is set, a function from a file with a relative name is not shown, and one with an absolute name is`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            '. "$PWD/far.sh"; cd one; . ./lib.sh',
            "trap 'cd ../two; . ./lib.sh; cd ../one' USR1",
            'kill -USR1 $$; say; far',
          ],
          'far.sh': ['far() {', '  echo far', '}'],
          'one/lib.sh': ['say() {', '  who=one', '  echo "$who"', '}'],
          'two/lib.sh': ['say() {', '  who=two', '  echo "$who"', '}'],
        },
        breakpoints: { 'far.sh': [2], 'one/lib.sh': [3] },
      })

      // Assert
      assert.deepEqual(run.shown, [['far far.sh:2', '"echo far"']])
      assert.equal(run.stdout, 'two\nfar\n')
      assert.equal(run.console, `lib.sh line 3 ${WHICH_FILE}`)
    },
  )

  // The reason named several files, although there was only the one copy.
  test(
    `${bash.label}: a copy of a cited file that is written over before a later read says that its text may differ`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            "sed '$d' tool.sh > copy",
            '. ./copy',
            'echo "greet() { echo other; }" > copy; . ./more.sh',
            'greet',
          ],
          'more.sh': ['more() {', '  :', '}'],
          'tool.sh': TOOL,
        },
        cites: ['tool.sh'],
        breakpoints: { 'tool.sh': [5] },
      })

      // Assert
      assert.deepEqual(run.shown, [])
      assert.equal(run.stdout, 'hello\n')
      assert.equal(run.console, `tool.sh line 5 ${TEXT_CHANGED}`)
    },
  )

  // Bash numbers the handler's own function by the handler's text, so an unreachable line of the script seemed to run.
  test(
    `${bash.label}: a function that a trap handler defines is not shown as the script's line of that number`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            String.raw`trap $'task() {\n echo handled\n}\ntask' USR1; kill -USR1 $$; exit`,
            'echo skip',
            'echo skip',
            'echo skip',
          ],
        },
        breakpoints: { 'run.sh': [3, 4, 5] },
      })

      // Assert
      assert.deepEqual(run.shown, [])
      assert.equal(run.stdout, 'handled\n')
    },
  )

  // Both commands are `echo hi`; only the file they write to tells them apart.
  test(
    `${bash.label}: the code of an eval is not shown as a line that writes the same words to another file`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            String.raw`eval $'say() {\n echo hi >other\n}'; say; exit`,
            'echo hi >target',
            'echo hi >target',
          ],
        },
        breakpoints: { 'run.sh': [3, 4] },
      })

      // Assert
      assert.deepEqual(run.shown, [])
    },
  )

  // The caller pointed at `echo unrelated`, which had not run.
  test(
    `${bash.label}: a calling function that an eval defined keeps its name and line, but no file, and a call that stands in the script keeps its file`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'inner() {',
            '  echo inner',
            '}',
            String.raw`eval $'outer() {\n inner\n}'`,
            'echo unrelated',
            'echo unrelated',
            'outer',
          ],
        },
        breakpoints: { 'run.sh': [3] },
      })

      // Assert
      const [stack = []] = run.stacks
      assert.equal(stack[0], 'inner run.sh:3')
      assert.match(stack[1] ?? '', /^outer undefined:\d+$/)
      assert.equal(stack[2], 'main run.sh:8')
    },
  )

  // A repository of packages reads `./env.sh` in each package's folder, one subshell per package.
  test(
    `${bash.label}: a file read under the same name in one subshell per folder is shown in the right folder`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'for package in a b c; do',
            '  (cd "$package" && . ./env.sh && build)',
            'done',
          ],
          'a/env.sh': ['build() {', '  echo "build a"', '}'],
          'b/env.sh': ['build() {', '  echo "build b"', '}'],
          'c/env.sh': ['build() {', '  echo "build c"', '}'],
        },
        breakpoints: { 'b/env.sh': [2] },
      })

      // Assert
      assert.deepEqual(run.shown, [
        ['build env.sh:2', String.raw`"echo \"build b\""`],
      ])
      assert.equal(run.stdout, 'build a\nbuild b\nbuild c\n')
      assert.equal(run.console, '')
    },
  )

  // `eval` counts its lines from its own, so `echo b` came to stand on the line of `echo two`.
  test(
    `${bash.label}: the code of an eval is not shown as the line it is numbered by, and that line itself is`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            String.raw`eval "$(printf 'echo a\necho b\necho c\n')"`,
            'echo two',
            'echo three',
          ],
        },
        breakpoints: { 'run.sh': [3, 4] },
      })

      // Assert
      assert.deepEqual(run.shown, [
        ['main run.sh:3', '"echo two"'],
        ['main run.sh:4', '"echo three"'],
      ])
      assert.equal(run.stdout, 'a\nb\nc\ntwo\nthree\n')
      assert.equal(run.console, '')
    },
  )

  // Newer versions number the handler's text from 1 and name the command before it: its third row was shown as line 3, which never runs.
  test(
    `${bash.label}: a row of a signal's handler is not shown as the line of the same number`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'if false; then',
            '  kill -USR1 $$',
            'fi',
            "trap 'x=1",
            'y=2',
            "echo third' USR1",
            'kill -USR1 $$',
            'echo end',
          ],
        },
        breakpoints: { 'run.sh': [3] },
      })

      // Assert
      assert.deepEqual(run.shown, [])
      assert.equal(run.stdout, 'third\nend\n')
    },
  )

  // Bash 3.2 numbers it by the lines behind the bracket and does not say that a subshell runs it: `[[ -n first ]]` was shown as line 8.
  test(
    `${bash.label}: the code of a <( … ) of several lines is not shown as a line behind it`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'while read -r name; do',
            '  echo "$name"',
            'done < <(',
            '  [[ -n first ]] && echo ada',
            '  echo bob',
            ')',
            '[[ -z second ]] || echo end',
          ],
        },
        breakpoints: { 'run.sh': [8] },
      })

      // Assert
      assert.deepEqual(run.shown, [['main run.sh:8', '"[[ -z second ]]"']])
      assert.equal(run.stdout, 'ada\nbob\nend\n')
      assert.equal(run.console, '')
    },
  )

  // A read the shell half did not see left the function of one/lib.sh as proof, and the stop showed `two` in the source of `one`.
  for (const [how, command] of [
    ['a command in a variable', '$load ./lib.sh'],
    ['a quoted command', "'source' ./lib.sh"],
    ['a command behind an assignment', 'MODE=quiet "$load" ./lib.sh'],
    ['a command behind a quoted assignment', 'MODE="quiet" . "./lib.sh"'],
    ['a command after a redirection', '2>/dev/null $load ./lib.sh'],
    ['a command an argument holds', '"$@"'],
  ] as const)
    test(
      `${bash.label}: a second file that is read through ${how} takes the proof from the first one of its name`,
      { skip: bash.skip },
      async (context) => {
        // Act
        const run = await shownPauses(context, {
          bash: bash.path,
          files: {
            'run.sh': [
              '#!/bin/bash',
              'load=source',
              'read_again() {',
              `  ${command}`,
              '}',
              'cd one; . ./lib.sh',
              'cd ../two; read_again source ./lib.sh',
              'say',
            ],
            'one/lib.sh': ['say() {', '  echo hello', '}'],
            'two/lib.sh': ['say() {', '  echo hello', '}'],
          },
          breakpoints: { 'one/lib.sh': [2] },
        })

        // Assert
        assert.deepEqual(run.shown, [])
        assert.equal(run.stdout, 'hello\n')
        assert.equal(run.console, `lib.sh line 2 ${WHICH_FILE}`)
      },
    )

  // The shell remembers the commands it asked about; a text that holds another command as one of its rows must not answer for that one.
  test(
    `${bash.label}: a text that quotes the command does not hide the read of a file`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            'load=source',
            "usage='",
            '$load ./lib.sh',
            "'",
            'cd one; . ./lib.sh',
            'cd ../two',
            '$load ./lib.sh',
            'say',
          ],
          'one/lib.sh': ['say() {', '  echo hello', '}'],
          'two/lib.sh': ['say() {', '  echo hello', '}'],
        },
        breakpoints: { 'one/lib.sh': [2] },
      })

      // Assert
      assert.deepEqual(run.shown, [])
      assert.equal(run.stdout, 'hello\n')
    },
  )

  // Such a line used to end in "not shown", although Codebook can look up what the variable holds.
  test(
    `${bash.label}: a file read through a command in a variable is shown`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': ['#!/bin/bash', 'load=source', '$load ./lib.sh', 'say'],
          'lib.sh': ['say() {', '  echo hello', '}'],
        },
        breakpoints: { 'lib.sh': [2] },
      })

      // Assert
      assert.deepEqual(run.shown, [['say lib.sh:2', '"echo hello"']])
      assert.equal(run.stdout, 'hello\n')
      assert.equal(run.console, '')
    },
  )

  // An ignored signal, or one with its default again, has no handler that could have read another file; only one of the spellings was known.
  for (const ignoring of [
    'trap "" INT',
    `trap -- '' INT`,
    'trap -- "" INT',
    'trap -- - INT',
  ])
    test(
      `${bash.label}: a file of a relative name is shown after ${ignoring}`,
      { skip: bash.skip },
      async (context) => {
        // Act
        const run = await shownPauses(context, {
          bash: bash.path,
          files: {
            'run.sh': ['#!/bin/bash', ignoring, '. ./lib.sh', 'say'],
            'lib.sh': ['say() {', '  echo hello', '}'],
          },
          breakpoints: { 'lib.sh': [2] },
        })

        // Assert
        assert.deepEqual(run.shown, [['say lib.sh:2', '"echo hello"']])
        assert.equal(run.stdout, 'hello\n')
        assert.equal(run.console, '')
      },
    )

  // The function ran past its breakpoint, and nothing said why: the file was looked for under the name the script wrote.
  test(
    `${bash.label}: a file pauses that the script names in other letter case than the disk`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const probe = await folderWith({ 'lib.sh': '' })
      const isOneFile = existsSync(probe.at('Lib.sh'))
      await probe.dispose()
      if (!isOneFile) {
        context.skip('this disk holds Lib.sh and lib.sh as two files')
        return
      }

      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': ['#!/bin/bash', '. "$PWD/Lib.sh"', 'say'],
          'lib.sh': ['say() {', '  echo hello', '}'],
        },
        breakpoints: { 'lib.sh': [2] },
      })

      // Assert
      assert.deepEqual(run.shown, [['say lib.sh:2', '"echo hello"']])
      assert.equal(run.stdout, 'hello\n')
    },
  )

  // `echo b` was found in `echo banana`, so the pause showed a line that had not run yet.
  test(
    `${bash.label}: the code of an eval is not shown as a line whose text only begins like it`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            String.raw`eval "$(printf 'echo a\necho b\n')"`,
            'echo banana',
          ],
        },
        breakpoints: { 'run.sh': [3] },
      })

      // Assert
      assert.deepEqual(run.shown, [['main run.sh:3', '"echo banana"']])
      assert.equal(run.stdout, 'a\nb\nbanana\n')
    },
  )

  // A check script removes its copy of the tool at once; the stop stands in the cited tool all the same.
  test(
    `${bash.label}: a copy of a cited file that is removed after it was read is shown as the cited file`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            "sed '$d' tool.sh > copy",
            '. ./copy; rm copy',
            'greet',
          ],
          'tool.sh': TOOL,
        },
        cites: ['tool.sh'],
        breakpoints: { 'tool.sh': [5] },
      })

      // Assert
      assert.deepEqual(run.shown, [['greet tool.sh:5', '"echo hello"']])
    },
  )

  // A caller's line in a file that changed would point the learner at text that did not run.
  test(
    `${bash.label}: a calling function keeps its name and line, but no file, when its file changed`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await shownPauses(context, {
        bash: bash.path,
        files: {
          'run.sh': [
            '#!/bin/bash',
            '. ./lib.sh',
            'inner() {',
            '  echo inner',
            '}',
            'echo > lib.sh',
            'outer',
          ],
          'lib.sh': ['outer() {', '  inner', '}'],
        },
        breakpoints: { 'run.sh': [4] },
      })

      // Assert
      assert.deepEqual(run.stops, ['inner run.sh:4'])
      assert.deepEqual(run.stacks, [
        ['inner run.sh:4', 'outer undefined:2', 'main run.sh:7'],
      ])
    },
  )
}
