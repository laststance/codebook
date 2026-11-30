import type { DebugProtocol } from '@vscode/debugprotocol'

import type { NodeTestHistoryStore } from '../../nodeTestHistoryStore'
import type { NodeTestSourceStop } from '../../ownedNodeTestRun'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { captureReplayDebugSnapshot } from '../../utils/captureReplayDebugSnapshot'

import { nodeTestHistoryHeader } from './nodeTestHistoryFixture'

/** The library file the Bun test run stops in: a redirect helper whose line 2 has `url` and `status` in scope. */
const REDIRECT_SOURCE_TEXT =
  'export function redirect(url: string, status = 302) {\n  return new Response(null, { status, headers: { location: url } })\n}\n'

/** The test file that calls the helper, cited by its hash only. */
const REDIRECT_TEST_TEXT =
  "import { expect, test } from 'bun:test'\nimport { redirect } from '../../src/redirect'\n"

/** What js-debug reads at the stop on Bun: the paused function's own variables in a `Closure (redirect)` scope, as Cycle 0156's E1 probe observed, then the global scope. */
const BUN_STOP_SCOPES: DebugProtocol.Scope[] = [
  {
    name: 'Closure (redirect)',
    presentationHint: 'arguments',
    variablesReference: 11,
    expensive: false,
  },
  { name: 'Global', variablesReference: 12, expensive: true },
]

/** The two declared values as the debugger shows them at the stop. */
const DECLARED_VARIABLES: DebugProtocol.Variable[] = [
  { name: 'url', value: "'/hello'", type: 'string', variablesReference: 0 },
  { name: 'status', value: '303', type: 'number', variablesReference: 0 },
]

/**
 * Answers the capture's DAP requests for the Bun stop: its scopes, and the declared values in the closure scope.
 * @param command - The DAP command.
 * @param arguments_ - Its arguments.
 * @returns The answer js-debug gives at the stop.
 * @example await bunStopAnswer('scopes', { frameId: 1 }) // => { scopes: [Closure (redirect), Global] }
 */
function bunStopAnswer(
  command: 'scopes' | 'variables',
  arguments_: Record<string, number>,
): Promise<unknown> {
  if (command === 'scopes') return Promise.resolve({ scopes: BUN_STOP_SCOPES })
  return Promise.resolve({
    variables: arguments_.variablesReference === 11 ? DECLARED_VARIABLES : [],
  })
}

/**
 * Builds the header input of a run that declares `adapter: "bun-test"`: the test "Redirect › handles redirect with explicit status" of `test/core/redirect.test.ts`, with one stop at `src/redirect.ts:2:3` that requires `url` and `status`.
 * @param workspaceKey - The workspace the history belongs to.
 * @returns The header without its version, which the store stamps.
 * @example const header = bunTestHistoryHeader(workspaceKey) // header.configuration.adapter === 'bun-test'
 */
export function bunTestHistoryHeader(workspaceKey: string) {
  const identity = nodeTestHistoryHeader(workspaceKey)
  const configuration = {
    version: 1 as const,
    adapter: 'bun-test' as const,
    book: identity.configuration.book,
    testFile: 'test/core/redirect.test.ts',
    testHash: sha256(REDIRECT_TEST_TEXT),
    testTitles: ['Redirect', 'handles redirect with explicit status'],
    source: {
      path: 'src/redirect.ts',
      hash: sha256(REDIRECT_SOURCE_TEXT),
      line: 2,
      column: 3,
    },
    inspections: [
      { path: 'url', mode: 'value' as const, required: true },
      { path: 'status', mode: 'value' as const, required: true },
    ],
  }
  return {
    ...identity,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
  }
}

/**
 * Starts a Bun test run's history and writes what every saved run of the fixture holds before its result: Bun's first output line (sequence 1) and the one stop (sequence 2) holding the two declared values `url` = `'/hello'` and `status` = `303`, its debugger snapshot captured as a Bun stop is, without scope values.
 * @param store - The store of the window that ran the test.
 * @returns The history's header input and its writer, still recording.
 * @example const { header, writer } = await startBunTestHistoryAtItsStop(store)
 */
async function startBunTestHistoryAtItsStop(store: NodeTestHistoryStore) {
  const header = bunTestHistoryHeader(store.workspaceKey)
  const { source } = header.configuration
  const frame = {
    id: 1,
    name: 'redirect',
    line: source.line,
    column: source.column,
  }
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStop({
    index: 0,
    // A stop carries its runtime run's own id (OwnedNodeTestRun.id, the run resource's runtimeRunId), never the header's runId, which names the service's run record; the writer does not persist it.
    runId: 'bun-test-run',
    sessionId: 'bun-test-session',
    threadId: 1,
    elapsedMs: 200,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source,
    frame,
    variables: DECLARED_VARIABLES,
    facts: [
      { path: 'url', mode: 'value', display: "'/hello'", type: 'string' },
      { path: 'status', mode: 'value', display: '303', type: 'number' },
    ],
    debuggerSnapshot: await captureReplayDebugSnapshot({
      stack: { stackFrames: [frame], totalFrames: 1 },
      verifiedSource: {
        name: source.path,
        text: REDIRECT_SOURCE_TEXT,
        hash: source.hash,
        line: source.line,
      },
      request: bunStopAnswer,
      assertCurrent: () => undefined,
      savesNoScopeValues: true,
    }),
  } satisfies NodeTestSourceStop)
  return { header, writer }
}

/**
 * Saves a sealed Bun test run through the real history writer, as the run's window writes it: Bun's first output line, the one stop holding the two declared values `url` = `'/hello'` and `status` = `303` (its debugger snapshot captured as a Bun stop is, without scope values), and a passing result. No Bun process runs.
 * @param store - The store of the window that ran the test.
 * @returns The history's header input.
 * @example const header = await saveBunTestHistory(new NodeTestHistoryStore(directory, workspaceKey))
 */
export async function saveBunTestHistory(store: NodeTestHistoryStore) {
  const { header, writer } = await startBunTestHistoryAtItsStop(store)
  await writer.appendResult(
    {
      exitCode: 0,
      signal: null,
      output: '1 pass\n0 fail\nRan 1 test across 1 file.\n',
    },
    400,
  )
  await writer.finish('complete')
  return header
}

/** The result a Bun run's window records when Bun's JUnit report showed the cited test failed while Bun exited 0: the real exit code beside the report's failed verdict. */
const FAILED_AT_EXIT_ZERO_RESULT = {
  exitCode: 0,
  signal: null,
  output: '0 pass\n1 fail\nRan 1 test across 1 file.\n',
  reportStatus: 'failed' as const,
}

/**
 * Saves a Bun test run whose JUnit report showed the cited test failed while Bun exited 0, as the run's window seals it: Bun's first output line (sequence 1), the stop (sequence 2) and the result (sequence 3) holding exit code 0 beside the report's failed verdict, sealed partial because the test did not pass. No Bun process runs.
 * @param store - The store of the window that ran the test.
 * @returns The history's header input.
 * @example const header = await saveFailedBunTestHistoryAtExitZero(new NodeTestHistoryStore(directory, workspaceKey))
 */
export async function saveFailedBunTestHistoryAtExitZero(
  store: NodeTestHistoryStore,
) {
  const { header, writer } = await startBunTestHistoryAtItsStop(store)
  await writer.appendResult(FAILED_AT_EXIT_ZERO_RESULT, 400)
  await writer.finish(
    'partial',
    'The test did not pass: Test failed · exit code 0.',
  )
  return header
}

/**
 * Saves a Bun test run whose run journaled its report's refusal as soon as it read the report (Cycle 0156 /gstack-ship pass 3), as the run's window seals it: Bun's first output line (sequence 1), the stop (sequence 2), the storage-only `stops-unattributed` entry with the report's sentence (sequence 3) and the failing result of the two tests the title pattern ran (sequence 4, exit code 1), sealed partial with the stops attributed to no test. No Bun process runs.
 * @param store - The store of the window that ran the test.
 * @param refusal - The report's sentence.
 * @returns The history's header input.
 * @example const header = await saveBunTestHistoryWithJournaledRefusal(store, 'The title pattern matched 2 tests in …')
 */
export async function saveBunTestHistoryWithJournaledRefusal(
  store: NodeTestHistoryStore,
  refusal: string,
) {
  const { header, writer } = await startBunTestHistoryAtItsStop(store)
  await writer.appendStopsUnattributed(refusal, 400)
  await writer.appendResult(
    {
      exitCode: 1,
      signal: null,
      output: '1 pass\n1 fail\nRan 2 tests across 1 file.\n',
    },
    400,
  )
  writer.markStopsUnattributed(refusal)
  await writer.finish(
    'partial',
    `Test failed · exit code 1, and Bun's test report could not confirm the cited test: ${refusal}`,
  )
  return header
}

/**
 * Saves a Bun test run whose report could not confirm the cited test, as the run's window seals it (F3): Bun's first output line (sequence 1), the stop (sequence 2) and the failing result of the two tests the title pattern ran (sequence 3, exit code 1), sealed partial with the run's error as its reason and the stops attributed to no test with the report's sentence. No Bun process runs.
 * @param store - The store of the window that ran the test.
 * @param refusal - The report's sentence.
 * @returns The history's header input.
 * @example const header = await saveRefusedBunTestHistory(store, 'The title pattern matched 2 tests in test/core/redirect.test.ts: …')
 */
export async function saveRefusedBunTestHistory(
  store: NodeTestHistoryStore,
  refusal: string,
) {
  const { header, writer } = await startBunTestHistoryAtItsStop(store)
  await writer.appendResult(
    {
      exitCode: 1,
      signal: null,
      output: '1 pass\n1 fail\nRan 2 tests across 1 file.\n',
    },
    400,
  )
  writer.markStopsUnattributed(refusal)
  await writer.finish(
    'partial',
    `Test failed · exit code 1, and Bun's test report could not confirm the cited test: ${refusal}`,
  )
  return header
}
