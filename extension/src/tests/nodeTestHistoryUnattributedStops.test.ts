import assert from 'node:assert/strict'
import fsPromises, { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { NODE_TEST_HISTORY_DIRECTORY } from '../constants'
import { StudyError } from '../errors'
import * as journalWriterModule from '../nodeHistoryJournalWriter'
import {
  nodeTestHistorySealSchema,
  type NodeTestLearningMaterialContent,
} from '../nodeTestHistorySchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeNodeLearningSave } from '../utils/describeNodeLearningSave'
import { readJsonPage } from '../utils/readJsonPage'
import { readTestEventsPage } from '../utils/readTestHistoryEvents'
import { testReplayHistoryOf } from '../utils/testReplayHistoryOf'
import { withStorageLock } from '../utils/withStorageLock'

import {
  bunTestHistoryHeader,
  saveBunTestHistory,
  saveRefusedBunTestHistory,
} from './utils/bunTestHistoryFixture'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'

before(async () => {
  await realProcessStart(process.pid)
})

const WORKSPACE_KEY = sha256('node-test-history-unattributed-stops-workspace')

/** The sentence Bun's report refused the run with: the cited test's title path joins like another test's, so the pattern ran both. */
const TWO_TESTS_MATCHED =
  'The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with explicit status"]; Codebook requires exactly the cited test.'

/** The source text of the fixture's stop, `src/redirect.ts`, whose hash a stop step cites. */
const REDIRECT_SOURCE_TEXT =
  'export function redirect(url: string, status = 302) {\n  return new Response(null, { status, headers: { location: url } })\n}\n'

/** The sentence the Bun run journals with its stop when it paused after Bun had entered a second test of the cited file. */
const SECOND_TEST_ENTERED =
  "Bun had entered 2 tests of test/core/redirect.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."

/**
 * Builds the fixture's one stop as the Bun run captures it at a pause read after Bun had entered a second test: it carries the run's withdrawal for the journal.
 * @param source - The declared source the stop is at.
 * @returns The stop, for the writer's `appendStop`.
 */
function stopWithdrawnAfterSecondTest(
  source: ReturnType<typeof bunTestHistoryHeader>['configuration']['source'],
) {
  return {
    index: 0,
    runId: 'bun-test-run',
    sessionId: 'bun-test-session',
    threadId: 1,
    elapsedMs: 200,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source,
    frame: { id: 1, name: 'redirect', line: 2, column: 3 },
    variables: [],
    facts: [
      {
        path: 'url',
        mode: 'value' as const,
        display: "'/hello'",
        type: 'string',
      },
    ],
    debuggerSnapshot: {
      version: 1 as const,
      frames: [],
      variables: [],
      limitations: [],
    },
    unattributed: SECOND_TEST_ENTERED,
  }
}

/**
 * Makes a fresh learning directory for one test, removed when the test ends.
 * @param context - The test.
 * @returns The directory.
 */
async function learningDirectory(context: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-unattributed-'))
  context.after(() => removeTestFolder(directory))
  return directory
}

/**
 * Edits a sealed history's seal so that it attributes the history's stops to no test, as a hand edit of `sealed.json` would; the journal and its hash are untouched.
 * @param directory - The learning directory.
 * @param studyId - The history's study id.
 */
async function editSealToAttributeStops(
  directory: string,
  studyId: string,
): Promise<void> {
  const sealPath = join(
    directory,
    NODE_TEST_HISTORY_DIRECTORY,
    studyId,
    'sealed.json',
  )
  const seal = nodeTestHistorySealSchema.parse(
    JSON.parse(await readFile(sealPath, 'utf8')),
  )
  await writeFile(
    sealPath,
    JSON.stringify({
      ...seal,
      unattributedStops: { reason: TWO_TESTS_MATCHED },
    }),
  )
}

/** Learning material whose one step cites the given event of the refused run. */
function materialCiting(
  reference: NonNullable<
    NodeTestLearningMaterialContent['steps'][number]['reference']
  >,
): NodeTestLearningMaterialContent {
  return {
    question: 'How does a redirect keep its explicit status?',
    title: 'Redirect status',
    summary: 'The redirect helper builds a response with the given status.',
    participants: [
      { id: 'test', label: 'Bun test' },
      { id: 'redirect', label: 'redirect()' },
    ],
    steps: [
      {
        id: 'step-one',
        from: 'test',
        to: 'redirect',
        label: 'Build the response',
        explanation: 'The helper held url and status at this moment.',
        evidence: 'observed',
        reference,
      },
    ],
  }
}

/**
 * Reads a refusal's code and message across realms.
 * @param refusal - What a save rejected with.
 * @returns The code and message, or the value itself when it is no error.
 */
function codeAndMessage(refusal: unknown): unknown {
  return refusal instanceof StudyError
    ? { code: refusal.code, message: refusal.message }
    : refusal
}

// protects=F3: a Bun test replay whose report could not confirm the cited test reopens after a reload partial, with its stops attributed to no test: captureMissing names the report's sentence, the learning asks no step for the stop and counts none as explained; fails_when=the reloaded replay reads its stop as the cited test's (no stop-attribution part, the stop asked for an explanation, or counted as explained), so the chat could claim or complete saved learning on another test's pause; no_claim=that a real run's seal carries the mark (nodeTestBunReportRefusal tests) and the Study pane's drawing
test('a Bun test replay whose report matched two tests reopens partial with its stops attributed to no test and no step asked for them', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const header = await saveRefusedBunTestHistory(
    new NodeTestHistoryStore(directory, WORKSPACE_KEY),
    TWO_TESTS_MATCHED,
  )

  // Act
  const reloadedWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const summary = await reloadedWindow.summarize(header.studyId)

  // Assert
  assert.deepEqual(
    {
      status: summary?.status,
      verdict: summary?.verdict,
      stopCount: summary?.stopCount,
      explainedStopCount: summary?.explainedStopCount,
      learningCoverage: summary?.learningCoverage,
      learningMissing: summary?.learningMissing,
      captureMissing: summary?.captureMissing,
    },
    {
      status: 'partial',
      verdict: 'Test failed · exit code 1',
      stopCount: 1,
      explainedStopCount: 0,
      learningCoverage: 'none',
      learningMissing: [{ kind: 'summary' }, { kind: 'result' }],
      captureMissing: [{ kind: 'stop-attribution', reason: TWO_TESTS_MATCHED }],
    },
  )
})

// Value: protects=F3: codebook_explain_node_history's save cannot bind a stop of a run whose report refused the cited test as evidence: the refusal names the stop, why (the report's sentence) and what to cite instead, while a step that cites the result saves and completes the learning the history asks for, its stop still listed as attributed to no test; fails_when=the stop step is saved (saved learning then presents a pause of another test as the cited test's observation), the refusal does not say why, or the history keeps asking for a step it refuses; why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=the chat's own wording, and a Vitest run (its header 2 seal carries no mark: nodeTestBunReportRefusal tests)
test('the save of a refused Bun run’s learning refuses a step that cites its stop, naming the report, and keeps one that cites the result', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = await saveRefusedBunTestHistory(store, TWO_TESTS_MATCHED)
  const stopStep = materialCiting({
    type: 'stop',
    sequence: 2,
    sourceHash: sha256(REDIRECT_SOURCE_TEXT),
  })
  const resultStep = materialCiting({ type: 'result', sequence: 3 })

  // Act
  const refusal = await store
    .saveLearningMaterial(header.studyId, 0, stopStep)
    .then(
      () => undefined,
      (error: unknown) => error,
    )
  const saved = await store.saveLearningMaterial(header.studyId, 0, resultStep)
  const summary = await store.summarize(header.studyId)

  // Assert
  assert.deepEqual(codeAndMessage(refusal), {
    code: 'INVALID_REFERENCE',
    message:
      'codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/redirect.ts:2 that Codebook could not attribute to the cited test (The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with explicit status"]; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.',
  })
  assert.equal(saved.revision, 1)
  assert.deepEqual(
    {
      learningCoverage: summary?.learningCoverage,
      learningMissing: summary?.learningMissing,
      captureMissing: summary?.captureMissing,
    },
    {
      learningCoverage: 'complete',
      learningMissing: [],
      captureMissing: [{ kind: 'stop-attribution', reason: TWO_TESTS_MATCHED }],
    },
  )
})

// protects=F3 on the read path: learning the chat saved while the Bun run still recorded, citing its stop, is no longer read once the seal attributes the stops to no test, so the reopened replay never shows another test's pause explained as the cited test's; fails_when=the summary still counts the earlier step or the replay's material read still returns it; no_claim=the material file's removal (it stays on disk) and the Study pane's notice of the refused read
test('learning saved while a Bun run recorded that cites its stop is no longer read once the seal attributes the stops to no test', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStop({
    index: 0,
    runId: 'bun-test-run',
    sessionId: 'bun-test-session',
    threadId: 1,
    elapsedMs: 200,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source: header.configuration.source,
    frame: { id: 1, name: 'redirect', line: 2, column: 3 },
    variables: [],
    facts: [
      { path: 'url', mode: 'value', display: "'/hello'", type: 'string' },
    ],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
  })
  await store.saveLearningMaterial(
    header.studyId,
    0,
    materialCiting({
      type: 'stop',
      sequence: 2,
      sourceHash: header.configuration.source.hash,
    }),
  )

  // Act
  writer.markStopsUnattributed(TWO_TESTS_MATCHED)
  await writer.finish('partial', TWO_TESTS_MATCHED)
  const summary = await store.summarize(header.studyId)
  const read = await store.readLearningMaterial(header.studyId).then(
    () => 'read',
    (error: unknown) => (error instanceof StudyError ? error.code : error),
  )

  // Assert
  assert.deepEqual(
    {
      learningCoverage: summary?.learningCoverage,
      explainedStopCount: summary?.explainedStopCount,
    },
    { learningCoverage: 'none', explainedStopCount: 0 },
  )
  assert.equal(read, 'INVALID_REFERENCE')
})

// Value: protects=F3 for a save queued across the seal: a codebook_explain_node_history save the store checked while the Bun run recorded, then held behind another writer of the learning storage until the refused report's seal attributed the stops to no test, is refused with INVALID_REFERENCE naming the stop and the report, and the stored material keeps revision 1; fails_when=the queued save is written after the seal because its citation was checked only before the lock (the check under the lock ran only for a refused citation), so the store holds revision 2 whose step cites a stop no test owns; why_new=/gstack-ship pass 1 (outside voice, Codex structured review): the other tests save either before the seal or after it, never one that waits across it; seam=none (the store's read is only observed, so the seal lands after the save's first check); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=a seal that lands between the check under the lock and the write (the next two tests: /gstack-ship pass 2 found that such a save was written after the seal, not a pause-time save), and the service's wording of the refusal
test('a save checked while a Bun run records and held behind another write until the refused seal lands is refused, and the stored revision stays', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStop({
    index: 0,
    runId: 'bun-test-run',
    sessionId: 'bun-test-session',
    threadId: 1,
    elapsedMs: 200,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source: header.configuration.source,
    frame: { id: 1, name: 'redirect', line: 2, column: 3 },
    variables: [],
    facts: [
      { path: 'url', mode: 'value', display: "'/hello'", type: 'string' },
    ],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
  })
  await store.saveLearningMaterial(
    header.studyId,
    0,
    materialCiting({ type: 'output', sequence: 1, channel: 'stdout' }),
  )
  let releaseOtherWrite!: () => void
  const otherWriteMayEnd = new Promise<void>((resolve) => {
    releaseOtherWrite = resolve
  })
  let otherWrite!: Promise<void>
  await new Promise<void>((otherWriteHoldsLock) => {
    otherWrite = withStorageLock(directory, async () => {
      otherWriteHoldsLock()
      await otherWriteMayEnd
    })
  })
  const reads = context.mock.method(store, 'read')

  // Act
  const queuedSave = store
    .saveLearningMaterial(
      header.studyId,
      1,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: header.configuration.source.hash,
      }),
    )
    .then(
      (material) => ({ savedRevision: material.revision }),
      (error: unknown) => codeAndMessage(error),
    )
  await reads.mock.calls[0]!.result
  writer.markStopsUnattributed(TWO_TESTS_MATCHED)
  await writer.finish('partial', TWO_TESTS_MATCHED)
  releaseOtherWrite()
  await otherWrite
  const refusal = await queuedSave
  const stored = await store.readLearningMaterial(header.studyId).then(
    (material) => ({
      revision: material?.revision,
      reference: material?.content.steps[0]?.reference,
    }),
    (error: unknown) => codeAndMessage(error),
  )

  // Assert
  assert.deepEqual(refusal, {
    code: 'INVALID_REFERENCE',
    message:
      'codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/redirect.ts:2 that Codebook could not attribute to the cited test (The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with explicit status"]; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.',
  })
  assert.deepEqual(stored, {
    revision: 1,
    reference: { type: 'output', sequence: 1, channel: 'stdout' },
  })
})

// Value: protects=F3 at the last step of a save: a codebook_explain_node_history save whose last citation read before its publication turn, made while the Bun run still recorded, answered before the refused report's seal landed, and whose material was not yet written when that seal stood, is refused with INVALID_REFERENCE naming the stop and the report, and the replay keeps reading the stored revision 1; fails_when=the material is written after the seal without a check against it (the seal is published outside any turn the save holds, or the turn does not read a history whose seal it did not see), so the store answers revision 2 and replaces the valid revision with one whose step cites a stop no test owns, which the replay refuses to display; why_new=/gstack-ship pass 2 (outside voice, Codex structured review): the test above lands the seal while the save waits for the storage lock, before its last citation read, never between that read and the write; changed in the final-range pass (crf#03): the save no longer reads a recording again under the storage lock, outside its turn, where this window's result and seal could land inside the read, so its last read before the turn is its first, and the read in the turn follows the seal; seam=none (the store's read is wrapped only to hold the answer of the save's first read until the seal stands); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=a seal that another window's writer publishes in that gap (the publication turn the save and the seal share is this window's), and the service's wording of the refusal
test('a save whose last citation read answered right before the refused Bun seal landed is refused, and the replay keeps the stored revision', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStop({
    index: 0,
    runId: 'bun-test-run',
    sessionId: 'bun-test-session',
    threadId: 1,
    elapsedMs: 200,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source: header.configuration.source,
    frame: { id: 1, name: 'redirect', line: 2, column: 3 },
    variables: [],
    facts: [
      { path: 'url', mode: 'value', display: "'/hello'", type: 'string' },
    ],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
  })
  await store.saveLearningMaterial(
    header.studyId,
    0,
    materialCiting({ type: 'output', sequence: 1, channel: 'stdout' }),
  )
  let releaseLastRead!: () => void
  const sealStands = new Promise<void>((resolve) => {
    releaseLastRead = resolve
  })
  let isLastReadAnswerHeld = false
  let readCount = 0
  const realRead = store.read.bind(store)
  context.mock.method(store, 'read', async (studyId: string) => {
    readCount += 1
    const readNumber = readCount
    const history = await realRead(studyId)
    // The save reads the history before the storage lock, its last citation read before its publication turn: that answer waits until the seal stands.
    if (readNumber === 1) {
      isLastReadAnswerHeld = true
      await sealStands
    }
    return history
  })

  // Act
  const save = store
    .saveLearningMaterial(
      header.studyId,
      1,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: header.configuration.source.hash,
      }),
    )
    .then(
      (material) => ({ savedRevision: material.revision }),
      (error: unknown) => codeAndMessage(error),
    )
  await waitUntil(
    () => isLastReadAnswerHeld,
    'the save’s last citation read before its publication turn',
  )
  writer.markStopsUnattributed(TWO_TESTS_MATCHED)
  await writer.finish('partial', TWO_TESTS_MATCHED)
  releaseLastRead()
  const refusal = await save
  const stored = await store.readLearningMaterial(header.studyId).then(
    (material) => ({
      revision: material?.revision,
      reference: material?.content.steps[0]?.reference,
    }),
    (error: unknown) => codeAndMessage(error),
  )

  // Assert
  assert.deepEqual(refusal, {
    code: 'INVALID_REFERENCE',
    message:
      'codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/redirect.ts:2 that Codebook could not attribute to the cited test (The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with explicit status"]; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.',
  })
  assert.deepEqual(stored, {
    revision: 1,
    reference: { type: 'output', sequence: 1, channel: 'stdout' },
  })
})

// Value: protects=the turn a history's seal and its learning material's publication share (F3): a codebook_explain_node_history save that reaches its write while the refused report's seal is being renamed into place waits until that seal stands, is then checked against it and refused with INVALID_REFERENCE naming the stop and the report, and the replay keeps reading the stored revision 1; fails_when=the seal is published outside the history's publication turn, the material's write runs outside it, or the turn writes without checking a seal that landed before it, so the save answers revision 2 under a seal that withdraws its stop (or, with no turn taken, the wait for it times out); why_new=/gstack-ship pass 2 (outside voice, Codex structured review): the test above lets the seal stand before the save's write starts, so it passes without the shared turn; seam=none (the rename of sealed.json is held and the store's call of the turn is only observed); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=a seal that another window's writer publishes (the turn is this window's), and the service's wording of the refusal
test('a save that reaches its write while the refused Bun seal is being published waits for the seal, is refused, and the replay keeps the stored revision', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStop({
    index: 0,
    runId: 'bun-test-run',
    sessionId: 'bun-test-session',
    threadId: 1,
    elapsedMs: 200,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source: header.configuration.source,
    frame: { id: 1, name: 'redirect', line: 2, column: 3 },
    variables: [],
    facts: [
      { path: 'url', mode: 'value', display: "'/hello'", type: 'string' },
    ],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
  })
  await store.saveLearningMaterial(
    header.studyId,
    0,
    materialCiting({ type: 'output', sequence: 1, channel: 'stdout' }),
  )
  let releaseSealRename!: () => void
  const sealMayStand = new Promise<void>((resolve) => {
    releaseSealRename = resolve
  })
  let isSealRenameHeld = false
  const realRename = fsPromises.rename.bind(fsPromises)
  context.mock.method(
    fsPromises,
    'rename',
    async (from: string, to: string) => {
      // Only the seal's rename into place waits; the material's and every other rename keep their real speed.
      if (String(to).endsWith('sealed.json')) {
        isSealRenameHeld = true
        await sealMayStand
      }
      return realRename(from, to)
    },
  )
  writer.markStopsUnattributed(TWO_TESTS_MATCHED)
  const sealing = writer.finish('partial', TWO_TESTS_MATCHED)
  await waitUntil(() => isSealRenameHeld, 'the seal’s rename into place')
  // Observed from here on, the turn's calls are the save's.
  const publicationTurns = context.mock.method(
    journalWriterModule,
    'withHistoryPublicationTurn',
  )

  // Act
  const save = store
    .saveLearningMaterial(
      header.studyId,
      1,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: header.configuration.source.hash,
      }),
    )
    .then(
      (material) => ({ savedRevision: material.revision }),
      (error: unknown) => codeAndMessage(error),
    )
  await waitUntil(
    () => publicationTurns.mock.callCount() === 1,
    'the save’s publication turn',
  )
  releaseSealRename()
  await sealing
  const refusal = await save
  const stored = await store.readLearningMaterial(header.studyId).then(
    (material) => ({
      revision: material?.revision,
      reference: material?.content.steps[0]?.reference,
    }),
    (error: unknown) => codeAndMessage(error),
  )

  // Assert
  assert.deepEqual(refusal, {
    code: 'INVALID_REFERENCE',
    message:
      'codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/redirect.ts:2 that Codebook could not attribute to the cited test (The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with explicit status"]; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.',
  })
  assert.deepEqual(stored, {
    revision: 1,
    reference: { type: 'output', sequence: 1, channel: 'stdout' },
  })
})

// Value: protects=/gstack-ship pass 2 second-test-withdrawal-in-memory after the extension host exits: a Bun history whose run journaled its stop as attributed to no test (a pause read after Bun had entered a second test) and whose window ended before the seal reads as interrupted with that withdrawal kept, so a save that cites the stop is refused as INVALID_REFERENCE naming the run's sentence; fails_when=the recovered journal holds no record of the withdrawal, so the interrupted replay's stop is saved as the cited test's observation; why_new=pass 1 withdrew the stops only in the run's memory, which the host's exit loses; seam=none (the writer's abandon stands in for the host's exit, as the nodeTestHistoryStore tests do); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=which stops the owned run journals so (ownedNodeTestRunBun tests)
test('a Bun history interrupted after its run journaled its stop as attributed to no test keeps the withdrawal, so a save that cites the stop is refused', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await new NodeTestHistoryStore(directory, WORKSPACE_KEY).start(
    header,
  )
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  const withdrawnStop = stopWithdrawnAfterSecondTest(
    header.configuration.source,
  )
  await writer.appendStop(withdrawnStop)
  await writer.abandon()

  // Act
  const restartedWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const recovered = await restartedWindow.read(header.studyId)
  const refusal = await restartedWindow
    .saveLearningMaterial(
      header.studyId,
      0,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: header.configuration.source.hash,
      }),
    )
    .then(
      () => undefined,
      (error: unknown) => error,
    )

  // Assert
  assert.equal(recovered.status, 'interrupted')
  assert.deepEqual(codeAndMessage(refusal), {
    code: 'INVALID_REFERENCE',
    message:
      "codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/redirect.ts:2 that Codebook could not attribute to the cited test (Bun had entered 2 tests of test/core/redirect.test.ts when declared stop 1 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.",
  })
})

// Value: protects=/gstack-ship pass 3 interrupted-history-asks-withdrawn-stop (outside voice #6, specialist-batched#4): a Bun history whose stop journaled the run's withdrawal and whose window ended before the seal asks no explanation step for that stop and names the stop attribution with the run's sentence, beside its other capture gaps, as its citation rule refuses that stop; fails_when=the summary reads the withdrawal only from a seal, so the interrupted replay asks the chat for a stop step its own save refuses as INVALID_REFERENCE, and names no stop-attribution gap; why_new=pass 2 applied the journaled withdrawal to the citations only; seam=none (the writer's abandon stands in for the window's end, as the test above does); no_claim=a history still recording (the next test)
test('an interrupted Bun history whose stop journaled the run’s withdrawal asks no step for it and names the stop attribution', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await new NodeTestHistoryStore(directory, WORKSPACE_KEY).start(
    header,
  )
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStop(
    stopWithdrawnAfterSecondTest(header.configuration.source),
  )
  await writer.abandon()

  // Act
  const summary = await new NodeTestHistoryStore(
    directory,
    WORKSPACE_KEY,
  ).summarize(header.studyId)

  // Assert
  assert.deepEqual(
    {
      status: summary?.status,
      stopCount: summary?.stopCount,
      explainedStopCount: summary?.explainedStopCount,
      learningMissing: summary?.learningMissing,
      captureMissing: summary?.captureMissing,
    },
    {
      status: 'interrupted',
      stopCount: 1,
      explainedStopCount: 0,
      learningMissing: [{ kind: 'summary' }],
      captureMissing: [
        { kind: 'stop-attribution', reason: SECOND_TEST_ENTERED },
        { kind: 'stop-state', stop: 1 },
        { kind: 'execution' },
      ],
    },
  )
})

// Value: protects=/gstack-ship pass 3 interrupted-history-asks-withdrawn-stop for a history still recording (specialist-batched#4): the summary of a Bun history this window still records, whose stop journaled the run's withdrawal, asks no explanation step for that stop and names the stop attribution with the run's sentence, so the history resource asks the chat for nothing its save refuses while the run goes on; fails_when=the recording's summary reads the withdrawal only from a seal, so it asks for the stop step until the seal lands; why_new=pass 2 applied the journaled withdrawal to the recording's citations only; seam=none; no_claim=an interrupted history (the test above)
test('a Bun history still recording whose stop journaled the run’s withdrawal asks no step for it and names the stop attribution', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStop(
    stopWithdrawnAfterSecondTest(header.configuration.source),
  )

  // Act
  const summary = await store.summarize(header.studyId)

  // Assert
  assert.deepEqual(
    {
      status: summary?.status,
      learningMissing: summary?.learningMissing,
      captureMissing: summary?.captureMissing,
    },
    {
      status: 'recording',
      learningMissing: [{ kind: 'summary' }],
      captureMissing: [
        { kind: 'stop-attribution', reason: SECOND_TEST_ENTERED },
        { kind: 'stop-state', stop: 1 },
      ],
    },
  )
})

// Value: protects=/gstack-ship pass 3 outside-withdrawal-lost-on-recovery and report-refusal-only-in-memory on the read side: a Bun history whose run journaled its withdrawal in a stops-unattributed entry after a stop that carries none (here the refusal of Bun's report, read at the test's end), and whose window ended before the seal, refuses a step that cites that earlier stop as INVALID_REFERENCE naming the sentence, asks no step for it and names the stop attribution beside the missing execution; fails_when=the store reads a withdrawal only from a stop that carries it, so the recovered history keeps the stop citable and asks for it; why_new=the entry is new in pass 3; seam=none (the writer's abandon stands in for the window's end); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=when the owned run journals the entry (ownedNodeTestRunBun tests)
test('an interrupted Bun history whose run journaled its withdrawal after a stop refuses that stop and asks no step for it', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await new NodeTestHistoryStore(directory, WORKSPACE_KEY).start(
    header,
  )
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStop({
    ...stopWithdrawnAfterSecondTest(header.configuration.source),
    unattributed: undefined,
  })
  await writer.appendStopsUnattributed(TWO_TESTS_MATCHED, 300)
  await writer.abandon()

  // Act
  const restartedWindow = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const refusal = await restartedWindow
    .saveLearningMaterial(
      header.studyId,
      0,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: header.configuration.source.hash,
      }),
    )
    .then(
      () => undefined,
      (error: unknown) => error,
    )
  const summary = await restartedWindow.summarize(header.studyId)

  // Assert
  assert.deepEqual(codeAndMessage(refusal), {
    code: 'INVALID_REFERENCE',
    message:
      'codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/redirect.ts:2 that Codebook could not attribute to the cited test (The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with explicit status"]; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.',
  })
  assert.deepEqual(
    {
      status: summary?.status,
      stopCount: summary?.stopCount,
      learningMissing: summary?.learningMissing,
      captureMissing: summary?.captureMissing,
    },
    {
      status: 'interrupted',
      stopCount: 1,
      learningMissing: [{ kind: 'summary' }],
      captureMissing: [
        { kind: 'stop-attribution', reason: TWO_TESTS_MATCHED },
        { kind: 'stop-state', stop: 1 },
        { kind: 'execution' },
      ],
    },
  )
})

// Value: protects=the replay surfaces stay as they were for the storage-only entry: the test replay of a Bun history whose journal holds a stops-unattributed entry shows its output, its stop and its result, never that entry, and the agent's events list leaves it out, as a server history's storage-only entries are, so no learner moment, Play step or cited event is a withdrawal; fails_when=the entry reaches the replay, where the Study pane would word it as a second result row and Play would stop on it, or the events list offers a sequence no step may cite; why_new=the entry is new in pass 3; seam=none; no_claim=the Study pane's drawing (the host strips the entry before the pane sees it: replayOpening)
test('the test replay and the events list of a Bun history leave out its journaled withdrawal of the stops', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStop({
    ...stopWithdrawnAfterSecondTest(header.configuration.source),
    unattributed: undefined,
  })
  await writer.appendStopsUnattributed(TWO_TESTS_MATCHED, 300)
  await writer.appendResult(
    {
      exitCode: 1,
      signal: null,
      output: '1 pass\n1 fail\nRan 2 tests across 1 file.\n',
    },
    300,
  )
  writer.markStopsUnattributed(TWO_TESTS_MATCHED)
  await writer.finish('partial', TWO_TESTS_MATCHED)
  const history = await store.read(header.studyId)

  // Act
  const replay = testReplayHistoryOf(history)
  const events = readTestEventsPage(
    `codebook://node-history/${header.studyId}`,
    history.entries,
    undefined,
    readJsonPage,
  )

  // Assert
  assert.deepEqual(
    history.entries.map((entry) => [entry.sequence, entry.type]),
    [
      [1, 'output'],
      [2, 'stop'],
      [3, 'stops-unattributed'],
      [4, 'result'],
    ],
  )
  assert.deepEqual(
    replay.entries.map((entry) => [entry.sequence, entry.type]),
    [
      [1, 'output'],
      [2, 'stop'],
      [4, 'result'],
    ],
  )
  assert.ok('text' in events, 'the events list answers text')
  const listed: unknown[] = JSON.parse(JSON.parse(events.text).content)
  assert.deepEqual(
    listed.map((event) => [
      Reflect.get(Object(event), 'sequence'),
      Reflect.get(Object(event), 'type'),
    ]),
    [
      [1, 'output'],
      [2, 'stop'],
      [4, 'result'],
    ],
  )
})

// Value: protects=the README's rule that a confirming report ends a second test's withdrawal, for the journal's own entry: a Bun history whose run journaled a second test's withdrawal in a stops-unattributed entry and then sealed complete (its report confirmed exactly the cited test, run again through its retry option) reads its stop as citable, since the seal decides alone; fails_when=the journal's entry outlives a seal that carries no mark, so a retried test's complete replay can never be explained by its stop; why_new=the entry is new in pass 3; seam=none; no_claim=that the owned run clears the in-memory withdrawal at a confirming report (ownedNodeTestRunBun tests)
test('a Bun history sealed complete after its run journaled a second test’s withdrawal entry keeps its stop citable', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.appendStopsUnattributed(SECOND_TEST_ENTERED, 150)
  await writer.appendStop(
    stopWithdrawnAfterSecondTest(header.configuration.source),
  )
  await writer.appendResult(
    {
      exitCode: 0,
      signal: null,
      output: '1 pass\n0 fail\nRan 1 test across 1 file.\n',
    },
    400,
  )
  await writer.finish('complete')

  // Act
  const saved = await store.saveLearningMaterial(
    header.studyId,
    0,
    materialCiting({
      type: 'stop',
      sequence: 3,
      sourceHash: header.configuration.source.hash,
    }),
  )
  const summary = await store.summarize(header.studyId)

  // Assert
  assert.equal(saved.revision, 1)
  assert.deepEqual(summary?.captureMissing, [{ kind: 'stop-state', stop: 1 }])
})

// Value: protects=Codebook 0.2.151 and older still read every Vitest journal: only a Bun test history (header 3, which they skip) takes a stops-unattributed entry, and a refused one leaves the Vitest timeline whole; fails_when=a Vitest journal gains the entry, which an older Codebook's strict entry schema refuses, so the whole history becomes unreadable there; why_new=the entry is new in pass 3; seam=none; no_claim=that the owned run journals nothing for a Vitest run (its guard: journalStopsUnattributed)
test('a Vitest history refuses a journaled withdrawal of its stops and keeps accepting its evidence', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const writer = await new NodeTestHistoryStore(directory, WORKSPACE_KEY).start(
    nodeTestHistoryHeader(WORKSPACE_KEY),
  )

  // Act
  const refusal = await writer
    .appendStopsUnattributed(TWO_TESTS_MATCHED, 10)
    .then(
      () => 'journaled',
      (error: unknown) => (error instanceof Error ? error.message : error),
    )
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 20,
    channel: 'stdout',
    text: 'RUN v5\n',
  })

  // Assert
  assert.equal(
    refusal,
    'Only a Bun or Node-native test history (header 3, 4 or 5) attributes its stops to no test.',
  )
  assert.equal(writer.appendFailure, undefined)
  assert.equal(writer.entryCount, 1)
})

// Value: protects=the README's rule that a second test's withdrawal ends when Bun's report confirms the cited test: a Bun history whose run journaled its stop as attributed to no test after Bun entered a second test, and then sealed complete (the report confirmed exactly the cited test, run again through its retry option), reads its stop as citable once sealed, since the seal then decides: a step that cites it saves, and the learning-material read names no withdrawn citation; fails_when=the journal's withdrawal outlives a seal that carries none, so a retried test's complete replay can never be explained by its stop, or the material read refuses the step it just saved; why_new=a guard of the rule the journaled withdrawal relies on (green before it, since pass 1 journaled none), not a red test; seam=none; no_claim=that the owned run clears the withdrawal at a confirming report (ownedNodeTestRunBun tests)
test('a Bun history sealed complete after its run journaled a second test’s withdrawal keeps its stop citable', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await store.start(header)
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  const withdrawnStop = stopWithdrawnAfterSecondTest(
    header.configuration.source,
  )
  await writer.appendStop(withdrawnStop)
  await writer.appendResult(
    {
      exitCode: 0,
      signal: null,
      output: '1 pass\n0 fail\nRan 1 test across 1 file.\n',
    },
    400,
  )
  await writer.finish('complete')

  // Act
  const saved = await store.saveLearningMaterial(
    header.studyId,
    0,
    materialCiting({
      type: 'stop',
      sequence: 2,
      sourceHash: header.configuration.source.hash,
    }),
  )
  const read = await store.readLearningMaterialWithWithdrawals(header.studyId)

  // Assert
  assert.equal(saved.revision, 1)
  assert.deepEqual(
    { revision: read?.revision, withdrawnCitations: read?.withdrawnCitations },
    { revision: 1, withdrawnCitations: undefined },
  )
})

// protects=the learner's Save notice of a refused Bun run names the missing attribution as recorded evidence no explanation adds, in the String catalog's words; fails_when=the notice asks the chat for steps for the stops, or does not name the gap; no_claim=the notice's own trigger (NodeLearningSave tests)
test('the partial-save notice of a refused Bun run names the stops attributed to the cited test as not recorded', () => {
  // Arrange
  const message = {
    kind: 'partial-notice' as const,
    result: { exitCode: 1, signal: null },
    explanations: [{ kind: 'summary' as const }, { kind: 'result' as const }],
    capture: [{ kind: 'stop-attribution' as const, reason: TWO_TESTS_MATCHED }],
  }

  // Act
  const notice = describeNodeLearningSave(message)

  // Assert
  assert.equal(
    notice.text,
    'Learning partially saved. The test did not pass (exit code 1); the replay holds the failing run. Ask the chat for learning summary and sequence, an explanation step for the result, then save again. Not recorded: stops attributed to the cited test. An explanation cannot add them; only a new test run records them.',
  )
})

// protects=Codebook 0.2.151 and older still read every Vitest history: only a Bun test history (header 3, which they skip) can attribute its stops to no test, and a run whose stops no test owns never seals complete, even with every stop and a passing exit; fails_when=a Vitest history's seal gains the mark (an older Codebook's strict seal then refuses the whole history) or a marked history seals complete; no_claim=whether a Vitest run's stops belong to the cited test (the Vitest gap of F3)
test('only a Bun test history can attribute its stops to no test, and never in a complete seal', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const vitestWriter = await store.start(nodeTestHistoryHeader(WORKSPACE_KEY))
  const bunHeader = bunTestHistoryHeader(WORKSPACE_KEY)
  const bunWriter = await store.start(bunHeader)
  await bunWriter.appendStop({
    index: 0,
    runId: 'bun-test-run',
    sessionId: 'bun-test-session',
    threadId: 1,
    elapsedMs: 200,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source: bunHeader.configuration.source,
    frame: { id: 1, name: 'redirect', line: 2, column: 3 },
    variables: [],
    facts: [],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
  })
  await bunWriter.appendResult(
    {
      exitCode: 0,
      signal: null,
      output: '2 pass\nRan 2 tests across 1 file.\n',
    },
    400,
  )
  bunWriter.markStopsUnattributed(TWO_TESTS_MATCHED)

  // Act
  const vitestMark = (() => {
    try {
      vitestWriter.markStopsUnattributed(TWO_TESTS_MATCHED)
      return 'marked'
    } catch (error) {
      return error instanceof Error ? error.message : error
    }
  })()
  const completeSeal = await bunWriter.finish('complete').then(
    () => 'sealed',
    (error: unknown) => (error instanceof Error ? error.message : error),
  )

  // Assert
  assert.equal(
    vitestMark,
    'Only a Bun or Node-native test history (header 3, 4 or 5) attributes its stops to no test.',
  )
  assert.equal(
    completeSeal,
    'Node history cannot be marked complete without every ordered stop and an observed passing result.',
  )
})

// protects=the seal's integrity rule for the mark: a seal that attributes stops to no test on a history no such run can leave (here a Vitest history, header 2) reads as damaged instead of withdrawing that history's stops; fails_when=a seal edited to carry the mark is read as a valid history; no_claim=other edits of a seal (nodeTestHistoryStore tests)
test('a Vitest history whose seal was edited to attribute its stops to no test reads as unavailable', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const header = nodeTestHistoryHeader(WORKSPACE_KEY)
  const writer = await store.start(header)
  await writer.appendStop({
    index: 0,
    runId: 'vitest-run',
    sessionId: 'vitest-session',
    threadId: 1,
    elapsedMs: 5,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source: header.configuration.source,
    frame: { id: 1, name: 'notifyManager', line: 1, column: 1 },
    variables: [],
    facts: [],
    debuggerSnapshot: {
      version: 1,
      frames: [],
      variables: [],
      limitations: [],
    },
  })
  await writer.finish('partial', 'The learner stopped this run.')
  await editSealToAttributeStops(directory, header.studyId)

  // Act
  const summary = await new NodeTestHistoryStore(
    directory,
    WORKSPACE_KEY,
  ).summarize(header.studyId)

  // Assert
  assert.deepEqual(
    { verification: summary?.verification, reason: summary?.reason },
    {
      verification: 'unavailable',
      reason:
        'History integrity check failed: Sealed Node history attributes stops to no test that no such run can have left.',
    },
  )
})

// protects=the seal's integrity rule for the mark on a Bun history: a complete seal never attributes its stops to no test (a run whose report confirmed the cited test passed), so a complete Bun history whose seal was edited to carry the mark reads as damaged; fails_when=the edited complete history reads as a verified replay whose stops no step may cite; no_claim=the writer's own refusal to seal such a history complete (the test above)
test('a complete Bun test history whose seal was edited to attribute its stops to no test reads as unavailable', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const header = await saveBunTestHistory(
    new NodeTestHistoryStore(directory, WORKSPACE_KEY),
  )
  await editSealToAttributeStops(directory, header.studyId)

  // Act
  const summary = await new NodeTestHistoryStore(
    directory,
    WORKSPACE_KEY,
  ).summarize(header.studyId)

  // Assert
  assert.deepEqual(
    { verification: summary?.verification, reason: summary?.reason },
    {
      verification: 'unavailable',
      reason:
        'History integrity check failed: Sealed Node history attributes stops to no test that no such run can have left.',
    },
  )
})

// protects=the seal's integrity rule for the mark on a Bun history without a stop: the writer writes no mark where there is nothing to attribute, so a stop-less Bun history whose seal was edited to carry it reads as damaged; fails_when=the edited history reads as verified with a stop-attribution gap for stops it never held; no_claim=the writer's own omission of the mark (buildSeal)
test('a Bun test history without a stop whose seal was edited to attribute stops to no test reads as unavailable', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const header = bunTestHistoryHeader(WORKSPACE_KEY)
  const writer = await new NodeTestHistoryStore(directory, WORKSPACE_KEY).start(
    header,
  )
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'bun test v1.4.5\n',
  })
  await writer.finish('partial', 'The learner stopped this run.')
  await editSealToAttributeStops(directory, header.studyId)

  // Act
  const summary = await new NodeTestHistoryStore(
    directory,
    WORKSPACE_KEY,
  ).summarize(header.studyId)

  // Assert
  assert.deepEqual(
    { verification: summary?.verification, reason: summary?.reason },
    {
      verification: 'unavailable',
      reason:
        'History integrity check failed: Sealed Node history attributes stops to no test that no such run can have left.',
    },
  )
})
