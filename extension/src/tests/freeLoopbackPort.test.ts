import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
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

/** A number of the helper's range that nobody holds any more: another process picked it and has ended. */
async function releasedPort(context: TestContext): Promise<number> {
  const other = await otherProcessWithAPort(context)
  await other.end()
  return other.port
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
  const given = [other.port]
  const itsPortFirst = (): number => given.shift() ?? randomInt(25_000, 29_500)

  // Act
  const meanwhile = await freeLoopbackPort(itsPortFirst)
  await other.end()
  const afterwards = await freeLoopbackPort(() => other.port)

  // Assert
  assert.notEqual(meanwhile, other.port)
  assert.equal(afterwards, other.port)
})

// protects=a test whose port a program outside the tests already uses, on either loopback address or on all of them; fails_when=only the hold is asked and not the port, a server on all addresses is missed (macOS lets another one bind beside it), or a number that was passed over stays held; no_claim=a program that starts to listen after the port was picked
for (const host of ['127.0.0.1', '::1', '0.0.0.0'])
  test(`a port where a program listens on ${host} is passed over, and is free once it stopped`, async (context) => {
    // Arrange
    const port = await releasedPort(context)
    const program = createServer()
    program.listen(port, host)
    const isListening = await once(program, 'listening').then(
      () => true,
      () => false,
    )
    if (!isListening) return context.skip(`${host} is not available here`)

    // Act
    const refused = await freeLoopbackPort(() => port).catch(String)
    program.close()
    await once(program, 'close')
    const afterwards = await freeLoopbackPort(() => port)

    // Assert
    assert.equal(refused, 'Error: No free port in 100 tries.')
    assert.equal(afterwards, port)
  })
