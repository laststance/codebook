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
/** The sentence a run assigns to a server stop's image the page did not deliver within 3 s (SERVER_STOP_IMAGE_UNAVAILABLE_TEXT), as the saved study keeps it. */
const SERVER_TIMEOUT_SENTENCE =
  'The page drew no image while the server was paused at this stop within 3 s; the stop keeps its source and values, and the run goes on and ends partial.'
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

/**
 * Builds the shared cross-runtime study saved as a partial run whose server stop's image entry is `serverImage`, with a replay context stored for it from a journal of Codebook 0.2.166.0 or older in which a learner secret typed before the stop (`paused`) masked the phase name of the stop's capture entries: they name `[masked]-server`, so the stored phase of the stop holds no `requestedMs`, no `hash` and no `reason` although the run asked for its image at 1,500 ms.
 * The context is built by today's builder from that journal, which gives the shape 0.2.166.0 stored, and read back from its JSON as the store reads its file.
 * @param serverImage - The server stop's image entry in the saved study.
 * @param serverJournal - Further journal entries of the server stop's image, after its request, with the masked phase name.
 * @returns The saved study and the stored context.
 * @example olderMaskedPhaseRecording(failedEntry).stored.phases[3] // => { phase: 'paused-server', snapshotId: 'server-session:1' }
 */
function olderMaskedPhaseRecording(
  serverImage: ConfiguredStudy['captures'][number],
  ...serverJournal: Pick<RecordedEvent, 'type' | 'elapsedMs' | 'detail'>[]
) {
  const crossRuntime = createCrossRuntimeStudy()
  const study: ConfiguredStudy = {
    ...crossRuntime,
    finalOutcome: 'partial',
    captures: crossRuntime.captures.map((capture) =>
      capture.snapshotId === SERVER_STOP_ID ? serverImage : capture,
    ),
  }
  const built = buildRecordingContext(
    study,
    journal(
      {
        type: 'capture.requested',
        elapsedMs: 1500,
        detail: { phase: '[masked]-server', pause: SERVER_PAUSE },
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

// Value: protects=Issue 429 Task 3 & Cycle 0172 safe truncation: a saved sentence longer than a context's reason may be (1,024 characters) is cut via cutToSavedTextLimit to at most 1,024 characters with the truncation marker and without splitting [masked], as the context's own reasons are; fails_when=the whole sentence is kept (a context reason over the limit), it is dropped, or [masked] is split; no_claim=how a sentence that long is saved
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
  assert.equal(read.phases[3]?.reason, `${'A'.repeat(1_011)}… [truncated]`)
  assert.equal(read.phases[3]?.reason?.length, 1_024)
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

// Value: protects=the final-range check of Cycle 0171 (the second focused Codex check, P2): a failed image entry whose saved reason is empty (the saved format allows it; no run writes one) on a stop without a stored image request still reads "No image of this stop was taken.", as it did before the absent-entry rule of 9156f0ea4, so the replay at the stop's commit (4,000 ms) shows that sentence in place of the film's earlier frame (received at 3,500 ms); fails_when=the empty reason returns early and the film's frame shows (red on 9156f0ea4); no_claim=an absent entry with an empty reason (it adds nothing, like a default sentence), a phase that holds its image request (an empty saved sentence adds nothing there, its own test), and a real run
test('a stop whose image was never requested and whose saved image failed with an empty reason says that no image was taken, in place of the film’s earlier frame', () => {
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
            reason: '',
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

// Value: protects=/gstack-ship pass 2 of Cycle 0171 (the read-time sentence that no image was taken is for a failed entry only) and the final-range check (an absent entry reads its saved text unless it is a default sentence): a stop whose image the run never asked for and whose saved image entry is absent with the save default sentence ("No confirmed image for this phase.", which names no cause) takes no reason at read time, so the replay at the stop's commit (4,000 ms) shows the film's frame (received at 3,500 ms) and no sentence; fails_when=such an absent entry gives "No image of this stop was taken." or the default sentence to a phase without requestedMs; no_claim=an absent entry with a sentence that names a cause (the withheld and masked cases below take it), which run saves an absent image without an image request (no current writer does: the run asks for every stop image it takes or excuses), and a real run; a regression check, green on 3c2ff9f37, d950a6854, 07e5d3a3c and now
test('a stop whose image was never requested and whose saved image is absent with the save default sentence takes no sentence, and the replay shows the film’s frame there', () => {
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
            reason: 'No confirmed image for this phase.',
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

// Value: protects=/gstack-ship pass 3 of Cycle 0171 (Codex structured P1-1 = outside voice 2; every reader found it): in a recording of Codebook 0.2.166.0 or older whose journal masked the stop's phase name (the learner typed "paused" before the stop, so capture.requested and capture.unavailable name "[masked]-server" and the stored phase holds no requestedMs), a stop whose image timed out (saved failed with Codebook's server timeout sentence) reads that sentence at read time, and the replay at the stop's commit (4,000 ms) shows it and not the frame the film received at 3,500 ms; fails_when=the phase reads "No image of this stop was taken." (as on d950a6854), which hides the saved reason, or no reason (the earlier frame shows beside the stop's values); no_claim=the cutoff without a stored request (the stop's commit, projectRecording's released fallback, so a frame received after the lost request is replaced too), the store's read path, and a real 0.2.166 journal (written by hand with the masked phase name)
test('in an older recording whose journal masked the stop’s phase name, a stop whose image timed out reads its saved timeout sentence, shown in place of the film’s earlier frame', () => {
  // Arrange
  const { study, stored } = olderMaskedPhaseRecording(
    {
      phase: 'paused-server',
      snapshotId: SERVER_STOP_ID,
      status: 'failed',
      reason: SERVER_TIMEOUT_SENTENCE,
    },
    {
      type: 'capture.unavailable',
      elapsedMs: 3900,
      detail: {
        phase: '[masked]-server',
        pause: SERVER_PAUSE,
        timeoutMs: 3000,
      },
    },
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
    reason: SERVER_TIMEOUT_SENTENCE,
  })
  assert.equal(atStop.observation?.id, SERVER_STOP_ID)
  assert.equal(atStop.frame, undefined)
  assert.equal(atStop.missing, SERVER_TIMEOUT_SENTENCE)
})

// Value: protects=/gstack-ship pass 3 of Cycle 0171 (Codex structured P1-1 = outside voice 2) and the README's "A stop whose image was withheld shows its withheld sentence there too, in a recording of any version": in a recording of Codebook 0.2.166.0 or older whose journal masked the stop's phase name (capture.requested and capture.withheld name "[masked]-server", so the stored phase holds no requestedMs), a stop whose image the secret frame gate withheld (saved absent with the gate's sentence) reads that sentence, and the replay at the stop's commit (4,000 ms) shows it and not the frame the film received at 3,500 ms; fails_when=the phase takes no reason (as on d950a6854: the earlier frame shows beside the stop's values) or reads "No image of this stop was taken."; no_claim=the cutoff without a stored request (the stop's commit), the film's own withheld gap (left out of this film), the store's read path, and a real 0.2.166 journal (written by hand)
test('in an older recording whose journal masked the stop’s phase name, a stop whose image was withheld reads its withheld sentence, shown in place of the film’s earlier frame', () => {
  // Arrange
  const { study, stored } = olderMaskedPhaseRecording(
    {
      phase: 'paused-server',
      snapshotId: SERVER_STOP_ID,
      status: 'absent',
      reason: WITHHELD_SENTENCE,
    },
    {
      type: 'capture.withheld',
      elapsedMs: 1600,
      detail: {
        phase: '[masked]-server',
        pause: SERVER_PAUSE,
        reason: 'cross-origin-frame',
      },
    },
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
    reason: WITHHELD_SENTENCE,
  })
  assert.equal(atStop.observation?.id, SERVER_STOP_ID)
  assert.equal(atStop.frame, undefined)
  assert.equal(atStop.missing, WITHHELD_SENTENCE)
})

// Value: protects=the final-range check of Cycle 0171 (focused Codex check, P1): Codebook 0.2.166.0 and older masked a saved image sentence with the learner's secrets, so a secret typed before the stop (`paused`) masked both the journal's phase name (the stored phase holds no requestedMs) and the saved not-drawn sentence ("… the server [masked] at this stop …"), which no longer equals a run's sentence; that absent entry still reads its saved text at read time, as saved (nothing masked is restored), and the replay at the stop's commit (4,000 ms) shows it in place of the film's earlier frame (received at 3,500 ms); fails_when=the masked sentence gives the stop no reason (red on 07e5d3a3c, where the film's frame showed) or the unmasked sentence is restored; no_claim=a failed entry with a masked timeout sentence (it reads "No image of this stop was taken.", the test of a failed entry with other text), a real recording of 0.2.166.0 (the stored context is built by today's builder from a hand-written masked journal), and a real run
test('in an older recording a secret masked the stop’s phase name and its saved not-drawn sentence: the stop reads that sentence as it was saved, shown in place of the film’s earlier frame', () => {
  // Arrange
  const maskedNotDrawnSentence =
    'The browser had not drawn the requested page yet: the server [masked] at this stop before the page had anything to draw. The stop keeps its source and values, and no image is taken or borrowed from another moment.'
  const { study, stored } = olderMaskedPhaseRecording(
    {
      phase: 'paused-server',
      snapshotId: SERVER_STOP_ID,
      status: 'absent',
      reason: maskedNotDrawnSentence,
    },
    {
      type: 'capture.unavailable',
      elapsedMs: 1600,
      detail: {
        phase: '[masked]-server',
        pause: SERVER_PAUSE,
        reason: 'page-not-drawn',
      },
    },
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
    reason: maskedNotDrawnSentence,
  })
  assert.equal(atStop.observation?.id, SERVER_STOP_ID)
  assert.equal(atStop.frame, undefined)
  assert.equal(atStop.missing, maskedNotDrawnSentence)
})

// Value: protects=Issue 429 Task 3, kept by fixing cycle 3 of Cycle 0171: a stop whose stored phase holds its image request (requestedMs, 1,500 ms) and no reason, and whose saved image entry is failed with Codebook's server timeout sentence, reads that sentence; this stands for the two recordings the native check N3 replays (saved by Codebook 0.2.165.0 or the first candidate bbc08c29, a server stop whose image is failed and whose stored context phase has no reason); fails_when=the rule for a phase without requestedMs reaches this phase, or the sentence is dropped; no_claim=the recordings themselves (the context is built by today's builder from a journal without the capture.unavailable entry), the replay's drawing (the older-recording replay test above covers the cutoff at the request); a regression check, green on d950a6854 and now
test('a stop whose stored phase holds its image request and whose saved image failed with the server timeout sentence reads that sentence', () => {
  // Arrange
  const { study, stored } = olderCrossRuntimeRecording({
    phase: 'paused-server',
    snapshotId: SERVER_STOP_ID,
    status: 'failed',
    reason: SERVER_TIMEOUT_SENTENCE,
  })
  // Act
  const read = withSavedImageReasons(stored, study.captures)
  // Assert
  assert.deepEqual(read.phases[3], {
    phase: 'paused-server',
    requestedMs: 1500,
    snapshotId: SERVER_STOP_ID,
    reason: SERVER_TIMEOUT_SENTENCE,
  })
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
