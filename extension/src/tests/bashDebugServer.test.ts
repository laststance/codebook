import assert from 'node:assert/strict'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'

import { BashFieldReader, PausedBashShell } from '../pausedBashShell'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'

import {
  BASHES,
  bashVersionOf,
  folderWith,
  markedLines,
  runPlainly,
  runUnderDebugger,
  type SeenPause,
} from './utils/bashUnderDebugger'
import { removeTestFolder } from './utils/removeTestFolder'

const FIXTURES = resolve(__dirname, '../../src/tests/fixtures/bash')

/** Each script with the pauses it has to make: every line marked `# @stop`, in the order the script reaches them. */
const SCRIPTS: ReadonlyArray<{
  script: string
  what: string
  stops: string[]
  /** The pauses in a newer Bash, where they differ. */
  newerStops?: string[]
}> = [
  {
    script: 'function.sh',
    what: 'a line in a function',
    stops: ['greet function.sh:5'],
  },
  {
    script: 'sourced.sh',
    what: 'a sourced file, at its top level and in a function',
    stops: ['source words.sh:2', 'say_word words.sh:5'],
  },
  {
    script: 'substitution.sh',
    what: 'a function called in $( … ), once inside another',
    stops: [
      'make substitution.sh:4 in a subshell',
      'make substitution.sh:4 in a subshell',
    ],
  },
  {
    script: 'pipeline.sh',
    what: 'a loop at the end of a pipeline whose PIPESTATUS is read later',
    stops: [
      'main pipeline.sh:4 in a subshell',
      'main pipeline.sh:4 in a subshell',
      'main pipeline.sh:8',
    ],
  },
  {
    script: 'parallel.sh',
    what: 'three background jobs that reach one line together',
    stops: [
      'job parallel.sh:4 in a subshell',
      'job parallel.sh:4 in a subshell',
      'job parallel.sh:4 in a subshell',
    ],
  },
  {
    script: 'background.sh',
    what: 'a background job, a subshell and <( … )',
    stops: [
      'job background.sh:4 in a subshell',
      'main background.sh:8 in a subshell',
      'main background.sh:9',
    ],
  },
  {
    script: 'exittrap.sh',
    what: 'a function an EXIT trap calls',
    stops: ['cleanup exittrap.sh:5'],
  },
  {
    script: 'termtrap.sh',
    what: 'a function a TERM trap calls',
    stops: ['on_term termtrap.sh:3'],
  },
  {
    script: 'errtrap.sh',
    what: 'a failing command and the ERR trap it sets off',
    stops: ['main errtrap.sh:8', 'on_err errtrap.sh:3'],
    // It also sets the trap off for `( false )`.
    newerStops: [
      'main errtrap.sh:8',
      'on_err errtrap.sh:3',
      'on_err errtrap.sh:3',
    ],
  },
  {
    script: 'sete.sh',
    what: 'a script that set -e ends at a failing command',
    stops: [
      'main sete.sh:6',
      'main sete.sh:7',
      'main sete.sh:8',
      'main sete.sh:10',
    ],
  },
  {
    script: 'sete2.sh',
    what: '$? and PIPESTATUS read right after a pause',
    stops: ['main sete2.sh:3', 'main sete2.sh:5', 'main sete2.sh:8'],
  },
  {
    script: 'setu.sh',
    what: 'a script that set -u ends at a missing variable',
    stops: ['f setu.sh:6', 'f setu.sh:6', 'main setu.sh:11'],
  },
  {
    script: 'execs.sh',
    what: 'exec with redirections, then exec of a program',
    stops: [
      'main execs.sh:3',
      'main execs.sh:7',
      'main execs.sh:11',
      'main execs.sh:12',
    ],
  },
  {
    script: 'execbash.sh',
    what: 'exec of another Bash script, which is not paused',
    stops: ['main execbash.sh:2'],
  },
  {
    script: 'child.sh',
    what: 'a Bash script run as its own process, which sees nothing of the debugger',
    stops: ['main child.sh:2'],
  },
  {
    script: 'compound.sh',
    what: 'if, for, case and (( … ))',
    stops: [
      'main compound.sh:3',
      'main compound.sh:8',
      'main compound.sh:9',
      'main compound.sh:10',
      'main compound.sh:8',
      'main compound.sh:9',
      'main compound.sh:14',
    ],
  },
  {
    script: 'owntrap.sh',
    what: 'a function of the script that is named trap',
    stops: ['main owntrap.sh:6'],
  },
  {
    script: 'pipestatus.sh',
    what: 'the lines that read the exit codes of pipelines of two to six commands',
    stops: [
      'main pipestatus.sh:3',
      'main pipestatus.sh:5',
      'main pipestatus.sh:7',
      'main pipestatus.sh:9',
      'main pipestatus.sh:11',
      'main pipestatus.sh:13',
    ],
  },
  {
    script: 'strict.sh',
    what: 'the top level of a script under set -euo pipefail, in the folder it changed to',
    stops: ['main strict.sh:4', 'source words.sh:2', 'say_word words.sh:5'],
  },
  {
    script: 'whileread.sh',
    what: 'a loop that reads a here-document',
    stops: ['main whileread.sh:3', 'main whileread.sh:3'],
  },
  {
    script: 'values.sh',
    what: 'variables with quotes, line breaks and Japanese text',
    stops: ['inner values.sh:18'],
  },
  {
    script: 'multisubst.sh',
    what: 'the lines after a $( … ) of several lines',
    stops: ['main multisubst.sh:6', 'main multisubst.sh:7'],
  },
]

/** Temporary names differ from run to run. */
const withoutTemporaryNames = (text: string): string =>
  text.replaceAll(/tmp\.\w+/g, 'tmp.X')

let folder = ''
before(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'codebook-bash-')))
  cpSync(FIXTURES, folder, { recursive: true })
})
after(() => removeTestFolder(folder))

for (const bash of BASHES) {
  for (const { script, what, stops, newerStops } of SCRIPTS)
    // A debugger that changes $?, PIPESTATUS, the order of the output or the exit code would explain a run the learner never gets.
    test(
      `${bash.label} pauses in ${what} and gives the output it gives alone`,
      {
        skip: bash.skip,
      },
      async () => {
        // Arrange
        const run = { bash: bash.path, folder, script }
        const alone = await runPlainly(run)

        // Act
        const debugged = await runUnderDebugger({
          ...run,
          breakpoints: {
            [script]: markedLines(join(folder, script)),
            'lib/words.sh': markedLines(join(folder, 'lib/words.sh')),
          },
          onPause: async (pause) => {
            // Every read runs commands in the script's own shell, under its own options.
            for (const scope of [
              'Script variables',
              'Locals',
              'Arguments',
              'Shell',
              'Globals and Callers',
              'Environment',
            ])
              await pause.scope(scope)
          },
        })

        // Assert
        const isNewer = !bashVersionOf(bash.path).startsWith('3.')
        assert.deepEqual(debugged.stops, (isNewer && newerStops) || stops)
        assert.equal(debugged.exitCode, alone.exitCode)
        assert.equal(
          withoutTemporaryNames(debugged.stdout),
          withoutTemporaryNames(alone.stdout),
        )
        assert.equal(debugged.stderr, alone.stderr)
      },
    )

  // The values stand in the editor, the chat and the replay; a quote or a line break in one must not change another.
  test(
    `${bash.label} shows a function's variables, arguments and state as they are`,
    {
      skip: bash.skip,
    },
    async () => {
      // Arrange
      const seen: Record<string, Record<string, unknown>> = {}
      let stack: string[] = []
      const readAll = async (pause: SeenPause): Promise<void> => {
        stack = pause.stack
        for (const name of [
          'Locals',
          'Arguments',
          'Shell',
          'Globals and Callers',
        ])
          seen[name] = await pause.scope(name)
      }

      // Act
      await runUnderDebugger({
        bash: bash.path,
        folder,
        script: 'values.sh',
        breakpoints: { 'values.sh': [18] },
        onPause: readAll,
      })

      // Assert
      assert.deepEqual(stack, [
        'inner values.sh:18',
        'outer values.sh:8',
        'main values.sh:20',
      ])
      const { map: _mapOfBash4, ...locals } = seen.Locals ?? {}
      assert.deepEqual(locals, {
        empty: '""',
        fake: String.raw`"x\nnot_a_local=1\ndeclare -- also_not=\"1\""`,
        fixed: '"readonly local"',
        japanese: '"日本語 → ok"',
        list: {
          '[0]': '"a b"',
          '[1]': String.raw`"c\nd=1"`,
          '[2]': '""',
          '[3]': '"日本"',
          '[9]': '"sparse"',
        },
        newline: String.raw`"line1\nline2\n"`,
        number: '"42"',
        password: '[masked]',
        quoted: '"it\'s \\"q\\" $HOME `x`"',
        shadow: '"inner shadow"',
        unset_one: locals.unset_one,
      })
      assert.deepEqual(seen.Arguments, {
        '$#': '"4"',
        $1: '"first arg"',
        $2: String.raw`"second\narg"`,
        $3: '""',
        $4: `"quote \\" and ' and $(date)"`,
      })
      const { PIPESTATUS: pipeStatus, ...state } = seen.Shell ?? {}
      assert.ok(pipeStatus, 'the exit codes of the last pipeline are listed')
      assert.deepEqual(state, {
        '$?': '"0"',
        PWD: JSON.stringify(folder),
        BASH_COMMAND: String.raw`"echo \"ok\""`,
        BASH_SUBSHELL: '"0"',
        $0: '"values.sh"',
        BASH_SOURCE: {
          '[0]': '"values.sh"',
          '[1]': '"values.sh"',
          '[2]': '"values.sh"',
        },
        FUNCNAME: { '[0]': '"inner"', '[1]': '"outer"', '[2]': '"main"' },
        BASH_LINENO: { '[0]': '"8"', '[1]': '"20"', '[2]': '"0"' },
        LINENO: '"18"',
      })
      assert.deepEqual(seen['Globals and Callers'], {
        API_TOKEN: '[masked]',
        EXPORTED_NAME: '"exported value"',
        GLOBAL_LIST: { '[0]': '"g one"', '[1]': '"g two"' },
        LIMIT: '"10"',
        caller_only: '"from outer"',
      })
    },
  )

  // The value of a secret must not even reach Codebook's process, nor that of a readonly local, which Bash lists with its value.
  for (const { what, declared, name = 'password', scope } of [
    {
      what: 'beside other locals',
      declared: "local password='hunter2-local'",
      scope: 'Locals',
    },
    {
      // Every name that ends like PWD counted as a folder.
      what: 'that ends like the name of a folder',
      declared: "local DB_PWD='hunter2-local'",
      name: 'DB_PWD',
      scope: 'Locals',
    },
    {
      // Bash prints locals with their values only, and this one cannot be emptied for that moment.
      what: 'that is readonly',
      declared: "local -r password='hunter2-readonly'",
      scope: 'Globals and Callers',
    },
    {
      what: 'that is an array',
      declared: "local -a password=('hunter2-list' $'hunter2\\n\")\\nuser=x')",
      scope: 'Globals and Callers',
    },
  ])
    test(
      `${bash.label} sends no value of a variable ${what} whose name can hold a secret, and shows the others`,
      {
        skip: bash.skip,
      },
      async (context) => {
        // Arrange
        const script = await folderWith({
          'secret.sh': [
            '#!/bin/bash',
            'export API_TOKEN=hunter2-global',
            'login() {',
            `  ${declared}`,
            '  local user=ada',
            '  echo "ready"',
            '}',
            'login',
            '',
          ].join('\n'),
        })
        const received: string[] = []
        const next = BashFieldReader.prototype.next
        context.mock.method(
          BashFieldReader.prototype,
          'next',
          async function (this: BashFieldReader) {
            const field = await next.call(this)
            received.push(field)
            return field
          },
        )
        let locals: Record<string, unknown> = {}
        let shown: Record<string, unknown> = {}
        let password: unknown

        // Act
        await runUnderDebugger({
          bash: bash.path,
          folder: script.folder,
          script: 'secret.sh',
          breakpoints: { 'secret.sh': [6] },
          async onPause(pause) {
            locals = await pause.scope('Locals')
            shown = { ...(await pause.scope('Globals and Callers')), ...locals }
            password = (await pause.scope(scope))[name]
          },
        })
        await script.dispose()

        // Assert
        assert.equal(password, '[masked]')
        assert.equal(shown.user, '"ada"')
        assert.equal(shown.API_TOKEN, '[masked]')
        assert.equal(received.includes('ada'), true)
        assert.equal(received.join('').includes('hunter2'), false)
      },
    )

  // A child that ends while the shell connects interrupts the connection (SIGCHLD); before the second try every third pause was lost.
  test(
    `${bash.label} keeps every pause while background jobs end`,
    {
      skip: bash.skip,
    },
    async () => {
      // Arrange
      const script = await folderWith({
        'busy.sh': [
          '#!/bin/bash',
          'n=0',
          'while ((n < 100)); do',
          '  (exit 0) & (exit 0) &',
          '  n=$((n + 1))',
          'done',
          'wait',
          'echo "$n"',
          '',
        ].join('\n'),
      })

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder: script.folder,
        script: 'busy.sh',
        breakpoints: { 'busy.sh': [5] },
      })
      await script.dispose()

      // Assert
      assert.equal(debugged.stops.length, 100)
      assert.equal(debugged.stdout, '100\n')
      assert.equal(debugged.stderr, '')
    },
  )

  // Value: protects=a stop pauses although the learner has a breakpoint in the same script under the name of a link to it, whichever the editor sends first; fails_when=one list of breakpoints replaces the other; no_claim=whose pause it is (editorBreakpoints.test.ts).
  for (const names of [
    ['link.sh', 'run.sh'],
    ['run.sh', 'link.sh'],
  ] as const)
    test(
      `${bash.label} pauses at the breakpoints of a script and of a link to it, set in the order ${names.join(', ')}`,
      {
        skip: bash.skip,
      },
      async (context) => {
        // Arrange
        const script = await folderWith({
          'run.sh': '#!/bin/bash\na=1\nb=2\necho "$a$b"\n',
        })
        context.after(() => script.dispose())
        symlinkSync('run.sh', script.at('link.sh'))
        const lines = { 'link.sh': [3], 'run.sh': [4] }

        // Act
        const debugged = await runUnderDebugger({
          bash: bash.path,
          folder: script.folder,
          script: 'run.sh',
          breakpoints: Object.fromEntries(
            names.map((name) => [name, lines[name]]),
          ),
        })

        // Assert
        assert.deepEqual(debugged.stops, ['main run.sh:3', 'main run.sh:4'])
        assert.equal(debugged.stdout, '12\n')
      },
    )

  // A learner who stops a run expects the script to clean up after itself, and no bash to stay behind.
  test(
    `${bash.label} runs the EXIT trap and leaves no process when the run ends at a pause`,
    {
      skip: bash.skip,
    },
    async () => {
      // Arrange
      const marker = join(folder, `marker-${bash.path.length}`)

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder,
        script: 'endings.sh',
        args: [marker],
        breakpoints: {
          'endings.sh': markedLines(join(folder, 'endings.sh'), 'fn'),
        },
        onPause: async () => 'terminate',
      })

      // Assert
      assert.deepEqual(debugged.stops, ['work endings.sh:7'])
      assert.equal(debugged.exitCode, 143)
      assert.equal(debugged.stdout, '')
      assert.equal(readFileSync(marker, 'utf8'), 'cleanup 0\n')
      assert.equal(debugged.wasKilled, false)
      await waitUntil(
        () => debugged.server.isTreeGone(),
        'the end of the script',
      )
      assert.equal(isProcessGroupGone(debugged.server.pid ?? 0), true)
      await rm(marker)
    },
  )

  // In a subshell only the subshell would end by itself, and the script would go on without the learner.
  test(
    `${bash.label} ends the whole script when the run ends at a pause in a subshell`,
    {
      skip: bash.skip,
    },
    async () => {
      // Arrange
      const marker = join(folder, `submarker-${bash.path.length}`)

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder,
        script: 'endsub.sh',
        args: [marker],
        breakpoints: { 'endsub.sh': [5] },
        onPause: async () => 'terminate',
      })

      // Assert
      assert.deepEqual(debugged.stops, ['make endsub.sh:5 in a subshell'])
      assert.equal(debugged.exitCode, 143)
      assert.equal(debugged.stdout, '')
      assert.equal(existsSync(marker), true)
      await waitUntil(
        () => debugged.server.isTreeGone(),
        'the end of the script',
      )
      await rm(marker)
    },
  )

  // An editor that goes away must not leave the script running unwatched behind it.
  test(
    `${bash.label} ends a paused script whose debugger went away`,
    {
      skip: bash.skip,
    },
    async (context) => {
      // Arrange
      context.mock.method(
        PausedBashShell.prototype,
        'goOn',
        async function (this: PausedBashShell) {
          Reflect.get(this, 'socket').destroy()
        },
      )

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder,
        script: 'endings.sh',
        args: [join(folder, `gone-${bash.path.length}`)],
        breakpoints: { 'endings.sh': [7] },
      })

      // Assert
      assert.equal(debugged.exitCode, 143)
      assert.equal(debugged.stdout, '')
      assert.equal(
        debugged.stderr,
        'Codebook sent the script SIGTERM at line 7: its debugger did not answer.\n',
      )
    },
  )

  // Only the subshell ended, and the script went on with an empty text, unwatched, while the message said that it had ended.
  test(
    `${bash.label} ends the whole script when its debugger went away at a pause in a subshell`,
    {
      skip: bash.skip,
    },
    async (context) => {
      // Arrange
      const script = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          'part() {',
          '  echo row',
          '}',
          'text=$(part)',
          'touch after-the-end',
          '',
        ].join('\n'),
      })
      context.after(() => script.dispose())
      context.mock.method(
        PausedBashShell.prototype,
        'goOn',
        async function (this: PausedBashShell) {
          Reflect.get(this, 'socket').destroy()
        },
      )

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder: script.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
      })

      // Assert
      assert.equal(existsSync(script.at('after-the-end')), false)
      assert.equal(debugged.exitCode, 143)
      assert.equal(
        debugged.stderr,
        'Codebook sent the script SIGTERM at line 3: its debugger did not answer.\n',
      )
    },
  )

  // Without its debugger the script would run to its end with no pause, and with all its effects.
  test(
    `${bash.label} runs nothing of the script when it cannot reach the debugger`,
    {
      skip: bash.skip,
    },
    async (context) => {
      // Arrange
      let isRefused = false
      context.mock.method(
        BashFieldReader.prototype,
        'next',
        async () => 'another secret',
      )

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder,
        script: 'function.sh',
        breakpoints: { 'function.sh': [5] },
        target: { onNoContact: () => (isRefused = true) },
      })

      // Assert
      assert.equal(isRefused, true)
      assert.equal(debugged.hadContact, false)
      assert.equal(debugged.stdout, '')
      assert.deepEqual(debugged.stops, [])
    },
  )
}

// Another program on this Mac may try the port; without the run's secret it gets no line numbers and changes nothing.
test('a connection that does not name the secret gets no answer', async () => {
  // Arrange
  let answer: string | undefined

  // Act
  const debugged = await runUnderDebugger({
    bash: '/bin/bash',
    folder,
    script: 'function.sh',
    breakpoints: { 'function.sh': [5] },
    async onPause(_pause, _count, server) {
      const { port } = Reflect.get(server, 'listener').address()
      answer = await new Promise((resolve) => {
        let received = ''
        const stranger = createConnection({ port, host: '127.0.0.1' })
        stranger.on('data', (chunk) => (received += String(chunk)))
        stranger.on('close', () => resolve(received))
        stranger.on('error', () => resolve(received))
        stranger.write('hello\0not the secret\x005.3\0')
      })
    },
  })

  // Assert
  assert.equal(answer, '')
  assert.deepEqual(debugged.stops, ['greet function.sh:5'])
  assert.equal(debugged.exitCode, 0)
})

// A breakpoint that looks set and never pauses leaves the learner waiting; the gutter has to say why and where instead.
test('a breakpoint on a line without a command says which line to use', async () => {
  // Act
  const debugged = await runUnderDebugger({
    bash: '/bin/bash',
    folder,
    script: 'compound.sh',
    breakpoints: {
      'compound.sh': [1, 5, 7, 11, 16, 19, 24],
      // The editor sends the breakpoints of every open file.
      'notes.ts': [1],
    },
  })

  // Assert
  assert.deepEqual(
    debugged.breakpoints.map(({ verified, message }) => message ?? verified),
    [
      'Codebook cannot pause here: line 1 is a comment. Use a line that holds a command.',
      true,
      'Codebook cannot pause here: line 7 holds only a keyword such as fi, done, else or a bracket, which Bash does not run as a command. Use a line that holds a command.',
      true,
      'Codebook cannot pause here: line 16 is part of the command that begins on line 15. Use line 15.',
      'Codebook cannot pause here: line 19 is text of the here-document that the command on line 18 reads. Use line 18.',
      true,
      'This is no Bash file.',
    ],
  )
})

// The button stays in the editor's toolbar; without a sentence it would seem broken.
test('Pause and a command at a pause are answered with a sentence, and the script still goes on', async () => {
  // Arrange
  const answers: string[] = []

  // Act
  const debugged = await runUnderDebugger({
    bash: '/bin/bash',
    folder,
    script: 'function.sh',
    breakpoints: { 'function.sh': [5] },
    async onPause(pause) {
      for (const command of ['pause', 'evaluate'])
        await pause
          .request(command, { threadId: 1 })
          .catch((error: Error) => answers.push(error.message))
    },
  })

  // Assert
  assert.deepEqual(answers, [
    'Codebook cannot pause a Bash script between breakpoints. Stop the run, or wait for its next breakpoint.',
    "Codebook's Bash debugger does not answer evaluate.",
  ])
  assert.equal(debugged.exitCode, 0)
})
