import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { captureStudy } from '../utils/captureStudy'

import { armedEntry } from './utils/entryRenderHarness'
import {
  hitOnLine,
  PAGES_SERVER_RETURN_LINE,
  pagesServerService,
} from './utils/pagesServerRunHarness'

/** The screenshot a Pages server stop's pause takes: after the image before the entry request. */
const SERVER_STOP_SCREENSHOT = 1
/** The hit of the Pages entry stop on its return line, before the page's own await. */
const PAGES_SERVER_HIT = hitOnLine(PAGES_SERVER_RETURN_LINE, {
  fixture: 'get-server-side-props-before-await',
})
/** The sentence a server stop's image reads when the server paused before the page had anything to draw. */
const NOT_DRAWN_SENTENCE =
  'The browser had not drawn the requested page yet: the server paused at this stop before the page had anything to draw. The stop keeps its source and values, and no image is taken or borrowed from another moment.'
/** The keys the strict phase entry of Codebook 0.2.166.0's recording context (c297ba357, recordingSchemas.ts) accepts; a context with any other key is refused there. */
const RELEASED_PHASE_KEYS = [
  'phase',
  'requestedMs',
  'pixelsMs',
  'hash',
  'snapshotId',
  'pauseVerifiedMs',
  'rendererConfirmedMs',
  'failedMs',
  'reason',
]

// Value: protects=/gstack-ship pass 3 of Cycle 0171 (Codex structured P2-3; the withdrawal of the pause time, 1105bf9e4): a server stop whose page had drawn nothing (a real run of the configured-run harness, its screenshot unanswered and its paint entries empty) journals its snapshot.committed entry with exactly the keys Codebook 0.2.166.0 journals (snapshotId), and the replay context built from that run's journal holds for the stop's phase exactly phase, requestedMs, snapshotId, failedMs and reason, each a key 0.2.166.0's strict phase entry accepts, so an older Codebook reads the context this build saves; fails_when=the writer journals the withdrawn pause time again (pausedWallMs or pausedMs beside snapshotId), or the builder writes a phase key 0.2.166.0 refuses; no_claim=a real Next server or Chrome (the stand-in page and server pause on command), the context's values (stopImageUnavailable.test.ts and withSavedImageReasons.test.ts), and stops of other kinds (a captured, failed or withheld image)
test('a server stop whose page had drawn nothing journals snapshot.committed and builds its replay context phase with only the keys Codebook 0.2.166.0 writes and accepts', async (context) => {
  // Arrange
  const run = await pagesServerService(context, {
    timedOutScreenshots: [SERVER_STOP_SCREENSHOT],
    pagePaints: [],
  })
  const { harness, service, receipt, state, library } = run
  run.holdMaintenance()
  harness.server!.setFrameName('getServerSideProps')
  harness.server!.setScope({ count: 3 })
  const record = service.record(receipt)
  await armedEntry(harness)
  harness.server!.hit(PAGES_SERVER_HIT)
  await waitUntil(() => state().state === 'paused-server', 'the entry pause')
  const stopId = harness.run.view().snapshots[0]!.id
  harness.setDocumentReadyState('complete')
  await service.continue(state().participants.server!.continueArguments!)
  await record.preparation
  await waitUntil(() => state().state === 'completed', 'the completed run')
  // The service releases a completed run on its next tick, and a capture that straddles the release is discarded: Stop joins it.
  await service.stop(receipt)
  const study = await captureStudy(service, record, library.workspaceKey)
  assert.ok(study, 'the run produced a study')
  const events = harness.run.view().events
  // Act
  const built = buildRecordingContext(study, events, 1, (text) => text)
  // Assert
  const committed = events.find(
    (event) =>
      event.type === 'snapshot.committed' &&
      Reflect.get(Object(event.detail), 'snapshotId') === stopId,
  )
  // Codebook 0.2.166.0 (c297ba357) journals the stop's id only.
  assert.deepEqual(Object.keys(Object(committed?.detail)), ['snapshotId'])
  const stopPhase = JSON.parse(
    JSON.stringify(built.phases.find((phase) => phase.snapshotId === stopId)),
  )
  // The released reader checks key names, never their order.
  assert.deepEqual(Object.keys(stopPhase).sort(), [
    'failedMs',
    'phase',
    'reason',
    'requestedMs',
    'snapshotId',
  ])
  assert.deepEqual(
    Object.keys(stopPhase).filter((key) => !RELEASED_PHASE_KEYS.includes(key)),
    [],
  )
  assert.equal(stopPhase.reason, NOT_DRAWN_SENTENCE)
})
