import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, utimes, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { mapBesideHeldServer } from '../utils/mapBesideHeldServer'

import { removeTestFolder } from './utils/removeTestFolder'

const MAP_PATH = '/_next/static/chunks/_form._.js.map'

/** An application whose build folder holds a script with its map, and whose server answers requests when the test says so. */
async function application(context: TestContext) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-held-server-')),
  )
  context.after(() => removeTestFolder(root))
  const buildFolder = join(root, '.next/dev')
  const script = join(buildFolder, 'static/chunks/_form._.js')
  await mkdir(join(buildFolder, 'static/chunks'), { recursive: true })
  await writeFile(script, 'run()')
  await writeFile(`${script}.map`, 'the map in the build folder')
  const waiting: ServerResponse[] = []
  const requests: (string | undefined)[] = []
  const server = createServer(({ url }, response) => {
    requests.push(url)
    waiting.push(response)
  }).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })
  let isHeld = false
  return {
    ask: (path = MAP_PATH) =>
      mapBesideHeldServer(path, {
        serverOrigin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        buildFolder,
        isServerHeld: () => isHeld,
        signal: context.signal,
      }),
    /** What the server was asked for. */
    requests,
    hold: (): void => {
      isHeld = true
    },
    goOn: (): void => {
      isHeld = false
    },
    /** A rebuild has written the script again, and not yet its map. */
    startRebuild: async (): Promise<void> => {
      const minuteAgo = new Date(Date.now() - 60_000)
      await utimes(`${script}.map`, minuteAgo, minuteAgo)
      await writeFile(script, 'runAnew()')
    },
    /** The server answers what it was asked. */
    answer: async (text: string): Promise<void> => {
      while (waiting.length === 0) await sleep(5)
      for (const response of waiting.splice(0)) response.end(text)
    },
  }
}

// Value: protects=the debugger gets the map that belongs to the script which runs: only Next knows it while it builds anew; fails_when=the file of the build before is given while the server could answer
test('a server that runs answers for its maps itself', async (context) => {
  // Arrange
  const app = await application(context)

  // Act
  const asked = app.ask()
  await app.answer('the map that Next sends')

  // Assert
  assert.equal(await asked, 'the map that Next sends')
})

// Value: protects=the page goes on when the server comes to stand at a stop after the map was asked for; fails_when=only a server that stands already is answered for, so the page stands with it; seam=a server that leaves the request open
test('a server that comes to stand before it answers is answered for from the build folder', async (context) => {
  // Arrange
  const app = await application(context)

  // Act
  const asked = app.ask()
  await sleep(60)
  app.hold()

  // Assert
  assert.equal(await asked, 'the map in the build folder')
})

// Value: protects=a map that the build folder lacks still reaches the page when the server goes on; fails_when=the request ends without an answer because the server stands
test('a map that is not in the build folder waits for the server', async (context) => {
  // Arrange
  const app = await application(context)
  app.hold()

  // Act
  const asked = app.ask('/_next/static/chunks/_other._.js.map')
  await app.answer('the map that Next sends')

  // Assert
  assert.equal(await asked, 'the map that Next sends')
})

// Value: protects=a stop is placed by the map of the script that runs, also where the learner goes on while a rebuild writes: the server then answers itself; fails_when=the request waits for the file of the build before and gives that, though Next has sent the new map
test('a server that goes on while its build folder is read answers itself', async (context) => {
  // Arrange
  const app = await application(context)
  await app.startRebuild()
  app.hold()

  // Act
  const asked = app.ask()
  await sleep(60)
  app.goOn()
  await app.answer('the map that Next sends')

  // Assert
  assert.equal(await asked, 'the map that Next sends')
})

// Value: protects=the same where the file is read before Next has answered; fails_when=what the build folder holds is given to a page whose server runs
test('a map of the build folder is not given once the server runs again', async (context) => {
  // Arrange
  const app = await application(context)
  await app.startRebuild()
  app.hold()

  // Act
  const asked = app.ask()
  await sleep(60)
  app.goOn()
  await sleep(1_100)
  await app.answer('the map that Next sends')

  // Assert
  assert.equal(await asked, 'the map that Next sends')
})

// Value: protects=Codebook asks nobody but the learner's own server: a page can write any path; fails_when=a path that begins with two slashes is read as another host, whose answer then reaches the page
test('a path that leads to another host is asked of nobody', async (context) => {
  // Arrange
  const app = await application(context)
  const other = createServer((_request, response) => {
    response.end('the map of another host')
  }).listen(0, '127.0.0.1')
  await new Promise((resolve) => other.once('listening', resolve))
  context.after(() => {
    other.closeAllConnections()
    other.close()
  })
  const host = `127.0.0.1:${(other.address() as AddressInfo).port}`

  // Act
  const answers = [
    await app.ask(`//${host}${MAP_PATH}`),
    await app.ask(`/\\${host}${MAP_PATH}`),
    // No address at all.
    await app.ask(`//[${MAP_PATH}`),
  ]

  // Assert
  assert.deepEqual(answers, [undefined, undefined, undefined])
  assert.deepEqual(app.requests, [])
})

// Value: protects=the editor's memory: a map is held as far as one of the build folder is; fails_when=whatever the server sends is read to its end
test('a map that is too large to be held is left to the server', async (context) => {
  // Arrange
  const app = await application(context)

  // Act
  const asked = app.ask()
  await app.answer('x'.repeat(64 * 1024 * 1024 + 1))

  // Assert
  assert.equal(await asked, undefined)
})

// Value: protects=every other request of the page goes to the server as it was sent, with its cookies and once: an application can have a file of its own that is called as a map is; fails_when=the server is asked for it beside the page
test('what is no map of a script of the build is left alone', async (context) => {
  // Arrange
  const app = await application(context)

  // Act
  const answers = [
    await app.ask('/orders'),
    await app.ask('/_next/a.js'),
    await app.ask('/reports/export.js.map'),
  ]

  // Assert
  assert.deepEqual(answers, [undefined, undefined, undefined])
  assert.deepEqual(app.requests, [])
})
