import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type { NodeServerDebugger } from '../nodeServerDebugger'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture } from '../rustTestRuntimeTypes'
import type { NodeTestFact } from '../utils/inspectNodeTestVariables'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import type { RustLldbEditorApi } from '../vscodeRustLldbDebugger'

import { bashScriptRun } from './utils/bashScriptRunHarness'
import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { fakeLldbEditor } from './utils/fakeLldbDap'
import { createMockedNodeNativeRun } from './utils/nodeNativeTestHarness'
import { editorHarness, OWNED_IDS } from './utils/nodeServerEditorHarness'
import { LOCALS_WITH_MASKED_PLACE, OPAQUE_ID } from './utils/olderRecording'
import { debuggerStateOf } from './utils/recordedStopEntry'
import { removeTestFolder } from './utils/removeTestFolder'

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
const plain = <Value>(value: Value): Value =>
  JSON.parse(JSON.stringify(value)) as Value
/** What each fact reads, by its path. */
const displaysOf = (facts: readonly NodeTestFact[]): Record<string, string> =>
  Object.fromEntries(
    facts
      .filter(({ mode }) => mode === 'value')
      .map(({ path, display }) => [path, display]),
  )

/** A variable as a debug adapter lists it; `reference` leads to its members. */
const variable = (
  name: string,
  value: string,
  type: string,
  reference = 0,
): DebugProtocol.Variable => ({
  name,
  value,
  type,
  variablesReference: reference,
})

// Value: protects=the learner's session id at a stop of a server or a script, in the file a replay is made of and in the chat's answer; fails_when=the capture hands on what it read below a member that the saved debugger state masks, or an ordinary member, or one below the state's depth, reads masked; why_new=0.2.196, a value behind a masked place; seam=the debugger's scopes are scripted, the inspection and the snapshot are the real ones
test('a stop of a server or script records a value from a masked place masked, and the values beside it as they are', async (context: TestContext) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-masked-server-'))
  context.after(() => removeTestFolder(directory))
  const text = 'export const handler = (request) => request\n'
  const file = join(directory, 'src/routes/users.ts')
  await mkdir(join(directory, 'src/routes'), { recursive: true })
  await writeFile(file, text)
  const editor = await editorHarness({
    scriptedScopes: {
      scopes: [
        {
          name: 'Local: handler',
          presentationHint: 'locals',
          variablesReference: 1,
          expensive: false,
        },
      ],
      variables: {
        1: [
          variable('entry', '{…}', 'Object', 2),
          variable('card', '{…}', 'Object', 4),
        ],
        2: [
          variable('key', "'session'", 'string'),
          variable('value', '{…}', 'Object', 3),
        ],
        3: [variable('id', `'${OPAQUE_ID}'`, 'string')],
        4: [
          variable('id', '7', 'number'),
          variable('owner', '{…}', 'Object', 5),
        ],
        5: [variable('address', '{…}', 'Object', 6)],
        6: [variable('city', "'Kyoto'", 'string')],
      },
    },
  })
  const { debug } = editor.createDebugger([{ line: 1, column: 1 }], {
    file,
    hash: sha256(text),
    workspace: directory,
  })
  context.after(() => debug.release())
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/abc',
    packageRoot: directory,
    pid: 4242,
    processGroup: 4242,
    runtime: 'node',
    signal: AbortSignal.timeout(5_000),
  })
  await debug.armStops(
    [
      {
        declaredStopIndex: 0,
        path: 'src/routes/users.ts',
        file,
        line: 1,
        column: 1,
        hash: sha256(text),
        inspections: [
          'entry.value.id',
          'card.id',
          'card.owner.address.city',
        ].map((path) => ({ path, mode: 'value' as const, required: true })),
      },
    ],
    AbortSignal.timeout(5_000),
  )
  const paused = new Promise<Parameters<NodeServerDebugger['capture']>[0]>(
    (resolve) =>
      debug.subscribe({
        onPause: resolve,
        onResume: () => undefined,
        onEnd: () => undefined,
      }),
  )
  await debug.releaseEntry(AbortSignal.timeout(5_000))
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], { file, line: 1 })

  // Act
  const capture = await debug.capture(await paused, AbortSignal.timeout(5_000))

  // Assert
  assert.deepEqual(displaysOf(plain(capture.facts)), {
    'entry.value.id': '[masked]',
    'card.id': '7',
    'card.owner.address.city': "'Kyoto'",
  })
})

// Value: protects=the same id at a stop of a test, whose capture keeps the debugger's variable beside the fact; fails_when=the fact or the variable the chat can read at once keeps the inspected text; why_new=0.2.196, a value behind a masked place; seam=the two reads of the debugger are given, their order and what becomes of them is the real run's
test('a stop of a test records a value from a masked place masked, in the fact and in the variable beside it', async (context) => {
  // Arrange
  const snapshot = debuggerStateOf('compute', [
    ['Local: compute', LOCALS_WITH_MASKED_PLACE],
  ])
  const { run } = await createMockedNodeNativeRun(
    context,
    [
      {
        phase: 'test',
        titlePath: ['A', 'B'],
        registrationsCount: 2,
        testsEntered: 1,
        untracked: false,
      },
    ],
    'passed',
    {
      captured: {
        inspected: {
          facts: [
            {
              path: 'entry.value.id',
              mode: 'value',
              display: `'${OPAQUE_ID}'`,
              type: 'string',
            },
            { path: 'card.id', mode: 'value', display: '7', type: 'number' },
          ],
          variables: [
            variable('id', `'${OPAQUE_ID}'`, 'string'),
            variable('id', '7', 'number'),
          ],
          unavailable: [],
        },
        snapshot,
      },
    },
  )

  // Act
  const stop = await run.prepare()
  await run.complete()
  await run.stop()

  // Assert
  assert.deepEqual(plain(stop.facts), [
    {
      path: 'entry.value.id',
      mode: 'value',
      display: '[masked]',
      type: 'string',
    },
    { path: 'card.id', mode: 'value', display: '7', type: 'number' },
  ])
  assert.deepEqual(
    plain(stop.variables).map(({ value }) => value),
    ['[masked]', '7'],
  )
})

// Value: protects=the environment of a Rust or Swift program at a stop, whose members the replay's debugger never shows; fails_when=an inspected member of it is recorded in plain text, or a field of an ordinary value is masked with it; why_new=0.2.196, a value behind a masked place; seam=the debug adapter is scripted
test('a stop of a Rust test records a value from the environment masked, and a field beside it as it is', async () => {
  // Arrange
  const file = '/repo/src/lib.rs'
  const sourceText =
    'pub fn load() {\n    let env = read();\n    run(env);\n}\n'
  const stop: CheckedRustStop = {
    index: 0,
    declaredPath: 'src/lib.rs',
    citedPath: 'src/lib.rs',
    realPath: file,
    hash: sha256(sourceText),
    line: 3,
    column: 5,
    inspections: ['env.DATABASE_HOST', 'card.id'].map((path) => ({
      path,
      mode: 'value',
      required: true,
    })),
  }
  const fake = await fakeLldbEditor({
    scopes: [{ name: 'Locals', variablesReference: 1, expensive: false }],
    variables: {
      1: [
        variable('env', '{…}', 'demo::Env', 2),
        variable('card', '{…}', 'demo::Card', 3),
      ],
      2: [
        variable('DATABASE_HOST', '"db-internal-7"', '&str'),
        variable('HOME', '"/root"', '&str'),
      ],
      3: [variable('id', '7', 'u32')],
    },
  })
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    { canonicalizePath: async (path) => path, launchTimeoutMs: 5_000 },
  )
  const captures: RustTestCapture[] = []
  await debug.launch(
    {
      runId: 'rust-run-1',
      workspace: '/repo',
      cwd: '/repo',
      environment: { PATH: '/usr/bin:/bin' },
      adapterEnvironment: { PATH: '/usr/bin:/bin' },
      lldbDapExecutable: '/usr/bin/lldb-dap',
      executable: '/repo/target/debug/deps/demo-1a2b3c',
      testName: 'tests::loads',
      stops: [stop],
      initCommands: [],
      citedSources: [
        {
          path: 'src/lib.rs',
          text: sourceText,
          hash: sha256(sourceText),
          lineCount: 5,
        },
      ],
      capturesReplay: true,
      onOutput: () => undefined,
      onDeclaredStop: (_identity, capture) => captures.push(capture),
      onLearnerPause: () => undefined,
      onResumed: () => undefined,
      onEnded: () => undefined,
      onFailed: () => undefined,
    },
    new AbortController().signal,
  )
  const [dap] = fake.adapters
  assert.ok(dap)

  // Act
  dap.stop(
    { path: file, line: 3, column: 5, name: 'demo::load' },
    'breakpoint',
    [dap.breakpointId(file, 3)],
  )
  await waitUntil(() => captures.length > 0, 'the stop is captured', 5_000)

  // Assert
  assert.deepEqual(displaysOf(plain(captures[0]!.facts)), {
    'env.DATABASE_HOST': '[masked]',
    'card.id': '7',
  })
})

// Value: protects=a session value that a Bash script keeps beside its name, and the folder the script works in, which is named PWD and is no password; fails_when=the recorded local reads in plain text while the replay's Variables view masks it, or the working folder is masked; why_new=0.2.196, a value behind a masked place; seam=the real Bash and Codebook's Bash debugger
test('a stop of a Bash script records a value that its neighbour names a session masked, and the working folder as it is', async (context) => {
  // Arrange
  const { run, reaches, heard } = await bashScriptRun(context, {
    files: {
      tool: [
        '#!/bin/bash',
        'store() {',
        `  local name=session value=${OPAQUE_ID} tries=2`,
        '  echo "$tries"',
        '}',
        'store',
        '',
      ].join('\n'),
    },
    script: 'tool',
    stops: [{ path: 'tool', line: 4, values: ['value', 'tries', 'PWD'] }],
  })

  // Act
  await run.prepare()
  await reaches('paused')

  // Assert
  const [stop] = heard.stops
  const folder = stop?.capture.facts.find(({ path }) => path === 'PWD')?.display
  assert.deepEqual(displaysOf(stop?.capture.facts ?? []), {
    value: '[masked]',
    tries: '"2"',
    PWD: folder,
  })
  assert.notEqual(folder, '[masked]')
})

// Value: protects=the same value at a stop of a page, in the study a browser recording is saved as and in the chat's answer; fails_when=the value reads in plain text beside a debugger state that masks it, or the page's own value beside it is masked; why_new=0.2.196, a value behind a masked place; seam=the browser and the debug adapter are stand-ins, the inspection and the snapshot are the real ones
test('a stop of a page records a value that its neighbour names a session masked, and the value beside it as it is', async (context) => {
  // Arrange
  const locals = { key: 'session', value: OPAQUE_ID, page: 'items' }
  const { run } = await configuredRuntimeHarness(context, undefined, [], {
    inspections: ['nextTheme', 'value', 'page'].map((path) => ({
      path,
      mode: 'value',
      required: path === 'nextTheme',
    })),
    inspectionScope: locals,
    extraVariables: locals,
  })
  await run.prepare()

  // Act
  run.action('one', 'repository-click')
  const snapshot = await waitUntil(
    () => run.view().snapshots[0],
    'the stop is captured',
  )

  // Assert
  assert.deepEqual(plain(snapshot.values), {
    'value:nextTheme': 'dark',
    'value:value': '[masked]',
    'value:page': 'items',
  })
  const kept: ReplayDebugSnapshot | undefined = snapshot.debugger
  assert.equal(JSON.stringify(kept).includes(OPAQUE_ID), false)
  await run.stop()
})
