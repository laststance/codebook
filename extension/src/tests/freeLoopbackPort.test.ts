import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { freeLoopbackPort } from './utils/freeLoopbackPort'

/** Another test process that picks a port and holds it until `end`. */
async function otherProcessWithAPort(context: TestContext) {
  const helper = join(__dirname, 'utils', 'freeLoopbackPort.js')
  const other = spawn(
    process.execPath,
    [
      '-e',
      `require(${JSON.stringify(helper)}).freeLoopbackPort().then((port) => console.log(port)); process.stdin.resume()`,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  context.after(() => other.kill())
  const [printed] = (await once(other.stdout, 'data')) as [Buffer]
  return {
    port: Number(printed.toString()),
    end: async (): Promise<void> => {
      other.stdin.end()
      await once(other, 'close')
    },
  }
}

/** A server that listens at a port the system picked. */
async function listeningServer(
  context: TestContext,
  host: string,
): Promise<{ server: Server; port: number }> {
  const server = createServer()
  server.listen(0, host)
  await once(server, 'listening')
  context.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return { server, port: address.port }
}

/** Gives these numbers first, then the last one again and again. @example const next = numbers(1, 2) // next() => 1, next() => 2, next() => 2 */
function numbers(...given: number[]): () => number {
  return () => (given.length > 1 ? given.shift()! : given[0]!)
}

// protects=tests that start at the same time in one process each get a port of their own, where the system hands out none by itself; fails_when=the helper asks the system for a port again, or gives one number twice; no_claim=a system whose own range was changed to hold these ports
test('fifty ports picked at once are fifty ports, all below those the system hands out', async () => {
  // Act
  const ports = await Promise.all(
    Array.from({ length: 50 }, () => freeLoopbackPort()),
  )

  // Assert
  assert.equal(new Set(ports).size, 50)
  assert.deepEqual(
    ports.filter((port) => port < 25_000 || port > 29_499),
    [],
  )
})

// protects=the server a test starts later: it can listen where the helper said; fails_when=what holds the number for the test also takes the port from its server; no_claim=a server that asks for all addresses
test('a server can listen at the port that was picked for it', async (context) => {
  // Arrange
  const port = await freeLoopbackPort()
  const server = createServer()
  context.after(() => server.close())

  // Act
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')

  // Assert
  assert.equal(server.listening, true)
})

// protects=two test files that run side by side, the race of Issue 553; fails_when=another process can be given a port that was picked here and has no server yet, or a port stays taken after its process ended; no_claim=a program that takes the port without the helper
test('a port that another test process picked is passed over until that process ends', async (context) => {
  // Arrange
  const other = await otherProcessWithAPort(context)
  const spare = await listeningServer(context, '127.0.0.1')
  spare.server.close()
  await once(spare.server, 'close')

  // Act
  const meanwhile = await freeLoopbackPort(numbers(other.port, spare.port))
  await other.end()
  const afterwards = await freeLoopbackPort(numbers(other.port))

  // Assert
  assert.equal(meanwhile, spare.port)
  assert.equal(afterwards, other.port)
})

// protects=a test whose port a program outside the tests already uses, on either loopback address; fails_when=only the hold is asked and not the port, or a number that was passed over stays held; no_claim=a program that listens on all addresses, which macOS lets a server on one address join
for (const host of ['127.0.0.1', '::1'])
  test(`a port where a program listens on ${host} is passed over, and is free once it stopped`, async (context) => {
    // Arrange
    const taken = await listeningServer(context, host).catch(() => undefined)
    if (!taken) return context.skip(`${host} is not available on this host`)
    const spare = await freeLoopbackPort()

    // Act
    const failed = freeLoopbackPort(numbers(taken.port))
    await assert.rejects(failed, { message: 'No free port in 100 tries.' })
    taken.server.close()
    await once(taken.server, 'close')
    const afterwards = await freeLoopbackPort(numbers(spare, taken.port))

    // Assert
    assert.equal(afterwards, taken.port)
  })
