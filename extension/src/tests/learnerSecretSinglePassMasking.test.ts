import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  LEARNING_SUMMARY_LIMITS,
  MAX_EXPLANATION_CHARS,
  REDACTION_MASK,
  REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  REPLAY_DEBUG_TRUNCATION_MARKER,
  REPOSITORY_INSPECTION_LIMIT,
} from '../constants'
import type { LearningSummary } from '../learningSummarySchemas'
import { Evidence } from '../runtimeSupport/evidence'
import { configuredStops } from '../utils/configuredStops'
import { cutToSavedTextLimit } from '../utils/cutToSavedTextLimit'
import { formatMaskedBoundedText } from '../utils/formatMaskedBoundedText'
import {
  findFirstWriteStudySecretLeak,
  hasUnmaskedLearnerSecret,
} from '../utils/hasNewlyKnownSecretInObservation'
import { isExactSecretScalar } from '../utils/isExactSecretScalar'
import { maskJournalDetail } from '../utils/maskJournalDetail'
import { maskLearningSummaryText } from '../utils/maskLearningSummaryText'
import { maskRunSecrets, maskRunSecretsDeep } from '../utils/maskRunSecrets'
import { maskStoredFact } from '../utils/maskStoredFact'
import { projectUnpersistedObservation } from '../utils/projectUnpersistedObservation'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { removeTestFolder } from './utils/removeTestFolder'

// Value: protects=Cycle 0172 Task 1 order-independent interval-union masking for equal-length overlapping secrets and adjacent non-overlapping matches; fails_when=insertion order changes the output or adjacent non-overlapping matches merge into one mask; no_claim=encoding expansion (covered by learnerSecretMaskingForms.test.ts)
test('maskRunSecrets merges overlapping spans identically in either order and keeps adjacent matches distinct', () => {
  // Arrange
  const firstOrder = new Set(['abcd', 'cdef'])
  const reverseOrder = new Set(['cdef', 'abcd'])
  const adjacent = new Set(['abcd', 'efgh'])

  // Act
  const overlapA = maskRunSecrets('x abcdef y', firstOrder)
  const overlapB = maskRunSecrets('x abcdef y', reverseOrder)
  const sideBySide = maskRunSecrets('x abcdefgh y', adjacent)

  // Assert
  assert.equal(overlapA, 'x [masked] y')
  assert.equal(overlapB, 'x [masked] y')
  assert.equal(sideBySide, 'x [masked][masked] y')
})

// Value: protects=Cycle 0172 Task 1 single-pass masking never re-masks a generated [masked] token when "mask" or "masked" is also a learner secret; fails_when=a second pass turns [masked] into [[masked]ed]; no_claim=already-persisted disk text re-read through a second unrelated masker
test('maskRunSecrets masks both hunter and mask in one pass without corrupting [masked]', () => {
  // Arrange
  const secrets = new Set(['tulip', 'mask', 'masked'])

  // Act
  const masked = maskRunSecrets('field tulip and mask and masked', secrets)

  // Assert
  assert.equal(masked, 'field [masked] and [masked] and [masked]')
  // Re-masking an already-masked string stays strictly idempotent (never `[[masked]ed]`).
  assert.equal(
    maskRunSecrets(masked, secrets),
    'field [masked] and [masked] and [masked]',
  )
})

// Value: protects=Cycle 0172 Task 1 preservation of validated closed-set inspection:<index> slot aliases in valuePaths, unavailableValues[].path and capturedFacts[].path when "inspection" or "inspection:0" is a secret, while still masking out-of-range indices; fails_when=inspection:0 becomes [masked]:0 or [masked], or an out-of-range index stays unmasked; no_claim=keys outside those three fields
test('maskRunSecretsDeep keeps valid inspection:<index> references intact under a secret named inspection', () => {
  // Arrange
  const payload = {
    valuePaths: ['inspection:0', `inspection:${REPOSITORY_INSPECTION_LIMIT}`],
    unavailableValues: [{ path: 'inspection:1', reason: 'inspection failed' }],
    capturedFacts: [{ path: 'inspection:2', value: 'inspection value' }],
  }

  // Act
  const withPrefixSecret = maskRunSecretsDeep(payload, new Set(['inspection']))
  const withExactSecret = maskRunSecretsDeep(
    payload,
    new Set(['inspection:0', `inspection:${REPOSITORY_INSPECTION_LIMIT}`]),
  )

  // Assert
  assert.deepEqual(withPrefixSecret, {
    valuePaths: ['inspection:0', `[masked]:${REPOSITORY_INSPECTION_LIMIT}`],
    unavailableValues: [{ path: 'inspection:1', reason: '[masked] failed' }],
    capturedFacts: [{ path: 'inspection:2', value: '[masked] value' }],
  })
  assert.equal(withExactSecret.valuePaths[0], 'inspection:0')
  assert.equal(withExactSecret.valuePaths[1], '[masked]')
})

// Value: protects=Cycle 0172 Task 1 safe truncation for zero/short budgets, [masked] token integrity, and UTF-16 surrogate pair integrity; fails_when=limitChars <= 0 returns text, short limit exceeds limitChars, [masked] is cut in half, or a lone high surrogate is emitted; no_claim=byte-length limits (tested separately in maskLearningSummaryText)
test('cutToSavedTextLimit respects zero and short budgets and never splits [masked] or UTF-16 surrogate pairs', () => {
  // Arrange
  const markerLength = REPLAY_DEBUG_TRUNCATION_MARKER.length
  const withMask = `hello ${REDACTION_MASK} ${'w'.repeat(20)}`
  const withEmoji = `abc😀${'d'.repeat(20)}`

  // Act
  const zero = cutToSavedTextLimit('abcdef', 0)
  const tiny = cutToSavedTextLimit('abcdef', 1)
  const exactMarker = cutToSavedTextLimit(
    'a'.repeat(markerLength + 5),
    markerLength,
  )
  const splitMask = cutToSavedTextLimit(withMask, 10 + markerLength)
  const splitEmoji = cutToSavedTextLimit(withEmoji, 4 + markerLength)

  // Assert
  assert.equal(zero, '')
  assert.equal(tiny, '…')
  assert.equal(exactMarker, '…')
  assert.equal(splitMask.length <= 10 + markerLength, true)
  assert.equal(splitMask.includes('[mas'), false)
  assert.equal(splitMask, `hello ${REPLAY_DEBUG_TRUNCATION_MARKER}`)
  assert.equal(splitEmoji, `abc${REPLAY_DEBUG_TRUNCATION_MARKER}`)
})

// Value: protects=Cycle 0172 Codex Round 12 P1 #5: masking a 4,096-character debugger preview containing a 4-character secret bounds the masked result to the exact schema limit instead of overflowing; fails_when=replacement growth pushes the string past REPLAY_DEBUG_TEXT_LIMIT_CHARS; no_claim=live CDP preview capture
test('formatMaskedBoundedText masks before bounding so secret expansion never overflows debugger text limits', () => {
  // Arrange
  const original = `${'a'.repeat(REPLAY_DEBUG_TEXT_LIMIT_CHARS - 8)}wxyz${'b'.repeat(4)}`

  // Act
  const bounded = formatMaskedBoundedText(
    original,
    new Set(['wxyz']),
    REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  )

  // Assert
  assert.equal(bounded.length <= REPLAY_DEBUG_TEXT_LIMIT_CHARS, true)
  assert.equal(bounded.includes('wxyz'), false)
  assert.equal(bounded.endsWith(REPLAY_DEBUG_TRUNCATION_MARKER), true)
})

// Value: protects=Cycle 0172 Task 1 exact schema-constant bounds and UTF-8 byte shrinking in maskLearningSummaryText without dropping participants, steps, ids, from/to, evidence, or references; fails_when=multibyte CJK prose exceeds LEARNING_SUMMARY_LIMITS.bytes or drops structural fields; no_claim=terminal reference hash redaction (covered by studyFormat28.test.ts)
test('maskLearningSummaryText enforces exact schema limits and shrinks multibyte UTF-8 prose without dropping structure', () => {
  // Arrange: 24 steps of multibyte CJK prose exceed LEARNING_SUMMARY_LIMITS.bytes (128 KiB) even after per-field character caps, forcing byte-budget shrinking.
  const longCjk = 'あ'.repeat(4_000)
  const stepCount = 24
  const summary: LearningSummary = {
    question: `${'q'.repeat(MAX_EXPLANATION_CHARS - 10)}maple-leaf`,
    title: `${'t'.repeat(LEARNING_SUMMARY_LIMITS.titleChars)}maple-leaf`,
    summary: `${longCjk} maple-leaf`,
    participants: [
      { id: 'browser', label: 'Browser maple-leaf' },
      { id: 'server', label: 'Server handler' },
    ],
    steps: Array.from({ length: stepCount }, (_, index) => ({
      id: `step-${index + 1}`,
      from: 'browser',
      to: 'server',
      label: `Step ${index + 1} maple-leaf`,
      explanation: `${'漢'.repeat(3_500)} maple-leaf`,
      evidence: 'source-derived' as const,
    })),
  }
  assert.ok(
    Buffer.byteLength(JSON.stringify(summary), 'utf8') >
      LEARNING_SUMMARY_LIMITS.bytes,
    'fixture genuinely exceeds the 128 KiB serialized byte limit before shrinking',
  )

  // Act
  const masked = maskLearningSummaryText(summary, (text) =>
    maskRunSecrets(text, new Set(['maple-leaf'])),
  )
  const serialized = JSON.stringify(masked)

  // Assert
  assert.equal(serialized.includes('maple-leaf'), false)
  assert.equal(masked.question.length <= MAX_EXPLANATION_CHARS, true)
  assert.equal(masked.title.length <= LEARNING_SUMMARY_LIMITS.titleChars, true)
  assert.equal(
    Buffer.byteLength(serialized, 'utf8') <= LEARNING_SUMMARY_LIMITS.bytes,
    true,
  )
  assert.equal(masked.participants.length, 2)
  assert.equal(masked.steps.length, stepCount)
  assert.deepEqual(
    masked.steps.map((step) => [step.id, step.from, step.to, step.evidence]),
    Array.from({ length: stepCount }, (_, index) => [
      `step-${index + 1}`,
      'browser',
      'server',
      'source-derived',
    ]),
  )
})

// Value: protects=Cycle 0172 Task 1 dual scalar matching (logical OR of non-learner env mask and exact learner secret) without false-matching overlapping substrings like 420 for secret 42; fails_when=either source misses an exact scalar match or a partial numeric substring is masked; no_claim=string URL masking
test('maskStoredFact masks exact numeric and boolean scalars from either non-learner env masks or learner secrets', () => {
  // Arrange
  const nonLearnerMask = (text: string): string =>
    text === '8080' ? REDACTION_MASK : text
  const learnerSecrets = new Set(['42', 'true'])

  // Act & Assert
  assert.equal(isExactSecretScalar(42, learnerSecrets), true)
  assert.equal(isExactSecretScalar(420, learnerSecrets), false)
  assert.equal(isExactSecretScalar(true, learnerSecrets), true)
  assert.equal(isExactSecretScalar(false, learnerSecrets), false)
  assert.equal(maskStoredFact(8080, nonLearnerMask, learnerSecrets), '[masked]')
  assert.equal(maskStoredFact(42, nonLearnerMask, learnerSecrets), '[masked]')
  assert.equal(maskStoredFact(true, nonLearnerMask, learnerSecrets), '[masked]')
  assert.equal(maskStoredFact(420, nonLearnerMask, learnerSecrets), 420)
  assert.equal(maskStoredFact(false, nonLearnerMask, learnerSecrets), false)
})

// Value: protects=Cycle 0172 Task 1 { type } marker redaction when marker type collides with a learner secret; fails_when={ type: 'object' } leaks 'object' when the learner typed 'object'; no_claim=Format 28 validation (covered by studyFormat28.test.ts)
test('maskStoredFact replaces a colliding { type } marker with [masked] while keeping non-colliding markers', () => {
  // Arrange
  const passthrough = (text: string): string => text
  const secrets = new Set(['object'])

  // Act
  const maskedObject = maskStoredFact({ type: 'object' }, passthrough, secrets)
  const keptFunction = maskStoredFact(
    { type: 'function' },
    passthrough,
    secrets,
  )

  // Assert
  assert.equal(maskedObject, '[masked]')
  assert.deepEqual(keptFunction, { type: 'function' })
})

// Value: protects=Cycle 0172 Task 2 in-memory 13-event Evidence.structuralEvents stays unmasked for internal joins while disk events.jsonl stays masked via unchanged maskJournalDetail; fails_when=any of the 13 consumer event types is missing or masked in structuralEvents, or events.jsonl leaks a secret; no_claim=live browser capture wiring
test('Evidence keeps the 13 structural consumer events unmasked in memory while events.jsonl stays masked', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-structural-'))
  context.after(() => removeTestFolder(directory))
  const evidence = new Evidence(directory)
  evidence.learnerSecrets = () => new Set(['snap-1', 'cedar-bark', 'sess-1'])

  // Act
  evidence.record('snapshot.committed', { snapshotId: 'snap-1' })
  evidence.record('input.dispatched', {
    operationIndex: 1,
    extra: 'cedar-bark',
  })
  evidence.record('capture.requested', {
    phase: 'paused-server',
    pause: { sessionId: 'sess-1', generation: 1, threadId: 1 },
  })
  evidence.record('capture.response-received', {
    phase: 'paused-server',
    hash: 'a'.repeat(64),
  })
  evidence.record('capture.received', {
    phase: 'paused-server',
    renderer: { hash: 'a'.repeat(64) },
  })
  evidence.record('capture.failed', {
    phase: 'paused-server',
    reason: 'failed on cedar-bark',
  })
  evidence.record('capture.unavailable', {
    phase: 'paused-server',
    reason: 'page-not-drawn',
  })
  evidence.record('agent.explanation-saved', {
    id: 'exp-1',
    snapshotId: 'snap-1',
  })
  evidence.record('continue.accepted', { note: 'cedar-bark' })
  evidence.record('cdp.resumed', { participant: 'server', generation: 1 })
  evidence.record('session.terminated', { sessionId: 'sess-1' })
  evidence.record('run.failed', { reason: 'cedar-bark' })
  evidence.record('cleanup.started', { reason: 'cedar-bark' })
  evidence.record('unrelated.event', { note: 'cedar-bark' })
  await evidence.flush()
  const diskJournal = await readFile(join(directory, 'events.jsonl'), 'utf8')

  // Assert
  assert.equal(evidence.structuralEvents.length, 13)
  assert.deepEqual(
    evidence.structuralEvents.map((event) => event.type),
    [
      'snapshot.committed',
      'input.dispatched',
      'capture.requested',
      'capture.response-received',
      'capture.received',
      'capture.failed',
      'capture.unavailable',
      'agent.explanation-saved',
      'continue.accepted',
      'cdp.resumed',
      'session.terminated',
      'run.failed',
      'cleanup.started',
    ],
  )
  assert.deepEqual(evidence.structuralEvents[0]?.detail, {
    snapshotId: 'snap-1',
  })
  assert.deepEqual(evidence.structuralEvents[1]?.detail, {
    operationIndex: 1,
  })
  assert.deepEqual(evidence.structuralEvents[5]?.detail, {
    phase: 'paused-server',
    reason: 'failed on cedar-bark',
  })
  assert.equal(diskJournal.includes('cedar-bark'), false)
  assert.equal(diskJournal.includes('snap-1'), false)
  assert.equal(diskJournal.includes('sess-1'), false)
})

// Value: protects=Cycle 0172 Task 3 first-write privacy detector ignores secret substrings wholly enclosed inside [masked] while still flagging unmasked occurrences outside [masked]; fails_when=a learner secret "mask" false-positives on "[masked]" or misses a real unmasked "mask"; no_claim=non-string scalar checks
test('hasUnmaskedLearnerSecret ignores secret spans inside [masked] and flags unmasked text outside it', () => {
  // Arrange
  const secrets = new Set(['mask', 'masked'])

  // Act & Assert
  assert.equal(hasUnmaskedLearnerSecret('token [masked] saved', secrets), false)
  assert.equal(hasUnmaskedLearnerSecret('token mask saved', secrets), true)
  assert.equal(
    hasUnmaskedLearnerSecret('token [masked] and masked', secrets),
    true,
  )
})

// Value: protects=Cycle 0172 review fix (R1-P1-2): partial overlap between a secret and an existing [masked] token expands to cover the whole [masked] token in one pass so masking stays clean and idempotent; fails_when=[masked] is sliced in half or re-masking changes output; no_claim=HTML entity encoding
test('maskRunSecrets merges partial overlaps with existing [masked] tokens cleanly and stays idempotent', () => {
  // Arrange
  const secrets = new Set(['ed]tail', 'head[ma'])
  const input = 'head[masked]tail'

  // Act
  const once = maskRunSecrets(input, secrets)
  const twice = maskRunSecrets(once, secrets)

  // Assert
  assert.equal(once, '[masked]')
  assert.equal(twice, '[masked]')
})

// Value: protects=Cycle 0172 review fix (R1-P1-3): truncation suffixes never re-introduce short active learner secrets such as "run" or "a" after masking in formatMaskedBoundedText or maskLearningSummaryText; fails_when=REPLAY_DEBUG_TRUNCATION_MARKER leaks "run" or "a" into bounded saved text; no_claim=non-ASCII grapheme clustering
test('formatMaskedBoundedText and maskLearningSummaryText never re-introduce short secrets via truncation suffixes', () => {
  // Arrange
  const secrets = new Set(['run', 'a'])
  const longText = 'z'.repeat(80)
  const summary: LearningSummary = {
    question: 'Explain the flow.',
    title: 'z'.repeat(180),
    summary: 'z'.repeat(500),
    participants: [{ id: 'p1', label: 'Browser' }],
    steps: [
      {
        id: 's1',
        from: 'p1',
        to: 'p1',
        label: 'Step',
        explanation: 'z'.repeat(500),
        evidence: 'observed',
      },
    ],
  }

  // Act
  const bounded = formatMaskedBoundedText(longText, secrets, 30)
  const maskedSummary = maskLearningSummaryText(summary, (text) =>
    maskRunSecrets(text, secrets),
  )

  // Assert
  assert.ok(bounded.length <= 30)
  assert.equal(bounded.includes('run'), false)
  assert.equal(bounded.includes('a'), false)
  assert.equal(maskedSummary.title.includes('run'), false)
  assert.equal(maskedSummary.title.includes('a'), false)
})

// Value: protects=Cycle 0172 review fix (R3-P1-6): hasUnmaskedLearnerSecret catches JSON-escaped forms of secrets containing quotes or backslashes; fails_when=JSON-escaped secret substrings slip past first-write privacy guards; no_claim=URL percent-encoding
test('hasUnmaskedLearnerSecret detects JSON-escaped variants of secrets with quotes and backslashes', () => {
  // Arrange
  const secrets = new Set(['p"w', 'a\\b'])

  // Act & Assert
  assert.equal(hasUnmaskedLearnerSecret('json p\\"w leaked', secrets), true)
  assert.equal(hasUnmaskedLearnerSecret('json a\\\\b leaked', secrets), true)
  assert.equal(hasUnmaskedLearnerSecret('json [masked] clean', secrets), false)
})

// Value: protects=Pass 1 Red Team #1: IDENTIFIER_KEY is anchored so colon-delimited inspection keys like value:sessionId/apiKey/tokenHash/callbackUri are masked by maskRunSecretsDeep while genuine camelCase Codebook identifier keys keep generated shapes; fails_when=value:sessionId bypasses masking; no_claim=MCP resource integration (tested in mcpSecretPaginationEpoch.test.ts)
test('maskRunSecretsDeep masks hex values under colon-delimited inspection keys while keeping camelCase generated identifiers', () => {
  // Arrange
  const payload = {
    sessionId: 'deadbeef01234567',
    values: {
      'value:sessionId': 'deadbeef01234567',
      'value:apiKey': 'deadbeef89abcdef',
      'value:tokenHash': 'deadbeef11223344',
      'value:callbackUri': 'codebook://runs/deadbeef',
    },
  }
  const secrets = new Set(['deadbeef'])

  // Act
  const masked = maskRunSecretsDeep(payload, secrets)

  // Assert
  assert.equal(masked.sessionId, 'deadbeef01234567')
  assert.equal(masked.values['value:sessionId'], '[masked]01234567')
  assert.equal(masked.values['value:apiKey'], '[masked]89abcdef')
  assert.equal(masked.values['value:tokenHash'], '[masked]11223344')
  assert.equal(masked.values['value:callbackUri'], 'codebook://runs/[masked]')
})

// Value: protects=Pass 1 Codex Adv #11 & Red Team #7: maskRunSecrets converges when [masked] insertion synthesizes another active secret across the boundary, and truncation never synthesizes an ellipsis-ending secret like "abc…" in formatMaskedBoundedText or maskLearningSummaryText; fails_when=a[ma or abc… survives masking or truncation; no_claim=multi-codepoint grapheme boundaries
test('maskRunSecrets and bounded truncation never synthesize active learner secrets across mask or suffix seams', () => {
  // Arrange
  const boundarySecrets = new Set(['pass', 'a[ma'])
  const ellipsisSecrets = new Set(['abc…'])
  const summary: LearningSummary = {
    question: 'Explain the flow.',
    title: 'ab'.repeat(1) + 'c' + 'x'.repeat(180),
    summary: 'a'.repeat(50),
    participants: [{ id: 'p1', label: 'Browser' }],
    steps: [
      {
        id: 's1',
        from: 'p1',
        to: 'p1',
        label: 'Step',
        explanation: 'abc' + 'y'.repeat(100),
        evidence: 'observed',
      },
    ],
  }

  // Act
  const maskedBoundary = maskRunSecrets('apass', boundarySecrets)
  // `limitChars = 16` = `'abc'.length (3) + '… [truncated]'.length (13)` so appending the suffix synthesizes `'abc…'` right across the seam.
  const boundedEllipsis = formatMaskedBoundedText(
    `abc${'x'.repeat(20)}`,
    ellipsisSecrets,
    16,
  )
  const maskedSummary = maskLearningSummaryText(summary, (text) =>
    maskRunSecrets(text, ellipsisSecrets),
  )

  // Assert
  assert.equal(maskedBoundary, '[masked]')
  assert.equal(hasUnmaskedLearnerSecret(maskedBoundary, boundarySecrets), false)
  assert.equal(boundedEllipsis, 'abcxxxxxxxxxxxxx')
  assert.equal(
    hasUnmaskedLearnerSecret(boundedEllipsis, ellipsisSecrets),
    false,
  )
  assert.equal(
    hasUnmaskedLearnerSecret(maskedSummary.title, ellipsisSecrets),
    false,
  )
  assert.equal(
    hasUnmaskedLearnerSecret(
      maskedSummary.steps[0]?.explanation ?? '',
      ellipsisSecrets,
    ),
    false,
  )
})

// Value: protects=Pass 1 Red Team #5: maskJournalDetail redacts colliding 64-hex capture hashes in capture.response-received and capture.received for events.jsonl on disk while leaving closed-set phase names intact; fails_when=a colliding capture hash reaches events.jsonl unmasked; no_claim=live browser capture wiring
test('maskJournalDetail redacts colliding capture hashes on capture.response-received and capture.received', () => {
  // Arrange
  const collidingHash = 'deadbeef'.repeat(8)
  const secrets = new Set(['deadbeef'])

  // Act
  const responseReceived = maskJournalDetail(
    'capture.response-received',
    { phase: 'after', hash: collidingHash },
    secrets,
  ) as { phase: string; hash: string }
  const received = maskJournalDetail(
    'capture.received',
    { phase: 'after', renderer: { hash: collidingHash } },
    secrets,
  ) as { phase: string; renderer: { hash: string } }

  // Assert
  assert.equal(responseReceived.phase, 'after')
  assert.equal(responseReceived.hash, REDACTION_MASK)
  assert.equal(received.phase, 'after')
  assert.equal(received.renderer.hash, REDACTION_MASK)
})

// Value: protects=Pass 1 Codex Adv #6: closed-set inspection:<index> slot keys do not trip first-write privacy guards when both the declared path name and "inspection:0" are active learner secrets; fails_when=a second secret named "inspection:0" permanently blocks checkpoints; no_claim=explanation receipt masking (covered in learnerSecretCheckpointRecovery.test.ts)
test('closed-set inspection:0 keys pass first-write observation privacy even when inspection:0 is also a learner secret', () => {
  // Arrange
  const study = createOperationsStudy()
  const observation = study.observations[0]!
  const stopInspections = configuredStops(study.configuration)[0]!.inspections
  const firstInspection = stopInspections[0]!
  const secrets = new Set([firstInspection.path, 'inspection:0'])

  // Act
  const projected = projectUnpersistedObservation(
    observation,
    stopInspections,
    secrets,
  )
  const leak = findFirstWriteStudySecretLeak(
    [projected],
    [],
    undefined,
    undefined,
    secrets,
  )

  // Assert
  assert.ok(Object.hasOwn(projected.values, 'inspection:0'))
  assert.equal(leak, undefined)
})

// Value: protects=PR #433 Major #11 & Minor #12: streaming interval merge collapses massive overlapping matches in one pass without heap blowup, keeps adjacent non-overlapping matches separate, and projectUnpersistedObservation masks apiRequest.sentence when operationTitle collides with a learner secret; fails_when=overlapping matches explode span allocations, adjacent matches merge incorrectly, or apiRequest.sentence leaks a colliding operationTitle; no_claim=live browser response streaming
test('maskRunSecrets merges repetitive overlapping matches online and projectUnpersistedObservation masks colliding apiRequest sentences', () => {
  // Arrange: 12 overlapping secrets against a large repetitive string + adjacent non-overlapping input + partial [masked] overlap.
  const overlappingSecrets = new Set(
    Array.from({ length: 12 }, (_, offset) => 'a'.repeat(4 + offset)),
  )
  const largeRepetitive = 'a'.repeat(131_072)

  // Act 1
  const collapsed = maskRunSecrets(largeRepetitive, overlappingSecrets)
  const adjacent = maskRunSecrets('abab', new Set(['ab']))
  const withTokenOverlap = maskRunSecrets(
    'zzx[masked]yzz',
    new Set(['x[ma', 'ed]y']),
  )

  // Assert 1
  assert.equal(collapsed, '[masked]')
  assert.equal(adjacent, '[masked][masked]')
  assert.equal(withTokenOverlap, 'zz[masked]zz')

  // Arrange 2 (CWE-312 Minor #12): attributed apiRequest whose sentence carries an operation title colliding with a learner secret.
  const study = createOperationsStudy()
  const baseObservation = study.observations[0]!
  const stopInspections = configuredStops(study.configuration)[0]!.inspections
  const observationWithApi = {
    ...baseObservation,
    apiRequest: {
      state: 'attributed' as const,
      operation: 1,
      basis: 'time-window' as const,
      method: 'POST',
      path: '/api/orders',
      sentence:
        'Handled POST /api/orders after operation 1 (Submit secret-title).',
    },
  }
  const titleOnlySecrets = new Set(['secret-title'])
  const methodAndTitleSecrets = new Set(['POST', 'secret-title'])

  // Act 2
  const projectedKeepMethod = projectUnpersistedObservation(
    observationWithApi,
    stopInspections,
    titleOnlySecrets,
    'Submit secret-title',
  )
  const projectedMaskMethod = projectUnpersistedObservation(
    observationWithApi,
    stopInspections,
    methodAndTitleSecrets,
    'Submit secret-title',
  )

  // Assert 2
  assert.equal(
    projectedKeepMethod.apiRequest?.state === 'attributed' &&
      projectedKeepMethod.apiRequest.sentence.includes('secret-title'),
    false,
  )
  assert.equal(
    projectedMaskMethod.apiRequest?.state === 'attributed' &&
      projectedMaskMethod.apiRequest.method === '[masked]' &&
      !projectedMaskMethod.apiRequest.sentence.includes('secret-title'),
    true,
  )
  assert.equal(
    findFirstWriteStudySecretLeak(
      [projectedKeepMethod],
      [],
      undefined,
      undefined,
      titleOnlySecrets,
    ),
    undefined,
  )
  assert.equal(
    findFirstWriteStudySecretLeak(
      [observationWithApi],
      [],
      undefined,
      undefined,
      titleOnlySecrets,
    ) !== undefined,
    true,
  )
})
