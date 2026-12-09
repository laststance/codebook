import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import type { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyRecord, StudyService } from '../service'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { captureStudy } from '../utils/captureStudy'
import { maskLearnerSecretText } from '../utils/maskLearnerSecretText'

import { createCrossRuntimeStudy } from './utils/createCrossRuntimeStudy'
import { armedEntry } from './utils/entryRenderHarness'
import {
  hitOnLine,
  PAGES_SERVER_RETURN_LINE,
  pagesServerService,
  type PagesServerRunOptions,
} from './utils/pagesServerRunHarness'

/** The screenshot a Pages server stop's pause takes: after the image before the entry request. */
const SERVER_STOP_SCREENSHOT = 1
/** The hit of the Pages entry stop on its return line, before the page's own await. */
const PAGES_SERVER_HIT = hitOnLine(PAGES_SERVER_RETURN_LINE, {
  fixture: 'get-server-side-props-before-await',
})
/** The sentence a server stop's image reads when the page drew no image within 3 s. */
const SERVER_UNAVAILABLE_SENTENCE =
  'The page drew no image while the server was paused at this stop within 3 s; the stop keeps its source and values, and the run goes on and ends partial.'
/** The page leaves the server stop's screenshot unanswered and refuses the paint read, so the stop's image reads failed with {@link SERVER_UNAVAILABLE_SENTENCE}. */
const IMAGE_TIMED_OUT: PagesServerRunOptions = {
  timedOutScreenshots: [SERVER_STOP_SCREENSHOT],
  pagePaints: 'refused',
}
/** The operation after the entry load in which the learner types a secret into the page. */
const PASSWORD: RepositoryOperation = {
  kind: 'text',
  title: 'Password',
  selector: '#password',
  secret: 'ask-learner',
}

/**
 * Saves a checkpoint of the run as the editor does at each stop and at the result: captures the study, begins its history revision, saves the study in the library, reports it saved and saves the run's replay context.
 * @param service - The service hosting the run.
 * @param record - The run's record.
 * @param library - The library the study is saved in.
 * @returns The study saved at this checkpoint.
 * @example const study = await saveCheckpoint(service, record, library)
 */
async function saveCheckpoint(
  service: StudyService,
  record: StudyRecord,
  library: LearningLibrary,
): Promise<RetainedStudy> {
  const study = await captureStudy(service, record, library.workspaceKey)
  assert.ok(study, 'the run produced a study')
  const revision = service.beginHistory(record, study.materialSignature)
  assert.ok(revision, 'the checkpoint began a history revision')
  await library.saveStudy(study)
  service.reportHistory(record, study.materialSignature, revision, 'saved')
  await service.saveRecordingContext(record, study, revision)
  return study
}

/**
 * Runs the entry load's Pages server stop in a recorded service, saves a checkpoint at the pause, continues it, has the learner type `secret` in the next operation and saves the result's checkpoint; the editor saves the same two checkpoints.
 * @param context - The test.
 * @param secret - What the learner types after the first checkpoint.
 * @param image - `timed out`: the page draws no image within 3 s and the paint read is refused, so the stop's image reads failed with the server sentence and the stop keeps its pause time; `captured`: the stop's image arrives.
 * @returns The second context save's receipt, the stop's phase in the first saved context, and `readStored`, which reads the stop's phase and the history revision of the context stored at the end.
 * @example const saved = await serverStopSavedAroundSecret(context, 'committed', 'timed out')
 */
async function serverStopSavedAroundSecret(
  context: TestContext,
  secret: string,
  image: 'timed out' | 'captured',
) {
  const run = await pagesServerService(
    context,
    {
      ...(image === 'timed out' ? IMAGE_TIMED_OUT : {}),
      operations: {
        operations: [PASSWORD],
        stopOperations: [0],
        stopParticipants: ['server'],
        controls: { '#password': { tagName: 'input', type: 'password' } },
      },
    },
    { recorded: true },
  )
  const { harness, service, receipt, state, library, recordings } = run
  assert.ok(recordings)
  run.holdMaintenance()
  harness.server!.setFrameName('getServerSideProps')
  harness.server!.setScope({ count: 3 })
  const record = service.record(receipt)
  await armedEntry(harness)
  harness.server!.hit(PAGES_SERVER_HIT)
  await waitUntil(() => state().state === 'paused-server', 'the entry pause')
  const stopId = harness.run.view().snapshots[0]!.id
  const firstStudy = await saveCheckpoint(service, record, library)
  assert.equal(record.recordingReceipt?.status, 'saved')
  const firstPhase = (
    await recordings.readContext(firstStudy.id)
  ).context.phases.find((phase) => phase.snapshotId === stopId)
  harness.setDocumentReadyState('complete')
  await service.continue(state().participants.server!.continueArguments!)
  // The run takes the next operation once the entry load ended its preparation.
  await record.preparation
  service.action(
    { ...receipt, key: 'password', action: 'repository-operation' },
    { learnerSecret: secret },
  )
  await waitUntil(() => state().state === 'completed', 'the completed run')
  await saveCheckpoint(service, record, library)
  return {
    secondReceipt: record.recordingReceipt,
    firstPhase,
    /** Reads the context stored at the end, as a reopened replay does; it throws when the stored context no longer matches the saved study. */
    readStored: async () => {
      const stored = await new RecordingStore(
        library.directory,
        library.workspaceKey,
      ).readContext(firstStudy.id)
      return {
        phase: stored.context.phases.find(
          (phase) => phase.snapshotId === stopId,
        ),
        revision: stored.context.historyRevision,
      }
    },
  }
}

// Value: protects=/gstack-ship pass 1 of Cycle 0171 (Codex structured P1 = outside voice 1, the reviewer's probe checks/probe-mask-type.out): a learner secret typed after a server stop without an image was saved, whose word occurs in a generated field the replay context joins on (committed in the entry type snapshot.committed, requested in capture.requested), leaves the next context save accepted, and the stop's phase there keeps its phase, image request, pause wall time and reason as the first save held them; fails_when=the service masks the whole journal before it builds the context (snapshot.[masked] drops the pause time, capture.[masked] the request, saveContext refuses with "Recorded phase availability changed." and the replay is left without source and values); no_claim=the secrets paused and server at a stop without an image (each server stop's sentence holds both words, so the study writer masks the saved sentence at the next checkpoint and the library refuses it: reported apart), a secret typed before the stop (the journal masks the phase at write, the same in every save), a real Next server or Chrome (the stand-in page and server pause on command), and the replay's drawing
for (const secret of ['committed', 'requested'] as const)
  test(`a learner secret "${secret}" typed after a server stop without an image was saved keeps that stop's phase, image request and pause time in the next saved context`, async (context) => {
    // Arrange and Act
    const { secondReceipt, firstPhase, readStored } =
      await serverStopSavedAroundSecret(context, secret, 'timed out')
    // Assert
    assert.equal(
      secondReceipt?.status,
      'saved',
      `the second context save failed: ${secondReceipt?.reason}`,
    )
    const stored = await readStored()
    assert.equal(stored.revision, 2)
    assert.equal(firstPhase?.phase, 'paused-server')
    assert.equal(typeof firstPhase?.requestedMs, 'number')
    assert.equal(typeof firstPhase?.pausedWallMs, 'number')
    assert.equal(firstPhase?.reason, SERVER_UNAVAILABLE_SENTENCE)
    assert.deepEqual(
      [
        stored.phase?.phase,
        stored.phase?.requestedMs,
        stored.phase?.pausedWallMs,
        stored.phase?.reason,
      ],
      [
        firstPhase?.phase,
        firstPhase?.requestedMs,
        firstPhase?.pausedWallMs,
        firstPhase?.reason,
      ],
    )
  })

// Value: protects=/gstack-ship pass 1 of Cycle 0171 (Codex structured P1 = outside voice 1): a learner secret typed after a server stop was saved, whose word occurs in the stop's generated phase name paused-server (paused, server), leaves the next context save accepted, and the stop's phase there keeps its image request, its pixels' time and hash; fails_when=the service masks the whole journal before it builds the context (paused-[masked] or [masked]-server joins no capture entry, the phase loses its request and pixels, saveContext refuses with "Recorded phase availability changed."); no_claim=a stop without an image for these two secrets (the library refuses the study checkpoint first: reported apart), the pause time (a stop whose image arrived keeps none, decision D2), and a real Next server or Chrome
for (const secret of ['paused', 'server'] as const)
  test(`a learner secret "${secret}" typed after a server stop was saved keeps that stop's phase, image request and pixels in the next saved context`, async (context) => {
    // Arrange and Act
    const { secondReceipt, firstPhase, readStored } =
      await serverStopSavedAroundSecret(context, secret, 'captured')
    // Assert
    assert.equal(
      secondReceipt?.status,
      'saved',
      `the second context save failed: ${secondReceipt?.reason}`,
    )
    const stored = await readStored()
    assert.equal(stored.revision, 2)
    assert.equal(firstPhase?.phase, 'paused-server')
    assert.equal(typeof firstPhase?.requestedMs, 'number')
    assert.equal(typeof firstPhase?.pixelsMs, 'number')
    assert.match(firstPhase?.hash ?? '', /^[a-f0-9]{64}$/)
    assert.equal(firstPhase?.pausedWallMs, undefined)
    assert.deepEqual(
      [
        stored.phase?.phase,
        stored.phase?.requestedMs,
        stored.phase?.pixelsMs,
        stored.phase?.hash,
      ],
      [
        firstPhase?.phase,
        firstPhase?.requestedMs,
        firstPhase?.pixelsMs,
        firstPhase?.hash,
      ],
    )
  })

// Value: protects=/gstack-ship pass 1 of Cycle 0171 (Codex structured P1 = outside voice 1), the one free text the replay context copies from the journal: a failed capture's reason that holds a learner secret is masked in the context by the masker the builder is given, while the entry's type, phase and pause, read as journaled, still join the reason, the image request and the pause time to the stop; fails_when=the builder copies the reason unmasked from the journal as journaled (the secret reaches the stored context), or masks the generated fields it joins on; no_claim=the service's masker itself (maskLearnerSecretText stands in for StudyService.maskLearnerSecretsInText, which calls it with every run's secrets) and a real run's failure text; the journal is written by hand
test("a failed capture's reason that holds a learner secret is masked in the replay context, and the stop keeps its request and pause time", () => {
  // Arrange: the server stop of the shared cross-runtime study, whose screenshot failed with a text that holds the secret
  const crossRuntime = createCrossRuntimeStudy()
  const study: ConfiguredStudy = {
    ...crossRuntime,
    finalOutcome: 'partial',
    captures: crossRuntime.captures.map((capture) =>
      capture.snapshotId === 'server-session:1'
        ? {
            phase: 'paused-server',
            snapshotId: 'server-session:1',
            status: 'failed',
            reason: 'Screenshot refused while the field showed [masked].',
          }
        : capture,
    ),
  }
  const serverPause = {
    sessionId: 'server-session',
    generation: 1,
    threadId: 1,
  }
  const events: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'capture.requested',
      elapsedMs: 1500,
      wallTime: '2026-09-20T00:00:01.500Z',
      detail: { phase: 'paused-server', pause: serverPause },
    },
    {
      sequence: 2,
      type: 'capture.failed',
      elapsedMs: 1600,
      wallTime: '2026-09-20T00:00:01.600Z',
      detail: {
        phase: 'paused-server',
        pause: serverPause,
        reason: 'Screenshot refused while the field showed tulip-meadow.',
      },
    },
    {
      sequence: 3,
      type: 'snapshot.committed',
      elapsedMs: 4000,
      wallTime: '2026-09-20T00:00:04.000Z',
      detail: {
        snapshotId: 'server-session:1',
        pausedWallMs: Date.parse('2026-09-20T00:00:01.000Z'),
      },
    },
  ]
  // Act
  const built = buildRecordingContext(study, events, 1, (text) =>
    maskLearnerSecretText(text, new Set(['tulip-meadow'])),
  )
  // Assert: compared in the stored JSON form, which drops the fields the phase does not hold
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        built.phases.find((phase) => phase.snapshotId === 'server-session:1'),
      ),
    ),
    {
      phase: 'paused-server',
      pausedWallMs: 1_789_862_401_000,
      requestedMs: 1500,
      snapshotId: 'server-session:1',
      failedMs: 1600,
      reason: 'Screenshot refused while the field showed [masked].',
    },
  )
  assert.equal(JSON.stringify(built).includes('tulip-meadow'), false)
})
