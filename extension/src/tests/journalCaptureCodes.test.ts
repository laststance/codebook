import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { Evidence } from '../runtimeSupport/evidence'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { maskLearnerSecretText } from '../utils/maskLearnerSecretText'

import { createCrossRuntimeStudy } from './utils/createCrossRuntimeStudy'
import { removeTestFolder } from './utils/removeTestFolder'

/** The server stop's debugger id, in the generated hex shape of Codebook's own ids, so no learner secret of these tests occurs in it. */
const SERVER_DEBUGGER_ID = 'abcdef12'
/** The server stop's pause, as the run journals it beside each capture entry. */
const SERVER_PAUSE = {
  sessionId: SERVER_DEBUGGER_ID,
  generation: 1,
  threadId: 1,
}
/** The server stop's observation id: its debugger id and generation. */
const SERVER_STOP_ID = `${SERVER_DEBUGGER_ID}:1`
/** The sentence a server stop's image reads when the page drew no image within 3 s. */
const SERVER_UNAVAILABLE_SENTENCE =
  'The page drew no image while the server was paused at this stop within 3 s; the stop keeps its source and values, and the run goes on and ends partial.'

/**
 * Gives the shared cross-runtime study with its server stop in a debugger session's generated id shape and its image saved `failed` with the server sentence, as a run whose server stop's screenshot timed out saves it.
 * @returns The partial study.
 * @example studyWithTimedOutServerStop().captures.find((capture) => capture.snapshotId === SERVER_STOP_ID)?.status // => 'failed'
 */
function studyWithTimedOutServerStop(): ConfiguredStudy {
  const crossRuntime = createCrossRuntimeStudy()
  return {
    ...crossRuntime,
    finalOutcome: 'partial',
    observations: crossRuntime.observations.map((observation) =>
      observation.participant === 'server'
        ? {
            ...observation,
            id: SERVER_STOP_ID,
            pause: SERVER_PAUSE,
            snapshotUri: observation.snapshotUri.replace(
              'server-session%3A1',
              encodeURIComponent(SERVER_STOP_ID),
            ),
          }
        : observation,
    ),
    captures: crossRuntime.captures.map((capture) =>
      capture.snapshotId === 'server-session:1'
        ? {
            phase: 'paused-server',
            snapshotId: SERVER_STOP_ID,
            status: 'failed',
            reason: SERVER_UNAVAILABLE_SENTENCE,
          }
        : capture,
    ),
  }
}

/**
 * Opens a run's evidence in a temporary folder whose journal masks the learner's secret from its first entry on, with its receipt clock read from `clock`.
 * @param context - The test, whose end flushes the journal and removes the folder.
 * @param secret - The secret the learner typed before the entries are written.
 * @param clock - Gives the journal clock's reading for the next entry.
 * @returns The evidence.
 * @example const evidence = await evidenceMaskedBy(context, 'paused', () => 900)
 */
async function evidenceMaskedBy(
  context: TestContext,
  secret: string,
  clock: () => number = () => 0,
): Promise<Evidence> {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-journal-codes-'))
  const evidence = new Evidence(directory)
  context.after(async () => {
    await evidence.flush()
    await removeTestFolder(directory)
  })
  evidence.learnerSecrets = () => new Set([secret])
  evidence.elapsedMs = clock
  await evidence.initialize()
  return evidence
}

/**
 * Reads a journal entry's detail as a plain record, for assertions on its fields.
 * @param evidence - The evidence whose journal is read.
 * @param index - The entry's position in the journal.
 * @returns The entry's detail.
 * @example detailOf(evidence, 0).phase // => 'paused-server'
 */
function detailOf(evidence: Evidence, index: number): Record<string, unknown> {
  return Object(evidence.events[index]?.detail)
}

// Value: protects=/gstack-ship pass 2 of Cycle 0171 (outside voice 2): a learner secret known before a server stop's capture entries are journaled, whose word occurs in the generated phase name paused-server (paused, server), leaves those entries' phase as paused-server, so the replay context built from that journal joins them to the stop and keeps its image request time and its reason (the replay then shows the reason at the stop instead of a frame from before the pause); fails_when=the journal masks the top-level phase ([masked]-server, paused-[masked]), the context's phase entry joins no capture entry and loses requestedMs and reason; no_claim=a real run's journal clock and a real Chrome (the journal is written through a real Evidence by hand, its clock set), the replay's drawing (projectRecording's tests), and the pause time (snapshot.committed is not journaled here)
for (const secret of ['paused', 'server'] as const)
  test(`a learner secret "${secret}" known before a server stop's capture entries leaves their phase paused-server, and the replay context keeps the stop's image request and reason`, async (context) => {
    // Arrange
    let clock = 900
    const evidence = await evidenceMaskedBy(context, secret, () => clock)
    const study = studyWithTimedOutServerStop()
    // Act
    evidence.record('capture.requested', {
      phase: 'paused-server',
      pause: SERVER_PAUSE,
    })
    clock = 3900
    evidence.record('capture.unavailable', {
      phase: 'paused-server',
      pause: SERVER_PAUSE,
      timeoutMs: 3000,
    })
    const built = buildRecordingContext(study, evidence.events, 1, (text) =>
      maskLearnerSecretText(text, new Set([secret])),
    )
    // Assert: the journal's two phases, then the stop's phase entry in the context
    const stopPhase = built.phases.find(
      (phase) => phase.snapshotId === SERVER_STOP_ID,
    )
    assert.deepEqual(
      [
        detailOf(evidence, 0).phase,
        detailOf(evidence, 1).phase,
        stopPhase?.phase,
        stopPhase?.requestedMs,
        stopPhase?.failedMs,
        stopPhase?.reason,
      ],
      [
        'paused-server',
        'paused-server',
        'paused-server',
        900,
        3900,
        SERVER_UNAVAILABLE_SENTENCE,
      ],
    )
  })

// Value: protects=/gstack-ship fixing cycle 2 of Cycle 0171 (outside voice 2, the same class): a capture.unavailable entry's reason code, Codebook's own word for why a stop's image was never taken, keeps its bytes when a learner secret occurs in it (drawn in page-not-drawn, available in application-not-yet-available); fails_when=the journal masks the code (page-not-[masked], application-not-yet-[masked]); no_claim=that the run writes these codes (stopImageUnavailable.test.ts pins page-not-drawn at run level), and the replay's sentence for them (unavailableImageReasonOf reads pageDrawn first)
for (const { secret, detail } of [
  {
    secret: 'drawn',
    detail: {
      phase: 'paused-server',
      pause: SERVER_PAUSE,
      timeoutMs: 3000,
      reason: 'page-not-drawn',
    },
  },
  {
    secret: 'available',
    detail: {
      phase: 'paused-server',
      pause: SERVER_PAUSE,
      reason: 'application-not-yet-available',
    },
  },
] as const)
  test(`a capture.unavailable entry keeps its reason code ${detail.reason} when the learner secret "${secret}" occurs in it`, async (context) => {
    // Arrange
    const evidence = await evidenceMaskedBy(context, secret)
    // Act
    evidence.record('capture.unavailable', detail)
    // Assert
    assert.deepEqual(evidence.events[0]?.detail, detail)
  })

// Value: protects=/gstack-ship pass 3 of Cycle 0171 (Codex structured P2-2 = adversarial native 4): only a capture entry, which the replay context joins on its phase, keeps a top-level capture phase name, so an entry of another type with the same phase is masked as on c297ba357 while the capture entry beside it keeps its phase; fails_when=the journal keeps the phase of every entry type (viewport.sent keeps paused-server under the secret paused, the condition entry keeps after under the secret after); no_claim=which other entry types Codebook writes with a phase (the fixing cycle 2 report lists them), and that a viewport entry's phase can hold learner text (none does: it is Codebook's own word, kept or not)
for (const { secret, phase, otherType, maskedPhase } of [
  {
    secret: 'paused',
    phase: 'paused-server',
    otherType: 'viewport.sent',
    maskedPhase: '[masked]-server',
  },
  {
    secret: 'after',
    phase: 'after',
    otherType: 'condition.text-held-on-one-of-several',
    maskedPhase: '[masked]',
  },
] as const)
  test(`a ${otherType} entry's top-level phase ${phase} is masked under the learner secret "${secret}" while a capture entry keeps it`, async (context) => {
    // Arrange
    const evidence = await evidenceMaskedBy(context, secret)
    // Act
    evidence.record('capture.requested', { phase, pause: SERVER_PAUSE })
    evidence.record(otherType, { phase })
    // Assert
    assert.deepEqual(
      [detailOf(evidence, 0).phase, detailOf(evidence, 1).phase],
      [phase, maskedPhase],
    )
  })

// Value: protects=the privacy side of fixing cycle 2's journal rule (regression): only a top-level phase that is a capture phase's name keeps its bytes, so a top-level phase that holds other text with the learner secret is masked; fails_when=a phase is kept because it starts or ends like a capture phase (paused-servers) or holds the secret beside other words; no_claim=which entry types Codebook writes with such a phase (the report's list of writers)
test('a top-level phase that holds other text with the learner secret is masked in the journal', async (context) => {
  // Arrange
  const evidence = await evidenceMaskedBy(context, 'paused')
  // Act
  evidence.record('condition.text-held-on-one-of-several', {
    phase: 'paused at sign-in',
  })
  evidence.record('capture.requested', {
    phase: 'paused-servers',
    pause: SERVER_PAUSE,
  })
  // Assert
  assert.deepEqual(
    [detailOf(evidence, 0).phase, detailOf(evidence, 1).phase],
    ['[masked] at sign-in', '[masked]-servers'],
  )
})

// Value: protects=the privacy side of fixing cycle 2's journal rule (regression): the kept phase is the entry's top-level one only, so a phase below the top level is masked like any value; fails_when=a nested phase that names a capture phase keeps its bytes; no_claim=none beyond protects
test('a phase below the top level of a journal entry is masked when the learner secret occurs in it', async (context) => {
  // Arrange
  const evidence = await evidenceMaskedBy(context, 'paused')
  // Act
  evidence.record('capture.requested', {
    phase: 'paused-server',
    pause: SERVER_PAUSE,
    step: { phase: 'paused-server' },
  })
  // Assert
  assert.deepEqual(detailOf(evidence, 0).step, { phase: '[masked]-server' })
})

// Value: protects=the privacy side of fixing cycle 2's journal rule (regression): a reason keeps its bytes only on a capture.unavailable entry and only as a reason code, so a capture.failed entry's free-text reason that holds the learner secret is masked even when it reads like a code, and a capture.unavailable reason outside the set is masked; fails_when=the reason rule applies to another entry type or to text outside the closed set; no_claim=a real run's failure text (the entries are written by hand)
test("a capture.failed entry's reason and an unknown capture.unavailable reason that hold the learner secret are masked in the journal", async (context) => {
  // Arrange
  const evidence = await evidenceMaskedBy(context, 'drawn')
  // Act
  evidence.record('capture.failed', {
    phase: 'paused-server',
    pause: SERVER_PAUSE,
    reason: 'page-not-drawn',
  })
  evidence.record('capture.unavailable', {
    phase: 'paused-server',
    pause: SERVER_PAUSE,
    reason: 'not drawn in time',
  })
  // Assert
  assert.deepEqual(
    [detailOf(evidence, 0).reason, detailOf(evidence, 1).reason],
    ['page-not-[masked]', 'not [masked] in time'],
  )
})

// Value: protects=the privacy side of fixing cycle 2's journal rule (regression): an inspected value that equals a capture phase's name and the learner secret (before) is masked wherever the masker reaches it, beside a top-level phase of the same text; fails_when=the rule keeps a value because it equals a capture phase, outside the entry's top-level phase; no_claim=the top-level phase itself (kept by the rule: a capture phase's name is Codebook's own word)
test('an inspected value that equals a capture phase name and the learner secret is masked in the journal', async (context) => {
  // Arrange
  const evidence = await evidenceMaskedBy(context, 'before')
  // Act
  evidence.record('capture.requested', {
    phase: 'before',
    value: 'before',
    values: { 'value:mode': 'before' },
    readings: ['before'],
  })
  // Assert
  const detail = detailOf(evidence, 0)
  assert.deepEqual(
    [detail.value, detail.values, detail.readings],
    ['[masked]', { 'value:mode': '[masked]' }, ['[masked]']],
  )
})
