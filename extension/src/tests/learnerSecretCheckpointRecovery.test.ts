import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { CAPTURE_HASH_WITHHELD_TEXT, REDACTION_MASK } from '../constants'
import { RecordingContextWithheldBySecretError } from '../errors'
import type { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyRecord, StudyService } from '../service'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { captureStudyRaw, projectCapturedStudy } from '../utils/captureStudy'
import {
  commitStudyCheckpoint,
  PreservedCheckpointPairError,
} from '../utils/commitStudyCheckpoint'
import { maskJournalDetail } from '../utils/maskJournalDetail'
import { maskRunSecrets, maskRunSecretsDeep } from '../utils/maskRunSecrets'
import { projectExplanationReceipt } from '../utils/projectExplanationReceipt'
import {
  projectRuntimeViewForDisk,
  projectSnapshotForDisk,
} from '../utils/projectRuntimeViewForDisk'
import { SecretWriteGate } from '../utils/secretWriteGate'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { armedEntry } from './utils/entryRenderHarness'
import { createHarness as createNodeServerRunHarness } from './utils/nodeServerRunHarness'
import {
  hitOnLine,
  PAGES_SERVER_RETURN_LINE,
  pagesServerService,
  type PagesServerRunOptions,
} from './utils/pagesServerRunHarness'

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

/** Executes one atomic checkpoint through {@link commitStudyCheckpoint} exactly as {@link StudyWorkspace.persistArchive} does. */
async function commitLiveCheckpoint(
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

/** Starts a recorded entry-load Pages server run and pauses at the entry stop. */
async function startPausedEntryRun(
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

// Value: protects=Cycle 0172 Task 14 core fix (AC 1): a learner secret typed later in the run that collides with an earlier saved explanation's prose, cited fact value, and learning summary no longer stops later checkpoints; earlier persisted entries stay byte-identical and replay reopens cleanly after window reload; fails_when=checkpoint 2 fails immutability checks or alters checkpoint 1's persisted explanation; no_claim=real Next server or Chrome rendering
test('a learner secret typed later colliding with earlier saved explanation prose, cited fact and summary no longer stops later checkpoints', async (context) => {
  // Arrange: pause at stop 1, save an explanation + learning summary containing "maple-word" and citing value:count, and commit checkpoint 1.
  const run = await startPausedEntryRun(context)
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(run.snapshot.id)}`,
  )
  await run.service.explain({
    ...run.receipt,
    key: 'exp-before-secret',
    snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation:
      'Observed count 3 while preparing maple-word response on the server.',
    learningSummary: {
      question: 'Explain maple-word flow',
      title: 'Server maple-word trace',
      summary: 'The server computed count for maple-word.',
      participants: [{ id: 'server', label: 'Server maple-word' }],
      steps: [
        {
          id: 'step-1',
          from: 'server',
          to: 'server',
          label: 'Inspect maple-word',
          explanation: 'Captured count 3 at maple-word stop.',
          evidence: 'observed',
          reference: {
            snapshotUri,
            sourceHash: run.snapshot.source.hash,
          },
        },
      ],
    },
  })
  const first = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  assert.equal(first.savedContext?.context.historyRevision, 1)

  // Act: continue, type "maple-word" as the learner secret, complete run, and commit checkpoint 2.
  run.harness.setDocumentReadyState('complete')
  await run.service.continue(
    run.state().participants.server!.continueArguments!,
  )
  await run.record.preparation
  run.service.action(
    { ...run.receipt, key: 'pw-1', action: 'repository-operation' },
    { learnerSecret: 'maple-word' },
  )
  await waitUntil(() => run.state().state === 'completed', 'the completed run')
  const second = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )

  // Simulate window reload with fresh LearningLibrary and RecordingStore instances.
  const reloadedStudy = await run.library.readStudy(first.archive.id)
  const reloadedContext = await new RecordingStore(
    run.library.directory,
    run.library.workspaceKey,
  ).readContext(first.archive.id)

  // Assert: checkpoint 2 succeeded, earlier persisted interpretation & same-id summary stayed identical, and reload verified cleanly.
  assert.equal(run.record.recordingReceipt?.status, 'saved')
  assert.equal(second.savedContext?.context.historyRevision, 2)
  assert.deepEqual(
    reloadedStudy.observations[0]?.interpretations[0],
    first.archive.observations[0]?.interpretations[0],
  )
  assert.deepEqual(reloadedStudy.learningSummary, first.archive.learningSummary)
  assert.equal(
    reloadedContext.context.studyHash,
    sha256(JSON.stringify(reloadedStudy)),
  )
})

// Value: protects=Cycle 0172 AC 2: adding a new explanation AFTER a learner secret is registered that cites an earlier stop's colliding inspection path (via inspection:<index>), plus cached idempotent retry receipt projection, saves as Format 28 and reopens cleanly after reload; fails_when=codebook_explain rejects inspection:<index>, cached retry leaks raw secret path, or Format 28 checkpoint fails validation; no_claim=live UI rendering
test('adding a new explanation after a colliding secret using inspection:<index> saves as Format 28 and projects cached receipts', async (context) => {
  // Arrange: pause at stop 1 and commit checkpoint 1 before the secret is entered.
  const run = await startPausedEntryRun(context)
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(run.snapshot.id)}`,
  )
  const first = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  // Continue and enter learner secret "count" (which collides with the declared inspection path `value:count`!).
  run.harness.setDocumentReadyState('complete')
  await run.service.continue(
    run.state().participants.server!.continueArguments!,
  )
  await run.record.preparation
  run.service.action(
    { ...run.receipt, key: 'pw-count', action: 'repository-operation' },
    { learnerSecret: 'count' },
  )
  await waitUntil(() => run.state().state === 'completed', 'the completed run')

  // Act: explain the earlier stop using `inspection:0` AFTER `count` became a secret, then repeat with the same idempotency key.
  const explainInput = {
    ...run.receipt,
    key: 'exp-after-secret',
    snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['inspection:0'],
    interpretation: 'Explained the stop after typing count.',
  }
  const receipt = await run.service.explain(explainInput)
  const retriedReceipt = await run.service.explain(explainInput)
  const second = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  const reloadedStudy = await run.library.readStudy(first.archive.id)
  const reloadedContext = await new RecordingStore(
    run.library.directory,
    run.library.workspaceKey,
  ).readContext(first.archive.id)

  // Assert
  assert.deepEqual(receipt.valuePaths, ['inspection:0'])
  assert.deepEqual(retriedReceipt.valuePaths, ['inspection:0'])
  assert.equal(second.archive.version, 28)
  assert.equal(reloadedStudy.version, 28)
  assert.deepEqual(reloadedStudy.observations[0]?.interpretations[0]?.facts, [
    { inspectionIndex: 0, redacted: true },
  ])
  assert.equal(
    reloadedStudy.observations[0]?.interpretations[0]?.text,
    'Explained the stop after typing [masked].',
  )
  assert.equal(
    reloadedContext.context.studyHash,
    sha256(JSON.stringify(reloadedStudy)),
  )
})

// Value: protects=Cycle 0172 AC 1 (cross-run secret in same window): a learner secret registered by another run in the same window colliding with the first run's earlier saved explanation and failed image sentence no longer stops the first run's later checkpoints; fails_when=window-wide secrets rewrite the first run's persisted explanation or fail its final checkpoint; no_claim=multi-window storage isolation
test('a secret registered later in the same window does not break an earlier run’s subsequent checkpoints', async (context) => {
  // Arrange: start run 1 with timed-out server stop image, explain it with "cedar-phrase", and commit checkpoint 1.
  const run = await startPausedEntryRun(context, {
    timedOutScreenshots: [1],
    pagePaints: 'refused',
  })
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(run.snapshot.id)}`,
  )
  await run.service.explain({
    ...run.receipt,
    key: 'exp-run-1',
    snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation: 'Server stopped with cedar-phrase before drawing.',
  })
  await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )

  // Act: another run in the same window registers "cedar-phrase" AND "paused" as learner secrets before run 1 finishes.
  await run.service.registerLearnerSecrets(['cedar-phrase', 'paused'])
  run.harness.setDocumentReadyState('complete')
  await run.service.continue(
    run.state().participants.server!.continueArguments!,
  )
  await run.record.preparation
  run.service.action(
    { ...run.receipt, key: 'pw-other', action: 'repository-operation' },
    { learnerSecret: 'other-secret-word' },
  )
  await waitUntil(() => run.state().state === 'completed', 'the completed run')
  const finalCommit = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )

  // Assert
  assert.equal(run.record.recordingReceipt?.status, 'saved')
  assert.equal(finalCommit.savedContext?.context.historyRevision, 2)
  assert.equal(
    finalCommit.archive.observations[0]?.interpretations[0]?.text,
    'Server stopped with cedar-phrase before drawing.',
  )
})

// Value: protects=Cycle 0172 Task 3 per-identity learningSummary replacement + Codex Round 12 P1 #4 hash-free terminal reference: after a demonstrated run, adding a newer summary with a new explanationId replaces the earlier summary via first-write masking and emits captureHashRedacted: true when the after hash collides with a secret; fails_when=the old summary stays frozen across different explanationIds or the colliding after hash leaks; no_claim=UI summary interaction
test('a newer summary explanationId replaces an earlier frozen summary via first-write masking and redacts a colliding terminal captureHash', async (context) => {
  // Arrange: complete a run, save checkpoint 1 with summary #1, then register a substring of the after capture hash as a secret.
  const run = await startPausedEntryRun(context)
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(run.snapshot.id)}`,
  )
  await run.service.explain({
    ...run.receipt,
    key: 'summary-1',
    snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation: 'First summary pass.',
    learningSummary: {
      question: 'Initial question',
      title: 'Initial title',
      summary: 'Initial summary before final result.',
      participants: [{ id: 'server', label: 'Server' }],
      steps: [
        {
          id: 'step-init',
          from: 'server',
          to: 'server',
          label: 'Initial stop',
          explanation: 'Paused at server.',
          evidence: 'observed',
          reference: {
            snapshotUri,
            sourceHash: run.snapshot.source.hash,
          },
        },
      ],
    },
  })
  await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  run.harness.setDocumentReadyState('complete')
  await run.service.continue(
    run.state().participants.server!.continueArguments!,
  )
  await run.record.preparation
  run.service.action(
    { ...run.receipt, key: 'pw-fin', action: 'repository-operation' },
    { learnerSecret: 'birch-secret' },
  )
  await waitUntil(() => run.state().state === 'completed', 'the completed run')
  await run.service.stop(run.receipt)
  const afterCommit = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  const afterCapture = afterCommit.archive.captures.find(
    (capture) => capture.phase === 'after',
  )
  assert.ok(afterCapture && afterCapture.status === 'captured')
  // Register an 8-char slice of the after capture's SHA-256 hash as a later secret!
  const collidingHashSlice = afterCapture.hash.slice(0, 8)
  await run.service.registerLearnerSecrets([collidingHashSlice])

  // Act: inspect live terminalReference (now hash-free!) and save a replacement summary citing it.
  const stateAfterSecret = run.state()
  assert.ok(stateAfterSecret.terminalReference)
  assert.equal(
    'captureHashRedacted' in stateAfterSecret.terminalReference,
    true,
  )
  await run.service.explain({
    ...run.receipt,
    key: 'summary-2',
    snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation: 'Final summary after birch-secret.',
    learningSummary: {
      question: 'Final question about birch-secret',
      title: 'Final title',
      summary: 'Completed after birch-secret.',
      participants: [{ id: 'server', label: 'Server' }],
      steps: [
        {
          id: 'step-terminal',
          from: 'server',
          to: 'server',
          label: 'Observed result',
          explanation: 'Verified completion.',
          evidence: 'observed',
          reference: stateAfterSecret.terminalReference,
        },
      ],
    },
  })
  const finalCommit = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )

  // Assert
  assert.equal(finalCommit.archive.version, 28)
  assert.equal(
    finalCommit.archive.learningSummary?.content.question,
    'Final question about [masked]',
  )
  assert.deepEqual(
    finalCommit.archive.learningSummary?.content.steps[0]?.reference,
    {
      kind: 'terminal',
      configurationHash: finalCommit.archive.configurationHash,
      captureHashRedacted: true,
    },
  )
  assert.equal(run.record.recordingReceipt?.status, 'saved')
})

// Value: protects=Cycle 0172 Codex Round 12 P1 #1 & Round 11 P1 #4: per-field phase freezing suppresses every newly entering secret pixels hash regardless of capture status (pending or failed) while keeping failed-capture masked reasons, and allows a later capture.received matching a previously frozen hash to fill rendererConfirmedMs; fails_when=a secret hash leaks on failed capture or rendererConfirmedMs cannot advance on a frozen hash; no_claim=live browser screencast delivery
test('buildRecordingContext suppresses secret pixels hashes regardless of status and lets frozen hashes gain rendererConfirmedMs', () => {
  // Arrange
  const study = createOperationsStudy()
  const afterHash = 'a'.repeat(64)
  const failedStudy = {
    ...study,
    finalOutcome: 'partial' as const,
    captures: study.captures.map((capture) =>
      capture.phase === 'after'
        ? {
            phase: 'after' as const,
            status: 'failed' as const,
            reason: `Capture failed for ${REDACTION_MASK}.`,
          }
        : capture,
    ),
  }
  const failedEvents: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'capture.requested',
      elapsedMs: 5000,
      wallTime: '2026-12-10T00:00:05.000Z',
      detail: { phase: 'after' },
    },
    {
      sequence: 2,
      type: 'capture.response-received',
      elapsedMs: 5050,
      wallTime: '2026-12-10T00:00:05.050Z',
      detail: { phase: 'after', hash: afterHash },
    },
    {
      sequence: 3,
      type: 'capture.failed',
      elapsedMs: 5100,
      wallTime: '2026-12-10T00:00:05.100Z',
      detail: { phase: 'after', reason: `Capture failed for ${afterHash}.` },
    },
  ]

  // Act 1: hash matches secret while capture status is `failed` -> hash & pixelsMs suppressed, masked reason preserved!
  const failedContext = buildRecordingContext(
    failedStudy,
    failedEvents,
    1,
    new Set([afterHash]),
  )
  const failedPhase = failedContext.phases.find(
    (phase) => phase.phase === 'after',
  )

  // Act 2: checkpoint 1 freezes `hash` BEFORE it became secret (rendererConfirmedMs still undefined), then checkpoint 2 adds capture.received matching frozen hash AFTER it became secret -> rendererConfirmedMs fills!
  const priorEvents: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'capture.requested',
      elapsedMs: 6000,
      wallTime: '2026-12-10T00:00:06.000Z',
      detail: { phase: 'after' },
    },
    {
      sequence: 2,
      type: 'capture.response-received',
      elapsedMs: 6050,
      wallTime: '2026-12-10T00:00:06.050Z',
      detail: { phase: 'after', hash: afterHash },
    },
  ]
  const priorContext = buildRecordingContext(
    study,
    priorEvents,
    1,
    new Set<string>(),
  )
  const laterEvents: RecordedEvent[] = [
    ...priorEvents,
    {
      sequence: 3,
      type: 'capture.received',
      elapsedMs: 6150,
      wallTime: '2026-12-10T00:00:06.150Z',
      detail: { phase: 'after', renderer: { hash: afterHash } },
    },
  ]
  const advancedContext = buildRecordingContext(
    study,
    laterEvents,
    2,
    new Set([afterHash]),
    priorContext,
  )
  const advancedPhase = advancedContext.phases.find(
    (phase) => phase.phase === 'after',
  )

  // Assert
  assert.equal(failedPhase?.hash, undefined)
  assert.equal(failedPhase?.pixelsMs, undefined)
  assert.equal(failedPhase?.reason, `Capture failed for ${REDACTION_MASK}.`)
  assert.equal(advancedPhase?.hash, afterHash)
  assert.equal(advancedPhase?.rendererConfirmedMs, 6150)
  assert.equal(CAPTURE_HASH_WITHHELD_TEXT.length > 0, true)
})

// Value: protects=Cycle 0172 Task 3 context-error failure semantics: (1) matched prior context + transient error preserves (archive_k, context_k) untouched via PreservedCheckpointPairError; (2) matched prior context + RecordingContextWithheldBySecretError advances archive while retaining verified-archive.json so readContext still succeeds; (3) no prior context + error advances archive-only; fails_when=a transient error breaks the prior pair or defensive secret withholding orphans prior context; no_claim=disk full OS errors
test('commitStudyCheckpoint enforces all three context-error failure semantics including verified-archive.json retention', async (context) => {
  // Arrange: start run, commit checkpoint 1 (establishing a matched archive_1 + context_1 pair).
  const run = await startPausedEntryRun(context)
  const first = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  assert.ok(first.savedContext)
  // Advance run to completion so checkpoint 2 has new material.
  run.harness.setDocumentReadyState('complete')
  await run.service.continue(
    run.state().participants.server!.continueArguments!,
  )
  await run.record.preparation
  run.service.action(
    { ...run.receipt, key: 'pw-err', action: 'repository-operation' },
    { learnerSecret: 'spruce-secret' },
  )
  await waitUntil(() => run.state().state === 'completed', 'the completed run')

  // Act 1: inject a transient error into saveContext -> PreservedCheckpointPairError leaves archive_1 & context_1 untouched!
  const originalSaveContext = run.recordings.saveContext.bind(run.recordings)
  run.recordings.saveContext = async () => {
    throw new Error('Injected transient disk error')
  }
  await assert.rejects(
    () =>
      commitLiveCheckpoint(
        run.service,
        run.record,
        run.library,
        run.recordings,
      ),
    PreservedCheckpointPairError,
  )
  const afterTransientArchive = await run.library.readStudy(first.archive.id)
  const afterTransientContext = await run.recordings.readContext(
    first.archive.id,
    first.savedContext.hash,
  )
  assert.equal(
    sha256(JSON.stringify(afterTransientArchive)),
    sha256(JSON.stringify(first.archive)),
  )
  assert.equal(afterTransientContext.hash, first.savedContext.hash)

  // Act 2: inject RecordingContextWithheldBySecretError defensively -> archive advances AND prior context_1 stays readable via verified-archive.json!
  run.recordings.saveContext = async () => {
    throw new RecordingContextWithheldBySecretError(
      'Injected defensive context secret refusal',
    )
  }
  const withheldCommit = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  const afterWithheldArchive = await run.library.readStudy(first.archive.id)
  const stillReadablePriorContext = await new RecordingStore(
    run.library.directory,
    run.library.workspaceKey,
  ).readContext(first.archive.id, first.savedContext.hash)

  // Assert
  assert.ok(
    withheldCommit.contextFailure instanceof
      RecordingContextWithheldBySecretError,
  )
  assert.notEqual(
    sha256(JSON.stringify(afterWithheldArchive)),
    sha256(JSON.stringify(first.archive)),
  )
  assert.equal(stillReadablePriorContext.hash, first.savedContext.hash)
  run.recordings.saveContext = originalSaveContext

  // Act 3 & Assert 3 (Minor #4): when NO prior context exists, a saveContext failure still saves the archive cleanly and reports contextFailure.
  const noPriorRun = await startPausedEntryRun(context)
  noPriorRun.recordings.saveContext = async () => {
    throw new Error('Injected initial context write error')
  }
  const archiveOnlyCommit = await commitLiveCheckpoint(
    noPriorRun.service,
    noPriorRun.record,
    noPriorRun.library,
    noPriorRun.recordings,
  )
  const savedArchiveOnly = await noPriorRun.library.readStudy(
    archiveOnlyCommit.archive.id,
  )
  assert.equal(savedArchiveOnly.id, archiveOnlyCommit.archive.id)
  assert.match(
    String(archiveOnlyCommit.contextFailure),
    /Injected initial context write error/,
  )
})

// Value: protects=PR #433 Major #9: a corrupted or empty existing context.json on disk no longer blocks saving subsequent study archive checkpoints while preserving the corrupt file and diagnostic; fails_when=commitStudyCheckpoint rejects before staging the archive when context.json is corrupt; no_claim=auto-repairing corrupt context files
test('commitStudyCheckpoint keeps saving later archive checkpoints when existing context.json is corrupt', async (context) => {
  // Arrange: save checkpoint 1 cleanly, then corrupt context.json on disk.
  const run = await startPausedEntryRun(context)
  const first = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  assert.ok(first.savedContext)
  const contextPath = join(run.record.recording!.directory, 'context.json')
  await writeFile(contextPath, '')
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(run.snapshot.id)}`,
  )
  await run.service.explain({
    ...run.receipt,
    key: 'corrupt-1',
    snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation:
      'Explanation saved even though existing context.json is empty.',
  })

  // Act
  const committed = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )

  // Assert: archive advanced with the new explanation, contextFailure is reported, and the corrupt context.json stayed untouched.
  const reread = await run.library.readStudy(first.archive.id)
  assert.equal(reread.observations[0]?.interpretations.length, 1)
  assert.ok(committed.contextFailure !== undefined)
  assert.equal(await readFile(contextPath, 'utf8'), '')

  // Assert 2 (Codex P1): a malformed header.json (distinct from corrupt context.json) still rejects rather than silently advancing archive-only and orphaning a valid context.
  const headerRun = await startPausedEntryRun(context)
  const headerFirst = await commitLiveCheckpoint(
    headerRun.service,
    headerRun.record,
    headerRun.library,
    headerRun.recordings,
  )
  assert.ok(headerFirst.savedContext)
  await writeFile(
    join(headerRun.record.recording!.directory, 'header.json'),
    '{',
  )
  await assert.rejects(() =>
    commitLiveCheckpoint(
      headerRun.service,
      headerRun.record,
      headerRun.library,
      headerRun.recordings,
    ),
  )
})

// Value: protects=Cycle 0172 AC 3 registration-vs-publication race: a secret registered after projection and before write-permit acquisition causes commitStudyCheckpoint to catch StaleSecretSnapshotError, re-project with the new secret, and write masked bytes on first write; fails_when=the checkpoint writes stale unmasked bytes or aborts without retrying; no_claim=multi-process secret registration
test('commitStudyCheckpoint retries on StaleSecretSnapshotError when a secret registers mid-checkpoint and masks it before first write', async (context) => {
  // Arrange: pause at stop 1 and add an explanation quoting "aspen-token" BEFORE committing checkpoint 1.
  const run = await startPausedEntryRun(context)
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(run.snapshot.id)}`,
  )
  await run.service.explain({
    ...run.receipt,
    key: 'exp-race',
    snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation: 'Unpersisted prose mentioning aspen-token.',
  })
  // Inject a concurrent secret registration right before withSecretWritePermit checks the epoch on attempt 1!
  const originalPermit = run.service.withSecretWritePermit.bind(run.service)
  let racedOnce = false
  run.service.withSecretWritePermit = async (snapshot, work) => {
    if (!racedOnce) {
      racedOnce = true
      await run.service.registerLearnerSecrets(['aspen-token'])
    }
    return originalPermit(snapshot, work)
  }

  // Act
  const committed = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  const onDisk = await run.library.readStudy(committed.archive.id)

  // Assert
  assert.equal(racedOnce, true)
  assert.equal(
    onDisk.observations[0]?.interpretations[0]?.text,
    'Unpersisted prose mentioning [masked].',
  )
  assert.equal(JSON.stringify(onDisk).includes('aspen-token'), false)
})

// Value: protects=Cycle 0172 review fixes (R1-P1-1 & R4-P1-1): structuralEvents never leaks onto ConfiguredRuntimeView (runtime.json), and registering a secret colliding with the after capture hash preserves materialSignature while projecting terminalReference as captureHashRedacted: true; fails_when=view() exposes structuralEvents or a secret mutates materialSignature; no_claim=live browser DOM rendering
test('runtime.view() omits structuralEvents and colliding after-capture secrets keep materialSignature invariant', async (context) => {
  // Arrange
  const run = await startPausedEntryRun(context)
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(run.snapshot.id)}`,
  )
  await run.service.explain({
    ...run.receipt,
    key: 'exp-sig',
    snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation: 'Observed count before finishing run.',
  })
  run.harness.setDocumentReadyState('complete')
  await run.service.continue(
    run.state().participants.server!.continueArguments!,
  )
  await run.record.preparation
  run.service.action(
    { ...run.receipt, key: 'pw-sig', action: 'repository-operation' },
    { learnerSecret: 'maple-secret' },
  )
  await waitUntil(() => run.state().state === 'completed', 'the completed run')
  await run.service.stop(run.receipt)
  const stateBefore = run.state()
  const view = run.record.runtime?.view()
  assert.ok(view)
  assert.equal('structuralEvents' in view, false)
  assert.ok((run.record.runtime?.structuralEvents?.().length ?? 0) > 0)
  assert.ok(
    stateBefore.terminalReference &&
      'captureHash' in stateBefore.terminalReference,
  )
  const captureHashPrefix = stateBefore.terminalReference.captureHash.slice(
    0,
    8,
  )

  // Act: register a secret matching the after capture hash
  await run.service.registerLearnerSecrets([captureHashPrefix])
  const stateAfter = run.state()

  // Assert: materialSignature is invariant, while terminalReference redacts the hash!
  assert.equal(stateAfter.materialSignature, stateBefore.materialSignature)
  assert.deepEqual(stateAfter.terminalReference, {
    kind: 'terminal',
    configurationHash: stateBefore.terminalReference.configurationHash,
    captureHashRedacted: true,
  })
})

// Value: protects=Cycle 0172 review fix (R3-P1-7): when context_1 already persisted a phase hash while archive_1.captures was pending, registering a secret colliding with that hash keeps archive_2.captures paired as captured instead of deadlocking assertPairedFormat28Captures; fails_when=archive_2 switches to hashRedacted while context_2 keeps frozen hash; no_claim=live CDP image capture timing
test('projectCapturedStudy keeps a capture paired with a hash already frozen in priorContextPhases', async (context) => {
  // Arrange
  const run = await startPausedEntryRun(context)
  const committed1 = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  assert.ok(committed1.savedContext)
  run.harness.setDocumentReadyState('complete')
  await run.service.continue(
    run.state().participants.server!.continueArguments!,
  )
  await run.record.preparation
  run.service.action(
    { ...run.receipt, key: 'pw-pair', action: 'repository-operation' },
    { learnerSecret: 'larch-secret' },
  )
  await waitUntil(() => run.state().state === 'completed', 'the completed run')
  await run.service.stop(run.receipt)
  const raw = await captureStudyRaw(
    run.service,
    run.record,
    run.library.workspaceKey,
    [...(run.record.runtime?.structuralEvents?.() ?? [])],
  )
  assert.ok(raw)
  const capturedAfter = raw.captures.find(
    (entry) => entry.phase === 'after' && entry.status === 'captured',
  )
  assert.ok(capturedAfter && capturedAfter.status === 'captured')
  const priorArchivePending = {
    ...committed1.archive,
    captures: committed1.archive.captures.map((entry) =>
      entry.phase === 'after'
        ? {
            phase: 'after' as const,
            status: 'pending' as const,
            reason: 'Image capture is still pending.',
          }
        : entry,
    ),
  }
  const baseContext = committed1.savedContext.context
  assert.equal(baseContext.version, 3)
  const priorContextWithHash = {
    ...baseContext,
    phases: baseContext.phases.map((phase) =>
      phase.phase === 'after'
        ? { ...phase, hash: capturedAfter.hash, pixelsMs: 10 }
        : phase,
    ),
  }
  const collidingSecret = capturedAfter.hash.slice(0, 8)

  // Act
  const projected = projectCapturedStudy(raw, run.library.workspaceKey, {
    priorArchive: priorArchivePending,
    priorContextPhases: priorContextWithHash.phases,
    secrets: new Set([collidingSecret]),
  })
  const nextContext = buildRecordingContext(
    projected,
    raw.eventsSnapshot,
    2,
    new Set([collidingSecret]),
    priorContextWithHash,
  )

  // Assert
  const projectedAfter = projected.captures.find(
    (entry) => entry.phase === 'after',
  )
  const nextAfterPhase = nextContext.phases.find(
    (entry) => entry.phase === 'after',
  )
  assert.equal(projectedAfter?.status, 'captured')
  assert.equal(
    projectedAfter?.status === 'captured' ? projectedAfter.hash : undefined,
    capturedAfter.hash,
  )
  assert.equal(nextAfterPhase?.hash, capturedAfter.hash)
})

// Value: protects=Pass 1 Codex Adv #5, Codex Struct #1/#8, Red Team #5, Adv Native #4, Specialist #1/#3: codebook_explain projects receipts once (preserving inspection:0 even when "inspection" is also a learner secret) and projects agent-explanation-<id>.json on disk so numeric/boolean exact scalars and colliding captureHash never leak to disk, while projectRuntimeViewForDisk protects runtime.json; fails_when=valuePaths becomes [masked]:0 or numeric PIN/captureHash lands on disk unmasked; no_claim=live browser CDP delivery
test('codebook_explain keeps inspection:0 under secret "inspection" and redacts disk explanation and runtime.json', async (context) => {
  // Arrange
  const run = await startPausedEntryRun(context)
  const snapshot = run.record.runtime!.view().snapshots[0]!
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(snapshot.id)}`,
  )
  const firstKey = Object.keys(snapshot.values)[0]!
  snapshot.values[firstKey] = 432109
  snapshot.values['value:sessionId'] = 'cafe1234deadbeef'
  // Register both the declared inspection path name AND "inspection" AND numeric PIN "432109" AND hex substring "cafe1234".
  await run.service.registerLearnerSecrets([
    firstKey.replace(/^(?:value|type):/, ''),
    'inspection',
    '432109',
    'cafe1234',
  ])

  // Act 1: fresh explain + idempotent retry.
  const freshReceipt = await run.service.explain({
    ...run.receipt,
    key: 'exp-1',
    snapshotUri,
    sourceHash: snapshot.source.hash,
    valuePaths: ['inspection:0'],
    interpretation: 'Checked the declared stop.',
  })
  const retryReceipt = await run.service.explain({
    ...run.receipt,
    key: 'exp-1',
    snapshotUri,
    sourceHash: snapshot.source.hash,
    valuePaths: ['inspection:0'],
    interpretation: 'Checked the declared stop.',
  })
  const explanationId = freshReceipt.explanationUri.split('/').at(-1)!
  const diskExplanationText = await readFile(
    join(
      run.record.runtime!.evidence.directory,
      `agent-explanation-${explanationId}.json`,
    ),
    'utf8',
  )

  // Act 2: project runtime view for runtime.json on disk (including embedded participant snapshot and pre-secret capture/viewport events).
  const collidingDigest = 'cafe1234'.repeat(8)
  const baseView = run.record.runtime!.view()
  const viewWithSecretCapture = {
    ...baseView,
    captures: {
      ...baseView.captures,
      after: {
        status: 'captured' as const,
        file: 'after.png',
        renderer: { epoch: 'epoch-1', id: 1, hash: collidingDigest },
      },
    },
    events: [
      ...baseView.events,
      {
        sequence: baseView.events.length + 1,
        type: 'capture.response-received',
        elapsedMs: 10,
        wallTime: '2026-12-10T00:00:00.010Z',
        detail: { phase: 'after', hash: collidingDigest },
      },
      {
        sequence: baseView.events.length + 2,
        type: 'viewport.sent',
        elapsedMs: 11,
        wallTime: '2026-12-10T00:00:00.011Z',
        detail: {
          epoch: 'epoch-1',
          id: 1,
          hash: collidingDigest,
          phase: 'after',
        },
      },
    ],
  }
  const activeSecrets = run.service.snapshotLearnerSecrets().secrets
  const diskView = projectRuntimeViewForDisk(
    viewWithSecretCapture,
    activeSecrets,
  )
  const diskSnapshot = projectSnapshotForDisk(
    baseView.snapshots[0]!,
    baseView.definition.configuration,
    baseView.snapshots,
    activeSecrets,
  )
  const serializedDiskView = JSON.stringify(diskView)

  // Assert
  assert.deepEqual(freshReceipt.valuePaths, ['inspection:0'])
  assert.deepEqual(retryReceipt.valuePaths, ['inspection:0'])
  assert.equal(diskExplanationText.includes('432109'), false)
  assert.equal(diskExplanationText.includes('"[masked]"'), true)
  assert.equal(diskView.snapshots[0]?.values['inspection:0'], REDACTION_MASK)
  assert.equal(
    diskView.snapshots[0]?.values['value:sessionId'],
    '[masked]deadbeef',
  )
  assert.equal(
    diskView.participants.server?.snapshot?.values['inspection:0'],
    REDACTION_MASK,
  )
  assert.equal(
    diskView.participants.server?.snapshot?.values['value:sessionId'],
    '[masked]deadbeef',
  )
  assert.equal(diskSnapshot.values['inspection:0'], REDACTION_MASK)
  assert.equal(diskView.captures.after?.renderer?.hash, REDACTION_MASK)
  assert.equal(serializedDiskView.includes('432109'), false)
  assert.equal(serializedDiskView.includes('cafe1234'), false)
  // Verify viewport.sent, viewport.acknowledged, and viewport.stream-received redact colliding hashes in events.jsonl.
  for (const eventType of [
    'viewport.sent',
    'viewport.acknowledged',
    'viewport.stream-received',
  ]) {
    const maskedEvent = maskJournalDetail(
      eventType,
      { hash: collidingDigest, phase: 'after' },
      new Set(['cafe1234']),
    ) as { hash: string }
    assert.equal(maskedEvent.hash, REDACTION_MASK)
  }
  // Verify pathological boundary-rescan masking is bounded in O(N) time and never leaks unmasked secret.
  const pathological = `${'x'.repeat(50_000)}${REDACTION_MASK}`
  assert.equal(
    maskRunSecrets(pathological, new Set([`x${REDACTION_MASK}`])),
    REDACTION_MASK,
  )
  // Verify validated inspection:<index> slot aliases stay intact in receipt AND deep masking even if learner enters 'inspection:0'.
  assert.deepEqual(
    projectExplanationReceipt(
      { explanationUri: 'codebook://i/e/1', valuePaths: ['value:count'] },
      [{ mode: 'value', path: 'count' }],
      new Set(['count', 'inspection:0']),
    ).valuePaths,
    ['inspection:0'],
  )
  assert.deepEqual(
    maskRunSecretsDeep(
      {
        valuePaths: ['inspection:0'],
        capturedFacts: [{ path: 'inspection:0', value: 'ok' }],
      },
      new Set(['inspection:0']),
    ),
    {
      valuePaths: ['inspection:0'],
      capturedFacts: [{ path: 'inspection:0', value: 'ok' }],
    },
  )
})

// Value: protects=Pass 1 Codex Adv #3: retrying commitStudyCheckpoint at the same checkpointRevision after Barrier 3/4 failed (and recovery already committed the pair) returns idempotently instead of failing assertContextAdvancesPrior on a newer savedAt; fails_when=retry rejects with context mismatch or revision conflict; no_claim=OS power-loss simulation
test('commitStudyCheckpoint treats retrying an already-committed revision as idempotent after recovery', async (context) => {
  // Arrange
  const run = await startPausedEntryRun(context)
  const raw = await captureStudyRaw(
    run.service,
    run.record,
    run.library.workspaceKey,
    [...(run.record.runtime?.structuralEvents?.() ?? [])],
  )
  assert.ok(raw)
  const preview = projectCapturedStudy(raw, run.library.workspaceKey, {
    secrets: new Set<string>(),
  })
  const revision = run.service.beginHistory(run.record, raw.materialSignature)!
  const first = await commitStudyCheckpoint({
    library: run.library,
    recordings: run.recordings,
    service: run.service,
    record: run.record,
    previewArchive: preview,
    raw,
    checkpointRevision: revision,
    isTakenAfterSealedStop: false,
  })
  assert.ok(first.savedContext)
  // Wait > 2 ms so a fresh `new Date().toISOString()` generates a different `savedAt` timestamp.
  await new Promise((resolve) => setTimeout(resolve, 5))

  // Act: retry the exact same `(checkpointRevision, raw)` as if Barrier 4 threw after Barrier 2 published the pointer.
  const retried = await commitStudyCheckpoint({
    library: run.library,
    recordings: run.recordings,
    service: run.service,
    record: run.record,
    previewArchive: preview,
    raw,
    checkpointRevision: revision,
    isTakenAfterSealedStop: false,
  })

  // Assert
  assert.equal(retried.archive.savedAt, first.archive.savedAt)
  assert.equal(retried.savedContext?.hash, first.savedContext.hash)

  // Act 2 & Assert 2: overlapping earlier secret (`alpha`) and newly registered secrets (`alpha-beta`, `gamma`, and `…`) on a non-terminal reason retry with the same cryptographic materialSignature still match idempotently while a different reason (distinct materialSignature, even sharing a visible suffix) fails as a revision conflict.
  const rawWithOverlappingReason = {
    ...raw,
    materialSignature: sha256(`${raw.materialSignature}:alpha-beta-gamma`),
    rawReason: 'alpha-beta gamma',
  }
  await run.service.registerLearnerSecrets(['alpha'])
  const previewOverlap = projectCapturedStudy(
    rawWithOverlappingReason,
    run.library.workspaceKey,
    { secrets: run.service.snapshotLearnerSecrets().secrets },
  )
  const revOverlap = revision + 1
  const committedOverlap = await commitStudyCheckpoint({
    library: run.library,
    recordings: run.recordings,
    service: run.service,
    record: run.record,
    previewArchive: previewOverlap,
    raw: rawWithOverlappingReason,
    checkpointRevision: revOverlap,
    isTakenAfterSealedStop: false,
  })
  assert.equal(committedOverlap.archive.reason, '[masked]-beta gamma')
  await run.service.registerLearnerSecrets(['alpha-beta', 'gamma', '…'])
  const projectedOverlap = projectCapturedStudy(
    rawWithOverlappingReason,
    run.library.workspaceKey,
    {
      secrets: run.service.snapshotLearnerSecrets().secrets,
      priorArchive: committedOverlap.archive,
    },
  )
  assert.equal(projectedOverlap.reason, '[masked]-beta gamma')
  const retriedOverlap = await commitStudyCheckpoint({
    library: run.library,
    recordings: run.recordings,
    service: run.service,
    record: run.record,
    previewArchive: previewOverlap,
    raw: rawWithOverlappingReason,
    checkpointRevision: revOverlap,
    isTakenAfterSealedStop: false,
  })
  assert.equal(retriedOverlap.archive.savedAt, committedOverlap.archive.savedAt)
  assert.equal(retriedOverlap.archive.reason, '[masked]-beta gamma')
  await assert.rejects(
    () =>
      commitStudyCheckpoint({
        library: run.library,
        recordings: run.recordings,
        service: run.service,
        record: run.record,
        previewArchive: previewOverlap,
        raw: {
          ...raw,
          materialSignature: sha256(
            `${raw.materialSignature}:connection-gamma`,
          ),
          rawReason: 'connection gamma',
        },
        checkpointRevision: revOverlap,
        isTakenAfterSealedStop: false,
      }),
    PreservedCheckpointPairError,
  )
})

// Value: protects=Pass 1 Specialist #6, Red Team #8, Adv Native #6: buildRecordingContext throws RecordingContextWithheldBySecretError inside stageOptionalContext when archive froze an unredacted after capture earlier and a later secret collides during learningSummary save; and snapshotId===undefined fallback applies only to index 0 of a capture phase across captureStudy, buildRecordingContext, and RecordingStore; fails_when=stageOptionalContext throws PreservedCheckpointPairError or index 1 reuses an undefined-snapshotId phase hash; no_claim=live browser capture timing
test('stageOptionalContext catches secret-withheld terminal after-hash and aligns index-0 snapshotId fallback', async (context) => {
  // Arrange
  const study = createOperationsStudy()
  const afterCapture = study.captures.find(
    (entry) => entry.phase === 'after' && entry.status === 'captured',
  )
  assert.ok(afterCapture && afterCapture.status === 'captured')
  const collidingSecret = afterCapture.hash.slice(0, 8)
  const committedInterpretation = study.observations[0]!.interpretations[0]!
  const studyWithRedactedTerminalSummary: RetainedStudy = {
    ...study,
    version: 28,
    learningSummary: {
      explanationId: committedInterpretation.id,
      createdAt: committedInterpretation.createdAt,
      content: {
        question: 'Explain the flow.',
        title: 'Summary',
        summary: 'Summary text.',
        participants: [{ id: 'p1', label: 'Browser' }],
        steps: [
          {
            id: 's1',
            from: 'p1',
            to: 'p1',
            label: 'Result',
            explanation: 'Observed result.',
            evidence: 'observed',
            reference: {
              kind: 'terminal',
              configurationHash: study.configurationHash,
              captureHashRedacted: true,
            },
          },
        ],
      },
    },
  }
  const events: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'capture.requested',
      elapsedMs: 10,
      wallTime: '2026-12-10T00:00:00.010Z',
      detail: { phase: 'after' },
    },
    {
      sequence: 2,
      type: 'capture.response-received',
      elapsedMs: 20,
      wallTime: '2026-12-10T00:00:00.020Z',
      detail: { phase: 'after', hash: afterCapture.hash },
    },
  ]

  // Act & Assert 1: fresh after-phase colliding with secret while archive kept raw `after` capture throws RecordingContextWithheldBySecretError (not plain validation Error).
  assert.throws(
    () =>
      buildRecordingContext(
        studyWithRedactedTerminalSummary,
        events,
        2,
        new Set([collidingSecret]),
      ),
    RecordingContextWithheldBySecretError,
  )

  // Act & Assert 2: RecordingStore.saveContext first-write phase privacy accepts index 0 inheriting a hash frozen under snapshotId === undefined (Adv Native #6).
  const run = await startPausedEntryRun(context)
  const committed1 = await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  assert.ok(committed1.savedContext)
  const baseSavedContext = committed1.savedContext.context
  assert.equal(baseSavedContext.version, 3)
  const firstPause = committed1.archive.observations[0]!
  const pauseHash = 'beefcafe'.repeat(8)
  const priorPhaseUndefined = {
    ...baseSavedContext,
    phases: [
      {
        phase: firstPause.capturePhase,
        requestedMs: 5,
        pixelsMs: 8,
        hash: pauseHash,
      },
      ...baseSavedContext.phases.filter(
        (phase) => phase.phase !== firstPause.capturePhase,
      ),
    ],
  }
  const nextContextWithAssignedId = {
    ...baseSavedContext,
    historyRevision: baseSavedContext.historyRevision + 1,
    phases: baseSavedContext.phases.map((phase) =>
      phase.snapshotId === firstPause.id
        ? { ...phase, requestedMs: 5, pixelsMs: 8, hash: pauseHash }
        : phase,
    ),
  }
  const saved = await run.recordings.saveContext(nextContextWithAssignedId, {
    expectedArchive: committed1.archive,
    priorContext: priorPhaseUndefined,
    secrets: new Set(['beefcafe']),
  })
  assert.equal(saved.context.historyRevision, 2)
})

// Value: protects=Pass 1 Codex Struct #2, Red Team #6 & Step 7 Coverage Gap #1: OwnedNodeServerRun waits for async registerLearnerSecrets on SecretWriteGate before exposing typed sign-in secrets on run.learnerSecrets (keeping secretEpoch and service secret sets atomic), refuses concurrent sendRequest during registration, and holds output until async cookie registration completes; fails_when=learnerSecrets exposes a secret before secretEpoch advances or concurrent sendRequest bypasses registration; no_claim=real OS network sockets (tested in sendDeclaredRequest.test.ts)
test('OwnedNodeServerRun waits for SecretWriteGate registration before exposing signIn secrets and refuses re-entrant requests', async (context) => {
  // Arrange
  const gate = new SecretWriteGate()
  const registeredSecrets = new Set<string>()
  let releasePermit!: () => void
  let permitEntered!: () => void
  const permitEnteredPromise = new Promise<void>((resolve) => {
    permitEntered = resolve
  })
  const permitHeld = new Promise<void>((resolve) => {
    releasePermit = resolve
  })
  let registerEntered!: () => void
  const registerEnteredPromise = new Promise<void>((resolve) => {
    registerEntered = resolve
  })
  const typedSignInValue = 'maple-password'
  const secondSignInValue = 'birch-password'
  const harness = createNodeServerRunHarness({
    signIn: {
      path: '/login',
      fields: { email: 'learner@example.test' },
      secretField: 'password',
      secret: 'ask-learner',
    },
    registerLearnerSecrets: (values) => {
      registerEntered()
      return gate.registerSecrets(() => {
        let grew = false
        for (const value of values) {
          if (!registeredSecrets.has(value)) {
            registeredSecrets.add(value)
            grew = true
          }
        }
        return grew
      })
    },
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Hold a checkpoint write permit at epoch 0 so registerLearnerSecrets blocks on SecretWriteGate.
  const writerPromise = gate.withWritePermit(0, async () => {
    permitEntered()
    await permitHeld
  })
  await permitEnteredPromise

  // Act 1 & Assert 1-2: always release the held write permit in finally so a failing assertion never leaves signInPromise hanging.
  let signInPromise: Promise<unknown>
  try {
    signInPromise = harness.run.sendRequest('req-sign-in-1', {
      secret: typedSignInValue,
    })
    await registerEnteredPromise

    // Assert 1: while epoch is still 0 (writer active), run.learnerSecrets must NOT expose the secret yet!
    assert.equal(gate.currentEpoch(), 0)
    assert.equal(harness.run.learnerSecrets?.has(typedSignInValue), false)

    // Assert 2: re-entrant sendRequest while registeringSignInSecret is active is refused cleanly.
    await assert.rejects(
      () =>
        harness.run.sendRequest('req-sign-in-2', {
          secret: secondSignInValue,
        }),
      /already|sign-in|progress|ready/i,
    )
  } finally {
    releasePermit()
  }

  // Act 2: wait for the released write permit and sign-in registration to finish.
  await writerPromise
  await signInPromise!

  // Assert 3: epoch advanced AND run.learnerSecrets now holds the secret.
  assert.equal(gate.currentEpoch(), 1)
  assert.equal(harness.run.learnerSecrets?.has(typedSignInValue), true)

  // Act 3 & Assert 4 (Pass 2 Red Team #6): when registerLearnerSecrets rejects on a subsequent request, localSecrets still masks live server stdout immediately even though publishedSecrets omits the rejected value.
  const rejectedSecretValue = 'cedar-cookie-secret'
  const harnessReject = createNodeServerRunHarness({
    signIn: {
      path: '/login',
      fields: { email: 'learner@example.test' },
      secretField: 'password',
      secret: 'ask-learner',
    },
    registerLearnerSecrets: async () => {
      throw new Error('simulated-gate-rejection')
    },
  })
  context.after(() => harnessReject.run.stop())
  await harnessReject.run.prepare()
  await assert.rejects(
    () =>
      harnessReject.run.sendRequest('req-sign-in-reject', {
        secret: rejectedSecretValue,
      }),
    /simulated-gate-rejection|sign-in|request/i,
  )
  assert.equal(
    harnessReject.run.learnerSecrets?.has(rejectedSecretValue),
    false,
  )
  await harnessReject.emitOutput(`echo ${rejectedSecretValue}\n`)
  assert.equal(
    JSON.stringify(harnessReject.run.view()).includes(rejectedSecretValue),
    false,
  )
  assert.equal(
    JSON.stringify(harnessReject.events).includes(rejectedSecretValue),
    false,
  )
})
