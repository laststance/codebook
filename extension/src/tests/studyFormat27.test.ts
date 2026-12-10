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
import type { RecordingIndex } from '../recordingSchemas'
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

// Value: protects=Cycle 0170 /gstack-ship pass 3: a frame recorded before the run asked for a stop's image is replaced at the stop by the not-drawn sentence, also one recorded after the pause began and before that request (the stop's inspection: 900 ms, between the pause at 700 ms and the request at 1,000 ms), because the saved study keeps no earlier moment of the pause; fails_when=the projection shows a frame from before the image's request at a stop that has none; no_claim=the residual window between the pause and the request, which the README names
test('the replay at a stop without an image replaces a frame recorded before its image was requested with the not-drawn sentence', () => {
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

// Value: protects=the released rule at a stop without its own image, kept by Issue 429's decision to close Task 2 by evidence (/gstack-ship fixing cycle 2 of Cycle 0171: the pause time is withdrawn): the replay at the stop shows what the run received from the stop's image request on and the stop's sentence before that; with only a frame the run received after the pause (700 ms) and before the image request (1,000 ms) the stop's commit (4,100 ms) shows the not-drawn sentence and no frame, and with a later frame received exactly at the request it shows that frame and no sentence; fails_when=a cutoff earlier than the image request returns (a pause time, so the frame received at 900 ms shows beside the stop's values), or the cutoff moves past the request (the frame received at 1,000 ms is hidden); no_claim=when the browser drew either frame: the recording holds no time that orders a frame against the pause within the capture and delivery latency (Chromium stamps a screencast frame when DevTools processes it), so a frame received at or after the request may still show the page from before the pause; a regression check, green on c297ba357 and now; the journal and the films are written by hand
test('the replay at a stop without an image shows what the run received from the image request on, and the stop’s sentence before it', () => {
  // Arrange
  const beforeRequestOnly = imageRequestedBeforeCommit([900])
  const atRequest = imageRequestedBeforeCommit([900, 1000])
  // Act
  const atCommitBeforeRequestOnly = projectRecording(
    beforeRequestOnly.index,
    beforeRequestOnly.context,
    4100,
  )
  const atCommitAtRequest = projectRecording(
    atRequest.index,
    atRequest.context,
    4100,
  )
  // Assert
  assert.equal(
    atCommitBeforeRequestOnly.observation?.id,
    beforeRequestOnly.server.id,
  )
  assert.equal(atCommitBeforeRequestOnly.frame, undefined)
  assert.equal(atCommitBeforeRequestOnly.missing, NOT_DRAWN_SENTENCE)
  assert.equal(atCommitAtRequest.observation?.id, atRequest.server.id)
  assert.equal(atCommitAtRequest.frame?.elapsedMs, 1000)
  assert.equal(atCommitAtRequest.missing, undefined)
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
