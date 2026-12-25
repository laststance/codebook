import assert from 'node:assert/strict'
import { existsSync, symlinkSync } from 'node:fs'
import { test, type TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { BashFieldReader } from '../pausedBashShell'
import { createCliArgKnownValueMask } from '../utils/maskRustBinArgValues'

import {
  BASHES,
  bashVersionOf,
  type DebuggedResult,
  folderWith,
  runPlainly,
  runUnderDebugger,
} from './utils/bashUnderDebugger'

/** What the Variables view holds at one pause: each scope in its order, whether it is folded, and its variables. */
type SeenScope = {
  name: string
  isFolded: boolean
  variables: Record<string, unknown>
}

/** Runs a script alone and then with a pause on one line, where every scope is read. */
async function variablesAt(
  context: TestContext,
  options: { bash: string; script: string[]; line: number },
): Promise<{
  alone: { stdout: string; stderr: string; exitCode: number }
  run: DebuggedResult
  scopes: SeenScope[]
  has(file: string): boolean
}> {
  const repository = await folderWith({
    'run.sh': [...options.script, ''].join('\n'),
  })
  context.after(() => repository.dispose())
  const run = {
    bash: options.bash,
    folder: repository.folder,
    script: 'run.sh',
  }
  const alone = await runPlainly(run)
  const scopes: SeenScope[] = []
  const debugged = await runUnderDebugger({
    ...run,
    breakpoints: { 'run.sh': [options.line] },
    async onPause(pause) {
      const listed = await pause.request<{ scopes: DebugProtocol.Scope[] }>(
        'scopes',
        { frameId: 1 },
      )
      for (const { name, expensive } of listed.scopes)
        scopes.push({
          name,
          isFolded: expensive,
          variables: await pause.scope(name),
        })
    },
  })
  return {
    alone,
    run: debugged,
    scopes,
    has: (file) => existsSync(repository.at(file)),
  }
}

/** Adds up what `times` prints: the processor time of the script's shell and of the shells it started, the debugger's work among it. A busy machine changes the time that passes, not this. */
function processorSecondsOf(times: string): number {
  return [...times.matchAll(/(\d+)m([\d.]+)s/g)].reduce(
    (sum, [, minutes, seconds]) => sum + Number(minutes) * 60 + Number(seconds),
    0,
  )
}

for (const bash of BASHES) {
  // The list was longer than a connection may be, and the script ended with it.
  test(
    `${bash.label}: a function that holds nine megabytes in a local goes on, and Locals says that they are not listed`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const { scopes, run } = await variablesAt(context, {
        bash: bash.path,
        script: [
          '#!/bin/bash',
          'work() {',
          '  local payload name=ada',
          "  printf -v payload '%*s' 9000000 x",
          '  echo "${#payload} $name"',
          '}',
          'work',
        ],
        line: 5,
      })

      // Assert
      const [locals] = scopes
      assert.equal(locals?.name, 'Locals')
      assert.match(
        String(locals?.variables['not listed']),
        /^Bash cannot list them here .* Globals and Callers holds them\.$/,
      )
      const others = scopes.find(({ name }) => name === 'Globals and Callers')
      assert.equal(others?.isFolded, false)
      assert.equal(others?.variables.name, '"ada"')
      assert.equal(
        others?.variables.payload,
        '[not shown: 9,000,000 characters]',
      )
      assert.equal(run.stdout, '9000000 ada\n')
      assert.equal(run.exitCode, 0)
    },
  )

  // The report of the pause was longer than a connection may be: the script got SIGTERM, and the run called that the script's result.
  test(
    `${bash.label}: a function called with nine megabytes pauses, shows the argument's length and goes on`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const { alone, run, scopes } = await variablesAt(context, {
        bash: bash.path,
        script: [
          '#!/bin/bash',
          'size() {',
          '  echo "${#1} $2"',
          '}',
          'printf -v text "%9000000s" x',
          'size "$text" two',
        ],
        line: 3,
      })

      // Assert
      assert.deepEqual(run.stops, ['size run.sh:3'])
      assert.deepEqual(
        scopes.find(({ name }) => name === 'Arguments')?.variables,
        {
          '$#': '"2"',
          $1: '[not shown: 9,000,000 characters]',
          $2: '"two"',
        },
      )
      assert.equal(alone.stdout, '9000000 two\n')
      assert.equal(run.stdout, alone.stdout)
      assert.equal(run.stderr, '')
      assert.equal(run.exitCode, 0)
    },
  )

  // `local -` keeps the shell's options; the list Bash prints then began with a variable `local` that nobody had set.
  test(
    `${bash.label}: a function that keeps the shell's options with local - lists only its variables`,
    {
      skip:
        bash.skip ||
        (bashVersionOf(bash.path).startsWith('3.') &&
          'Bash 3.2 does not know local -'),
    },
    async (context) => {
      // Act
      const { run, scopes } = await variablesAt(context, {
        bash: bash.path,
        script: [
          '#!/bin/bash',
          'list() {',
          '  local - name=ada',
          '  set -f',
          '  echo *',
          '}',
          'list',
        ],
        line: 5,
      })

      // Assert
      assert.equal(scopes[0]?.name, 'Locals')
      assert.deepEqual(scopes[0]?.variables, { name: '"ada"' })
      assert.equal(run.stdout, '*\n')
    },
  )

  // Cursor adds variables of its own to every process Codebook starts. They stood first among the script's own.
  test(
    `${bash.label}: a variable the editor adds to the script's environment stands under Environment`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        // Stands where Bash does, and adds a variable as the editor does.
        editor: `#!/bin/sh\nexport EDITOR_SPAWN_CHAIN=1\nexec ${bash.path} "$@"\n`,
        'run.sh': '#!/bin/bash\nexport mine=2\necho "$mine"\n',
      })
      context.after(() => repository.dispose())
      let own: Record<string, unknown> = {}
      let environment: Record<string, unknown> = {}

      // Act
      await runUnderDebugger({
        bash: repository.at('editor'),
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause) {
          own = await pause.scope('Script variables')
          environment = await pause.scope('Environment')
        },
      })

      // Assert
      assert.deepEqual(own, { mine: '"2"' })
      assert.deepEqual(environment, {
        EDITOR_SPAWN_CHAIN: '"1"',
        LANG: '"en_US.UTF-8"',
        PATH: '"/usr/bin:/bin"',
      })
    },
  )

  // The view listed two empty names and a depth where the script holds neither.
  test(
    `${bash.label}: FUNCNAME and BASH_SUBSHELL read as the script left them`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const { scopes, run } = await variablesAt(context, {
        bash: bash.path,
        script: [
          '#!/bin/bash',
          'unset FUNCNAME BASH_SUBSHELL',
          'BASH_SUBSHELL=mine',
          'echo "$BASH_SUBSHELL"',
        ],
        line: 4,
      })

      // Assert
      const shell = scopes.find(({ name }) => name === 'Shell')?.variables ?? {}
      assert.equal(shell.FUNCNAME, '[not set]')
      assert.equal(shell.BASH_SUBSHELL, '"mine"')
      assert.deepEqual(run.stacks, [['main run.sh:4']])
      assert.equal(run.stdout, 'mine\n')
    },
  )

  // The question "how does the tool find its own place when it is started through a link?" got no value: these variables hold the debugger's own functions at a pause.
  test(
    `${bash.label}: $0 and the variables of the call stack show what the paused line itself reads in them`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const line =
        'echo "$0|${BASH_SOURCE[*]}|${FUNCNAME[*]-}|${BASH_LINENO[*]}|$LINENO"'
      const repository = await folderWith({
        'scripts/tool': [
          '#!/bin/bash',
          line,
          'find_place() {',
          `  ${line}`,
          '}',
          'find_place',
          '. ./lib.sh',
          `text=$(${line}); echo "$text"`,
          '',
        ].join('\n'),
        'lib.sh': [line, 'from_lib() {', `  ${line}`, '}', 'from_lib', ''].join(
          '\n',
        ),
        'bin/keep': '',
      })
      context.after(() => repository.dispose())
      symlinkSync('../scripts/tool', repository.at('bin/tool'))
      const shown: string[] = []

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'bin/tool',
        target: { script: repository.at('scripts/tool') },
        breakpoints: { 'scripts/tool': [2, 4], 'lib.sh': [1, 3] },
        async onPause(pause) {
          const { $0, BASH_SOURCE, FUNCNAME, BASH_LINENO, LINENO } =
            await pause.scope('Shell')
          const list = (value: unknown): string =>
            typeof value === 'object' && value !== null
              ? Object.values(value).join(' ')
              : ''
          shown.push(
            [$0, list(BASH_SOURCE), list(FUNCNAME), list(BASH_LINENO), LINENO]
              .join('|')
              .replaceAll('"', ''),
          )
        },
      })

      // Assert
      assert.deepEqual(shown, [
        'bin/tool|bin/tool||0|2',
        'bin/tool|bin/tool bin/tool|find_place main|6 0|4',
        'bin/tool|./lib.sh bin/tool||7 0|1',
        'bin/tool|./lib.sh ./lib.sh bin/tool|from_lib source main|5 7 0|3',
      ])
      assert.deepEqual(run.stdout.split('\n').slice(0, 4), shown)
    },
  )

  // The editor opens the first scope by itself; in a script's main part that was an empty "Locals", and its variables stood folded below.
  test(
    `${bash.label}: outside a function the script's own variables stand open, and there is no Locals`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const { scopes } = await variablesAt(context, {
        bash: bash.path,
        script: ['#!/bin/bash', 'keep=1', 'names=(a "b c")', 'echo "$keep"'],
        line: 4,
      })

      // Assert
      assert.deepEqual(
        scopes.map(({ name, isFolded }) => [name, isFolded]),
        [
          ['Script variables', false],
          ['Arguments', false],
          ['Shell', false],
          ['Environment', true],
        ],
      )
      assert.deepEqual(scopes[0]?.variables, {
        keep: '"1"',
        names: { '[0]': '"a"', '[1]': '"b c"' },
      })
    },
  )

  // In a function its own values come first, and everything else needs a click.
  test(
    `${bash.label}: in a function its locals and arguments stand open, and a function without locals shows none`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const script = [
        '#!/bin/bash',
        'mode=fast',
        'with_local() {',
        '  local item="$1"',
        '  echo "$item"',
        '}',
        'without_local() {',
        '  echo "$1"',
        '}',
        'with_local a; without_local b',
      ]

      // Act
      const withLocal = await variablesAt(context, {
        bash: bash.path,
        script,
        line: 5,
      })
      const withoutLocal = await variablesAt(context, {
        bash: bash.path,
        script,
        line: 8,
      })

      // Assert
      const placesOf = (scopes: SeenScope[]): Array<[string, boolean]> =>
        scopes.map(({ name, isFolded }) => [name, isFolded])
      assert.deepEqual(placesOf(withLocal.scopes), [
        ['Locals', false],
        ['Arguments', false],
        ['Shell', false],
        ['Globals and Callers', true],
        ['Environment', true],
      ])
      assert.deepEqual(withLocal.scopes[0]?.variables, { item: '"a"' })
      assert.deepEqual(placesOf(withoutLocal.scopes), [
        ['Arguments', false],
        ['Shell', false],
        ['Globals and Callers', true],
        ['Environment', true],
      ])
    },
  )

  // Every value is a question to the paused shell; a script that made thousands of variables must not hold the view for minutes.
  test(
    `${bash.label}: of more than 256 variables the first ones are listed, with the number of the others`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const { scopes } = await variablesAt(context, {
        bash: bash.path,
        script: [
          '#!/bin/bash',
          'for ((n = 100; n < 400; n++)); do printf -v "name_$n" %s "$n"; done',
          'echo ready',
        ],
        line: 3,
      })

      // Assert
      const { variables = {} } = scopes[0] ?? {}
      assert.equal(Object.keys(variables).length, 257)
      assert.equal(variables.name_100, '"100"')
      assert.equal(
        variables['not listed'],
        '45 more variables. The article can ask for one by its name.',
      )
    },
  )

  // `read` without a name writes to REPLY; where the script had made it read-only, the list of locals stayed empty and Bash printed an error.
  test(
    `${bash.label}: a script that makes REPLY and IFS read-only shows its locals and gives the output it gives alone`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const { alone, run, scopes } = await variablesAt(context, {
        bash: bash.path,
        script: [
          '#!/bin/bash',
          'readonly REPLY=mine IFS=,',
          'work() {',
          '  local first="a b" second=c',
          '  echo "$first $second $REPLY"',
          '}',
          'work',
        ],
        line: 5,
      })

      // Assert
      assert.deepEqual(scopes[0], {
        name: 'Locals',
        isFolded: false,
        variables: { first: '"a b"', second: '"c"' },
      })
      assert.deepEqual(
        [run.stdout, run.stderr, run.exitCode],
        [alone.stdout, alone.stderr, alone.exitCode],
      )
    },
  )

  // Bash 5 runs the DEBUG trap in the subshell that lists the locals: a pause of a large tool took 1.4 seconds, one question for each command of the debugger's own.
  test(
    `${bash.label}: reading the values at a pause asks Codebook about no command of the debugger's own`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const connections = new Map<BashFieldReader, string[]>()
      const next = BashFieldReader.prototype.next
      context.mock.method(
        BashFieldReader.prototype,
        'next',
        async function (this: BashFieldReader) {
          const field = await next.call(this)
          connections.set(this, [...(connections.get(this) ?? []), field])
          return field
        },
      )

      // Act
      const { scopes } = await variablesAt(context, {
        bash: bash.path,
        script: [
          '#!/bin/bash',
          'work() {',
          '  local first=1',
          '  total=$((first + 1))',
          '  echo "$first"',
          '}',
          'work',
        ],
        line: 5,
      })

      // Assert
      const asked = [...connections.values()].flatMap(
        ([kind, _secret, command]) => (kind === 'command' ? [command] : []),
      )
      assert.deepEqual(scopes[0]?.variables, { first: '"1"' })
      assert.deepEqual(asked, ['total=$((first + 1))'])
    },
  )

  // Every row was cut off the whole list behind it: with this script a pause took 24 seconds on Bash 3.2.
  test(
    `${bash.label}: a script with 2,000 read-only texts pauses without a wait`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const { scopes, run } = await variablesAt(context, {
        bash: bash.path,
        script: [
          '#!/bin/bash',
          "printf -v text '%0150d' 7",
          'for ((n = 1000; n < 3000; n++)); do readonly "text_$n=$text"; done',
          'work() { local first=1',
          '  echo "$first"',
          '}',
          'work; times',
        ],
        line: 5,
      })

      // Assert
      assert.deepEqual(scopes[0]?.variables, { first: '"1"' })
      const seconds = processorSecondsOf(run.stdout)
      assert.ok(seconds > 0 && seconds < 8, `the shells worked ${seconds} s`)
    },
  )

  // A name reference with `i++` in its index counted up at every look at it, so the script went on with other values than it has alone.
  test(
    `${bash.label}: a name reference is shown with the name it refers to and runs nothing`,
    {
      skip:
        bash.skip ||
        (bashVersionOf(bash.path).startsWith('3.')
          ? 'Bash 3.2 has no name references'
          : false),
    },
    async (context) => {
      // Act
      const { alone, run, scopes, has } = await variablesAt(context, {
        bash: bash.path,
        script: [
          '#!/bin/bash',
          'work() {',
          '  local i=0 values=(red blue)',
          "  local -n next='values[i++]' made='values[$(touch made)]' all=values",
          '  echo "$i"',
          '  echo "${all[0]}"',
          '}',
          'work',
        ],
        line: 5,
      })

      // Assert
      assert.deepEqual(scopes[0]?.variables, {
        all: 'refers to values',
        i: '"0"',
        made: 'refers to values[$(touch made)]',
        next: 'refers to values[i++]',
        values: { '[0]': '"red"', '[1]': '"blue"' },
      })
      assert.equal(run.stdout, alone.stdout)
      assert.equal(run.stdout, '0\nred\n')
      assert.equal(run.stderr, '')
      assert.equal(has('made'), false)
    },
  )
}

// The value was masked where it stood as `$2`, and readable where the script used it as a key.
test(
  'the key of an associative array is masked like a value',
  { skip: BASHES[1]?.skip },
  async (context) => {
    // Arrange
    const repository = await folderWith({
      'run.sh': '#!/bin/bash\ndeclare -A seen\nseen["$1"]=ok\necho end\n',
    })
    context.after(() => repository.dispose())
    let own: Record<string, unknown> = {}

    // Act
    await runUnderDebugger({
      bash: BASHES[1]?.path ?? '',
      folder: repository.folder,
      script: 'run.sh',
      args: ['demo5832'],
      breakpoints: { 'run.sh': [4] },
      target: {
        sanitizeValue: (text) => text.replaceAll('demo5832', '[masked]'),
      },
      async onPause(pause) {
        own = await pause.scope('Script variables')
      },
    })

    // Assert
    assert.deepEqual(own, { seen: { '[[masked]]': '"ok"' } })
  },
)

// The end of the output waited up to a second for the rest of a secret, and the pause was told before it.
test(
  'with a declared secret, the output before a pause is told whole before the pause',
  { skip: BASHES[0]?.skip },
  async (context) => {
    // Arrange
    const repository = await folderWith({
      'run.sh': '#!/bin/bash\necho "ready to ship"\nsleep 0.3\necho end\n',
    })
    context.after(() => repository.dispose())
    const known = createCliArgKnownValueMask(
      (text) => text,
      ['demo5832'],
      undefined,
      () => undefined,
    )

    // Act
    const { told } = await runUnderDebugger({
      bash: BASHES[0]?.path ?? '',
      folder: repository.folder,
      script: 'run.sh',
      breakpoints: { 'run.sh': [4] },
      target: { knownOutput: known?.knownValues },
    })

    // Assert
    const pause = told.findIndex((entry) => entry.startsWith('stopped'))
    assert.equal(told.slice(0, pause).join(''), 'ready to ship\n')
  },
)

// Such a command is a list a script printed with `declare -p` and reads back. Bash names its whole text, which was longer than a connection may be, and the script got SIGTERM.
test(
  'an eval of nine megabytes runs as it does alone, also under the number of a line with a breakpoint',
  { skip: BASHES[0]?.skip },
  async (context) => {
    // Arrange
    const repository = await folderWith({
      'run.sh': [
        '#!/bin/bash',
        'printf -v text "%9000000s" x',
        `eval "copy='$text'"`,
        'echo "${#copy}"',
        '',
      ].join('\n'),
    })
    context.after(() => repository.dispose())

    // Act
    const run = await runUnderDebugger({
      bash: BASHES[0]?.path ?? '',
      folder: repository.folder,
      script: 'run.sh',
      breakpoints: { 'run.sh': [3, 4] },
    })

    // Assert
    assert.deepEqual(run.stops, ['main run.sh:3', 'main run.sh:4'])
    assert.equal(run.stdout, '9000000\n')
    assert.equal(run.stderr, '')
    assert.equal(run.exitCode, 0)
  },
)
