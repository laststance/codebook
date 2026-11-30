import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import fsPromises, { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { NODE_TEST_HISTORY_DIRECTORY } from '../constants'
import { StudyError } from '../errors'
import * as journalWriterModule from '../nodeHistoryJournalWriter'
import type { NodeTestLearningMaterialContent } from '../nodeTestHistorySchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type * as NodeTestHistoryWriterModule from '../nodeTestHistoryWriter'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { currentStorageOwner } from '../utils/currentStorageOwner'
import { StorageLockHeldError } from '../utils/storageLockHeldError'

import { bunTestHistoryHeader } from './utils/bunTestHistoryFixture'
import { idleChild } from './utils/idleChild'
import { ID_OF_NO_PROCESS } from './utils/idOfNoProcess'
import { loadModule } from './utils/loadModule'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'

before(async () => {
  await realProcessStart(process.pid)
})

const WORKSPACE_KEY = sha256('node-history-publication-lock-workspace')

/** The file of a history's folder that the seal, the journal entries other than output and the learning material's publication take turns by, across windows. */
const PUBLICATION_LOCK_FILE = 'publication.lock'

/** The sentence Bun's report refused the run with: the cited test's title path joins like another test's, so the pattern ran both. */
const TWO_TESTS_MATCHED =
  'The title pattern matched 2 tests in test/core/redirect.test.ts: ["Redirect","handles redirect with explicit status"], ["Redirect handles","redirect with explicit status"]; Codebook requires exactly the cited test.'

/** The sentence the Bun run journals with its second stop when that pause came after Bun had entered a second test of the cited file. */
const SECOND_TEST_ENTERED =
  "Bun had entered 2 tests of test/core/redirect.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."

/** The hash of the fixture's stop source, `src/redirect.ts`, which a stop step cites. */
const REDIRECT_SOURCE_HASH =
  bunTestHistoryHeader(WORKSPACE_KEY).configuration.source.hash

/**
 * Builds the header input of a Bun test run that declares two stops at the fixture's line `src/redirect.ts:2:3`, the second anchored on the first, as a loop's second pass stops there again.
 * @returns The header without its version, which the store stamps (3, a Bun test history).
 */
function twoStopBunHeader() {
  const oneStop = bunTestHistoryHeader(WORKSPACE_KEY)
  const configuration = {
    ...oneStop.configuration,
    additionalStops: [
      {
        ...oneStop.configuration.source,
        anchorIndex: 0,
        inspections: oneStop.configuration.inspections,
      },
    ],
  }
  return {
    ...oneStop,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
  }
}

/**
 * Builds one stop of the fixture's Bun run at the declared line, as the run captures it.
 * @param index - The declared stop: 0 is the cited test's first pause, 1 the second.
 * @param withdrawal - The run's withdrawal of its stops' attribution that this stop carries into the journal, if any.
 * @returns The stop, for the writer's `appendStop`.
 */
function bunStop(index: number, withdrawal?: string): NodeTestSourceStop {
  return {
    index,
    runId: 'bun-test-run',
    sessionId: 'bun-test-session',
    threadId: 1,
    elapsedMs: 200 + index * 100,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source: bunTestHistoryHeader(WORKSPACE_KEY).configuration.source,
    frame: { id: index + 1, name: 'redirect', line: 2, column: 3 },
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
    ...(withdrawal === undefined ? {} : { unattributed: withdrawal }),
  }
}

/** Bun's first output line, the history's first entry (sequence 1). */
const BUN_FIRST_OUTPUT = {
  sequence: 1,
  elapsedMs: 100,
  channel: 'stdout' as const,
  text: 'bun test v1.4.5\n',
}

/**
 * Makes a fresh learning directory for one test, removed when the test ends.
 * @param context - The test.
 * @returns The directory.
 */
async function learningDirectory(context: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-publication-lock-'))
  context.after(() => removeTestFolder(directory))
  return directory
}

/**
 * Gives the folder of one test history of the learning directory.
 * @param directory - The learning directory.
 * @param studyId - The history's study id.
 * @returns The history's folder.
 */
function historyFolder(directory: string, studyId: string): string {
  return join(directory, NODE_TEST_HISTORY_DIRECTORY, studyId)
}

/** Learning material whose one step cites the given event of the run. */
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
 * @param refusal - What a save or a read rejected with.
 * @returns The code and message, or the value itself when it is no error.
 */
function codeAndMessage(refusal: unknown): unknown {
  return refusal instanceof StudyError
    ? { code: refusal.code, message: refusal.message }
    : refusal
}

/**
 * Reads the learning material the replay shows: its revision and the reference of its one step, or the refusal of a material that cites what the history withdrew.
 * @param store - The store of the window that reads it.
 * @param studyId - The history's study id.
 * @returns The revision and the reference, or the refusal's code and message.
 */
function readStoredMaterial(
  store: NodeTestHistoryStore,
  studyId: string,
): Promise<unknown> {
  return store.readLearningMaterial(studyId).then(
    (material) => ({
      revision: material?.revision,
      reference: material?.content.steps[0]?.reference,
    }),
    (error: unknown) => codeAndMessage(error),
  )
}

/**
 * Loads the test history writer as another editor window runs it: with its own copy of the journal writer module, so its publication turn is not this window's, and only the files of the history's folder order its publications against this window's.
 * @returns The other window's `nodeTestHistoryWriter` module.
 */
function otherWindowWriterModule(): Promise<
  typeof NodeTestHistoryWriterModule
> {
  return loadModule<typeof NodeTestHistoryWriterModule>(
    join(__dirname, '..', 'nodeTestHistoryWriter.js'),
    {},
    {},
    {
      './nodeHistoryJournalWriter': join(
        __dirname,
        '..',
        'nodeHistoryJournalWriter.js',
      ),
    },
  )
}

/**
 * Starts a two-stop Bun test run's history as another editor window does: its store reserves the folder and writes the writer record by which this window lists the history as recording, and its own writer journals Bun's first output (sequence 1) and the cited test's first stop (sequence 2).
 * @param directory - The learning directory both windows share.
 * @returns The study id and the other window's writer, still recording.
 */
async function startOtherWindowHistory(directory: string) {
  const otherWindow = await otherWindowWriterModule()
  const reserved = await new NodeTestHistoryStore(
    directory,
    WORKSPACE_KEY,
  ).start(twoStopBunHeader())
  const { studyId } = reserved.header
  const writer = new otherWindow.NodeTestHistoryWriter(
    historyFolder(directory, studyId),
    reserved.header,
    () => undefined,
  )
  await writer.appendOutput(BUN_FIRST_OUTPUT)
  await writer.appendStop(bunStop(0))
  return { studyId, writer }
}

/**
 * Holds the first append to a history's journal from now on at its open, until the test releases it; every other open keeps its real speed.
 * @param context - The test, which restores `open` at its end.
 * @returns Whether the append is held, and its release.
 */
function holdNextJournalAppend(context: TestContext) {
  let release!: () => void
  const mayWrite = new Promise<void>((resolve) => {
    release = resolve
  })
  const hold = { isHeld: false, release }
  const realOpen = fsPromises.open.bind(fsPromises)
  context.mock.method(
    fsPromises,
    'open',
    async (...input: Parameters<typeof fsPromises.open>) => {
      // Only the journal's next open for an append waits.
      if (
        !hold.isHeld &&
        String(input[0]).endsWith('events.jsonl') &&
        input[1] === 'a'
      ) {
        hold.isHeld = true
        await mayWrite
      }
      return realOpen(...input)
    },
  )
  return hold
}

/**
 * Holds the rename of a history's seal into place until the test releases it; every other rename keeps its real speed.
 * @param context - The test, which restores `rename` at its end.
 * @returns Whether the seal's rename is held, and its release.
 */
function holdSealRename(context: TestContext) {
  let release!: () => void
  const mayStand = new Promise<void>((resolve) => {
    release = resolve
  })
  const hold = { isHeld: false, release }
  const realRename = fsPromises.rename.bind(fsPromises)
  context.mock.method(
    fsPromises,
    'rename',
    async (from: string, to: string) => {
      // Only the seal's rename into place waits; the material's keeps its real speed.
      if (String(to).endsWith('sealed.json')) {
        hold.isHeld = true
        await mayStand
      }
      return realRename(from, to)
    },
  )
  return hold
}

/**
 * Writes a history's publication lock as a live editor window that holds it writes it: the window's process id, its machine and boot, and its process start.
 * @param folder - The history's folder.
 * @param pid - The process id of the window that holds the lock.
 * @param processStart - That process's start, as the system names it.
 */
async function writePublicationLockOf(
  folder: string,
  pid: number,
  processStart?: string,
): Promise<void> {
  await writeFile(
    join(folder, PUBLICATION_LOCK_FILE),
    JSON.stringify({
      ...(await currentStorageOwner()),
      pid,
      processStart,
    }),
  )
}

// Value: protects=F3 for a withdrawal the run journals while a save is at its write: a codebook_explain_node_history save that cites a Bun run's first stop and reaches its write while this window journals the run's second stop, which carries the run's withdrawal of its stops' attribution (Bun entered a second test), waits for that entry, is checked against it and refused with INVALID_REFERENCE naming the stop and the withdrawal, and the replay keeps reading the stored revision 1; fails_when=the entry is journaled outside the history's publication turn, or the save's last check before its write reads the history again only for a seal, so the save answers revision 2 under a withdrawal that already stands and replaces the valid revision with one the replay refuses to display; why_new=/gstack-ship pass 3 (outside voice, Codex structured review): the pass 2 tests land only a seal at the save's write, never a journal entry; seam=none (the journal append of the withdrawing stop is held at its open, and the store's call of the turn is only observed); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=another window's entries and seal (the next tests), and the service's wording of the refusal
test('a save that reaches its write while this window journals a stop that withdraws the Bun run’s attribution waits for that stop, is refused, and the replay keeps the stored revision', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const writer = await store.start(twoStopBunHeader())
  const { studyId } = writer.header
  await writer.appendOutput(BUN_FIRST_OUTPUT)
  await writer.appendStop(bunStop(0))
  await store.saveLearningMaterial(
    studyId,
    0,
    materialCiting({ type: 'output', sequence: 1, channel: 'stdout' }),
  )
  const append = holdNextJournalAppend(context)
  const withdrawing = writer.appendStop(bunStop(1, SECOND_TEST_ENTERED))
  await waitUntil(
    () => append.isHeld,
    'the journal append of the withdrawing stop',
  )
  // Observed from here on, the turn's calls are the save's.
  const publicationTurns = context.mock.method(
    journalWriterModule,
    'withHistoryPublicationTurn',
  )

  // Act
  const save = store
    .saveLearningMaterial(
      studyId,
      1,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: REDIRECT_SOURCE_HASH,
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
  append.release()
  await withdrawing
  const refusal = await save
  const stored = await readStoredMaterial(store, studyId)

  // Assert
  assert.deepEqual(refusal, {
    code: 'INVALID_REFERENCE',
    message:
      "codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/redirect.ts:2 that Codebook could not attribute to the cited test (Bun had entered 2 tests of test/core/redirect.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.",
  })
  assert.deepEqual(stored, {
    revision: 1,
    reference: { type: 'output', sequence: 1, channel: 'stdout' },
  })
})

// Value: protects=F3 across windows for the seal: a codebook_explain_node_history save of this window that cites a Bun run's stop and reaches its write while the editor window that runs the test is publishing the refused report's seal, which attributes the stops to no test, waits for that seal, is checked against it and refused with INVALID_REFERENCE naming the stop and the report, and the replay keeps reading the stored revision 1; fails_when=the two windows' publications are ordered only by each window's own turn (no publication lock in the history's folder), so the save answers revision 2 while the other window's seal lands and replaces the valid revision with one the replay refuses to display; why_new=/gstack-ship pass 3 (outside voice, Codex structured review): the pass 2 tests seal in the saving window, whose turn orders them; seam=none (the other window is the writer module loaded with its own copy of the journal writer, sharing only the history's files; its seal's rename is held and this window's call of the turn is only observed); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=two editor processes (both windows run in this test's process, so its process id names both), and the service's wording of the refusal
test('a save that reaches its write while another window publishes the refused Bun seal waits for that seal, is refused, and the replay keeps the stored revision', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const { studyId, writer: otherWindowWriter } =
    await startOtherWindowHistory(directory)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  await store.saveLearningMaterial(
    studyId,
    0,
    materialCiting({ type: 'output', sequence: 1, channel: 'stdout' }),
  )
  const seal = holdSealRename(context)
  otherWindowWriter.markStopsUnattributed(TWO_TESTS_MATCHED)
  const sealing = otherWindowWriter.finish('partial', TWO_TESTS_MATCHED)
  await waitUntil(
    () => seal.isHeld,
    'the other window’s seal rename into place',
  )
  // Observed from here on, the turn's calls are this window's save's: the other window runs its own copy of the turn.
  const publicationTurns = context.mock.method(
    journalWriterModule,
    'withHistoryPublicationTurn',
  )

  // Act
  const save = store
    .saveLearningMaterial(
      studyId,
      1,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: REDIRECT_SOURCE_HASH,
      }),
    )
    .then(
      (material) => ({ savedRevision: material.revision }),
      (error: unknown) => codeAndMessage(error),
    )
  await waitUntil(
    () => publicationTurns.mock.callCount() === 1,
    'this window’s publication turn of the save',
  )
  seal.release()
  await sealing
  const refusal = await save
  const stored = await readStoredMaterial(store, studyId)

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

// Value: protects=F3 across windows for a journaled withdrawal: a codebook_explain_node_history save of this window that cites a Bun run's first stop and reaches its write while the editor window that runs the test journals the run's second stop, which carries the run's withdrawal of its stops' attribution, waits for that entry, is checked against it and refused with INVALID_REFERENCE naming the stop and the withdrawal, and the replay keeps reading the stored revision 1; fails_when=the other window journals the entry outside the history's publication lock, so the save answers revision 2 under a withdrawal that already stands and replaces the valid revision with one the replay refuses to display; why_new=/gstack-ship pass 3 (outside voice, Codex structured review): journal appends took no part in any ordering before; seam=none (the other window is the writer module loaded with its own copy of the journal writer, sharing only the history's files; its append is held at its open and this window's call of the turn is only observed); why_new=Cycle 0156 /gstack-ship final-range pass (crf#32): the refusal now says Codebook could not attribute the stop to the cited test, never that the run's test report could not confirm it, since a run's withdrawal also stands beside a report that confirmed the cited test, so the expected sentence changed; seam=none; no_claim=two editor processes (both windows run in this test's process), and the service's wording of the refusal
test('a save that reaches its write while another window journals a stop that withdraws the Bun run’s attribution waits for that stop, is refused, and the replay keeps the stored revision', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const { studyId, writer: otherWindowWriter } =
    await startOtherWindowHistory(directory)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  await store.saveLearningMaterial(
    studyId,
    0,
    materialCiting({ type: 'output', sequence: 1, channel: 'stdout' }),
  )
  const append = holdNextJournalAppend(context)
  const withdrawing = otherWindowWriter.appendStop(
    bunStop(1, SECOND_TEST_ENTERED),
  )
  await waitUntil(
    () => append.isHeld,
    'the other window’s journal append of the withdrawing stop',
  )
  // Observed from here on, the turn's calls are this window's save's.
  const publicationTurns = context.mock.method(
    journalWriterModule,
    'withHistoryPublicationTurn',
  )

  // Act
  const save = store
    .saveLearningMaterial(
      studyId,
      1,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: REDIRECT_SOURCE_HASH,
      }),
    )
    .then(
      (material) => ({ savedRevision: material.revision }),
      (error: unknown) => codeAndMessage(error),
    )
  await waitUntil(
    () => publicationTurns.mock.callCount() === 1,
    'this window’s publication turn of the save',
  )
  append.release()
  await withdrawing
  const refusal = await save
  const stored = await readStoredMaterial(store, studyId)

  // Assert
  assert.deepEqual(refusal, {
    code: 'INVALID_REFERENCE',
    message:
      "codebook_explain_node_history refused step step-one: sequence 2 is a stop at src/redirect.ts:2 that Codebook could not attribute to the cited test (Bun had entered 2 tests of test/core/redirect.test.ts when declared stop 2 paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test), so the stop is attributed to no test and no step may cite it. Cite an output or the result instead, or give the step evidence unknown and no reference.",
  })
  assert.deepEqual(stored, {
    revision: 1,
    reference: { type: 'output', sequence: 1, channel: 'stdout' },
  })
})

// Value: protects=a save never writes while another window holds the history's publication lock: a codebook_explain_node_history save of a history whose publication lock a live editor window keeps for the whole wait is refused as busy (the service answers BUSY, retry once), nothing is written, and the replay keeps reading revision 1; fails_when=the save writes without the lock, so a seal or a withdrawal of that window can land between its last check and its rename, or it waits without bound; why_new=the publication lock is new in /gstack-ship pass 3; seam=none (a real live process is named as the lock's owner); no_claim=the service's BUSY wording, and a real editor that keeps the lock that long
test('a save that another live window keeps from the history’s publication lock for the whole wait writes nothing and is refused as busy', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const writer = await store.start(twoStopBunHeader())
  const { studyId } = writer.header
  await writer.appendOutput(BUN_FIRST_OUTPUT)
  await writer.appendStop(bunStop(0))
  await store.saveLearningMaterial(
    studyId,
    0,
    materialCiting({ type: 'output', sequence: 1, channel: 'stdout' }),
  )
  const otherWindow = await idleChild(context)
  await writePublicationLockOf(
    historyFolder(directory, studyId),
    otherWindow.pid!,
    await realProcessStart(otherWindow.pid!),
  )

  // Act
  const refusal = await store
    .saveLearningMaterial(
      studyId,
      1,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: REDIRECT_SOURCE_HASH,
      }),
    )
    .then(
      (material) => ({ savedRevision: material.revision }),
      (error: unknown) => ({
        isBusy: error instanceof StorageLockHeldError,
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  const stored = await readStoredMaterial(store, studyId)

  // Assert
  assert.deepEqual(refusal, {
    isBusy: true,
    message:
      'Another Codebook window is publishing into this history (its seal, a journal entry or a learning material); nothing was written.',
  })
  assert.deepEqual(stored, {
    revision: 1,
    reference: { type: 'output', sequence: 1, channel: 'stdout' },
  })
})

// Value: protects=a publication lock left by an editor window that crashed while it held it never keeps a history from its saves: a codebook_explain_node_history save of a history whose lock names a process that no longer runs takes the lock over, is written as revision 2, and leaves no lock behind; fails_when=a lock whose owner is gone counts as held, so every later save of the history is refused as busy, or the save leaves its own lock in the folder; why_new=the publication lock is new in /gstack-ship pass 3; seam=none (the lock names a process id that no process has); no_claim=two windows that take the same stale lock over at once (removeStaleStorageLock's claim, tested with the storage lock)
test('a save of a history whose publication lock a crashed window left takes the lock over, is written and leaves no lock behind', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const writer = await store.start(twoStopBunHeader())
  const { studyId } = writer.header
  await writer.appendOutput(BUN_FIRST_OUTPUT)
  await writer.appendStop(bunStop(0))
  const folder = historyFolder(directory, studyId)
  await writePublicationLockOf(folder, ID_OF_NO_PROCESS)

  // Act
  const saved = await store
    .saveLearningMaterial(
      studyId,
      0,
      materialCiting({
        type: 'stop',
        sequence: 2,
        sourceHash: REDIRECT_SOURCE_HASH,
      }),
    )
    .then(
      (material) => ({ savedRevision: material.revision }),
      (error: unknown) => codeAndMessage(error),
    )
  const isLockLeft = existsSync(join(folder, PUBLICATION_LOCK_FILE))

  // Assert
  assert.deepEqual(saved, { savedRevision: 1 })
  assert.equal(isLockLeft, false)
})

// Value: protects=the evidence of a run never waits on another window's lock beyond the wait: a Bun test run's seal whose history's publication lock a live editor window keeps for the whole wait is still published, sealed partial with the stops attributed to no test, and the other window's lock is left as it stands; fails_when=the seal waits for the lock without bound (codebook_stop never answers), or fails and leaves the history interrupted, or removes a live window's lock; why_new=the publication lock is new in /gstack-ship pass 3; seam=none (a real live process is named as the lock's owner); no_claim=a material save in that window that might still land after the seal (it holds the lock for milliseconds, far inside the wait)
test('a seal that another live window keeps from the history’s publication lock for the whole wait is still published, and that window’s lock stays', async (context) => {
  // Arrange
  const directory = await learningDirectory(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const writer = await store.start(twoStopBunHeader())
  const { studyId } = writer.header
  await writer.appendOutput(BUN_FIRST_OUTPUT)
  await writer.appendStop(bunStop(0))
  const folder = historyFolder(directory, studyId)
  const otherWindow = await idleChild(context)
  await writePublicationLockOf(
    folder,
    otherWindow.pid!,
    await realProcessStart(otherWindow.pid!),
  )

  // Act
  writer.markStopsUnattributed(TWO_TESTS_MATCHED)
  const sealHash = await writer.finish('partial', TWO_TESTS_MATCHED)
  const seal = JSON.parse(await readFile(join(folder, 'sealed.json'), 'utf8'))
  const lockOwnerPid: unknown = JSON.parse(
    await readFile(join(folder, PUBLICATION_LOCK_FILE), 'utf8'),
  ).pid

  // Assert
  assert.equal(sealHash, seal.journalHash)
  assert.deepEqual(
    { status: seal.status, unattributedStops: seal.unattributedStops },
    { status: 'partial', unattributedStops: { reason: TWO_TESTS_MATCHED } },
  )
  assert.equal(lockOwnerPid, otherWindow.pid)
})
