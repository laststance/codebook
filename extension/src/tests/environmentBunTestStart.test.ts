import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import { z } from 'zod'

import type * as EnvironmentModule from '../environment'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { BunTestExecutionPlan } from '../utils/planBunTestExecution'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

const LIBRARY_TEXT =
  'export function slugify(title: string): string {\n  return title.toLowerCase()\n}\n'
const TEST_TEXT = "import { expect, test } from 'bun:test'\n"

/** The sentence the environment gives for a missing external Node. */
const NO_NODE =
  'codebook.nodeExecutable: configure an executable external Node.js >=24.'

/** The sentence the environment gives for a disabled JavaScript Debugger. */
const NO_DEBUGGER =
  'Enable the bundled JavaScript Debugger (ms-vscode.js-debug).'

/** The preparation deadline of the starts below, on their own clock. */
const DEADLINE_AT = 1_000_000

/**
 * Builds the real study environment over a temporary trusted repository that holds a library and its `bun:test` test, with a fake editor whose JavaScript Debugger and external Node are present or not, and with the Bun plan replaced when a test gives one.
 * @param context - Removes the repository and disposes the environment when the test ends.
 * @param options - Whether the external Node resolves and the debugger is enabled, and the Bun plan that replaces the real lookup.
 * @returns The environment and a `bun-test` configuration citing the repository's files by their current hashes.
 */
async function bunTestEnvironment(
  context: TestContext,
  options: {
    nodeAvailable: boolean
    debuggerEnabled: boolean
    planBunTestExecution?: () => Promise<BunTestExecutionPlan>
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
