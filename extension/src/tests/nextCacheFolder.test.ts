import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { startStandInNext } from './utils/startStandInNext'

/** What the stand-in for Next does besides making the folder. */
const SERVER_WORK = {
  listens: `require('node:http').createServer().listen(port, '127.0.0.1', () => console.log('Local: http://localhost:' + port))`,
  fails: `console.log('The configuration cannot be read.'); process.exit(1)`,
  writes: `require('node:fs').writeFileSync('cache/kept.txt', 'made by the application'); console.log('written'); setInterval(() => {}, 1000)`,
  ends: `setTimeout(() => { makeFolder(); process.exit(0) }, 50)`,
}

/** Starts a stand-in for Next that makes `cache` in its working folder at its start and at its end, as Next 16 does under `CI`. @returns The server and that folder. */
async function startNext(
  context: TestContext,
  work: keyof typeof SERVER_WORK,
  prepare?: (cacheFolder: string) => Promise<void>,
) {
  const { app, project } = await startStandInNext(
    context,
    `const makeFolder = () => require('node:fs').mkdirSync('cache', { recursive: true })
makeFolder()
process.on('SIGTERM', () => { makeFolder(); process.exit(0) })
${SERVER_WORK[work]}`,
    async (folder) => prepare?.(join(folder, 'cache')),
  )
  return { app, cacheFolder: join(project, 'cache') }
}

// Value: protects=a learner's project holds no empty `cache` folder after Codebook stopped the Next server it had started; fails_when=the folder that Next makes at its start and again at its end stays; no_claim=that the real Next makes it
test('the empty cache folder that Next makes is gone after Stop', async (context) => {
  // Arrange
  const { app, cacheFolder } = await startNext(context, 'listens')
  await app.listening(new AbortController().signal)
  const wasThereDuringRun = existsSync(cacheFolder)

  // Act
  await app.close()

  // Assert
  assert.equal(wasThereDuringRun, true)
  assert.equal(existsSync(cacheFolder), false)
})

for (const [ending, work] of [
  ['failed at its start', 'fails'],
  ['ended by itself', 'ends'],
] as const)
  // Value: protects=the same for a server that is gone before the run releases it; fails_when=the folder is taken away only where Codebook ended the server; no_claim=a run whose editor was killed
  test(`the empty cache folder is gone after a Next server that ${ending}`, async (context) => {
    // Arrange
    const { app, cacheFolder } = await startNext(context, work)
    await waitUntil(() => !app.isRunning(), 'the end of the server')

    // Act
    await app.close()

    // Assert
    assert.equal(existsSync(cacheFolder), false)
  })

for (const [content, files] of [
  ['an empty', []],
  ['a filled', ['notes.txt']],
] as const)
  // Value: protects=a `cache` folder of the learner's own; fails_when=a folder that stood there before the start is taken away with the server; no_claim=what the application writes into it
  test(`${content} cache folder that was there before the start stays`, async (context) => {
    // Arrange
    const { app, cacheFolder } = await startNext(
      context,
      'listens',
      async (folder) => {
        await mkdir(folder)
        for (const name of files) await writeFile(join(folder, name), 'mine')
      },
    )
    await app.listening(new AbortController().signal)

    // Act
    await app.close()

    // Assert
    assert.deepEqual(await readdir(cacheFolder), [...files])
  })

// Value: protects=what the application itself keeps in a `cache` folder it made during the run; fails_when=a new folder is removed with its content; no_claim=none
test('a cache folder that the application filled during the run stays with its files', async (context) => {
  // Arrange
  const { app, cacheFolder } = await startNext(context, 'writes')
  await waitUntil(
    () => app.outputTail().includes('written'),
    'the file of the application',
  )

  // Act
  await app.close()

  // Assert
  assert.deepEqual(await readdir(cacheFolder), ['kept.txt'])
})
