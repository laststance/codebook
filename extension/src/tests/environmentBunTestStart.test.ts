import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import { z } from 'zod'

import { NODE_TEST_PROFILE } from '../constants'
import type * as EnvironmentModule from '../environment'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { BunTestExecutionPlan } from '../utils/planBunTestExecution'
import { bunTestRefusalOf } from '../utils/requireBunTestRuntime'
import * as resolveBunRuntimeModule from '../utils/resolveBunRuntime'
import type { RunBunProgram } from '../utils/resolveBunRuntime'

import { createHarness } from './helpers'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { RUST_TEST_ENVIRONMENT_STUBS } from './utils/rustTestEnvironmentStubs'
import { within } from './utils/within'

const LIBRARY_TEXT =
  'export function slugify(title: string): string {\n  return title.toLowerCase()\n}\n'
const TEST_TEXT = "import { expect, test } from 'bun:test'\n"

/** The sentence the environment gives for a missing external Node. */
const NO_NODE =
  'codebook.nodeExecutable: configure an executable external Node.js >=24.'

/** The sentence the environment gives for a disabled JavaScript Debugger. */
const NO_DEBUGGER =
  'Enable the bundled JavaScript Debugger (ms-vscode.js-debug).'

/** The sentence a bun-test start and codebook_status both give in a native Windows window. */
const NATIVE_WINDOWS =
  'node-test\'s adapter "bun-test" needs macOS, Linux or WSL; native Windows is not supported yet.'

/** The preparation deadline of the starts below, on their own clock. */
const DEADLINE_AT = 1_000_000

/**
 * Builds the real study environment over a temporary trusted repository that holds a library and its `bun:test` test, with a fake editor whose JavaScript Debugger and external Node are present or not, and with the Bun plan replaced when a test gives one.
 * @param context - Removes the repository and disposes the environment when the test ends.
 * @param options - Whether the external Node resolves and the debugger is enabled, the Bun plan that replaces the real lookup, the system the environment's own `process` reports (the real one unless named), and the Bun reader its status check asks (the real one unless named).
 * @returns The environment and a `bun-test` configuration citing the repository's files by their current hashes.
 */
async function bunTestEnvironment(
  context: TestContext,
  options: {
    nodeAvailable: boolean
    debuggerEnabled: boolean
    /** Replaces the plan; it receives the cancellation the start's check hands the plan's read of the working folder's `bunfig.toml`, when the check hands one. */
    planBunTestExecution?: (input: {
      signal?: AbortSignal
    }) => Promise<BunTestExecutionPlan>
    platform?: NodeJS.Platform
    bunProgram?: RunBunProgram
  },
) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-environment-bun-test-')),
  )
  context.after(() => removeTestFolder(root))
  await writeFile(
    join(root, 'product.json'),
    JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
  )
  await mkdir(join(root, 'dist'))
  await writeFile(
    join(root, 'dist/build.json'),
    JSON.stringify({
      revision: 'fixture',
      dirty: false,
      sourceHash: 'fixture',
    }),
  )
  await mkdir(join(root, 'src'))
  await mkdir(join(root, 'test'))
  await writeFile(join(root, 'src', 'slug.ts'), LIBRARY_TEXT)
  await writeFile(join(root, 'test', 'slug.test.ts'), TEST_TEXT)
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => {
          if (!options.nodeAvailable) throw new Error('no node')
          return '/external/node'
        },
      },
      ...(options.planBunTestExecution
        ? {
            './utils/planBunTestExecution': {
              planBunTestExecution: options.planBunTestExecution,
            },
          }
        : {}),
      ...(options.bunProgram
        ? {
            './utils/resolveBunRuntime': {
              ...resolveBunRuntimeModule,
              runBunProgram: options.bunProgram,
            },
          }
        : {}),
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: root } }],
          textDocuments: [],
          getConfiguration: () => ({
            get: (_key: string, fallback: string) => fallback,
          }),
        },
        env: { appRoot: root, appName: 'Visual Studio Code', remoteName: '' },
        version: '1.140.0',
        extensions: {
          getExtension: () => (options.debuggerEnabled ? {} : undefined),
        },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
    // The environment reads the system from its own process, which a test names here.
    options.platform
      ? { process: { platform: options.platform, env: process.env } }
      : {},
  )
  const environment = await boundary.createEnvironment({ extensionPath: root })
  context.after(() => environment.dispose())
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: { bookId: 'slug', revision: 1, nodeId: 'slugify', anchorIndex: 0 },
    testFile: 'test/slug.test.ts',
    testHash: sha256(TEST_TEXT),
    testTitles: ['slug', 'lowers the title'],
    source: {
      path: 'src/slug.ts',
      hash: sha256(LIBRARY_TEXT),
      line: 2,
      column: 3,
    },
    inspections: [{ path: 'title', mode: 'value', required: true }],
  }
  return { environment, configuration, root }
}

/**
 * The plan of the cited test on a learner's Bun, at the repository root.
 * @param root - The repository's real root.
 * @returns The plan the real lookup would give there.
 */
function rootPlan(root: string): BunTestExecutionPlan {
  return {
    runner: 'bun-test',
    workingFolder: root,
    testPath: './test/slug.test.ts',
    bun: { executable: '/Users/learner/.bun/bin/bun', version: '1.4.5' },
    summary: {
      runner: 'bun-test',
      workingFolder: '.',
      workingFolderHasBunfig: false,
      bunVersion: '1.4.5',
    },
  }
}

/** Reads the error contract of a typed refusal; the module runs in its own realm, so the error is read through its own `describe()` rather than compared by class. */
function contractOf(thrown: unknown) {
  assert.ok(
    typeof thrown === 'object' &&
      thrown !== null &&
      'describe' in thrown &&
      typeof thrown.describe === 'function',
    `expected a typed refusal, got ${String(thrown)}`,
  )
  return z
    .object({
      code: z.string(),
      message: z.string(),
      cause: z.string(),
      recovery: z.string(),
    })
    .parse(thrown.describe())
}

/**
 * A Bun reader that answers as a Bun 1.4.5 first on the editor's PATH does, and records every program it was asked to run.
 * @returns The programs asked, in order, and the reader.
 * @example const bun = recordedBunOnPath() // bun.asked => ['bun'] once the status check asked it
 */
function recordedBunOnPath() {
  const asked: string[] = []
  const runProgram: RunBunProgram = async (program) => {
    asked.push(program)
    if (program !== 'bun')
      throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
    return `${JSON.stringify({ version: '1.4.5', executable: '/opt/homebrew/bin/bun' })}\n`
  }
  return { asked, runProgram }
}

// protects=F13: a bun-test start waits on the editor's own prerequisites alone, so a learner with Bun but no Node 24 is not refused with PREREQUISITE_MISSING for a Node the run never uses, while a vitest-node start there still names the Node and a bun-test start still names a disabled debugger; fails_when=the start prerequisites ignore the adapter and demand codebook.nodeExecutable of every node-test start, or drop the editor's gaps for bun-test; no_claim=Bun itself (the start's pre-history check looks it up), and the service handing over the adapter (nodeTestBunStartService tests)
test('a bun-test start is ready without the external Node, which a vitest-node start still needs, and still needs the debugger', async (context) => {
  // Arrange
  const withoutNode = await bunTestEnvironment(context, {
    nodeAvailable: false,
    debuggerEnabled: true,
  })
  const withoutDebugger = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: false,
  })

  // Act
  const bunWithoutNode =
    await withoutNode.environment.nodeTestStartPrerequisites?.('bun-test')
  const vitestWithoutNode =
    await withoutNode.environment.nodeTestStartPrerequisites?.('vitest-node')
  const bunWithoutDebugger =
    await withoutDebugger.environment.nodeTestStartPrerequisites?.('bun-test')

  // Assert
  assert.deepEqual(
    [bunWithoutNode, vitestWithoutNode, bunWithoutDebugger].map(
      (prerequisites) => ({
        ready: prerequisites?.ready,
        missing: [...(prerequisites?.missing ?? [])],
      }),
    ),
    [
      { ready: true, missing: [] },
      { ready: false, missing: [NO_NODE] },
      { ready: false, missing: [NO_DEBUGGER] },
    ],
  )
})

// protects=F13 at the run factory: creating the owned run of a Bun plan looks up no external Node, so on a machine without Node the refusal of a disabled debugger names the debugger alone; fails_when=createNodeTestRun demands codebook.nodeExecutable of a Bun plan too, so its refusal also names the Node (or a machine with Bun but no Node is refused at the run factory after its start passed); no_claim=the owned run's construction itself, which this realm cannot load (the factory loads it with a dynamic import), and a Vitest plan, which still needs the Node (environment tests)
test('a Bun plan’s run is refused for a disabled debugger alone on a machine without the external Node', async (context) => {
  // Arrange
  const { environment, configuration, root } = await bunTestEnvironment(
    context,
    { nodeAvailable: false, debuggerEnabled: false },
  )

  // Act
  const refusal = await environment
    .createNodeTestRun?.(configuration, () => undefined, [], rootPlan(root))
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    )

  // Assert
  assert.deepEqual(
    z.object({ code: z.string(), message: z.string() }).parse(refusal),
    { code: 'PREREQUISITE_MISSING', message: NO_DEBUGGER },
  )
})

// protects=F14: a bun-test start whose preparation deadline passes, or which is stopped, while Codebook looks for Bun ends before its history begins, with a cause that says which and a test-run recovery, and one whose deadline has already passed asks no Bun at all; fails_when=the start goes on from the Bun lookup to its history and its run past the deadline or after a stop (the Vitest path's root listing would not), or the error carries the browser-click recovery of RUNTIME_FAILED; no_claim=how long the real lookup takes (its own read limit bounds each probe), and the service's own stop check after the plan
test('a bun-test start whose deadline passes or that is stopped while Bun is looked up ends before its history, and an expired one asks no Bun', async (context) => {
  // Arrange
  let clock = DEADLINE_AT - 1_000
  const stopping = new AbortController()
  const lookups: string[] = []
  const passing = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    planBunTestExecution: async () => {
      lookups.push('passing')
      clock = DEADLINE_AT
      return rootPlan(passing.root)
    },
  })
  const stopped = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    planBunTestExecution: async () => {
      lookups.push('stopped')
      stopping.abort()
      return rootPlan(stopped.root)
    },
  })
  const expired = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    planBunTestExecution: async () => {
      lookups.push('expired')
      return rootPlan(expired.root)
    },
  })
  const check = (
    run: Awaited<ReturnType<typeof bunTestEnvironment>>,
    signal: AbortSignal,
  ) =>
    run.environment
      .checkNodeTestFiles?.(run.configuration, [], {
        signal,
        deadlineAt: DEADLINE_AT,
        now: () => clock,
      })
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      )

  // Act
  const passedWhileLooking = await check(passing, new AbortController().signal)
  clock = DEADLINE_AT - 1_000
  const stoppedWhileLooking = await check(stopped, stopping.signal)
  clock = DEADLINE_AT + 1
  const passedBefore = await check(expired, new AbortController().signal)

  // Assert
  const recovery =
    "Codebook ended the run before it launched Bun's test runner; no test ran, no stop was recorded and no learning was saved. If Bun answers slowly, check that `bun --version` answers quickly in a terminal. Then start a new run deliberately with a new key; never retry automatically."
  const message =
    'The node-test run ended before its first stop: its preparation ended while Codebook looked for Bun.'
  assert.deepEqual(
    [passedWhileLooking, stoppedWhileLooking, passedBefore].map(contractOf),
    [
      {
        code: 'RUNTIME_FAILED',
        message,
        cause:
          "node-test's preparation deadline passed before Codebook could plan test/slug.test.ts on Bun.",
        recovery,
      },
      {
        code: 'RUNTIME_FAILED',
        message,
        cause:
          "node-test's start of test/slug.test.ts was stopped before Codebook launched Bun.",
        recovery,
      },
      {
        code: 'RUNTIME_FAILED',
        message,
        cause:
          "node-test's preparation deadline passed before Codebook could plan test/slug.test.ts on Bun.",
        recovery,
      },
    ],
  )
  assert.deepEqual(lookups, ['passing', 'stopped'])
})

// Value: protects=crf#35: a bun-test start whose Bun lookup fails after its preparation deadline passed ends before its history with the deadline's cause and its deliberate-restart recovery, as a lookup that answers late does, while a lookup that fails in time still ends with its own Bun refusal; fails_when=the check hands the learner the late lookup's PREREQUISITE_MISSING refusal (install Bun) for a start that ran out of time, or turns an in-time Bun refusal into a deadline refusal; why_new=Cycle 0156 final-range CodeRabbit pass (crf#35): the deadline test above replaces a plan that answers, and only a Stop turned a failed plan into the preparation-ended refusal; seam=the Bun plan, replaced by one that fails with the real lookup's refusal of a missing Bun; no_claim=how long the real lookup takes (its own read limit bounds each probe), or the service's own stop check after the plan
test('a bun-test start whose Bun lookup fails after its preparation deadline ends with the deadline refusal, and one that fails in time with the Bun refusal', async (context) => {
  // Arrange
  let clock = DEADLINE_AT - 1_000
  // The real lookup's refusal when no Bun is found (requireBunTestRuntime).
  const noBunFound = (): StudyError => {
    const { message, recovery } = bunTestRefusalOf({ state: 'none' })
    return new StudyError('PREREQUISITE_MISSING', message, message, recovery)
  }
  const late = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    planBunTestExecution: async () => {
      // The lookup fails once the preparation deadline has passed.
      clock = DEADLINE_AT
      throw noBunFound()
    },
  })
  const inTime = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    planBunTestExecution: async () => {
      throw noBunFound()
    },
  })
  const check = (run: Awaited<ReturnType<typeof bunTestEnvironment>>) =>
    run.environment
      .checkNodeTestFiles?.(run.configuration, [], {
        signal: new AbortController().signal,
        deadlineAt: DEADLINE_AT,
        now: () => clock,
      })
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      )

  // Act
  const failedLate = await check(late)
  clock = DEADLINE_AT - 1_000
  const failedInTime = await check(inTime)

  // Assert
  assert.deepEqual([failedLate, failedInTime].map(contractOf), [
    {
      code: 'RUNTIME_FAILED',
      message:
        'The node-test run ended before its first stop: its preparation ended while Codebook looked for Bun.',
      cause:
        "node-test's preparation deadline passed before Codebook could plan test/slug.test.ts on Bun.",
      recovery:
        "Codebook ended the run before it launched Bun's test runner; no test ran, no stop was recorded and no learning was saved. If Bun answers slowly, check that `bun --version` answers quickly in a terminal. Then start a new run deliberately with a new key; never retry automatically.",
    },
    {
      code: 'PREREQUISITE_MISSING',
      message:
        'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and no bun was found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun), so nothing was launched.',
      cause:
        'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and no bun was found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun), so nothing was launched.',
      recovery:
        "Install Bun 1.4.4 or later (https://bun.sh) so that `bun` is on the editor's PATH or in ~/.bun/bin, reload the editor window, then start the test again with a new key.",
    },
  ])
})

// Value: protects=p3/outside-voice#3 at the start: a bun-test start stopped while its plan reads the working folder's bunfig.toml ends at once, before its history, with the refusal of a start stopped before Codebook launched Bun and its test-run recovery, so neither the Stop nor the next start waits for the read; fails_when=the start's check hands the plan no cancellation, so the plan's read of the bunfig.toml, and the Stop that waits for the start, last as long as the file takes to read, or a read the Stop ended surfaces as a bare abort instead of the stopped start's refusal; why_new=Cycle 0156 /gstack-ship pass 3 (outside voice): the stop test above replaces a plan that never waits, so no plan was stopped while it read; seam=none; no_claim=how the real plan's read ends (planBunTestExecution tests), or the service's own stop check after the plan
test('a bun-test start stopped while its plan reads the working folder’s bunfig.toml ends at once before its history with the stop refusal', async (context) => {
  // Arrange
  const stopping = new AbortController()
  const { environment, configuration } = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    // The plan reads the working folder's bunfig.toml until the cancellation it was handed ends the read, and rejects with its reason, as the real read does.
    planBunTestExecution: async (input) => {
      const reading = new Promise((resolve) =>
        input.signal?.addEventListener('abort', resolve, { once: true }),
      )
      // The learner stops the start while the read runs.
      stopping.abort()
      await reading
      throw input.signal?.reason
    },
  })

  // Act
  const refusal = await within(
    environment
      .checkNodeTestFiles?.(configuration, [], {
        signal: stopping.signal,
        deadlineAt: DEADLINE_AT,
        now: () => DEADLINE_AT - 1_000,
      })
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      ) ?? Promise.resolve(undefined),
    2_000,
  )

  // Assert
  assert.deepEqual(contractOf(refusal), {
    code: 'RUNTIME_FAILED',
    message:
      'The node-test run ended before its first stop: its preparation ended while Codebook looked for Bun.',
    cause:
      "node-test's start of test/slug.test.ts was stopped before Codebook launched Bun.",
    recovery:
      "Codebook ended the run before it launched Bun's test runner; no test ran, no stop was recorded and no learning was saved. If Bun answers slowly, check that `bun --version` answers quickly in a terminal. Then start a new run deliberately with a new key; never retry automatically.",
  })
})

// Value: protects=a learner in a native Windows window, where a Bun test's attach needs /bin/ps and its cleanup a POSIX process group, is refused a bun-test start as a missing prerequisite and reads bunTest not ready with why, before any Bun is asked, while a macOS or Linux window (a WSL window's host reports linux) starts and reads its Bun as before and a vitest-node start on Windows is unchanged; fails_when=native Windows reads no missing prerequisite or a ready Bun, so the start launches a detached Bun whose attach cannot finish and which may be left running; why_new=neither the start prerequisites nor the status check looked at the system (outside voice finding 6); seam=none; no_claim=a real Windows host (the system is the environment's own process.platform here), and the service's order of its checks (the next test)
test('a native Windows window refuses a bun-test start and reads Bun not ready without asking it, while macOS and Linux are unchanged', async (context) => {
  // Arrange
  const windowsBun = recordedBunOnPath(),
    macBun = recordedBunOnPath(),
    linuxBun = recordedBunOnPath()
  const windows = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    platform: 'win32',
    bunProgram: windowsBun.runProgram,
  })
  const mac = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    platform: 'darwin',
    bunProgram: macBun.runProgram,
  })
  const linux = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    platform: 'linux',
    bunProgram: linuxBun.runProgram,
  })

  // Act
  const answers: unknown[] = []
  for (const { environment } of [windows, mac, linux]) {
    const start = await environment.nodeTestStartPrerequisites?.('bun-test')
    const status = await environment.bunTestReadiness?.()
    // The environment runs in its own realm: its answers are copied into this one before they are compared.
    answers.push({
      start: start && { ...start, missing: [...start.missing] },
      status: status && { ...status, missing: [...status.missing] },
    })
  }
  const vitestOnWindows =
    await windows.environment.nodeTestStartPrerequisites?.('vitest-node')

  // Assert
  assert.deepEqual(answers, [
    {
      start: { ready: false, missing: [NATIVE_WINDOWS] },
      status: { ready: false, missing: [NATIVE_WINDOWS] },
    },
    {
      start: { ready: true, missing: [] },
      status: { ready: true, missing: [], version: '1.4.5' },
    },
    {
      start: { ready: true, missing: [] },
      status: { ready: true, missing: [], version: '1.4.5' },
    },
  ])
  assert.deepEqual(
    [windowsBun.asked, macBun.asked, linuxBun.asked],
    [[], ['bun'], ['bun']],
  )
  assert.deepEqual(
    vitestOnWindows && {
      ...vitestOnWindows,
      missing: [...vitestOnWindows.missing],
    },
    { ready: true, missing: [] },
  )
})

// Value: protects=a bun-test start in a native Windows window ends with PREREQUISITE_MISSING naming the system before Codebook looks for Bun (the first program it would start), before the test's history begins and before any run exists, so no detached Bun is launched or left running; fails_when=the start goes on to the Bun lookup, the history or the run on native Windows; why_new=the start prerequisites a bun-test start waits on never named the system, and no service test ran one on native Windows; seam=none; no_claim=a real Windows host, or the start's other refusals (nodeTestBunStartService tests)
test('a bun-test start in a native Windows window is refused before Codebook looks for Bun, begins its history or creates its run', async (context) => {
  // Arrange
  const windows = await bunTestEnvironment(context, {
    nodeAvailable: true,
    debuggerEnabled: true,
    platform: 'win32',
  })
  const harness = await createHarness(),
    { service } = harness
  const reached: string[] = []
  const historyStore = new NodeTestHistoryStore(
    join(harness.directory, '.learning'),
    '0'.repeat(64),
  )
  const reserveHistory = historyStore.start.bind(historyStore)
  historyStore.start = (header) => {
    reached.push('history')
    return reserveHistory(header)
  }
  service.nodeHistoryStore = historyStore
  // A test history records the build it ran with, which names a source hash.
  service.environment.build.sourceHash = 'f'.repeat(64)
  service.environment.nodeTestStartPrerequisites =
    windows.environment.nodeTestStartPrerequisites
  service.environment.checkNodeTestFiles = async () => {
    reached.push('Bun lookup')
    return rootPlan(harness.directory)
  }
  service.environment.createNodeTestRun = async () => {
    reached.push('run')
    throw new Error('no run starts on native Windows')
  }
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'bun-test',
    book: harness.configuration.book,
    testFile: 'src/theme.test.ts',
    testTitles: ['theme', 'selects the dark theme'],
    testHash: 'a'.repeat(64),
    source: harness.configuration.source,
    inspections: harness.configuration.inspections.slice(0, 1),
  }
  try {
    // Act
    const record = service.record(
      service.start({
        instanceId: service.instanceId,
        profile: NODE_TEST_PROFILE,
        key: 'windows',
        configuration,
      }),
    )
    await record.preparation

    // Assert
    const { error } = service.state(record)
    assert.deepEqual(
      { code: error?.code, message: error?.message },
      { code: 'PREREQUISITE_MISSING', message: NATIVE_WINDOWS },
    )
    assert.deepEqual(reached, [])
  } finally {
    await harness.close()
  }
})
