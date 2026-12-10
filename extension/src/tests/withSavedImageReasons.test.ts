import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import type { RecordingIndex } from '../recordingSchemas'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { projectRecording } from '../utils/projectRecording'
import { validateRecordingContext } from '../utils/validateRecordingContext'
import { withSavedImageReasons } from '../utils/withSavedImageReasons'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { createCrossRuntimeStudy } from './utils/createCrossRuntimeStudy'

/** The sentence the saved study keeps for a stop image that did not arrive in time. */
const FAILED_SENTENCE =
  'The page did not deliver an image of this stop in time.'
/** The sentence the saved study keeps for a stop image the run did not owe. */
const ABSENT_SENTENCE =
  'The application was not yet available when the server paused at this stop.'
/** The sentence the saved study keeps for a stop image the secret frame gate withheld (describeWithheldImage, a frame from another origin). */
const WITHHELD_SENTENCE =
  'An image was withheld while a frame from another origin, whose content Codebook cannot read, was on screen after a secret was typed.'
/** The sentence a stop's image entry keeps when its required inspection failed before the run asked for its image. */
const INSPECTION_FAILURE_SENTENCE =
  'Required inspection value:mode is unavailable; captured facts remain readable.'
// The server stop of createCrossRuntimeStudy: committed at 4,000 ms, alone in its phase.
const SERVER_STOP_ID = 'server-session:1'
const SERVER_PAUSE = { sessionId: 'server-session', generation: 1, threadId: 1 }

/**
 * Builds the finalized film of a recording of `study` that holds stream frames recorded at the times given.
 * @param study - The saved study the recording belongs to.
 * @param version - The recording format, which the replay context's `version` must match.
 * @param frames - The recorded times of the film's stream frames.
 * @returns The film's verified index, which ends at 8,000 ms.
 * @example filmOf(study, stored.version, [3500]).entries[0]?.elapsedMs // => 3500
 */
function filmOf(
  study: ConfiguredStudy,
  version: RecordingIndex['header']['version'],
  frames: number[],
): RecordingIndex {
  return {
    header: {
      version,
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
}

/** Numbers journal entries and stamps them as the run's evidence does. @example journal({ type: 'capture.requested', elapsedMs: 1500, detail: {} })[0]?.sequence // 1 */
const journal = (
  ...entries: Pick<RecordedEvent, 'type' | 'elapsedMs' | 'detail'>[]
): RecordedEvent[] =>
  entries.map((entry, position) => ({
    ...entry,
    sequence: position + 1,
    wallTime: '2026-09-20T00:00:10.000Z',
  }))

/**
 * Builds the shared cross-runtime study (a browser stop, the server stop, a browser stop) saved as a partial run whose server stop's image entry is `serverImage` (none when `undefined`), with a replay context in the form 0.2.165 stored for it.
 * In that context the run asked for the server stop's image at 1,500 ms, and no phase holds a `reason`: 0.2.165 took one only from a `capture.failed` entry. The context is not the one 0.2.165 stored: today's builder makes it from a journal without the `capture.unavailable` entry a real timed-out image writes (today's builder would turn that entry into a reason). It is read back from its JSON as the store reads its file.
 * @param serverImage - The server stop's image entry in the saved study.
 * @param serverJournal - Further journal entries of the server stop's image, after its request.
 * @returns The saved study and the stored context.
 * @example olderCrossRuntimeRecording(undefined).stored.phases[3]?.requestedMs // => 1500
 */
function olderCrossRuntimeRecording(
  serverImage: ConfiguredStudy['captures'][number] | undefined,
  ...serverJournal: Pick<RecordedEvent, 'type' | 'elapsedMs' | 'detail'>[]
) {
  const crossRuntime = createCrossRuntimeStudy()
  const study: ConfiguredStudy = {
    ...crossRuntime,
    finalOutcome: 'partial',
    captures: crossRuntime.captures.flatMap((capture) => {
      if (capture.snapshotId !== SERVER_STOP_ID) return [capture]
      return serverImage ? [serverImage] : []
    }),
  }
  const built = buildRecordingContext(
    study,
    journal(
      {
        type: 'capture.requested',
        elapsedMs: 1500,
        detail: { phase: 'paused-server', pause: SERVER_PAUSE },
      },
      ...serverJournal,
    ),
    1,
    (text) => text,
  )
  const stored = validateRecordingContext(
    JSON.parse(JSON.stringify(built)),
    study.workspaceKey,
  )
  return { study, stored }
}

// Value: protects=Issue 429 Task 3: at a stop whose image timed out in a recording of 0.2.165 or older (a failed image entry with its sentence, a phase without hash and reason) the read context carries that sentence as the phase's reason, and nothing else changes; fails_when=the phase stays without a reason (the replay then shows a frame from before the pause), another phase or field changes, or the stored context object is altered; no_claim=the store's read path (recordingContextSavedImageReasons.test.ts), the replay's drawing, and a context written by the 0.2.165 build itself (today's builder makes the same shape from a journal without the capture.unavailable entry)
test('a stop whose saved image failed takes the saved sentence as its reason, and every other phase and field stays as stored', () => {
  // Arrange
  const { study, stored } = olderCrossRuntimeRecording({
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
    status: 'failed',
    reason: FAILED_SENTENCE,
  })
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  // Assert
  assert.deepEqual(read, {
    ...stored,
    phases: [
      { phase: 'before' },
      { phase: 'paused-browser', snapshotId: 'browser-session:1' },
      { phase: 'paused-browser', snapshotId: 'browser-session:2' },
      {
        phase: 'paused-server',
        requestedMs: 1500,
        snapshotId: SERVER_STOP_ID,
        reason: FAILED_SENTENCE,
      },
      { phase: 'after' },
    ],
  })
  assert.deepEqual(stored.phases[3], {
    phase: 'paused-server',
    requestedMs: 1500,
    snapshotId: SERVER_STOP_ID,
  })
})

// Value: protects=Issue 429 Task 3: a stop whose image the run did not owe (an absent entry, as a pause before the application was available is saved) takes that entry's sentence; fails_when=only failed entries give a reason; no_claim=which runs save an absent image
test('a stop whose saved image is absent takes the saved sentence as its reason', () => {
  // Arrange
  const { study, stored } = olderCrossRuntimeRecording({
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
    status: 'absent',
    reason: ABSENT_SENTENCE,
  })
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  // Assert
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    requestedMs: 1500,
    snapshotId: SERVER_STOP_ID,
    reason: ABSENT_SENTENCE,
  })
})

// Value: protects=Issue 429 Task 3: an image still being captured, an image the study holds, and no entry at all say nothing about a missing image, so the phase stays as stored; fails_when=a pending entry's "Capturing…" text or any other text becomes the stop's reason (the replay would then hide the frames at a stop that has an image or is still waiting for one); no_claim=none beyond protects
for (const [kind, serverImage] of [
  [
    'pending',
    {
      phase: 'paused-server',
      snapshotId: SERVER_STOP_ID,
      status: 'pending',
      reason: 'Capturing this observation…',
    },
  ],
  [
    'captured',
    {
      phase: 'paused-server',
      snapshotId: SERVER_STOP_ID,
      status: 'captured',
      base64: Buffer.from('paused').toString('base64'),
      hash: sha256('paused'),
    },
  ],
  ['missing', undefined],
] as const)
  test(`a stop whose saved image is ${kind} takes no reason`, () => {
    // Arrange
    const { study, stored } = olderCrossRuntimeRecording(serverImage)
    // Act
    const read = withSavedImageReasons(stored, study.captures)
    // Assert
    assert.deepEqual(read, stored)
    assert.deepEqual(read.phases[3], {
      phase: 'paused-server',
      requestedMs: 1500,
      snapshotId: SERVER_STOP_ID,
    })
  })

// Value: protects=Issue 429 Task 3: a reason the stored phase already holds (a capture.failed entry's error) is the recorded one and stays; fails_when=the saved study's sentence replaces it; no_claim=none beyond protects
test('a stop whose stored phase already has a reason keeps it', () => {
  // Arrange
  const { study, stored } = olderCrossRuntimeRecording(
    {
      phase: 'paused-server',
      snapshotId: SERVER_STOP_ID,
      status: 'failed',
      reason: FAILED_SENTENCE,
    },
    {
      type: 'capture.failed',
      elapsedMs: 1600,
      detail: {
        phase: 'paused-server',
        pause: SERVER_PAUSE,
        reason: 'Renderer did not acknowledge exact phase bytes',
      },
    },
  )
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  // Assert
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    requestedMs: 1500,
    snapshotId: SERVER_STOP_ID,
    failedMs: 1600,
    reason: 'Renderer did not acknowledge exact phase bytes',
  })
})

// Value: protects=Issue 429 Task 3: a saved sentence longer than a context's reason may be (1,024 characters) is cut to 1,024, as the context's own reasons are; fails_when=the whole sentence is kept (a context reason over the limit) or it is dropped; no_claim=how a sentence that long is saved
test('a saved sentence longer than 1,024 characters is cut to its first 1,024', () => {
  // Arrange
  const { study, stored } = olderCrossRuntimeRecording({
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
    status: 'failed',
    reason: 'A'.repeat(1_100),
  })
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  // Assert
  assert.equal(read.phases[3]?.reason, 'A'.repeat(1_024))
})

// Value: protects=a case Issue 429 does not decide, kept as before the change: a saved entry whose sentence is empty (the study's schema allows it, a run never writes it) gives no reason, since a context's reason holds at least one character and an empty one would replace the stop's frame with no text; fails_when=the stop takes an empty reason; no_claim=how such an entry is saved
test('a stop whose saved image has an empty sentence takes no reason', () => {
  // Arrange
  const { study, stored } = olderCrossRuntimeRecording({
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
    status: 'failed',
    reason: '',
  })
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  // Assert
  assert.deepEqual(read, stored)
})

// Value: protects=Issue 429 Task 3: a study with one observation may name that stop's image by phase alone (the decoder allows it), and that entry's sentence becomes the stop's reason; fails_when=only an entry with the stop's snapshotId counts; no_claim=none beyond protects
test('in a study with one observation an image entry that names no stop gives that stop its sentence', () => {
  // Arrange
  const configured = createConfiguredStudy()
  const study: ConfiguredStudy = {
    ...configured,
    finalOutcome: 'partial',
    captures: configured.captures.map((capture) =>
      capture.phase === 'paused-browser'
        ? { phase: 'paused-browser', status: 'failed', reason: FAILED_SENTENCE }
        : capture,
    ),
  }
  const stored = validateRecordingContext(
    JSON.parse(
      JSON.stringify(
        buildRecordingContext(
          study,
          journal({
            type: 'capture.requested',
            elapsedMs: 1990,
            detail: { phase: 'paused-browser' },
          }),
          1,
          (text) => text,
        ),
      ),
    ),
    study.workspaceKey,
  )
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  // Assert
  assert.deepEqual(read.phases, [
    { phase: 'before' },
    {
      phase: 'paused-browser',
      requestedMs: 1990,
      snapshotId: 'browser-session:1',
      reason: FAILED_SENTENCE,
    },
    { phase: 'after' },
  ])
})

// Value: protects=Issue 429 Task 3: an entry that names no stop cannot tell which of two stops of its phase it belongs to, so neither takes its sentence, while a stop alone in its own phase still does; every stop's image was requested, so only the entry's form decides; fails_when=both browser stops take the sentence, or the rule counts every observation of the study instead of those of the phase; no_claim=none beyond protects
test('with two observations of a phase an image entry that names no stop gives neither of them its sentence', () => {
  // Arrange
  const crossRuntime = createCrossRuntimeStudy()
  const [firstBrowser, , lastBrowser] = crossRuntime.observations
  const study: ConfiguredStudy = {
    ...crossRuntime,
    finalOutcome: 'partial',
    captures: [
      crossRuntime.captures[0]!,
      { phase: 'paused-browser', status: 'failed', reason: FAILED_SENTENCE },
      { phase: 'paused-server', status: 'absent', reason: ABSENT_SENTENCE },
      crossRuntime.captures[4]!,
    ],
  }
  const stored = validateRecordingContext(
    JSON.parse(
      JSON.stringify(
        buildRecordingContext(
          study,
          journal(
            {
              type: 'capture.requested',
              elapsedMs: 1900,
              detail: { phase: 'paused-browser', pause: firstBrowser!.pause },
            },
            {
              type: 'capture.requested',
              elapsedMs: 3900,
              detail: { phase: 'paused-server', pause: SERVER_PAUSE },
            },
            {
              type: 'capture.requested',
              elapsedMs: 5900,
              detail: { phase: 'paused-browser', pause: lastBrowser!.pause },
            },
          ),
          1,
          (text) => text,
        ),
      ),
    ),
    study.workspaceKey,
  )
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  // Assert
  assert.deepEqual(read.phases, [
    { phase: 'before' },
    {
      phase: 'paused-browser',
      requestedMs: 1900,
      snapshotId: 'browser-session:1',
    },
    {
      phase: 'paused-browser',
      requestedMs: 5900,
      snapshotId: 'browser-session:2',
    },
    {
      phase: 'paused-server',
      requestedMs: 3900,
      snapshotId: SERVER_STOP_ID,
      reason: ABSENT_SENTENCE,
    },
    { phase: 'after' },
  ])
})

// Value: protects=review round of Cycle 0171 (ocr3, Medium: the inspection failure text never replaces the page) and /gstack-ship pass 2 (Codex structured P1-2: the film's last frame, which can be one received before the stop, no longer shows beside the stop's values): a stop whose required inspection failed before the run asked for its image (its saved image entry is failed with the inspection's failure; its phase holds no requestedMs) takes Codebook's sentence "No image of this stop was taken." at read time, so the replay at the stop's commit (4,000 ms) shows that sentence and not the frame the film received at 3,500 ms; fails_when=the phase takes no reason (the earlier frame shows beside the stop's values, as on 3c2ff9f37), or it takes the inspection failure text, which the chat reads and which says nothing about the page; no_claim=when the browser drew the frame, the store's read path (it calls this helper) and a real run: the context is built by today's builder from a journal that holds no capture entry of the stop (as a run whose required inspection failed writes it), the study is saved as partial as the other cases here, and the film is written by hand
test('a stop whose image was never requested and whose saved image failed says that no image was taken, not its inspection failure, in place of the film’s earlier frame', () => {
  // Arrange
  const crossRuntime = createCrossRuntimeStudy()
  const study: ConfiguredStudy = {
    ...crossRuntime,
    finalOutcome: 'partial',
    captures: crossRuntime.captures.map((capture) =>
      capture.snapshotId === SERVER_STOP_ID
        ? {
            phase: 'paused-server',
            snapshotId: SERVER_STOP_ID,
            status: 'failed',
            reason: INSPECTION_FAILURE_SENTENCE,
          }
        : capture,
    ),
  }
  const stored = validateRecordingContext(
    JSON.parse(
      JSON.stringify(buildRecordingContext(study, [], 1, (text) => text)),
    ),
    study.workspaceKey,
  )
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  const atStop = projectRecording(
    filmOf(study, stored.version, [3500]),
    read,
    4000,
  )
  // Assert
  assert.deepEqual(stored.phases[3], {
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
  })
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
    reason: 'No image of this stop was taken.',
  })
  assert.equal(atStop.observation?.id, SERVER_STOP_ID)
  assert.equal(atStop.frame, undefined)
  assert.equal(atStop.missing, 'No image of this stop was taken.')
})

// Value: protects=/gstack-ship pass 2 of Cycle 0171 (Codex review of the item 2 sketch, answer-v2): a stop whose image the recording holds although a learner secret masked the journal's phase name at write (the journal's capture entries name "[masked]-server", so the built phase holds no requestedMs, hash or reason) and whose saved image entry is captured takes no reason at read time, so the replay at the stop's commit (4,000 ms) shows the film's frame (received at 3,500 ms) and no sentence; fails_when=the read-time sentence reaches every phase without requestedMs, so the stop's own captured image is hidden behind "No image of this stop was taken."; no_claim=the masker itself (the masked phase name is written by hand) and a real run; a regression check, green on 3c2ff9f37 and now
test('a stop whose captured image the journal names under a masked phase takes no sentence, and the replay shows the film’s frame there', () => {
  // Arrange
  const study = createCrossRuntimeStudy()
  const stored = validateRecordingContext(
    JSON.parse(
      JSON.stringify(
        buildRecordingContext(
          study,
          journal(
            {
              type: 'capture.requested',
              elapsedMs: 3400,
              detail: { phase: '[masked]-server', pause: SERVER_PAUSE },
            },
            {
              type: 'capture.response-received',
              elapsedMs: 3500,
              detail: {
                phase: '[masked]-server',
                pause: SERVER_PAUSE,
                hash: sha256('server stop pixels'),
              },
            },
          ),
          1,
          (text) => text,
        ),
      ),
    ),
    study.workspaceKey,
  )
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  const atStop = projectRecording(
    filmOf(study, stored.version, [3500]),
    read,
    4000,
  )
  // Assert
  assert.equal(
    study.captures.find((capture) => capture.snapshotId === SERVER_STOP_ID)
      ?.status,
    'captured',
  )
  assert.deepEqual(read, stored)
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
  })
  assert.equal(atStop.observation?.id, SERVER_STOP_ID)
  assert.equal(atStop.frame?.elapsedMs, 3500)
  assert.equal(atStop.missing, undefined)
})

// Value: protects=/gstack-ship pass 2 of Cycle 0171 (the read-time sentence is for a failed entry only): a stop whose image the run never asked for and whose saved image entry is absent (an image the run did not owe) takes no reason at read time, so the replay at the stop's commit (4,000 ms) shows the film's frame (received at 3,500 ms) and no sentence; fails_when=an absent entry also gives "No image of this stop was taken." or its own sentence to a phase without requestedMs; no_claim=which run saves an absent image without an image request (no current writer does: the run asks for every stop image it takes or excuses), and a real run; a regression check, green on 3c2ff9f37 and now
test('a stop whose image was never requested and whose saved image is absent takes no sentence, and the replay shows the film’s frame there', () => {
  // Arrange
  const crossRuntime = createCrossRuntimeStudy()
  const study: ConfiguredStudy = {
    ...crossRuntime,
    finalOutcome: 'partial',
    captures: crossRuntime.captures.map((capture) =>
      capture.snapshotId === SERVER_STOP_ID
        ? {
            phase: 'paused-server',
            snapshotId: SERVER_STOP_ID,
            status: 'absent',
            reason: ABSENT_SENTENCE,
          }
        : capture,
    ),
  }
  const stored = validateRecordingContext(
    JSON.parse(
      JSON.stringify(buildRecordingContext(study, [], 1, (text) => text)),
    ),
    study.workspaceKey,
  )
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  const atStop = projectRecording(
    filmOf(study, stored.version, [3500]),
    read,
    4000,
  )
  // Assert
  assert.deepEqual(read, stored)
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
  })
  assert.equal(atStop.observation?.id, SERVER_STOP_ID)
  assert.equal(atStop.frame?.elapsedMs, 3500)
  assert.equal(atStop.missing, undefined)
})

// Value: protects=Issue 429 Task 3: only a stop's phase without an image takes a saved sentence: a phase whose image the recording holds (a hash) and a phase of no stop (the result image) stay as stored even beside a failed entry; fails_when=a stop with recorded pixels or the after phase takes a reason, which would hide frames the recording holds; no_claim=how a study comes to hold a failed entry beside recorded pixels
test('a stop whose image the recording holds and the result phase take no saved sentence', () => {
  // Arrange
  const { study, stored } = olderCrossRuntimeRecording(
    {
      phase: 'paused-server',
      snapshotId: SERVER_STOP_ID,
      status: 'failed',
      reason: FAILED_SENTENCE,
    },
    {
      type: 'capture.response-received',
      elapsedMs: 1600,
      detail: {
        phase: 'paused-server',
        pause: SERVER_PAUSE,
        hash: sha256('server pixels'),
      },
    },
  )
  const captures: ConfiguredStudy['captures'] = [
    ...study.captures.filter((capture) => capture.phase !== 'after'),
    { phase: 'after', status: 'failed', reason: FAILED_SENTENCE },
  ]
  // Act
  const read = withSavedImageReasons(stored, captures)
  // Assert
  assert.deepEqual(read, stored)
  assert.equal(read.phases[3]?.hash, sha256('server pixels'))
  assert.deepEqual(read.phases[4], { phase: 'after' })
})

// Value: protects=Issue 429 Task 3, criterion 4: the replay of a recording 0.2.165 saved, at a stop whose image timed out, shows the saved study's sentence and no frame, as the Study pane does there, because the read context now carries the reason and the cutoff is the image request the context already holds (1,500 ms); fails_when=the frame recorded at 500 ms, before the request and the pause, shows beside the stop's values (the projection of the stored context as it is); no_claim=the store's read path, the replay's drawing, a frame recorded between the pause and the request (Task 2), and a context written by the 0.2.165 build itself (today's builder makes the same shape from a journal without the capture.unavailable entry)
test('the replay of an older recording at a stop whose saved image failed shows the saved sentence and not a frame from before the image request', () => {
  // Arrange
  const { study, stored } = olderCrossRuntimeRecording({
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
    status: 'failed',
    reason: FAILED_SENTENCE,
  })
  const index: RecordingIndex = {
    header: {
      version: stored.version,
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
    entries: [
      {
        type: 'frame',
        sequence: 1,
        elapsedMs: 500,
        hash: sha256('frame at 500 ms'),
        byteLength: 68,
        width: 1,
        height: 1,
        kind: 'stream',
      },
    ],
    status: 'finalized',
    endMs: 8000,
    lastVerifiedMs: 8000,
  }
  // Act
  const atStop = projectRecording(
    index,
    withSavedImageReasons(stored, study.captures),
    4000,
  )
  // Assert
  assert.equal(atStop.observation?.id, SERVER_STOP_ID)
  assert.equal(atStop.frame, undefined)
  assert.equal(atStop.missing, FAILED_SENTENCE)
})

// Value: protects=review round of Cycle 0171 (ocr4, Medium), kept by one rule: a stop whose image the run asked for and the secret frame gate withheld (journal capture.requested, then capture.withheld; the study saves the image absent with the gate's sentence; the phase holds requestedMs and no reason) takes the gate's sentence at read time, so the replay at the stop shows it in place of a frame the run received before the image request (500 ms; the request at 1,500 ms) and shows a frame received after the request (1,600 ms), by the released rule; fails_when=the withheld stop takes no reason (the frame from before its request shows beside its values), or the sentence also replaces the frame received after the request; no_claim=when the browser drew either frame, the store's read path, the film's own withheld gap (the recorder writes it when the screenshot is answered, after the request, so at the commit a real film usually shows that gap, which these films leave out), and a real run: the journal and the films are written by hand and the study is saved as partial
test('a stop whose image was withheld after its request takes the withheld sentence, shown at the stop for a frame from before its request and not for one from after it', () => {
  // Arrange
  const crossRuntime = createCrossRuntimeStudy()
  const study: ConfiguredStudy = {
    ...crossRuntime,
    finalOutcome: 'partial',
    captures: crossRuntime.captures.map((capture) =>
      capture.snapshotId === SERVER_STOP_ID
        ? {
            phase: 'paused-server',
            snapshotId: SERVER_STOP_ID,
            status: 'absent',
            reason: WITHHELD_SENTENCE,
          }
        : capture,
    ),
  }
  const stored = validateRecordingContext(
    JSON.parse(
      JSON.stringify(
        buildRecordingContext(
          study,
          journal(
            {
              type: 'capture.requested',
              elapsedMs: 1500,
              detail: { phase: 'paused-server', pause: SERVER_PAUSE },
            },
            {
              type: 'capture.withheld',
              elapsedMs: 1600,
              detail: {
                phase: 'paused-server',
                pause: SERVER_PAUSE,
                reason: 'cross-origin-frame',
              },
            },
          ),
          1,
          (text) => text,
        ),
      ),
    ),
    study.workspaceKey,
  )
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  const beforeRequestOnly = projectRecording(
    filmOf(study, stored.version, [500]),
    read,
    4000,
  )
  const afterRequest = projectRecording(
    filmOf(study, stored.version, [500, 1600]),
    read,
    4000,
  )
  // Assert
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    requestedMs: 1500,
    snapshotId: SERVER_STOP_ID,
    reason: WITHHELD_SENTENCE,
  })
  assert.equal(beforeRequestOnly.observation?.id, SERVER_STOP_ID)
  assert.equal(beforeRequestOnly.frame, undefined)
  assert.equal(beforeRequestOnly.missing, WITHHELD_SENTENCE)
  assert.equal(afterRequest.observation?.id, SERVER_STOP_ID)
  assert.equal(afterRequest.frame?.elapsedMs, 1600)
  assert.equal(afterRequest.missing, undefined)
})
