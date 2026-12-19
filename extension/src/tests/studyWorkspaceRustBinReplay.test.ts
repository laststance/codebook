import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { before, test } from 'node:test'

import type { NodeHistoryRepository } from '../nodeHistoryRepository'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'
import { NODE_RECORDED_SOURCE_TEXT } from '../utils/describeNodeRecordedSource'
import { startRustBinHistory } from '../utils/startRustBinHistory'
import { systemTrashName } from '../utils/systemTrashName'

import { workspaceHarness } from './studyWorkspaceHarness'
import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import { RUST_BIN_FIXTURE_SOURCE } from './utils/rustBinHarness'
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

const SOURCE_HASH = sha256(RUST_BIN_FIXTURE_SOURCE)
const TRASH = systemTrashName()

async function createSealedRustBinReplay(
  repository: NodeHistoryRepository,
  workspace: string,
  exitCode = 0,
) {
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const configuration: RustBinConfiguration = {
    version: 1,
    adapter: 'cargo-bin',
    book: { bookId: 'cli', revision: 1, nodeId: 'run-cli', anchorIndex: 0 },
    package: 'fallow-cli',
    bin: 'fallow',
    args: ['list', '--secret', 'never-on-disk'],
    cwd: '.',
    source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 3, column: 5 },
    inspections: [{ path: 'count', mode: 'value', required: true }],
    additionalStops: [
      {
        path: 'src/main.rs',
        hash: SOURCE_HASH,
        line: 8,
        column: 5,
        anchorIndex: 0,
        inspections: [{ path: 'total', mode: 'value', required: true }],
      },
    ],
  }
  const begun = await startRustBinHistory({
    repository,
    workspace,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 16, 2, 0, 0),
      question: 'How does fallow list run?',
      configuration,
      configurationHash: sha256(JSON.stringify(configuration)),
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)
  begun.recorder.sink.target(0, {
    packageName: 'fallow-cli',
    binName: 'fallow',
    cwd: '.',
    toolchain: { cargoVersion: 'cargo 1.100.0 (abc 2026-11-05)' },
    prettyPrintersLoaded: true,
  })
  begun.recorder.sink.output(10, 'stdout', 'total=42\n')
  begun.recorder.sink.stop(
    20,
    1,
    {
      stopIndex: 0,
      source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 3, column: 5 },
      frame: { name: 'fallow_cli::run_cli', line: 3, column: 5 },
      facts: [{ path: 'count', mode: 'value', display: '21', type: 'usize' }],
      unavailableFacts: [],
      capturedAtMs: 20,
    },
    {
      version: 1,
      frames: [
        {
          name: 'fallow_cli::run_cli',
          line: 3,
          column: 5,
          source: {
            name: 'src/main.rs',
            text: RUST_BIN_FIXTURE_SOURCE,
            hash: SOURCE_HASH,
            line: 3,
          },
          scopes: [{ name: 'Locals', variables: [0] }],
        },
      ],
      variables: [{ name: 'count', value: '21', type: 'usize', children: [] }],
      limitations: ['Values were recorded for the stopped function only.'],
    },
  )
  begun.recorder.sink.stop(
    30,
    2,
    {
      stopIndex: 1,
      source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 8, column: 5 },
      frame: { name: 'fallow::main', line: 8, column: 5 },
      facts: [{ path: 'total', mode: 'value', display: '42', type: 'usize' }],
      unavailableFacts: [],
      capturedAtMs: 30,
    },
    {
      version: 1,
      frames: [
        {
          name: 'fallow::main',
          line: 8,
          column: 5,
          source: {
            name: 'src/main.rs',
            text: RUST_BIN_FIXTURE_SOURCE,
            hash: SOURCE_HASH,
            line: 8,
          },
          scopes: [{ name: 'Locals', variables: [0] }],
        },
      ],
      variables: [{ name: 'total', value: '42', type: 'usize', children: [] }],
      limitations: ['Values were recorded for the stopped function only.'],
    },
  )
  begun.recorder.sink.end(40, {
    kind: 'exited',
    exitCode,
    stopsReached: [0, 1],
    stopsNotReached: [],
  })
  await begun.recorder.seal(undefined, 10_000)
  const { entries } = await repository.rustBinHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')
  const output = entries.find((entry) => entry.type === 'output')!
  const end = entries.find((entry) => entry.type === 'end')!
  await repository.rustBinHistories.saveLearningMaterial(
    studyId,
    0,
    scriptMaterialCiting([
      { type: 'stop', sequence: stops[0]!.sequence, sourceHash: SOURCE_HASH },
      { type: 'stop', sequence: stops[1]!.sequence, sourceHash: SOURCE_HASH },
      { type: 'end', sequence: end.sequence },
    ]),
  )
  return { studyId, stops, output, end }
}

test('Saved studies lists a Rust binary replay and opening it synchronizes recorded source, debugger, output, and 4A unrecorded intervals offline', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId, output, end } = await createSealedRustBinReplay(
      repository,
      harness.directory,
      2,
    )

    // Act: list in Learning Library
    await harness.reader.action('retry')
    const catalogView = harness.reader.inspect().view
    const row = catalogView?.studies.find((entry) => entry.id === studyId)
    const listed = catalogView?.nodeRustBinHistoryCatalog?.find(
      (summary) => summary.studyId === studyId,
    )

    // Assert: listed as Rust binary replay with exit code 2
    assert.equal(row?.profile, 'rust-bin')
    assert.equal(row?.format, 'node-test-history')
    assert.equal(listed?.binName, 'fallow')
    assert.equal(listed?.argCount, 3)
    assert.match(
      row?.outcome ?? '',
      /Rust binary replay · fallow → exit code 2 · 2 of 2 stops · Saved/,
    )

    // Act: open offline replay
    await openServerReplay(harness, studyId)
    const stopView = lastView(harness)
    const stopPresentation = harness.historicalDebugPresentations.at(-1)

    // Assert: stop 1 synchronized across source, native debugger, and Application pane
    assert.equal(stopView?.nodeReplayProfile, 'rust-bin')
    assert.equal(stopView?.nodeHistorySection?.position, 'Stop 1 · 0.02 s')
    assert.equal(
      stopView?.nodeHistorySection?.status,
      'Exited with code 2 · capture complete · 2 of 2 stops explained',
    )
    assert.equal(
      harness.documentTextOf(slotUri(harness)),
      RUST_BIN_FIXTURE_SOURCE,
    )
    assert.equal(
      stopPresentation?.label,
      'Recorded Rust binary stop 1 · src/main.rs:3',
    )
    assert.deepEqual(
      stopPresentation?.snapshot?.variables.map(
        (variable) => `${variable.name} = ${variable.value}`,
      ),
      ['count = 21'],
    )

    // Act: step to output event (unrecorded interval 4A)
    await selectEvent(harness, studyId, output.sequence)
    assert.equal(
      harness.documentTextOf(slotUri(harness)),
      NODE_RECORDED_SOURCE_TEXT.rustBinPlaceholder,
    )

    // Act: step to end event
    await selectEvent(harness, studyId, end.sequence)
    const endApp = shownApplicationView(harness)
    assert.equal(endApp?.response?.state, 'Exited with code 2')
    assert.equal(
      harness.documentTextOf(slotUri(harness)),
      NODE_RECORDED_SOURCE_TEXT.rustBinPlaceholder,
    )
  } finally {
    await harness.close()
  }
})

test('opening and navigating a Rust binary replay calls no run factory, opens no terminal, restores saved playhead after reload, and can be deleted from Saved studies', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId, stops, end } = await createSealedRustBinReplay(
      repository,
      harness.directory,
      0,
    )
    let factoryCalls = 0
    harness.service.environment.createRustBinRun = async () => {
      factoryCalls++
      throw new Error('a replay must not create a Rust binary run')
    }
    const terminalsBefore = harness.createdTerminals.length
    await harness.reader.action('retry')

    // Act: open replay, move to stop 2, close reader (simulate window reload)
    await openServerReplay(harness, studyId)
    await moveTo(
      harness,
      studyId,
      { direction: 'next', unit: 'stop' },
      stops[1]!.sequence,
    )
    assert.equal(factoryCalls, 0)
    assert.equal(harness.createdTerminals.length, terminalsBefore)
    assert.equal(harness.service.records.size, 0)
    await harness.reader.close()
    const presentedBeforeReload = harness.historicalDebugPresentations.length

    // Act: fresh reader lists catalog without auto-reopening, then reopens at saved stop 2
    const fresh = harness.createReader()
    try {
      await fresh.attach(harness.service)
      await fresh.action('retry')
      const afterFirstRefresh = fresh.inspect().view
      const presentedBeforeReopen = harness.historicalDebugPresentations.length
      await fresh.openLearningReplay(studyId)
      await waitUntil(
        () =>
          fresh.inspect().view?.nodeHistoryPosition?.sequence ===
            stops[1]!.sequence &&
          !fresh.inspect().view?.nodeHistoryPosition?.pending &&
          !fresh.inspect().view?.loading,
        'the reopened Rust binary replay lands on the saved stop 2',
        READER_RESULT_BOUND_MS,
      )
      const presented = harness.historicalDebugPresentations
        .slice(presentedBeforeReopen)
        .at(-1)

      // Assert
      assert.deepEqual(
        afterFirstRefresh?.nodeRustBinHistoryCatalog?.map(
          (summary) => summary.studyId,
        ),
        [studyId],
      )
      assert.equal(afterFirstRefresh?.nodeHistory, undefined)
      assert.equal(presentedBeforeReopen, presentedBeforeReload)
      assert.equal(fresh.inspect().view?.nodeReplayProfile, 'rust-bin')
      assert.equal(
        presented?.label,
        'Recorded Rust binary stop 2 · src/main.rs:8',
      )
      assert.deepEqual(
        presented?.snapshot?.variables.map(
          (variable) => `${variable.name} = ${variable.value}`,
        ),
        ['total = 42'],
      )
      assert.equal(end.type, 'end')

      // Act: delete the currently open Rust binary replay from Saved studies
      harness.answerWarningDialogs(async ([confirm]) => confirm)
      await fresh['receive'](
        {
          type: 'delete-study',
          revision: fresh.inspect().view!.revision,
          studyId,
          profile: 'rust-bin',
        },
        'context',
      )
      const afterDelete = fresh.inspect().view!
      assert.equal(harness.warningDialogs.length, 1)
      assert.equal(
        harness.warningDialogs[0]?.title,
        `Move this saved study to the ${TRASH}?`,
      )
      const dialogOptions = harness.warningDialogs[0]?.options
      assert.equal(
        typeof dialogOptions === 'object' &&
          dialogOptions !== null &&
          'detail' in dialogOptions &&
          typeof dialogOptions.detail === 'string' &&
          dialogOptions.detail.includes('stops and output'),
        true,
      )
      assert.deepEqual(structuredClone(afterDelete.studyRemoval), {
        status: 'moved',
        studyId,
        profile: 'rust-bin',
        text: `Rust binary replay moved to the ${TRASH}. The library now holds 0 of 64 saved studies.`,
      })
      assert.equal(afterDelete.nodeHistory, undefined)
      assert.equal(harness.trashMoves.length, 1)
      assert.equal(
        afterDelete.studies.some((entry) => entry.id === studyId),
        false,
      )
    } finally {
      await fresh.retire(harness.service)
      await fresh.dispose()
    }
  } finally {
    await harness.close()
  }
})

test('seeking into an unrecorded interval that resolves to the already-selected Rust binary stop still republishes the confirmed playhead position', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const repository = repositoryOf(harness)
    const { studyId, stops } = await createSealedRustBinReplay(
      repository,
      harness.directory,
      0,
    )
    await harness.reader.action('retry')
    await openServerReplay(harness, studyId)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence ===
          stops[0]!.sequence &&
        !lastView(harness)?.nodeHistoryPosition?.pending &&
        !lastView(harness)?.nodeHistoryPlayback?.loading &&
        !lastView(harness)?.loading,
      'the Rust binary replay settles on stop 1',
      READER_RESULT_BOUND_MS,
    )
    // Wait for any trailing post-open publish to flush so lastPublished matches stop 1.
    await harness.reader.action('retry')
    assert.equal(
      lastView(harness)?.nodeHistoryPosition?.sequence,
      stops[0]!.sequence,
    )
    assert.equal(lastView(harness)?.nodeHistoryPlayback?.positionMs, 20)
    const publishedBeforeSeek = harness.postedMessages().length
    const panelMessagesBeforeSeek = harness.playbackPanelMessages.length

    // Act: seek from the transport panel into the unrecorded gap between stop 1 (20 ms) and stop 2 (30 ms), which resolves back to stop 1
    await harness.receivePlaybackPanelHandled({
      type: 'node-history-playback',
      revision: lastView(harness)!.revision,
      studyId,
      action: 'seek',
      positionMs: 25,
    })
    await waitUntil(
      () =>
        harness.postedMessages().length > publishedBeforeSeek &&
        harness.playbackPanelMessages.length > panelMessagesBeforeSeek,
      'seek resolving to the already-selected stop republishes to both the summary and transport panel so the slider snaps back',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    const latest = harness.postedMessages().at(-1)
    assert.equal(latest?.nodeHistoryPosition?.sequence, stops[0]!.sequence)
    assert.equal(latest?.nodeHistoryPlayback?.positionMs, 20)
    assert.equal(latest?.errors.length, 0)
    assert.equal(latest?.nodeHistoryRefusal, undefined)
    const latestPanel = harness.playbackPanelMessages.at(-1)
    assert.equal(latestPanel?.nodeHistoryPosition?.sequence, stops[0]!.sequence)
    assert.equal(latestPanel?.nodeHistoryPlayback?.positionMs, 20)
  } finally {
    await harness.close()
  }
})
