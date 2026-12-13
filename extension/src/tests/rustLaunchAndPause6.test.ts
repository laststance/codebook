import assert from 'node:assert/strict'
import { symlink } from 'node:fs/promises'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type { StudyError } from '../errors'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture } from '../rustTestRuntimeTypes'
import { buildRustTestHistoryHeader } from '../utils/buildRustTestHistoryHeader'
import {
  type CheckedRustStop,
  planRustTestExecution,
} from '../utils/planRustTestExecution'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor, type FakeDapScript } from './utils/fakeLldbDap'
import { createLibraryClock } from './utils/libraryRouteFixture'
import { createRustSpawner } from './utils/rustCommandSpawner'
import {
  createRustWorkspace,
  LEVENSHTEIN_SOURCE,
  rustConfiguration,
} from './utils/rustWorkspaceFixture'

/** The file the declared stops lie in (paths are canonical as given: the debugger's canonicalizer is the identity here). */
const STOP_FILE = '/repo/crates/core/src/analyze/unused_exports.rs'

/** The stop file's text, as the article cites it and as it was compiled. */
const SOURCE_TEXT =
  'pub fn find_unused_exports(module: &Module) {\n    let export_name = module.first_export();\n    report(export_name);\n}\n'

/** The SHA-256 of {@link SOURCE_TEXT}. */
const SOURCE_HASH =
  '0ffccfc0a605e513758b1ceaf21c6f6685a6faa2b35295f3ac2acfd120e1063e'

/** The article's source of the stop file, as a run's `citedSources` holds it. */
const CITED_SOURCE = {
  path: 'crates/core/src/analyze/unused_exports.rs',
  hash: SOURCE_HASH,
  text: SOURCE_TEXT,
  lineCount: 4,
}

/** How long each read of a stop may take in these tests, in place of the product's 20 s. */
const INSPECTION_TIMEOUT_MS = 300

/** A declared stop at line 3 of the stop file reading `export_name` and the field `module.path`. */
const STOP_WITH_FIELD: CheckedRustStop = {
  index: 0,
  declaredPath: 'crates/core/src/analyze/unused_exports.rs',
  citedPath: 'crates/core/src/analyze/unused_exports.rs',
  realPath: STOP_FILE,
  hash: SOURCE_HASH,
  line: 3,
  column: 5,
  inspections: [
    { path: 'export_name', mode: 'value', required: true },
    { path: 'module.path', mode: 'value', required: true },
  ],
}

/** The same place declaring no value to read. */
const STOP_WITHOUT_VALUES: CheckedRustStop = {
  ...STOP_WITH_FIELD,
  inspections: [],
}

/** The scopes and variables every pause answers: `export_name` and `module` (whose fields are reference 7) among the locals. */
const LOCALS: Pick<FakeDapScript, 'scopes' | 'variables'> = {
  scopes: [
    { name: 'Locals', variablesReference: 1, expensive: false },
    { name: 'Globals', variablesReference: 2, expensive: false },
    { name: 'Registers', variablesReference: 3, expensive: false },
  ],
  variables: {
    1: [
      {
        name: 'export_name',
        value: '"usedOnlyHere"',
        type: '&str',
        variablesReference: 0,
      },
      {
        name: 'module',
        value: '{path:"src/lib.rs"}',
        type: 'fallow_core::Module',
        variablesReference: 7,
      },
    ],
    7: [
      {
        name: 'path',
        value: '"src/lib.rs"',
        type: '&str',
        variablesReference: 0,
      },
    ],
  },
}

/** The reason a stop whose Locals list did not answer in time carries, with the bound of these tests. */
const LOCALS_NOT_READ_IN_TIME =
  "The debugger did not answer a read of this stop's variables within 0.3 s, so Codebook recorded none of its values; the editor's Variables view may still show them once the debugger answers."

/** The reason a stop whose Locals list answered and whose declared value's read did not carries, with the bound of these tests. */
const VALUE_NOT_READ_IN_TIME =
  "The debugger listed this stop's locals but did not answer the read of a declared value within 0.3 s, so Codebook recorded none of its values; the editor's Variables view may still show them once the debugger answers."

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

/**
 * A fake editor whose requests reach the real adapter host and the real debugger.
 * @param options.stops - The declared stops.
 * @param options.capturesReplay - Whether a history records the run.
 * @param options.script - The scopes and variables every pause answers; {@link LOCALS} by default.
 * @param options.workspace - The opened workspace; `/repo` by default.
 * @param options.citedSources - The run's cited sources; {@link CITED_SOURCE} by default.
 */
async function launchHarness(options: {
  stops: CheckedRustStop[]
  capturesReplay?: boolean
  script?: Pick<FakeDapScript, 'scopes' | 'variables'>
  workspace?: string
  citedSources?: RustLldbLaunchInput['citedSources']
}) {
  const fake = await fakeLldbEditor({ ...(options.script ?? LOCALS) })
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    {
      canonicalizePath: async (path) => path,
      launchTimeoutMs: 5_000,
      continueAckTimeoutMs: 2_000,
      inspectionTimeoutMs: INSPECTION_TIMEOUT_MS,
    },
  )
  const heard = {
    declared: [] as Array<{
      identity: PauseIdentity
      capture: RustTestCapture
    }>,
    learner: [] as string[],
    failed: [] as StudyError[],
  }
  const workspace = options.workspace ?? '/repo'
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace,
    cwd: workspace,
    environment: { PATH: '/usr/bin:/bin' },
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: `${workspace}/target/debug/deps/fallow_core-1a2b3c`,
    testName: 'analyze::tests::unused_export_is_reported',
    stops: options.stops,
    initCommands: [],
    citedSources: options.citedSources ?? [CITED_SOURCE],
    ...(options.capturesReplay ? { capturesReplay: true } : {}),
    onOutput: () => undefined,
    onDeclaredStop: (identity, capture) =>
      heard.declared.push({ identity, capture }),
    onLearnerPause: (_identity, reason) => heard.learner.push(reason),
    onResumed: () => undefined,
    onEnded: () => undefined,
    onFailed: (error) => heard.failed.push(error),
  }
  await debug.launch(input, new AbortController().signal)
  const [dap] = fake.adapters
  assert.ok(dap, 'no lldb-dap was spawned')
  return { dap, heard }
}

/** Pauses the test at a declared stop's line of its real file, naming the stop's breakpoint. */
function pauseAt(
  harness: Awaited<ReturnType<typeof launchHarness>>,
  stop: CheckedRustStop,
): void {
  harness.dap.stop(
    {
      path: stop.realPath,
      line: stop.line,
      column: 5,
      name: 'fallow_core::analyze::unused_exports::find_unused_exports',
    },
    'breakpoint',
    [harness.dap.breakpointId(stop.realPath, stop.line)],
  )
}

/** Waits until the debugger published a declared stop or the run failed. */
async function declaredOrFailed(
  heard: Awaited<ReturnType<typeof launchHarness>>['heard'],
): Promise<void> {
  await waitUntil(
    () => heard.declared.length > 0 || heard.failed.length > 0,
    'the declared stop was published',
    5_000,
  )
}

/** Picks the `variables` request of one reference. */
function isVariablesOf(
  reference: number,
): (request: DebugProtocol.Request) => boolean {
  return (request) =>
    request.command === 'variables' &&
    (request.arguments as { variablesReference?: number })
      .variablesReference === reference
}

/** The capture, its live reason fields and its snapshot's Locals scope, as plain data. */
function publishedOf(harness: Awaited<ReturnType<typeof launchHarness>>) {
  const capture = harness.heard.declared[0]?.capture
  return plain({
    facts: capture?.facts,
    unavailableFacts: capture?.unavailableFacts,
    hasReason: capture ? 'unavailableReason' in capture : undefined,
    localsScope: capture?.replaySnapshot?.frames[0]?.scopes[0],
  })
}

// protects=a stop whose file is a symlink inside the repository (accepted: its target lies inside the root) is captured under the path the article cites, the one its history header declares, and its replay snapshot holds the cited file's text, while the real path still attributes the pause (review slice 3, finding on the cited-source lookup; design 10.5); fails_when=the capture names the resolved path, so the stop and the header carry two identities, or the snapshot is missing because the cited source is looked up by the resolved path; no_claim=how the real lldb-dap names a symlinked frame (the canonicalizer resolves it)
test('a stop in a symlinked file is captured under the cited path the header declares, with the cited text in its snapshot', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await symlink(
    workspace.file('crates/types/src/levenshtein.rs'),
    workspace.file('crates/types/src/shared.rs'),
  )
  const configuration = rustConfiguration(workspace, {
    source: {
      path: 'crates/types/src/shared.rs',
      hash: workspace.hash('crates/types/src/levenshtein.rs'),
      line: 18,
      column: 9,
    },
  })
  const plan = await planRustTestExecution(
    workspace.root,
    'cargo',
    configuration,
    new AbortController().signal,
    {
      spawner: createRustSpawner(workspace).spawner,
      clock: createLibraryClock(),
      env: {},
    },
  )
  const header = buildRustTestHistoryHeader({
    workspaceKey: 'a'.repeat(64),
    instanceId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    createdAtMs: Date.parse('2026-12-13T00:00:00.000Z'),
    configuration,
    configurationHash: 'b'.repeat(64),
    repositoryRevision: { revision: 'f0453e69', dirty: false },
    hideRoots: (text) => text,
  })
  const harness = await launchHarness({
    stops: plan.stops,
    capturesReplay: true,
    workspace: workspace.root,
    script: {
      scopes: [{ name: 'Locals', variablesReference: 1, expensive: false }],
      variables: {
        1: [
          {
            name: 'typo',
            value: '"lenght"',
            type: '&str',
            variablesReference: 0,
          },
        ],
      },
    },
    citedSources: [
      {
        path: 'crates/types/src/shared.rs',
        hash: workspace.hash('crates/types/src/levenshtein.rs'),
        text: LEVENSHTEIN_SOURCE,
        lineCount: 21,
      },
    ],
  })

  // Act
  pauseAt(harness, plan.stops[0]!)
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  const capture = harness.heard.declared[0]?.capture
  assert.deepEqual(
    [capture?.source.path, header.declaredStops[0]?.path],
    ['crates/types/src/shared.rs', 'crates/types/src/shared.rs'],
  )
  assert.deepEqual(plain(capture?.replaySnapshot?.frames[0]?.source), {
    text: LEVENSHTEIN_SOURCE,
    hash: workspace.hash('crates/types/src/levenshtein.rs'),
    line: 18,
    name: 'crates/types/src/shared.rs',
  })
})

// protects=at a stop that declares no value, a replay-only Locals list the debugger answers with an error is kept in the snapshot as a fixed reason and changes nothing of the live result: the stop is published with no fact, no unavailable value and no unavailableReason, and the run does not fail (review slice 3, finding on the replay-only list); fails_when=the error is rethrown and fails the run as pause-failed, or the live capture gets a reason for values it never asked for; no_claim=which errors the real lldb-dap answers
test('a stop with no declared value whose replay-only Locals list is refused is published with no reason and the run goes on', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITHOUT_VALUES],
    capturesReplay: true,
  })
  const held = harness.dap.holdFirst(isVariablesOf(1))
  pauseAt(harness, STOP_WITHOUT_VALUES)
  await waitUntil(() => held.isHeld(), 'the Locals list is held', 2_000)

  // Act
  held.release('error')
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(publishedOf(harness), {
    facts: [],
    unavailableFacts: [],
    hasReason: false,
    localsScope: {
      name: 'Locals',
      variables: [],
      unavailable: 'The debugger did not list the locals of this function.',
    },
  })
})

// protects=at a stop that declares no value, a replay-only Locals list that does not answer in time is kept in the snapshot as not listed in time and gives the live capture no unavailableReason, since the stop asked for no value (review slice 3, finding on the replay-only list); fails_when=the timeout gives the capture the reason the chat is told to relay; no_claim=the real debugger's timing
test('a stop with no declared value whose replay-only Locals list times out carries no unavailable reason', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITHOUT_VALUES],
    capturesReplay: true,
  })
  harness.dap.holdFirst(isVariablesOf(1))

  // Act
  pauseAt(harness, STOP_WITHOUT_VALUES)
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(publishedOf(harness), {
    facts: [],
    unavailableFacts: [],
    hasReason: false,
    localsScope: {
      name: 'Locals',
      variables: [],
      unavailable: 'The locals of this function were not listed in time.',
    },
  })
})

// protects=when the declared paths' walk found its value in another scope and the Locals list is asked for the replay alone after it, a timeout of that list keeps the facts already read and adds no reason, so the live run reads the stop as it would without a history (review slice 3, finding on the replay-only list); fails_when=the replay-only timeout drops the read facts and marks the values unavailable; no_claim=which debuggers list an Arguments scope before Locals (lldb-dap lists Locals only)
test('a Locals list asked for the replay after the walk keeps the read facts when it times out', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [
      {
        ...STOP_WITH_FIELD,
        inspections: [{ path: 'count', mode: 'value', required: true }],
      },
    ],
    capturesReplay: true,
    script: {
      scopes: [
        { name: 'Arguments', variablesReference: 5, expensive: false },
        { name: 'Locals', variablesReference: 1, expensive: false },
      ],
      variables: {
        5: [
          { name: 'count', value: '3', type: 'usize', variablesReference: 0 },
        ],
        1: LOCALS.variables?.[1] ?? [],
      },
    },
  })
  harness.dap.holdFirst(isVariablesOf(1))

  // Act
  pauseAt(harness, STOP_WITH_FIELD)
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(publishedOf(harness), {
    facts: [{ path: 'count', mode: 'value', display: '3', type: 'usize' }],
    unavailableFacts: [],
    hasReason: false,
    localsScope: {
      name: 'Locals',
      variables: [],
      unavailable: 'The locals of this function were not listed in time.',
    },
  })
})

// protects=a declared stop names which read ran out of time: a field read after the Locals list answered says a declared value was not read in time, in the capture's reason and in the snapshot's Locals scope, while a Locals list that did not answer keeps the sentence that the locals were not listed; both still record no value and keep the run (review slice 3, finding on the timeout's description); fails_when=a field read's timeout is described as the Locals list not answering, or the two reasons swap; no_claim=which field the real debugger is slow on
test('a field read that times out says a declared value was not read, and a Locals list that times out says the locals were not listed', async () => {
  // Arrange
  const fieldTimeout = await launchHarness({
    stops: [STOP_WITH_FIELD],
    capturesReplay: true,
  })
  fieldTimeout.dap.holdFirst(isVariablesOf(7))
  const localsTimeout = await launchHarness({
    stops: [STOP_WITH_FIELD],
    capturesReplay: true,
  })
  localsTimeout.dap.holdFirst(isVariablesOf(1))

  // Act
  pauseAt(fieldTimeout, STOP_WITH_FIELD)
  pauseAt(localsTimeout, STOP_WITH_FIELD)
  await declaredOrFailed(fieldTimeout.heard)
  await declaredOrFailed(localsTimeout.heard)

  // Assert
  assert.deepEqual(
    [fieldTimeout.heard.failed, localsTimeout.heard.failed],
    [[], []],
  )
  assert.deepEqual(
    [fieldTimeout, localsTimeout].map((harness) => {
      const capture = harness.heard.declared[0]?.capture
      return plain({
        facts: capture?.facts,
        unavailableFacts: capture?.unavailableFacts,
        unavailableReason: capture?.unavailableReason,
        localsScope: capture?.replaySnapshot?.frames[0]?.scopes[0],
      })
    }),
    [
      {
        facts: [],
        unavailableFacts: ['value:export_name', 'value:module.path'],
        unavailableReason: VALUE_NOT_READ_IN_TIME,
        localsScope: {
          name: 'Locals',
          variables: [],
          unavailable:
            'A declared value of this function was not read in time, so none of its locals were recorded.',
        },
      },
      {
        facts: [],
        unavailableFacts: ['value:export_name', 'value:module.path'],
        unavailableReason: LOCALS_NOT_READ_IN_TIME,
        localsScope: {
          name: 'Locals',
          variables: [],
          unavailable: 'The locals of this function were not listed in time.',
        },
      },
    ],
  )
})
