import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { RECORDING_CONTEXT_FILE } from '../constants'
import { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { projectRecording } from '../utils/projectRecording'

import { createCrossRuntimeStudy } from './utils/createCrossRuntimeStudy'
import { removeTestFolder } from './utils/removeTestFolder'

/** The sentence the saved study keeps for the server stop's image, which did not arrive in time. */
const FAILED_SENTENCE =
  'The page did not deliver an image of this stop in time.'
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRFEAAAAASUVORK5CYII=',
  'base64',
)

// Value: protects=Issue 429 Task 3, criterion 4: reopening a recording that 0.2.165 saved (its stored context's server phase has the image request and neither hash nor reason) reads that phase with the saved study's sentence, so the replay at the stop shows the sentence and not the frame from before the image request, while the stored context file stays byte for byte the same and the answer's hash is those bytes' hash; fails_when=the read context lacks the reason (the frame at 500 ms shows beside the stop's values), the store rewrites the file, or the hash names other bytes than the file's; no_claim=a recording written by the 0.2.165 build itself (the current context builder writes the same shape for a journal without capture.unavailable) and the replay's drawing
test('reopening an older recording reads the saved sentence at a stop whose image failed, and its stored context stays byte for byte as it was', async (context) => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-saved-image-reasons-'),
  )
  context.after(() => removeTestFolder(directory))
  const crossRuntime = createCrossRuntimeStudy()
  const server = crossRuntime.observations[1]!
  const study: ConfiguredStudy = {
    ...crossRuntime,
    finalOutcome: 'partial',
    captures: crossRuntime.captures.map((capture) =>
      capture.snapshotId === server.id
        ? {
            phase: 'paused-server',
            snapshotId: server.id,
            status: 'failed',
            reason: FAILED_SENTENCE,
          }
        : capture,
    ),
  }
  await new LearningLibrary(directory, study.workspaceKey).saveStudy(study)
  const store = new RecordingStore(directory, study.workspaceKey)
  const writer = await store.start(
    {
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'mechanism-test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
    },
    0,
    3,
  )
  writer.frame({ bytes: png, elapsedMs: 500, kind: 'stream' })
  await writer.finish(8000)
  // The context in the form 0.2.165 stored: the server stop's image was requested at 1,500 ms, and its phase holds no reason.
  await store.saveContext(
    buildRecordingContext(
      study,
      [
        {
          sequence: 1,
          type: 'capture.requested',
          elapsedMs: 1500,
          wallTime: '2026-09-20T00:00:01.500Z',
          detail: { phase: 'paused-server', pause: server.pause },
        },
      ],
      1,
      (text) => text,
    ),
  )
  const contextPath = join(store.path(study.id, 3), RECORDING_CONTEXT_FILE)
  const storedBytes = await readFile(contextPath)
  // Act
  const reopened = new RecordingStore(directory, study.workspaceKey)
  const read = await reopened.readContext(study.id)
  const atStop = projectRecording(
    await reopened.read(study.id),
    read.context,
    4000,
  )
  // Assert
  assert.deepEqual(
    JSON.parse(storedBytes.toString()).phases.find(
      (phase: { snapshotId?: string }) => phase.snapshotId === server.id,
    ),
    { phase: 'paused-server', requestedMs: 1500, snapshotId: server.id },
  )
  assert.deepEqual(
    read.context.phases.find((phase) => phase.snapshotId === server.id),
    {
      phase: 'paused-server',
      requestedMs: 1500,
      snapshotId: server.id,
      reason: FAILED_SENTENCE,
    },
  )
  assert.deepEqual(await readFile(contextPath), storedBytes)
  assert.equal(read.hash, sha256(storedBytes))
  assert.equal(atStop.observation?.id, server.id)
  assert.equal(atStop.frame, undefined)
  assert.equal(atStop.missing, FAILED_SENTENCE)
})

// Value: protects=/gstack-ship pass 2 of Cycle 0171 (Codex structured P1-2): reopening a recording whose server stop failed its required inspection before the run asked for its image (its stored context phase holds no requestedMs, hash or reason; its saved image entry is failed with the long, chat-directed failure text) reads that phase with Codebook's sentence "No image of this stop was taken.", so the replay at the stop's commit (4,000 ms) shows that sentence and not the frame the film received at 500 ms, while the stored context file stays byte for byte the same and the answer's hash is those bytes' hash; fails_when=the read context lacks the reason (on 3c2ff9f37 the frame from 500 ms showed beside the stop's values), it takes the failure text, the store rewrites the file, or the hash names other bytes than the file's; no_claim=when the browser drew the frame, a recording written by an older build itself (the current builder writes the same phase for a journal without a capture entry of the stop) and the replay's drawing
test('reopening a recording whose stop failed its required inspection reads that no image was taken there, and its stored context stays byte for byte as it was', async (context) => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-untaken-stop-image-'),
  )
  context.after(() => removeTestFolder(directory))
  const crossRuntime = createCrossRuntimeStudy()
  const server = crossRuntime.observations[1]!
  const study: ConfiguredStudy = {
    ...crossRuntime,
    finalOutcome: 'partial',
    captures: crossRuntime.captures.map((capture) =>
      capture.snapshotId === server.id
        ? {
            phase: 'paused-server',
            snapshotId: server.id,
            status: 'failed',
            reason:
              "Required inspection value:revenue.length is unavailable; captured facts remain readable. A stop inside a callback (a function passed to map, forEach or then, or an event handler) reads that callback's parameters, the bindings its own body declares and those names of the enclosing functions that the callback's own code uses; an outer name the callback does not use can be unavailable there, so require a name the callback uses, declare the outer value optional (required: false), or declare a stop on a line of the enclosing function for it.",
          }
        : capture,
    ),
  }
  await new LearningLibrary(directory, study.workspaceKey).saveStudy(study)
  const store = new RecordingStore(directory, study.workspaceKey)
  const writer = await store.start(
    {
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'mechanism-test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
    },
    0,
    3,
  )
  writer.frame({ bytes: png, elapsedMs: 500, kind: 'stream' })
  await writer.finish(8000)
  // The journal of a stop whose required inspection failed holds no capture entry of its pause.
  await store.saveContext(buildRecordingContext(study, [], 1, (text) => text))
  const contextPath = join(store.path(study.id, 3), RECORDING_CONTEXT_FILE)
  const storedBytes = await readFile(contextPath)
  // Act
  const reopened = new RecordingStore(directory, study.workspaceKey)
  const read = await reopened.readContext(study.id)
  const atStop = projectRecording(
    await reopened.read(study.id),
    read.context,
    4000,
  )
  // Assert
  assert.deepEqual(
    JSON.parse(storedBytes.toString()).phases.find(
      (phase: { snapshotId?: string }) => phase.snapshotId === server.id,
    ),
    { phase: 'paused-server', snapshotId: server.id },
  )
  assert.deepEqual(
    read.context.phases.find((phase) => phase.snapshotId === server.id),
    {
      phase: 'paused-server',
      snapshotId: server.id,
      reason: 'No image of this stop was taken.',
    },
  )
  assert.deepEqual(await readFile(contextPath), storedBytes)
  assert.equal(read.hash, sha256(storedBytes))
  assert.equal(atStop.observation?.id, server.id)
  assert.equal(atStop.frame, undefined)
  assert.equal(atStop.missing, 'No image of this stop was taken.')
})

// Protects from: a replay that shows a later picture, or a recording that cannot be reopened, because the page answered the first picture of the run too late (Solid's todos on a busy computer, 2026-12-26).
test('a recording without the first picture of its run reopens, shows no picture at that moment and keeps why', async (context) => {
  // Arrange
  const lateSentence =
    'The page drew no picture before the first operation within 10 s, so that moment is not recorded; the run goes on, and its outcome is at most partial.'
  const directory = await mkdtemp(join(tmpdir(), 'codebook-first-picture-'))
  context.after(() => removeTestFolder(directory))
  const complete = createCrossRuntimeStudy()
  const study: ConfiguredStudy = {
    ...complete,
    finalOutcome: 'partial',
    captures: complete.captures.map((capture) =>
      capture.phase === 'before'
        ? { phase: 'before', status: 'failed', reason: lateSentence }
        : capture,
    ),
  }
  await new LearningLibrary(directory, study.workspaceKey).saveStudy(study)
  const store = new RecordingStore(directory, study.workspaceKey)
  const writer = await store.start(
    {
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'mechanism-test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
    },
    0,
    3,
  )
  writer.frame({ bytes: png, elapsedMs: 900, kind: 'stream' })
  await writer.finish(8000)
  const receipt = (type: string, elapsedMs: number) => ({
    sequence: elapsedMs,
    type,
    elapsedMs,
    wallTime: '2026-12-26T00:00:00.000Z',
    detail: { phase: 'before' },
  })

  // Act
  await store.saveContext(
    buildRecordingContext(
      study,
      [receipt('capture.requested', 100), receipt('capture.unavailable', 800)],
      1,
      (text) => text,
    ),
  )
  const reopened = new RecordingStore(directory, study.workspaceKey)
  const read = await reopened.readContext(study.id)
  const film = await reopened.read(study.id)
  const atMissedPicture = projectRecording(film, read.context, 500)
  const onceDrawn = projectRecording(film, read.context, 1000)

  // Assert
  assert.deepEqual(
    read.context.phases.find(({ phase }) => phase === 'before'),
    {
      phase: 'before',
      requestedMs: 100,
      failedMs: 800,
      reason: lateSentence,
    },
  )
  assert.equal(atMissedPicture.frame, undefined)
  assert.equal(
    atMissedPicture.missing,
    'No application frame was received at this position.',
  )
  assert.equal(onceDrawn.frame?.elapsedMs, 900)
})
