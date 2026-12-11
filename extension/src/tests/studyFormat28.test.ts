import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import {
  CAPTURE_HASH_WITHHELD_TEXT,
  CROSS_RUNTIME_RECORDING_VERSION,
  READABLE_STUDY_VERSION,
  REDACTED_CITATION_STUDY_VERSION,
  REDACTION_MASK,
  STUDY_STORAGE_FORMATS,
} from '../constants'
import { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { STUDY_UI_OPTIONS } from '../ui/constants'
import { assertReadableStudyFormat } from '../utils/assertReadableStudyFormat'
import type * as AssertReadableStudyFormatModule from '../utils/assertReadableStudyFormat'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import type * as NewerStudyArchiveModule from '../utils/newerStudyArchive'
import { projectLearningSummary } from '../utils/projectLearningSummary'
import { recordedInspectionsOfObservation } from '../utils/recordedInspectionsOfObservation'
import {
  baseStudyFormatOf,
  effectiveEvidenceFormatOf,
  isCheckpointFormatKept,
  studyFormatOfEvidence,
} from '../utils/studyFormatOfConfiguration'
import { validateRecordingContext } from '../utils/validateRecordingContext'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { createCrossRuntimeStudy } from './utils/createCrossRuntimeStudy'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

/** The sentence a server stop's image reads when the page had drawn nothing yet. */
const NOT_DRAWN_SENTENCE =
  'The browser had not drawn the requested page yet: the server paused at this stop before the page had anything to draw. The stop keeps its source and values, and no image is taken or borrowed from another moment.'

/** Builds a valid Format 28 version-3 study carrying a redacted citation (`{ inspectionIndex: 0, redacted: true }`) and an indexed observation key (`inspection:0`). */
function format28OperationsStudy(): ConfiguredStudy {
  const base = createOperationsStudy()
  const [first, ...rest] = base.observations
  const firstInspection = base.configuration.inspections[0]!
  const canonicalKey = `${firstInspection.mode}:${firstInspection.path}`
  const remainingValues = Object.fromEntries(
    Object.entries(first!.values).filter(([key]) => key !== canonicalKey),
  )
  return {
    ...base,
    version: 28,
    observations: [
      {
        ...first!,
        values: {
          'inspection:0': REDACTION_MASK,
          ...remainingValues,
        },
        interpretations: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            text: 'First stop explanation with redacted citation.',
            facts: [{ inspectionIndex: 0, redacted: true }],
            createdAt: '2026-12-10T00:00:01.000Z',
          },
        ],
      },
      ...rest,
    ],
  }
}

/** Builds a valid Format 28 study whose `after` capture hash was withheld (`hashRedacted: true`) and whose learning summary cites `{ kind: 'terminal', configurationHash, captureHashRedacted: true }`. */
function format28HashWithheldStudy(): ConfiguredStudy {
  const base = createOperationsStudy()
  const explanation = base.observations[0]!.interpretations[0]!
  return {
    ...base,
    version: 28,
    learningSummary: {
      explanationId: explanation.id,
      createdAt: explanation.createdAt,
      content: {
        question: 'Explain the invoice creation flow.',
        title: 'Invoice flow',
        summary: 'Validated and finished cleanly.',
        participants: [
          { id: 'browser', label: 'Browser' },
          { id: 'server', label: 'Server' },
        ],
        steps: [
          {
            id: 'terminal-step',
            from: 'server',
            to: 'browser',
            label: 'Final page settled',
            explanation: 'After-condition verified with withheld hash.',
            evidence: 'observed',
            reference: {
              kind: 'terminal',
              configurationHash: base.configurationHash,
              captureHashRedacted: true,
            },
          },
        ],
      },
    },
    captures: base.captures.map((capture) =>
      capture.phase === 'after'
        ? {
            phase: 'after',
            status: 'absent',
            hashRedacted: true,
            reason: CAPTURE_HASH_WITHHELD_TEXT,
          }
        : capture,
    ),
  }
}

// Value: protects=Cycle 0172 Format 28 storage naming (.study.v28.json + .study.meta.v28.json), catalog listing as v28, READABLE_STUDY_VERSION === 28, and format 29 refusal; fails_when=STUDY_STORAGE_FORMATS omits v28, the file suffix is wrong, or 29 decodes; no_claim=0.2.167.0 binary behavior (simulated below)
test('a format 28 study is stored as .study.v28.json beside its sidecar, listed as v28, and 29 is saved by a newer Codebook', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-28-'))
  context.after(() => removeTestFolder(directory))
  const study = format28OperationsStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)

  // Act
  await library.saveStudy(study)
  const files = (await readdir(directory)).sort()
  const listed = (await library.list()).map((entry) => entry.format)
  const row = STUDY_STORAGE_FORMATS.find((entry) => entry.version === 28)

  // Assert
  assert.deepEqual(files, [
    `${study.id}.study.meta.v28.json`,
    `${study.id}.study.v28.json`,
  ])
  assert.deepEqual(listed, ['v28'])
  assert.deepEqual(row, {
    version: 28,
    format: 'v28',
    archiveSuffix: '.study.v28.json',
    metadataSuffix: '.study.meta.v28.json',
  })
  assert.equal(REDACTED_CITATION_STUDY_VERSION, 28)
  assert.equal(READABLE_STUDY_VERSION, 28)
  assert.throws(
    () => assertReadableStudyFormat({ version: 29 }),
    /saved in format 29 by a newer Codebook; this Codebook reads formats up to 28/,
  )
})

// Value: protects=Cycle 0172 AC 3: Codebook 0.2.167.0-equivalent reader (limited to Format 27) lists .study.v28.json as saved by a newer Codebook and refuses it with NewerStudyFormatError while this Codebook reads it; fails_when=the older reader decodes v28 or misclassifies its sidecar; no_claim=the packaged 0.2.167.0 binary
test('a reader limited to 27 lists a .study.v28.json archive as saved by a newer Codebook and refuses it with NewerStudyFormatError', async () => {
  // Arrange
  const frozenConstants = { READABLE_STUDY_VERSION: 27 }
  const olderArchive = await loadModule<typeof NewerStudyArchiveModule>(
    resolve(__dirname, '../utils/newerStudyArchive.js'),
    { '../constants': frozenConstants },
  )
  const olderReader = await loadModule<typeof AssertReadableStudyFormatModule>(
    resolve(__dirname, '../utils/assertReadableStudyFormat.js'),
    { '../constants': frozenConstants },
  )
  const study = format28OperationsStudy()

  // Act
  const archive = olderArchive.newerStudyArchive('a_b.study.v28.json')
  const sidecar = olderArchive.newerStudyArchive('a_b.study.meta.v28.json')

  // Assert
  assert.deepEqual({ ...archive }, { id: 'a_b', version: 28 })
  assert.equal(sidecar, undefined)
  assert.throws(
    () => olderReader.assertReadableStudyFormat(study),
    (error: Error & { savedFormat?: number }) =>
      error.constructor.name === 'NewerStudyFormatError' &&
      error.savedFormat === 28,
  )
  assert.doesNotThrow(() => assertReadableStudyFormat(study))
})

// Value: protects=Cycle 0172 AC 2: Format 28 validates across configuration versions 1, 2, and 3; fails_when=config v1 or v2 is rejected under version 28 because Format 28 is misclassified as operations-only; no_claim=live runner behavior
test('format 28 validates cleanly across configuration versions 1, 2 and 3', () => {
  // Arrange
  const v1Base = createConfiguredStudy()
  const v1Study: ConfiguredStudy = {
    ...v1Base,
    version: 28,
    observations: [
      {
        ...v1Base.observations[0]!,
        interpretations: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            text: 'Redacted v1 citation.',
            facts: [{ inspectionIndex: 0, redacted: true }],
            createdAt: '2026-12-10T00:00:01.000Z',
          },
        ],
      },
    ],
  }
  const v2Base = createCrossRuntimeStudy()
  const v2Study: ConfiguredStudy = {
    ...v2Base,
    version: 28,
    observations: [
      {
        ...v2Base.observations[0]!,
        interpretations: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            text: 'Redacted v2 citation.',
            facts: [{ inspectionIndex: 0, redacted: true }],
            createdAt: '2026-12-10T00:00:01.000Z',
          },
        ],
      },
      ...v2Base.observations.slice(1),
    ],
  }
  const v3Study = format28OperationsStudy()

  // Act
  const decodedV1 = decodeConfiguredStudy(v1Study, v1Study.workspaceKey)
  const decodedV2 = decodeConfiguredStudy(v2Study, v2Study.workspaceKey)
  const decodedV3 = decodeConfiguredStudy(v3Study, v3Study.workspaceKey)

  // Assert
  assert.equal(decodedV1.version, 28)
  assert.equal(decodedV2.version, 28)
  assert.equal(decodedV3.version, 28)
})

// Value: protects=Cycle 0172 AC 4 & Codex Round 12 P1 #2: Format 28 layered over Format 26 (pageRequests) and Format 27 (pageDrawn: false) preserves all underlying evidence fields and monotonic checkpoint format advancement; fails_when=pageDrawn: false loses its absent-image exemption in Format 28, effectiveEvidenceFormatOf strips 27/26, or checkpoints can downgrade from 28; no_claim=live page paint reads
test('format 28 layered over formats 26 and 27 preserves pageRequests, pageDrawn: false and monotonic advancement', () => {
  // Arrange
  const base = format28OperationsStudy()
  const server = base.observations.find(
    (observation) => observation.participant === 'server',
  )!
  const pageRequestsFact = {
    available: true as const,
    sinceOperation: 1,
    requests: [
      {
        method: REDACTION_MASK,
        path: '/[masked]',
        type: 'fetch' as const,
        sentAfterMs: 12,
        state: 'answered' as const,
        status: 200,
      },
    ],
    omitted: 0,
    settled: true,
    basis: 'observed' as const,
    sentence: 'Observed 1 request: [masked] /[masked] (fetch, answered 200).',
  }
  const layered: ConfiguredStudy = {
    ...base,
    observations: base.observations.map((observation) =>
      observation.id === server.id
        ? { ...observation, pageDrawn: false, pageRequests: pageRequestsFact }
        : { ...observation, pageRequests: pageRequestsFact },
    ),
    captures: base.captures.map((capture) =>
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

  // Act
  const decoded = decodeConfiguredStudy(layered, layered.workspaceKey)
  const f27 = { ...layered, version: 27 as const }
  const f26 = {
    ...layered,
    version: 26 as const,
    observations: layered.observations.map(({ pageDrawn: _d, ...obs }) => obs),
  }

  // Assert
  assert.equal(decoded.version, 28)
  assert.equal(decoded.finalOutcome, 'demonstrated')
  assert.equal(effectiveEvidenceFormatOf(decoded), 27)
  assert.equal(baseStudyFormatOf(decoded), 8)
  assert.equal(
    studyFormatOfEvidence(decoded.configuration, decoded.observations, true),
    28,
  )
  assert.equal(isCheckpointFormatKept(f26, decoded), true)
  assert.equal(isCheckpointFormatKept(f27, decoded), true)
  assert.equal(isCheckpointFormatKept(decoded, f27), false)
  assert.equal(isCheckpointFormatKept(decoded, f26), false)
})

// Value: protects=Cycle 0172 Format 28 schema gate: Format 28 fields are refused below 28 and a Format 28 archive with zero Format 28 fields is refused; fails_when=redacted citations decode in Format 27 or an ordinary study decodes as Format 28; no_claim=format selection in captureStudy
test('format 28 fields are accepted in format 28 only and a format 28 archive must carry at least one format 28 field', () => {
  // Arrange
  const below28 = { ...format28OperationsStudy(), version: 8 as const }
  const plainAs28 = { ...createOperationsStudy(), version: 28 as const }

  // Act & Assert
  assert.throws(
    () => decodeConfiguredStudy(below28, below28.workspaceKey),
    /Only a study of format 28 keeps redacted citations/,
  )
  assert.throws(
    () => decodeConfiguredStudy(plainAs28, plainAs28.workspaceKey),
    /A study of format 28 holds at least one format 28 redaction field/,
  )
})

// Value: protects=Cycle 0172 read-time validation rejecting duplicate canonical/indexed aliases, duplicate cited fact aliases, out-of-range inspection indices, and duplicate interpretation ids across observations; fails_when=any malformed or aliased Format 28 payload decodes; no_claim=live codebook_explain alias resolution
test('decodeConfiguredStudy rejects duplicate aliases, out-of-range inspection indices and duplicate interpretation ids', () => {
  // Arrange
  const valid = format28OperationsStudy()
  const first = valid.observations[0]!
  const second = valid.observations[1]!
  const firstInspection = valid.configuration.inspections[0]!
  const canonicalKey = `${firstInspection.mode}:${firstInspection.path}`

  const duplicateValueAlias: ConfiguredStudy = {
    ...valid,
    observations: [
      {
        ...first,
        values: { ...first.values, [canonicalKey]: 'duplicate' },
      },
      ...valid.observations.slice(1),
    ],
  }
  const duplicateFactAlias: ConfiguredStudy = {
    ...valid,
    observations: [
      {
        ...first,
        interpretations: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            text: 'Cites the same inspection twice under both spellings.',
            facts: [
              { inspectionIndex: 0, redacted: true },
              { path: canonicalKey, value: REDACTION_MASK },
            ],
            createdAt: '2026-12-10T00:00:01.000Z',
          },
        ],
      },
      ...valid.observations.slice(1),
    ],
  }
  const outOfRangeKey: ConfiguredStudy = {
    ...valid,
    observations: [
      {
        ...first,
        values: { ...first.values, 'inspection:7': 'oob' },
      },
      ...valid.observations.slice(1),
    ],
  }
  const duplicateInterpId: ConfiguredStudy = {
    ...valid,
    observations: [
      first,
      {
        ...second,
        interpretations: [
          {
            id: first.interpretations[0]!.id,
            text: 'Reused interpretation id across stops.',
            facts: [{ inspectionIndex: 0, redacted: true }],
            createdAt: '2026-12-10T00:00:02.000Z',
          },
        ],
      },
      ...valid.observations.slice(2),
    ],
  }

  // Act & Assert
  assert.throws(
    () => decodeConfiguredStudy(duplicateValueAlias, valid.workspaceKey),
    /Configured captured facts differ from declared inspections/,
  )
  assert.throws(
    () => decodeConfiguredStudy(duplicateFactAlias, valid.workspaceKey),
    /Configured interpretation facts differ from its observation/,
  )
  assert.throws(
    () => decodeConfiguredStudy(outOfRangeKey, valid.workspaceKey),
    /Configured captured facts differ from declared inspections/,
  )
  assert.throws(
    () => decodeConfiguredStudy(duplicateInterpId, valid.workspaceKey),
    /Configured study repeats an interpretation identity/,
  )
})

// Value: protects=Cycle 0172 Codex Round 12 P1 #3, #4 & P2 #1: hashRedacted: true after capture keeps finalOutcome demonstrated, validates captureHashRedacted: true terminal references both with withheld capture and with verified historical capture, and projectLearningSummary preserves replay navigation when frozen rendererConfirmedMs exists vs displaying CAPTURE_HASH_WITHHELD_TEXT when absent; fails_when=demonstrated study with withheld hash is refused or replay navigation/fallback text is wrong; no_claim=live HTML DOM clicks (covered by reader-dom checks)
test('hashRedacted captures and captureHashRedacted terminal references validate cleanly and preserve replay navigation or withheld label', () => {
  // Arrange
  const withheldStudy = format28HashWithheldStudy()
  const baseWithFrozenCapture: ConfiguredStudy = {
    ...createOperationsStudy(),
    version: 28,
    observations: withheldStudy.observations,
    learningSummary: withheldStudy.learningSummary,
  }
  const afterCapture = baseWithFrozenCapture.captures.find(
    (capture) => capture.phase === 'after',
  )!
  assert.equal(afterCapture.status, 'captured')
  const frozenEvents: RecordedEvent[] = [
    {
      sequence: 1,
      type: 'capture.requested',
      elapsedMs: 7000,
      wallTime: '2026-12-10T00:00:07.000Z',
      detail: { phase: 'after' },
    },
    {
      sequence: 2,
      type: 'capture.response-received',
      elapsedMs: 7100,
      wallTime: '2026-12-10T00:00:07.100Z',
      detail: { phase: 'after', hash: afterCapture.hash },
    },
    {
      sequence: 3,
      type: 'capture.received',
      elapsedMs: 7200,
      wallTime: '2026-12-10T00:00:07.200Z',
      detail: { phase: 'after', renderer: { hash: afterCapture.hash } },
    },
  ]

  // Act
  const decodedWithheld = decodeConfiguredStudy(
    withheldStudy,
    withheldStudy.workspaceKey,
  )
  const decodedFrozen = decodeConfiguredStudy(
    baseWithFrozenCapture,
    baseWithFrozenCapture.workspaceKey,
  )
  const withheldContext = validateRecordingContext(
    JSON.parse(
      JSON.stringify(
        buildRecordingContext(decodedWithheld, [], 1, new Set<string>()),
      ),
    ),
    decodedWithheld.workspaceKey,
  )
  const frozenContext = validateRecordingContext(
    JSON.parse(
      JSON.stringify(
        buildRecordingContext(
          decodedFrozen,
          frozenEvents,
          1,
          new Set<string>(),
        ),
      ),
    ),
    decodedFrozen.workspaceKey,
  )
  const summaryWithNavigation = projectLearningSummary(
    decodedFrozen,
    frozenContext.phases,
  )
  const summaryWithheld = projectLearningSummary(
    decodedWithheld,
    withheldContext.phases,
  )

  // Assert
  assert.equal(decodedWithheld.finalOutcome, 'demonstrated')
  assert.equal(decodedFrozen.finalOutcome, 'demonstrated')
  assert.deepEqual(summaryWithNavigation?.positions, [
    { stepId: 'terminal-step', elapsedMs: 7200 },
  ])
  assert.deepEqual(summaryWithheld?.positions, [])
  assert.deepEqual(summaryWithheld?.content.steps[0]?.reference, {
    kind: 'terminal',
    configurationHash: withheldStudy.configurationHash,
    captureHashRedacted: true,
  })
  assert.equal(STUDY_UI_OPTIONS.captureHashWithheld, CAPTURE_HASH_WITHHELD_TEXT)
})

// Value: protects=Cycle 0172 Format 28 recordedInspectionsOfObservation renders inspection:<index> keys under their safe alias label while keeping type vs value display mode from declared stop inspections; fails_when=inspection:0 is dropped or rendered with the colliding secret path; no_claim=VS Code native Variables tree rendering
test('recordedInspectionsOfObservation displays Format 28 inspection:<index> keys with safe alias labels and declared mode', () => {
  // Arrange
  const study = format28OperationsStudy()
  const observation = {
    ...study.observations[0]!,
    values: {
      'inspection:0': REDACTION_MASK,
      'inspection:1': 'string',
    },
    debugger: {
      version: 1 as const,
      capturedAt: '2026-12-10T00:00:01.000Z',
      frames: [],
      variables: [],
      limitations: [],
    },
  }
  const stopInspections = [
    { mode: 'value', path: 'secretToken' },
    { mode: 'type', path: 'secretType' },
  ]

  // Act
  const rows = recordedInspectionsOfObservation(observation, stopInspections)

  // Assert
  assert.deepEqual(rows, [
    {
      path: 'inspection:0',
      mode: 'value',
      display: '"[masked]"',
      type: 'string',
    },
    {
      path: 'inspection:1',
      mode: 'type',
      display: 'string',
    },
  ])
})

// Value: protects=Cycle 0172 AC 2 & AGENTS.md reload requirement: a Format 28 study with redacted citations, indexed keys, and matching recording context reopens cleanly through fresh LearningLibrary and RecordingStore instances simulating a window reload; fails_when=fresh instances fail to list, decode, or verify context.studyHash for Format 28; no_claim=VS Code webview rendering after reload
test('a Format 28 study and its recording context reopen cleanly across fresh library and recording store instances after reload', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-f28-reload-'))
  context.after(() => removeTestFolder(directory))
  const study = format28OperationsStudy()
  const writerLibrary = new LearningLibrary(directory, study.workspaceKey)
  const writerRecordings = new RecordingStore(directory, study.workspaceKey)
  await writerRecordings.start(
    {
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: '66666666-6666-4666-8666-666666666666',
      profile: study.profile,
      sourceBuild: {
        revision: 'cycle-0172-f28-reload',
        dirty: false,
        sourceHash: sha256('cycle-0172-f28-reload-source'),
      },
    },
    0,
    CROSS_RUNTIME_RECORDING_VERSION,
  )
  await writerLibrary.saveStudy(study)
  const builtContext = buildRecordingContext(study, [], 1, new Set<string>())
  const savedContext = await writerRecordings.saveContext(builtContext)

  // Act: simulate window reload with fresh LearningLibrary and RecordingStore instances
  const reloadedLibrary = new LearningLibrary(directory, study.workspaceKey)
  const reloadedRecordings = new RecordingStore(directory, study.workspaceKey)
  const catalog = await reloadedLibrary.list()
  const reopenedStudy = await reloadedLibrary.readStudy(study.id)
  const reopenedContext = await reloadedRecordings.readContext(
    study.id,
    savedContext.hash,
  )

  // Assert
  assert.deepEqual(
    catalog.map((entry) => [entry.id, entry.format, entry.metadata]),
    [[study.id, 'v28', 'validated']],
  )
  assert.equal(reopenedStudy.version, 28)
  assert.deepEqual(reopenedStudy.observations[0]?.interpretations[0]?.facts, [
    { inspectionIndex: 0, redacted: true },
  ])
  assert.equal(
    reopenedContext.context.studyHash,
    sha256(JSON.stringify(reopenedStudy)),
  )
  assert.equal(reopenedContext.context.study.version, 28)
})

// Value: protects=Cycle 0172 review fix (R1-P1-4 & R2-P2-4): revising a Format 28 study's learningSummary to drop captureHashRedacted stays Format 28 monotonically without tripping decodeConfiguredStudy or validateRecordingContext, while hashRedacted phases reject retained failedMs or altered reason; fails_when=summary revision fails Format 28 validation or tampered hashRedacted phase passes; no_claim=live UI rendering
test('Format 28 allows a revised learningSummary monotonically and rejects tampered hashRedacted context phases', () => {
  // Arrange: Format 28 archive whose learningSummary no longer carries captureHashRedacted (after a newer summary replaced it)
  const base = createOperationsStudy()
  const explanation = base.observations[0]!.interpretations[0]!
  const revisedFormat28: ConfiguredStudy = {
    ...base,
    version: 28,
    learningSummary: {
      explanationId: explanation.id,
      createdAt: explanation.createdAt,
      content: {
        question: 'Explain the invoice creation flow.',
        title: 'Revised summary',
        summary: 'Revised summary without captureHashRedacted.',
        participants: [{ id: 'browser', label: 'Browser' }],
        steps: [
          {
            id: 'step-1',
            from: 'browser',
            to: 'browser',
            label: 'Revised step',
            explanation: 'Updated explanation after summary replacement.',
            evidence: 'source-derived',
            reference: {
              snapshotUri: base.observations[0]!.snapshotUri,
              sourceHash: base.observations[0]!.source.hash,
            },
          },
        ],
      },
    },
  }

  // Act
  const decoded = decodeConfiguredStudy(revisedFormat28, base.workspaceKey)
  const context = buildRecordingContext(decoded, [], 1, new Set<string>())
  const validatedContext = validateRecordingContext(context, base.workspaceKey)

  // Assert: monotonic Format 28 archive and context both validate cleanly
  assert.equal(decoded.version, 28)
  assert.equal(validatedContext.study.version, 28)

  // Assert: tampered hashRedacted phase carrying failedMs or altered reason is rejected by validateRecordingContext
  const withheldStudy = format28HashWithheldStudy()
  const withheldContext = buildRecordingContext(
    withheldStudy,
    [],
    1,
    new Set<string>(),
  )
  const withFailedMs = {
    ...withheldContext,
    phases: withheldContext.phases.map((phase) =>
      phase.hashRedacted === true ? { ...phase, failedMs: 42 } : phase,
    ),
  }
  const withAlteredReason = {
    ...withheldContext,
    phases: withheldContext.phases.map((phase) =>
      phase.hashRedacted === true ? { ...phase, reason: 'Tampered' } : phase,
    ),
  }
  assert.throws(
    () => validateRecordingContext(withFailedMs, withheldStudy.workspaceKey),
    /hash-redacted recording phase/i,
  )
  assert.throws(
    () =>
      validateRecordingContext(withAlteredReason, withheldStudy.workspaceKey),
    /hash-redacted recording phase/i,
  )
})
