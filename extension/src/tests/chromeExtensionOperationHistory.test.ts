import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ChromeExtensionHistoryRecorder } from '../chromeExtensionHistoryRecorder'
import {
  parseExtensionHistoryEntry,
  parseExtensionHistoryHeader,
  type ExtensionHistoryEntryInput,
  type ExtensionHistoryHeader,
} from '../chromeExtensionHistorySchemas'
import { buildExtensionReplayModel } from '../utils/buildExtensionReplayModel'
import {
  acceptExtensionHistoryEntry,
  newExtensionJournalProgress,
} from '../utils/extensionHistoryJournalRules'
import { projectChromeExtensionHistory } from '../utils/projectChromeExtensionHistory'

import {
  capturedStop,
  EXTENSION_WORKSPACE_KEY,
  extensionHistoryHeader,
  extensionServerIdentity,
  openExtensionStore,
  pngOf,
} from './utils/chromeExtensionHistoryFixture'

/** Generous recorder-start bound for real-disk history tests under c8 coverage load. */
const HISTORY_TEST_START_BOUND_MS = 60_000

const PAGE_PAUSE = {
  pauseId: 'run:1:page:1',
  generation: 1,
  context: 'page' as const,
  stopIndex: 1,
  targetUrl: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
  workerGeneration: 0,
}

const OPEN_POPUP_MENU = {
  type: 'operation',
  index: 1,
  kind: 'contextmenu',
  title: 'Open the menu',
} as const

/** Starts the history of a popup run over a real store, with the recorder the service would make. */
async function startHistory(
  context: TestContext,
  limits?: Parameters<typeof openExtensionStore>[2],
) {
  const { store, learningDirectory } = await openExtensionStore(
    context,
    undefined,
    limits,
  )
  const header = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const begun = await ChromeExtensionHistoryRecorder.begin({
    start: () => store.start(header),
    describeCause: String,
    summarize: (studyId) => store.summarize(studyId),
    startBoundMs: HISTORY_TEST_START_BOUND_MS,
  })
  assert.ok('recorder' in begun)
  return {
    store,
    recorder: begun.recorder,
    studyId: header.studyId,
    folder: join(learningDirectory, 'chrome-extensions.v1', header.studyId),
  }
}

/** Reads entries as a stored journal of this header would be read, one after another. @returns The first refusal, or `accepted`. */
function readJournal(
  entries: readonly ExtensionHistoryEntryInput[],
  header: Parameters<typeof acceptExtensionHistoryEntry>[2],
): string {
  const progress = newExtensionJournalProgress()
  try {
    for (const [at, entry] of entries.entries())
      acceptExtensionHistoryEntry(
        progress,
        parseExtensionHistoryEntry({
          ...entry,
          sequence: at + 1,
          elapsedMs: at,
        }),
        header,
      )
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The header of a popup run in the newest format. */
const popupHeader = (): ExtensionHistoryHeader =>
  parseExtensionHistoryHeader({
    ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
    formatVersion: 7,
  })

// Value: protects=the learner reads at an operation of the replay what it typed into a plain field, although the title was kept before anybody had looked at that field; fails_when=the replay shows the title of the beginning, or an end repeats a title that did not change; no_claim=which texts are hidden (ownedChromeExtensionRunOperations.test.ts)
test('an operation shows the title that its end gave it', async (context) => {
  // Arrange
  const { store, recorder, studyId } = await startHistory(context)

  // Act
  recorder.operationBegun({ index: 1, kind: 'text', title: 'Add [masked]' })
  recorder.operationEnded(1, 'done', 'Add tea')
  recorder.operationBegun({ index: 2, kind: 'click', title: 'Save' })
  recorder.operationEnded(2, 'done', 'Save')
  await recorder.seal({}, 5_000)
  const history = await store.read(studyId)

  // Assert
  assert.deepEqual(
    history.entries.flatMap((entry) =>
      entry.type === 'operation-end' ? [entry.title] : [],
    ),
    ['Add tea', undefined],
  )
  assert.deepEqual(
    buildExtensionReplayModel(history).operations.map(
      ({ title, state }) => `${title}: ${state}`,
    ),
    ['Add tea: done', 'Save: done'],
  )
})

// Value: protects=what was done in a run without a pause is still there to look at after the run; fails_when=the history of such a run is removed at its end, reads complete although its stops never paused, or loses an operation, its end or what a control made of the text; no_claim=how a run tells them (ownedChromeExtensionRunOperations.test.ts)
test('a run that performed two operations and paused nowhere is kept as a partial history with both operations', async (context) => {
  // Arrange
  const { store, recorder, studyId } = await startHistory(context)

  // Act
  recorder.operationBegun({ index: 1, kind: 'text', title: 'Type the amount' })
  recorder.operationEnded(1, 'done')
  recorder.operationBegun({ index: 2, kind: 'drag', title: 'Move the card' })
  recorder.operationEnded(2, 'done')
  recorder.resultObserved(
    {
      kind: 'text',
      before: { value: 'empty' },
      after: { value: 'saved' },
      changed: true,
      observedAtMs: 900,
    },
    { valueNotes: ['Operation 1 (Type the amount): the field shows 12.00.'] },
  )
  await recorder.seal({}, 5_000)
  const history = await store.read(studyId)
  const summary = await store.summarize(studyId)

  // Assert
  assert.equal(recorder.isRemovedAsEmpty, false)
  assert.equal(history.header.formatVersion, 7)
  assert.deepEqual(
    history.entries.map(({ sequence, elapsedMs: _elapsedMs, ...entry }) => [
      sequence,
      entry,
    ]),
    [
      [
        1,
        { type: 'operation', index: 1, kind: 'text', title: 'Type the amount' },
      ],
      [2, { type: 'operation-end', index: 1, outcome: 'done' }],
      [
        3,
        { type: 'operation', index: 2, kind: 'drag', title: 'Move the card' },
      ],
      [4, { type: 'operation-end', index: 2, outcome: 'done' }],
      [
        5,
        {
          type: 'result',
          outcome: 'changed',
          before: { value: 'empty' },
          after: { value: 'saved' },
          valueNotes: ['Operation 1 (Type the amount): the field shows 12.00.'],
        },
      ],
    ],
  )
  assert.equal(summary?.status, 'partial')
  assert.equal(summary?.verification, 'verified')
  assert.equal(summary?.stopCount, 0)
  assert.equal(summary?.operationCount, 2)
  assert.equal(summary?.resultOutcome, 'changed')
  assert.deepEqual(
    summary?.captureMissing.map(({ code }) => code),
    [
      'EXTENSION_HISTORY_STOP_NOT_REACHED',
      'EXTENSION_HISTORY_STOP_NOT_REACHED',
      'EXTENSION_HISTORY_FILMSTRIP_MISSING',
    ],
  )
})

// Value: protects=a run that did nothing takes no place among the saved studies; fails_when=pictures and a result alone keep a history, or its removal is not told; no_claim=what the status bar says of it (chromeExtensionLearningSave.test.ts)
test('a run with pictures and a result and without a pause or an operation is not kept, and says so', async (context) => {
  // Arrange
  const { store, recorder, studyId, folder } = await startHistory(context)
  recorder.frameObserver.frame({
    data: pngOf(720, 640, 'popup').toString('base64'),
    elapsedMs: recorder.frameObserver.elapsedMs(),
    kind: 'stream',
  })
  recorder.resultObserved({
    kind: 'text',
    before: { value: 'a' },
    after: { value: 'a' },
    changed: false,
    observedAtMs: 900,
  })

  // Act
  await recorder.seal({}, 5_000)

  // Assert
  assert.equal(recorder.isRemovedAsEmpty, true)
  assert.equal(existsSync(folder), false)
  assert.equal(await store.summarize(studyId), undefined)
})

// Value: protects=a learner whose run could not be written reads why, and not that they did nothing; fails_when=the chat is told that no operation was performed although the first one could not be saved; no_claim=a disk that fails later, whose history is kept as partial
test('a run whose first operation could not be written says why nothing was kept', async (context) => {
  // Arrange: no entry fits.
  const { recorder, folder } = await startHistory(context, {
    journalLimitBytes: 10,
    maxEntries: 100,
  })

  // Act
  recorder.operationBegun({ index: 1, kind: 'click', title: 'Save' })
  await recorder.seal({}, 5_000)
  const told = projectChromeExtensionHistory({
    recorder,
    unavailable: undefined,
    historyUri: 'codebook://node-history/a_b',
  })

  // Assert
  assert.equal(existsSync(folder), false)
  assert.equal(told.history, 'unavailable')
  assert.equal(told.historyUri, undefined)
  assert.match(told.historyIssue?.message ?? '', /storage limit/)
})

// Value: protects=the result stays the last thing that happened, and what was recorded before the end is not lost to a late event; fails_when=an event told while the last pictures are written lands behind the result or ends the journal as broken; no_claim=an event told before the end that waits for the disk, which is written
test('what a run tells after its history began to close is left out, and the history stays whole', async (context) => {
  // Arrange
  const { store, recorder, studyId } = await startHistory(context)
  recorder.operationBegun({ index: 1, kind: 'click', title: 'Save' })
  recorder.frameObserver.frame({
    data: pngOf(720, 640, 'popup').toString('base64'),
    elapsedMs: recorder.frameObserver.elapsedMs(),
    kind: 'stream',
  })

  // Act: the seal has begun and still writes the picture.
  const sealing = recorder.seal({}, 5_000)
  recorder.operationEnded(1, 'done')
  recorder.pauseOpened(PAGE_PAUSE)
  recorder.captured(
    PAGE_PAUSE.pauseId,
    capturedStop({ stopIndex: 1, context: 'page' }),
  )
  recorder.pauseClosed(PAGE_PAUSE.pauseId, 'continue')
  recorder.operationBegun({ index: 2, kind: 'click', title: 'Close' })
  await sealing
  const history = await store.read(studyId)
  const summary = await store.summarize(studyId)

  // Assert
  assert.deepEqual(
    history.entries.map(({ type }) => type),
    ['operation', 'result', 'frame'],
  )
  assert.equal(recorder.appendFailure, undefined)
  assert.equal(
    summary?.captureMissing.some(
      ({ code }) => code === 'EXTENSION_HISTORY_APPEND_FAILED',
    ),
    false,
  )
})

// Value: protects=a learner reads after each operation whether it was done; fails_when=an end that belongs to no operation, or one told behind the result, breaks the history; no_claim=which failures a run tells
test('an end without its beginning and an end behind the result leave no trace', async (context) => {
  // Arrange
  const { store, recorder, studyId } = await startHistory(context)

  // Act
  recorder.operationEnded(1, 'failed')
  recorder.operationBegun({ index: 1, kind: 'click', title: 'Save' })
  recorder.resultObserved({
    kind: 'text',
    before: { value: 'a' },
    after: { value: 'b' },
    changed: true,
    observedAtMs: 900,
  })
  recorder.operationEnded(1, 'done')
  await recorder.seal({}, 5_000)
  const history = await store.read(studyId)

  // Assert
  assert.deepEqual(
    history.entries.map(({ type }) => type),
    ['operation', 'result'],
  )
  assert.equal(recorder.appendFailure, undefined)
})

// Value: protects=a saved replay never shows operations in an order that cannot have happened; fails_when=a journal with a gap, an end without its beginning, an operation behind the result or one that its surface cannot take is read as whole; no_claim=what the writer is told
test('a journal is read only when its operations begin and end one after another, before the result, on a surface that takes them', () => {
  // Arrange
  const begin = (index: number): ExtensionHistoryEntryInput => ({
    type: 'operation',
    index,
    kind: 'click',
    title: `Press ${index}`,
  })
  const end = (
    index: number,
    outcome: 'done' | 'failed' = 'done',
  ): ExtensionHistoryEntryInput => ({ type: 'operation-end', index, outcome })
  const result: ExtensionHistoryEntryInput = {
    type: 'result',
    outcome: 'changed',
  }
  const read = (...entries: ExtensionHistoryEntryInput[]): string =>
    readJournal(entries, popupHeader())

  // Act, Assert
  assert.equal(read(begin(1), end(1), begin(2), end(2), result), 'accepted')
  // An operation that did not end is told by its missing end.
  assert.equal(read(begin(1), result), 'accepted')
  // A failed one may be tried again while the run is still ready.
  assert.equal(
    read(begin(1), end(1, 'failed'), begin(1), end(1), begin(2)),
    'accepted',
  )
  assert.match(read(begin(2)), /not consecutive/)
  assert.match(read(begin(1), end(1), begin(1)), /not consecutive/)
  assert.match(read(begin(1), begin(2)), /inside another/)
  assert.match(read(end(1)), /not under way/)
  assert.match(read(begin(1), end(1), end(1)), /not under way/)
  assert.match(read(begin(1), end(2)), /not under way/)
  assert.match(read(result, begin(1)), /after its result/)
  assert.match(read(begin(1), result, end(1)), /after its result/)
  assert.match(
    read({ type: 'operation', index: 1, kind: 'reload', title: 'Load again' }),
    /its surface does not take/,
  )
  assert.match(
    read({ type: 'operation', index: 1, kind: 'toolbar', title: 'Press' }),
    /its surface does not take/,
  )
})

// Value: protects=an operation on a page that was loaded again never shows a picture of the earlier page; fails_when=an operation of a content script is read without the document it was sent to, or one of a popup names a document; no_claim=which document a run names
test('an operation names its document on a page with a content script and nowhere else', () => {
  // Arrange
  const page = {
    ...popupHeader(),
    surface: { kind: 'content-script' as const, path: 'page.html' },
  }
  const reload = {
    type: 'operation',
    index: 1,
    kind: 'reload',
    title: 'Load again',
  } as const

  // Act, Assert
  assert.equal(
    readJournal([{ ...reload, documentGeneration: 1 }], page),
    'accepted',
  )
  assert.match(readJournal([reload], page), /requires documentGeneration/)
  assert.match(
    readJournal([{ ...OPEN_POPUP_MENU, documentGeneration: 1 }], popupHeader()),
    /without a content-script surface/,
  )
})

// Value: protects=a replay that an earlier Codebook saved keeps the meaning it had; fails_when=an operation, its end or a sentence about a control is accepted in formats 1 to 6, whose readers would refuse the whole history; no_claim=the headers those versions wrote (chromeExtensionHistoryFormats.test.ts)
test('formats 1 to 6 hold no operation, no end of one and no sentence about a control', () => {
  // Arrange
  const base = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const server = extensionHistoryHeader(
    EXTENSION_WORKSPACE_KEY,
    extensionServerIdentity(),
  )
  const headers = ([1, 2, 3, 4, 5, 6] as const).map((formatVersion) => ({
    ...(formatVersion === 6 ? server : base),
    formatVersion,
  }))
  const noted: ExtensionHistoryEntryInput = {
    type: 'result',
    outcome: 'unavailable',
    valueNotes: ['Operation 1 (Save): the field shows 12.00.'],
  }

  // Act
  const read = headers.map((header) => ({
    format: header.formatVersion,
    operation: readJournal([OPEN_POPUP_MENU], header),
    end: readJournal(
      [{ type: 'operation-end', index: 1, outcome: 'done' }],
      header,
    ),
    note: readJournal([noted], header),
    result: readJournal([{ type: 'result', outcome: 'unavailable' }], header),
  }))

  // Assert
  const refusal =
    'Chrome extension history names an operation in a format that has none.'
  assert.deepEqual(
    read,
    [1, 2, 3, 4, 5, 6].map((format) => ({
      format,
      operation: refusal,
      end: refusal,
      note: refusal,
      result: 'accepted',
    })),
  )
})

// Value: protects=a replay says something of a server only when the run had one; fails_when=format 7 takes a stop in a server that its header does not name, or an end of such a server; no_claim=what a run with a server records (chromeExtensionServerHistory.test.ts)
test('a history of format 7 tells of a server only when its header names one', () => {
  // Arrange
  const withServer = {
    ...extensionHistoryHeader(
      EXTENSION_WORKSPACE_KEY,
      extensionServerIdentity(),
    ),
    formatVersion: 7,
  }
  const { apiServer: _apiServer, ...withoutServer } = withServer
  const serverEnd: ExtensionHistoryEntryInput = {
    type: 'result',
    outcome: 'unavailable',
    serverEnded: { exitCode: 1, signal: null },
  }

  // Act, Assert
  assert.equal(
    readJournal([serverEnd], parseExtensionHistoryHeader(withServer)),
    'accepted',
  )
  assert.throws(
    () => parseExtensionHistoryHeader(withoutServer),
    /a stop in a server that it does not name/,
  )
  assert.match(
    readJournal([serverEnd], popupHeader()),
    /in a history that has none/,
  )
})

// Value: protects=an explanation of a run without a pause can rest on what was done; fails_when=a step that cites an operation is refused, or one that cites something else as an operation is taken; no_claim=which events a chat is shown (listCitableEvents.test.ts)
test('a saved step cites an operation, and a citation of another entry as an operation is refused with what stands there', async (context) => {
  // Arrange
  const { store, recorder, studyId } = await startHistory(context)
  recorder.operationBegun({
    index: 1,
    kind: 'contextmenu',
    title: 'Open the menu',
  })
  recorder.operationEnded(1, 'done')
  recorder.resultObserved({
    kind: 'text',
    before: { value: 'a' },
    after: { value: 'b' },
    changed: true,
    observedAtMs: 900,
  })
  await recorder.seal({}, 5_000)
  const contentCiting = (reference: {
    type: 'operation' | 'result'
    sequence: number
  }) => ({
    question: 'What does the menu of an entry offer?',
    title: 'The menu of an entry',
    summary: 'A right click opens the menu that the page draws itself.',
    participants: [{ id: 'page', label: 'Popup' }],
    steps: [
      {
        id: 'open',
        from: 'page',
        to: 'page',
        label: 'Opens its own menu',
        explanation: 'The page answers the right click with a menu of its own.',
        evidence: 'observed' as const,
        reference,
      },
    ],
  })

  // Act
  const saved = await store.saveLearningMaterial(
    studyId,
    0,
    contentCiting({ type: 'operation', sequence: 1 }),
  )
  const summary = await store.summarize(studyId)

  // Assert
  assert.equal(saved.revision, 1)
  assert.equal(summary?.learningCoverage, 'saved')
  // An operation stands for no stop and not for the result, which is still listed.
  assert.deepEqual(summary?.learningMissing, [{ type: 'result', sequence: 3 }])
  await assert.rejects(
    store.saveLearningMaterial(
      studyId,
      1,
      contentCiting({ type: 'operation', sequence: 3 }),
    ),
    /sequence 3 is the result in the sealed history, but the step claims an operation\. Nearest valid sequences for an operation: 1\./,
  )
  await assert.rejects(
    store.saveLearningMaterial(
      studyId,
      1,
      contentCiting({ type: 'result', sequence: 1 }),
    ),
    /sequence 1 is operation 1 \(contextmenu, Open the menu\) in the sealed history, but the step claims the result/,
  )
})
