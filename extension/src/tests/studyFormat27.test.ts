import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import {
  PAGE_REQUESTS_NOT_RECORDED_SENTENCE,
  READABLE_STUDY_VERSION,
  STUDY_STORAGE_FORMATS,
} from '../constants'
import { LearningLibrary } from '../learningLibrary'
import type { RecordingFrame, RecordingIndex } from '../recordingSchemas'
import { RecordingStore } from '../recordingStore'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { assertReadableStudyFormat } from '../utils/assertReadableStudyFormat'
import type * as AssertReadableStudyFormatModule from '../utils/assertReadableStudyFormat'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import type * as NewerStudyArchiveModule from '../utils/newerStudyArchive'
import { observationOfFormat } from '../utils/observationOfFormat'
import { pageRequestsNoteOf } from '../utils/projectPauseNames'
import { projectRecording } from '../utils/projectRecording'
import {
  isCheckpointFormatKept,
  studyFormatOfEvidence,
} from '../utils/studyFormatOfConfiguration'
import { validateRecordingContext } from '../utils/validateRecordingContext'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

/** The format the shared operations study takes without the field (it holds no pageRequests fact). */
const BASE_FORMAT = createOperationsStudy().version

/** The reason a server pause's image is saved with when the page had drawn nothing yet. */
const NOT_DRAWN_SENTENCE =
  'The browser had not drawn the requested page yet: the server paused at this stop before the page had anything to draw. The stop keeps its source and values, and no image is taken or borrowed from another moment.'

/**
 * Builds the shared demonstrated operations study with its server pause saved before the page drew anything: that observation holds `pageDrawn: false` and its image is absent.
 * @param version - The format to save it as (27, or another to test a refusal).
 * @param marked - Whether the server observation holds `pageDrawn: false`.
 * @returns The study.
 * @example pageNotDrawnStudy().version // => 27
 */
function pageNotDrawnStudy(version = 27, marked = true): ConfiguredStudy {
  const study = createOperationsStudy()
  const server = study.observations.find(
    (observation) => observation.participant === 'server',
  )!
  return {
    ...study,
    version: version as ConfiguredStudy['version'],
    observations: study.observations.map((observation) =>
      observation.id === server.id && marked
        ? { ...observation, pageDrawn: false }
        : observation,
    ),
    captures: study.captures.map((capture) =>
      capture.snapshotId === server.id
        ? {
            phase: capture.phase,
            snapshotId: capture.snapshotId,
            status: 'absent',
            reason: NOT_DRAWN_SENTENCE,
          }
        : capture,
    ),
  }
}

// Value: protects=Cycle 0170 Task 11, a study with a server stop whose page had not drawn yet is stored as .study.v27.json beside its sidecar and listed as v27, this Codebook reads formats up to 27 and 28 is a newer one's; fails_when=the row is missing or another format number, the study keeps an older suffix, or 27 reads as newer; no_claim=the run that produces such a study (stopImageUnavailable.test.ts)
test('a format 27 study is stored as .study.v27.json beside its sidecar, listed as v27, and 28 is saved by a newer Codebook', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-27-'))
  context.after(() => removeTestFolder(directory))
  const study = pageNotDrawnStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  // Act
  await library.saveStudy(study)
  const files = (await readdir(directory)).sort()
  const listed = (await library.list()).map((entry) => entry.format)
  const row = STUDY_STORAGE_FORMATS.find((entry) => entry.version === 27)
  // Assert
  assert.deepEqual(files, [
    `${study.id}.study.meta.v27.json`,
    `${study.id}.study.v27.json`,
  ])
  assert.deepEqual(listed, ['v27'])
  assert.deepEqual(row, {
    version: 27,
    format: 'v27',
    archiveSuffix: '.study.v27.json',
    metadataSuffix: '.study.meta.v27.json',
  })
  assert.equal(READABLE_STUDY_VERSION, 27)
  assert.throws(
    () => assertReadableStudyFormat({ version: 28 }),
    /saved in format 28 by a newer Codebook; this Codebook reads formats up to 27/,
  )
})

// Value: protects=Cycle 0170 Task 11, a demonstrated format 27 study whose server pause has an absent image and `pageDrawn: false` reopens as demonstrated with both kept; fails_when=the reader refuses it as missing evidence, or drops the field or the image's reason; no_claim=the replay's drawing of the gap
test('a demonstrated format 27 study reopens with its server pause’s pageDrawn and its absent image', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-27-read-'))
  context.after(() => removeTestFolder(directory))
  const study = pageNotDrawnStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)
  // Act
  await library.saveStudy(study)
  const reopened = await library.readStudy(study.id)
  // Assert
  const server = reopened.observations.find(
    (observation) => observation.participant === 'server',
  )!
  assert.equal(reopened.version, 27)
  assert.equal(reopened.finalOutcome, 'demonstrated')
  assert.equal(server.pageDrawn, false)
  assert.deepEqual(
    reopened.captures.find((capture) => capture.snapshotId === server.id),
    {
      phase: 'paused-server',
      snapshotId: server.id,
      status: 'absent',
      reason: NOT_DRAWN_SENTENCE,
    },
  )
})

// Value: protects=Cycle 0170 Task 11, only a format 27 server pause with `pageDrawn: false` may lack its image in a demonstrated study: the same absent image without the field, in the study's own format, still voids it; fails_when=that study decodes; no_claim=withheld or failed images, which a demonstrated run never holds
test('a demonstrated study whose server image is absent without pageDrawn is refused as missing evidence', () => {
  // Arrange
  const study = pageNotDrawnStudy(BASE_FORMAT, false)
  // Act and Assert
  assert.throws(
    () => decodeConfiguredStudy(study, study.workspaceKey),
    /Configured completed study is missing required evidence/,
  )
})

// Value: protects=Cycle 0170 /gstack-ship pass 1 (Codex structured P2, outside voice): a pause that says its page had drawn nothing keeps no image of its own, so a format 27 study whose marked server pause holds its captured image again is refused, demonstrated or partial, while the same study with the absent image is read with the field; fails_when=the contradictory study decodes (it reopened as demonstrated, claiming both), or the valid one is refused; no_claim=how such a study could be written (the run sets pageDrawn only beside an absent image)
test('a format 27 study whose pageDrawn pause holds a captured image is refused, and the same pause with its absent image is read', () => {
  // Arrange
  const valid = pageNotDrawnStudy()
  const capturedAgain = {
    ...valid,
    captures: createOperationsStudy().captures,
  }
  const partialCapturedAgain = {
    ...capturedAgain,
    finalOutcome: 'partial' as const,
  }
  // Act
  const read = decodeConfiguredStudy(valid, valid.workspaceKey)
  // Assert
  assert.throws(
    () => decodeConfiguredStudy(capturedAgain, capturedAgain.workspaceKey),
    /Configured pause with pageDrawn false lacks its absent image/,
  )
  assert.throws(
    () =>
      decodeConfiguredStudy(
        partialCapturedAgain,
        partialCapturedAgain.workspaceKey,
      ),
    /Configured pause with pageDrawn false lacks its absent image/,
  )
  assert.equal(read.finalOutcome, 'demonstrated')
  assert.equal(
    read.observations.find(
      (observation) => observation.participant === 'server',
    )?.pageDrawn,
    false,
  )
})

// Value: protects=Cycle 0170 /gstack-ship pass 1 (outside voice, reproduced read-only): in the replay, a server stop whose page had not drawn (its capture journaled capture.unavailable with reason page-not-drawn) shows the not-drawn sentence the Study pane shows, at its commit and inside its paused interval, and never the frame received at 500 ms, before the stop; after its pause ended the film shows its frames again; fails_when=the replay context keeps no reason for capture.unavailable (only capture.failed had one), or the projection carries the earlier frame forward through the stop; no_claim=the Study pane's drawing of the sentence and a frame the page draws after the stop's own image timed out
test('the replay at a server stop whose page had not drawn shows the not-drawn sentence and no earlier frame', () => {
  // Arrange: a frame at 500 ms, the server stop committed at 4000 ms without an image, continued at 5000 ms.
  const study = pageNotDrawnStudy()
  const server = study.observations.find(
    (observation) => observation.participant === 'server',
  )!
  const events: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'capture.requested',
      elapsedMs: 3990,
      wallTime: '2026-12-09T00:00:03.990Z',
      detail: { phase: 'paused-server', pause: server.pause },
    },
    {
      sequence: 2,
      type: 'capture.unavailable',
      elapsedMs: 3995,
      wallTime: '2026-12-09T00:00:03.995Z',
      detail: {
        phase: 'paused-server',
        pause: server.pause,
        timeoutMs: 3000,
        reason: 'page-not-drawn',
      },
    },
    {
      sequence: 3,
      type: 'continue.accepted',
      elapsedMs: 5000,
      wallTime: '2026-12-09T00:00:05.000Z',
      detail: {},
    },
  ]
  const context = buildRecordingContext(study, events, 1, (text) => text)
  const earlierFrame = {
    type: 'frame' as const,
    sequence: 1,
    elapsedMs: 500,
    hash: sha256('frame at 500 ms'),
    byteLength: 68,
    width: 1,
    height: 1,
    kind: 'stream' as const,
  }
  const index: RecordingIndex = {
    header: {
      version: context.version,
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
      createdAt: study.createdAt,
      startedMs: 0,
      clock: 'runtime-receipt-ms',
      sampleIntervalMs: 50,
      owner: { pid: 1, hostname: 'test', sessionId: study.instanceId },
    },
    entries: [earlierFrame],
    status: 'finalized',
    endMs: 8000,
    lastVerifiedMs: 8000,
  }
  // Act
  const atCommit = projectRecording(index, context, 4000)
  const insidePause = projectRecording(index, context, 4500)
  const afterPause = projectRecording(index, context, 5000)
  // Assert
  assert.equal(server.elapsedMs, 4000)
  assert.equal(atCommit.frame, undefined)
  assert.equal(atCommit.missing, NOT_DRAWN_SENTENCE)
  assert.equal(atCommit.observation?.id, server.id)
  assert.equal(insidePause.frame, undefined)
  assert.equal(insidePause.missing, NOT_DRAWN_SENTENCE)
  assert.equal(afterPause.frame?.elapsedMs, 500)
  assert.equal(afterPause.missing, undefined)
})

// Value: protects=Cycle 0170 /gstack-ship pass 2 (outside voice, Codex structured P1): at a server stop whose image is missing for a reason, time decides what the replay shows: the browser can go on drawing while the server is paused, so a frame recorded at or after the pause began (4,200 ms inside the pause from 4,000 to 5,000 ms) shows from its own time with no missing sentence, while at the commit (4,000 ms) the frame recorded before the pause (500 ms) is still replaced by the not-drawn sentence; fails_when=the projection clears every frame inside the pause by the stop's image status (pass 1 hid the 4,200 ms frame at 4,200 and 4,500 ms and showed it only at 5,000 ms), or shows the 500 ms frame at the commit; no_claim=the Study pane's drawing and the stream recorder's timing
test('the replay at a server stop without an image shows a frame recorded during its pause from that frame’s time, and the not-drawn sentence before it', () => {
  // Arrange: a frame at 500 ms, the server stop committed at 4000 ms without an image, a frame the browser drew at 4200 ms while the server was paused, continued at 5000 ms.
  const study = pageNotDrawnStudy()
  const server = study.observations.find(
    (observation) => observation.participant === 'server',
  )!
  const events: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'capture.requested',
      elapsedMs: 3990,
      wallTime: '2026-12-09T00:00:03.990Z',
      detail: { phase: 'paused-server', pause: server.pause },
    },
    {
      sequence: 2,
      type: 'capture.unavailable',
      elapsedMs: 3995,
      wallTime: '2026-12-09T00:00:03.995Z',
      detail: {
        phase: 'paused-server',
        pause: server.pause,
        timeoutMs: 3000,
        reason: 'page-not-drawn',
      },
    },
    {
      sequence: 3,
      type: 'continue.accepted',
      elapsedMs: 5000,
      wallTime: '2026-12-09T00:00:05.000Z',
      detail: {},
    },
  ]
  const context = buildRecordingContext(study, events, 1, (text) => text)
  const earlierFrame = {
    type: 'frame' as const,
    sequence: 1,
    elapsedMs: 500,
    hash: sha256('frame at 500 ms'),
    byteLength: 68,
    width: 1,
    height: 1,
    kind: 'stream' as const,
  }
  const frameDuringPause = {
    type: 'frame' as const,
    sequence: 2,
    elapsedMs: 4200,
    hash: sha256('frame at 4200 ms'),
    byteLength: 68,
    width: 1,
    height: 1,
    kind: 'stream' as const,
  }
  const index: RecordingIndex = {
    header: {
      version: context.version,
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
      createdAt: study.createdAt,
      startedMs: 0,
      clock: 'runtime-receipt-ms',
      sampleIntervalMs: 50,
      owner: { pid: 1, hostname: 'test', sessionId: study.instanceId },
    },
    entries: [earlierFrame, frameDuringPause],
    status: 'finalized',
    endMs: 8000,
    lastVerifiedMs: 8000,
  }
  // Act
  const atCommit = projectRecording(index, context, 4000)
  const atFrameDuringPause = projectRecording(index, context, 4200)
  const laterInPause = projectRecording(index, context, 4500)
  // Assert
  assert.equal(server.elapsedMs, 4000)
  assert.equal(atCommit.frame, undefined)
  assert.equal(atCommit.missing, NOT_DRAWN_SENTENCE)
  assert.equal(atFrameDuringPause.frame?.elapsedMs, 4200)
  assert.equal(atFrameDuringPause.missing, undefined)
  assert.equal(atFrameDuringPause.observation?.id, server.id)
  assert.equal(laterInPause.frame?.elapsedMs, 4200)
  assert.equal(laterInPause.missing, undefined)
  assert.equal(laterInPause.rendererConfirmed, false)
})

/**
 * Builds the replay of the outside voice's case: the server paused before 1,000 ms, the run asked for the stop's image at 1,000 ms, the image timed out because the page had drawn nothing, the stop committed at 4,100 ms and was continued at 5,000 ms; the film holds the frames given.
 * @param frames - The stream frames the film recorded, by their recorded times.
 * @returns The saved study's server observation, its replay context and the film's index.
 * @example imageRequestedBeforeCommit([2800]).context.phases // the server phase has requestedMs 1000
 */
function imageRequestedBeforeCommit(frames: number[]) {
  const marked = pageNotDrawnStudy()
  const study = {
    ...marked,
    observations: marked.observations.map((observation) =>
      observation.participant === 'server'
        ? { ...observation, elapsedMs: 4100 }
        : observation,
    ),
  }
  const server = study.observations.find(
    (observation) => observation.participant === 'server',
  )!
  const events: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'dap.stopped',
      elapsedMs: 700,
      wallTime: '2026-12-09T00:00:00.700Z',
      detail: { participant: 'server', ...server.pause },
    },
    {
      sequence: 2,
      type: 'capture.requested',
      elapsedMs: 1000,
      wallTime: '2026-12-09T00:00:01.000Z',
      detail: { phase: 'paused-server', pause: server.pause },
    },
    {
      sequence: 3,
      type: 'capture.unavailable',
      elapsedMs: 4000,
      wallTime: '2026-12-09T00:00:04.000Z',
      detail: {
        phase: 'paused-server',
        pause: server.pause,
        timeoutMs: 3000,
        reason: 'page-not-drawn',
      },
    },
    {
      sequence: 4,
      type: 'continue.accepted',
      elapsedMs: 5000,
      wallTime: '2026-12-09T00:00:05.000Z',
      detail: {},
    },
  ]
  const context = buildRecordingContext(study, events, 1, (text) => text)
  const index: RecordingIndex = {
    header: {
      version: context.version,
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
      createdAt: study.createdAt,
      startedMs: 0,
      clock: 'runtime-receipt-ms',
      sampleIntervalMs: 50,
      owner: { pid: 1, hostname: 'test', sessionId: study.instanceId },
    },
    entries: frames.map((elapsedMs, order) => ({
      type: 'frame' as const,
      sequence: order + 1,
      elapsedMs,
      hash: sha256(`frame at ${elapsedMs} ms`),
      byteLength: 68,
      width: 1,
      height: 1,
      kind: 'stream' as const,
    })),
    status: 'finalized',
    endMs: 8000,
    lastVerifiedMs: 8000,
  }
  return { server, context, index }
}

// Value: protects=Cycle 0170 /gstack-ship pass 3 (outside voice's projection, Codex structured P1): the replay's cutoff at a stop without an image is when the run asked for that image, not the stop's commit, which comes after the image's 3 s wait; a frame the browser drew at 2,800 ms, after the request at 1,000 ms and before the commit at 4,100 ms, shows from its own time and stays at the commit and inside the pause, with no missing sentence; fails_when=the cutoff is the commit (the frame showed at 3,000 ms and vanished at 4,100 ms behind the not-drawn sentence); no_claim=a frame between the pause and the request (the next test), the Study pane's drawing
test('the replay at a stop without an image keeps a frame recorded after its image was requested, through the commit', () => {
  // Arrange
  const { server, context, index } = imageRequestedBeforeCommit([2800])
  // Act
  const beforeCommit = projectRecording(index, context, 3000)
  const atCommit = projectRecording(index, context, 4100)
  const insidePause = projectRecording(index, context, 4500)
  // Assert
  assert.equal(
    context.phases.find((phase) => phase.snapshotId === server.id)?.requestedMs,
    1000,
  )
  assert.equal(beforeCommit.frame?.elapsedMs, 2800)
  assert.equal(atCommit.observation?.id, server.id)
  assert.equal(atCommit.frame?.elapsedMs, 2800)
  assert.equal(atCommit.missing, undefined)
  assert.equal(insidePause.frame?.elapsedMs, 2800)
  assert.equal(insidePause.missing, undefined)
})

// Value: protects=Cycle 0170 /gstack-ship pass 3: a frame recorded before the run asked for a stop's image is replaced at the stop by the not-drawn sentence, also one recorded after the pause began and before that request (the stop's inspection: 900 ms, between the pause at 700 ms and the request at 1,000 ms), when the journal keeps no earlier moment of the pause (its snapshot.committed entry names no pause time, as in a run of Codebook 0.2.166 or older; here it holds no such entry); fails_when=the projection shows a frame from before the image's request at a stop that has none and no pause time; no_claim=the residual window between the pause and the request of such an older recording, which the README names; a journal that names the pause time (Cycle 0171) is the next tests'
test('the replay at a stop without an image, in a recording without the pause time (Codebook 0.2.166 or older), replaces a frame recorded before its image was requested with the not-drawn sentence', () => {
  // Arrange
  const { server, context, index } = imageRequestedBeforeCommit([900])
  // Act
  const atCommit = projectRecording(index, context, 4100)
  const insidePause = projectRecording(index, context, 4500)
  const afterPause = projectRecording(index, context, 5000)
  // Assert
  assert.equal(atCommit.observation?.id, server.id)
  assert.equal(atCommit.frame, undefined)
  assert.equal(atCommit.missing, NOT_DRAWN_SENTENCE)
  assert.equal(insidePause.frame, undefined)
  assert.equal(insidePause.missing, NOT_DRAWN_SENTENCE)
  assert.equal(afterPause.frame?.elapsedMs, 900)
})

/** When the four operations of {@link pausedBeforeImageRequest}'s study were sent: operations 1 and 2 before its first browser stop (committed at 400 ms), 3 and 4 after it and before the server stop's pause at 1,000 ms, which follows operation 4. */
const OPERATION_TIMES_BEFORE_SERVER_PAUSE_MS = [100, 200, 600, 800] as const

/**
 * Builds one stream frame of a film: received by the run at `elapsedMs` on the recording clock, and captured by the browser at the wall time `drawnAt`, which the frame carries as `browserTimestamp` in seconds since the epoch, as the screencast names it.
 * @param elapsedMs - When the run received the frame.
 * @param drawnAt - When the browser captured it, as an ISO time; `undefined` for a frame that names no capture time.
 * @returns The frame entry; its sequence is set by the film that holds it.
 * @example streamFrame(1200, '2026-09-20T00:00:01.200Z').browserTimestamp // => 1_789_862_401.2
 */
function streamFrame(elapsedMs: number, drawnAt?: string): RecordingFrame {
  return {
    type: 'frame',
    sequence: 1,
    elapsedMs,
    hash: sha256(`frame at ${elapsedMs} ms`),
    byteLength: 68,
    width: 1,
    height: 1,
    kind: 'stream',
    ...(drawnAt === undefined
      ? {}
      : { browserTimestamp: Date.parse(drawnAt) / 1_000 }),
  }
}

/**
 * Builds the replay of Issue 429's Task 2 case in the order a run writes it: operations 1 and 2 were sent at 100 and 200 ms, the first browser stop committed at 400 ms, operations 3 and 4 were sent at 600 and 800 ms, then the run first received the server stop's pause at 1,000 ms (wall time 2026-09-20T00:00:01.000Z: the fixture's recording clock starts at 2026-09-20T00:00:00.000Z), asked for its image at 1,500 ms after reading its values, missed it because the page had drawn nothing, committed the observation at 4,600 ms and continued it at 5,500 ms, before the last browser stop's commit at 6,000 ms; the film holds the entries given.
 * The shared operations study sends operation 4 at 3,800 ms and commits its first browser stop at 2,000 ms, both after a pause at 1,000 ms; Codebook arms the server stop only after that browser stop continues, so those times are moved earlier here, keeping criterion 3's times of the server stop (review round, ocr4).
 * @param entries - The film's frames and gaps, in the order the run received them ({@link streamFrame}); they are numbered here.
 * @param journalNamesPause - Whether the stop's `snapshot.committed` entry names `pausedWallMs`, as a run of Codebook 0.2.167 or later writes it; `false` gives the entry of an older run, with the snapshot id only.
 * @param pausedAt - The wall time the entry names as `pausedWallMs`, as an ISO time; 2026-09-20T00:00:01.000Z unless a test models a wall clock that stepped back before the commit, whose wall time (the observation's capturedAt) is 2026-09-20T00:00:04.600Z.
 * @returns The saved study, its server observation, the replay context built from the journal and the film's index.
 * @example pausedBeforeImageRequest([streamFrame(1200, '2026-09-20T00:00:01.200Z')]).context.phases // the server phase has pausedWallMs Date.parse('2026-09-20T00:00:01.000Z') and requestedMs 1500
 */
function pausedBeforeImageRequest(
  entries: RecordingIndex['entries'],
  journalNamesPause = true,
  pausedAt = '2026-09-20T00:00:01.000Z',
) {
  const marked = pageNotDrawnStudy()
  const study = {
    ...marked,
    operations: marked.operations?.map((operation, position) => ({
      ...operation,
      atMs: OPERATION_TIMES_BEFORE_SERVER_PAUSE_MS[position]!,
    })),
    observations: marked.observations.map((observation) => {
      if (observation.participant === 'server')
        return {
          ...observation,
          elapsedMs: 4600,
          capturedAt: '2026-09-20T00:00:04.600Z',
        }
      // The first browser stop follows operation 2 and continues before operation 3 is sent.
      if (observation.id === 'browser-session:1')
        return { ...observation, elapsedMs: 400 }
      return observation
    }),
  }
  const server = study.observations.find(
    (observation) => observation.participant === 'server',
  )!
  const events: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'dap.stopped',
      elapsedMs: 1000,
      wallTime: '2026-09-20T00:00:01.000Z',
      detail: { participant: 'server', ...server.pause },
    },
    {
      sequence: 2,
      type: 'capture.requested',
      elapsedMs: 1500,
      wallTime: '2026-09-20T00:00:01.500Z',
      detail: { phase: 'paused-server', pause: server.pause },
    },
    {
      sequence: 3,
      type: 'capture.unavailable',
      elapsedMs: 4500,
      wallTime: '2026-09-20T00:00:04.500Z',
      detail: {
        phase: 'paused-server',
        pause: server.pause,
        timeoutMs: 3000,
        reason: 'page-not-drawn',
      },
    },
    {
      sequence: 4,
      type: 'snapshot.committed',
      elapsedMs: 4600,
      wallTime: '2026-09-20T00:00:04.600Z',
      detail: journalNamesPause
        ? { snapshotId: server.id, pausedWallMs: Date.parse(pausedAt) }
        : { snapshotId: server.id },
    },
    {
      sequence: 5,
      type: 'continue.accepted',
      elapsedMs: 5500,
      wallTime: '2026-09-20T00:00:05.500Z',
      detail: {},
    },
  ]
  const context = buildRecordingContext(study, events, 1, (text) => text)
  const index: RecordingIndex = {
    header: {
      version: context.version,
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
      createdAt: study.createdAt,
      startedMs: 0,
      clock: 'runtime-receipt-ms',
      sampleIntervalMs: 50,
      owner: { pid: 1, hostname: 'test', sessionId: study.instanceId },
    },
    entries: entries.map((entry, order) => ({ ...entry, sequence: order + 1 })),
    status: 'finalized',
    endMs: 8000,
    lastVerifiedMs: 8000,
  }
  return { study, server, context, index }
}

// Value: protects=Issue 429 Task 2 (criterion 3), kept under /gstack-ship fixing cycle 1's rule: at a stop without an image, a frame the browser drew while the stop was already paused and before the run asked for its image (frame B, captured at wall time 00:00:01.200 and received at 1,200 ms; the pause first received at wall time 00:00:01.000, the request at 1,500 ms) is the page at that time, so the replay shows it at the stop's commit (4,600 ms) and inside its pause (5,000 ms), with no reason; fails_when=the cutoff is still the image request (Cycle 0170: the not-drawn sentence replaced frame B at both positions), or the frame's capture time is read on another scale than the pause's wall time; no_claim=that a real run journals the pause time (the run-level tests in stopImageUnavailable.test.ts), that the browser's frame clock is the machine's wall clock, and the Study pane's drawing; the journal and the film are written by hand
test('the replay at a stop without an image shows a frame the browser drew during its pause before its image was requested', () => {
  // Arrange
  const { server, context, index } = pausedBeforeImageRequest([
    streamFrame(500, '2026-09-20T00:00:00.500Z'),
    streamFrame(1200, '2026-09-20T00:00:01.200Z'),
  ])
  // Act
  const atCommit = projectRecording(index, context, 4600)
  const insidePause = projectRecording(index, context, 5000)
  // Assert
  assert.equal(atCommit.observation?.id, server.id)
  assert.equal(atCommit.frame?.elapsedMs, 1200)
  assert.equal(atCommit.missing, undefined)
  assert.equal(insidePause.observation?.id, server.id)
  assert.equal(insidePause.frame?.elapsedMs, 1200)
  assert.equal(insidePause.missing, undefined)
})

// Value: protects=Issue 429 Task 2 (criterion 3, regression check): at a stop without an image whose film holds only a frame from before the pause (frame A, captured at wall time 00:00:00.500 and received at 500 ms; the pause at wall time 00:00:01.000), the replay still shows the not-drawn sentence and no frame at the commit (4,600 ms) and inside the pause (5,000 ms); fails_when=the pause time lets a frame from before the pause show beside the stop's values; no_claim=the Study pane's drawing; the journal and the film are written by hand
test('the replay at a stop without an image replaces a frame the browser drew before its pause with the not-drawn sentence', () => {
  // Arrange
  const { server, context, index } = pausedBeforeImageRequest([
    streamFrame(500, '2026-09-20T00:00:00.500Z'),
  ])
  // Act
  const atCommit = projectRecording(index, context, 4600)
  const insidePause = projectRecording(index, context, 5000)
  // Assert
  assert.equal(atCommit.observation?.id, server.id)
  assert.equal(atCommit.frame, undefined)
  assert.equal(atCommit.missing, NOT_DRAWN_SENTENCE)
  assert.equal(insidePause.frame, undefined)
  assert.equal(insidePause.missing, NOT_DRAWN_SENTENCE)
})

// Value: protects=/gstack-ship fixing cycle 1 of Cycle 0171 (outside voice 2, its projection probe): at a stop without an image, a frame the browser captured before the pause (wall time 00:00:00.900; the pause first received at 00:00:01.000) that reached the run after the pause and even after the image request (received at 1,600 ms; the request at 1,500 ms) is the page from before the pause, so the replay shows the not-drawn sentence and no frame at the commit (4,600 ms) and inside the pause (5,000 ms); fails_when=the time the run received the frame decides (on 3cfed8fad the frame showed: the journal names no journal-clock pause time there, so the request cutoff let it through, and a journal-clock pause time let the probe's frame received at 1,100 ms through); no_claim=how late a real frame can arrive, and that the browser's frame clock is the machine's wall clock; the journal and the film are written by hand
test('the replay at a stop without an image replaces a frame the browser drew before its pause that reached the run after it', () => {
  // Arrange
  const { server, context, index } = pausedBeforeImageRequest([
    streamFrame(1600, '2026-09-20T00:00:00.900Z'),
  ])
  // Act
  const atCommit = projectRecording(index, context, 4600)
  const insidePause = projectRecording(index, context, 5000)
  // Assert
  assert.equal(atCommit.observation?.id, server.id)
  assert.equal(atCommit.frame, undefined)
  assert.equal(atCommit.missing, NOT_DRAWN_SENTENCE)
  assert.equal(insidePause.frame, undefined)
  assert.equal(insidePause.missing, NOT_DRAWN_SENTENCE)
})

// Value: protects=/gstack-ship fixing cycle 1 of Cycle 0171: the rule's boundary: a frame the browser captured exactly at the wall time the run first received the pause (00:00:01.000) shows at the stop's commit (4,600 ms), with no reason, although the run received it (1,200 ms) before the image request (1,500 ms); fails_when=the comparison is strict (the frame at the pause's own time is replaced), the capture time is read in milliseconds where the browser names seconds, or the image request still decides; no_claim=the Study pane's drawing; the journal and the film are written by hand
test('the replay at a stop without an image shows a frame the browser drew at the moment its pause was received', () => {
  // Arrange
  const { server, context, index } = pausedBeforeImageRequest([
    streamFrame(1200, '2026-09-20T00:00:01.000Z'),
  ])
  // Act
  const atCommit = projectRecording(index, context, 4600)
  // Assert
  assert.equal(atCommit.observation?.id, server.id)
  assert.equal(atCommit.frame?.elapsedMs, 1200)
  assert.equal(atCommit.missing, undefined)
})

// Value: protects=/gstack-ship fixing cycle 1 of Cycle 0171: a frame that names no capture time (received at 1,600 ms, after the image request) is not shown at a stop without an image in a recording that holds the pause's wall time: the replay shows the not-drawn sentence and no frame at the commit (4,600 ms); fails_when=a frame without browserTimestamp falls back to the time the run received it (on 3cfed8fad it showed, since it arrived after the request); no_claim=how often a browser names no capture time; the journal and the film are written by hand
test('the replay at a stop without an image replaces a frame that names no capture time', () => {
  // Arrange
  const { server, context, index } = pausedBeforeImageRequest([
    streamFrame(1600),
  ])
  // Act
  const atCommit = projectRecording(index, context, 4600)
  // Assert
  assert.equal(atCommit.observation?.id, server.id)
  assert.equal(atCommit.frame, undefined)
  assert.equal(atCommit.missing, NOT_DRAWN_SENTENCE)
})

// Value: protects=/gstack-ship fixing cycle 1 of Cycle 0171 (regression check): a gap of the film (an interval it did not record, which has no capture time) keeps the released rule in a recording that holds the pause's wall time: a gap the run declared at or after the image request (1,600 ms; the request at 1,500 ms) shows its own reason at the stop's commit, and one declared before the request (1,200 ms) is replaced by the not-drawn sentence; fails_when=a gap is judged by the pause's wall time or always replaced, so the film's own reason for its missing interval is lost, or a gap before the request shows its reason beside the stop's values; no_claim=how the recorder words a gap; the journal and the film are written by hand
test('the replay at a stop without an image shows the film’s own gap from the image request on, and the stop’s reason for a gap before it', () => {
  // Arrange
  const gapReason = 'Recording paused: the application view was hidden.'
  const afterRequest = pausedBeforeImageRequest([
    streamFrame(500, '2026-09-20T00:00:00.500Z'),
    { type: 'gap', sequence: 1, elapsedMs: 1600, reason: gapReason },
  ])
  const beforeRequest = pausedBeforeImageRequest([
    streamFrame(500, '2026-09-20T00:00:00.500Z'),
    { type: 'gap', sequence: 1, elapsedMs: 1200, reason: gapReason },
  ])
  // Act
  const atCommitAfterRequest = projectRecording(
    afterRequest.index,
    afterRequest.context,
    4600,
  )
  const atCommitBeforeRequest = projectRecording(
    beforeRequest.index,
    beforeRequest.context,
    4600,
  )
  // Assert
  assert.equal(atCommitAfterRequest.observation?.id, afterRequest.server.id)
  assert.equal(atCommitAfterRequest.frame, undefined)
  assert.equal(atCommitAfterRequest.missing, gapReason)
  assert.equal(atCommitBeforeRequest.frame, undefined)
  assert.equal(atCommitBeforeRequest.missing, NOT_DRAWN_SENTENCE)
})

// Value: protects=Issue 429 Task 2 (criterion 3), kept under /gstack-ship fixing cycle 1's rule: the replay context gives a stop's phase without an image the wall time at which the run first received its pause (pausedWallMs, 2026-09-20T00:00:01.000Z) from the stop's snapshot.committed journal entry, beside its image request (1,500 ms on the journal clock), and validateRecordingContext accepts it, although the wall time is a far larger number than the request; fails_when=the context keeps no pause time, takes another time, or its own validation refuses the key or compares it with the request on the journal clock; no_claim=a real run's journal (the run-level tests in stopImageUnavailable.test.ts)
test('the replay context gives a stop without an image the wall time its pause was first received, from the journal', () => {
  // Arrange
  const { study, server, context } = pausedBeforeImageRequest([])
  // Act
  const validated = validateRecordingContext(context, study.workspaceKey)
  // Assert
  const serverPhase = validated.phases.find(
    (phase) => phase.snapshotId === server.id,
  )
  assert.equal(serverPhase?.pausedWallMs, 1_789_862_401_000)
  assert.equal(serverPhase?.requestedMs, 1500)
  assert.equal(serverPhase?.reason, NOT_DRAWN_SENTENCE)
})

// Value: protects=Issue 429 Task 2 (criterion 3, decision D2): a stop whose image arrived keeps no pause time in the replay context, although its snapshot.committed entry names one, because Codebook 0.2.166 and older refuse the key; nor does a phase of no stop (before, after); fails_when=the context writes pausedWallMs on a phase with pixels or on a phase of no stop; no_claim=a real run's journal; the browser stop's entries are written by hand
test('the replay context gives no pause time to a stop whose image arrived, nor to a phase of no stop', () => {
  // Arrange: the browser stop paused at 1,800 ms, its image arrived at 1,900 ms and it was committed at 2,000 ms.
  const study = pageNotDrawnStudy()
  const browser = study.observations.find(
    (observation) => observation.participant === 'browser',
  )!
  const events: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'capture.requested',
      elapsedMs: 1850,
      wallTime: '2026-12-10T00:00:01.850Z',
      detail: { phase: 'paused-browser', pause: browser.pause },
    },
    {
      sequence: 2,
      type: 'capture.response-received',
      elapsedMs: 1900,
      wallTime: '2026-12-10T00:00:01.900Z',
      detail: {
        phase: 'paused-browser',
        pause: browser.pause,
        hash: sha256('paused'),
      },
    },
    {
      sequence: 3,
      type: 'snapshot.committed',
      elapsedMs: 2000,
      wallTime: '2026-12-10T00:00:02.000Z',
      detail: {
        snapshotId: browser.id,
        pausedWallMs: Date.parse('2026-12-10T00:00:01.800Z'),
      },
    },
  ]
  // Act
  const context = buildRecordingContext(study, events, 1, (text) => text)
  // Assert
  const browserPhase = context.phases.find(
    (phase) => phase.snapshotId === browser.id,
  )
  assert.equal(browserPhase?.hash, sha256('paused'))
  assert.equal(browserPhase?.pausedWallMs, undefined)
  assert.deepEqual(
    context.phases
      .filter((phase) => phase.snapshotId === undefined)
      .map((phase) => [phase.phase, phase.pausedWallMs]),
    [
      ['before', undefined],
      ['after', undefined],
    ],
  )
})

// Value: protects=Issue 429 Task 2 (criterion 3) and /gstack-ship fixing cycle 1 (regression check: the released rule of c297ba357 stays exactly): a journal whose snapshot.committed entry names no pause time (a run of Codebook 0.2.166 or older) gives the stop's phase none, and the replay then decides by the time the run received each frame, against the image request, whatever the browser's capture time: frame B, captured during the pause but received at 1,200 ms, before the request at 1,500 ms, is replaced by the not-drawn sentence at the commit, and frame C, captured before the pause (00:00:00.900) but received at 1,600 ms, shows; fails_when=the context invents a pause time for an older journal, the projection drops the request cutoff when no pause time is kept, or it judges an older recording's frames by their capture time; no_claim=a real older run's journal; the journal is written by hand
test('a journal without the pause time gives no pause time, and the replay keeps the image request cutoff by the time each frame was received', () => {
  // Arrange
  const beforeRequest = pausedBeforeImageRequest(
    [
      streamFrame(500, '2026-09-20T00:00:00.500Z'),
      streamFrame(1200, '2026-09-20T00:00:01.200Z'),
    ],
    false,
  )
  const afterRequest = pausedBeforeImageRequest(
    [streamFrame(1600, '2026-09-20T00:00:00.900Z')],
    false,
  )
  // Act
  const atCommitBeforeRequest = projectRecording(
    beforeRequest.index,
    beforeRequest.context,
    4600,
  )
  const atCommitAfterRequest = projectRecording(
    afterRequest.index,
    afterRequest.context,
    4600,
  )
  // Assert
  const serverPhase = beforeRequest.context.phases.find(
    (phase) => phase.snapshotId === beforeRequest.server.id,
  )
  assert.equal(serverPhase?.pausedWallMs, undefined)
  assert.equal(serverPhase?.requestedMs, 1500)
  assert.equal(atCommitBeforeRequest.frame, undefined)
  assert.equal(atCommitBeforeRequest.missing, NOT_DRAWN_SENTENCE)
  assert.equal(atCommitAfterRequest.frame?.elapsedMs, 1600)
  assert.equal(atCommitAfterRequest.missing, undefined)
})

// Value: protects=Issue 429 Task 2 (criterion 3), kept for pausedWallMs: a replay context whose stop phase holds a pause time beside its pixels' hash is refused, because the run cannot write that pair: it writes a pause time only on a phase without an image; fails_when=validateRecordingContext accepts the pair, a context no run writes (the replay would show nothing else there: a stop with pixels takes no cutoff); no_claim=how such a context could be written (the build never writes it), and a pause time that is too early, which validation cannot refuse because a queued pause can be received before an earlier stop's commit
test('a replay context with a pause time beside the phase’s pixels is refused', () => {
  // Arrange
  const { study, server, context } = pausedBeforeImageRequest([])
  const edited = {
    ...context,
    phases: context.phases.map((phase) =>
      phase.snapshotId === server.id
        ? {
            ...phase,
            pausedWallMs: Date.parse('2026-09-20T00:00:01.000Z'),
            hash: sha256('server stop pixels'),
          }
        : phase,
    ),
  }
  // Act and Assert
  assert.throws(() => validateRecordingContext(edited, study.workspaceKey), {
    message: 'Recording pause time sits beside its pixels.',
  })
})

// Value: protects=Issue 429 Task 2 (criterion 3), kept for pausedWallMs: a replay context whose phase holds a pause time and names no stop (no snapshotId) is refused; fails_when=validateRecordingContext accepts a pause time no observation owns; no_claim=how such a context could be written (the build never writes it)
test('a replay context with a pause time on a phase without a snapshotId is refused', () => {
  // Arrange
  const { study, server, context } = pausedBeforeImageRequest([])
  const edited = {
    ...context,
    phases: context.phases.map((phase) => {
      if (phase.snapshotId !== server.id) return phase
      const { snapshotId: _snapshotId, ...withoutStop } = phase
      return {
        ...withoutStop,
        pausedWallMs: Date.parse('2026-09-20T00:00:01.000Z'),
      }
    }),
  }
  // Act and Assert
  assert.throws(() => validateRecordingContext(edited, study.workspaceKey), {
    message: 'Recording pause time lacks its observation.',
  })
})

// Value: protects=/gstack-ship fixing cycle 1 of Cycle 0171 (the refusal moves to the wall clock): a replay context whose stop phase holds a pause wall time (2026-09-20T00:00:04.700Z) later than the wall time of its observation's commit (capturedAt 2026-09-20T00:00:04.600Z) is refused, because the run cannot write it: it notes the pause's wall time before the commit stamps its own; fails_when=validateRecordingContext accepts a pause time after the commit, whose later cutoff could only hide frames the browser drew during the stop's pause; no_claim=how such a context could be written (the build never writes it), a run whose wall clock steps back between the pause and the commit, and a pause time that is too early, which validation cannot refuse because a queued pause can be received before an earlier stop's commit
test('a replay context with a pause time later than its observation’s commit is refused', () => {
  // Arrange
  const { study, server, context } = pausedBeforeImageRequest([])
  const edited = {
    ...context,
    phases: context.phases.map((phase) =>
      phase.snapshotId === server.id
        ? { ...phase, pausedWallMs: Date.parse('2026-09-20T00:00:04.700Z') }
        : phase,
    ),
  }
  // Act and Assert
  assert.throws(() => validateRecordingContext(edited, study.workspaceKey), {
    message: 'Recording pause time follows its observation.',
  })
})

// Value: protects=Issue 429 Task 2, kept for pausedWallMs: a stored replay context whose stop phase has no pause time may be replaced by a later revision whose same phase adds pausedWallMs, because saveContext compares only the values the stored phase holds; the read context then holds the pause time; fails_when=saveContext refuses the added key as "Recorded phase availability changed", or the stored file keeps the earlier context; no_claim=that a real run saves such a pair of revisions (the two contexts are built from hand-written journals; the library and the recording store are real files in a temp folder)
test('a saved replay context without a pause time is replaced by a later revision that adds it', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-pause-time-'))
  context.after(() => removeTestFolder(directory))
  const older = pausedBeforeImageRequest([], false),
    newer = pausedBeforeImageRequest([], true)
  const library = new LearningLibrary(directory, older.study.workspaceKey)
  await library.saveStudy(older.study)
  const store = new RecordingStore(directory, older.study.workspaceKey)
  const writer = await store.start(
    {
      workspaceKey: older.study.workspaceKey,
      studyId: older.study.id,
      instanceId: older.study.instanceId,
      runId: older.study.runId,
      runtimeId: older.study.runId,
      profile: older.study.profile,
      sourceBuild: {
        revision: 'mechanism-test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
    },
    0,
    3,
  )
  await writer.finish(8000)
  await store.saveContext(older.context)
  // Act
  await store.saveContext({ ...newer.context, historyRevision: 2 })
  const saved = await new RecordingStore(
    directory,
    older.study.workspaceKey,
  ).readContext(older.study.id)
  // Assert
  assert.equal(saved.context.historyRevision, 2)
  assert.equal(
    saved.context.phases.find((phase) => phase.snapshotId === older.server.id)
      ?.pausedWallMs,
    1_789_862_401_000,
  )
})

// Value: protects=/gstack-ship fixing cycle 1 of Cycle 0171 (the conservative outcome for a wall clock that steps back between the pause's receipt and the commit): a journal whose snapshot.committed entry names a pause wall time (2026-09-20T00:00:04.700Z) later than the wall time of the observation's commit (capturedAt 2026-09-20T00:00:04.600Z) builds a context whose stop phase holds no pausedWallMs, that context passes validation and the recording store saves it, and the replay at the stop keeps the image-request rule: a frame received after the request (1,600 ms; the request at 1,500 ms) shows at the commit although the browser drew it at 00:00:00.900; fails_when=the builder copies the later pause time, so the run's own context is refused ("Recording pause time follows its observation.") and the replay is left without source and values; no_claim=how often a wall clock steps back during a pause, and a real run's journal (the journal and the film are written by hand; the library and the recording store are real files in a temp folder)
test('a pause wall time later than its commit is not kept: the context saves and the stop keeps the image-request rule', async (context) => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-pause-after-commit-'),
  )
  context.after(() => removeTestFolder(directory))
  const {
    study,
    server,
    context: built,
    index,
  } = pausedBeforeImageRequest(
    [streamFrame(1600, '2026-09-20T00:00:00.900Z')],
    true,
    '2026-09-20T00:00:04.700Z',
  )
  const library = new LearningLibrary(directory, study.workspaceKey)
  await library.saveStudy(study)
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
  await writer.finish(8000)
  // Act
  const validated = validateRecordingContext(
    JSON.parse(JSON.stringify(built)),
    study.workspaceKey,
  )
  await store.saveContext(built)
  const saved = await new RecordingStore(
    directory,
    study.workspaceKey,
  ).readContext(study.id)
  const atCommit = projectRecording(index, saved.context, 4600)
  // Assert
  const serverPhase = validated.phases.find(
    (phase) => phase.snapshotId === server.id,
  )
  assert.equal(serverPhase?.pausedWallMs, undefined)
  assert.equal(serverPhase?.requestedMs, 1500)
  assert.equal(
    saved.context.phases.find((phase) => phase.snapshotId === server.id)
      ?.pausedWallMs,
    undefined,
  )
  assert.equal(atCommit.observation?.id, server.id)
  assert.equal(atCommit.frame?.elapsedMs, 1600)
  assert.equal(atCommit.missing, undefined)
})

// Value: protects=Cycle 0170 /gstack-ship pass 3 (outside voice, verified read-only): a learner secret such as "drawn" masks the journal's reason code to page-not-[masked], so the replay takes the not-drawn sentence from the saved observation's pageDrawn: false, and a demonstrated run's stop never reads that the run "ends partial"; fails_when=the replay context words the reason from the journal text alone, which falls back to the timed-out sentence; no_claim=the masker itself (it masks every journal string that holds a learner secret)
test('the replay at a not-drawn server stop shows the not-drawn sentence when a learner secret masked the journal reason', () => {
  // Arrange: the server stop committed at 4000 ms without an image, its journal reason masked by the secret "drawn"
  const study = pageNotDrawnStudy()
  const server = study.observations.find(
    (observation) => observation.participant === 'server',
  )!
  const events: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'capture.requested',
      elapsedMs: 3990,
      wallTime: '2026-12-09T00:00:03.990Z',
      detail: { phase: 'paused-server', pause: server.pause },
    },
    {
      sequence: 2,
      type: 'capture.unavailable',
      elapsedMs: 3995,
      wallTime: '2026-12-09T00:00:03.995Z',
      detail: {
        phase: 'paused-server',
        pause: server.pause,
        timeoutMs: 3000,
        reason: 'page-not-[masked]',
      },
    },
    {
      sequence: 3,
      type: 'continue.accepted',
      elapsedMs: 5000,
      wallTime: '2026-12-09T00:00:05.000Z',
      detail: {},
    },
  ]
  const context = buildRecordingContext(study, events, 1, (text) => text)
  const index: RecordingIndex = {
    header: {
      version: context.version,
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
      createdAt: study.createdAt,
      startedMs: 0,
      clock: 'runtime-receipt-ms',
      sampleIntervalMs: 50,
      owner: { pid: 1, hostname: 'test', sessionId: study.instanceId },
    },
    entries: [],
    status: 'finalized',
    endMs: 8000,
    lastVerifiedMs: 8000,
  }
  // Act
  const atCommit = projectRecording(index, context, 4000)
  // Assert
  assert.equal(
    context.phases.find((phase) => phase.snapshotId === server.id)?.reason,
    NOT_DRAWN_SENTENCE,
  )
  assert.equal(atCommit.missing, NOT_DRAWN_SENTENCE)
})

// Value: protects=Cycle 0170 Task 11, `pageDrawn` and format 27 go together and the field sits on a server pause only; fails_when=a format 26 study keeps the field, a format 27 study holds none, or a browser pause holds it; no_claim=the run's own choice of the field
test('pageDrawn exists in format 27 only, on a server observation, and a format 27 study holds one', () => {
  const inBaseFormat = {
    ...pageNotDrawnStudy(BASE_FORMAT),
    captures: createOperationsStudy().captures,
    finalOutcome: 'partial' as const,
  }
  const withoutField = {
    ...pageNotDrawnStudy(27, false),
    finalOutcome: 'partial' as const,
  }
  const plain = pageNotDrawnStudy()
  const onBrowser = {
    ...plain,
    observations: plain.observations.map((observation) =>
      observation.participant === 'browser'
        ? { ...observation, pageDrawn: false as const }
        : observation,
    ),
  }
  assert.throws(
    () => decodeConfiguredStudy(inBaseFormat, inBaseFormat.workspaceKey),
    /Only a study of format 27 keeps pageDrawn/,
  )
  assert.throws(
    () => decodeConfiguredStudy(withoutField, withoutField.workspaceKey),
    /A study of format 27 holds a pageDrawn field/,
  )
  assert.throws(
    () => decodeConfiguredStudy(onBrowser, onBrowser.workspaceKey),
    /Only a server observation keeps pageDrawn/,
  )
})

// Value: protects=Cycle 0170 Task 11, Codebook 0.2.165.0 and older (readable up to 26, simulated by their readable version; no older build is run) list a .study.v27.json archive as saved by a newer Codebook and refuse to read it with NewerStudyFormatError, while this Codebook reads format 27; fails_when=the file name rule stops recognising v27, its sidecar is listed as a study, the older reader decodes it, or this Codebook refuses 27; no_claim=the 0.2.165.0 binary
test('a reader limited to 26 lists a .study.v27.json archive as saved by a newer Codebook and refuses to read it; this one reads it', async () => {
  // Arrange
  const frozenConstants = { READABLE_STUDY_VERSION: 26 }
  const olderArchive = await loadModule<typeof NewerStudyArchiveModule>(
    resolve(__dirname, '../utils/newerStudyArchive.js'),
    { '../constants': frozenConstants },
  )
  const olderReader = await loadModule<typeof AssertReadableStudyFormatModule>(
    resolve(__dirname, '../utils/assertReadableStudyFormat.js'),
    { '../constants': frozenConstants },
  )
  const study = pageNotDrawnStudy()
  // Act
  const archive = olderArchive.newerStudyArchive('a_b.study.v27.json')
  const sidecar = olderArchive.newerStudyArchive('a_b.study.meta.v27.json')
  // Assert
  assert.deepEqual({ ...archive }, { id: 'a_b', version: 27 })
  assert.equal(sidecar, undefined)
  assert.throws(
    () => olderReader.assertReadableStudyFormat(study),
    (error: Error & { savedFormat?: number }) =>
      error.constructor.name === 'NewerStudyFormatError' &&
      error.savedFormat === 27,
  )
  assert.doesNotThrow(() => assertReadableStudyFormat(study))
})

// Value: protects=Cycle 0170 Task 11, a version 3 save takes format 27 at its first pause with `pageDrawn: false`, over format 26 too, and a checkpoint may move from 26 to 27 but not back; the observation keeps the field in format 27 only, and a moment without a pageRequests fact says so in format 27 as in 26; fails_when=the format stays 26 or lower, the move is refused or allowed backwards, the field leaks into another format, or a format 27 moment says nothing about page requests; no_claim=the library's move between archives (studyFormat26.test.ts covers that path)
test('a save takes format 27 at its first undrawn server pause, over format 26, and keeps the field only there', () => {
  // Arrange
  const study = pageNotDrawnStudy()
  const server = study.observations.find(
    (observation) => observation.participant === 'server',
  )!
  const fact = { pageRequests: { available: true } } as never
  // Act
  const format = studyFormatOfEvidence(study.configuration, [
    fact,
    { pageDrawn: false },
  ])
  const withoutField = studyFormatOfEvidence(study.configuration, [fact])
  const subject = (version: number) => ({
    version: version as ConfiguredStudy['version'],
    configuration: study.configuration,
    observations: [fact],
  })
  // Assert
  assert.equal(format, 27)
  assert.equal(withoutField, 26)
  assert.equal(isCheckpointFormatKept(subject(26), subject(27)), true)
  assert.equal(isCheckpointFormatKept(subject(27), subject(26)), false)
  assert.equal(observationOfFormat(server, study).pageDrawn, false)
  assert.equal(
    observationOfFormat(server, { ...study, version: 26 }).pageDrawn,
    undefined,
  )
  assert.deepEqual(pageRequestsNoteOf({}, 27), {
    pageRequestsSentence: PAGE_REQUESTS_NOT_RECORDED_SENTENCE,
  })
})
