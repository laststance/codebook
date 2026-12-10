import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyRecord, StudyService } from '../service'
import { captureStudy } from '../utils/captureStudy'

import { ControlledRuntime, createHarness } from './helpers'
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
/** The sentence a server stop's image reads when the page drew no image within 3 s; it holds the words `server` and `paused`. */
const SERVER_UNAVAILABLE_SENTENCE =
  'The page drew no image while the server was paused at this stop within 3 s; the stop keeps its source and values, and the run goes on and ends partial.'
/** The operation after the entry load in which the learner types a secret into the page. */
const PASSWORD: RepositoryOperation = {
  kind: 'text',
  title: 'Password',
  selector: '#password',
  secret: 'ask-learner',
}
/** A failed capture's free-text error that holds the learner secret `tulip-meadow`, as a page's refusal can quote a typed value. */
const FAILED_CAPTURE_ERROR =
  'Error: Screenshot refused while the field showed tulip-meadow.'
/** {@link FAILED_CAPTURE_ERROR} with the learner secret masked. */
const MASKED_FAILED_CAPTURE_ERROR =
  'Error: Screenshot refused while the field showed [masked].'

/**
 * Saves a study checkpoint of the run as the editor does: captures the study, begins its history revision, saves the study in the library (which refuses a checkpoint that rewrites a confirmed or failed image) and reports it saved.
 * @param service - The service hosting the run.
 * @param record - The run's record.
 * @param library - The library the study is saved in.
 * @returns The study saved at this checkpoint.
 * @example const study = await saveStudyCheckpoint(service, record, library)
 */
async function saveStudyCheckpoint(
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
  return study
}

/**
 * Runs the entry load's Pages server stop, whose screenshot the page leaves unanswered and whose paint read it refuses, saves a study checkpoint at the pause, continues, has the learner type `secret` in the next operation and saves the result's checkpoint, as the editor saves both.
 * @param context - The test.
 * @param secret - What the learner types after the first checkpoint.
 * @returns The stop's id and the two saved studies.
 * @example const { first, second } = await timedOutServerStopSavedAroundSecret(context, 'server')
 */
async function timedOutServerStopSavedAroundSecret(
  context: TestContext,
  secret: string,
) {
  const run = await pagesServerService(context, {
    timedOutScreenshots: [SERVER_STOP_SCREENSHOT],
    pagePaints: 'refused',
    operations: {
      operations: [PASSWORD],
      stopOperations: [0],
      stopParticipants: ['server'],
      controls: { '#password': { tagName: 'input', type: 'password' } },
    },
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
  const first = await saveStudyCheckpoint(service, record, library)
  harness.setDocumentReadyState('complete')
  await service.continue(state().participants.server!.continueArguments!)
  // The run takes the next operation once the entry load ended its preparation.
  await record.preparation
  service.action(
    { ...receipt, key: 'password', action: 'repository-operation' },
    { learnerSecret: secret },
  )
  await waitUntil(() => state().state === 'completed', 'the completed run')
  const second = await saveStudyCheckpoint(service, record, library)
  return { stopId, first, second }
}

/** A stand-in browser runtime whose learner secrets a test sets, as a run's ask-learner operation adds the typed value. */
class SecretTypingRuntime extends ControlledRuntime {
  readonly learnerSecrets = new Set<string>()
}

/**
 * Starts a recorded run of the stand-in browser runtime in a real service, library and recording store, and pauses it at its browser stop.
 * @param context - The test, whose end closes the service and removes its folder.
 * @returns The service, the run's record and runtime, the library and the recording store.
 * @example const { runtime } = await pausedStandInRun(context)
 */
async function pausedStandInRun(context: TestContext) {
  const runtimes: SecretTypingRuntime[] = []
  const harness = await createHarness({
    create: async (directory, definition) => {
      const runtime = new SecretTypingRuntime(directory, definition)
      runtimes.push(runtime)
      return runtime
    },
  })
  context.after(() => harness.close())
  const { service } = harness,
    workspaceKey = sha256(harness.directory),
    directory = join(harness.directory, 'learning')
  const store = new RecordingStore(directory, workspaceKey),
    library = new LearningLibrary(directory, workspaceKey)
  service.environment.build.sourceHash = sha256('source-build')
  service.recordings = store
  const receipt = service.start({
      instanceId: service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'recorded',
    }),
    record = service.record(receipt)
  await record.preparation
  service.action({ ...receipt, key: 'module', action: 'repository-click' })
  return { service, receipt, record, runtime: runtimes[0]!, store, library }
}

// Value: protects=/gstack-ship pass 2 of Cycle 0171 (outside voice 1): a learner secret typed after a server stop whose image timed out was saved, whose word occurs in Codebook's own sentence for that image (server, paused), leaves the next study checkpoint accepted, and the saved failed image entry is byte for byte the one the first checkpoint saved; fails_when=the study writer masks the saved sentence with the secrets known at the next checkpoint (The page drew no image while the [masked] was paused…), the library refuses the checkpoint with "Confirmed or failed image history changed." and the learner's later work is not saved; no_claim=a real Next server or Chrome (the stand-in page and server pause on command), a failed capture's free-text error (the regression below), and the replay context (recordingContextLearnerSecrets.test.ts)
for (const secret of ['server', 'paused'] as const)
  test(`a learner secret "${secret}" typed after a server stop's image timed out leaves the next checkpoint saved with the stop's failed image entry unchanged`, async (context) => {
    // Arrange and Act
    const { stopId, first, second } = await timedOutServerStopSavedAroundSecret(
      context,
      secret,
    )
    // Assert
    const firstEntry = first.captures.find(
      (capture) => capture.snapshotId === stopId,
    )
    const secondEntry = second.captures.find(
      (capture) => capture.snapshotId === stopId,
    )
    assert.deepEqual(firstEntry, {
      phase: 'paused-server',
      snapshotId: stopId,
      status: 'failed',
      reason: SERVER_UNAVAILABLE_SENTENCE,
    })
    assert.equal(JSON.stringify(secondEntry), JSON.stringify(firstEntry))
  })

// Value: protects=the privacy side of fixing cycle 2's study rule (regression): only a text that equals one of Codebook's own image sentences is saved as it is, so a failed capture whose free-text error holds the learner secret is saved masked; fails_when=the study writer saves a failed image's free text unmasked, or keeps a text because it holds words of Codebook's sentences; no_claim=a real run's failure text (the stand-in runtime reports it) and the checkpoint after a later secret for such a text (the report names that residual)
test('a failed capture whose free-text error holds the learner secret is saved masked in the study', async (context) => {
  // Arrange
  const { service, receipt, record, runtime, library } =
    await pausedStandInRun(context)
  runtime.captures['paused-browser'] = {
    status: 'failed',
    error: FAILED_CAPTURE_ERROR,
  }
  runtime.learnerSecrets.add('tulip-meadow')
  await service.stop(receipt)
  // Act
  const study = await saveStudyCheckpoint(service, record, library)
  // Assert
  assert.deepEqual(
    study.captures.find((capture) => capture.phase === 'paused-browser'),
    {
      phase: 'paused-browser',
      status: 'failed',
      reason: MASKED_FAILED_CAPTURE_ERROR,
    },
  )
})

// Value: protects=/gstack-ship pass 2 of Cycle 0171 (Codex structured P2-4): the service saves the replay context with its own learner-secret masker, so a failed capture's free-text reason that the journal kept unmasked (it was journaled before the service knew the secret) is masked in the context the service stores; fails_when=StudyService.saveRecordingContext hands buildRecordingContext another masker (an identity one) and the stored context keeps the secret; no_claim=a real run's failure text and journal (the stand-in runtime journals the two entries by hand), and the secret's encoded forms (learnerSecretMaskingForms.test.ts)
test("a failed capture's free-text reason that holds a learner secret is masked in the replay context the service saves", async (context) => {
  // Arrange
  const { service, receipt, record, runtime, store, library } =
    await pausedStandInRun(context)
  const pause = runtime.snapshot!.pause
  runtime.evidence.record('capture.requested', {
    phase: 'paused-browser',
    pause,
  })
  runtime.evidence.record('capture.failed', {
    phase: 'paused-browser',
    pause,
    reason: FAILED_CAPTURE_ERROR,
  })
  runtime.captures['paused-browser'] = {
    status: 'failed',
    error: FAILED_CAPTURE_ERROR,
  }
  runtime.learnerSecrets.add('tulip-meadow')
  await service.stop(receipt)
  const study = await saveStudyCheckpoint(service, record, library)
  // Act
  await service.saveRecordingContext(
    record,
    study,
    record.historyReceipt!.revision,
  )
  // Assert
  assert.equal(
    record.recordingReceipt?.status,
    'saved',
    `the context save failed: ${record.recordingReceipt?.reason}`,
  )
  const stored = await store.readContext(study.id)
  assert.equal(
    stored.context.phases.find((phase) => phase.phase === 'paused-browser')
      ?.reason,
    MASKED_FAILED_CAPTURE_ERROR,
  )
  assert.equal(JSON.stringify(stored.context).includes('tulip-meadow'), false)
})
