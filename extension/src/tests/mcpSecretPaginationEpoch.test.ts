import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

import { CAPTURE_HASH_WITHHELD_TEXT, REDACTION_MASK } from '../constants'
import { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { captureStudyRaw, projectCapturedStudy } from '../utils/captureStudy'
import { commitStudyCheckpoint } from '../utils/commitStudyCheckpoint'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { armedEntry } from './utils/entryRenderHarness'
import {
  hitOnLine,
  PAGES_SERVER_RETURN_LINE,
  pagesServerService,
} from './utils/pagesServerRunHarness'

/** Connects a real MCP SDK client over loopback HTTP to `service`. */
async function connectMcpClient(
  context: TestContext,
  service: Parameters<typeof startServer>[0],
): Promise<Client> {
  const endpoint = await startServer(service)
  context.after(() => endpoint.close())
  const client = new Client({ name: 'c172-mcp-secret-test', version: '1.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  context.after(() => client.close())
  return client
}

/** Reads every page of a paged Codebook resource through `readResource`, verifying `masked` and `maskedEpoch` on every page. */
async function collectAllPages(
  service: Parameters<typeof readResource>[0],
  initialUri: string,
) {
  let uri: string | undefined = initialUri
  let joined = ''
  let hash = ''
  let pages = 0
  let reading = ''
  let lastEpoch: number | undefined
  while (uri) {
    const resource = await readResource(service, uri)
    assert.ok('text' in resource)
    assert.equal(resource.masked, true)
    assert.equal(typeof resource.maskedEpoch, 'number')
    lastEpoch = resource.maskedEpoch
    const envelope = JSON.parse(resource.text) as {
      content: string
      contentHash: string
      nextUri?: string
      reading: string
    }
    joined += envelope.content
    hash = envelope.contentHash
    reading = envelope.reading
    pages += 1
    uri = envelope.nextUri
    if (pages > 100) throw new Error('pagination did not terminate')
  }
  return { joined, hash, pages, reading, lastEpoch }
}

/** Starts a recorded Pages entry-load run, pauses at its server stop, and returns the live snapshot URI. */
async function startRecordedPausedRun(context: TestContext) {
  const run = await pagesServerService(
    context,
    {
      operations: {
        operations: [
          {
            kind: 'text',
            title: 'Password',
            selector: '#password',
            secret: 'ask-learner',
          },
        ],
        stopOperations: [0],
        stopParticipants: ['server'],
        controls: { '#password': { tagName: 'input', type: 'password' } },
      },
    },
    { recorded: true },
  )
  assert.ok(run.recordings)
  run.holdMaintenance()
  run.harness.server!.setFrameName('getServerSideProps')
  run.harness.server!.setScope({ count: 3 })
  const record = run.service.record(run.receipt)
  await armedEntry(run.harness)
  run.harness.server!.hit(
    hitOnLine(PAGES_SERVER_RETURN_LINE, {
      fixture: 'get-server-side-props-before-await',
    }),
  )
  await waitUntil(
    () => run.state().state === 'paused-server',
    'the entry pause',
  )
  const snapshot = run.harness.run.view().snapshots[0]!
  const snapshotUri = run.service.uri(
    record.id,
    `snapshots/${encodeURIComponent(snapshot.id)}`,
  )
  return { ...run, record, snapshot, snapshotUri, recordings: run.recordings }
}

// Value: protects=Cycle 0172 Task 4 /learning single-pass pre-pagination: re-keys secret-colliding inspection keys to inspection:<index>, masks exact secret scalars and all strings before slicing so boundary-straddling secrets never leak and contentHash matches joined bytes, and finalizes reading prose once so secrets ['content', 'mask'] never false-positive; fails_when=a secret splits across pages, reading triggers a false refusal, or inspection:<index> is corrupted; no_claim=network transport framing
test('/learning finalizes payload and reading prose in one pass before pagination without false-positiving on content and mask', async (context) => {
  // Arrange: save a study whose explanation repeats the secret all around the end of the first page, about 6,580 characters in, and commit its recording context.
  const run = await startRecordedPausedRun(context)
  const secretWord = 'willow-branch'
  const padding = 'p'.repeat(5_400)
  await run.service.explain({
    ...run.receipt,
    key: 'exp-paged',
    snapshotUri: run.snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation: `${padding}${`${secretWord} `.repeat(60)}tail content and mask`,
  })
  const raw = await captureStudyRaw(
    run.service,
    run.record,
    run.library.workspaceKey,
    [...(run.record.runtime?.structuralEvents?.() ?? [])],
  )
  assert.ok(raw)
  const preview = projectCapturedStudy(raw, run.library.workspaceKey, {
    secrets: new Set<string>(),
  })
  const revision = run.service.beginHistory(run.record, raw.materialSignature)!
  const committed = await commitStudyCheckpoint({
    library: run.library,
    recordings: run.recordings,
    service: run.service,
    record: run.record,
    previewArchive: preview,
    raw,
    checkpointRevision: revision,
    isTakenAfterSealedStop: false,
  })
  assert.ok(committed.savedContext)
  // Register overlapping secrets including `count` (inspection key), `3` (exact scalar), `willow-branch` (straddling page boundary), `content`, `mask`, and `inspection`!
  await run.service.registerLearnerSecrets([
    secretWord,
    'count',
    '3',
    'content',
    'mask',
    'inspection',
  ])
  const learningUri = `codebook://${run.service.instanceId}/studies/${committed.archive.id}/recording/context/${committed.savedContext.hash}/learning`

  // Act
  const { joined, hash, pages, reading } = await collectAllPages(
    run.service,
    learningUri,
  )
  const parsed = JSON.parse(joined) as {
    observations: {
      values: Record<string, unknown>
      interpretations: { text: string; facts: unknown[] }[]
    }[]
  }

  // Assert
  assert.equal(pages >= 2, true)
  assert.equal(hash, sha256(joined))
  assert.equal(joined.includes(secretWord), false)
  assert.equal(joined.includes('[[masked]'), false)
  assert.equal(reading.includes('[masked]'), true)
  assert.equal(reading.includes('[[masked]'), false)
  assert.deepEqual(parsed.observations[0]?.values, {
    'inspection:0': '[masked]',
  })
  assert.deepEqual(parsed.observations[0]?.interpretations[0]?.facts, [
    { inspectionIndex: 0, redacted: true },
  ])
})

// Value: protects=Cycle 0172 Task 4 live /inspection, live snapshots/<id>, live explanations/<id> and /context dynamic key and exact scalar projection (plus routing-envelope safety refusal); fails_when=a colliding key leaks in /inspection, snapshots/<id>, or explanations/<id>, /context fails to refuse a colliding dynamic key, or a colliding mimeType/encoding routing field slips past assertSafeRoutingEnvelope; no_claim=historical Node history resources
test('live /inspection, snapshots/<id>, explanations/<id> project colliding keys and scalars while /context refuses leaking keys', async (context) => {
  // Arrange
  const run = await startRecordedPausedRun(context)
  const explainReceipt = await run.service.explain({
    ...run.receipt,
    key: 'live-note',
    snapshotUri: run.snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation: 'Observed count 3 at live pause.',
  })
  const library = new LearningLibrary(
    run.library.directory,
    run.library.workspaceKey,
  )
  const recordings = new RecordingStore(
    run.library.directory,
    run.library.workspaceKey,
  )
  const raw = await captureStudyRaw(
    run.service,
    run.record,
    library.workspaceKey,
    [...(run.record.runtime?.structuralEvents?.() ?? [])],
  )
  assert.ok(raw)
  const archive = projectCapturedStudy(raw, library.workspaceKey, {
    secrets: new Set<string>(),
  })
  await library.saveStudy(archive)
  const savedContext = await recordings.saveContext(
    buildRecordingContext(archive, [], 1, new Set<string>()),
  )
  // Register `count` (collides with `value:count` key), `3` (exact scalar and `%3A` inside snapshotUri), `content`, `mask`, and `inspection`.
  await run.service.registerLearnerSecrets([
    'count',
    '3',
    'content',
    'mask',
    'inspection',
  ])
  const client = await connectMcpClient(context, run.service)

  // Act: read live /inspection, live snapshots/<id>, live explanations/<id> through MCP client
  const inspectionRes = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: `${run.snapshotUri}/inspection` },
  })
  const snapshotRes = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: run.snapshotUri },
  })
  const explanationRes = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: explainReceipt.explanationUri },
  })
  const contextUri = `codebook://${run.service.instanceId}/studies/${archive.id}/recording/context/${savedContext.hash}`
  const contextRes = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: contextUri },
  })

  // Assert
  assert.equal(inspectionRes.isError, undefined)
  const inspectionEnvelope = (
    inspectionRes.structuredContent as { data: { content: string } }
  ).data
  const inspectionBody = JSON.parse(inspectionEnvelope.content) as {
    values: Record<string, unknown>
  }
  assert.deepEqual(inspectionBody.values, { 'inspection:0': '[masked]' })

  assert.equal(snapshotRes.isError, undefined)
  const snapshotData = (
    snapshotRes.structuredContent as {
      data: { values: Record<string, unknown> }
    }
  ).data
  assert.deepEqual(snapshotData.values, { 'inspection:0': '[masked]' })

  assert.equal(explanationRes.isError, undefined)
  const explanationData = (
    explanationRes.structuredContent as {
      data: { capturedFacts: { path: string; value: unknown }[] }
    }
  ).data
  assert.deepEqual(explanationData.capturedFacts, [
    { path: 'inspection:0', value: '[masked]' },
  ])

  // `/context` refuses because its immutable stored key `value:count` collides with active secret `count`.
  assert.equal(contextRes.isError, true)
  assert.equal(
    (contextRes.structuredContent as { error: { code: string } }).error.code,
    'EVIDENCE_UNAVAILABLE',
  )

  // Registering a non-identifier routing envelope field value (`utf-8`) causes `/inspection` to fail closed with `EVIDENCE_UNAVAILABLE`.
  await run.service.registerLearnerSecrets(['utf-8'])
  const routingCollision = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: `${run.snapshotUri}/inspection` },
  })
  assert.equal(routingCollision.isError, true)
  assert.equal(
    (routingCollision.structuredContent as { error: { code: string } }).error
      .code,
    'EVIDENCE_UNAVAILABLE',
  )
})

// Value: protects=Cycle 0172 Task 4 protocol.ts stale-epoch handoff guard on BOTH codebook_read_resource AND native MCP resources/read: pinned continuation pages refuse immediately on stale maskedEpoch; page 0 re-reads once and succeeds if fresh, or refuses with EVIDENCE_UNAVAILABLE if stale again at handoff; fails_when=a stale pre-masked page escapes protocol.ts or either channel behaves differently; no_claim=unpaged resources masked synchronously in protocol.ts
test('protocol.ts refuses stale continuation pages immediately and enforces one reread + double-stale refusal on both tool and native resource channels', async (context) => {
  // Arrange: build a multi-page `/learning` resource and connect a real MCP client.
  const run = await startRecordedPausedRun(context)
  await run.service.explain({
    ...run.receipt,
    key: 'exp-epoch',
    snapshotUri: run.snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: ['value:count'],
    interpretation: `${'x'.repeat(7_000)} epoch-check`,
  })
  const raw = await captureStudyRaw(
    run.service,
    run.record,
    run.library.workspaceKey,
    [...(run.record.runtime?.structuralEvents?.() ?? [])],
  )
  assert.ok(raw)
  const preview = projectCapturedStudy(raw, run.library.workspaceKey, {
    secrets: new Set<string>(),
  })
  const revision = run.service.beginHistory(run.record, raw.materialSignature)!
  const committed = await commitStudyCheckpoint({
    library: run.library,
    recordings: run.recordings,
    service: run.service,
    record: run.record,
    previewArchive: preview,
    raw,
    checkpointRevision: revision,
    isTakenAfterSealedStop: false,
  })
  assert.ok(committed.savedContext)
  const page0Uri = `codebook://${run.service.instanceId}/studies/${committed.archive.id}/recording/context/${committed.savedContext.hash}/learning`
  const firstPage = await readResource(run.service, page0Uri)
  assert.ok('text' in firstPage)
  const nextUri = (JSON.parse(firstPage.text) as { nextUri?: string }).nextUri
  assert.ok(nextUri, 'learning resource has a continuation page')
  const client = await connectMcpClient(context, run.service)

  // Helper to simulate `secretEpoch()` advancing right after `snapshotLearnerSecrets()` during resource reads.
  const originalEpoch = run.service.secretEpoch.bind(run.service)
  let bumpCount = 0
  let maxBumps = 0
  let fakeEpoch = originalEpoch()
  run.service.snapshotLearnerSecrets = () => ({
    epoch: fakeEpoch,
    secrets: new Set<string>(),
  })
  run.service.secretEpoch = () => {
    if (bumpCount < maxBumps) {
      bumpCount += 1
      fakeEpoch += 1
    }
    return fakeEpoch
  }

  // Case 1: pinned continuation page with stale maskedEpoch refuses immediately on BOTH channels!
  bumpCount = 0
  maxBumps = 1
  const toolContinuation = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: nextUri },
  })
  assert.equal(toolContinuation.isError, true)
  assert.equal(
    (toolContinuation.structuredContent as { error: { code: string } }).error
      .code,
    'EVIDENCE_UNAVAILABLE',
  )
  bumpCount = 0
  maxBumps = 1
  fakeEpoch = originalEpoch()
  await assert.rejects(
    () => client.readResource({ uri: nextUri }),
    /learner secret was entered/i,
  )

  // Case 2: page 0 with ONE stale bump retries once and succeeds on BOTH channels!
  bumpCount = 0
  maxBumps = 1
  const toolRetryOk = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: page0Uri },
  })
  assert.equal(toolRetryOk.isError, undefined)
  bumpCount = 0
  maxBumps = 1
  const nativeRetryOk = await client.readResource({ uri: page0Uri })
  assert.equal(nativeRetryOk.contents.length, 1)

  // Case 3: page 0 with TWO stale bumps (double-stale) refuses with EVIDENCE_UNAVAILABLE on BOTH channels!
  bumpCount = 0
  maxBumps = 2
  const toolDoubleStale = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: page0Uri },
  })
  assert.equal(toolDoubleStale.isError, true)
  assert.equal(
    (toolDoubleStale.structuredContent as { error: { code: string } }).error
      .code,
    'EVIDENCE_UNAVAILABLE',
  )
  bumpCount = 0
  maxBumps = 2
  await assert.rejects(
    () => client.readResource({ uri: page0Uri }),
    /changed again/i,
  )
})

// Value: protects=Cycle 0172 review fixes (R4-P1-2 & R4-P1-3): unpaged /context and live snapshots/<id> attach maskedEpoch sampled after disk I/O and mask source.scriptUrl even inside sealed source records; fails_when=source.scriptUrl leaks an active secret or unpaged /context lacks maskedEpoch; no_claim=paged continuation resources
test('unpaged /context attaches maskedEpoch and live snapshots mask source.scriptUrl', async (context) => {
  // Arrange
  const run = await startRecordedPausedRun(context)
  const raw = await captureStudyRaw(
    run.service,
    run.record,
    run.library.workspaceKey,
    [...(run.record.runtime?.structuralEvents?.() ?? [])],
  )
  assert.ok(raw)
  const preview = projectCapturedStudy(raw, run.library.workspaceKey, {
    secrets: new Set<string>(),
  })
  const revision = run.service.beginHistory(run.record, raw.materialSignature)!
  const committed = await commitStudyCheckpoint({
    library: run.library,
    recordings: run.recordings,
    service: run.service,
    record: run.record,
    previewArchive: preview,
    raw,
    checkpointRevision: revision,
    isTakenAfterSealedStop: false,
  })
  assert.ok(committed.savedContext)
  // Pick a distinct segment from snapshot.source.scriptUrl (e.g. filename) as an active learner secret.
  const urlParts = run.snapshot.source.scriptUrl!.split('/').filter(Boolean)
  const urlSecret = urlParts.at(-1)!
  await run.service.registerLearnerSecrets([urlSecret])

  // Act
  const liveSnapshot = await readResource(run.service, run.snapshotUri)
  const unpagedContext = await readResource(
    run.service,
    `codebook://${run.service.instanceId}/studies/${committed.archive.id}/recording/context/${committed.savedContext.hash}`,
  )

  // Assert
  assert.ok('text' in liveSnapshot)
  assert.equal(typeof liveSnapshot.maskedEpoch, 'number')
  const parsedSnapshot = JSON.parse(liveSnapshot.text) as {
    source: { scriptUrl: string }
  }
  assert.equal(parsedSnapshot.source.scriptUrl.includes(urlSecret), false)
  assert.equal(parsedSnapshot.source.scriptUrl.includes('[masked]'), true)

  assert.ok('text' in unpagedContext)
  assert.equal(unpagedContext.maskedEpoch, run.service.secretEpoch())
  assert.equal(unpagedContext.masked, true)
  const parsedContext = JSON.parse(unpagedContext.text) as {
    study: { observations: { source: { scriptUrl: string } }[] }
  }
  assert.equal(
    parsedContext.study.observations[0]?.source.scriptUrl.includes(urlSecret),
    false,
  )
})

// Value: protects=Pass 1 Codex Adv #1/#2/#9, Codex Struct #3/#4/#5, Red Team #1, Adv Native #5, Specialist #2: unpaged snapshots/<id>, explanations/<id>, and /context perform single-pass masking (masked: true, never double-masking [masked] into [[masked]ed] under secret "mask"/"ed"), redact colliding phases[].hash in /context, mask value:*Id hex values, /learning emits captureHashRedacted: true instead of malformed captureHash, and protocol.ts refuses when secretEpoch moves right before MCP handoff; fails_when=any unpaged resource double-masks [masked] or leaks phases[].hash or value:sessionId or serves stale epoch at handoff; no_claim=live browser screencast capture
test('unpaged MCP resources stay single-pass without double-masking, redact colliding /context phase hashes and /learning terminal hashes, and verify epoch synchronously at MCP handoff', async (context) => {
  // Arrange
  const run = await startRecordedPausedRun(context)
  const explainReceipt = await run.service.explain({
    ...run.receipt,
    key: 'exp-1',
    snapshotUri: run.snapshotUri,
    sourceHash: run.snapshot.source.hash,
    valuePaths: [Object.keys(run.snapshot.values)[0]!],
    interpretation: 'Observed mask and ed in stop explanation.',
  })
  const baseStudy = {
    ...createOperationsStudy(),
    workspaceKey: run.library.workspaceKey,
  }
  const existingAfter = baseStudy.captures.find(
    (entry) => entry.phase === 'after' && entry.status === 'captured',
  )
  assert.ok(existingAfter && existingAfter.status === 'captured')
  const collidingPhaseHash = existingAfter.hash
  const collidingHexSecret = collidingPhaseHash.slice(0, 8)
  // Add a live `value:sessionId` hex value so live `snapshots/<id>` proves anchored `IDENTIFIER_KEY` masking.
  run.snapshot.values['value:sessionId'] = `${collidingHexSecret}01234567`
  const committedInterpretation = baseStudy.observations[0]!.interpretations[0]!
  const savedStudyWithSummary = {
    ...baseStudy,
    learningSummary: {
      explanationId: committedInterpretation.id,
      createdAt: committedInterpretation.createdAt,
      content: {
        question: 'Explain mask and ed.',
        title: 'Flow summary',
        summary: 'Summary with mask and ed.',
        participants: [{ id: 'p1', label: 'Browser' }],
        steps: [
          {
            id: 's1',
            from: 'p1',
            to: 'p1',
            label: 'After',
            explanation: 'Confirmed result.',
            evidence: 'observed' as const,
            reference: {
              kind: 'terminal' as const,
              configurationHash: baseStudy.configurationHash,
              captureHash: collidingPhaseHash,
            },
          },
        ],
      },
    },
  }
  await run.library.saveStudy(savedStudyWithSummary)
  await run.recordings.start(
    {
      studyId: savedStudyWithSummary.id,
      workspaceKey: savedStudyWithSummary.workspaceKey,
      instanceId: savedStudyWithSummary.instanceId,
      runId: savedStudyWithSummary.runId,
      runtimeId: savedStudyWithSummary.runId,
      profile: savedStudyWithSummary.profile,
      sourceBuild: {
        revision: 'test-rev',
        dirty: false,
        sourceHash: sha256('test-source'),
      },
    },
    0,
    3,
  )
  const baseContext = buildRecordingContext(
    savedStudyWithSummary,
    [],
    1,
    new Set<string>(),
  )
  assert.equal(baseContext.version, 3)
  const finalizedContext = {
    ...baseContext,
    phases: baseContext.phases.map((phase) =>
      phase.phase === 'after'
        ? {
            ...phase,
            requestedMs: 5,
            hash: collidingPhaseHash,
            pixelsMs: 10,
            rendererConfirmedMs: 20,
          }
        : phase,
    ),
  }
  const savedContext = await run.recordings.saveContext(finalizedContext)

  await run.service.registerLearnerSecrets(['mask', 'ask', collidingHexSecret])
  const client = await connectMcpClient(context, run.service)
  const contextUri = `codebook://${run.service.instanceId}/studies/${savedStudyWithSummary.id}/recording/context/${savedContext.hash}`
  const learningUri = `${contextUri}/learning`

  // Act 1: read all three unpaged resources + paged /learning over real MCP client.
  const snapTool = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: run.snapshotUri },
  })
  const expTool = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: explainReceipt.explanationUri },
  })
  const ctxNative = await client.readResource({ uri: contextUri })
  const learningPages = await collectAllPages(run.service, learningUri)

  // Assert 1: ZERO `[[masked]ed]` double-masking, value:sessionId hex masked, /context phases[].hash redacted, /learning terminal ref uses captureHashRedacted: true!
  assert.equal(snapTool.isError, undefined)
  const snapText = (snapTool.content as { text: string }[])[0]!.text
  assert.equal(snapText.includes('[[masked]'), false)
  assert.equal(snapText.includes(collidingHexSecret), false)
  const snapParsed = JSON.parse(snapText) as {
    values: Record<string, unknown>
  }
  assert.equal(snapParsed.values['value:sessionId'], '[masked]01234567')

  assert.equal(expTool.isError, undefined)
  const expText = (expTool.content as { text: string }[])[0]!.text
  assert.equal(expText.includes('[[masked]'), false)

  const ctxText = (ctxNative.contents[0] as { text: string }).text
  assert.equal(ctxText.includes('[[masked]'), false)
  assert.equal(ctxText.includes(collidingHexSecret), false)
  const ctxParsed = JSON.parse(ctxText) as {
    phases: {
      phase: string
      hash?: string
      hashRedacted?: true
      reason?: string
    }[]
  }
  const afterPhase = ctxParsed.phases.find((phase) => phase.phase === 'after')
  assert.equal(afterPhase?.hash, undefined)
  assert.equal(afterPhase?.hashRedacted, true)
  assert.equal(afterPhase?.reason, CAPTURE_HASH_WITHHELD_TEXT)

  const learningParsed = JSON.parse(learningPages.joined) as {
    learningSummary?: {
      content: {
        steps: {
          reference?: { captureHash?: string; captureHashRedacted?: true }
        }[]
      }
    }
  }
  const terminalRef =
    learningParsed.learningSummary?.content.steps[0]?.reference
  assert.equal(terminalRef?.captureHash, undefined)
  assert.equal(terminalRef?.captureHashRedacted, true)

  // Act 2: simulate secretEpoch advancing right after resourceToolResult returns and before maskToolResult hands off to MCP.
  const originalSecretEpoch = run.service.secretEpoch.bind(run.service)
  let epochCalls = 0
  run.service.secretEpoch = () => {
    epochCalls += 1
    // First call is inside resourceToolResult (passes); second call is inside maskToolResult synchronous handoff (bumped!).
    return epochCalls >= 2 ? originalSecretEpoch() + 1 : originalSecretEpoch()
  }
  const handoffStale = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: run.snapshotUri },
  })
  run.service.secretEpoch = originalSecretEpoch

  // Assert 2: maskToolResult catches the synchronous handoff epoch drift and refuses with EVIDENCE_UNAVAILABLE!
  assert.equal(handoffStale.isError, true)
  assert.equal(
    (handoffStale.structuredContent as { error: { code: string } }).error.code,
    'EVIDENCE_UNAVAILABLE',
  )
  assert.equal(
    REDACTION_MASK.length > 0 &&
      !(handoffStale.content as { text: string }[])[0]!.text.includes(
        collidingHexSecret,
      ),
    true,
  )

  // Act 3 & Assert 3 (Pass 2 Codex Struct P1-2 & Red Team #5): /context masks phases[].snapshotId when an active learner secret equals that snapshotId.
  const pauseSnapshotId = savedStudyWithSummary.observations[0]!.id
  await run.service.registerLearnerSecrets([pauseSnapshotId])
  const ctxWithSnapshotIdSecret = await client.readResource({ uri: contextUri })
  const ctxSnapshotSecretText = (
    ctxWithSnapshotIdSecret.contents[0] as { text: string }
  ).text
  assert.equal(ctxSnapshotSecretText.includes(pauseSnapshotId), false)
  const ctxSnapshotSecretParsed = JSON.parse(ctxSnapshotSecretText) as {
    phases: { snapshotId?: string }[]
  }
  assert.equal(
    ctxSnapshotSecretParsed.phases.some(
      (phase) => phase.snapshotId === REDACTION_MASK,
    ),
    true,
  )

  // Act 4 & Assert 4 (Pass 3 Red Team #1 & Specialist #1): live /runs/<run>/events/0 redacts pre-secret capture and viewport 64-hex digests via maskJournalDetail and enforces maskedEpoch.
  const preSecretDigest = 'dead9999'.repeat(8)
  run.record.runtime!.evidence.record('capture.response-received', {
    phase: 'after',
    hash: preSecretDigest,
  })
  run.record.runtime!.evidence.record('viewport.sent', {
    epoch: 'epoch-1',
    id: 2,
    hash: preSecretDigest,
    phase: 'after',
  })
  await run.service.registerLearnerSecrets(['dead9999'])
  const eventsUri = `codebook://${run.service.instanceId}/runs/${run.record.id}/events/0`
  const eventsNative = await client.readResource({ uri: eventsUri })
  const eventsText = (eventsNative.contents[0] as { text: string }).text
  assert.equal(eventsText.includes('dead9999'), false)
  assert.equal(eventsText.includes('[[masked]'), false)
  const eventsParsed = JSON.parse(eventsText) as {
    events: { type: string; detail?: { hash?: string } }[]
  }
  const viewportEvent = eventsParsed.events.find(
    (entry) => entry.type === 'viewport.sent',
  )
  assert.equal(viewportEvent?.detail?.hash, REDACTION_MASK)

  // Registering an event page's `nextUri` as a learner secret refuses the page rather than leaking `nextUri` verbatim under `masked: true`.
  for (let extra = 0; extra < 60; extra += 1) {
    run.record.runtime!.evidence.record('capture.requested', {
      phase: 'before',
    })
  }
  const pagedEvents = await client.readResource({ uri: eventsUri })
  const pagedParsed = JSON.parse(
    (pagedEvents.contents[0] as { text: string }).text,
  ) as { nextUri?: string }
  assert.ok(pagedParsed.nextUri)
  await run.service.registerLearnerSecrets([pagedParsed.nextUri])
  await assert.rejects(
    () => client.readResource({ uri: eventsUri }),
    /learner secret/i,
  )
})

// Value: protects=PR #433 Minor #13: registering a new learner secret between pages of a paged JSON resource invalidates the prior nextUri cursor with EVIDENCE_UNAVAILABLE even when the secret text does not occur in the payload bytes; fails_when=a stale continuation cursor still serves page 2 after secretEpoch advances; no_claim=non-paged unmasked resources
test('registering a new learner secret between pages invalidates the prior nextUri even when payload bytes are unchanged', async (context) => {
  // Arrange: build a multi-page saved /learning resource at epoch 0.
  const run = await startRecordedPausedRun(context)
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(run.snapshot.id)}`,
  )
  for (let index = 0; index < 4; index += 1) {
    const explainKey = `p${index}`
    await run.service.explain({
      ...run.receipt,
      key: explainKey,
      snapshotUri,
      sourceHash: run.snapshot.source.hash,
      valuePaths: ['value:count'],
      interpretation: `Unrelated explanation ${index}: ${'w'.repeat(11_000)}`,
    })
  }
  const raw = await captureStudyRaw(
    run.service,
    run.record,
    run.library.workspaceKey,
  )
  assert.ok(raw)
  const preview = projectCapturedStudy(raw, run.library.workspaceKey, {
    secrets: run.service.snapshotLearnerSecrets().secrets,
  })
  const revision = run.service.beginHistory(run.record, raw.materialSignature)!
  const committed = await commitStudyCheckpoint({
    library: run.library,
    recordings: run.recordings,
    service: run.service,
    record: run.record,
    previewArchive: preview,
    raw,
    checkpointRevision: revision,
    isTakenAfterSealedStop: false,
  })
  assert.ok(committed.savedContext)
  const page0Uri = `codebook://${run.service.instanceId}/studies/${committed.archive.id}/recording/context/${committed.savedContext.hash}/learning`
  const client = await connectMcpClient(context, run.service)
  const firstRes = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: page0Uri },
  })
  assert.equal(firstRes.isError, undefined)
  const firstData = (
    firstRes.structuredContent as {
      data: { nextUri?: string; contentHash: string }
    }
  ).data
  assert.ok(firstData.nextUri)

  // Act: register a brand-new secret that never appears anywhere in the /learning payload, then read the old nextUri!
  await run.service.registerLearnerSecrets(['zzz-absent-secret-value'])
  const staleToolPage = await client.callTool({
    name: 'codebook_read_resource',
    arguments: { uri: firstData.nextUri },
  })

  // Assert: old nextUri is refused with EVIDENCE_UNAVAILABLE on both channels, while restarting from page 0 succeeds across all pages!
  assert.equal(staleToolPage.isError, true)
  assert.equal(
    (staleToolPage.structuredContent as { error: { code: string } }).error.code,
    'EVIDENCE_UNAVAILABLE',
  )
  await assert.rejects(
    () => client.readResource({ uri: firstData.nextUri! }),
    /changed between pages/i,
  )
  const restarted = await collectAllPages(run.service, page0Uri)
  assert.equal(restarted.pages > 1, true)
  assert.equal(sha256(restarted.joined), restarted.hash)
})
