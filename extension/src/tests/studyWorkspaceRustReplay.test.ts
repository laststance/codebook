import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import type { NodeHistoryRepository } from '../nodeHistoryRepository'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { NODE_RECORDED_SOURCE_TEXT } from '../utils/describeNodeRecordedSource'
import { systemTrashName } from '../utils/systemTrashName'

import { readerSeams, workspaceHarness } from './studyWorkspaceHarness'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import {
  RUST_PASSED_VERDICT,
  RUST_SOURCE_TEXT,
  runRustTestHistory,
  rustTestMaterialCiting,
  type RustRunScript,
} from './utils/rustTestHistoryFixture'
import {
  moveTo,
  openServerReplay,
  repositoryOf,
  selectEvent,
  slotUri,
} from './utils/serverWorkspaceHarness'
import { shownApplicationView } from './utils/shownTestOutput'
import { lastView } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

const TRASH = systemTrashName()

/** The run of the crate test that paused at both declared stops (lines 4 and 6) and passed: output at 0.01 s, stop 1 at 0.02 s, stop 2 at 0.03 s, end at 0.04 s. */
const TWO_STOPS_PASSED: RustRunScript = {
  output: ['running 1 test\n'],
  stops: [{ index: 0 }, { index: 1 }],
  end: {
    kind: 'exited',
    verdict: RUST_PASSED_VERDICT,
    stopsReached: [0, 1],
    stopsNotReached: [],
  },
}

/**
 * Reads the journal sequences of a saved Rust test history by entry type, so a test moves to the moments it checks.
 * @param repository - The workspace's history repository.
 * @param studyId - The history's study id.
 * @returns The sequences of the stop, output and end entries, in journal order.
 */
async function sequencesOf(repository: NodeHistoryRepository, studyId: string) {
  const { entries } = await repository.rustTestHistories.read(studyId)
  const of = (type: 'stop' | 'output' | 'end') =>
    entries
      .filter((entry) => entry.type === type)
      .map((entry) => entry.sequence)
  return { stops: of('stop'), output: of('output'), end: of('end')[0]! }
}

// protects=Saved studies lists a saved Rust test replay as one, with its title, test, result, stops and status; fails_when=the row is missing, reads as a script or test replay, or names another result; no_claim=the list's drawing in the pane
test('Saved studies lists a saved Rust test replay with its title, test, result, stops and status', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId } = await runRustTestHistory(
      context,
      TWO_STOPS_PASSED,
      repository,
    )
    const sequences = await sequencesOf(repository, studyId)
    await repository.rustTestHistories.saveLearningMaterial(
      studyId,
      0,
      rustTestMaterialCiting([
        {
          type: 'stop',
          sequence: sequences.stops[0]!,
          sourceHash: sha256(RUST_SOURCE_TEXT),
        },
        {
          type: 'stop',
          sequence: sequences.stops[1]!,
          sourceHash: sha256(RUST_SOURCE_TEXT),
        },
        { type: 'end', sequence: sequences.end },
      ]),
    )

    // Act
    await harness.reader.action('retry')
    const view = harness.reader.inspect().view
    const row = view?.studies.find((entry) => entry.id === studyId)
    const listed = view?.nodeRustTestHistoryCatalog?.find(
      (summary) => summary.studyId === studyId,
    )

    // Assert
    assert.equal(row?.profile, 'rust-test')
    assert.equal(row?.format, 'node-test-history')
    assert.equal(listed?.testName, 'tests::closest_match_finds_typo')
    assert.equal(
      row?.outcome,
      'Finding the closest match · Rust test replay · tests::closest_match_finds_typo → Test passed · 2 of 2 stops · Saved',
    )
  } finally {
    await harness.close()
  }
})

// protects=Open replay of a saved Rust test replay lands on its first stop with the recorded .rs text in the slot, the recorded stack and values in the replay debugger and the thread named as a Rust test stop, worded as a Rust test replay; fails_when=the replay does not open, opens elsewhere, shows another profile's words, or the slot and debugger lack the recorded source, frames or values; no_claim=the native editor's drawing of the slot or Run and Debug
test('Open replay of a saved Rust test replay lands on its first stop with the recorded source, stack, values and a Rust test thread', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await runRustTestHistory(
      context,
      TWO_STOPS_PASSED,
      repositoryOf(harness),
    )

    // Act
    await openServerReplay(harness, studyId)
    const view = lastView(harness)
    const presented = harness.historicalDebugPresentations.at(-1)

    // Assert
    assert.equal(view?.nodeReplayProfile, 'rust-test')
    assert.equal(view?.nodeHistorySection?.position, 'Stop 1 · 0.02 s')
    assert.equal(
      view?.nodeHistorySection?.status,
      'Test passed · exit code 0 · capture complete · 0 of 2 stops explained',
    )
    assert.equal(harness.documentTextOf(slotUri(harness)), RUST_SOURCE_TEXT)
    assert.equal(
      presented?.label,
      'Recorded Rust test stop 1 · src/levenshtein.rs:4',
    )
    assert.deepEqual(
      presented?.snapshot?.frames.map((frame) => frame.name),
      [
        'levenshtein::closest_match',
        'levenshtein::tests::closest_match_finds_typo',
      ],
    )
    assert.deepEqual(
      presented?.snapshot?.variables.map(
        (variable) => `${variable.name} = ${variable.value}`,
      ),
      [
        'word = "dta"',
        'candidates = size=2',
        'best = None',
        '[0] = "data"',
        '[1] = "meta"',
      ],
    )
    assert.deepEqual(presented?.snapshot?.limitations, [
      'Values were recorded for the stopped function only.',
    ])
    assert.deepEqual(presented?.inspections, [
      { path: 'word', mode: 'value', display: '"dta"' },
    ])
  } finally {
    await harness.close()
  }
})

// protects=Next stop moves the source line, the debugger snapshot and the recorded output of a Rust test replay together to the second stop; fails_when=one surface stays on the first stop or the output shows lines recorded after the moment; no_claim=the motion of the slot's highlight
test('Next stop moves the source line, the debugger snapshot and the output of a Rust test replay together', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId } = await runRustTestHistory(
      context,
      TWO_STOPS_PASSED,
      repository,
    )
    const sequences = await sequencesOf(repository, studyId)
    await openServerReplay(harness, studyId)
    const atFirst = shownApplicationView(harness)

    // Act
    await moveTo(
      harness,
      studyId,
      { direction: 'next', unit: 'stop' },
      sequences.stops[1]!,
    )
    const presented = harness.historicalDebugPresentations.at(-1)
    const atSecond = shownApplicationView(harness)

    // Assert
    assert.equal(
      lastView(harness)?.nodeHistorySection?.position,
      'Stop 2 · 0.03 s',
    )
    assert.equal(
      presented?.label,
      'Recorded Rust test stop 2 · src/levenshtein.rs:6',
    )
    assert.equal(presented?.snapshot?.frames[0]?.line, 6)
    assert.equal(presented?.snapshot?.frames[0]?.source?.line, 6)
    assert.equal(atFirst?.time, 'Recorded Rust test output · 0.02 s')
    assert.equal(atSecond?.time, 'Recorded Rust test output · 0.03 s')
    assert.deepEqual(
      atSecond?.lines.map((line) => line.text),
      ['running 1 test'],
    )
  } finally {
    await harness.close()
  }
})

// protects=an output moment of a Rust test replay shows the Rust test placeholder in the source slot and the not-recorded thread, never a stop's line or values; fails_when=the slot keeps a stop's source, the debugger keeps a stop's frames, or the placeholder names another journal; no_claim=the placeholder document's highlighting
test('an output moment of a Rust test replay shows the Rust test placeholder and the not-recorded thread', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId } = await runRustTestHistory(
      context,
      TWO_STOPS_PASSED,
      repository,
    )
    const sequences = await sequencesOf(repository, studyId)
    await openServerReplay(harness, studyId)

    // Act
    await selectEvent(harness, studyId, sequences.output[0]!)
    const section = lastView(harness)?.nodeHistorySection

    // Assert
    assert.equal(section?.position, 'Output · 0.01 s')
    assert.equal(
      section?.notRecorded,
      'Source and debugger not recorded at this moment.',
    )
    assert.equal(
      harness.documentTextOf(slotUri(harness)),
      '// Recorded source · Not recorded at this moment\n// The Rust test journal holds no source state for this moment.\n',
    )
    assert.equal(
      harness.historicalDebugInvalidationLabels().at(-1),
      'Not recorded at this moment',
    )
  } finally {
    await harness.close()
  }
})

// protects=the Application pane of a Rust test replay has no request region, names the test, says the test had not ended before the end moment and shows libtest's verdict only once the playhead reaches the end; fails_when=the verdict shows before the end, a request region appears, or the pane is worded for a script or server; no_claim=the pane's layout
test('the Application pane of a Rust test replay shows the verdict only once the playhead reaches the end', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId } = await runRustTestHistory(
      context,
      TWO_STOPS_PASSED,
      repository,
    )
    const sequences = await sequencesOf(repository, studyId)
    await openServerReplay(harness, studyId)
    const atStop = shownApplicationView(harness)

    // Act
    await selectEvent(harness, studyId, sequences.end)
    const atEnd = shownApplicationView(harness)

    // Assert
    assert.equal(atStop?.profile, 'rust-test')
    assert.equal(
      atStop?.name,
      'Rust test replay · tests::closest_match_finds_typo',
    )
    assert.equal(atStop?.request, undefined)
    assert.equal(
      atStop?.response?.state,
      'The test had not ended at this moment.',
    )
    assert.equal(atEnd?.response?.state, 'Test passed · exit code 0')
    assert.equal(
      atEnd?.response?.note,
      'libtest counted 1 passed, 0 failed, 0 ignored.',
    )
    assert.equal(atEnd?.region, 'Recorded Rust test output up to 0.04 s')
    assert.equal(
      lastView(harness)?.nodeHistorySection?.position,
      'Test passed · exit code 0 · 0.04 s',
    )
  } finally {
    await harness.close()
  }
})

// protects=the Application pane of a Rust test replay shows a standard-error line the test printed that reads exactly like a Node inspector notice (`Debugger attached.`) as one of the test's own lines, with no muted inspector count; fails_when=the replay folds that line into "Node inspector line not shown" as a Node replay folds the inspector's own notices, so the learner loses a line the test printed; no_claim=the live run's output terminal and the chat's output tail
test('a Rust test replay shows a standard-error line that reads like a Node inspector notice as the test output it is', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId } = await runRustTestHistory(
      context,
      {
        ...TWO_STOPS_PASSED,
        output: [
          'running 1 test\n',
          { channel: 'stderr', text: 'Debugger attached.\n' },
        ],
      },
      repository,
    )
    const sequences = await sequencesOf(repository, studyId)
    await openServerReplay(harness, studyId)

    // Act
    await selectEvent(harness, studyId, sequences.end)
    const atEnd = shownApplicationView(harness)

    // Assert
    assert.deepEqual(
      atEnd?.lines.map(({ channel, text }) => ({ channel, text })),
      [
        { channel: 'stdout', text: 'running 1 test' },
        { channel: 'stderr', text: 'Debugger attached.' },
      ],
    )
    assert.equal(atEnd?.inspector, undefined)
  } finally {
    await harness.close()
  }
})

// protects=a Rust test replay of a run Codebook stopped at its first stop opens, names why it is partial, and at its end says the test was stopped with the stop it never reached; fails_when=the partial replay does not open, reads complete, or hides the unreached stop; no_claim=the wording of the seal's reasons beyond naming them
test('a Rust test replay of a stopped run opens partial and names the stop it never reached', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId } = await runRustTestHistory(
      context,
      {
        declaredStops: 2,
        output: ['running 1 test\n'],
        stops: [{ index: 0 }],
      },
      repository,
    )
    const sequences = await sequencesOf(repository, studyId)

    // Act
    await openServerReplay(harness, studyId)
    await selectEvent(harness, studyId, sequences.end)
    const view = lastView(harness)

    // Assert
    assert.equal(view?.nodeHistory?.status, 'partial')
    assert.match(
      view?.nodeHistorySection?.captureReason ?? '',
      /^Capture partial: /,
    )
    assert.equal(
      shownApplicationView(harness)?.response?.state,
      'Stopped by Codebook before the test ended',
    )
    assert.equal(
      shownApplicationView(harness)?.response?.note,
      'Stops not reached: 2.',
    )
  } finally {
    await harness.close()
  }
})

// protects=a Rust test stop whose Locals scope was not listed opens with that fixed sentence on the scope the debugger shows, and its replay is partial; fails_when=the sentence is dropped, an empty Locals reads as recorded, or the replay reads complete; no_claim=the native Variables view's drawing of the scope
test('a Rust test stop whose Locals were not listed shows the stored sentence in the debugger', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await runRustTestHistory(
      context,
      {
        output: ['running 1 test\n'],
        stops: [{ index: 0, snapshot: 'locals-not-listed' }, { index: 1 }],
        end: TWO_STOPS_PASSED.end,
      },
      repositoryOf(harness),
    )

    // Act
    await openServerReplay(harness, studyId)
    const presented = harness.historicalDebugPresentations.at(-1)

    // Assert
    assert.equal(lastView(harness)?.nodeHistory?.status, 'partial')
    assert.deepEqual(presented?.snapshot?.frames[0]?.scopes, [
      {
        name: 'Locals',
        variables: [],
        unavailable: 'The locals of this function were not listed in time.',
      },
    ])
  } finally {
    await harness.close()
  }
})

// protects=opening and moving through a Rust test replay reads the history only: it calls no Rust run factory, starts no run and opens no output terminal; fails_when=the replay reaches the run factory or a terminal; no_claim=the run's own launch path
test('opening and moving through a Rust test replay calls no run factory and opens no terminal', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId } = await runRustTestHistory(
      context,
      TWO_STOPS_PASSED,
      repository,
    )
    const sequences = await sequencesOf(repository, studyId)
    let factoryCalls = 0
    harness.service.environment.createRustTestRun = async () => {
      factoryCalls++
      throw new Error('a replay must not create a Rust test run')
    }
    const terminalsBefore = harness.createdTerminals.length

    // Act
    await openServerReplay(harness, studyId)
    await selectEvent(harness, studyId, sequences.end)

    // Assert
    assert.equal(factoryCalls, 0)
    assert.equal(harness.createdTerminals.length, terminalsBefore)
    assert.equal(harness.service.records.size, 0)
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// protects=a Rust test replay can be deleted from Saved studies and reports the move in Rust test words; fails_when=the old refusal stays, nothing moves to the Trash, or the replay stays listed; no_claim=the delete button's drawing
test('a Rust test replay can be deleted from Saved studies and reports the move in Rust test words', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await runRustTestHistory(
      context,
      TWO_STOPS_PASSED,
      repositoryOf(harness),
    )
    await harness.reader.action('retry')
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await readerSeams(harness).receive(
      {
        type: 'delete-study',
        revision: harness.reader.inspect().view!.revision,
        studyId,
        profile: 'rust-test',
      },
      'context',
    )

    // Assert
    const view = harness.reader.inspect().view!
    assert.equal(harness.warningDialogs.length, 1)
    const dialogOptions = harness.warningDialogs[0]?.options
    assert.equal(
      typeof dialogOptions === 'object' &&
        dialogOptions !== null &&
        'detail' in dialogOptions &&
        typeof dialogOptions.detail === 'string' &&
        dialogOptions.detail.includes('stops and output'),
      true,
    )
    assert.deepEqual(structuredClone(view.studyRemoval), {
      status: 'moved',
      studyId,
      profile: 'rust-test',
      text: `Rust test replay moved to the ${TRASH}. The library now holds 0 of 64 saved studies.`,
    })
    assert.equal(harness.trashMoves.length, 1)
    assert.equal(
      view.studies.some((entry) => entry.id === studyId),
      false,
    )
  } finally {
    await harness.close()
  }
})

// protects=after a window reload no Rust test replay reopens by itself, also once the fresh reader's first refresh listed its catalog, and reopening it lands on the saved stop with its recorded source and a debugger presentation of its own; fails_when=the fresh reader selects a replay by itself on its first refresh or listing, presents to the debugger before the reopen, the reopen lands on the first stop, or the reopen presents nothing to the debugger (the closed reader's last presentation does not count); no_claim=VS Code's own restore of the views
test('after a reload no Rust test replay reopens by itself, and its reopen lands on the saved stop with its source and debugger', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId } = await runRustTestHistory(
      context,
      TWO_STOPS_PASSED,
      repository,
    )
    const sequences = await sequencesOf(repository, studyId)
    await openServerReplay(harness, studyId)
    await moveTo(
      harness,
      studyId,
      { direction: 'next', unit: 'stop' },
      sequences.stops[1]!,
    )
    await harness.reader.close()
    // Both readers push to one presentation list: only entries after this mark are the fresh reader's.
    const presentedBeforeReload = harness.historicalDebugPresentations.length

    // Act
    const fresh = harness.createReader()
    await fresh.attach(harness.service)
    // Retry runs the refresh that lists the catalog, where a reader that reopened the last replay by itself would select it.
    await fresh.action('retry')
    const afterFirstRefresh = fresh.inspect().view
    const presentedBeforeReopen = harness.historicalDebugPresentations.length
    await fresh.openLearningReplay(studyId)
    await waitUntil(
      () =>
        fresh.inspect().view?.nodeHistoryPosition?.sequence ===
          sequences.stops[1] &&
        !fresh.inspect().view?.nodeHistoryPosition?.pending &&
        !fresh.inspect().view?.loading,
      'the reopen lands on the saved stop',
      READER_RESULT_BOUND_MS,
    )
    const presented = harness.historicalDebugPresentations
      .slice(presentedBeforeReopen)
      .at(-1)

    // Assert
    assert.deepEqual(
      afterFirstRefresh?.nodeRustTestHistoryCatalog?.map(
        (summary) => summary.studyId,
      ),
      [studyId],
    )
    assert.equal(afterFirstRefresh?.nodeHistory, undefined)
    assert.equal(
      presentedBeforeReopen,
      presentedBeforeReload,
      'the fresh reader presented to the debugger before the reopen',
    )
    assert.equal(fresh.inspect().view?.nodeReplayProfile, 'rust-test')
    assert.equal(
      presented?.label,
      'Recorded Rust test stop 2 · src/levenshtein.rs:6',
    )
    assert.equal(presented?.snapshot?.frames[0]?.source?.text, RUST_SOURCE_TEXT)
    assert.equal(
      harness.documentTextOf(presented?.sourceDocument?.uri ?? ''),
      RUST_SOURCE_TEXT,
    )
    await fresh.close()
  } finally {
    await harness.close()
  }
})

// protects=the Rust test replay's recorded-source placeholder is a pair of line comments naming the Rust test journal, so a `.rs` slot reads it as comments; fails_when=the placeholder names another journal or stops being comments; no_claim=rust-analyzer's own reading of the slot
test('the recorded-source placeholder of a Rust test replay is line comments naming the Rust test journal', () => {
  // Arrange, Act
  const placeholder = NODE_RECORDED_SOURCE_TEXT.rustTestPlaceholder

  // Assert
  assert.equal(
    placeholder,
    '// Recorded source · Not recorded at this moment\n// The Rust test journal holds no source state for this moment.\n',
  )
})
