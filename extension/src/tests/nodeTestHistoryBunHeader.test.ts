import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'

import { z } from 'zod'

import { NODE_TEST_HISTORY_DIRECTORY } from '../constants'
import { nodeTestConfigSchema } from '../nodeTestConfigSchemas'
import { nodeTestHistoryHeaderSchema } from '../nodeTestHistorySchemas'
import { NodeHistoryStore, NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { nodeTestStorageDescriptor } from '../nodeTestStorageDescriptor'
import { sha256 } from '../runtimeSupport/utils/sha256'

import {
  bunTestHistoryHeader,
  saveBunTestHistory,
} from './utils/bunTestHistoryFixture'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'

before(async () => {
  await realProcessStart(process.pid)
})

const WORKSPACE_KEY = sha256('node-test-history-bun-header-workspace')

/**
 * The node-test history header rule of Codebook 0.2.151 (762b8569), the last release before `bun-test`: `version` 1 or 2 only, and a configuration whose `adapter` is `vitest-node` alone. Built from today's shapes with those two fields as that release had them, so every other field follows the product.
 * @example versionTwoEraHeaderSchema.safeParse(bunTestHeader).success // => false
 */
const versionTwoEraHeaderSchema = z
  .strictObject({
    ...nodeTestHistoryHeaderSchema.shape,
    version: z.union([z.literal(1), z.literal(2)]),
    configuration: z.strictObject({
      ...nodeTestConfigSchema.shape,
      adapter: z.literal('vitest-node'),
    }),
  })
  .refine(
    (value) => value.studyId === `${value.instanceId}_${value.runId}`,
    'Node history identity differs from its run.',
  )

/**
 * Reads every file of a history folder as name and base64 bytes so two reads can be compared byte for byte.
 * @param folder - Absolute folder path.
 * @returns Bytes by file name.
 * @example await folderBytes('/tmp/x/history') // => { 'events.jsonl': '…', 'header.json': '…', 'sealed.json': '…' }
 */
async function folderBytes(folder: string): Promise<Record<string, string>> {
  // The writer record (`writer.json`) leaves after the seal stands, at a moment nobody awaits, so it is not part of the history's bytes.
  const names = (await readdir(folder))
    .filter((name) => name !== 'writer.json')
    .sort()
  return Object.fromEntries(
    await Promise.all(
      names.map(
        async (name) =>
          [
            name,
            (await readFile(join(folder, name))).toString('base64'),
          ] as const,
      ),
    ),
  )
}

/**
 * Reads the `version` a history's stored header holds.
 * @param directory - The learning directory.
 * @param studyId - The history's study id.
 * @returns The header's `version`.
 * @example await storedHeaderVersion(directory, header.studyId) // => 3
 */
async function storedHeaderVersion(
  directory: string,
  studyId: string,
): Promise<unknown> {
  const header: { version: unknown } = JSON.parse(
    await readFile(
      join(directory, NODE_TEST_HISTORY_DIRECTORY, studyId, 'header.json'),
      'utf8',
    ),
  )
  return header.version
}

// protects=a Bun test run's replay header is written at version 3, a version Codebook 0.2.151 and older do not know, while a Vitest run keeps the version 2 they read; fails_when=a Bun test run is written at version 2 (or 1), or a Vitest run moves to 3; no_claim=what an older Codebook does with the folder (the store test below)
test('a Bun test run’s history is written with header version 3 and a Vitest run’s with header version 2', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-header-'))
  context.after(() => removeTestFolder(directory))
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const inputs = {
    bunTest: bunTestHistoryHeader(WORKSPACE_KEY),
    vitest: nodeTestHistoryHeader(WORKSPACE_KEY),
  }

  // Act
  const versions: Record<string, unknown> = {}
  for (const [name, input] of Object.entries(inputs)) {
    const writer = await store.start(input)
    await writer.abandon()
    versions[name] = await storedHeaderVersion(directory, input.studyId)
  }

  // Assert
  assert.deepEqual(versions, { bunTest: 3, vitest: 2 })
})

// protects=the header schema reads version 3 only for a Bun test run and versions 1 and 2 only for a Vitest run, so a header never claims another runner's version; fails_when=a Bun test header parses at 1, 2 or a future 4, a Vitest header parses at 3, or a Bun test header at 3 or a Vitest header at 1 or 2 is refused; no_claim=the rest of the header
test('the header schema reads version 3 only for a Bun test run and versions 1 and 2 only for a Vitest run', () => {
  // Arrange
  const cases = [
    { runner: 'bun-test', version: 3, accepted: true },
    { runner: 'bun-test', version: 2, accepted: false },
    { runner: 'bun-test', version: 1, accepted: false },
    { runner: 'bun-test', version: 4, accepted: false },
    { runner: 'vitest-node', version: 3, accepted: false },
    { runner: 'vitest-node', version: 2, accepted: true },
    { runner: 'vitest-node', version: 1, accepted: true },
  ] as const

  // Act
  const results = cases.map(
    ({ runner, version }) =>
      nodeTestHistoryHeaderSchema.safeParse({
        ...(runner === 'bun-test'
          ? bunTestHistoryHeader(WORKSPACE_KEY)
          : nodeTestHistoryHeader(WORKSPACE_KEY)),
        version,
      }).success,
  )

  // Assert
  assert.deepEqual(results, [true, false, false, false, false, true, true])
})

// protects=Codebook 0.2.151's header rule refuses the header this build writes for a Bun test run by its unknown version, not only by its runner, while it still reads the header this build writes for a Vitest run; and this build reads the Bun test header; fails_when=the Bun test header is stamped at a version 0.2.151 knows (its refusal is then the adapter's alone), this build's schema refuses it, or the Vitest header leaves the versions 0.2.151 reads; no_claim=the rest of 0.2.151's header schema, built here from today's shapes (only version and adapter are as that release had them)
test('Codebook 0.2.151’s header rule refuses a Bun test header by its version and still reads a Vitest header, and this build reads both', () => {
  // Arrange
  const bunTestHeader = nodeTestStorageDescriptor.stampHeader(
    bunTestHistoryHeader(WORKSPACE_KEY),
  )
  const vitestHeader = nodeTestStorageDescriptor.stampHeader(
    nodeTestHistoryHeader(WORKSPACE_KEY),
  )

  // Act
  const olderOnBunTest = versionTwoEraHeaderSchema.safeParse(bunTestHeader)
  const olderOnVitest = versionTwoEraHeaderSchema.safeParse(vitestHeader)
  const currentOnBunTest = nodeTestHistoryHeaderSchema.safeParse(bunTestHeader)
  const currentOnVitest = nodeTestHistoryHeaderSchema.safeParse(vitestHeader)

  // Assert
  assert.deepEqual(
    olderOnBunTest.error?.issues.map((issue) => issue.path),
    [['version'], ['configuration', 'adapter']],
  )
  assert.equal(olderOnVitest.success, true)
  assert.equal(currentOnBunTest.success, true)
  assert.equal(currentOnVitest.success, true)
})

// protects=what an older Codebook's store does with a Bun test replay, which grounds "an older Codebook skips the header and keeps the files on disk": the store reads a history only through its header (listedHeader returns nothing for a header that does not parse), so Codebook 0.2.151 lists no Bun test history, counts none toward the saved-study limit, and writes, moves or removes none of its files (the only folder its list or count removes is one whose seal records no entry, which a run with a stop never has); fails_when=the Bun test history is stored at another header version than 3, this build does not list it, the older store lists or counts it, or any of its files changes; no_claim=the 0.2.151 binary itself (its store is today's, unchanged since 762b8569, with 0.2.151's header rule) and the answer that build gives an agent that reads the history's resource by id (its store read fails at the header)
test('an older Codebook lists no Bun test replay that this build lists, counts none toward the saved-study limit and leaves its files byte for byte', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-bun-header-older-'))
  context.after(() => removeTestFolder(directory))
  const header = await saveBunTestHistory(
    new NodeTestHistoryStore(directory, WORKSPACE_KEY),
  )
  const folder = join(directory, NODE_TEST_HISTORY_DIRECTORY, header.studyId)
  const bytesBefore = await folderBytes(folder)
  const thisCodebook = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const olderCodebook = new NodeHistoryStore(
    {
      ...nodeTestStorageDescriptor,
      parseHeader: (value) => versionTwoEraHeaderSchema.parse(value),
    },
    directory,
    WORKSPACE_KEY,
  )

  // Act
  const listedHere = await thisCodebook.list()
  const listedByOlder = await olderCodebook.list()
  const countedByOlder = await olderCodebook.countListedHistories(64)

  // Assert
  assert.equal(await storedHeaderVersion(directory, header.studyId), 3)
  assert.equal(listedHere.length, 1)
  assert.deepEqual(listedByOlder, [])
  assert.equal(countedByOlder, 0)
  assert.deepEqual(Object.keys(bytesBefore), [
    'events.jsonl',
    'header.json',
    'sealed.json',
  ])
  assert.deepEqual(await folderBytes(folder), bytesBefore)
})
