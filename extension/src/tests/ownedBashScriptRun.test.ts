import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGone } from '../utils/isProcessGone'

import { bashScriptRun } from './utils/bashScriptRunHarness'
import { BASHES } from './utils/bashUnderDebugger'

/** A small command in the shape of a repository's tool: a dispatcher, a function with locals and a file it writes. */
const SETTINGS_TOOL = [
  '#!/bin/bash',
  'state=${STATE:-.}',
  'cmd_effort() {',
  '  local usage="usage: tool effort [low|high]" part',
  '  part="$state/effort.part"',
  '  case ${1:-} in',
  '    low|high)',
  `      printf '%s\\n' "$1" > "$part"`,
  '      mv "$part" "$state/effort" ;;',
  '    *) echo "$usage" >&2; return 2 ;;',
  '  esac',
  '  echo "effort is $1"',
  '}',
  'trap \'echo "bye"\' EXIT',
  'case ${1:-} in',
  '  effort) shift; cmd_effort "$@" ;;',
  '  *) echo "usage: tool effort" ;;',
  'esac',
  '',
].join('\n')

/** What the debugger answered the editor to every request of one kind. */
const answersOf = (
  messages: readonly DebugProtocol.ProtocolMessage[],
  command: string,
): unknown[] =>
  messages
    .filter((message) => message.type === 'response')
    .map((message) => message as DebugProtocol.Response)
    .filter((response) => response.command === command)
    .map(({ body }) => body)

// The learner sees where the script stands and why; a stop that shows another line or another function's values teaches something false.
test('a stop in a function of a script shows the stack, the locals and the arguments, and the script then ends as it does alone', async (context) => {
  // Arrange
  const { run, reaches, goesOn, heard, questions, repository } =
    await bashScriptRun(context, {
      files: { 'scripts/tool': SETTINGS_TOOL },
      script: 'scripts/tool',
      declares: { args: ['effort', 'high'] },
      stops: [
        {
          path: 'scripts/tool',
          line: 8,
          values: ['usage', 'part', '$1', '$#', 'state'],
        },
        { path: 'scripts/tool', line: 12, values: ['$?'] },
      ],
    })

  // Act
  await run.prepare()
  const paused = await reaches('paused')
  await goesOn()
  await waitUntil(() => run.view().stopsReached.length === 2, 'the second stop')
  const second = await reaches('paused')
  await goesOn()
  const ended = await reaches('ended')

  // Assert
  assert.deepEqual(questions, [
    {
      runId: 'bash-run-1',
      script: 'scripts/tool',
      cwd: '.',
      argsPreview: ', 2 arguments ["effort", "high"]',
    },
  ])
  assert.deepEqual(
    paused.captures[0]?.facts.map(({ path, display }) => [path, display]),
    [
      ['usage', '"usage: tool effort [low|high]"'],
      ['part', '"./effort.part"'],
      ['$1', '"high"'],
      ['$#', '"1"'],
      ['state', '"."'],
    ],
  )
  assert.equal(paused.captures[0]?.frame.name, 'cmd_effort')
  assert.equal(paused.captures[0]?.source.line, 8)
  assert.deepEqual(second.captures[1]?.facts[0]?.display, '"0"')
  assert.deepEqual(ended.result, { exitCode: 0, expectedExitCode: 0 })
  assert.deepEqual(ended.stopsReached, [0, 1])
  assert.deepEqual(heard.output, ['effort is high\n', 'bye\n'])
  assert.equal(readFileSync(repository.at('effort'), 'utf8'), 'high\n')
  assert.match(heard.target[0]?.bashVersion ?? '', /^\d+\.\d+\.\d+/)
  assert.equal(heard.target[0]?.firstLine, '#!/bin/bash')
  assert.deepEqual(heard.end, [
    {
      kind: 'exited',
      result: { exitCode: 0, expectedExitCode: 0 },
      stopsReached: [0, 1],
      stopsNotReached: [],
    },
  ])
})

for (const bash of BASHES)
  // `$0` was `check.sh` where the system says `./check.sh`: `${0%/*}` was the script itself, so it found neither its folder nor its library, and could not start itself.
  test(
    `${bash.label}: a script in the folder of the run finds its folder, its library and itself as when it is started alone, and the editor shows its path in the project`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const check = [
        `#!${bash.path}`,
        'source "${BASH_SOURCE%/*}/common.sh"',
        'cd "${0%/*}" || exit 3',
        'greet "$1"',
        'if [ "$1" = first ]; then "$0" second; exec "$0" third; fi',
        'exit 4',
        '',
      ].join('\n')
      const { run, reaches, goesOn, heard, repository, fake } =
        await bashScriptRun(context, {
          files: {
            'check.sh': check,
            'common.sh': 'greet() {\n  echo "$1 hello from $0"\n}\n',
          },
          script: 'check.sh',
          declares: { args: ['first'], expectedExitCode: 4 },
          stops: [{ path: 'common.sh', line: 2, values: ['$0'] }],
        })
      const alone = spawnSync('./check.sh', ['first'], {
        cwd: repository.folder,
        env: { PATH: '/usr/bin:/bin' },
      })

      // Act
      await run.prepare()
      const paused = await reaches('paused')
      fake.learnerRequest('threads')
      await waitUntil(
        () => answersOf(fake.editorEvents, 'threads').length > 0,
        'the name in Call Stack',
      )
      await goesOn()
      const ended = await reaches('ended')

      // Assert
      assert.equal(alone.status, 4)
      assert.equal(
        String(alone.stdout),
        // Bash hands a program that `exec` starts its full path.
        `first hello from ./check.sh\nsecond hello from ./check.sh\nthird hello from ${repository.at('check.sh')}\n`,
      )
      assert.equal(ended.result?.exitCode, 4)
      assert.equal(heard.output.join(''), String(alone.stdout))
      assert.equal(paused.captures[0]?.facts[0]?.display, '"./check.sh"')
      assert.deepEqual(
        heard.stops[0]?.snapshot?.frames.map((frame) => [
          frame.name,
          frame.source?.name ?? frame.recordedLocation?.name,
        ]),
        [
          ['greet', 'common.sh'],
          ['main', 'check.sh'],
        ],
      )
      // Compared as text: the debugger under test runs in a realm of its own.
      assert.equal(
        JSON.stringify(answersOf(fake.editorEvents, 'threads')),
        '[{"threads":[{"id":1,"name":"check.sh"}]}]',
      )
    },
  )

// The replay has to show the recorded code, the callers' lines and the values without the script.
test('a stop is recorded with its source, the calling lines, the locals, the arguments and what else the article names', async (context) => {
  // Arrange
  const { run, reaches, heard, repository } = await bashScriptRun(context, {
    files: { 'scripts/tool': SETTINGS_TOOL },
    script: 'scripts/tool',
    declares: { args: ['effort', 'low'] },
    stops: [
      { path: 'scripts/tool', line: 8, values: ['usage', 'state', 'missing'] },
    ],
  })

  // Act
  await run.prepare()
  await reaches('paused')

  // Assert
  const snapshot = heard.stops[0]?.snapshot
  const [top, caller] = snapshot?.frames ?? []
  const named = (indexes: readonly number[]): Array<[string, string]> =>
    indexes.map((index) => [
      snapshot?.variables[index]?.name ?? '',
      snapshot?.variables[index]?.value ?? '',
    ])
  assert.equal(top?.name, 'cmd_effort')
  assert.equal(top?.source?.text, SETTINGS_TOOL)
  assert.equal(top?.source?.line, 8)
  assert.deepEqual(
    top?.scopes.map(({ name, variables }) => [name, named(variables)]),
    [
      [
        'Locals',
        [
          ['part', '"./effort.part"'],
          ['usage', '"usage: tool effort [low|high]"'],
        ],
      ],
      [
        'Arguments',
        [
          ['$#', '"1"'],
          ['$1', '"low"'],
        ],
      ],
      [
        'Shell',
        [
          ['$?', '"0"'],
          ['PIPESTATUS', '(0)'],
          ['PWD', JSON.stringify(repository.folder)],
          ['BASH_COMMAND', String.raw`"printf '%s\\n' \"$1\" > \"$part\""`],
          ['BASH_SUBSHELL', '"0"'],
          ['$0', '"scripts/tool"'],
          ['BASH_SOURCE', '(2)'],
          ['FUNCNAME', '(2)'],
          ['BASH_LINENO', '(2)'],
          ['LINENO', '"8"'],
        ],
      ],
      ['Declared values', [['state', '"."']]],
    ],
  )
  assert.equal(caller?.name, 'main')
  assert.equal(caller?.line, 16)
  assert.deepEqual(snapshot?.limitations, [
    'Values were recorded for the paused function only: Bash does not keep the variables of a calling function apart.',
    'Required fact value:missing was not set at this stop.',
  ])
  assert.deepEqual(run.view().captures[0]?.unavailableFacts, ['value:missing'])
})

// The article asks about one value of many. "was not set" about a value that is set sends the learner after a bug the script does not have.
test('a declared value behind the listed ones is read, a local named like a variable of Bash too, and what cannot be read says why', async (context) => {
  // Arrange
  const { run, reaches } = await bashScriptRun(context, {
    files: {
      tool: [
        '#!/bin/bash',
        'work() {',
        '  local OPTIND=7 RANDOM=5 i=1 items=()',
        '  for ((i = 0; i < 400; i++)); do items[i]="item $i"; done',
        '  echo "${items[0]}"',
        '}',
        'work $(seq 1 300)',
        '',
      ].join('\n'),
    },
    script: 'tool',
    stops: [
      {
        path: 'tool',
        line: 5,
        values: [
          'items[300]',
          'OPTIND',
          'RANDOM',
          '$2',
          'items[400]',
          'items[i]',
          '$300',
          '$301',
        ],
      },
    ],
  })

  // Act
  await run.prepare()
  const { captures } = await reaches('paused')

  // Assert
  assert.deepEqual(
    captures[0]?.facts.map(({ path, display }) => [path, display]),
    [
      ['items[300]', '"item 300"'],
      ['OPTIND', '"7"'],
      ['RANDOM', '"5"'],
      ['$2', '"2"'],
    ],
  )
  assert.deepEqual(captures[0]?.unavailableFacts, [
    'value:items[400]',
    'value:items[i]',
    'value:$300',
    'value:$301',
  ])
  assert.equal(
    captures[0]?.unavailableReason,
    'value:items[i] could not be read: items has no key i, and Codebook works out no index such as i + 1 or -1. value:$300 could not be read: Codebook reads the first 256 of the 300 arguments.',
  )
})

// The replay of a stop in a script's main part held no variable the article had not named.
test('a stop in the main part of a script records the variables that stand open in the editor, and a declared element behind the recorded ones beside them', async (context) => {
  // Arrange
  const { run, reaches, heard } = await bashScriptRun(context, {
    files: {
      tool: [
        '#!/bin/bash',
        'keep=1',
        'names=(a b)',
        'for n in {0..29}; do many[n]="value $n"; done',
        'echo "$keep"',
        '',
      ].join('\n'),
    },
    script: 'tool',
    declares: { args: ['--keep'] },
    stops: [{ path: 'tool', line: 5, values: ['keep', 'many[20]'] }],
  })

  // Act
  await run.prepare()
  await reaches('paused')

  // Assert
  const snapshot = heard.stops[0]?.snapshot
  const scopes = snapshot?.frames[0]?.scopes.map(
    ({ name, variables }): [string, string[]] => [
      name,
      variables.map(
        (index) =>
          `${snapshot.variables[index]?.name} = ${snapshot.variables[index]?.value}`,
      ),
    ],
  )
  assert.deepEqual(
    scopes?.filter(([name]) => name !== 'Shell'),
    [
      [
        'Script variables',
        ['keep = "1"', 'many = (30)', 'n = "29"', 'names = (2)'],
      ],
      ['Arguments', ['$# = "1"', '$1 = "--keep"']],
      ['Declared values', ['many[20] = "value 20"']],
    ],
  )
})

// The list of a stop holds 256 variables; the one the article asks about stood behind them and was missing in the replay.
test('a value the article names is recorded also when the script has more variables than a replay holds', async (context) => {
  // Arrange
  const { run, reaches, heard } = await bashScriptRun(context, {
    files: {
      tool: [
        '#!/bin/bash',
        'for ((n = 100; n < 350; n++)); do printf -v "name_$n" %s "$n"; done',
        'echo ready',
        '',
      ].join('\n'),
    },
    script: 'tool',
    stops: [{ path: 'tool', line: 3, values: ['name_100', 'name_349'] }],
  })

  // Act
  await run.prepare()
  await reaches('paused')

  // Assert
  const snapshot = heard.stops[0]?.snapshot
  const scopes = snapshot?.frames[0]?.scopes ?? []
  const [own] = scopes
  const values = (own?.variables ?? []).map(
    (index) => snapshot?.variables[index],
  )
  assert.deepEqual(
    scopes.map(({ name, variables }) => [name, variables.length]),
    [
      ['Script variables', 245],
      ['Arguments', 1],
      ['Shell', 10],
    ],
  )
  assert.equal(
    own?.unavailable,
    'More variables stood here than Codebook records.',
  )
  assert.equal(
    values.find((variable) => variable?.name === 'name_349')?.value,
    '"349"',
  )
})

const [, NEWER_BASH] = BASHES

// `names[foo]` gave the value of `names[Foo]`, and a very long reference cost the stop its whole replay.
test(
  'a key counts with its capitals whatever the script sets, and a long name reference leaves the replay whole',
  { skip: NEWER_BASH?.skip },
  async (context) => {
    // Arrange
    const { run, reaches, heard } = await bashScriptRun(context, {
      files: {
        tool: [
          `#!${NEWER_BASH?.path}`,
          'shopt -s nocasematch',
          'declare -A names=([Foo]=Good)',
          "printf -v key '%05000d' 7",
          'declare -n long="names[$key]"',
          'echo ready',
          '',
        ].join('\n'),
      },
      script: 'tool',
      stops: [
        {
          path: 'tool',
          line: 6,
          values: ['names[Foo]', 'names[foo]', 'long', 'long[0]'],
        },
      ],
    })

    // Act
    await run.prepare()
    const { captures } = await reaches('paused')

    // Assert
    assert.deepEqual(
      captures[0]?.facts.map(({ path, display }) => [path, display]),
      [
        ['names[Foo]', '"Good"'],
        ['long', 'refers to a name of 5,007 characters'],
      ],
    )
    assert.deepEqual(captures[0]?.unavailableFacts, [
      'value:names[foo]',
      'value:long[0]',
    ])
    assert.equal(
      captures[0]?.unavailableReason,
      'value:names[foo] could not be read: names has no key foo, and Codebook works out no index such as i + 1 or -1. value:long[0] could not be read: long is a name reference, whose elements Codebook does not follow. Ask for the name it refers to.',
    )
    assert.equal(heard.stops[0]?.snapshot?.frames[0]?.line, 6)
  },
)

// Nothing of the learner's project may run before the learner said so.
test('a script the learner declines does not run and leaves no history', async (context) => {
  // Arrange
  const { run, hasStartedHistory, repository } = await bashScriptRun(context, {
    files: { 'scripts/tool': SETTINGS_TOOL },
    script: 'scripts/tool',
    declares: { args: ['effort', 'high'] },
    stops: [{ path: 'scripts/tool', line: 8, values: ['usage'] }],
    confirms: false,
  })

  // Act
  const refused = await run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(refused instanceof StudyError)
  assert.equal(refused.code, 'BASH_SCRIPT_NOT_CONFIRMED')
  assert.equal(hasStartedHistory(), false)
  assert.equal(existsSync(repository.at('effort')), false)
})

/** A script in `lib` that finds its settings beside the name it was started by, and the same with another text. */
const LINKED_TOOL = {
  files: {
    'lib/tool.sh': '#!/bin/bash\necho "$0 $(cat "${0%/*}/settings")"\n',
    'lib/other.sh': '#!/bin/bash\necho other > ran\n',
    'bin/settings': 'of the project\n',
  },
  links: { 'bin/tool': '../lib/tool.sh' },
  script: 'bin/tool',
  stops: [
    {
      path: 'lib/tool.sh',
      line: 2,
      values: ['$0', 'BASH_SOURCE[0]', 'BASH_LINENO', 'LINENO', 'FUNCNAME[0]'],
    },
  ],
}

// Many commands are links in a `bin` folder. Started by the path of the file behind it, such a script looks for its files in the wrong folder, and the learner sees an error the command never has.
test('a script declared through a link starts under that name, and its stop in the file behind the link pauses', async (context) => {
  // Arrange
  const { run, reaches, goesOn, heard } = await bashScriptRun(
    context,
    LINKED_TOOL,
  )

  // Act
  await run.prepare()
  const paused = await reaches('paused')
  await goesOn()
  const ended = await reaches('ended')

  // Assert
  assert.equal(paused.pause?.stopIndex, 0)
  // The question about such a script is how it finds its own place; no function runs here, so Bash sets no FUNCNAME.
  assert.deepEqual(
    paused.captures[0]?.facts.map(({ path, display }) => [path, display]),
    [
      ['$0', '"bin/tool"'],
      ['BASH_SOURCE[0]', '"bin/tool"'],
      ['BASH_LINENO', '([0]="0")'],
      ['LINENO', '"2"'],
    ],
  )
  assert.deepEqual(paused.captures[0]?.unavailableFacts, ['value:FUNCNAME[0]'])
  assert.equal(ended.result?.exitCode, 0)
  assert.deepEqual(heard.output, ['bin/tool of the project\n'])
})

// The learner agreed to one script. Another one that the name leads to by then may do anything.
test('a script whose link is turned to another file while the learner is asked is not started', async (context) => {
  // Arrange
  const { run, reaches, heard, repository } = await bashScriptRun(context, {
    ...LINKED_TOOL,
    whileAsked: (at) => {
      rmSync(at('bin/tool'))
      symlinkSync('../lib/other.sh', at('bin/tool'))
    },
  })

  // Act
  const refused = await run.prepare().catch((error: unknown) => error)
  const failed = await reaches('failed')

  // Assert
  assert.ok(refused instanceof StudyError)
  assert.equal(refused.code, 'BASH_SCRIPT_FAILED')
  // The debugger module runs in a context of its own, so its objects are copied to be compared.
  assert.deepEqual(
    { ...refused.details },
    {
      reason: 'binary-changed',
      sideEffects: 'none',
    },
  )
  assert.equal(
    refused.message,
    'Codebook could not confirm that the script is still the one it checked (it may have been written, or a link in its path turned, since then), so it did not let the script start. Start the run again.',
  )
  assert.deepEqual(failed.stopsReached, [])
  assert.deepEqual(heard.output, [])
  assert.equal(existsSync(repository.at('ran')), false)
})

// Stop is the learner's way out: the script must not finish its work, and must still clean up.
test('stopping at a pause ends the script there, after its EXIT trap, and says so', async (context) => {
  // Arrange
  const { run, reaches, repository, fake } = await bashScriptRun(context, {
    files: {
      'scripts/tool': SETTINGS_TOOL.replace(
        'trap \'echo "bye"\' EXIT',
        "trap 'echo cleaned > cleaned' EXIT",
      ),
    },
    script: 'scripts/tool',
    declares: { args: ['effort', 'high'] },
    stops: [{ path: 'scripts/tool', line: 8, values: ['usage'] }],
  })
  await run.prepare()
  await reaches('paused')

  // Act
  await run.stop()

  // Assert
  assert.equal(run.view().state, 'stopped')
  assert.equal(run.view().cleanupConfirmed, true)
  assert.equal(run.view().exitTrap, 'ran')
  assert.equal(readFileSync(repository.at('cleaned'), 'utf8'), 'cleaned\n')
  assert.equal(existsSync(repository.at('effort')), false)
  assert.deepEqual(fake.breakpoints(), [])
})

// A script that does not end must not stay behind, and the learner has to know that it could not clean up.
test('a script that goes on after the stop is killed, and the run says that nobody knows about its EXIT trap', async (context) => {
  // Arrange
  const { run, reaches, goesOn } = await bashScriptRun(context, {
    files: {
      stubborn: [
        '#!/bin/bash',
        "trap 'while :; do sleep 0.2; done' EXIT",
        'echo ready',
        'while :; do sleep 0.2; done',
        '',
      ].join('\n'),
    },
    script: 'stubborn',
    stops: [{ path: 'stubborn', line: 3, values: ['$?'] }],
  })
  await run.prepare()
  await reaches('paused')
  await goesOn()
  await reaches('running')

  // Act
  await run.stop()

  // Assert
  assert.equal(run.view().state, 'stopped')
  assert.equal(run.view().exitTrap, 'unconfirmed')
  assert.equal(run.view().cleanupConfirmed, true)
})

// What a script says while it cleans up is part of what the learner asked about; it was missing from the terminal and the replay.
test('what the EXIT trap prints after a stop reaches the output and the history, before the end', async (context) => {
  // Arrange
  const { run, reaches, heard } = await bashScriptRun(context, {
    files: {
      tool: "#!/bin/bash\ntrap 'echo cleaned up; echo late >&2' EXIT\necho working\n",
    },
    script: 'tool',
    stops: [{ path: 'tool', line: 3, values: ['$?'] }],
  })
  await run.prepare()
  await reaches('paused')

  // Act
  const stopping = run.stop()
  const whileStopping = run.view()
  await stopping

  // Assert
  assert.equal(whileStopping.pause, undefined)
  assert.deepEqual(heard.output.toSorted(), ['cleaned up\n', 'late\n'])
  assert.deepEqual(heard.end, [
    {
      kind: 'stopped',
      stoppedBy: 'codebook',
      stopsReached: [0],
      stopsNotReached: [],
    },
  ])
  assert.equal(run.view().state, 'stopped')
  assert.equal(run.view().exitTrap, 'ran')
})

// The run said "its EXIT trap did not run" about a trap that had printed its first line.
test('a script that is killed in its EXIT trap keeps what the trap printed, and the run claims nothing about the rest', async (context) => {
  // Arrange
  const { run, reaches, heard } = await bashScriptRun(context, {
    files: {
      tool: "#!/bin/bash\ntrap '' TERM\ntrap 'echo begun; while :; do sleep 0.2; done' EXIT\necho working\n",
    },
    script: 'tool',
    stops: [{ path: 'tool', line: 4, values: ['$?'] }],
  })
  await run.prepare()
  await reaches('paused')

  // Act
  await run.stop()

  // Assert
  assert.deepEqual(heard.output, ['working\n', 'begun\n'])
  assert.equal(run.view().state, 'stopped')
  assert.equal(run.view().exitTrap, 'unconfirmed')
})

// A server or a watcher the script starts with `&` must neither hold the run open nor stay behind on the learner's machine.
test('a program that the script leaves running in the background ends with the run', async (context) => {
  // Arrange
  const { run, reaches, goesOn, repository } = await bashScriptRun(context, {
    files: {
      'scripts/serve': [
        '#!/bin/bash',
        'sleep 300 &',
        'echo $! > background.pid',
        'echo "started"',
        '',
      ].join('\n'),
    },
    script: 'scripts/serve',
    stops: [{ path: 'scripts/serve', line: 4, values: ['$?'] }],
  })
  await run.prepare()
  await reaches('paused')
  const pid = Number(readFileSync(repository.at('background.pid'), 'utf8'))
  const goneAtThePause = isProcessGone(pid)

  // Act
  await goesOn()
  const ended = await reaches('ended')
  await waitUntil(() => isProcessGone(pid), 'the end of the background program')

  // Assert
  assert.equal(goneAtThePause, false)
  assert.deepEqual(ended.result, { exitCode: 0, expectedExitCode: 0 })
})

// A failing script is often what the learner asks about; the run must not call it Codebook's failure.
test('a script that ends with another exit code than expected is a result, not a failure', async (context) => {
  // Arrange
  const { run, reaches, goesOn, heard } = await bashScriptRun(context, {
    files: { 'scripts/tool': SETTINGS_TOOL },
    script: 'scripts/tool',
    declares: { args: ['effort', 'loud'] },
    stops: [
      { path: 'scripts/tool', line: 6, values: ['usage'] },
      { path: 'scripts/tool', line: 8, values: ['part'] },
    ],
  })

  // Act
  await run.prepare()
  await reaches('paused')
  await goesOn()
  const ended = await reaches('ended')

  // Assert
  assert.deepEqual(ended.result, { exitCode: 2, expectedExitCode: 0 })
  assert.equal(ended.runFailure, undefined)
  assert.deepEqual(heard.end[0]?.stopsNotReached, [1])
  assert.deepEqual(heard.output, ['usage: tool effort [low|high]\n', 'bye\n'])
})

// A tool's check script often sources a copy of the tool; the stop in the cited file has to count there too.
test('a stop is reached in a copy of the beginning of the cited file that another script sources', async (context) => {
  // Arrange
  const tool = [
    '#!/bin/bash',
    '# A tool whose functions its check script calls one by one, from a copy without the last line.',
    '# The copy keeps every line number, so a stop in the tool is a stop in the copy.',
    'greet() {',
    '  local who="$1"',
    '  echo "hello $who"',
    '}',
    'greet world',
    '',
  ].join('\n')
  const { run, reaches } = await bashScriptRun(context, {
    files: {
      'scripts/tool': tool,
      'scripts/tool-check': [
        '#!/bin/bash',
        'scratch=$(mktemp -d)',
        'trap \'rm -rf "$scratch"\' EXIT',
        'sed \'$d\' "${0%/*}/tool" > "$scratch/lib"',
        '. "$scratch/lib"',
        'greet check',
        '',
      ].join('\n'),
    },
    script: 'scripts/tool-check',
    stops: [{ path: 'scripts/tool', line: 6, values: ['who'] }],
  })

  // Act
  await run.prepare()
  const paused = await reaches('paused')

  // Assert
  assert.equal(paused.captures[0]?.facts[0]?.display, '"check"')
  assert.equal(paused.captures[0]?.source.path, 'scripts/tool')
})

// A learner who steps on looks at the script themselves: the chat must not run on from under them, and their pauses are none of the stops the article asked for.
test('a step from a declared stop is the learner’s pause, and one that reaches the next declared stop is that stop', async (context) => {
  // Arrange
  const { run, reaches, goesOn, fake, heard } = await bashScriptRun(context, {
    files: {
      tool: [
        '#!/bin/bash',
        'first=1',
        'second=2',
        'third=3',
        'echo "$first$second$third"',
        '',
      ].join('\n'),
    },
    script: 'tool',
    stops: [
      { path: 'tool', line: 3, values: ['first'] },
      { path: 'tool', line: 5, values: ['third'] },
    ],
  })
  const stepOver = (seq: number): void =>
    fake.activeAdapter()?.handleMessage({
      seq,
      type: 'request',
      command: 'next',
      arguments: { threadId: 1 },
    })
  await run.prepare()
  await reaches('paused')

  // Act
  stepOver(900)
  const stepped = await reaches('learner-paused')
  stepOver(901)
  const declared = await reaches('paused')
  await goesOn()
  const ended = await reaches('ended')

  // Assert
  assert.equal(stepped.heldPause?.reason, 'Paused for step.')
  assert.equal(stepped.pause, undefined)
  assert.equal(declared.pause?.stopIndex, 1)
  assert.deepEqual(
    heard.stops.map(({ capture }) => [capture.stopIndex, capture.source.line]),
    [
      [0, 3],
      [1, 5],
    ],
  )
  assert.deepEqual(ended.result, { exitCode: 0, expectedExitCode: 0 })
})

// A step or a hover must not take the pause away from the article's next step.
test('a command in the Debug Console is refused and the declared pause stays Codebook’s', async (context) => {
  // Arrange
  const { run, reaches, goesOn, fake } = await bashScriptRun(context, {
    files: { 'scripts/tool': SETTINGS_TOOL },
    script: 'scripts/tool',
    declares: { args: ['effort', 'high'] },
    stops: [{ path: 'scripts/tool', line: 8, values: ['usage'] }],
  })
  await run.prepare()
  await reaches('paused')
  const answers: unknown[] = []
  fake.activeAdapter()?.onDidSendMessage((message) => {
    if (Reflect.get(message, 'request_seq') === 900)
      answers.push(Reflect.get(message, 'message'))
  })

  // Act
  fake.activeAdapter()?.handleMessage({
    seq: 900,
    type: 'request',
    command: 'evaluate',
    arguments: { expression: 'exit 1', context: 'repl' },
  })
  await goesOn()
  const ended = await reaches('ended')

  // Assert
  assert.deepEqual(answers, [
    "Codebook's Bash debugger runs no command at a pause. The Variables view lists what the script holds.",
  ])
  assert.deepEqual(ended.result, { exitCode: 0, expectedExitCode: 0 })
})

// The flag before it hid that the argument is one itself, and each chunk of the output was looked at alone.
test('a secret behind an equals sign is masked after another flag, and in output that comes in two parts', async (context) => {
  // Arrange
  const { run, reaches, goesOn, heard } = await bashScriptRun(context, {
    files: {
      ship: [
        '#!/bin/bash',
        'value=${2#--token=}',
        'printf "%s" "${value:0:4}"; sleep 0.3',
        'echo "${value:4} sent"',
        'echo "last"',
        '',
      ].join('\n'),
    },
    script: 'ship',
    declares: { args: ['--verbose', '--token=demo5832'] },
    stops: [{ path: 'ship', line: 5, values: ['$1', '$2', 'value'] }],
  })

  // Act
  await run.prepare()
  const paused = await reaches('paused')
  await goesOn()
  await reaches('ended')

  // Assert
  assert.deepEqual(
    paused.captures[0]?.facts.map(({ display }) => display),
    ['"--verbose"', '"--token=[masked]"', '"[masked]"'],
  )
  assert.equal(heard.output.join(''), '[masked] sent\nlast\n')
})

// A token passed to the script would otherwise stand in the chat, the terminal and the saved replay.
test('the value of a secret flag is masked in the values and the output, and the other arguments stay readable', async (context) => {
  // Arrange
  const { run, reaches, goesOn, heard, questions } = await bashScriptRun(
    context,
    {
      files: {
        login: [
          '#!/bin/bash',
          'login() {',
          '  local user="$1"',
          '  echo "$user logs in with $3"',
          '}',
          'login "$@"',
          '',
        ].join('\n'),
      },
      script: 'login',
      declares: { args: ['ada', '--token', 'plain-word-secret'] },
      stops: [{ path: 'login', line: 4, values: ['user', '$1', '$3'] }],
    },
  )

  // Act
  await run.prepare()
  const paused = await reaches('paused')
  await goesOn()
  await reaches('ended')

  // Assert
  assert.equal(
    questions[0]?.argsPreview,
    ', 3 arguments ["ada", "--token", [masked]]',
  )
  assert.deepEqual(
    paused.captures[0]?.facts.map(({ display }) => display),
    ['"ada"', '"ada"', '"[masked]"'],
  )
  assert.deepEqual(heard.output, ['ada logs in with [masked]\n'])
  assert.equal(
    JSON.stringify(heard.stops[0]?.snapshot).includes('plain-word-secret'),
    false,
  )
})

// The same secret was masked in a Rust binary's run and stood readable in a Bash script's, because each had a rule of its own.
test('a secret that an argument names itself is masked in a Bash script as in every other run', async (context) => {
  // Arrange
  const { run, reaches, goesOn, heard } = await bashScriptRun(context, {
    files: {
      login: [
        '#!/bin/bash',
        'login() {',
        '  local user="$1"',
        '  echo "$user logs in with ${2#*=}"',
        '}',
        'login "$@"',
        '',
      ].join('\n'),
    },
    script: 'login',
    declares: { args: ['ada', 'API_KEY=plain-word-secret'] },
    stops: [{ path: 'login', line: 4, values: ['user', '$2'] }],
  })

  // Act
  await run.prepare()
  const paused = await reaches('paused')
  await goesOn()
  await reaches('ended')

  // Assert
  assert.equal(paused.captures[0]?.facts[0]?.display, '"ada"')
  assert.equal(
    JSON.stringify(paused.captures).includes('plain-word-secret'),
    false,
  )
  assert.deepEqual(heard.output, ['ada logs in with [masked]\n'])
  assert.equal(
    JSON.stringify(heard.stops[0]?.snapshot).includes('plain-word-secret'),
    false,
  )
})

// The replay of a run the learner stopped read as complete, with exit code 143 as the script's own result.
test('a run the learner stops in the debugger ends as stopped by the learner, not as an exit of the script', async (context) => {
  // Arrange
  const { run, reaches, fake, heard, repository } = await bashScriptRun(
    context,
    {
      files: { 'scripts/tool': SETTINGS_TOOL },
      script: 'scripts/tool',
      declares: { args: ['effort', 'high'] },
      stops: [{ path: 'scripts/tool', line: 8, values: ['usage'] }],
    },
  )
  await run.prepare()
  await reaches('paused')

  // Act
  fake.learnerRequest('terminate', { restart: false })
  const stopped = await reaches('stopped')

  // Assert
  assert.equal(stopped.stoppedBy, 'learner')
  assert.equal(stopped.result, undefined)
  assert.equal(stopped.runFailure, undefined)
  assert.equal(stopped.exitTrap, 'ran')
  assert.equal(stopped.cleanupConfirmed, true)
  assert.deepEqual(heard.end, [
    {
      kind: 'stopped',
      stoppedBy: 'learner',
      stopsReached: [0],
      stopsNotReached: [],
    },
  ])
  assert.deepEqual(heard.output, ['bye\n'])
  assert.equal(existsSync(repository.at('effort')), false)
})

// The chat's stop and the learner's must not look alike in the replay.
test('a run Codebook stops tells its history so', async (context) => {
  // Arrange
  const { run, reaches, heard } = await bashScriptRun(context, {
    files: { 'scripts/tool': SETTINGS_TOOL },
    script: 'scripts/tool',
    declares: { args: ['effort', 'high'] },
    stops: [
      { path: 'scripts/tool', line: 8, values: ['usage'] },
      { path: 'scripts/tool', line: 12, values: ['$?'] },
    ],
  })
  await run.prepare()
  await reaches('paused')

  // Act
  await run.stop()

  // Assert
  assert.equal(run.view().stoppedBy, 'codebook')
  assert.deepEqual(heard.end, [
    {
      kind: 'stopped',
      stoppedBy: 'codebook',
      stopsReached: [0],
      stopsNotReached: [1],
    },
  ])
})

// The replay showed the article's text for a file the script had rewritten.
test('a declared stop in a file that changed before Bash read it is not recorded, and the run says why', async (context) => {
  // Arrange
  const { run, reaches, goesOn, heard } = await bashScriptRun(context, {
    files: {
      'scripts/run': [
        '#!/bin/bash',
        'cd "${0%/*}"',
        "printf 'say() {\\n  echo new\\n}\\n' > lib.sh",
        '. ./lib.sh',
        'say',
        'echo done',
        '',
      ].join('\n'),
      'scripts/lib.sh': 'say() {\n  echo old\n}\n',
    },
    script: 'scripts/run',
    stops: [
      { path: 'scripts/lib.sh', line: 2, values: ['$?'] },
      { path: 'scripts/run', line: 6, values: ['$?'] },
    ],
  })

  // Act
  await run.prepare()
  const paused = await reaches('paused')
  await goesOn()
  const ended = await reaches('ended')

  // Assert
  assert.equal(paused.pause?.stopIndex, 1)
  assert.deepEqual(ended.stopsDeclined, [
    { stopIndex: 0, doubt: 'text-changed' },
  ])
  assert.equal(heard.stops.length, 1)
  assert.deepEqual(heard.end, [
    {
      kind: 'exited',
      result: { exitCode: 0, expectedExitCode: 0 },
      stopsReached: [1],
      stopsNotReached: [0],
      stopsDeclined: [{ stopIndex: 0, doubt: 'text-changed' }],
    },
  ])
})

// The replay said "not reached" of a line that may have run, because the time limit ended the run before the debugger told its end.
test('a run that its time limit ends still tells its replay which stop could not be shown for certain', async (context) => {
  // Arrange
  const { run, heard } = await bashScriptRun(context, {
    files: {
      'scripts/run': [
        '#!/bin/bash',
        'cd "${0%/*}"',
        "printf 'say() {\\n  echo new\\n}\\n' > lib.sh",
        '. ./lib.sh',
        'say',
        'sleep 60',
        'echo done',
        '',
      ].join('\n'),
      'scripts/lib.sh': 'say() {\n  echo old\n}\n',
    },
    script: 'scripts/run',
    stops: [
      { path: 'scripts/lib.sh', line: 2, values: ['$?'] },
      { path: 'scripts/run', line: 7, values: ['$?'] },
    ],
  })
  await run.prepare()
  await waitUntil(
    () => heard.output.includes('new\n'),
    'the script to pass the stop',
  )

  // Act
  run['handleRunningTimeout']()

  // Assert
  assert.deepEqual(heard.end, [
    {
      kind: 'failed',
      failure: { code: 'BASH_SCRIPT_FAILED', reason: 'run-timeout' },
      stopsReached: [],
      stopsNotReached: [0, 1],
      stopsDeclined: [{ stopIndex: 0, doubt: 'text-changed' }],
    },
  ])
})

// Without the note a learner takes the sixteen recorded calls for the whole stack.
test('a stop deeper than the recorded frames says that the stack below was not recorded', async (context) => {
  // Arrange
  const { run, reaches, heard } = await bashScriptRun(context, {
    files: {
      'scripts/deep': [
        '#!/bin/bash',
        'down() {',
        '  if (($1 == 0)); then',
        '    echo bottom',
        '    return',
        '  fi',
        '  down "$(($1 - 1))"',
        '}',
        'down 20',
        '',
      ].join('\n'),
    },
    script: 'scripts/deep',
    stops: [{ path: 'scripts/deep', line: 4, values: ['$1'] }],
  })

  // Act
  await run.prepare()
  await reaches('paused')

  // Assert
  assert.equal(heard.stops[0]?.snapshot?.frames.length, 16)
  assert.deepEqual(heard.stops[0]?.snapshot?.limitations, [
    'Values were recorded for the paused function only: Bash does not keep the variables of a calling function apart.',
    'The stack below these frames was not recorded.',
  ])
})

// `set -u` ended the script at the pause, because the debugger read a PWD that was not there.
test('a stop after the script unset PWD pauses and says that PWD is not set', async (context) => {
  // Arrange
  const { run, reaches, goesOn, heard } = await bashScriptRun(context, {
    files: {
      'scripts/bare': '#!/bin/bash\nset -u\nunset PWD\necho one\n',
    },
    script: 'scripts/bare',
    stops: [{ path: 'scripts/bare', line: 4, values: ['PWD', '$?'] }],
  })

  // Act
  await run.prepare()
  await reaches('paused')
  const [stop] = heard.stops
  await goesOn()
  const ended = await reaches('ended')

  // Assert
  assert.deepEqual(stop?.capture.unavailableFacts, ['value:PWD'])
  assert.equal(
    stop?.snapshot?.variables.find(({ name }) => name === 'PWD')?.value,
    '[not set]',
  )
  assert.deepEqual(ended.result, { exitCode: 0, expectedExitCode: 0 })
})
