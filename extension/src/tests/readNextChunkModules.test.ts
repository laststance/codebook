import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { createNextPagesDiscoveryCache } from '../utils/createNextPagesDiscoveryCache'
import { readNextChunkModules } from '../utils/readNextChunkModules'
import { rootNextPackage } from '../utils/resolveNextPackage'
import { spendNextPagesDiscovery } from '../utils/spendNextPagesDiscovery'

import { removeTestFolder } from './utils/removeTestFolder'

/** Writes the chunks of a made-up page, each with some modules of one length, and gives the reader of them. */
async function pageWith(
  context: TestContext,
  chunks: Readonly<Record<string, { modules: number; chars: number }>>,
  keptLimitChars?: number,
) {
  const packageRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-next-chunk-')),
  )
  context.after(() => removeTestFolder(packageRoot))
  await mkdir(join(packageRoot, '.next/static'), { recursive: true })
  for (const [name, { modules, chars }] of Object.entries(chunks))
    await writeFile(
      join(packageRoot, '.next/static', name),
      Array.from(
        { length: modules },
        () => `eval(${JSON.stringify('x'.repeat(chars))});`,
      ).join('\n'),
    )
  const cache = createNextPagesDiscoveryCache(keptLimitChars)
  return {
    cache,
    read: (name: string, signal?: AbortSignal) =>
      spendNextPagesDiscovery(
        cache,
        { ...rootNextPackage(packageRoot), buildFolder: '.next' },
        signal,
        (step) => readNextChunkModules(step, cache, `static/${name}`),
      ),
  }
}

// Value: protects=the editor's memory while a page with several large scripts is explained; fails_when=every script that was looked at stays decoded for the whole run
test('the decoded modules of a page are kept up to a bound, the latest first', async (context) => {
  // Arrange
  const { cache, read } = await pageWith(
    context,
    {
      'a.js': { modules: 2, chars: 40 },
      'b.js': { modules: 1, chars: 60 },
      'c.js': { modules: 3, chars: 100 },
    },
    150,
  )

  // Act
  await read('a.js')
  const [afterFirst] = [[...cache.chunks.keys()]]
  await read('b.js')
  const afterBoth = [...cache.chunks.keys()]
  const large = await read('c.js')

  // Assert
  assert.deepEqual(afterFirst, ['static/a.js'])
  assert.deepEqual(afterBoth, ['static/a.js', 'static/b.js'])
  // One that is larger than the bound is answered and not kept.
  assert.equal(large?.moduleTexts.length, 3)
  assert.deepEqual([...cache.chunks.keys()], [])
})

// Value: protects=a stop that lies in the chunk of the one before is found without another read; fails_when=nothing is kept, and the run's reading budget is spent twice
test('a chunk that is kept is read once', async (context) => {
  // Arrange
  const { cache, read } = await pageWith(context, {
    'a.js': { modules: 2, chars: 40 },
  })

  // Act
  await read('a.js')
  const { readBytes } = cache
  await read('a.js')

  // Assert
  assert.equal(cache.readBytes, readBytes)
})

// Value: protects=Cancel ends a run at once while a large script is decoded; fails_when=the whole script is decoded first
test('a run that is cancelled while a chunk is decoded stops there', async (context) => {
  // Arrange
  const { cache, read } = await pageWith(context, {
    'a.js': { modules: 6, chars: 3_000_000 },
  })
  const cancelled = new AbortController()

  // Act
  const reading = read('a.js', cancelled.signal)
  const refused = assert.rejects(reading, /cancelled by the learner/)
  // The text is read, and its modules are being decoded.
  while (cache.readBytes === 0) await new Promise(setImmediate)
  cancelled.abort(new Error('cancelled by the learner'))

  // Assert
  await refused
  assert.equal(cache.chunks.size, 0)
})
