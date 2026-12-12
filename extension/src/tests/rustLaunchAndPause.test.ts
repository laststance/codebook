import assert from 'node:assert/strict'
import { test } from 'node:test'

import type * as vscode from 'vscode'

import type { StudyError } from '../errors'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import type { RustTestCapture } from '../rustTestRuntimeTypes'
import type { RustProcessProbe } from '../utils/findRemainingRustProcesses'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor, type FakeDapScript } from './utils/fakeLldbDap'

/** The file both declared stops lie in (paths are canonical as given: the debugger's canonicalizer is the identity here). */
const STOP_FILE = '/repo/crates/types/src/levenshtein.rs'

/** Two declared stops: line 18 reading `typo`, line 5 reading `candidate`. */
const STOPS: CheckedRustStop[] = [
  {
    index: 0,
    declaredPath: 'crates/types/src/levenshtein.rs',
    realPath: STOP_FILE,
    hash: 'a'.repeat(64),
    line: 18,
    column: 9,
    inspections: [{ path: 'typo', mode: 'value', required: true }],
  },
  {
    index: 1,
    declaredPath: 'crates/types/src/levenshtein.rs',
    realPath: STOP_FILE,
    hash: 'a'.repeat(64),
    line: 5,
    column: 13,
    inspections: [{ path: 'candidate', mode: 'value', required: true }],
  },
]

/** The scopes and variables every pause answers: `typo` and `candidate` among the locals. */
const LOCALS: Pick<FakeDapScript, 'scopes' | 'variables'> = {
  scopes: [{ name: 'Locals', variablesReference: 1, expensive: false }],
  variables: {
    1: [
      { name: 'typo', value: '"lenght"', type: '&str', variablesReference: 0 },
      {
        name: 'candidate',
        value: '"length"',
        type: '&&str',
        variablesReference: 0,
      },
    ],
  },
}

/** The environment Cargo gives the test, as the capture recorded it. */
const CAPTURED_ENVIRONMENT = {
  PATH: '/usr/bin:/bin',
  CARGO_MANIFEST_DIR: '/repo/crates/types',
  RUST_MIN_STACK: '16777216',
}

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

/**
 * Substitutes the editor's variables in every string of a debug configuration, as VS Code does before the adapter factory runs: `${workspaceFolder}` reads the folder, and `${command:…}` runs that command (recorded here) and reads its answer.
 * @param value - A configuration or one of its values.
 * @param commandsRun - Receives each command a variable ran.
 * @returns The value with every variable replaced.
 */
function substituteLikeTheEditor(
  value: unknown,
  commandsRun: string[],
): unknown {
  if (typeof value === 'string')
    return value
      .replaceAll('${workspaceFolder}', '/repo')
      .replaceAll(/\$\{command:([^}]+)\}/g, (_variable, command: string) => {
        commandsRun.push(command)
        return 'the command answer'
      })
  if (Array.isArray(value))
    return value.map((item) => substituteLikeTheEditor(item, commandsRun))
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        substituteLikeTheEditor(item, commandsRun),
      ]),
    )
  return value
}

/** What the run hears from the debugger. */
type Heard = {
  declared: Array<{ identity: PauseIdentity; capture: RustTestCapture }>
  learner: Array<{ identity: PauseIdentity; reason: string }>
  resumed: number
  failed: StudyError[]
}

/** One call of the editor's `startDebugging`, as Codebook made it. */
type StartDebuggingCall = {
  configuration: vscode.DebugConfiguration
  options: vscode.DebugSessionOptions | undefined
}

/**
 * A fake editor whose `startDebugging` records each call, the real adapter host and the real debugger, with every process already gone.
 * @param script - How the fake `lldb-dap` behaves.
 * @param options.environment - The test's captured environment; {@link CAPTURED_ENVIRONMENT} by default.
 * @param options.substitutesVariables - Whether the editor substitutes its variables in the configuration before the adapter factory runs, as VS Code does.
 * @param options.learnerLinesAtStart - Lines of {@link STOP_FILE} where the learner sets a breakpoint as the session starts, after Codebook placed its stops.
 */
async function launchHarness(
  script: FakeDapScript = {},
  options: {
    environment?: Record<string, string>
    substitutesVariables?: boolean
    learnerLinesAtStart?: number[]
  } = {},
) {
  const fake = await fakeLldbEditor({ ...LOCALS, ...script })
  const started: StartDebuggingCall[] = []
  const commandsRun: string[] = []
  const startDebugging = fake.editor.debug.startDebugging
  fake.editor.debug.startDebugging = async (
    folder: unknown,
    configuration: vscode.DebugConfiguration,
    startOptions?: vscode.DebugSessionOptions,
  ): Promise<boolean> => {
    started.push({ configuration: { ...configuration }, options: startOptions })
    for (const line of options.learnerLinesAtStart ?? [])
      fake.addLearnerBreakpoint(STOP_FILE, line)
    const resolved = options.substitutesVariables
      ? (substituteLikeTheEditor(
          configuration,
          commandsRun,
        ) as vscode.DebugConfiguration)
      : configuration
    return startDebugging(folder, resolved)
  }
  const processProbe: RustProcessProbe = {
    isProcessGone: () => true,
    readStart: async () => undefined,
    listChildren: async () => [],
  }
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    {
      canonicalizePath: async (path) => path,
      processProbe,
      launchTimeoutMs: 5_000,
    },
  )
  const heard: Heard = { declared: [], learner: [], resumed: 0, failed: [] }
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace: '/repo',
    cwd: '/repo/crates/types',
    environment: options.environment ?? CAPTURED_ENVIRONMENT,
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: '/repo/target/debug/deps/fallow_types-1a2b3c',
    testName: 'levenshtein::tests::closest_match_finds_typo',
    stops: STOPS,
    initCommands: [
      'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"',
    ],
    citedSources: [],
    onOutput: () => undefined,
    onDeclaredStop: (identity, capture) =>
      heard.declared.push({ identity, capture }),
    onLearnerPause: (identity, reason) =>
      heard.learner.push({ identity, reason }),
    onResumed: () => (heard.resumed += 1),
    onEnded: () => undefined,
    onFailed: (error) => heard.failed.push(error),
  }
  return { ...fake, debug, heard, input, started, commandsRun }
}

/** A harness of {@link launchHarness}. */
type Harness = Awaited<ReturnType<typeof launchHarness>>

/** Launches and returns what the launch threw, if anything. */
async function launchOf(harness: Harness) {
  return harness.debug.launch(harness.input, new AbortController().signal).then(
    () => undefined,
    (error: unknown) => error,
  )
}

/** The only fake `lldb-dap` of a harness. */
function dapOf(harness: Harness) {
  const [dap] = harness.adapters
  assert.ok(dap, 'no lldb-dap was spawned')
  return dap
}

// protects=the configuration given to the editor's startDebugging carries the session's identity only (type, name, request, console option, token), never the test's program, arguments, folder, environment or init commands, which every other extension could read through session.configuration (review pass 1, debug configuration finding); fails_when=registerLaunch puts a launch field or the captured environment into the configuration again; no_claim=what a real editor adds to the configuration itself
test('the debug configuration given to the editor names the session and carries no launch field or environment', async () => {
  // Arrange
  const harness = await launchHarness()

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.equal(failure, undefined)
  const [start] = harness.started
  assert.ok(start, 'startDebugging was not called')
  const { codebookRustOwner, ...identity } = start.configuration
  assert.equal(typeof codebookRustOwner, 'string')
  assert.deepEqual(plain(identity), {
    type: 'codebook-lldb',
    name: 'codebook rust test rust-run-1',
    request: 'launch',
    internalConsoleOptions: 'neverOpen',
  })
})

// protects=a captured environment value holding editor variables (`${workspaceFolder}`, `${command:…}`) never reaches the editor's substitution: no editor command runs, the launch is not refused, and lldb-dap gets the value as Cargo set it (review pass 1, debug configuration finding); fails_when=the environment travels in the configuration the editor substitutes; no_claim=VS Code's full variable syntax (the fake substitutes two forms)
test('a captured environment value holding editor variables launches unchanged and runs no editor command', async () => {
  // Arrange
  const harness = await launchHarness(
    {},
    {
      substitutesVariables: true,
      environment: {
        ...CAPTURED_ENVIRONMENT,
        CARGO_PKG_DESCRIPTION:
          'Reads ${workspaceFolder}/data, see ${command:workbench.action.reloadWindow}',
      },
    },
  )

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.equal(failure, undefined)
  assert.deepEqual(harness.commandsRun, [])
  const launch = dapOf(harness).requests.find(
    (request) => request.command === 'launch',
  )
  assert.deepEqual(plain(launch?.arguments).env, {
    PATH: '/usr/bin:/bin',
    CARGO_MANIFEST_DIR: '/repo/crates/types',
    RUST_MIN_STACK: '16777216',
    CARGO_PKG_DESCRIPTION:
      'Reads ${workspaceFolder}/data, see ${command:workbench.action.reloadWindow}',
  })
})

// protects=starting the run's debug session asks the editor not to save the learner's modified editors, as every other Codebook startDebugging call does (review pass 1, save-before-start finding); fails_when=the Rust startDebugging call drops `suppressSaveBeforeStart: true`, so the editor's default `debug.saveBeforeStart` writes the learner's documents to disk after the build; no_claim=how a real editor applies the option
test('starting the debugger never saves the learner modified editors', async () => {
  // Arrange
  const harness = await launchHarness()

  // Act
  await launchOf(harness)

  // Assert
  assert.deepEqual(
    harness.started.map((start) => ({ ...start.options })),
    [{ suppressSaveBeforeStart: true }],
  )
})
