import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { turbopackMapOfRequest } from '../utils/turbopackMapOfRequest'

import { removeTestFolder } from './utils/removeTestFolder'

/** Writes the build folder of a made-up shop with one script of the page, its map, and a map of the server's that no page asks for. */
async function builtShop(context: TestContext): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-turbopack-map-')),
  )
  context.after(() => removeTestFolder(root))
  const buildFolder = join(root, '.next/dev')
  await mkdir(join(buildFolder, 'static/chunks'), { recursive: true })
  await writeFile(join(buildFolder, 'static/chunks/[root]_1.js'), 'run()')
  await writeFile(
    join(buildFolder, 'static/chunks/[root]_1.js.map'),
    '{"version":3}',
  )
  await writeFile(join(root, 'secret.js.map'), 'not of the build')
  return buildFolder
}

// Value: protects=the page's debugger reads each script's map without the server, also below an assetPrefix; fails_when=the address is not led to its file, so the page stands with the held server
test("the map of a page's script is read from the build folder", async (context) => {
  // Arrange
  const buildFolder = await builtShop(context)

  // Act
  const maps = await Promise.all(
    [
      '/_next/static/chunks/%5Broot%5D_1.js.map',
      '/shop-static/_next/static/chunks/%5Broot%5D_1.js.map',
    ].map((path) => turbopackMapOfRequest(path, buildFolder)),
  )

  // Assert
  assert.deepEqual(maps, ['{"version":3}', '{"version":3}'])
})

// Value: protects=the first script of each page does not wait for the held server either; fails_when=the script of the map is looked for by the map's name alone; seam=Next 15.5.9 to 16.5.3 write `turbopack-<name>.js` beside `<name>.js.map`
test("the map of Turbopack's own runtime is read from the build folder", async (context) => {
  // Arrange
  const buildFolder = await builtShop(context)
  const chunks = join(buildFolder, 'static/chunks')
  await writeFile(join(chunks, 'turbopack-_2.js'), 'run()')
  await writeFile(join(chunks, '_2.js.map'), '{"version":3}')

  // Act
  const map = await turbopackMapOfRequest(
    '/_next/static/chunks/_2.js.map',
    buildFolder,
  )

  // Assert
  assert.equal(map, '{"version":3}')
})

// Value: protects=a stop is never placed by the map of the build before: a rebuild can replace the script first; fails_when=the map that stands there is given while its script is a moment old
test('a map that a rebuild is about to replace is waited for', async (context) => {
  // Arrange
  const buildFolder = await builtShop(context)
  const script = join(buildFolder, 'static/chunks/[root]_1.js')
  const minuteAgo = new Date(Date.now() - 60_000)
  await utimes(`${script}.map`, minuteAgo, minuteAgo)
  await writeFile(script, 'runAnew()')

  // Act
  const asked = turbopackMapOfRequest(
    '/_next/static/chunks/%5Broot%5D_1.js.map',
    buildFolder,
  )
  await sleep(100)
  await writeFile(`${script}.map`, '{"version":3,"names":["runAnew"]}')

  // Assert
  assert.equal(await asked, '{"version":3,"names":["runAnew"]}')
})

// Value: protects=the page goes on beside a held server when its script was built a moment ago; fails_when=a map that Turbopack has not written yet is taken for one that is not there, and the held server is asked
test('a map that comes a moment after its script is waited for', async (context) => {
  // Arrange
  const buildFolder = await builtShop(context)
  const script = join(buildFolder, 'static/chunks/_new.js')
  await writeFile(script, 'run()')

  // Act
  const asked = turbopackMapOfRequest(
    '/_next/static/chunks/_new.js.map',
    buildFolder,
  )
  await sleep(100)
  await writeFile(`${script}.map`, '{"version":3}')

  // Assert
  assert.equal(await asked, '{"version":3}')
})

// Value: protects=the page goes on beside a held server in every later run of an application, too; fails_when=age alone speaks against a map; seam=Next 16.0.11 writes a script again at its second start and leaves its map, whose content is the same
test('a map that stayed as it was is given although its script is younger', async (context) => {
  // Arrange
  const buildFolder = await builtShop(context)
  const map = join(buildFolder, 'static/chunks/[root]_1.js.map')
  const hourAgo = new Date(Date.now() - 3_600_000)
  const minuteAgo = new Date(Date.now() - 60_000)
  await utimes(map, hourAgo, hourAgo)
  await utimes(map.slice(0, -'.map'.length), minuteAgo, minuteAgo)

  // Act
  const text = await turbopackMapOfRequest(
    '/_next/static/chunks/%5Broot%5D_1.js.map',
    buildFolder,
  )

  // Assert
  assert.equal(text, '{"version":3}')
})

// Value: protects=what the run cannot answer stays the server's, and no file outside the build is given away; fails_when=a page, a script, a map that is not there or a path that leads out of the build folder gets an answer here
test('every other request is left to the server', async (context) => {
  // Arrange
  const buildFolder = await builtShop(context)

  // Act
  const answers = await Promise.all(
    [
      '/orders',
      '/_next/static/chunks/%5Broot%5D_1.js',
      '/_next/static/chunks/missing.js.map',
      '/__nextjs_source-map?filename=%2F_next%2Fpage.js.map',
      '/_next/..%2F..%2Fsecret.js.map',
      '/_next/%2e%2e/%2e%2e/secret.js.map',
      '/other/secret.js.map',
      '/reports/export.js.map?at=/_next/static/chunks/%5Broot%5D_1.js.map',
    ].map((path) => turbopackMapOfRequest(path, buildFolder)),
  )

  // Assert
  assert.deepEqual(answers, Array(8).fill(undefined))
})
