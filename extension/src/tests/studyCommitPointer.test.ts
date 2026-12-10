import assert from 'node:assert/strict'
import {
  chmod,
  mkdtemp,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  CROSS_RUNTIME_RECORDING_VERSION,
  RECORDING_CONTEXT_FILE,
} from '../constants'
import { EvidenceIntegrityError, NewerStudyFormatError } from '../errors'
import { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { ensureDurableDirectory } from '../utils/ensureDurableDirectory'
import {
  runUnderSecretWriteGate,
  SecretWriteGate,
  StaleSecretSnapshotError,
} from '../utils/secretWriteGate'
import {
  assertRealRecordingDirectory,
  commitPointerPath,
  materializeCommitPointerUnderLock,
  newerCommitPointerVersionOf,
  readCommitPointerIfPresent,
  readWithCommitConsistency,
  RECORDING_VERIFIED_ARCHIVE_FILE,
  recoverCommittedPointersUnderLock,
  resolveCommitMember,
  type StudyCommitPointer,
  writeCommitPointer,
} from '../utils/studyCommitPointer'
import { withStorageLock } from '../utils/withStorageLock'

import {
  createLinkIfAllowed,
  LINK_NOT_ALLOWED,
} from './utils/createLinkIfAllowed'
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

// Value: protects=runUnderSecretWriteGate falls back without a control gate, retries on StaleSecretSnapshotError with merged window + local secrets, rethrows once attempts exhaust, and never retries unrelated errors; fails_when=fallback skips work, a stale epoch skips retry, retries past maxAttempts, or swallows a non-stale write error; no_claim=live browser file-system scheduling
test('runUnderSecretWriteGate handles standalone fallback, retries stale epochs with refreshed secrets, and stops at the attempt cap or non-stale errors', async () => {
  // Arrange
  let epoch = 0
  const windowSecrets = new Set<string>(['first-value'])
  const seenOnWrite: string[][] = []

  // Act & Assert 0: standalone runs without both gate hooks use fallbackSecrets directly.
  await runUnderSecretWriteGate(
    undefined,
    new Set(['local-value']),
    () => new Set(['fallback-value']),
    3,
    async (secrets) => {
      seenOnWrite.push([...secrets].sort())
    },
  )
  await runUnderSecretWriteGate(
    {
      snapshotLearnerSecrets: () => ({ epoch: 0, secrets: new Set<string>() }),
    },
    new Set(),
    () => new Set(['partial-fallback']),
    3,
    async (secrets) => {
      seenOnWrite.push([...secrets].sort())
    },
  )
  assert.deepEqual(seenOnWrite, [['fallback-value'], ['partial-fallback']])
  seenOnWrite.length = 0

  // Act 1: first permit throws StaleSecretSnapshotError after a new secret enters; second succeeds with both secrets merged.
  await runUnderSecretWriteGate(
    {
      snapshotLearnerSecrets: () => ({
        epoch,
        secrets: new Set(windowSecrets),
      }),
      withSecretWritePermit: async (snap, work) => {
        if (snap.epoch === 0) {
          epoch = 1
          windowSecrets.add('second-value')
          throw new StaleSecretSnapshotError(0, 1)
        }
        await work()
      },
    },
    new Set(['local-value']),
    () => new Set(),
    3,
    async (secrets) => {
      seenOnWrite.push([...secrets].sort())
    },
  )

  // Assert 1
  assert.deepEqual(seenOnWrite, [
    ['first-value', 'local-value', 'second-value'],
  ])

  // Act & Assert 2: exhausting maxAttempts propagates StaleSecretSnapshotError.
  let exhaustedCalls = 0
  await assert.rejects(
    () =>
      runUnderSecretWriteGate(
        {
          snapshotLearnerSecrets: () => ({
            epoch: 0,
            secrets: new Set<string>(),
          }),
          withSecretWritePermit: async () => {
            exhaustedCalls += 1
            throw new StaleSecretSnapshotError(0, 1)
          },
        },
        new Set(),
        () => new Set(),
        2,
        async () => {},
      ),
    StaleSecretSnapshotError,
  )
  assert.equal(exhaustedCalls, 2)

  // Act & Assert 3: non-stale errors propagate on the first attempt without retrying.
  let nonStaleCalls = 0
  await assert.rejects(
    () =>
      runUnderSecretWriteGate(
        {
          snapshotLearnerSecrets: () => ({
            epoch: 0,
            secrets: new Set<string>(),
          }),
          withSecretWritePermit: async () => {
            nonStaleCalls += 1
            throw new Error('disk write failed')
          },
        },
        new Set(),
        () => new Set(),
        3,
        async () => {},
      ),
    /disk write failed/,
  )
  assert.equal(nonStaleCalls, 1)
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

// Value: protects=Cycle 0172 review fix (R3-P0-1): a single corrupt commit pointer does not block saving unrelated studies, preserves its own staged files, fails closed for its own targetStudyId, and can be deleted via LearningLibrary.removeStudy; fails_when=one corrupt pointer bricks the entire workspace or blocks its own removal; no_claim=OS Trash availability
test('corrupt commit pointer isolates per-study recovery without blocking unrelated writes or its own removal', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-corrupt-iso-'))
  context.after(() => removeTestFolder(directory))
  const corruptStudy = createOperationsStudy()
  const otherInstance = '55555555-5555-4555-8555-555555555555'
  const otherRun = '66666666-6666-4666-8666-666666666666'
  const healthyStudy = {
    ...corruptStudy,
    instanceId: otherInstance,
    runId: otherRun,
    id: `${otherInstance}_${otherRun}`,
    observations: corruptStudy.observations.map((obs) => ({
      ...obs,
      snapshotUri: obs.snapshotUri
        .replace(corruptStudy.instanceId, otherInstance)
        .replace(corruptStudy.runId, otherRun),
    })),
  }
  const library = new LearningLibrary(directory, corruptStudy.workspaceKey)
  await library.saveStudy(corruptStudy)
  const pointerFile = commitPointerPath(directory, corruptStudy.id)
  const stagedFile = join(directory, `${corruptStudy.id}.staged.9.archive.json`)
  await writeFile(pointerFile, '{corrupt-json')
  await writeFile(stagedFile, '{"preserved":true}')

  // Act 1: saving an unrelated healthy study succeeds while corruptStudy's staged file stays preserved.
  await library.saveStudy(healthyStudy)
  const healthyOnDisk = await library.readStudy(healthyStudy.id)
  const stagedStillExists = await readCommitPointerIfPresent(
    directory,
    corruptStudy.id,
  ).catch(() => 'corrupt-still-on-disk')

  // Act 2: targeting corruptStudy itself fails closed.
  await assert.rejects(
    () =>
      recoverCommittedPointersUnderLock(directory, corruptStudy.workspaceKey, {
        targetStudyId: corruptStudy.id,
      }),
    EvidenceIntegrityError,
  )

  // Act 3: removeStudy deletes corruptStudy cleanly (skipping pointer recovery for itself).
  const moved: string[] = []
  const removal = await library.removeStudy(corruptStudy.id, async (path) => {
    moved.push(path)
    await unlink(path)
  })

  // Assert
  assert.equal(healthyOnDisk.id, healthyStudy.id)
  assert.equal(stagedStillExists, 'corrupt-still-on-disk')
  assert.equal(removal.outcome, 'moved')
  assert.ok(moved.includes(pointerFile))
  assert.ok(moved.includes(stagedFile))
})

// Value: protects=Cycle 0172 review fixes (R3-P1-1, R3-P1-2, R3-P1-3, R3-P2-1): commit pointer schemas reject mismatched filenames, saveContext rejects invalid stageFile names, symlinks in recording directories fail closed, and concurrent pointer removal during readFromPointer retries cleanly; fails_when=foreign filenames or symlinks pass validation or concurrent unlink throws spurious EvidenceIntegrityError; no_claim=Windows junctions
test('commit pointer validates exact filenames, rejects recording symlinks and bad stageFile, and retries on concurrent pointer unlink', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-pointer-hardening-'))
  const outside = await mkdtemp(join(tmpdir(), 'codebook-symlink-outside-'))
  context.after(() => removeTestFolder(directory))
  context.after(() => removeTestFolder(outside))
  const study = createOperationsStudy()
  const recordings = new RecordingStore(directory, study.workspaceKey)
  await recordings.start(
    recordingBindingOf(study),
    0,
    CROSS_RUNTIME_RECORDING_VERSION,
  )
  const validContext = buildRecordingContext(study, [], 1, new Set<string>())

  // Assert 1: saveContext rejects traversal or non-staged stageFile names (R3-P2-1)
  await assert.rejects(
    () =>
      recordings.saveContext(validContext, {
        stageFile: '../escape.json',
      }),
    /Invalid staged recording context filename/i,
  )

  // Assert 2: writeCommitPointer rejects mismatched archiveFile / stagedArchiveFile (R3-P1-1)
  await assert.rejects(
    () =>
      writeCommitPointer(directory, {
        version: 1,
        studyId: study.id,
        workspaceKey: study.workspaceKey,
        revision: 1,
        studyVersion: study.version,
        archiveFile: 'progress.repository.json',
        stagedArchiveFile: `${study.id}.staged.1.archive.json`,
        archiveHash: sha256('a'),
        archiveByteLength: 1,
      }),
    /filenames must match/i,
  )

  // Assert 3 moved to its own symlink-capable test below using createLinkIfAllowed so unprivileged Windows runs skip only the symlink check.

  // Assert 4: commit pointer rejects missing metadata on checkpointed formats, combining contextFile + verifiedArchiveFile, or unused recordingDirectory (Red Team #3)
  await assert.rejects(
    () =>
      writeCommitPointer(directory, {
        version: 1,
        studyId: study.id,
        workspaceKey: study.workspaceKey,
        revision: 1,
        studyVersion: study.version,
        archiveFile: `${study.id}.study.v${study.version}.json`,
        stagedArchiveFile: `${study.id}.staged.1.archive.json`,
        archiveHash: sha256('archive'),
        archiveByteLength: 7,
      }),
    /Metadata commit pointer fields/i,
  )
  await assert.rejects(
    () =>
      writeCommitPointer(directory, {
        version: 1,
        studyId: study.id,
        workspaceKey: study.workspaceKey,
        revision: 1,
        studyVersion: study.version,
        archiveFile: `${study.id}.study.v${study.version}.json`,
        stagedArchiveFile: `${study.id}.staged.1.archive.json`,
        archiveHash: sha256('archive'),
        archiveByteLength: 7,
        metadataFile: `${study.id}.study.meta.v${study.version}.json`,
        stagedMetadataFile: `${study.id}.staged.1.meta.json`,
        metadataHash: sha256('meta'),
        recordingDirectory: `recordings.v3/${study.id}`,
      }),
    /Recording commit pointer fields/i,
  )

  // Assert 5: concurrent pointer unlink mid-readFromPointer retries cleanly onto canonical read (R3-P1-3)
  const pointer: StudyCommitPointer = {
    version: 1,
    studyId: study.id,
    workspaceKey: study.workspaceKey,
    revision: 1,
    studyVersion: study.version,
    archiveFile: `${study.id}.study.v${study.version}.json`,
    stagedArchiveFile: `${study.id}.staged.1.archive.json`,
    archiveHash: sha256('archive'),
    archiveByteLength: 7,
    metadataFile: `${study.id}.study.meta.v${study.version}.json`,
    stagedMetadataFile: `${study.id}.staged.1.meta.json`,
    metadataHash: sha256('meta'),
  }
  await writeCommitPointer(directory, pointer)
  let pointerReads = 0
  const result = await readWithCommitConsistency({
    learningDirectory: directory,
    studyId: study.id,
    workspaceKey: study.workspaceKey,
    resolvePaths: async () => ({}),
    readFromPointer: async () => {
      pointerReads += 1
      await unlink(commitPointerPath(directory, study.id))
      throw new EvidenceIntegrityError('Staged file renamed away mid-read')
    },
    readCanonical: async () => 'canonical-after-pointer-finished',
  })
  assert.equal(pointerReads, 1)
  assert.equal(result, 'canonical-after-pointer-finished')
})

// Value: protects=Cycle 0172 review fix (R3-P1-4): RecordingStore.readContext enforces catalog sidecar validation and propagates NewerStudyFormatError instead of falling back to an unverified primary archive; fails_when=a missing sidecar or newer-format archive is silently bypassed; no_claim=pointer-only reads covered separately
test('RecordingStore.readContext enforces sidecar validation and propagates NewerStudyFormatError', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-ctx-sidecar-'))
  context.after(() => removeTestFolder(directory))
  const study = createOperationsStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  const recordings = new RecordingStore(directory, study.workspaceKey)
  await recordings.start(
    recordingBindingOf(study),
    0,
    CROSS_RUNTIME_RECORDING_VERSION,
  )
  await library.saveStudy(study)
  const savedContext = await recordings.saveContext(
    buildRecordingContext(study, [], 1, new Set<string>()),
  )

  // Act & Assert 1: deleting the catalog sidecar causes readContext to refuse (never bypassing checkpoint.status === 'saved').
  await unlink(join(directory, `${study.id}.study.meta.v${study.version}.json`))
  await assert.rejects(
    () => recordings.readContext(study.id, savedContext.hash),
    /differs from the saved study checkpoint/i,
  )

  // Act & Assert 2: a newer-format archive beside the study propagates NewerStudyFormatError.
  await writeFile(
    join(directory, `${study.id}.study.v99.json`),
    JSON.stringify({ version: 99 }),
  )
  await assert.rejects(
    () => recordings.readContext(study.id, savedContext.hash),
    NewerStudyFormatError,
  )
})

// Value: protects=Pass 1 Codex Adv #4/#8/#10, Codex Struct #6/#7, Red Team #2/#3/#4, Adv Native #1/#2/#3/#7, Specialist #4/#5: same-hash archive re-commit preserves canonical mtimeMs across pointer and canonical reads; resolveCommitMember rechecks canonical after staged miss; reconcile() skips corrupt pointer-only and corrupt-pointer-beside-canonical studies; newerFormatOf protects unmaterialized newer-format pointer-only studies in removeStudy/studyFiles; downgrade pointers and forged non-ancestor verified-archive.json are rejected; abandoned staged contexts in pointer-free recording dirs are swept; fails_when=any of these crash-recovery or forward-compatibility invariants breaks; no_claim=OS power-loss simulation
test('same-hash re-commit, canonical recheck, reconcile isolation, newer-format pointer protection, lineage validation, and abandoned context sweep all hold', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-p1-storage-'))
  context.after(() => removeTestFolder(directory))
  const studyA = createOperationsStudy()
  const library = new LearningLibrary(directory, studyA.workspaceKey)
  const recordings = new RecordingStore(directory, studyA.workspaceKey)
  await library.saveStudy(studyA)
  await recordings.start(
    recordingBindingOf(studyA),
    0,
    CROSS_RUNTIME_RECORDING_VERSION,
  )
  const ctx1 = await recordings.saveContext(
    buildRecordingContext(studyA, [], 1, new Set<string>()),
  )

  // Act & Assert 1: same-hash archive re-commit keeps catalog modifiedMs exact on BOTH active pointer read and post-materialization canonical read!
  await new Promise((resolve) => setTimeout(resolve, 15))
  const stagedSame = await withStorageLock(directory, () =>
    library.prepareStudyUnderLock(studyA, { revision: 2 }),
  )
  const samePointer: StudyCommitPointer = {
    version: 1,
    studyId: studyA.id,
    workspaceKey: studyA.workspaceKey,
    revision: 2,
    studyVersion: stagedSame.study.version,
    archiveFile: stagedSame.archiveFile,
    stagedArchiveFile: stagedSame.stagedArchiveFile,
    archiveHash: stagedSame.archiveHash,
    archiveByteLength: stagedSame.archiveByteLength,
    metadataFile: stagedSame.metadataFile,
    stagedMetadataFile: stagedSame.stagedMetadataFile,
    metadataHash: stagedSame.metadataHash,
  }
  await writeCommitPointer(directory, samePointer)
  const whilePointerListed = (await library.list()).find(
    (entry) => entry.id === studyA.id,
  )
  assert.equal(whilePointerListed?.metadata, 'validated')
  await withStorageLock(directory, () =>
    materializeCommitPointerUnderLock(directory, samePointer),
  )
  const afterMaterializeListed = (await library.list()).find(
    (entry) => entry.id === studyA.id,
  )
  const afterMaterializeCheckpoint = await library.readCheckpoint(studyA.id)
  assert.equal(afterMaterializeListed?.metadata, 'validated')
  assert.equal(afterMaterializeCheckpoint.status, 'saved')
  // Unused staged archive copy is cleaned up after Barrier 4.
  const leftoverStaged = await readFile(
    join(directory, stagedSame.stagedArchiveFile),
  ).catch(() => undefined)
  assert.equal(leftoverStaged, undefined)

  // Act & Assert 2: resolveCommitMember succeeds when canonical holds committed bytes even when staged path does not exist.
  const resolved = await resolveCommitMember(
    join(directory, stagedSame.archiveFile),
    join(directory, `${studyA.id}.staged.999.archive.json`),
    stagedSame.archiveHash,
    1024 * 1024,
  )
  assert.equal(resolved.source, 'canonical')

  // Act & Assert 3: RecordingStore.matchArchiveForContext rejects a forged verified-archive.json that is not a monotonic ancestor of primary!
  const forgedStudy = {
    ...studyA,
    createdAt: '2020-01-01T00:00:00.000Z',
  }
  const forgedBytes = JSON.stringify(forgedStudy)
  await writeFile(
    join(
      directory,
      'recordings.v3',
      studyA.id,
      RECORDING_VERIFIED_ARCHIVE_FILE,
    ),
    forgedBytes,
  )
  const forgedContext = buildRecordingContext(
    forgedStudy,
    [],
    9,
    new Set<string>(),
  )
  await writeFile(
    join(directory, 'recordings.v3', studyA.id, RECORDING_CONTEXT_FILE),
    JSON.stringify(forgedContext),
  )
  await assert.rejects(
    () => recordings.readContext(studyA.id),
    /differs from the saved study checkpoint/i,
  )
  // Restore valid context & remove forged verified-archive.json.
  await unlink(
    join(
      directory,
      'recordings.v3',
      studyA.id,
      RECORDING_VERIFIED_ARCHIVE_FILE,
    ),
  )
  await writeFile(
    join(directory, 'recordings.v3', studyA.id, RECORDING_CONTEXT_FILE),
    JSON.stringify(ctx1.context),
  )

  // Act & Assert 4: abandoned context.staged.<rev>.json in a pointer-free recording directory is swept by global recovery!
  const abandonedStagePath = join(
    directory,
    'recordings.v3',
    studyA.id,
    'context.staged.42.json',
  )
  await writeFile(abandonedStagePath, '{}')
  await withStorageLock(directory, () =>
    recoverCommittedPointersUnderLock(directory, studyA.workspaceKey),
  )
  const swept = await readFile(abandonedStagePath).catch(() => undefined)
  assert.equal(swept, undefined)

  // Act & Assert 5: corrupt pointer-only study does NOT crash reconcile(), and healthy sibling study is still repaired!
  const corruptOnlyId =
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  await writeFile(commitPointerPath(directory, corruptOnlyId), '{corrupt')
  await unlink(
    join(directory, `${studyA.id}.study.meta.v${studyA.version}.json`),
  )
  await library.reconcile()
  const repairedCheckpoint = await library.readCheckpoint(studyA.id)
  assert.equal(repairedCheckpoint.status, 'saved')
  await unlink(commitPointerPath(directory, corruptOnlyId))

  // Act & Assert 6: unmaterialized newer-format commit pointer (v29) is untouched by recovery and refuses removeStudy + studyFiles with NewerStudyFormatError!
  const newerId =
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc_dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const newerStagedArchive = `${newerId}.staged.1.archive.json`
  const newerStagedMeta = `${newerId}.staged.1.meta.json`
  await writeFile(join(directory, newerStagedArchive), '{"version":29}')
  await writeFile(join(directory, newerStagedMeta), '{"version":29}')
  await writeCommitPointer(directory, {
    version: 1,
    studyId: newerId,
    workspaceKey: studyA.workspaceKey,
    revision: 1,
    studyVersion: 29,
    archiveFile: `${newerId}.study.v29.json`,
    stagedArchiveFile: newerStagedArchive,
    archiveHash: sha256('{"version":29}'),
    archiveByteLength: 14,
    metadataFile: `${newerId}.study.meta.v29.json`,
    stagedMetadataFile: newerStagedMeta,
    metadataHash: sha256('{"version":29}'),
  })
  await withStorageLock(directory, () =>
    recoverCommittedPointersUnderLock(directory, studyA.workspaceKey),
  )
  assert.ok(
    await readCommitPointerIfPresent(directory, newerId, studyA.workspaceKey),
  )
  await assert.rejects(() => library.studyFiles(newerId), NewerStudyFormatError)
  const removal = await library.removeStudy(newerId, async () => {
    throw new Error('moveToTrash must never be called for newer pointer study')
  })
  assert.equal(removal.outcome, 'nothing-moved')
  assert.match(removal.cause, /newer/i)

  // Act & Assert 7: a lower-version downgrade commit pointer against existing canonical studyA is rejected on recovery and read!
  const downgradeStagedArchive = `${studyA.id}.staged.9.archive.json`
  const downgradeStagedMeta = `${studyA.id}.staged.9.meta.json`
  const downgradeArchiveBytes = JSON.stringify({ ...studyA, version: 6 })
  const downgradeMetaBytes = JSON.stringify({ version: 6 })
  await writeFile(
    join(directory, downgradeStagedArchive),
    downgradeArchiveBytes,
  )
  await writeFile(join(directory, downgradeStagedMeta), downgradeMetaBytes)
  await writeCommitPointer(directory, {
    version: 1,
    studyId: studyA.id,
    workspaceKey: studyA.workspaceKey,
    revision: 9,
    studyVersion: 6,
    archiveFile: `${studyA.id}.study.v6.json`,
    stagedArchiveFile: downgradeStagedArchive,
    archiveHash: sha256(downgradeArchiveBytes),
    archiveByteLength: Buffer.byteLength(downgradeArchiveBytes),
    metadataFile: `${studyA.id}.study.meta.v6.json`,
    stagedMetadataFile: downgradeStagedMeta,
    metadataHash: sha256(downgradeMetaBytes),
  })
  await assert.rejects(
    () =>
      withStorageLock(directory, () =>
        recoverCommittedPointersUnderLock(directory, studyA.workspaceKey, {
          targetStudyId: studyA.id,
        }),
      ),
    EvidenceIntegrityError,
  )
  await assert.rejects(() => library.readStudy(studyA.id))
  const downgradeListed = (await library.list()).find(
    (entry) => entry.id === studyA.id,
  )
  assert.equal(downgradeListed?.outcome, 'unverified')
  await unlink(commitPointerPath(directory, studyA.id))
})

// Value: protects=Pass 2 Codex Adv #1/#2/#3, Codex Struct P1-1, Specialist #2/#3, Red Team #3/#4/#7, Adv Native #2/#4: pointer recovery and pointer-backed reads reject same-format archive rollbacks, same-revision divergent context overwrites, higher-revision context history drops, forged catalog metadata, and non-regular canonical context.json; future version > 1 and extended version:1 studyVersion > 28 pointers classify as NewerStudyFormatError / format:'newer' across recovery, list, readStudy, studyFiles, and removeStudy; and unreadable EACCES pointers propagate I/O errors before deletion; fails_when=any rollback, forged metadata, future-pointer misclassification, or unreadable-pointer deletion succeeds; no_claim=Windows ACL semantics
test('pointer recovery and reads reject same-format rollbacks, forged metadata, divergent contexts, and classify future or unreadable pointers safely', async (context) => {
  // Arrange: commit a study with two valid checkpoints (rev 1 -> rev 2 appending a second interpretation on obs 0) so rev 1 is a valid same-format rollback candidate.
  const directory = await mkdtemp(join(tmpdir(), 'codebook-p2-pointer-'))
  context.after(() => removeTestFolder(directory))
  const baseStudy = createOperationsStudy()
  const firstObs = baseStudy.observations[0]!
  const priorInterp = firstObs.interpretations[0]!
  const fullStudy = {
    ...baseStudy,
    observations: baseStudy.observations.map((obs, index) =>
      index === 0
        ? {
            ...obs,
            interpretations: [
              ...obs.interpretations,
              {
                ...priorInterp,
                id: '99999999-9999-4999-8999-999999999999',
                text: 'Second explanation advancing the same-format study checkpoint.',
              },
            ],
          }
        : obs,
    ),
  }
  const library = new LearningLibrary(directory, fullStudy.workspaceKey)
  const recordings = new RecordingStore(directory, fullStudy.workspaceKey)
  await recordings.start(
    recordingBindingOf(fullStudy),
    0,
    CROSS_RUNTIME_RECORDING_VERSION,
  )
  const stagedRev1 = await withStorageLock(directory, () =>
    library.prepareStudyUnderLock(baseStudy, { revision: 1 }),
  )
  await library.saveStudy(fullStudy)
  const rev2Context = buildRecordingContext(fullStudy, [], 2, new Set<string>())
  const savedRev2Context = await recordings.saveContext(rev2Context)
  const recordingSubdir = `recordings.v${CROSS_RUNTIME_RECORDING_VERSION}/${fullStudy.id}`
  const recordingDir = join(directory, recordingSubdir)

  // Act & Assert 1: same-format rollback pointer (rev 1 staged against canonical rev 2) is rejected by BOTH recovery AND pointer-backed reads (`readStudy`, `readCheckpoint`, `list`).
  const rollbackPointer: StudyCommitPointer = {
    version: 1,
    studyId: fullStudy.id,
    workspaceKey: fullStudy.workspaceKey,
    revision: 1,
    studyVersion: stagedRev1.study.version,
    archiveFile: stagedRev1.archiveFile,
    stagedArchiveFile: stagedRev1.stagedArchiveFile,
    archiveHash: stagedRev1.archiveHash,
    archiveByteLength: stagedRev1.archiveByteLength,
    metadataFile: stagedRev1.metadataFile,
    stagedMetadataFile: stagedRev1.stagedMetadataFile,
    metadataHash: stagedRev1.metadataHash,
  }
  await writeCommitPointer(directory, rollbackPointer)
  await assert.rejects(
    () =>
      withStorageLock(directory, () =>
        materializeCommitPointerUnderLock(directory, rollbackPointer),
      ),
    EvidenceIntegrityError,
  )
  await assert.rejects(
    () => library.readStudy(fullStudy.id),
    EvidenceIntegrityError,
  )
  await assert.rejects(
    () => library.readCheckpoint(fullStudy.id),
    EvidenceIntegrityError,
  )
  const rollbackListEntry = (await library.list()).find(
    (entry) => entry.id === fullStudy.id,
  )
  assert.equal(rollbackListEntry?.outcome, 'unverified')
  await unlink(commitPointerPath(directory, fullStudy.id))

  // Act & Assert 2: forged staged metadata beside valid canonical archive hash (both `{ version: 99 }` and schema-valid forged outcome/archive.hash) is rejected consistently by recovery, readCheckpoint, AND library.list (never certified validated or misclassified as newer).
  const canonicalArchiveBytes = await readFile(
    join(directory, `${fullStudy.id}.study.v${fullStudy.version}.json`),
  )
  const forgedMetaFile = `${fullStudy.id}.staged.3.meta.json`
  const forgedMetaBytes = JSON.stringify({ version: 99 })
  await writeFile(join(directory, forgedMetaFile), forgedMetaBytes)
  const forgedMetaPointer: StudyCommitPointer = {
    version: 1,
    studyId: fullStudy.id,
    workspaceKey: fullStudy.workspaceKey,
    revision: 3,
    studyVersion: fullStudy.version,
    archiveFile: `${fullStudy.id}.study.v${fullStudy.version}.json`,
    stagedArchiveFile: `${fullStudy.id}.staged.3.archive.json`,
    archiveHash: sha256(canonicalArchiveBytes),
    archiveByteLength: canonicalArchiveBytes.length,
    metadataFile: `${fullStudy.id}.study.meta.v${fullStudy.version}.json`,
    stagedMetadataFile: forgedMetaFile,
    metadataHash: sha256(forgedMetaBytes),
  }
  await writeCommitPointer(directory, forgedMetaPointer)
  await assert.rejects(
    () =>
      withStorageLock(directory, () =>
        materializeCommitPointerUnderLock(directory, forgedMetaPointer),
      ),
    EvidenceIntegrityError,
  )
  const forgedV99List = (await library.list()).find(
    (entry) => entry.id === fullStudy.id,
  )
  assert.equal(forgedV99List?.outcome, 'unverified')
  assert.notEqual(forgedV99List?.format, 'newer')
  const forgedV99Checkpoint = await library.readCheckpoint(fullStudy.id)
  assert.equal(forgedV99Checkpoint.status, 'failed')
  await unlink(commitPointerPath(directory, fullStudy.id))

  // Schema-valid forged staged metadata with matching archive size/mtime but forged finalOutcome & archive.hash is rejected by recovery, list(), and readCheckpoint()!
  const canonicalMetaOriginal = JSON.parse(
    await readFile(
      join(directory, `${fullStudy.id}.study.meta.v${fullStudy.version}.json`),
      'utf8',
    ),
  ) as Record<string, unknown>
  const forgedValidMetaFile = `${fullStudy.id}.staged.4.meta.json`
  const forgedValidMetaBytes = JSON.stringify({
    ...canonicalMetaOriginal,
    finalOutcome: 'not-demonstrated',
    archive: {
      ...(canonicalMetaOriginal.archive as Record<string, unknown>),
      hash: '0'.repeat(64),
    },
  })
  await writeFile(join(directory, forgedValidMetaFile), forgedValidMetaBytes)
  const forgedValidMetaPointer: StudyCommitPointer = {
    ...forgedMetaPointer,
    revision: 4,
    stagedArchiveFile: `${fullStudy.id}.staged.4.archive.json`,
    stagedMetadataFile: forgedValidMetaFile,
    metadataHash: sha256(forgedValidMetaBytes),
  }
  await writeCommitPointer(directory, forgedValidMetaPointer)
  await assert.rejects(
    () =>
      withStorageLock(directory, () =>
        materializeCommitPointerUnderLock(directory, forgedValidMetaPointer),
      ),
    EvidenceIntegrityError,
  )
  const forgedValidList = (await library.list()).find(
    (entry) => entry.id === fullStudy.id,
  )
  assert.equal(forgedValidList?.outcome, 'unverified')
  const forgedValidCheckpoint = await library.readCheckpoint(fullStudy.id)
  assert.equal(forgedValidCheckpoint.status, 'failed')
  await unlink(commitPointerPath(directory, fullStudy.id))

  // Act & Assert 3: same-revision divergent staged context, higher-revision context dropping prior pausedIntervals/phases, and mismatched pointer context archive are rejected by BOTH recovery AND RecordingStore.readContext pointer read.
  const divergentContext = {
    ...savedRev2Context.context,
    phases: savedRev2Context.context.phases.map((phase, index) =>
      index === 0 ? { ...phase, reason: 'divergent-same-revision' } : phase,
    ),
  }
  const divergentContextFile = 'context.staged.2.json'
  const divergentContextBytes = Buffer.from(JSON.stringify(divergentContext))
  await writeFile(
    join(recordingDir, divergentContextFile),
    divergentContextBytes,
  )
  const canonicalMetaBytes = await readFile(
    join(directory, `${fullStudy.id}.study.meta.v${fullStudy.version}.json`),
  )
  const divergentCtxPointer: StudyCommitPointer = {
    version: 1,
    studyId: fullStudy.id,
    workspaceKey: fullStudy.workspaceKey,
    revision: 2,
    studyVersion: fullStudy.version,
    archiveFile: `${fullStudy.id}.study.v${fullStudy.version}.json`,
    stagedArchiveFile: `${fullStudy.id}.staged.2.archive.json`,
    archiveHash: sha256(canonicalArchiveBytes),
    archiveByteLength: canonicalArchiveBytes.length,
    metadataFile: `${fullStudy.id}.study.meta.v${fullStudy.version}.json`,
    stagedMetadataFile: `${fullStudy.id}.staged.2.meta.json`,
    metadataHash: sha256(canonicalMetaBytes),
    recordingDirectory: recordingSubdir,
    contextFile: RECORDING_CONTEXT_FILE,
    stagedContextFile: divergentContextFile,
    contextHash: sha256(divergentContextBytes),
  }
  await writeCommitPointer(directory, divergentCtxPointer)
  await assert.rejects(
    () =>
      withStorageLock(directory, () =>
        materializeCommitPointerUnderLock(directory, divergentCtxPointer),
      ),
    EvidenceIntegrityError,
  )
  await assert.rejects(
    () => recordings.readContext(fullStudy.id),
    EvidenceIntegrityError,
  )
  await unlink(commitPointerPath(directory, fullStudy.id))

  // Higher-revision context (historyRevision: 3) that alters prior interpretationAvailability is rejected by BOTH recovery AND pointer read!
  const droppedHistoryContext = {
    ...savedRev2Context.context,
    historyRevision: 3,
    interpretationAvailability:
      savedRev2Context.context.interpretationAvailability.map((entry, index) =>
        index === 0
          ? { ...entry, elapsedMs: fullStudy.observations[0]!.elapsedMs + 500 }
          : entry,
      ),
  }
  const droppedHistoryFile = 'context.staged.3.json'
  const droppedHistoryBytes = Buffer.from(JSON.stringify(droppedHistoryContext))
  await writeFile(join(recordingDir, droppedHistoryFile), droppedHistoryBytes)
  const droppedHistoryPointer: StudyCommitPointer = {
    ...divergentCtxPointer,
    revision: 3,
    stagedArchiveFile: `${fullStudy.id}.staged.3.archive.json`,
    stagedMetadataFile: `${fullStudy.id}.staged.3.meta.json`,
    stagedContextFile: droppedHistoryFile,
    contextHash: sha256(droppedHistoryBytes),
  }
  await writeCommitPointer(directory, droppedHistoryPointer)
  await assert.rejects(
    () =>
      withStorageLock(directory, () =>
        materializeCommitPointerUnderLock(directory, droppedHistoryPointer),
      ),
    EvidenceIntegrityError,
  )
  await assert.rejects(
    () => recordings.readContext(fullStudy.id),
    EvidenceIntegrityError,
  )
  await unlink(commitPointerPath(directory, fullStudy.id))

  // Schema-valid version:1 studyVersion:29 pointer on recordings.v3 throws NewerStudyFormatError (not ZodError) in RecordingStore.readContext!
  const validFutureV1Id =
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee_ffffffff-ffff-4fff-8fff-ffffffffffff'
  await writeCommitPointer(directory, {
    version: 1,
    studyId: validFutureV1Id,
    workspaceKey: fullStudy.workspaceKey,
    revision: 1,
    studyVersion: 29,
    archiveFile: `${validFutureV1Id}.study.v29.json`,
    stagedArchiveFile: `${validFutureV1Id}.staged.1.archive.json`,
    archiveHash: sha256('{"version":29}'),
    archiveByteLength: 14,
    metadataFile: `${validFutureV1Id}.study.meta.v29.json`,
    stagedMetadataFile: `${validFutureV1Id}.staged.1.meta.json`,
    metadataHash: sha256('{"version":29}'),
    recordingDirectory: `recordings.v3/${validFutureV1Id}`,
    contextFile: RECORDING_CONTEXT_FILE,
    stagedContextFile: 'context.staged.1.json',
    contextHash: sha256('{"version":3}'),
  })
  await assert.rejects(
    () => recordings.readContext(validFutureV1Id),
    (error: unknown) =>
      error instanceof NewerStudyFormatError && error.savedFormat === 29,
  )
  await unlink(commitPointerPath(directory, validFutureV1Id))

  // Act & Assert 4: future version: 2 pointer AND extended version: 1 studyVersion: 29 pointer (with new field + recordings.v4) classify as NewerStudyFormatError / format:'newer' everywhere and never delete.
  const futureV2Id =
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const extendedV1Id =
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc_dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  await writeFile(
    commitPointerPath(directory, futureV2Id),
    JSON.stringify({
      version: 2,
      studyId: futureV2Id,
      workspaceKey: fullStudy.workspaceKey,
      studyVersion: 30,
      extraField: true,
    }),
  )
  await writeFile(
    commitPointerPath(directory, extendedV1Id),
    JSON.stringify({
      version: 1,
      studyId: extendedV1Id,
      workspaceKey: fullStudy.workspaceKey,
      revision: 1,
      studyVersion: 29,
      recordingDirectory: `recordings.v4/${extendedV1Id}`,
      extraFutureField: 'v29-only',
    }),
  )
  for (const [id, expectedVersion] of [
    [futureV2Id, 30],
    [extendedV1Id, 29],
  ] as const) {
    await assert.rejects(
      () =>
        withStorageLock(directory, () =>
          recoverCommittedPointersUnderLock(directory, fullStudy.workspaceKey, {
            targetStudyId: id,
          }),
        ),
      (error: unknown) =>
        error instanceof NewerStudyFormatError &&
        error.savedFormat === expectedVersion,
    )
    await assert.rejects(() => library.readStudy(id), NewerStudyFormatError)
    await assert.rejects(() => library.studyFiles(id), NewerStudyFormatError)
    const listed = (await library.list()).find((entry) => entry.id === id)
    assert.equal(listed?.format, 'newer')
    const removal = await library.removeStudy(id, async () => {
      throw new Error('moveToTrash must never run for future pointer')
    })
    assert.equal(removal.outcome, 'nothing-moved')
  }

  // Act & Assert 5 (POSIX): unreadable EACCES commit pointer propagates I/O error instead of returning undefined and allowing deletion.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const pointerPath = commitPointerPath(directory, futureV2Id)
    await chmod(pointerPath, 0o000)
    context.after(() => chmod(pointerPath, 0o600).catch(() => undefined))
    await assert.rejects(() =>
      newerCommitPointerVersionOf(
        directory,
        futureV2Id,
        fullStudy.workspaceKey,
      ),
    )
    const unreadableRemoval = await library.removeStudy(
      futureV2Id,
      async () => {
        throw new Error('moveToTrash must never run when pointer is unreadable')
      },
    )
    assert.equal(unreadableRemoval.outcome, 'nothing-moved')
    await chmod(pointerPath, 0o600)

    // Act & Assert 6: ensureDurableDirectory succeeds under a symlinked external parent (like macOS /tmp) and rejects a pre-existing symlink at target.
    const symlinkedParent = join(directory, 'external-parent-link')
    const realParent = join(directory, 'real-external-parent')
    await ensureDurableDirectory(realParent)
    await symlink(realParent, symlinkedParent)
    await ensureDurableDirectory(join(symlinkedParent, 'child-storage'))
    const symlinkedTarget = join(directory, 'symlink-target')
    await symlink(realParent, symlinkedTarget)
    await assert.rejects(
      () => ensureDurableDirectory(symlinkedTarget, directory),
      /not a directory/i,
    )
  }
})

// Value: protects=PR #433 Minor #19: symlinked recording study directories are rejected by assertRealRecordingDirectory while skipping cleanly only when the OS user lacks symlink privileges; fails_when=a symlinked recording folder passes validation or breaks unprivileged Windows suites; no_claim=junction points on Windows without symlink rights
test('assertRealRecordingDirectory rejects symlinked recording study folders', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-ptr-symlink-'))
  const outside = await mkdtemp(join(tmpdir(), 'codebook-ptr-outside-'))
  context.after(() => removeTestFolder(directory))
  context.after(() => removeTestFolder(outside))
  await ensureDurableDirectory(join(directory, 'recordings.v3'), directory)
  const symlinkStudyId =
    '77777777-7777-4777-8777-777777777777_88888888-8888-4888-8888-888888888888'
  if (
    !(await createLinkIfAllowed(
      outside,
      join(directory, 'recordings.v3', symlinkStudyId),
    ))
  )
    return context.skip(LINK_NOT_ALLOWED)

  // Act & Assert
  await assert.rejects(
    () =>
      assertRealRecordingDirectory(
        directory,
        `recordings.v3/${symlinkStudyId}`,
      ),
    EvidenceIntegrityError,
  )
})

// Value: protects=PR #433 Major #10, Major #18, Minor #6 & Minor #7: failed parent directory sync retries on next ensureDurableDirectory even after child already exists, missing metadata on a stable commit pointer returns failed checkpoint with readable study, and roll-forward never overwrites a newer-format canonical metadata sidecar; fails_when=parent sync is skipped on retry, readCheckpoint rejects a readable archive when only metadata is missing, or roll-forward overwrites a newer sidecar; no_claim=hardware write-cache persistence
test('ensureDurableDirectory retries failed parent syncs, readCheckpoint preserves readable archive on missing pointer metadata, and roll-forward protects newer canonical metadata', async (context) => {
  // Arrange 1 (Major #10): warm cache on parent P, then fail syncDir(P) while creating child C.
  const root = await mkdtemp(join(tmpdir(), 'codebook-parent-sync-retry-'))
  context.after(() => removeTestFolder(root))
  const parentDir = join(root, 'parent')
  const childDir = join(parentDir, 'child')
  await ensureDurableDirectory(parentDir, root)
  const syncedOnRetry: string[] = []
  let failParentOnce = true

  // Act 1: attempt 1 creates childDir then fails syncing parentDir; attempt 2 retries with childDir already existing.
  await assert.rejects(
    () =>
      ensureDurableDirectory(childDir, parentDir, async (dir) => {
        if (dir === parentDir && failParentOnce) {
          failParentOnce = false
          throw new Error('simulated parent sync failure')
        }
      }),
    /simulated parent sync failure/,
  )
  await ensureDurableDirectory(childDir, parentDir, async (dir) => {
    syncedOnRetry.push(dir)
  })

  // Assert 1: retry MUST still sync parentDir even though childDir already existed!
  assert.equal(syncedOnRetry.includes(parentDir), true)
  assert.equal(syncedOnRetry.includes(childDir), true)

  // Act & Assert 1b (Codex P2): an older parent sync that started before a sibling mkdir completed cannot clear the sibling's pending parent marker when the older sync finishes.
  const raceParent = join(root, 'race-parent')
  const siblingA = join(raceParent, 'a')
  const siblingB = join(raceParent, 'b')
  await ensureDurableDirectory(raceParent, root)
  let releaseSyncA!: () => void
  const syncAGate = new Promise<void>((resolve) => {
    releaseSyncA = resolve
  })
  let syncAEntered!: () => void
  const syncAEnteredPromise = new Promise<void>((resolve) => {
    syncAEntered = resolve
  })
  const callA = ensureDurableDirectory(siblingA, raceParent, async (dir) => {
    if (dir === raceParent) {
      syncAEntered()
      await syncAGate
    }
  })
  await syncAEnteredPromise
  let failSyncBOnce = true
  const callB = ensureDurableDirectory(siblingB, raceParent, async (dir) => {
    if (dir === raceParent && failSyncBOnce) {
      failSyncBOnce = false
      releaseSyncA()
      await callA
      throw new Error('simulated sibling B parent sync failure')
    }
  })
  await assert.rejects(() => callB, /simulated sibling B parent sync failure/)
  const syncedOnBRetry: string[] = []
  await ensureDurableDirectory(siblingB, raceParent, async (dir) => {
    syncedOnBRetry.push(dir)
  })
  assert.equal(syncedOnBRetry.includes(raceParent), true)

  // Arrange 2 (Major #18): active stable pointer whose archive is intact but both canonical & staged metadata are absent.
  const libDir = await mkdtemp(join(tmpdir(), 'codebook-missing-meta-ptr-'))
  context.after(() => removeTestFolder(libDir))
  const study = createOperationsStudy()
  const library = new LearningLibrary(libDir, study.workspaceKey)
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
  await writeCommitPointer(libDir, pointer)
  await unlink(join(libDir, staged.stagedMetadataFile))

  // Act 2
  const checkpoint = await library.readCheckpoint(study.id)

  // Assert 2: returns the verified study with status 'failed' instead of rejecting!
  assert.equal(checkpoint.status, 'failed')
  assert.equal(checkpoint.study.id, study.id)

  // Arrange 3 (Minor #7): on a fresh library dir, stage a v8 commit then place a newer-format canonical metadata sidecar on disk -> roll-forward must reject with NewerStudyFormatError and preserve both!
  const newerMetaDir = await mkdtemp(join(tmpdir(), 'codebook-newer-meta-ptr-'))
  context.after(() => removeTestFolder(newerMetaDir))
  const newerMetaLib = new LearningLibrary(newerMetaDir, study.workspaceKey)
  const stagedAgain = await newerMetaLib.prepareStudyUnderLock(study, {
    revision: 2,
  })
  const newerMetaPointer: StudyCommitPointer = {
    version: 1,
    studyId: study.id,
    workspaceKey: study.workspaceKey,
    revision: 2,
    studyVersion: stagedAgain.study.version,
    archiveFile: stagedAgain.archiveFile,
    stagedArchiveFile: stagedAgain.stagedArchiveFile,
    archiveHash: stagedAgain.archiveHash,
    archiveByteLength: stagedAgain.archiveByteLength,
    metadataFile: stagedAgain.metadataFile,
    stagedMetadataFile: stagedAgain.stagedMetadataFile,
    metadataHash: stagedAgain.metadataHash,
  }
  await writeCommitPointer(newerMetaDir, newerMetaPointer)
  const newerSidecarText = JSON.stringify({
    version: 99,
    id: study.id,
  })
  const canonicalMetaPath = join(newerMetaDir, stagedAgain.metadataFile)
  await writeFile(canonicalMetaPath, newerSidecarText)

  // Act & Assert 3
  await assert.rejects(
    () => materializeCommitPointerUnderLock(newerMetaDir, newerMetaPointer),
    NewerStudyFormatError,
  )
  assert.equal(await readFile(canonicalMetaPath, 'utf8'), newerSidecarText)

  // Act & Assert 4 (Codex P1): an oversized canonical metadata sidecar (> STUDY_METADATA_LIMIT_BYTES) refuses promotion instead of being treated as absent and overwritten.
  const oversizedText = 'x'.repeat(200_000)
  await writeFile(canonicalMetaPath, oversizedText)
  await assert.rejects(
    () => materializeCommitPointerUnderLock(newerMetaDir, newerMetaPointer),
    EvidenceIntegrityError,
  )
  assert.equal(await readFile(canonicalMetaPath, 'utf8'), oversizedText)
})
