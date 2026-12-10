import assert from 'node:assert/strict'
import { mkdtemp, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  CROSS_RUNTIME_RECORDING_VERSION,
  RECORDING_CONTEXT_FILE,
} from '../constants'
import { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { ensureDurableDirectory } from '../utils/ensureDurableDirectory'
import {
  SecretWriteGate,
  StaleSecretSnapshotError,
} from '../utils/secretWriteGate'
import {
  commitPointerPath,
  materializeCommitPointerUnderLock,
  readWithCommitConsistency,
  RECORDING_VERIFIED_ARCHIVE_FILE,
  recoverCommittedPointersUnderLock,
  type StudyCommitPointer,
  writeCommitPointer,
} from '../utils/studyCommitPointer'
import { withStorageLock } from '../utils/withStorageLock'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { removeTestFolder } from './utils/removeTestFolder'

/** Builds a valid RecordingBinding from a study fixture. */
function recordingBindingOf(study: ReturnType<typeof createOperationsStudy>) {
  return {
    workspaceKey: study.workspaceKey,
    studyId: study.id,
    instanceId: study.instanceId,
    runId: study.runId,
    runtimeId: '55555555-5555-4555-8555-555555555555',
    profile: study.profile,
    sourceBuild: {
      revision: 'cycle-0172-test',
      dirty: false,
      sourceHash: sha256('cycle-0172-test-source'),
    },
  }
}

// Value: protects=Cycle 0172 Task 3 SecretWriteGate ordering: exclusive registration waits for active write permits, blocks new permits until done, advances secretEpoch monotonically, and rejects stale-epoch write permits with StaleSecretSnapshotError; fails_when=a registration runs concurrently with a write permit or a stale epoch enters work(); no_claim=file-system locking across processes
test('SecretWriteGate serializes exclusive registration against shared write permits and rejects stale epochs', async () => {
  // Arrange
  const gate = new SecretWriteGate()
  const order: string[] = []
  let releaseFirstPermit!: () => void
  const firstPermitHeld = new Promise<void>((resolve) => {
    releaseFirstPermit = resolve
  })

  // Act
  const firstPermit = gate.withWritePermit(0, async () => {
    order.push('permit-1-start')
    await firstPermitHeld
    order.push('permit-1-end')
    return 'ok'
  })
  const registration = gate.registerSecrets(() => {
    order.push('register-secret')
    return true
  })
  const staleDuringWait = gate.withWritePermit(0, async () => {
    order.push('should-not-run')
  })
  releaseFirstPermit()
  assert.equal(await firstPermit, 'ok')
  const newEpoch = await registration

  // Assert
  assert.equal(newEpoch, 1)
  assert.equal(gate.currentEpoch(), 1)
  await assert.rejects(staleDuringWait, StaleSecretSnapshotError)
  assert.deepEqual(order, ['permit-1-start', 'permit-1-end', 'register-secret'])
  assert.equal(await gate.withWritePermit(1, async () => 'fresh'), 'fresh')
})

// Value: protects=Cycle 0172 Task 3 ensureDurableDirectory syncs ancestor chain even when directories already existed before this process arrived; fails_when=existing directories throw or fail to become durable; no_claim=kernel disk-controller durability guarantees
test('ensureDurableDirectory succeeds for both newly created and pre-existing nested directories', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'codebook-durable-'))
  context.after(() => removeTestFolder(root))
  const nested = join(root, 'a', 'b', 'c')

  // Act & Assert
  await assert.doesNotReject(() => ensureDurableDirectory(nested, root))
  await assert.doesNotReject(() => ensureDurableDirectory(nested, root))
})

// Value: protects=Cycle 0172 Codex Round 12 P1 #8: an interrupted commit where <studyId>.commit.json exists with archive already materialized and meta/context still staged resolves consistently on read and rolls forward cleanly on next lock; fails_when=readers reject the partial-rename state or lose the committed study/context; no_claim=power-loss hardware testing
test('interrupted <studyId>.commit.json with mixed canonical and staged members resolves consistently on read and rolls forward under lock', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-commit-ptr-'))
  context.after(() => removeTestFolder(directory))
  const study = createOperationsStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  const recordings = new RecordingStore(directory, study.workspaceKey)
  const started = await recordings.start(
    recordingBindingOf(study),
    0,
    CROSS_RUNTIME_RECORDING_VERSION,
  )
  const staged = await library.prepareStudyUnderLock(study, {
    revision: 1,
    recordingDirectory: started.directory,
  })
  const builtContext = buildRecordingContext(
    staged.study,
    [],
    1,
    new Set<string>(),
  )
  const savedContext = await recordings.saveContext(builtContext, {
    underLock: true,
    stageFile: 'context.staged.1.json',
    expectedArchive: staged.study,
  })
  const pointer: StudyCommitPointer = {
    version: 1,
    studyId: study.id,
    workspaceKey: study.workspaceKey,
    revision: 1,
    studyVersion: staged.study.version,
    archiveFile: staged.archiveFile,
    stagedArchiveFile: staged.stagedArchiveFile,
    archiveHash: staged.archiveHash,
    archiveByteLength: staged.archiveByteLength,
    metadataFile: staged.metadataFile,
    stagedMetadataFile: staged.stagedMetadataFile,
    metadataHash: staged.metadataHash,
    recordingDirectory: `recordings.v3/${study.id}`,
    contextFile: RECORDING_CONTEXT_FILE,
    stagedContextFile: 'context.staged.1.json',
    contextHash: savedContext.hash,
  }
  await writeCommitPointer(directory, pointer)
  // Simulate crash right after renaming archiveFile to canonical, before renaming metadataFile and contextFile.
  await rename(
    join(directory, staged.stagedArchiveFile),
    join(directory, staged.archiveFile),
  )

  // Act: read BEFORE roll-forward happens
  const listedBefore = await library.list()
  const readStudyBefore = await library.readStudy(study.id)
  const readContextBefore = await recordings.readContext(
    study.id,
    savedContext.hash,
  )

  // Roll forward under lock
  await recoverCommittedPointersUnderLock(directory, study.workspaceKey)
  const pointerAfter = await readFile(
    commitPointerPath(directory, study.id),
    'utf8',
  ).catch(() => undefined)
  const readStudyAfter = await library.readStudy(study.id)
  const readContextAfter = await recordings.readContext(
    study.id,
    savedContext.hash,
  )

  // Assert
  assert.deepEqual(
    listedBefore.map((entry) => [entry.id, entry.format, entry.metadata]),
    [[study.id, 'v8', 'validated']],
  )
  assert.equal(readStudyBefore.id, study.id)
  assert.equal(readContextBefore.hash, savedContext.hash)
  assert.equal(pointerAfter, undefined)
  assert.equal(readStudyAfter.id, study.id)
  assert.equal(readContextAfter.hash, savedContext.hash)
})

// Value: protects=Cycle 0172 Task 3 fail-closed behavior on corrupt <studyId>.commit.json or missing staged+canonical members without silently repairing or hiding the study; fails_when=a corrupt pointer falls back to stale canonical bytes or drops out of list(); no_claim=user-initiated deletion
test('corrupt or missing-member <studyId>.commit.json fails closed on read without mutating disk', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-corrupt-ptr-'))
  context.after(() => removeTestFolder(directory))
  const study = createOperationsStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  const staged = await library.prepareStudyUnderLock(study, { revision: 1 })
  const pointer: StudyCommitPointer = {
    version: 1,
    studyId: study.id,
    workspaceKey: study.workspaceKey,
    revision: 1,
    studyVersion: staged.study.version,
    archiveFile: staged.archiveFile,
    stagedArchiveFile: staged.stagedArchiveFile,
    archiveHash: staged.archiveHash,
    archiveByteLength: staged.archiveByteLength,
    metadataFile: staged.metadataFile,
    stagedMetadataFile: staged.stagedMetadataFile,
    metadataHash: staged.metadataHash,
  }
  await writeCommitPointer(directory, pointer)
  // Delete the staged archive so neither canonical nor staged matches archiveHash.
  await unlink(join(directory, staged.stagedArchiveFile))

  // Act & Assert
  const listed = await library.list()
  assert.equal(listed.length, 1)
  assert.equal(listed[0]?.id, study.id)
  await assert.rejects(() => library.readStudy(study.id))
  // Pointer stays untouched on disk after read failure.
  assert.ok(await readFile(commitPointerPath(directory, study.id), 'utf8'))

  // Corrupt pointer JSON also fails closed.
  await writeFile(commitPointerPath(directory, study.id), '{not-valid-json')
  await assert.rejects(() => library.readStudy(study.id))
})

// Value: protects=Cycle 0172 Codex Round 12 P1 #6 & #7: RecordingStore.readContext resolves against verified-archive.json and retained older-format archives, and RecordingStore.read allows verified-archive.json and context.staged.<rev>.json in inventory; fails_when=replay fails with an unknown-file error or integrity mismatch for a legitimately retained context; no_claim=capacity overflow eviction
test('RecordingStore.readContext resolves verified-archive.json and retained older-format archives while RecordingStore.read allows transaction files', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-verified-arch-'))
  context.after(() => removeTestFolder(directory))
  const study = createOperationsStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  const recordings = new RecordingStore(directory, study.workspaceKey)
  const started = await recordings.start(
    recordingBindingOf(study),
    0,
    CROSS_RUNTIME_RECORDING_VERSION,
  )
  await library.saveStudy(study)
  const priorArchive = await library.readStudy(study.id)
  const priorContext = buildRecordingContext(
    priorArchive,
    [],
    1,
    new Set<string>(),
  )
  const savedContext = await recordings.saveContext(priorContext)
  // Retain verified-archive.json beside a staged context file, then advance the canonical study to Format 28!
  await writeFile(
    join(started.directory, RECORDING_VERIFIED_ARCHIVE_FILE),
    JSON.stringify(priorArchive),
  )
  await writeFile(
    join(started.directory, 'context.staged.9.json'),
    JSON.stringify(priorContext),
  )
  const advancedArchive = {
    ...priorArchive,
    version: 28 as const,
    observations: priorArchive.observations.map((observation, index) =>
      index === 0
        ? {
            ...observation,
            interpretations: [
              ...observation.interpretations,
              {
                id: '77777777-7777-4777-8777-777777777777',
                text: 'Advanced explanation.',
                facts: [{ inspectionIndex: 0, redacted: true as const }],
                createdAt: '2026-12-10T00:00:05.000Z',
              },
            ],
          }
        : observation,
    ),
  }
  await library.saveStudy(advancedArchive)

  // Act
  const verifiedRead = await recordings.readContext(study.id, savedContext.hash)
  const fullRecording = await recordings.read(study.id)

  // Assert
  assert.equal(verifiedRead.hash, savedContext.hash)
  assert.equal(
    verifiedRead.context.studyHash,
    sha256(JSON.stringify(priorArchive)),
  )
  assert.equal(fullRecording.header.studyId, study.id)

  // Removing verified-archive.json STILL resolves via retained older `.study.v8.json` archive!
  await unlink(join(started.directory, RECORDING_VERIFIED_ARCHIVE_FILE))
  const olderArchiveRead = await recordings.readContext(
    study.id,
    savedContext.hash,
  )
  assert.equal(olderArchiveRead.hash, savedContext.hash)
})

// Value: protects=Cycle 0172 Task 3 readWithCommitConsistency drift-on-throw retry loop: a transient mismatch caused by a concurrent commit during canonical fallback retries cleanly and returns the consistent post-commit value; fails_when=the first transient read error escapes instead of retrying on observed stat drift; no_claim=concurrent cross-process OS scheduling
test('readWithCommitConsistency retries on canonical drift-on-throw and succeeds once stats stabilize', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-drift-retry-'))
  context.after(() => removeTestFolder(directory))
  const study = createOperationsStudy()
  const archivePath = join(directory, `${study.id}.study.v8.json`)
  await writeFile(archivePath, '{"revision":1}')
  let attempts = 0

  // Act
  const result = await readWithCommitConsistency({
    learningDirectory: directory,
    studyId: study.id,
    workspaceKey: study.workspaceKey,
    resolvePaths: async () => ({ archivePath }),
    readFromPointer: async () => 'from-pointer',
    readCanonical: async () => {
      attempts += 1
      if (attempts === 1) {
        // Simulate concurrent commit rewriting the file while attempt 1 read a torn pair.
        await writeFile(archivePath, '{"revision":2,"longer":true}')
        throw new Error('Transient torn read')
      }
      return 'consistent-revision-2'
    },
  })

  // Assert
  assert.equal(attempts, 2)
  assert.equal(result, 'consistent-revision-2')
})

// Value: protects=Cycle 0172 Task 3 lock-held writer non-deadlock guarantee: prepareStudyUnderLock + saveContext({ underLock: true }) + materializeCommitPointerUnderLock complete while a concurrent RecordingStore.start() awaits the same storage lock; fails_when=nested lock acquisition or this.writes queueing deadlocks; no_claim=multi-process lock timeout
test('lock-held staging and commit complete without deadlocking a concurrent RecordingStore.start()', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-nondeadlock-'))
  context.after(() => removeTestFolder(directory))
  const studyA = createOperationsStudy()
  const instanceB = '33333333-3333-4333-8333-333333333333'
  const runB = '44444444-4444-4444-8444-444444444444'
  const studyB = {
    ...createOperationsStudy(),
    instanceId: instanceB,
    runId: runB,
    id: `${instanceB}_${runB}`,
  }
  const library = new LearningLibrary(directory, studyA.workspaceKey)
  const recordings = new RecordingStore(directory, studyA.workspaceKey)
  const startedA = await recordings.start(
    recordingBindingOf(studyA),
    0,
    CROSS_RUNTIME_RECORDING_VERSION,
  )

  // Act: while holding the storage lock, start studyB concurrently so its `this.writes` + lock queue waits, then stage & materialize studyA via lock-held paths!
  let concurrentStart: ReturnType<RecordingStore['start']> | undefined
  let savedContextHash = ''
  await withStorageLock(directory, async () => {
    concurrentStart = recordings.start(
      recordingBindingOf(studyB),
      10,
      CROSS_RUNTIME_RECORDING_VERSION,
    )
    const staged = await library.prepareStudyUnderLock(studyA, {
      revision: 1,
      recordingDirectory: startedA.directory,
    })
    const builtContext = buildRecordingContext(
      staged.study,
      [],
      1,
      new Set<string>(),
    )
    const savedContext = await recordings.saveContext(builtContext, {
      underLock: true,
      stageFile: 'context.staged.1.json',
      expectedArchive: staged.study,
    })
    savedContextHash = savedContext.hash
    const pointer: StudyCommitPointer = {
      version: 1,
      studyId: studyA.id,
      workspaceKey: studyA.workspaceKey,
      revision: 1,
      studyVersion: staged.study.version,
      archiveFile: staged.archiveFile,
      stagedArchiveFile: staged.stagedArchiveFile,
      archiveHash: staged.archiveHash,
      archiveByteLength: staged.archiveByteLength,
      metadataFile: staged.metadataFile,
      stagedMetadataFile: staged.stagedMetadataFile,
      metadataHash: staged.metadataHash,
      recordingDirectory: `recordings.v3/${studyA.id}`,
      contextFile: RECORDING_CONTEXT_FILE,
      stagedContextFile: 'context.staged.1.json',
      contextHash: savedContext.hash,
    }
    await writeCommitPointer(directory, pointer)
    await materializeCommitPointerUnderLock(directory, pointer)
  })
  const startedB = await concurrentStart!

  // Assert
  assert.equal(startedB.header.studyId, studyB.id)
  assert.equal((await library.readStudy(studyA.id)).id, studyA.id)
  assert.equal(
    (await recordings.readContext(studyA.id, savedContextHash)).hash,
    savedContextHash,
  )
})
