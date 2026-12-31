import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

import { readTurbopackChunk } from '../utils/readTurbopackChunk'

import {
  createLinkIfAllowed,
  LINK_NOT_ALLOWED,
} from './utils/createLinkIfAllowed'
import { removeTestFolder } from './utils/removeTestFolder'

/** Writes a chunk that names its map, and the map, into the build folder of a made-up shop. */
async function shopWithChunk(
  context: TestContext,
  { chunkName = 'shop._.js', mapComment = 'shop._.js.map' } = {},
) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-turbopack-chunk-')),
  )
  context.after(() => removeTestFolder(root))
  const buildFolder = join(root, 'shop', '.next', 'dev')
  const chunks = join(buildFolder, 'static', 'chunks')
  await mkdir(chunks, { recursive: true })
  const scriptText = `run()\n\n//# sourceMappingURL=${mapComment}`
  await writeFile(join(chunks, chunkName), scriptText)
  await writeFile(join(chunks, `${chunkName}.map`), '{"version":3}')
  return { root, buildFolder, chunks, scriptText }
}

/** Says what was read: the map's text, or why nothing was. */
const answerOf = (
  files: Awaited<ReturnType<typeof readTurbopackChunk>>,
): string => (files.kind === 'files' ? files.mapText : files.reason)

// Value: protects=the map of a script is found from the address that the page and the server give it, decoded once; fails_when=a base path, a bracket, `%23` or `%25` in a name leads to no file or to another one; no_claim=what the map says
test("a script's map is found from the page's address and from the server's", async (context) => {
  // Arrange
  const plain = await shopWithChunk(context)
  const signs = await shopWithChunk(context, {
    chunkName: '[root] #1 50%23._.js',
    mapComment: '%5Broot%5D%20%231%2050%2523._.js.map',
  })
  const page = 'http://localhost:3000'
  const signsUrl = '%5Broot%5D%20%231%2050%2523._.js'
  const pauses = [
    [plain, `${page}/_next/static/chunks/shop._.js`],
    [plain, `${page}/docs/_next/static/chunks/shop._.js?dpl=4711`],
    [plain, pathToFileURL(join(plain.chunks, 'shop._.js')).href],
    [signs, `${page}/_next/static/chunks/${signsUrl}`],
    [signs, pathToFileURL(join(signs.chunks, '[root] #1 50%23._.js')).href],
  ] as const
  // Act
  const answers = await Promise.all(
    pauses.map(async ([shop, scriptUrl]) =>
      answerOf(await readTurbopackChunk({ ...shop, scriptUrl })),
    ),
  )
  // Assert
  assert.deepEqual(answers, [
    '{"version":3}',
    '{"version":3}',
    '{"version":3}',
    '{"version":3}',
    '{"version":3}',
  ])
})

// Value: protects=no address leads the reader out of the build folder, and a script that is no chunk of the build is named as what it is; fails_when=an encoded step up, a file beside the folder or React's stand-in is read and believed; no_claim=who sent the address
test('an address that leads to no file of the build is refused with its reason', async (context) => {
  // Arrange
  const shop = await shopWithChunk(context)
  const secret = join(shop.root, 'secret.js')
  await writeFile(secret, shop.scriptText)
  const page = 'http://localhost:3000/_next'
  const inServer = pathToFileURL(join(shop.chunks, 'shop._.js')).href
  const scriptUrls = [
    `${page}/..%2f..%2f..%2fsecret.js`,
    `${page}/%2e%2e%5csecret.js`,
    `${page}/static/%E0%A4%A.js`,
    'http://localhost:3000/shop._.js',
    '',
    pathToFileURL(secret).href,
    `about://React/Server/${inServer}?3`,
    `${inServer}?id=%5Bproject%5D%2Fapp%2Fpage.tsx+%5Bapp-rsc%5D+%28ecmascript%29`,
    `${page}/static/chunks/gone._.js`,
  ]
  // Act
  const answers = await Promise.all(
    scriptUrls.map(async (scriptUrl) =>
      answerOf(await readTurbopackChunk({ ...shop, scriptUrl })),
    ),
  )
  // Assert
  assert.deepEqual(answers, [
    'address-unknown',
    'address-unknown',
    'address-unknown',
    'address-unknown',
    'address-unknown',
    'outside-build-folder',
    'react-stand-in',
    'hot-update',
    'files-unreadable',
  ])
})

// Value: protects=the build folder's files are read through no link; fails_when=a map that is a link to a file elsewhere is read; no_claim=a build folder that is itself reached through a link, which is allowed
test('a map that is a link out of the build folder is not read', async (context) => {
  // Arrange
  const shop = await shopWithChunk(context, { mapComment: 'linked.js.map' })
  const elsewhere = join(shop.root, 'elsewhere.map')
  await writeFile(elsewhere, '{"version":3}')
  if (
    !(await createLinkIfAllowed(elsewhere, join(shop.chunks, 'linked.js.map')))
  )
    return context.skip(LINK_NOT_ALLOWED)
  const linkedFolder = join(shop.root, 'linked-build')
  await createLinkIfAllowed(shop.buildFolder, linkedFolder)
  const scriptUrl = 'http://localhost:3000/_next/static/chunks/shop._.js'
  await writeFile(
    join(shop.chunks, 'plain._.js'),
    'run()\n//# sourceMappingURL=shop._.js.map',
  )
  // Act
  const answers = [
    answerOf(await readTurbopackChunk({ ...shop, scriptUrl })),
    answerOf(
      await readTurbopackChunk({
        buildFolder: linkedFolder,
        scriptText: 'run()\n//# sourceMappingURL=shop._.js.map',
        scriptUrl: 'http://localhost:3000/_next/static/chunks/plain._.js',
      }),
    ),
  ]
  // Assert
  assert.deepEqual(answers, ['files-unreadable', '{"version":3}'])
})

// Value: protects=only a map that a script names, as a file beside it, is taken; fails_when=a map elsewhere, or none, is guessed; no_claim=maps written into the script, which come with a module sent alone
test('a script that names no map beside it has none', async (context) => {
  // Arrange
  const comments = [
    '../shop._.js.map',
    '..%2Fshop._.js.map',
    'data:application/json;base64,e30=',
  ]
  // Act
  const answers = await Promise.all(
    comments.map(async (mapComment) => {
      const shop = await shopWithChunk(context, { mapComment })
      return answerOf(
        await readTurbopackChunk({
          ...shop,
          scriptUrl: 'http://localhost:3000/_next/static/chunks/shop._.js',
        }),
      )
    }),
  )
  // Assert
  assert.deepEqual(answers, ['map-not-named', 'map-not-named', 'map-not-named'])
})

// Value: protects=chunk and map are believed only when both stood unchanged beside the text that ran; fails_when=a rebuild replaces one of them during the read, or did so before, and the pause is still counted; no_claim=a map that was newer from the start, which the words of the statement tell
test('a chunk or a map that is built anew is refused', async (context) => {
  // Arrange
  const shop = await shopWithChunk(context)
  const scriptUrl = 'http://localhost:3000/_next/static/chunks/shop._.js'
  /** Answers one of the two reads of a file with another text. */
  const replacing = (extension: string, replacedRead: number) => {
    let reads = 0
    return (_root: string, path: string): Promise<string> => {
      const isReplaced = path.endsWith(extension) && ++reads === replacedRead
      const text = path.endsWith('.map') ? '{"version":3}' : shop.scriptText
      return Promise.resolve(isReplaced ? `${text} ` : text)
    }
  }
  // Act
  const answers = [
    answerOf(
      await readTurbopackChunk({
        ...shop,
        scriptUrl,
        scriptText: `ran()\n//# sourceMappingURL=shop._.js.map`,
      }),
    ),
    answerOf(
      await readTurbopackChunk(
        { ...shop, scriptUrl },
        undefined,
        replacing('._.js', 2),
      ),
    ),
    answerOf(
      await readTurbopackChunk(
        { ...shop, scriptUrl },
        undefined,
        replacing('._.js', 1),
      ),
    ),
    answerOf(
      await readTurbopackChunk(
        { ...shop, scriptUrl },
        undefined,
        replacing('.map', 2),
      ),
    ),
  ]
  // Assert
  assert.deepEqual(answers, [
    'chunk-replaced',
    'chunk-replaced',
    'chunk-replaced',
    'chunk-replaced',
  ])
})

// Value: protects=a run that ends does not wait for the files; fails_when=the end of the run reads as a file that cannot be read; no_claim=how fast the read ends
test('the end of the run ends the read', async (context) => {
  // Arrange
  const shop = await shopWithChunk(context)
  const signal = AbortSignal.abort(new Error('The run ended'))
  // Act
  const read = readTurbopackChunk(
    {
      ...shop,
      scriptUrl: 'http://localhost:3000/_next/static/chunks/shop._.js',
    },
    signal,
  )
  // Assert
  await assert.rejects(read, /The run ended/)
})
