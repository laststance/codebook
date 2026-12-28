import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { test, type TestContext } from 'node:test'

import { DbgpConnection, type DbgpEvent } from '../dbgpConnection'
import { listenOnLoopback } from '../ownDebugServer'

import { defer } from './utils/defer'
import { dbgpMessage, FakePhp } from './utils/fakePhp'
import { untilTrue } from './utils/untilTrue'

const CART = '/shop/src/Cart.php'

/** A connection of Codebook's and the PHP at its other end, both closed after the test. */
async function connected(
  context: TestContext,
  identity: Partial<Parameters<typeof FakePhp.connect>[1]> = {},
) {
  const events: DbgpEvent[] = []
  const accepted = defer<DbgpConnection>()
  const server = createServer((socket) =>
    accepted.resolve(new DbgpConnection(socket, (event) => events.push(event))),
  )
  const php = await FakePhp.connect(await listenOnLoopback(server), {
    processId: 4711,
    session: 'the-token',
    ...identity,
  })
  const connection = await accepted.promise
  context.after(() => {
    php.die()
    connection.close()
    server.close()
  })
  return { php, connection, events }
}

// Value: protects=whose connection it is, and of which PHP, is read from the first packet; fails_when=the process id, the token or a version is wrong; no_claim=whether it is admitted (phpProcesses.test.ts).
test('a PHP process says who it is when it connects', async (context) => {
  // Arrange
  const { connection } = await connected(context)

  // Act
  const init = await connection.init

  // Assert
  assert.deepEqual(init, {
    processId: 4711,
    token: 'the-token',
    phpVersion: '8.4.1',
    xdebugVersion: '3.5.3',
  })
})

// Value: protects=a long answer that the network divides anywhere, also inside a character and inside its length, is read whole; fails_when=a piece is lost, read twice or taken for the next message; no_claim=how fast.
test('a message in single bytes and two messages at once are read', async (context) => {
  // Arrange
  const { php, connection, events } = await connected(context)
  await connection.init
  await connection.resume('run')
  await untilTrue(() => php.runsBy, 'PHP runs')
  const notice = (line: number): Buffer =>
    dbgpMessage(
      `<notify name="breakpoint_resolved"><breakpoint note="開発" id="b1" lineno="${line}"/></notify>`,
    )
  const pause = dbgpMessage(
    '<response command="run" transaction_id="1" status="break"><xdebug:message filename="file:///shop/src/%E9%96%8B.php" lineno="9"/></response>',
  )

  // Act
  for (const byte of notice(3)) {
    php.socket.write(Buffer.from([byte]))
    await new Promise(setImmediate)
  }
  php.socket.write(Buffer.concat([notice(4), pause]))
  await untilTrue(() => events.length > 0, 'the break')

  // Assert: nobody asked for a breakpoint, so its lines wait for a name.
  assert.deepEqual(events, [
    { kind: 'break', at: { path: '/shop/src/開.php', line: 9 } },
  ])
  assert.equal(connection.isClosed, false)
})

// Value: protects=a program that connects and sends no DBGp, or more than Codebook reads, cannot fill the editor's memory; fails_when=the connection stays open after such a message; no_claim=a program that sends nothing (phpDebugServer.test.ts).
for (const [what, bytes] of [
  ['above the bound', Buffer.from('16777217\0')],
  ['whose length is no number', Buffer.from('GET / HTTP/1.1\r\n')],
  ['whose length goes on without an end', Buffer.from('1'.repeat(10))],
  ['that is longer than it said', Buffer.from('7\0<init/>x\0')],
  ['that is no XML', dbgpMessage('init')],
] as const)
  test(`a message ${what} ends the connection`, async (context) => {
    // Arrange
    const { php, connection, events } = await connected(context)
    await connection.init

    // Act
    php.socket.write(bytes)
    await untilTrue(() => events.length > 0, 'the end of the connection')

    // Assert
    assert.deepEqual(events, [{ kind: 'closed', sawStopping: false }])
    assert.equal(connection.isClosed, true)
  })

// Value: protects=a connection that does not begin as Xdebug does is none of a PHP; fails_when=its first packet is taken for a process; no_claim=nothing more.
test('a connection that begins with something else is refused', async (context) => {
  // Arrange
  const accepted = defer<DbgpConnection>()
  const server = createServer((socket) =>
    accepted.resolve(new DbgpConnection(socket, () => undefined)),
  )
  const php = await FakePhp.connect(await listenOnLoopback(server), {
    processId: 0,
  })
  context.after(() => {
    php.die()
    server.close()
  })

  // Act
  const connection = await accepted.promise

  // Assert
  await assert.rejects(connection.init, /without a appid/)
  await untilTrue(() => php.isClosed, 'the refusal')
})

// Value: protects=each answer goes to its own question, also when several are open; fails_when=two answers are exchanged or one is lost; no_claim=the order PHP answers in.
test('answers are told apart by their number', async (context) => {
  // Arrange
  const { php, connection } = await connected(context, {
    stack: [{ where: '{main}', path: CART, line: 3 }],
  })
  await connection.init
  php.test = { testClass: 'CartTest', testName: 'testTotal' }

  // Act
  const [text, stack] = await Promise.all([
    connection.evaluate('one()'),
    connection.stack(),
  ])

  // Assert
  assert.equal(text, '{"testClass":"CartTest","testName":"testTotal"}')
  assert.deepEqual(stack, [{ level: 0, where: '{main}', path: CART, line: 3 }])
  assert.deepEqual(php.commands, [
    { name: 'eval', number: '1', args: [], data: 'one()' },
    { name: 'stack_get', number: '2', args: [], data: '' },
  ])
})

// Value: protects=a value is never taken from the answer to another question; fails_when=an answer with another number is given to whoever waits; no_claim=that Xdebug sends one.
test('an answer to another question is not taken', async (context) => {
  // Arrange
  const { php, connection } = await connected(context)
  await connection.init
  php.answersReader = false
  php.test = { testClass: 'CartTest', testName: 'testTotal' }
  const answer = connection.evaluate('one()')
  await untilTrue(() => php.commands.length > 0, 'the question')

  // Act
  php.say(
    '<response command="eval" transaction_id="99"><property type="string" encoding="base64"><![CDATA[b3RoZXI=]]></property></response>',
  )
  php.answersReader = true
  php.answerLast()

  // Assert
  assert.equal(await answer, '{"testClass":"CartTest","testName":"testTotal"}')
})

// Value: protects=the editor can open many values at once: Xdebug closes a connection on which more than 64 KB wait, so PHP gets the next question only behind its answer; fails_when=two questions are written together, or the second is never asked; no_claim=Xdebug's own bound (phpUnderXdebug.test.ts).
test('PHP is asked one question at a time', async (context) => {
  // Arrange
  const { php, connection, events } = await connected(context)
  await connection.init
  const id = await connection.setBreakpoint(CART, 12)
  php.answersReader = false

  // Act
  const answers = [connection.evaluate('one()'), connection.evaluate('two()')]
  await untilTrue(() => php.commands.at(-1)?.data, 'the first question')
  // What PHP says now comes back after everything Codebook had written before.
  php.load(CART)
  await untilTrue(() => events.length > 0, 'the line')
  const askedBefore = php.commands.flatMap(({ data }) => data || [])
  php.answersReader = true
  php.answerLast()

  // Assert
  assert.deepEqual(events, [{ kind: 'resolved', id, line: 12 }])
  assert.deepEqual(askedBefore, ['one()'])
  assert.deepEqual(await Promise.all(answers), ['null', 'null'])
  assert.deepEqual(
    php.commands.flatMap(({ data }) => data || []),
    ['one()', 'two()'],
  )
})

// Value: protects=the line PHP chose for a breakpoint in a loaded file reaches the breakpoint, although Xdebug tells it before it names the breakpoint; fails_when=the event comes before the answer that names the id, or never; no_claim=files that are loaded later (next test).
test('the line of a breakpoint is told after its id, also in a loaded file', async (context) => {
  // Arrange
  const { php, connection, events } = await connected(context)
  await connection.init
  php.load(CART, () => 14)
  let eventsAtAnswer = -1

  // Act
  const id = await connection.setBreakpoint(CART, 12).then((given) => {
    eventsAtAnswer = events.length
    return given
  })
  await untilTrue(() => events.length > 0, 'the line')

  // Assert
  assert.equal(eventsAtAnswer, 0)
  assert.deepEqual(events, [{ kind: 'resolved', id, line: 14 }])
})

// Value: protects=the line of a breakpoint in a file PHP loads while it runs is told before the pause on it; fails_when=the order changes or one of the two is lost; no_claim=what the editor shows.
test('the line of a breakpoint is told before the pause on it', async (context) => {
  // Arrange
  const { php, connection, events } = await connected(context)
  await connection.init
  const id = await connection.setBreakpoint(CART, 12)
  await connection.resume('run')
  await untilTrue(() => php.runsBy, 'PHP runs')

  // Act
  php.load(CART, () => 14)
  php.breakAt(CART, 14)
  await untilTrue(() => events.length === 2, 'the pause')

  // Assert
  assert.deepEqual(events, [
    { kind: 'resolved', id, line: 14 },
    { kind: 'break', at: { path: CART, line: 14 } },
  ])
})

// Value: protects=an Xdebug that would not say on which line a breakpoint stands is not used; fails_when=its refusal is passed over; no_claim=how the run ends then (phpDebugServer.test.ts).
for (const feature of ['notify_ok', 'resolved_breakpoints'])
  test(`an Xdebug that refuses ${feature} is of no use`, async (context) => {
    // Arrange
    const { connection } = await connected(context, { refusedFeature: feature })
    await connection.init

    // Act / Assert
    await assert.rejects(
      connection.setFeatures(),
      new Error(`This Xdebug does not know the feature "${feature}".`),
    )
  })

// Value: protects=whole texts of Codebook's reader and nothing below a value come back; fails_when=a feature is not asked for; no_claim=what Xdebug makes of it.
test('Codebook asks Xdebug for whole texts and for the lines of breakpoints', async (context) => {
  // Arrange
  const { php, connection } = await connected(context)
  await connection.init

  // Act
  await connection.setFeatures()

  // Assert
  assert.deepEqual(
    php.commands.map(({ name, args }) => [name, ...args].join(' ')),
    [
      'feature_set -n notify_ok -v 1',
      'feature_set -n resolved_breakpoints -v 1',
      'feature_set -n max_data -v 0',
      'feature_set -n max_depth -v 0',
      'feature_set -n max_children -v 1',
    ],
  )
})

// Value: protects=Continue is answered at once however long the test then runs, and a long test is no failure; fails_when=`resume` waits for the next pause, or a time of the connection's own ends it; no_claim=the bounds of the run.
test('PHP that runs on for 15 s after Continue pauses as any other', async (context) => {
  // Arrange
  const { php, connection, events } = await connected(context)
  await connection.init
  context.mock.timers.enable({ apis: ['setTimeout'] })

  // Act
  await connection.resume('run')
  const eventsAtAnswer = [...events]
  await untilTrue(() => php.runsBy, 'PHP runs')
  context.mock.timers.tick(15_000)
  php.breakAt(CART, 12)
  await untilTrue(() => events.length > 0, 'the pause')

  // Assert
  assert.deepEqual(eventsAtAnswer, [])
  assert.deepEqual(events, [{ kind: 'break', at: { path: CART, line: 12 } }])
})

// Value: protects=what the editor still reads at a pause ends at once when PHP goes on, and nothing is asked of a PHP that runs; fails_when=the read waits for the next pause, or a command is written that PHP would answer there; no_claim=reads of an earlier pause at a later one (phpDebugServer.test.ts).
test('an open read rejects when PHP goes on, and none begins while it runs', async (context) => {
  // Arrange
  const { php, connection } = await connected(context)
  await connection.init
  php.answersReader = false
  const open = connection.evaluate('slow()')
  const refused = assert.rejects(
    open,
    new Error('PHP went on before it answered.'),
  )

  // Act
  await connection.resume('step_over')

  // Assert
  await refused
  const notPaused = new Error('PHP is not paused.')
  await assert.rejects(connection.evaluate('late()'), notPaused)
  await assert.rejects(connection.stack(), notPaused)
  await assert.rejects(connection.setBreakpoint(CART, 3), notPaused)
  await assert.rejects(connection.resume('run'), notPaused)
  await untilTrue(() => php.runsBy, 'PHP runs')
  assert.deepEqual(
    php.commands.map(({ name }) => name),
    ['eval', 'step_over'],
  )
})

// Value: protects=a read of a program that dies ends at once, and the end says whether PHP had told it; fails_when=the read hangs, or a crash reads as an ordinary end; no_claim=what the run makes of it.
test('a connection that closes rejects what is open and says whether PHP ended by itself', async (context) => {
  // Arrange
  const crashed = await connected(context)
  await crashed.connection.init
  crashed.php.answersReader = false
  const refused = assert.rejects(
    crashed.connection.evaluate('slow()'),
    new Error('The connection to PHP closed.'),
  )
  const ended = await connected(context)
  await ended.connection.init
  await ended.connection.resume('run')
  await untilTrue(() => ended.php.runsBy, 'PHP runs')

  // Act
  crashed.php.die()
  ended.php.stopping()
  await untilTrue(() => ended.events.length > 0, 'the last statement')
  await ended.connection.resume('run')
  ended.php.die()
  await untilTrue(() => ended.events.length === 2, 'the end')
  await untilTrue(() => crashed.events.length > 0, 'the crash')

  // Assert
  await refused
  assert.deepEqual(crashed.events, [{ kind: 'closed', sawStopping: false }])
  assert.deepEqual(ended.events, [
    { kind: 'stopping' },
    { kind: 'closed', sawStopping: true },
  ])
})

// Value: protects=an error PHP reports for Codebook's reader is an error with PHP's words, never an empty value; fails_when=it is read as a text; no_claim=what the reader asks.
test('an error of PHP rejects the read with its words', async (context) => {
  // Arrange
  const { php, connection } = await connected(context)
  await connection.init
  php.readerError = 'Call to undefined function nope()'

  // Act / Assert
  await assert.rejects(
    connection.evaluate('nope()'),
    new Error('Call to undefined function nope()'),
  )
})

// Value: protects=a PHP that is left behind paused stays where it stands: its connection is open, and nothing can tell it to go on; fails_when=the connection closes, a command is sent, or what was asked waits for ever; no_claim=when the run leaves one behind (phpConnections.test.ts).
test('a held PHP gets no command any more and keeps its connection', async (context) => {
  // Arrange
  const { php, connection } = await connected(context)
  await connection.init
  await connection.setFeatures()
  php.answersReader = false
  const open = connection.evaluate('1').catch(String)
  await untilTrue(() => php.commands.at(-1)?.name === 'eval', 'the question')
  const asked = php.commands.length

  // Act
  connection.hold()
  const refusals = await Promise.all([
    open,
    connection.stack().catch(String),
    connection.resume('run').catch(String),
  ])
  php.answerLast()

  // Assert
  assert.deepEqual(refusals, [
    'Error: The run is over.',
    'Error: The run is over.',
    'Error: The run is over.',
  ])
  assert.equal(php.commands.length, asked)
  assert.equal(connection.isClosed, false)
})

// Value: protects=a request that is none of the page's runs on at full speed and unseen: Xdebug does not connect a second time for it, as behind a connection that only closed; fails_when=PHP is not told `detach`, or whoever waits for it waits for ever; no_claim=that Xdebug keeps to it (phpRequestOnPhp.test.ts).
test('a PHP whose debugger is taken away is told so before its connection closes', async (context) => {
  // Arrange
  const { php, connection } = await connected(context)
  await connection.init

  // Act
  await connection.detach()
  await untilTrue(() => php.isClosed, 'the closed connection')

  // Assert
  assert.deepEqual(
    php.commands.map(({ name }) => name),
    ['detach'],
  )
  assert.equal(connection.isClosed, true)
})
