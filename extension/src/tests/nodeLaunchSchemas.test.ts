import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { apiServerDeclarationSchema } from '../apiServerDeclarationSchema'
import {
  nodeScriptConfigSchema,
  publicNodeScriptConfigurationHash,
  sanitizeNodeScriptConfigurationForManifest,
} from '../nodeScriptConfigSchemas'
import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { resolveNodeServerLaunch } from '../utils/resolveNodeServerLaunch'

import { removeTestFolder } from './utils/removeTestFolder'

const BOOK = {
  bookId: 'launch-schema-book',
  revision: 1,
  nodeId: 'entry-node',
  anchorIndex: 0,
} as const

const STOP = {
  path: 'scripts/run.mts',
  hash: 'a'.repeat(64),
  line: 3,
  column: 1,
} as const

const INSPECTIONS = [{ path: 'result', mode: 'value', required: true }] as const

const SCRIPT_BASE = {
  version: 1,
  adapter: 'node-script',
  book: BOOK,
  source: STOP,
  inspections: INSPECTIONS,
} as const

const SERVER_BASE = {
  version: 1,
  adapter: 'node-server',
  book: BOOK,
  port: 4100,
  request: { method: 'GET', path: '/health' },
  source: STOP,
  inspections: INSPECTIONS,
} as const

test('node-script accepts explicit loader node on .ts, .mts, and .cts while keeping omitted loader default at tsx', () => {
  // Arrange
  const tsEntries = ['scripts/run.ts', 'scripts/run.mts', 'scripts/run.cts']

  // Act
  const explicitNode = tsEntries.map((entry) =>
    nodeScriptConfigSchema.parse({ ...SCRIPT_BASE, entry, loader: 'node' }),
  )
  const omittedLoader = tsEntries.map((entry) =>
    nodeScriptConfigSchema.parse({ ...SCRIPT_BASE, entry }),
  )
  const jsOmitted = nodeScriptConfigSchema.parse({
    ...SCRIPT_BASE,
    entry: 'scripts/run.mjs',
  })

  // Assert
  assert.deepEqual(
    explicitNode.map((parsed) => parsed.loader),
    ['node', 'node', 'node'],
  )
  assert.deepEqual(
    omittedLoader.map((parsed) => parsed.loader),
    ['tsx', 'tsx', 'tsx'],
  )
  assert.equal(jsOmitted.loader, 'node')
})

test('node-server and apiServer continue refusing loader node on .ts, .mts, and .cts entries', () => {
  // Arrange
  const tsEntries = ['src/server.ts', 'src/server.mts', 'src/server.cts']

  // Act
  const serverResults = tsEntries.map((entry) =>
    nodeServerConfigSchema.safeParse({ ...SERVER_BASE, entry, loader: 'node' }),
  )
  const apiServerResults = tsEntries.map((entry) =>
    apiServerDeclarationSchema.safeParse({
      packageRoot: 'apps/api',
      entry,
      loader: 'node',
      port: 4100,
    }),
  )
  const serverBunResult = nodeServerConfigSchema.safeParse({
    ...SERVER_BASE,
    entry: 'src/server.ts',
    loader: 'bun',
  })

  // Assert
  assert.deepEqual(
    serverResults.map((result) => result.success),
    [false, false, false],
  )
  assert.deepEqual(
    apiServerResults.map((result) => result.success),
    [false, false, false],
  )
  assert.equal(serverBunResult.success, true)
})

test('node-script accepts loader bun (refusing library + bun) and validates args count, per-arg length, total UTF-8 byte cap, and control characters', () => {
  // Arrange
  const base = { ...SCRIPT_BASE, entry: 'scripts/check.mts', loader: 'node' }
  const max32Args = Array.from({ length: 32 }, (_, index) => `flag-${index}`)
  const over32Args = Array.from({ length: 33 }, (_, index) => `flag-${index}`)
  const max1024Arg = 'a'.repeat(1_024)
  const over1024Arg = 'a'.repeat(1_025)
  // 8 arguments of 1,024 ASCII bytes = 8,192 bytes (allowed); adding 1 byte crosses 8,192 (refused).
  const exact8192Bytes = Array.from({ length: 8 }, () => 'b'.repeat(1_024))
  const over8192Bytes = [...exact8192Bytes, 'c']
  // Multi-byte UTF-8 characters (3 bytes each) exceeding 8,192 UTF-8 bytes even though total JS length < 8,192.
  const multiByteOverCap = Array.from({ length: 10 }, () => 'あ'.repeat(300))
  const controlCharCases = [
    'has\u0000nul',
    'has\rcr',
    'has\nlf',
    'has\ttab',
    'has\u001besc',
    'has\u007fdel',
  ]

  // Act / Assert
  assert.equal(
    nodeScriptConfigSchema.safeParse({ ...base, loader: 'bun' }).success,
    true,
  )
  assert.equal(
    nodeScriptConfigSchema.safeParse({
      ...base,
      loader: 'bun',
      library: { packageRoot: 'packages/lib' },
    }).success,
    false,
  )
  assert.equal(
    nodeScriptConfigSchema.safeParse({ ...base, args: max32Args }).success,
    true,
  )
  assert.equal(
    nodeScriptConfigSchema.safeParse({ ...base, args: over32Args }).success,
    false,
  )
  assert.equal(
    nodeScriptConfigSchema.safeParse({ ...base, args: [max1024Arg] }).success,
    true,
  )
  assert.equal(
    nodeScriptConfigSchema.safeParse({ ...base, args: [over1024Arg] }).success,
    false,
  )
  assert.equal(
    nodeScriptConfigSchema.safeParse({ ...base, args: exact8192Bytes }).success,
    true,
  )
  assert.equal(
    nodeScriptConfigSchema.safeParse({ ...base, args: over8192Bytes }).success,
    false,
  )
  assert.equal(
    nodeScriptConfigSchema.safeParse({ ...base, args: multiByteOverCap })
      .success,
    false,
  )
  for (const badArg of controlCharCases)
    assert.equal(
      nodeScriptConfigSchema.safeParse({ ...base, args: [badArg] }).success,
      false,
      `expected control char arg to be refused: ${JSON.stringify(badArg)}`,
    )
  assert.equal(
    nodeScriptConfigSchema.safeParse({
      ...base,
      args: ['--inspect', '--preload', 'evil.js', '', 'a b', '-r', '--'],
    }).success,
    true,
  )
})

test('resolveNodeServerLaunch resolves .ts, .mts, and .cts with loader node without requiring node_modules/tsx', async (t) => {
  // Arrange
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-native-ts-launch-')),
  )
  t.after(() => removeTestFolder(workspace))
  await mkdir(join(workspace, 'scripts'), { recursive: true })
  for (const file of ['a.ts', 'b.mts', 'c.cts'])
    await writeFile(
      join(workspace, 'scripts', file),
      'export const n: number = 1\n',
    )

  // Act
  const launches = await Promise.all(
    ['scripts/a.ts', 'scripts/b.mts', 'scripts/c.cts'].map((entry) =>
      resolveNodeServerLaunch(workspace, {
        packageRoot: '.',
        entry,
        loader: 'node',
      }),
    ),
  )

  // Assert
  for (const launch of launches)
    assert.deepEqual(launch.loader, { kind: 'node' })
})

test('publicNodeScriptConfigurationHash excludes raw args values and sanitizeNodeScriptConfigurationForManifest keeps argCount only', () => {
  // Arrange
  const noArgs = nodeScriptConfigSchema.parse({
    ...SCRIPT_BASE,
    entry: 'scripts/run.mts',
    loader: 'node',
  })
  const emptyArgs = nodeScriptConfigSchema.parse({
    ...SCRIPT_BASE,
    entry: 'scripts/run.mts',
    loader: 'node',
    args: [],
  })
  const argsAlpha = nodeScriptConfigSchema.parse({
    ...SCRIPT_BASE,
    entry: 'scripts/run.mts',
    loader: 'node',
    args: ['--token', 'alpha-value-111'],
  })
  const argsBeta = nodeScriptConfigSchema.parse({
    ...SCRIPT_BASE,
    entry: 'scripts/run.mts',
    loader: 'node',
    args: ['--token', 'beta-value-222'],
  })
  const argsOne = nodeScriptConfigSchema.parse({
    ...SCRIPT_BASE,
    entry: 'scripts/run.mts',
    loader: 'node',
    args: ['--fast'],
  })

  // Act
  const hashNoArgs = publicNodeScriptConfigurationHash(noArgs)
  const hashEmptyArgs = publicNodeScriptConfigurationHash(emptyArgs)
  const hashAlpha = publicNodeScriptConfigurationHash(argsAlpha)
  const hashBeta = publicNodeScriptConfigurationHash(argsBeta)
  const hashOne = publicNodeScriptConfigurationHash(argsOne)
  const manifestAlpha = sanitizeNodeScriptConfigurationForManifest(argsAlpha)
  const manifestNoArgs = sanitizeNodeScriptConfigurationForManifest(noArgs)

  // Assert
  assert.equal(hashNoArgs, sha256(JSON.stringify(noArgs)))
  assert.equal(hashEmptyArgs, hashNoArgs)
  assert.equal(hashAlpha, hashBeta)
  assert.notEqual(hashAlpha, hashOne)
  assert.notEqual(hashAlpha, hashNoArgs)
  assert.notEqual(hashAlpha, sha256(JSON.stringify(argsAlpha)))
  assert.equal(manifestAlpha.argCount, 2)
  assert.equal('args' in manifestAlpha, false)
  assert.equal(JSON.stringify(manifestAlpha).includes('alpha-value-111'), false)
  assert.equal('argCount' in manifestNoArgs, false)
})
