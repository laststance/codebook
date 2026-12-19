import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  BUN_SCOPES_NOT_SAVED_LIMITATION,
  NODE_SCRIPT_BUN_MINIMUM_VERSION,
  REPLAY_SCOPE_NOT_CAPTURED_TEXT,
} from '../constants'
import { StudyError } from '../errors'
import { NodeHistoryRepository } from '../nodeHistoryRepository'
import {
  nodeScriptHistoryHeaderFormatOf,
  nodeScriptHistoryHeaderSchema,
  type NodeScriptHistoryEntry,
} from '../nodeScriptHistorySchemas'
import { nodeScriptStorageDescriptor } from '../nodeScriptStorageDescriptor'
import { NodeHistoryStore } from '../nodeTestHistoryStore'
import { ReplayDebugAdapter } from '../replayDebugAdapter'
import {
  bunScriptHoldGlobalName,
  bunScriptHoldReachedExpression,
  bunScriptHoldReleaseExpression,
} from '../runtimeSupport/bunScriptHold'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { bootstrapMaskForms } from '../utils/bootstrapMaskForms'
import { buildNodeScriptHistoryHeader } from '../utils/buildNodeScriptHistoryHeader'
import {
  bunScriptGateUrls,
  installBunScriptGateBreakpoints,
  isPositiveBunScriptGateHit,
  matchPromotedGateDeclaredStop,
  removeBunScriptGateBreakpoints,
  type BunScriptGateCdp,
} from '../utils/bunScriptEntryGate'
import { createNodeScriptRunAsker } from '../utils/createNodeScriptRunAsker'
import { describeNodeScriptRefusal } from '../utils/describeNodeScriptRefusal'
import { evaluateNodeScriptCapture } from '../utils/evaluateNodeScriptCapture'
import { nodeServerEventDetail } from '../utils/nodeServerEventDetail'
import {
  journaledLaunchOf,
  launchCommandOf,
} from '../utils/nodeServerLaunchCommand'
import {
  readNodeServerOrphanRecords,
  type NodeServerOrphanStore,
} from '../utils/nodeServerOrphanRecords'
import { nodeStopSourceMatches } from '../utils/nodeStopSourceMatches'
import { presentScriptHistory } from '../utils/presentServerHistory'
import { rememberNodeServerProcess } from '../utils/rememberNodeServerProcess'
import { resolveBunScriptRuntime } from '../utils/resolveBunRuntime'
import { startNodeScriptHistory } from '../utils/startNodeScriptHistory'

import { removeTestFolder } from './utils/removeTestFolder'

const VALID_SHA256 = 'a'.repeat(64)

function createInMemoryOrphanStore(): NodeServerOrphanStore {
  const backing = new Map<string, unknown>()
  return {
    get: (key: string) => backing.get(key),
    update: async (key: string, value: unknown): Promise<void> => {
      backing.set(key, value)
    },
  }
}

function createFakeGateCdp(
  handler: (method: string, params?: unknown) => Promise<unknown>,
): {
  cdp: BunScriptGateCdp
  closed: () => boolean
  calls: Array<{ method: string; params: unknown }>
} {
  let isClosed = false
  const calls: Array<{ method: string; params: unknown }> = []
  const cdp: BunScriptGateCdp = {
    requestQuietly: ((method: string, params?: unknown) => {
      calls.push({ method, params })
      return handler(method, params)
    }) as BunScriptGateCdp['requestQuietly'],
    subscribe: async () => undefined,
    on: () => undefined,
    close: () => {
      isClosed = true
    },
  }
  return { cdp, closed: () => isClosed, calls }
}

// Value: protects=deduplicating entry and stop URLs (including spaces) preserves order and installs each 0:0 gate once; fails_when=duplicate URLs install two gate breakpoints or space paths are not percent-encoded; seam=bunScriptGateUrls; no_claim=Bun scriptParsed matching (E1 probes verify that)
test('bunScriptGateUrls deduplicates canonical file URLs in declaration order including spaces', () => {
  // Arrange
  const entry = '/repo/with spaces/run.ts'
  const helper = '/repo/with spaces/helper.ts'

  // Act
  const urls = bunScriptGateUrls(entry, [entry, helper, helper])

  // Assert
  assert.deepEqual(urls, [
    'file:///repo/with%20spaces/run.ts',
    'file:///repo/with%20spaces/helper.ts',
  ])
})

// Value: protects=partial gate installation failure removes every already-acquired gate breakpoint before throwing; fails_when=sibling acquired gate IDs are leaked on mid-way setBreakpointByUrl error; seam=installBunScriptGateBreakpoints with fake CDP; no_claim=real Bun removal
test('installBunScriptGateBreakpoints rolls back previously acquired IDs on partial failure', async () => {
  // Arrange
  let count = 0
  const fake = createFakeGateCdp(async (method) => {
    if (method === 'Debugger.setBreakpointByUrl') {
      count += 1
      if (count === 1) return { breakpointId: 'bp-1' }
      throw new Error('target rejected second gate')
    }
    if (method === 'Debugger.removeBreakpoint') return {}
    return {}
  })

  // Act / Assert
  await assert.rejects(
    installBunScriptGateBreakpoints(
      fake.cdp,
      ['file:///repo/a.ts', 'file:///repo/b.ts'],
      new AbortController().signal,
    ),
    /target rejected second gate/,
  )
  assert.deepEqual(
    fake.calls.filter((call) => call.method === 'Debugger.removeBreakpoint'),
    [{ method: 'Debugger.removeBreakpoint', params: { breakpointId: 'bp-1' } }],
  )
})

// Value: protects=[P0] aborting gate installation closes CDP immediately instead of hanging on cleanup removal; fails_when=Stop waits on an unresponsive adapter during rollback; seam=installBunScriptGateBreakpoints with hanging CDP; no_claim=process signaling
test('installBunScriptGateBreakpoints closes CDP immediately without hanging when aborted', async () => {
  // Arrange
  const controller = new AbortController()
  const fake = createFakeGateCdp(async (method) => {
    if (method === 'Debugger.setBreakpointByUrl') {
      return await new Promise(() => undefined)
    }
    return {}
  })
  const pending = installBunScriptGateBreakpoints(
    fake.cdp,
    ['file:///repo/a.ts'],
    controller.signal,
  )

  // Act
  controller.abort(new Error('stopped'))

  // Assert
  await assert.rejects(pending, /stopped/)
  assert.equal(fake.closed(), true)
  assert.equal(
    fake.calls.some((call) => call.method === 'Debugger.removeBreakpoint'),
    false,
  )
})

// Value: protects=acknowledged removal of every temporary gate breakpoint before armStops; fails_when=failed removal is swallowed; seam=removeBunScriptGateBreakpoints; no_claim=Bun breakpoint table
test('removeBunScriptGateBreakpoints fails when any removal is rejected', async () => {
  // Arrange
  const fake = createFakeGateCdp(async (_method, params) => {
    if ((params as { breakpointId?: string })?.breakpointId === 'bp-2')
      throw new Error('removal refused')
    return {}
  })

  // Act / Assert
  await assert.rejects(
    removeBunScriptGateBreakpoints(
      fake.cdp,
      ['bp-1', 'bp-2'],
      new AbortController().signal,
    ),
    /removal refused/,
  )
})

// Value: protects=[P1] positive CDP gate ownership rejects empty arrays (exceptions, debugger statements) and mixed learner+gate IDs; fails_when=non-gate pauses pass as owned; seam=isPositiveBunScriptGateHit; no_claim=js-debug event forwarding
test('isPositiveBunScriptGateHit requires non-empty exclusive subset of installed gate IDs', () => {
  // Arrange
  const installed = new Set(['gate-1', 'gate-2'])

  // Act / Assert
  assert.equal(isPositiveBunScriptGateHit(['gate-1'], installed), true)
  assert.equal(
    isPositiveBunScriptGateHit(['gate-1', 'gate-2'], installed),
    true,
  )
  assert.equal(isPositiveBunScriptGateHit([], installed), false)
  assert.equal(isPositiveBunScriptGateHit(undefined, installed), false)
  assert.equal(
    isPositiveBunScriptGateHit(['gate-1', 'learner-9'], installed),
    false,
  )
})

// Value: protects=[P1]/[P2] gate-to-declared-stop matching distinguishes unique, absent, and ambiguous verified stops using file + line + column; fails_when=ambiguous stops promote or column mismatches promote; seam=matchPromotedGateDeclaredStop; no_claim=OwnedRepositoryBreakpoint.boundPlace
test('matchPromotedGateDeclaredStop distinguishes unique, none, and ambiguous verified places', () => {
  // Arrange
  const places = [
    { declaredStopIndex: 0, file: '/repo/run.ts', line: 4, column: 1 },
    { declaredStopIndex: 1, file: '/repo/run.ts', line: 4, column: 15 },
  ]
  const ambiguousPlaces = [
    { declaredStopIndex: 0, file: '/repo/run.ts', line: 4 },
    { declaredStopIndex: 1, file: '/repo/run.ts', line: 4 },
  ]

  // Act / Assert
  assert.deepEqual(
    matchPromotedGateDeclaredStop(
      { source: { path: '/repo/run.ts' }, line: 4, column: 15 },
      places,
    ),
    { kind: 'unique', declaredStopIndex: 1 },
  )
  assert.deepEqual(
    matchPromotedGateDeclaredStop(
      { source: { path: '/repo/run.ts' }, line: 4, column: 99 },
      places,
    ),
    { kind: 'none' },
  )
  assert.deepEqual(
    matchPromotedGateDeclaredStop(
      { source: { path: '/repo/run.ts' }, line: 4, column: 1 },
      ambiguousPlaces,
    ),
    { kind: 'ambiguous' },
  )
  // Missing/0 frame column on a matching line fails closed (ambiguous) instead of continuing past or mis-promoting.
  assert.deepEqual(
    matchPromotedGateDeclaredStop(
      { source: { path: '/repo/run.ts' }, line: 4, column: 0 },
      places,
    ),
    { kind: 'ambiguous' },
  )
  // When adapter omits verified column, a line-1 column-1 gate pause must NOT mis-promote to a later declaredColumn (e.g. col 22).
  assert.deepEqual(
    matchPromotedGateDeclaredStop(
      { source: { path: '/repo/run.ts' }, line: 1, column: 1 },
      [
        {
          declaredStopIndex: 0,
          file: '/repo/run.ts',
          line: 1,
          declaredColumn: 22,
        },
      ],
    ),
    { kind: 'none' },
  )
  // Normalized path segments match canonical declared place.
  assert.deepEqual(
    matchPromotedGateDeclaredStop(
      { source: { path: '/repo/./run.ts' }, line: 4, column: 15 },
      places,
    ),
    { kind: 'unique', declaredStopIndex: 1 },
  )
})

// Value: protects=[P3] bunScriptHoldReleaseExpression returns false cleanly when globalThis[key] is null instead of throwing TypeError; fails_when=null global triggers property access throw; seam=bunScriptHoldReleaseExpression; no_claim=CDP evaluation
test('bunScriptHoldReleaseExpression handles null or missing hold global without throwing', () => {
  // Arrange
  const sampleHoldId = '0'.repeat(32)
  const key = bunScriptHoldGlobalName(sampleHoldId)
  const expression = bunScriptHoldReleaseExpression(sampleHoldId, '/repo')
  const sandbox: Record<string, unknown> = {
    process: { cwd: () => '/repo' },
  }
  sandbox.globalThis = sandbox
  sandbox[key] = null

  // Act / Assert
  assert.equal(runInNewContext(expression, sandbox), false)
})

// Value: protects=[P1] script orphan records with declaredPort: 0 survive readNodeServerOrphanRecords so held Bun scripts are reaped after extension-host crashes; fails_when=declaredPort: 0 is silently discarded; seam=rememberNodeServerProcess + readNodeServerOrphanRecords; no_claim=OS process reaping
test('readNodeServerOrphanRecords recovers zero-port script records while rejecting negative ports', async () => {
  // Arrange
  const store = createInMemoryOrphanStore()
  await rememberNodeServerProcess(store, {
    runId: 'script-run-orphan',
    pid: 41001,
    processGroup: 41001,
    leaderStartedAt: 'Sat Dec 19 07:00:00 2026',
    cwd: '/repo',
    inspectorPort: 59123,
    declaredPort: 0,
  })
  await store.update('codebook.nodeServer.orphans.v1', [
    ...readNodeServerOrphanRecords(store),
    {
      runId: 'bad-negative',
      pid: 41002,
      processGroup: 41002,
      leaderStartedAt: 'Sat Dec 19 07:00:00 2026',
      cwd: '/repo',
      inspectorPort: 59124,
      declaredPort: -1,
    },
  ])

  // Act
  const recovered = readNodeServerOrphanRecords(store)

  // Assert
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0]?.runId, 'script-run-orphan')
  assert.equal(recovered[0]?.declaredPort, 0)
})

const WORKSPACE_KEY = 'b'.repeat(64)

// Value: protects=[P1] format 4 header stamping, strict legacy loader rejection in formats 1-3, older-reader preservation on disk, and real deletion of format 4 histories; fails_when=Bun stamps format 1/3, formats 1-3 accept bun, or an older reader deletes/corrupts format 4 bytes; seam=NodeHistoryStore on real temp directory; no_claim=UI library rendering
test('format 4 Bun script headers stamp correctly, keep formats 1-3 strict, survive older-reader scans, and delete cleanly', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-history-v4-'))
  context.after(() => removeTestFolder(directory))

  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const baseDraft = buildNodeScriptHistoryHeader({
    workspaceKey: WORKSPACE_KEY,
    instanceId,
    runId,
    createdAtMs: Date.parse('2026-12-19T07:00:00.000Z'),
    question: 'Explain the Bun script path.',
    packageRoot: '.',
    entry: 'scripts/check.ts',
    loader: 'bun',
    declaredStops: [{ path: 'scripts/check.ts', line: 5 }],
    sourceHashes: [{ path: 'scripts/check.ts', hash: VALID_SHA256 }],
    repositoryRevision: { revision: 'abc1234', dirty: false },
  })

  // Act / Assert — format selection and strict schema boundaries
  assert.equal(nodeScriptHistoryHeaderFormatOf({ loader: 'bun' }), 4)
  assert.equal(
    nodeScriptHistoryHeaderFormatOf({ loader: 'bun', argCount: 3 }),
    4,
  )
  assert.equal(
    nodeScriptHistoryHeaderFormatOf({ loader: 'tsx', argCount: 2 }),
    3,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...baseDraft,
      formatVersion: 4,
      argCount: 2,
    }).success,
    true,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...baseDraft,
      formatVersion: 1,
    }).success,
    false,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...baseDraft,
      formatVersion: 3,
      argCount: 1,
    }).success,
    false,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...baseDraft,
      formatVersion: 2,
      library: { package: '@scope/lib', packageRoot: 'packages/lib' },
    }).success,
    false,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...baseDraft,
      formatVersion: 4,
      loader: 'node',
    }).success,
    false,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...baseDraft,
      formatVersion: 4,
      argCount: 0,
    }).success,
    false,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...baseDraft,
      formatVersion: 4,
      library: { package: '@scope/lib', packageRoot: 'packages/lib' },
    }).success,
    false,
  )

  // Real NodeHistoryStore write -> verify formatVersion: 4 rejects library entries on a separate writer, persists cleanly, survives older-reader scans, and deletes cleanly.
  const store = new NodeHistoryStore(
    nodeScriptStorageDescriptor,
    directory,
    WORKSPACE_KEY,
  )
  const rejectedLibraryRunId = randomUUID()
  const rejectedLibraryWriter = await store.start(
    buildNodeScriptHistoryHeader({
      workspaceKey: WORKSPACE_KEY,
      instanceId,
      runId: rejectedLibraryRunId,
      createdAtMs: Date.parse('2026-12-19T07:00:00.000Z'),
      question: 'Verify format 4 refuses library entries.',
      packageRoot: '.',
      entry: 'scripts/check.ts',
      loader: 'bun',
      declaredStops: [{ path: 'scripts/check.ts', line: 5 }],
      sourceHashes: [{ path: 'scripts/check.ts', hash: VALID_SHA256 }],
      repositoryRevision: { revision: 'abc1234', dirty: false },
    }),
  )
  await assert.rejects(
    rejectedLibraryWriter.appendLibraryPrepared({
      elapsedMs: 1,
      package: '@scope/lib',
      version: '1.0.0',
      packageRoot: 'packages/lib',
      revision: 'abc1234',
      dirty: false,
      packageManager: 'pnpm',
      buildMs: 10,
      packMs: 5,
      tarballSha256: VALID_SHA256,
      installedVersion: null,
    }),
    /without a format 2 or format 3 library header/,
  )
  await rejectedLibraryWriter.seal()
  await store.removeHistory(
    `${instanceId}_${rejectedLibraryRunId}`,
    () => false,
  )

  const writer = await store.start(
    buildNodeScriptHistoryHeader({
      workspaceKey: WORKSPACE_KEY,
      instanceId,
      runId,
      createdAtMs: Date.parse('2026-12-19T07:00:00.000Z'),
      question: 'Explain the Bun script path.',
      packageRoot: '.',
      entry: 'scripts/check.ts',
      loader: 'bun',
      declaredStops: [{ path: 'scripts/check.ts', line: 5 }],
      sourceHashes: [{ path: 'scripts/check.ts', hash: VALID_SHA256 }],
      repositoryRevision: { revision: 'abc1234', dirty: false },
      argCount: 2,
    }),
  )
  await writer.appendOutput({ elapsedMs: 5, channel: 'stdout', text: 'ok\n' })
  await writer.seal({
    elapsedMs: 10,
    kind: 'exited',
    exitCode: 0,
    stopsReached: [],
    stopsNeverReached: [0],
  })

  const headerFile = join(directory, 'node-scripts.v1', studyId, 'header.json')
  const rawHeader = JSON.parse(await readFile(headerFile, 'utf8')) as {
    formatVersion: number
    loader: string
    argCount?: number
  }
  assert.equal(rawHeader.formatVersion, 4)
  assert.equal(rawHeader.loader, 'bun')
  assert.equal(rawHeader.argCount, 2)

  // Simulate an older reader that knows only formatVersion 1-3: list skips format 4 and preserves its bytes on disk.
  const olderDescriptor = {
    ...nodeScriptStorageDescriptor,
    parseHeader: (raw: unknown) => {
      const parsed = nodeScriptHistoryHeaderSchema.parse(raw)
      if (parsed.formatVersion > 3)
        throw new Error('unsupported format version')
      return parsed
    },
  }
  const olderStore = new NodeHistoryStore(
    olderDescriptor,
    directory,
    WORKSPACE_KEY,
  )
  const olderListed = await olderStore.list()
  assert.equal(olderListed.length, 0)
  assert.equal((await stat(headerFile)).isFile(), true)

  // Current reader lists format 4 cleanly, reads back its full journal and seal intact after the older scan, and deletes it on explicit removal.
  const currentListed = await store.list()
  assert.equal(currentListed.length, 1)
  assert.equal(currentListed[0]?.studyId, studyId)
  const reread = await store.read(studyId)
  assert.equal(reread.header.formatVersion, 4)
  assert.equal(reread.header.loader, 'bun')
  assert.ok(
    reread.entries.some(
      (entry) => entry.type === 'output' && entry.text === 'ok\n',
    ),
  )
  assert.ok(
    reread.entries.some(
      (entry) =>
        entry.type === 'end' && entry.kind === 'exited' && entry.exitCode === 0,
    ),
  )
  assert.ok(
    reread.seal,
    'expected sealed format-4 Bun history after older scan',
  )
  const removal = await store.removeHistory(studyId, () => false)
  assert.equal(removal.outcome, 'removed')
  await assert.rejects(stat(headerFile))
})

// Value: protects=[P1] evaluateNodeScriptCapture accounts for Bun's savesNoScopeValues: true privacy policy without masking genuinely missing frames or inspections; fails_when=valid Bun captures get false SCRIPT_HISTORY_SNAPSHOT_MISSING; seam=evaluateNodeScriptCapture; no_claim=live snapshot capture
test('evaluateNodeScriptCapture accepts Bun savesNoScopeValues snapshots while rejecting missing frames', () => {
  // Arrange — 5th line holds an actual statement matching declared stop and frame coordinates.
  const sourceText = [
    'function run() {',
    '  const a = 1',
    '  const b = 2',
    '  const c = a + b',
    '  const result = 42',
    '  return result + c',
    '}',
    '',
  ].join('\n')
  const sourceHash = sha256(sourceText)
  const header = {
    loader: 'bun' as const,
    declaredStops: [{ path: 'scripts/check.ts', line: 5 }],
  }
  const bunEntries: NodeScriptHistoryEntry[] = [
    {
      type: 'source',
      sequence: 1,
      elapsedMs: 1,
      path: 'scripts/check.ts',
      hash: sourceHash,
      text: sourceText,
    },
    {
      type: 'stop',
      sequence: 2,
      elapsedMs: 5,
      declaredStopIndex: 0,
      hit: 1,
      generation: 1,
      source: {
        path: 'scripts/check.ts',
        hash: sourceHash,
        line: 5,
        column: 1,
      },
      frame: { name: 'run' },
      facts: { result: 42 },
      unavailable: [],
      debuggerSnapshot: {
        version: 1,
        frames: [
          {
            name: 'run',
            line: 5,
            column: 1,
            source: {
              name: 'scripts/check.ts',
              text: '',
              hash: sourceHash,
              line: 5,
            },
            scopes: [
              {
                name: 'Closure',
                variables: [],
                unavailable: REPLAY_SCOPE_NOT_CAPTURED_TEXT,
              },
            ],
          },
        ],
        variables: [],
        limitations: [],
      },
    },
    {
      type: 'end',
      sequence: 3,
      elapsedMs: 10,
      kind: 'exited',
      exitCode: 0,
      stopsReached: [0],
      stopsNeverReached: [],
    },
  ]

  // Act — valid Bun capture vs Node capture vs Bun negative failure cases
  const bunReasons = evaluateNodeScriptCapture(header, bunEntries, {})
  const nodeReasons = evaluateNodeScriptCapture(
    { ...header, loader: 'node' },
    bunEntries,
    {},
  )
  const baseStop = bunEntries[1]
  assert.ok(baseStop && baseStop.type === 'stop')
  const bunEmptyFrames = evaluateNodeScriptCapture(
    header,
    [
      bunEntries[0]!,
      {
        ...baseStop,
        debuggerSnapshot: { ...baseStop.debuggerSnapshot, frames: [] },
      },
      bunEntries[2]!,
    ],
    {},
  )
  const bunFailedScope = evaluateNodeScriptCapture(
    header,
    [
      bunEntries[0]!,
      {
        ...baseStop,
        debuggerSnapshot: {
          ...baseStop.debuggerSnapshot,
          frames: [
            {
              ...baseStop.debuggerSnapshot.frames[0]!,
              scopes: [
                {
                  name: 'Closure',
                  variables: [],
                  unavailable: 'Timed out reading scope',
                },
              ],
            },
          ],
        },
      },
      bunEntries[2]!,
    ],
    {},
  )
  const bunUnavailableValue = evaluateNodeScriptCapture(
    header,
    [
      bunEntries[0]!,
      {
        ...baseStop,
        unavailable: [{ path: 'result', reason: 'not readable' }],
      },
      bunEntries[2]!,
    ],
    {},
  )

  // Assert
  assert.deepEqual(bunReasons, [])
  assert.ok(
    nodeReasons.some((item) => item.code === 'SCRIPT_HISTORY_SNAPSHOT_MISSING'),
  )
  assert.ok(
    bunEmptyFrames.some(
      (item) => item.code === 'SCRIPT_HISTORY_SNAPSHOT_MISSING',
    ),
  )
  assert.ok(
    bunFailedScope.some(
      (item) => item.code === 'SCRIPT_HISTORY_SNAPSHOT_MISSING',
    ),
  )
  assert.ok(
    bunUnavailableValue.some(
      (item) => item.code === 'SCRIPT_HISTORY_VALUE_UNAVAILABLE',
    ),
  )
})

// Value: protects=[P2] resolveBunScriptRuntime enforces Bun 1.5.0+, classifies bun-missing/bun-too-old/bun-unusable cleanly, and describeNodeScriptRefusal preserves recoveryOverride and sideEffects: none; fails_when=Bun 1.4.5 is accepted for scripts or recoveryOverride is dropped; seam=resolveBunScriptRuntime + describeNodeScriptRefusal; no_claim=real PATH probing
test('resolveBunScriptRuntime enforces Bun 1.5.0+ and preserves typed refusal reasons and recoveryOverride', async () => {
  // Arrange / Act
  const missing = await resolveBunScriptRuntime(async () => {
    throw Object.assign(new Error('spawn bun ENOENT'), { code: 'ENOENT' })
  }, '/home/learner').catch((error: unknown) => error)

  const tooOld = await resolveBunScriptRuntime(
    async () =>
      JSON.stringify({ version: '1.4.5', executable: '/usr/local/bin/bun' }),
    '/home/learner',
  ).catch((error: unknown) => error)

  const unreadable = await resolveBunScriptRuntime(
    async () => 'not valid json',
    '/home/learner',
  ).catch((error: unknown) => error)

  const accepted = await resolveBunScriptRuntime(
    async () =>
      JSON.stringify({
        version: NODE_SCRIPT_BUN_MINIMUM_VERSION,
        executable: '/usr/local/bin/bun',
      }),
    '/home/learner',
  )

  // Assert
  assert.ok(missing instanceof StudyError)
  assert.equal(missing.code, 'NODE_SCRIPT_SOURCE_REFUSED')
  assert.equal(missing.details?.reason, 'bun-missing')
  assert.equal(missing.details?.sideEffects, 'none')
  assert.ok(missing.recoveryOverride)
  const translatedMissing = describeNodeScriptRefusal(missing)
  assert.ok(translatedMissing instanceof StudyError)
  assert.equal(translatedMissing.details?.reason, 'bun-missing')
  assert.equal(translatedMissing.recoveryOverride, missing.recoveryOverride)

  assert.ok(tooOld instanceof StudyError)
  assert.equal(tooOld.code, 'NODE_SCRIPT_SOURCE_REFUSED')
  assert.equal(tooOld.details?.reason, 'bun-too-old')
  assert.match(tooOld.message, /1\.5\.0/)
  assert.equal(tooOld.details?.sideEffects, 'none')

  assert.ok(unreadable instanceof StudyError)
  assert.equal(unreadable.code, 'NODE_SCRIPT_SOURCE_REFUSED')
  assert.equal(unreadable.details?.reason, 'bun-unusable')
  assert.equal(unreadable.details?.sideEffects, 'none')

  assert.deepEqual(accepted, {
    executable: '/usr/local/bin/bun',
    version: NODE_SCRIPT_BUN_MINIMUM_VERSION,
  })
})

// Value: protects=[P3] Bun script launch command passes scriptArgs verbatim after entry, names <script-bootstrap>, omits raw args from journal, and nodeServerEventDetail exposes scriptArgCount; fails_when=scriptArgs are dropped for Bun or raw values leak into node-server.started; seam=launchCommandOf + journaledLaunchOf + nodeServerEventDetail; no_claim=real Bun process execution
test('Bun script launch command appends verbatim scriptArgs and exposes scriptArgCount without leaking raw args', () => {
  // Arrange
  const launch = {
    workspace: '/repo',
    packageRoot: '/repo',
    entry: '/repo/scripts/check.ts',
    loader: {
      kind: 'bun' as const,
      executable: '/Users/learner/.bun/bin/bun',
      version: '1.5.0',
      bootstrap: '/ext/dist/bunScriptBootstrap.mjs',
    },
    node: { executable: '/usr/local/bin/node', version: '24.23.0' },
    scriptArgs: ['', '日本語', '--flag', '--preload', 'secret-token-value'],
  }

  // Act
  const command = launchCommandOf(launch)
  const journaled = journaledLaunchOf(launch)
  const eventDetail = nodeServerEventDetail('node-server.started', {
    pid: 123,
    ...journaled,
    inheritedVariables: ['PATH'],
    secretEnvironmentInherited: false,
  })

  // Assert
  assert.equal(command.program, '/Users/learner/.bun/bin/bun')
  assert.deepEqual(command.args, [
    '--no-install',
    '--preload',
    '/ext/dist/bunScriptBootstrap.mjs',
    '/repo/scripts/check.ts',
    '',
    '日本語',
    '--flag',
    '--preload',
    'secret-token-value',
  ])
  assert.deepEqual(journaled.args, [
    '--no-install',
    '--preload',
    '<script-bootstrap>',
    '<workspace>/scripts/check.ts',
  ])
  assert.equal(journaled.scriptArgCount, 5)
  assert.equal(eventDetail?.scriptArgCount, 5)
  assert.equal(
    JSON.stringify(eventDetail).includes('secret-token-value'),
    false,
  )
})

// Value: protects=[P3] confirmation dialog explicitly names "on Bun" when loader is "bun" while keeping Node/tsx copy unchanged; fails_when=Bun modal omits "on Bun" or Node modal gains it; seam=createNodeScriptRunAsker; no_claim=VS Code native dialog rendering
test('createNodeScriptRunAsker names Bun explicitly in title and detail only for loader: "bun"', async () => {
  // Arrange
  const shown: Array<{ title: string; detail: string }> = []
  const ask = createNodeScriptRunAsker(
    async (title, detail) => {
      shown.push({ title, detail })
      return 'Run once'
    },
    () => undefined,
  )

  // Act
  await ask(
    {
      runId: 'run-bun-12345678',
      entry: 'scripts/check.ts',
      packageRoot: 'examples/basic',
      loader: 'bun',
      argsPreview: ', 1 argument ["--json"]',
    },
    new AbortController().signal,
  )
  await ask(
    {
      runId: 'run-node-12345678',
      entry: 'scripts/check.mjs',
      packageRoot: '.',
      loader: 'node',
    },
    new AbortController().signal,
  )

  // Assert
  assert.equal(shown[0]?.title, 'Run scripts/check.ts once on Bun?')
  assert.match(shown[0]?.detail ?? '', /once on Bun, under the debugger/)
  assert.match(shown[0]?.detail ?? '', /, 1 argument \["--json"\]/)
  assert.equal(shown[1]?.title, 'Run scripts/check.mjs once?')
  assert.doesNotMatch(shown[1]?.detail ?? '', /on Bun/)
})

// Value: protects=[P1] format 4 Bun script replay with CLI args whose values appear in REPLAY_SCOPE_NOT_CAPTURED_TEXT or BUN_SCOPES_NOT_SAVED_LIMITATION (e.g. ["--env", "local"] or ["a"]) preserves those static sentinels verbatim across NodeScriptHistoryWriter.seal, presentScriptHistory, nodeStopSourceMatches, and ReplayDebugAdapter Recorded inspections; fails_when=argMask rewrites REPLAY_SCOPE_NOT_CAPTURED_TEXT so isPresentableServerStop returns false and seals the replay partial; seam=startNodeScriptHistory + NodeHistoryRepository + presentScriptHistory + ReplayDebugAdapter; no_claim=VS Code webview rendering
test('[P1] format 4 Bun script replay with args preserves static Bun scope sentinels and Recorded inspections end to end', async (context) => {
  // Arrange
  const storageRoot = await mkdtemp(join(tmpdir(), 'codebook-bun-replay-e2e-'))
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'codebook-bun-ws-e2e-'))
  context.after(() => removeTestFolder(storageRoot))
  context.after(() => removeTestFolder(workspaceRoot))
  const sourceText =
    'export function run(arg: string) {\n  const result = arg.length\n  return result\n}\n'
  const sourceHash = sha256(sourceText)
  await writeFile(join(workspaceRoot, 'run.ts'), sourceText)
  const repository = new NodeHistoryRepository(
    storageRoot,
    sha256(workspaceRoot),
    () => 50,
    async () => 0,
  )

  for (const args of [['--env', 'local'], ['a']]) {
    const instanceId = randomUUID()
    const runId = randomUUID()
    const studyId = `${instanceId}_${runId}`
    const begun = await startNodeScriptHistory({
      repository,
      workspace: workspaceRoot,
      run: {
        instanceId,
        runId,
        createdAtMs: Date.parse('2026-12-19T08:00:00.000Z'),
        question: 'Explain the Bun script with args.',
        packageRoot: '.',
        entry: 'run.ts',
        loader: 'bun',
        declaredStops: [{ path: 'run.ts', line: 2 }],
        sourceHashes: [{ path: 'run.ts', hash: sourceHash }],
        argCount: args.length,
      },
      args,
      hideRoots: (text) => text,
      describeCause: (error) => String(error),
    })
    assert.ok('recorder' in begun)

    // Act — record a Bun savesNoScopeValues stop carrying both sentinels and seal.
    begun.recorder.sink.stop(15, { declaredStopIndex: 0 }, 1, {
      path: 'run.ts',
      line: 2,
      sourceHash,
      frameName: 'run',
      facts: [{ path: 'result', mode: 'value', display: '42' }],
      unavailable: [],
      snapshot: {
        version: 1,
        frames: [
          {
            name: 'run',
            line: 2,
            column: 3,
            source: {
              name: 'run.ts',
              text: sourceText,
              hash: sourceHash,
              line: 2,
            },
            scopes: [
              {
                name: 'Closure',
                variables: [],
                unavailable: REPLAY_SCOPE_NOT_CAPTURED_TEXT,
              },
            ],
          },
        ],
        variables: [],
        limitations: [BUN_SCOPES_NOT_SAVED_LIMITATION],
      },
    })
    begun.recorder.sink.end(30, {
      kind: 'exited',
      exitCode: 0,
      stopsReached: [0],
      stopsNeverReached: [],
    })
    await begun.recorder.seal(undefined, 5_000)

    // Assert — sealed complete (zero SCRIPT_HISTORY_SNAPSHOT_MISSING), presented cleanly, and ReplayDebugAdapter serves Recorded inspections.
    const summary = await repository.scriptHistories.summarize(studyId)
    assert.ok(summary)
    assert.equal(summary.status, 'complete')
    assert.equal(summary.captureComplete, true)
    assert.deepEqual(summary.captureMissing, [])

    const opened = await repository.scriptHistories.read(studyId)
    assert.equal(opened.seal?.capture, 'complete')
    assert.deepEqual(opened.seal?.reasons, [])
    const presentation = presentScriptHistory(opened, summary)
    assert.equal(presentation.shownModel.libraryLine, undefined)
    const adaptedStop = presentation.history.entries.find(
      (entry) => entry.type === 'stop',
    )
    assert.ok(adaptedStop && adaptedStop.type === 'stop')
    assert.equal(
      adaptedStop.debuggerSnapshot.frames[0]?.scopes[0]?.unavailable,
      REPLAY_SCOPE_NOT_CAPTURED_TEXT,
    )
    assert.deepEqual(adaptedStop.debuggerSnapshot.limitations, [
      BUN_SCOPES_NOT_SAVED_LIMITATION,
    ])
    assert.equal(nodeStopSourceMatches(adaptedStop), true)

    const messages: (DebugProtocol.Response | DebugProtocol.Event)[] = []
    const adapter = new ReplayDebugAdapter((message) => messages.push(message))
    let seq = 0
    const request = (command: string, arguments_?: unknown) => {
      const requestSeq = ++seq
      adapter.handleMessage({
        seq: requestSeq,
        type: 'request',
        command,
        arguments: arguments_,
      })
      const response = messages.find(
        (message) =>
          'request_seq' in message && message.request_seq === requestSeq,
      )
      assert.ok(response && 'request_seq' in response)
      return response
    }
    adapter.select(
      adaptedStop.debuggerSnapshot,
      'Recorded script stop',
      undefined,
      adaptedStop.facts.map((fact) => ({
        path: fact.path,
        mode: fact.mode,
        display: fact.display,
      })),
    )
    request('configurationDone')
    const topFrame = request('stackTrace', { threadId: 1 }).body.stackFrames[0]
    const recordedScope = request('scopes', {
      frameId: topFrame.id,
    }).body.scopes.find(
      (scope: DebugProtocol.Scope) => scope.name === 'Recorded inspections',
    )
    assert.ok(recordedScope)
    const vars = request('variables', {
      variablesReference: recordedScope.variablesReference,
    }).body.variables
    assert.deepEqual(vars, [
      {
        name: 'result',
        value: '42',
        type: undefined,
        variablesReference: 0,
      },
    ])
  }
})

// Value: protects=[P1]/[P3] bunScriptHold expressions reject prototype-polluted / non-null-prototype hold objects, matchPromotedGateDeclaredStop treats NaN column as ambiguous, and bootstrapMaskForms expands symlinked, relative, and lowercase percent-encoded forms; fails_when=prototype pollution spoofs hold or NaN column mismatches or relative/lowercase bootstrap paths leak; seam=unit contracts; no_claim=Bun runtime
test('[P1] hold expressions reject prototype pollution, NaN frame column fails closed, and bootstrapMaskForms covers symlink/relative/lowercase forms', () => {
  // Arrange
  const token = 'a'.repeat(32)
  const key = bunScriptHoldGlobalName(token)

  // Act / Assert — prototype-polluted and non-null-prototype hold objects are rejected by both expressions.
  const pollutedReached = runInNewContext(
    `(() => { Object.prototype[${JSON.stringify(key)}] = { reached: true }; return (${bunScriptHoldReachedExpression(token)}); })()`,
    {},
  )
  assert.equal(pollutedReached, false)

  const plainObjectHoldRelease = runInNewContext(
    `(() => { globalThis[${JSON.stringify(key)}] = { reached: true, release: () => true }; return (${bunScriptHoldReleaseExpression(token, '/repo')}); })()`,
    { process: { cwd: () => '/repo' } },
  )
  assert.equal(plainObjectHoldRelease, false)

  const nullProtoHoldRelease = runInNewContext(
    `(() => { const h = Object.create(null); h.reached = true; h.release = () => true; globalThis[${JSON.stringify(key)}] = Object.freeze(h); return (${bunScriptHoldReleaseExpression(token, '/repo')}); })()`,
    { process: { cwd: () => '/repo' } },
  )
  assert.equal(nullProtoHoldRelease, true)

  // NaN column fails closed as ambiguous instead of falling through as 'none'.
  const nanPromotion = matchPromotedGateDeclaredStop(
    { source: { path: '/repo/src/a.ts' }, line: 5, column: Number.NaN },
    [{ declaredStopIndex: 0, file: '/repo/src/a.ts', line: 5, column: 3 }],
  )
  assert.deepEqual(nanPromotion, { kind: 'ambiguous' })

  // bootstrapMaskForms includes raw, macOS /private alias, uppercase+lowercase percent escapes, relative paths, and root-hidden (~/) variants.
  const nonAsciiPath = '/var/folders/村上/ext/dist/bunScriptBootstrap.mjs'
  const homeBootstrapPath =
    '/Users/alice/.vscode/extensions/codebook/dist/bunScriptBootstrap.mjs'
  const forms = bootstrapMaskForms(
    nonAsciiPath,
    '/var/folders/workspace',
    '/var/folders/workspace/pkg',
  )
  assert.ok(forms.includes(nonAsciiPath))
  assert.ok(
    forms.includes('/private/var/folders/村上/ext/dist/bunScriptBootstrap.mjs'),
  )
  assert.ok(forms.includes(pathToFileURL(nonAsciiPath).href))
  assert.ok(
    forms.includes(
      'file:///var/folders/%e6%9d%91%e4%b8%8a/ext/dist/bunScriptBootstrap.mjs',
    ),
    'must include full lowercase percent-encoded file:// form',
  )
  assert.ok(
    forms.includes('../../村上/ext/dist/bunScriptBootstrap.mjs'),
    'must include packageRoot-relative form',
  )
  const rootHiddenForms = bootstrapMaskForms(
    homeBootstrapPath,
    '/Users/alice/repo',
    undefined,
    (text) => text.replaceAll('/Users/alice', '~'),
  )
  assert.ok(
    rootHiddenForms.includes(
      '~/.vscode/extensions/codebook/dist/bunScriptBootstrap.mjs',
    ),
    'must include root-hidden ~/ bootstrap form',
  )
  assert.equal(rootHiddenForms.includes('~'), false)
})
