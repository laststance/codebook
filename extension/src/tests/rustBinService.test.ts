import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import {
  API_VERSION,
  RUST_BIN_HISTORY_DIRECTORY,
  RUST_BIN_PROFILE,
} from '../constants'
import { StudyError } from '../errors'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { rustBinConfigSchema } from '../rustBinConfigSchemas'
import { startServer } from '../server'
import type { StudyRecord, StudyService } from '../service'

import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import {
  createRustBinHarness,
  recordRustBinHistories,
  RUST_BIN_FIXTURE_SOURCE,
  startFakeRustBinRun,
} from './utils/rustBinHarness'

const SOURCE_HASH = sha256(RUST_BIN_FIXTURE_SOURCE)

const toolResultSchema = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.looseObject({
    ok: z.boolean(),
    error: z
      .looseObject({
        code: z.string(),
        message: z.string(),
        details: z.record(z.string(), z.unknown()).optional(),
      })
      .optional(),
    state: z.looseObject({ state: z.string() }).optional(),
    data: z.looseObject({}).optional(),
  }),
})

async function connectedRustBinHarness(context: TestContext) {
  const harness = await createRustBinHarness()
  context.after(() => harness.close())
  const endpoint = await startServer(harness.service)
  context.after(() => endpoint.close())
  const client = new Client({ name: 'rust-bin-protocol-test', version: '1.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  context.after(() => client.close())
  return { harness, client }
}

async function readRun(service: StudyService, record: StudyRecord) {
  const resource = await readResource(service, service.uri(record.id))
  return JSON.parse('text' in resource ? resource.text : '{}')
}

async function historySealed(record: StudyRecord): Promise<void> {
  await waitUntil(
    () =>
      record.rustBin?.history?.status === 'sealed' &&
      record.rustBin.history.sealed !== undefined,
    "the Rust binary run's history sealed",
  )
}

test('declining rust-bin confirmation fails with RUST_BIN_NOT_CONFIRMED and writes zero rust-bins.v1 folders on disk', async (context) => {
  // Arrange
  const harness = await createRustBinHarness()
  context.after(() => harness.close())
  const { learningDirectory, run } = await recordRustBinHistories(
    harness,
    context,
  )
  run.holdsConfirm = true

  // Act
  const { service, record } = await startFakeRustBinRun(harness, {
    run,
    awaits: false,
  })
  await waitUntil(
    () => run.view().state === 'confirming',
    'rust-bin reached confirming state',
  )
  // A second start while confirming is refused with BUSY awaiting-confirmation.
  assert.throws(
    () =>
      service.start({
        instanceId: service.instanceId,
        profile: RUST_BIN_PROFILE,
        key: 'b',
        configuration: harness.configuration,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'BUSY' &&
      error.details?.reason === 'awaiting-confirmation' &&
      error.details?.question === 'rust-bin-run',
  )
  run.confirmGate.resolve(false)
  await record.preparation
  await waitUntil(() => record.stopped, 'declined run stopped cleanly')
  const state = await readRun(service, record)
  const dirEntries = await readdir(learningDirectory)

  // Assert
  assert.equal(state.state, 'failed')
  assert.equal(state.error?.code, 'RUST_BIN_NOT_CONFIRMED')
  assert.equal(record.rustBin?.history, undefined)
  assert.equal(dirEntries.includes(RUST_BIN_HISTORY_DIRECTORY), false)
})

test('confirmed rust-bin run records lazily, omits raw CLI args from manifest/run/history, seals on non-zero exit, and saves explanation', async (context) => {
  // Arrange
  const harness = await createRustBinHarness()
  context.after(() => harness.close())
  const { repository, learningDirectory, run } = await recordRustBinHistories(
    harness,
    context,
  )
  const { service, record } = await startFakeRustBinRun(harness, { run })

  // Act
  run.print('processing list...\n')
  run.pauseAt(0, '21')
  const pausedState = await readRun(service, record)
  assert.equal(pausedState.state, 'paused')
  assert.equal(pausedState.rustBin.argCount, 4)
  assert.equal(
    JSON.stringify(pausedState).includes('super-secret-value-42'),
    false,
  )
  assert.equal(
    JSON.stringify(pausedState).includes('positional-secret-xyz'),
    false,
  )

  // Manifest resource must omit raw positional args and keep argCount + configurationHash.
  const manifestResource = await readResource(
    service,
    service.uri(record.id, 'manifest'),
  )
  assert.ok('text' in manifestResource)
  assert.equal(manifestResource.text.includes('super-secret-value-42'), false)
  assert.equal(manifestResource.text.includes('positional-secret-xyz'), false)
  const manifestPage = JSON.parse(manifestResource.text) as { content: string }
  const manifest = JSON.parse(manifestPage.content) as {
    profile: string
    configuration: { argCount: number; args?: unknown }
  }
  assert.equal(manifest.profile, RUST_BIN_PROFILE)
  assert.equal(manifest.configuration.argCount, 4)
  assert.equal('args' in manifest.configuration, false)

  // Continue stop 1 -> stop 2 -> exit code 2 (observed non-zero result, not an error).
  const continueArgs = pausedState.rustBin.continueArguments
  assert.ok(continueArgs)
  await service.continue(continueArgs)
  run.pauseAt(1, '42')
  const pausedSecond = await readRun(service, record)
  await service.continue(pausedSecond.rustBin.continueArguments)
  run.exit(2, ['error: unknown flag'])
  await historySealed(record)

  const endedState = await readRun(service, record)
  assert.equal(record.stopped, false)
  assert.equal(endedState.state, 'ended')
  assert.equal(endedState.rustBin.outcome.exitCode, 2)
  assert.equal(endedState.rustBin.history, 'sealed')
  assert.deepEqual(endedState.rustBin.captureMissing, [])
  assert.deepEqual(endedState.nextActions, ['stop', 'save-node-learning'])

  const studyId = `${service.instanceId}_${record.id}`
  const { entries } = await repository.rustBinHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')
  const end = entries.find((entry) => entry.type === 'end')
  assert.equal(stops.length, 2)
  assert.ok(end)
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: scriptMaterialCiting([
      { type: 'stop', sequence: stops[0]!.sequence, sourceHash: SOURCE_HASH },
      { type: 'stop', sequence: stops[1]!.sequence, sourceHash: SOURCE_HASH },
      { type: 'end', sequence: end.sequence },
    ]),
  })

  const savedState = await readRun(service, record)
  const headerText = await readFile(
    join(learningDirectory, RUST_BIN_HISTORY_DIRECTORY, studyId, 'header.json'),
    'utf8',
  )
  await service.stop({ instanceId: service.instanceId, runId: record.id })

  // Assert
  assert.equal(savedState.rustBin.learningCoverage, 'complete')
  assert.deepEqual(savedState.rustBin.learningMissing, [])
  assert.equal(headerText.includes('super-secret-value-42'), false)
  assert.equal(headerText.includes('positional-secret-xyz'), false)
  assert.equal(record.stopped, true)
})

test('codebook_status reports the rust-bin profile, help resource names every schema field, and invalid config points to help', async (context) => {
  // Arrange
  const { harness, client } = await connectedRustBinHarness(context)
  harness.service.environment.createRustBinRun = async () =>
    await Promise.reject(new Error('not called'))

  // Act
  const statusResult = toolResultSchema.parse(
    await client.callTool({ name: 'codebook_status', arguments: {} }),
  )
  const listed = (await client.listResources()).resources.map(
    (resource) => resource.uri,
  )
  const read = await client.readResource({
    uri: 'codebook://help/rust-bin/all',
  })
  const help = JSON.parse(
    z.object({ text: z.string() }).parse(read.contents[0]).text,
  )
  const guidance = `${JSON.stringify(help.walkthrough)} ${JSON.stringify(help.cargo)} ${Object.keys(help.configurationExample).join(' ')}`
  const unnamedFields = Object.keys(rustBinConfigSchema.shape).filter(
    (field) => !guidance.includes(field),
  )
  const invalidStart = toolResultSchema.parse(
    await client.callTool({
      name: 'codebook_start',
      arguments: {
        instanceId: harness.service.instanceId,
        profile: RUST_BIN_PROFILE,
        key: 'c',
        configuration: {
          ...harness.configuration,
          args: ['bad\u0000arg'],
        },
      },
    }),
  )

  // Assert
  assert.equal(statusResult.structuredContent.ok, true)
  const statusData = statusResult.structuredContent.data as {
    apiVersion: string
    profiles: Array<{ id: string; helpUri: string }>
  }
  assert.equal(statusData.apiVersion, API_VERSION)
  assert.ok(
    statusData.profiles.some(
      (profile) =>
        profile.id === RUST_BIN_PROFILE &&
        profile.helpUri === 'codebook://help/rust-bin',
    ),
  )
  assert.ok(listed.includes('codebook://help/rust-bin'))
  assert.equal(help.profile, RUST_BIN_PROFILE)
  assert.deepEqual(unnamedFields, [])
  assert.equal(invalidStart.isError, true)
  assert.equal(
    invalidStart.structuredContent.error?.code,
    'INVALID_CONFIGURATION',
  )
  assert.match(
    invalidStart.structuredContent.error?.message ?? '',
    /See codebook:\/\/help\/rust-bin\.$/,
  )
  assert.ok(
    (client.getInstructions() ?? '').includes('codebook://help/rust-bin'),
  )
})

test('codebook_continue reports non-zero binary exit as result and run failure as error with state', async (context) => {
  // Arrange
  const { harness, client } = await connectedRustBinHarness(context)
  const { service, record, run } = await startFakeRustBinRun(harness)
  run.pauseAt(0)
  const args = service.state(record).rustBin?.continueArguments
  assert.ok(args)

  // Act
  const pending = client.callTool({
    name: 'codebook_continue',
    arguments: args,
  })
  await waitUntil(
    () => run.calls.some((call) => call.startsWith('continue:')),
    'rust-bin continued',
  )
  run.exit(2)
  const answer = toolResultSchema.parse(await pending)

  // Assert
  assert.equal(answer.isError, undefined)
  assert.equal(answer.structuredContent.ok, true)
  assert.equal(
    (answer.structuredContent.data as { next?: string }).next,
    'ended',
  )
})

test('codebook_action refuses on a rust-bin run and whole-run deadline settles RUST_BIN_FAILED run-deadline', async (context) => {
  // Arrange
  let clock = 1_000
  const harness = await createRustBinHarness({ now: () => clock })
  context.after(() => harness.close())
  const { repository, run } = await recordRustBinHistories(harness, context)
  const { service, record } = await startFakeRustBinRun(harness, { run })
  run.pauseAt(0)

  // Act / Assert: codebook_action is refused on rust-bin.
  await assert.rejects(
    () =>
      service.performAction({
        instanceId: service.instanceId,
        runId: record.id,
        key: 'act',
        action: 'http-request',
      }),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'INVALID_CONFIGURATION',
  )

  // Act: advance past whole-run deadline while paused.
  clock = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'deadline released rust-bin run')
  const studyId = `${service.instanceId}_${record.id}`
  const summary = await repository.rustBinHistories.summarize(studyId)

  // Assert
  assert.equal(record.error?.code, 'RUST_BIN_FAILED')
  assert.equal(record.error?.details?.reason, 'run-deadline')
  assert.equal(summary?.status, 'partial')
  assert.equal(summary?.endKind, 'failed')
  assert.deepEqual(
    summary?.captureMissing.map((reason) => reason.code),
    ['RUST_BIN_HISTORY_RUN_FAILED', 'RUST_BIN_HISTORY_STOP_NOT_REACHED'],
  )
})

test('rust-bin history resources mask learner secrets BEFORE pagination with maskedEpoch on both MCP resources/read and codebook_read_resource', async (context) => {
  // Arrange — register a learner secret and build a multi-page rust-bin stop detail + learning-material whose serialized JSON puts that secret directly across the 24 KiB page boundary
  const { harness, client } = await connectedRustBinHarness(context)
  const { repository, run } = await recordRustBinHistories(harness, context)
  const { service, record } = await startFakeRustBinRun(harness, { run })
  const learnerSecret = 'boundary-secret-phrase-01928374'
  await service.registerLearnerSecrets([learnerSecret])
  // Place filler padding and repeated occurrences around the ~24 KiB page cut so the secret straddles page 0 -> page 1 if sliced unmasked.
  const paddedChunk = `${'p'.repeat(1_000)}-${learnerSecret}-`
  const longOutput = paddedChunk.repeat(30)
  run.print(`${longOutput}\n`)
  run.pauseAt(0, `val:${longOutput}`)
  run.exit(0)
  await historySealed(record)

  const studyId = `${service.instanceId}_${record.id}`
  const { entries } = await repository.rustBinHistories.read(studyId)
  const stopEntry = entries.find((entry) => entry.type === 'stop')
  const endEntry = entries.find((entry) => entry.type === 'end')
  assert.ok(stopEntry)
  assert.ok(endEntry)
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: {
      question: `Question about ${learnerSecret}`,
      title: 'Boundary secret check',
      summary: `${'s'.repeat(4_000)} ${learnerSecret}`,
      participants: [{ id: 'cli', label: 'CLI' }],
      steps: [
        ...Array.from({ length: 5 }, (_, index) => ({
          id: `step-${index + 1}`,
          from: 'cli',
          to: 'cli',
          label: `Stop ${index + 1}`,
          explanation: `${'e'.repeat(1_000)}-${learnerSecret}-`.repeat(5),
          evidence: 'observed' as const,
          reference: {
            type: 'stop' as const,
            sequence: stopEntry.sequence,
            sourceHash: SOURCE_HASH,
          },
        })),
        {
          id: 'step-end',
          from: 'cli',
          to: 'cli',
          label: 'End',
          explanation: 'Exited cleanly.',
          evidence: 'observed',
          reference: { type: 'end', sequence: endEntry.sequence },
        },
      ],
    },
  })

  const uris = [
    `codebook://node-history/${studyId}/events/${stopEntry.sequence}/debugger-snapshot`,
    `codebook://node-history/${studyId}/learning-material`,
  ]

  // Act 0 — native MCP resources/read on catalog masks learner secret in question/title
  const catalogRead = await client.readResource({
    uri: 'codebook://node-history',
  })
  const catalogText = z
    .object({ text: z.string() })
    .parse(catalogRead.contents[0]).text
  assert.equal(catalogText.includes(learnerSecret), false)

  // The stop's own first answer is one page: it names its 30 KB fact instead of holding it.
  const firstAnswer = await readResource(
    service,
    `codebook://node-history/${studyId}/events/${stopEntry.sequence}`,
  )
  assert.ok('text' in firstAnswer)
  assert.equal(JSON.parse(firstAnswer.text).complete, true)
  assert.match(firstAnswer.text, /factsLeftOut/)
  assert.equal(firstAnswer.text.includes(learnerSecret), false)

  for (const startUri of uris) {
    // Act 1 — direct readResource checks masked + maskedEpoch on every page
    let cursor: string | undefined = startUri
    let directPages = 0
    let directCombined = ''
    let secondPageUri: string | undefined
    while (cursor) {
      const res = await readResource(service, cursor)
      assert.ok('text' in res)
      assert.equal(res.masked, true)
      assert.equal(res.maskedEpoch, service.secretEpoch())
      const parsed = JSON.parse(res.text) as {
        content: string
        nextUri?: string
      }
      if (directPages === 0) secondPageUri = parsed.nextUri
      directCombined += parsed.content
      directPages += 1
      cursor = parsed.nextUri
    }
    assert.ok(directPages >= 2, `${startUri} should span multiple pages`)
    assert.ok(secondPageUri)
    assert.equal(directCombined.includes(learnerSecret), false)

    // Act 2 — codebook_read_resource tool across all pages through protocol.ts
    let toolUri: string | undefined = startUri
    let toolPages = 0
    let toolCombined = ''
    while (toolUri) {
      const res = toolResultSchema.parse(
        await client.callTool({
          name: 'codebook_read_resource',
          arguments: { uri: toolUri },
        }),
      )
      assert.equal(res.structuredContent.ok, true)
      const parsed = res.structuredContent.data as {
        content: string
        nextUri?: string
      }
      toolCombined += parsed.content
      toolPages += 1
      toolUri = parsed.nextUri
    }
    assert.equal(toolPages, directPages)
    assert.equal(toolCombined.includes(learnerSecret), false)
  }

  // Act 3 — registering a new learner secret invalidates a previously issued continuation nextUri
  const firstPage = await readResource(service, uris[0]!)
  assert.ok('text' in firstPage)
  const staleNextUri = (JSON.parse(firstPage.text) as { nextUri?: string })
    .nextUri
  assert.ok(staleNextUri)
  await service.registerLearnerSecrets(['later-secret-02'])
  const staleResult = toolResultSchema.parse(
    await client.callTool({
      name: 'codebook_read_resource',
      arguments: { uri: staleNextUri },
    }),
  )
  assert.equal(staleResult.isError, true)
  assert.equal(
    staleResult.structuredContent.error?.code,
    'EVIDENCE_UNAVAILABLE',
  )
})

test('codebook_stop answers HISTORY_SEAL_FAILED when rust-bin history fails to seal and succeeds when sealed or never started', async (context) => {
  // Arrange — confirmed run whose history seal fails
  const harness = await createRustBinHarness()
  context.after(() => harness.close())
  const { run } = await recordRustBinHistories(harness, context)
  const { service, record } = await startFakeRustBinRun(harness, { run })
  const originalSealBoundMs = service.nodeServerHistorySealBoundMs
  service.nodeServerHistorySealBoundMs = 30
  run.pauseAt(0)
  const writer = record.rustBin?.history?.writer
  assert.ok(writer)
  writer.seal = () => new Promise<never>(() => undefined)

  // Act — stop via stopForTool while the seal stalls past its bound
  const failedStop = await service.stopForTool({
    instanceId: service.instanceId,
    runId: record.id,
  })

  // Assert — stop released the run and reported HISTORY_SEAL_FAILED with stops reached and cause
  assert.equal(record.stopped, true)
  assert.equal(failedStop.sealFailure?.code, 'HISTORY_SEAL_FAILED')
  assert.match(
    failedStop.sealFailure?.message ?? '',
    /1 of 2 stops reached.*could not seal its history/,
  )
  assert.match(
    failedStop.sealFailure?.causeDetail ?? '',
    /timed out after 0\.03 s/,
  )

  // Arrange / Act — cleanly sealed run returns no sealFailure (restore normal seal bound first)
  service.nodeServerHistorySealBoundMs = originalSealBoundMs
  const { run: okRun } = await recordRustBinHistories(harness, context)
  const second = await startFakeRustBinRun(harness, {
    key: 'sealed-ok',
    run: okRun,
  })
  okRun.pauseAt(0)
  okRun.exit(0)
  const okStop = await service.stopForTool({
    instanceId: service.instanceId,
    runId: second.record.id,
  })
  assert.equal(okStop.sealFailure, undefined)

  // Arrange / Act — run whose history never started (declined confirmation) returns no sealFailure
  const { run: declinedRun } = await recordRustBinHistories(harness, context)
  declinedRun.holdsConfirm = true
  const third = await startFakeRustBinRun(harness, {
    key: 'd',
    run: declinedRun,
    awaits: false,
  })
  await waitUntil(
    () => declinedRun.view().state === 'confirming',
    'declined run reached confirming',
  )
  declinedRun.confirmGate.resolve(false)
  await third.record.preparation
  const declinedStop = await service.stopForTool({
    instanceId: service.instanceId,
    runId: third.record.id,
  })
  assert.equal(declinedStop.sealFailure, undefined)
})
