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
 * @param drawnAt - When the browser captured each frame, as ISO wall times in the order of `frames`, carried as the frame's `browserTimestamp` in seconds; a frame past the list's end names no capture time.
 * @returns The film's verified index, which ends at 8,000 ms.
 * @example filmOf(study, stored.version, [3500]).entries[0]?.elapsedMs // => 3500
 */
function filmOf(
  study: ConfiguredStudy,
  version: RecordingIndex['header']['version'],
  frames: number[],
  drawnAt: readonly string[] = [],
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
    entries: frames.map((elapsedMs, order) => {
      const capturedAt = drawnAt[order]
      return {
        type: 'frame' as const,
        sequence: order + 1,
        elapsedMs,
        hash: sha256(`frame at ${elapsedMs} ms`),
        byteLength: 68,
        width: 1,
        height: 1,
        kind: 'stream' as const,
        // A frame the list names a capture time for carries it in seconds, as the screencast does.
        ...(capturedAt === undefined
          ? {}
          : { browserTimestamp: Date.parse(capturedAt) / 1_000 }),
      }
    }),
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

// Value: protects=review round of Cycle 0171 (ocr3, Medium): a stop whose required inspection failed before the run asked for its image (its saved image entry is failed with the inspection's failure; its phase holds no requestedMs) takes no reason at read time, so the replay at the stop still shows the frame the film recorded during its pause; fails_when=the inspection failure becomes the stop's reason, so the replay shows it in place of the page and, with no requestedMs, cuts off at the commit and hides the frame recorded at 3,500 ms; no_claim=the store's read path (it calls this helper) and a real run: the context is built by today's builder from a journal that holds no capture entry of the stop and no pause time (as a run of 0.2.166 or older writes it), the study is saved as partial as the other cases here, and the film is written by hand
test('a stop whose image was never requested takes no saved sentence, and the replay at the stop still shows the frame of its pause', () => {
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
  assert.deepEqual(read, stored)
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
  })
  assert.equal(atStop.observation?.id, SERVER_STOP_ID)
  assert.equal(atStop.frame?.elapsedMs, 3500)
  assert.equal(atStop.missing, undefined)
})

// Value: protects=/gstack-ship pass 1 of Cycle 0171 (specialist testing finding): a stop whose required inspection failed before the run asked for its image, in a run of this version (its snapshot.committed entry names pausedWallMs; the journal holds no capture entry of the stop), gets a phase with the pause time and no requestedMs, and that context passes validation, takes no reason at read time, and the replay at the stop shows the frame the browser drew during its pause; fails_when=validation refuses a pause time without an image request (the recording of every such run would lose its recorded source and values), or the phase takes a reason; no_claim=a real run: the journal and the film are written by hand and the study is saved as partial
test('a stop whose image was never requested keeps its pause time, passes validation and shows the frame of its pause', () => {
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
  const built = buildRecordingContext(
    study,
    journal({
      type: 'snapshot.committed',
      elapsedMs: 4000,
      detail: {
        snapshotId: SERVER_STOP_ID,
        pausedWallMs: Date.parse('2026-09-20T00:00:03.700Z'),
      },
    }),
    1,
    (text) => text,
  )
  // Act
  const stored = validateRecordingContext(
    JSON.parse(JSON.stringify(built)),
    study.workspaceKey,
  )
  const read = withSavedImageReasons(stored, study.captures)
  const atStop = projectRecording(
    filmOf(study, stored.version, [3800], ['2026-09-20T00:00:03.800Z']),
    read,
    4000,
  )
  // Assert
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    pausedWallMs: 1_789_862_403_700,
    snapshotId: SERVER_STOP_ID,
  })
  assert.equal(atStop.observation?.id, SERVER_STOP_ID)
  assert.equal(atStop.frame?.elapsedMs, 3800)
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

// Value: protects=review round of Cycle 0171 (ocr4, Medium), kept by one rule: a stop whose image the run asked for and the secret frame gate withheld (journal capture.requested, then capture.withheld; the study saves the image absent with the gate's sentence; the phase holds requestedMs and pausedWallMs, as this version writes it, and no reason) takes the gate's sentence at read time, so the replay at the stop shows it in place of a frame the browser drew before the pause (received at 500 ms, captured at wall time 00:00:00.500; the pause at 00:00:01.000) and shows a frame drawn during the pause (received at 1,200 ms, captured at 00:00:01.200); fails_when=the withheld stop takes no reason (the frame from before its pause shows beside its values), the helper is limited to contexts without a pause time, or the sentence also replaces the frame drawn after pausedWallMs; no_claim=the store's read path, the film's own withheld gap (the recorder writes it when the screenshot is answered, after the request, so at the commit a real film usually shows that gap, which these films leave out), and a real run: the journal and the films are written by hand and the study is saved as partial
test('a stop whose image was withheld after its request takes the withheld sentence, shown at the stop for a frame from before its pause and not for one from during it', () => {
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
            {
              type: 'snapshot.committed',
              elapsedMs: 4000,
              detail: {
                snapshotId: SERVER_STOP_ID,
                pausedWallMs: Date.parse('2026-09-20T00:00:01.000Z'),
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
  const beforePauseOnly = projectRecording(
    filmOf(study, stored.version, [500], ['2026-09-20T00:00:00.500Z']),
    read,
    4000,
  )
  const duringPause = projectRecording(
    filmOf(
      study,
      stored.version,
      [500, 1200],
      ['2026-09-20T00:00:00.500Z', '2026-09-20T00:00:01.200Z'],
    ),
    read,
    4000,
  )
  // Assert
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    pausedWallMs: 1_789_862_401_000,
    requestedMs: 1500,
    snapshotId: SERVER_STOP_ID,
    reason: WITHHELD_SENTENCE,
  })
  assert.equal(beforePauseOnly.observation?.id, SERVER_STOP_ID)
  assert.equal(beforePauseOnly.frame, undefined)
  assert.equal(beforePauseOnly.missing, WITHHELD_SENTENCE)
  assert.equal(duringPause.observation?.id, SERVER_STOP_ID)
  assert.equal(duringPause.frame?.elapsedMs, 1200)
  assert.equal(duringPause.missing, undefined)
})
