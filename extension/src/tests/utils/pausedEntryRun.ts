import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'

import type { LearningLibrary } from '../../learningLibrary'
import type { RecordingStore } from '../../recordingStore'
import type { RepositoryOperation } from '../../repositoryConfigSchemas'
import type { RetainedStudy } from '../../retainedStudySchemas'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import type { StudyRecord, StudyService } from '../../service'
import { captureStudyRaw, projectCapturedStudy } from '../../utils/captureStudy'
import { commitStudyCheckpoint } from '../../utils/commitStudyCheckpoint'

import { armedEntry } from './entryRenderHarness'
import {
  hitOnLine,
  PAGES_SERVER_RETURN_LINE,
  pagesServerService,
  type PagesServerRunOptions,
} from './pagesServerRunHarness'

/** The operation after the entry load in which the learner types a secret into the page. */
const PASSWORD_OP: RepositoryOperation = {
  kind: 'text',
  title: 'Password',
  selector: '#password',
  secret: 'ask-learner',
}

/** The hit of the Pages entry stop on its return line. */
const PAGES_SERVER_HIT = hitOnLine(PAGES_SERVER_RETURN_LINE, {
  fixture: 'get-server-side-props-before-await',
})

/** Executes one atomic checkpoint through {@link commitStudyCheckpoint} exactly as {@link StudyWorkspace.persistArchive} does; called by the tests of a live run's saved study. @example const { archive } = await commitLiveCheckpoint(run.service, run.record, run.library, run.recordings) */
export async function commitLiveCheckpoint(
  service: StudyService,
  record: StudyRecord,
  library: LearningLibrary,
  recordings: RecordingStore,
): Promise<{
  archive: RetainedStudy
  savedContext?: Awaited<ReturnType<RecordingStore['saveContext']>>
  contextFailure?: unknown
}> {
  const eventsSnapshot = [
    ...(record.runtime?.structuralEvents?.() ??
      record.runtime?.view().events ??
      []),
  ]
  const raw = await captureStudyRaw(
    service,
    record,
    library.workspaceKey,
    eventsSnapshot,
  )
  assert.ok(raw, 'live run produced a raw checkpoint')
  const revision = service.beginHistory(record, raw.materialSignature)
  assert.ok(revision, 'checkpoint began a history revision')
  const preview = projectCapturedStudy(raw, library.workspaceKey, {
    secrets: service.snapshotLearnerSecrets().secrets,
  })
  const committed = await commitStudyCheckpoint({
    library,
    recordings,
    service,
    record,
    previewArchive: preview,
    raw,
    checkpointRevision: revision,
    isTakenAfterSealedStop: service.hasStopEndedAfterSeal(record),
  })
  service.reportHistory(
    record,
    committed.archive.materialSignature,
    revision,
    'saved',
  )
  service.recordRecordingReceipt(
    record,
    committed.archive.materialSignature,
    revision,
    committed.savedContext,
    committed.contextFailure,
  )
  return committed
}

/** Starts a recorded entry-load Pages server run and pauses at the entry stop, where `count` is 3; its one operation types a learner secret. Called by the tests of a live run's saved study. @example const run = await startPausedEntryRun(context) */
export async function startPausedEntryRun(
  context: TestContext,
  options: PagesServerRunOptions = {},
) {
  const run = await pagesServerService(
    context,
    {
      ...options,
      operations: {
        operations: [PASSWORD_OP],
        stopOperations: [0],
        stopParticipants: ['server'],
        controls: { '#password': { tagName: 'input', type: 'password' } },
      },
    },
    { recorded: true },
  )
  assert.ok(run.recordings)
  run.holdMaintenance()
  run.harness.server!.setFrameName('getServerSideProps')
  run.harness.server!.setScope({ count: 3 })
  const record = run.service.record(run.receipt)
  await armedEntry(run.harness)
  run.harness.server!.hit(PAGES_SERVER_HIT)
  await waitUntil(
    () => run.state().state === 'paused-server',
    'the entry pause',
  )
  const snapshot = run.harness.run.view().snapshots[0]!
  return { ...run, record, snapshot, recordings: run.recordings }
}
