import assert from 'node:assert/strict'
import { createConnection } from 'node:net'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { PhpDebugServer } from '../phpDebugServer'
import { isProcessGone } from '../utils/isProcessGone'
import { isProcessRunning } from '../utils/isProcessRunning'

import { consoleOf, dapClientOf } from './utils/dapClientOf'
import { defer } from './utils/defer'
import {
  CART,
  CHOSEN,
  ISOLATED,
  standInReader,
  startPhpServer,
  TOKEN,
} from './utils/phpServerHarness'
import { untilTrue } from './utils/untilTrue'

const IN_TEST = [
  {
    where: 'Tests\\CartTest->testTotal',
    path: '/shop/tests/CartTest.php',
    line: 8,
  },
  { where: '{main}', path: '/shop/vendor/bin/phpunit', line: 122 },
]

/** What the program wrote, as the editor shows it. */
const outputOf = (dap: ReturnType<typeof dapClientOf>): string =>
  dap
    .bodiesOf<DebugProtocol.OutputEvent['body']>('output')
    .filter(({ category }) => category === 'stdout')
    .map(({ output }) => output)
    .join('')

// Value: protects=a declared stop in the chosen test is a pause the run can read, told as its own breakpoint; fails_when=the pause, its breakpoint, its process, its test or its stack is missing or wrong; no_claim=real PHP (phpUnderXdebug.test.ts).
test('the chosen test pauses at a declared stop', async (context) => {
  // Arrange
  const { server, dap, told, connectRunner, stopped } =
    await startPhpServer(context)
  const php = await connectRunner()

  // Act
  php.breakAt(CART, 12, IN_TEST)
  const body = await stopped(1)

  // Assert
  assert.deepEqual(told.order, ['contact'])
  assert.deepEqual(body, {
    reason: 'breakpoint',
    hitBreakpointIds: [1],
    threadId: 1,
    allThreadsStopped: false,
  })
  const { generation, process, runningTest, frames } = server.paused!
  assert.deepEqual(
    { generation, process, runningTest, names: frames.map(({ name }) => name) },
    {
      generation: 1,
      process: { processId: server.pid, role: 'runner' },
      runningTest: { testClass: 'Tests\\CartTest', testName: 'testTotal' },
      names: ['Shop\\Cart->total', 'Tests\\CartTest->testTotal', '{main}'],
    },
  )
  assert.deepEqual(await dap.request('threads'), {
    threads: [{ id: 1, name: 'CartTest::testTotal' }],
  })
})

// Value: protects=nothing of the project runs before PHP has every breakpoint, and the run hears of the contact first; fails_when=PHP is told to go on earlier; no_claim=what Xdebug answers.
test('PHP goes on only once it has the breakpoints', async (context) => {
  // Arrange
  const { connectRunner } = await startPhpServer(context)

  // Act
  const php = await connectRunner()

  // Assert
  assert.deepEqual(
    php.commands.map(({ name }) => name),
    [
      'feature_set',
      'feature_set',
      'feature_set',
      'feature_set',
      'feature_set',
      'stack_get',
      'breakpoint_set',
      'run',
    ],
  )
  assert.deepEqual(php.breakpointPlaces, ['Cart.php:12'])
})

// Value: protects=no other program of the machine is debugged or can answer in PHP's place; fails_when=one of these connections gets a command, stays open, or is told to the learner; no_claim=how the token is compared (phpProcesses.test.ts), and a refused process of the run itself (phpConnections.test.ts).
test('a connection that is not the run’s gets no command', async (context) => {
  // Arrange
  const { dap, told, connect, connectRunner } = await startPhpServer(context)
  await connectRunner()
  const eventsBefore = dap.events.length

  // Act
  const refused = await Promise.all([
    connect({ session: undefined }),
    connect({ session: 'a1b2c3d5' }),
  ])
  await untilTrue(
    () => refused.every(({ isClosed }) => isClosed),
    'the refusal',
  )

  // Assert
  assert.deepEqual(
    refused.map(({ commands }) => commands),
    [[], []],
  )
  assert.equal(dap.events.length, eventsBefore)
  assert.deepEqual(told.order, ['contact'])
})

// Value: protects=a program that connects and says nothing does not hold a connection for the whole run; fails_when=it is open after five seconds; no_claim=nothing more.
test('a connection that says nothing is closed after five seconds', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { port, connectRunner } = await startPhpServer(context)
  await connectRunner()
  let isClosed = false
  const socket = createConnection({ port, host: '127.0.0.1' })
  socket.on('close', () => (isClosed = true))
  await new Promise((resolve) => socket.once('connect', resolve))
  // The server takes connections in their order, so a refused one shows that it has this one.
  const other = createConnection({ port, host: '127.0.0.1' })
  other.on('error', () => undefined)
  other.end('x\0')
  await new Promise((resolve) => other.once('close', resolve))

  // Act
  context.mock.timers.tick(5_000)

  // Assert
  await untilTrue(() => isClosed, 'the end of the silent connection')
})

// Value: protects=PHPUnit runs setUp for the chosen test, so a stop there is the learner's; the reader names the test, not the frame; fails_when=the stop is passed over; no_claim=how the reader finds the test.
test('a stop in setUp of the chosen test pauses', async (context) => {
  // Arrange
  const { connectRunner, stopped, server } = await startPhpServer(context)
  const php = await connectRunner()

  // Act
  php.breakAt(CART, 12, [
    {
      where: 'Tests\\ShopCase->setUp',
      path: '/shop/tests/ShopCase.php',
      line: 5,
    },
  ])
  await stopped(1)

  // Assert
  assert.equal(server.paused?.runningTest?.testName, 'testTotal')
})

// Value: protects=a stop counts only while the chosen test runs; fails_when=a data provider, a bootstrap file or another test pauses, or the learner is not told how often the line ran there; no_claim=other processes (next tests).
for (const [what, runningTest] of [
  ['a data provider', undefined],
  ['another test', { testClass: 'Tests\\CartTest', testName: 'testEmpty' }],
  [
    'a test of that name in another class',
    { testClass: 'Tests\\TaxTest', testName: 'testTotal' },
  ],
] as const)
  test(`a stop that ${what} runs over is no pause`, async (context) => {
    // Arrange
    const { dap, told, connectRunner, stopped } = await startPhpServer(context)
    const php = await connectRunner()

    // Act
    php.test = runningTest
    for (const count of [1, 2]) {
      php.breakAt(CART, 12, IN_TEST)
      await untilTrue(() => told.passed.length === count, 'the passed stop')
      await untilTrue(() => php.runsBy, 'PHP goes on')
    }
    php.test = CHOSEN
    php.breakAt(CART, 12, IN_TEST)
    await stopped(1)

    // Assert
    assert.deepEqual(told.passed, [
      { stopIndex: 0, count: 1 },
      { stopIndex: 0, count: 2 },
    ])
    assert.equal(dap.bodiesOf('stopped').length, 1)
  })

// Value: protects=a test that PHPUnit's private names hide from the reader is said, never counted as another one; fails_when=the stop pauses or is counted as passed, or nothing is said; no_claim=the reader's own message.
test('a stop whose test cannot be told is no pause and is said once', async (context) => {
  // Arrange
  const { dap, told, connectRunner } = await startPhpServer(context)
  const php = await connectRunner()
  php.readerError = 'PHPUnit keeps the name of its test elsewhere'

  // Act
  for (const passes of [1, 2]) {
    php.breakAt(CART, 12, IN_TEST)
    await untilTrue(
      () => php.commands.filter(({ name }) => name === 'run').length > passes,
      'PHP goes on',
    )
  }

  // Assert
  assert.deepEqual(dap.bodiesOf('stopped'), [])
  assert.deepEqual(told.passed, [])
  assert.deepEqual(consoleOf(dap), [
    'Codebook could not tell which test runs at Cart.php line 12, so it did not pause there: PHPUnit keeps the name of its test elsewhere',
  ])
})

// Value: protects=a process the test forked has the test's class and method as well, and must not take its pause; fails_when=the fork pauses, or the test does not pause any more; no_claim=pcntl_fork itself (phpUnderXdebug.test.ts).
test('a fork runs over the stop first and the test itself still pauses there', async (context) => {
  // Arrange
  const { dap, told, connect, connectRunner, otherProcesses, stopped, server } =
    await startPhpServer(context)
  const php = await connectRunner()
  const fork = await connect({
    processId: otherProcesses[0]!,
    stack: [{ where: 'pcntl_fork', path: CART, line: 9 }, ...IN_TEST],
  })
  fork.test = CHOSEN
  await untilTrue(() => fork.runsBy, 'the fork goes on')

  // Act
  fork.breakAt(CART, 12, IN_TEST)
  await untilTrue(() => told.passed.length > 0, 'the passed stop')
  php.breakAt(CART, 12, IN_TEST)
  await stopped(1)

  // Assert
  assert.deepEqual(told.passed, [{ stopIndex: 0, count: 1 }])
  assert.equal(dap.bodiesOf('stopped').length, 1)
  assert.equal(server.paused?.process.role, 'runner')
})

// Value: protects=a test PHPUnit runs in a process of its own pauses, and the editor says which process that is; fails_when=its stop is passed over or shown as the runner's; no_claim=PHPUnit's template.
test('a stop in an isolated test pauses in its own process', async (context) => {
  // Arrange
  const { dap, connect, connectRunner, otherProcesses, stopped, server } =
    await startPhpServer(context)
  await connectRunner()
  const isolated = await connect({ processId: otherProcesses[0]! })
  isolated.test = CHOSEN
  await untilTrue(() => isolated.runsBy, 'the isolated test goes on')

  // Act
  isolated.breakAt(CART, 12, ISOLATED)
  const { threadId } = await stopped(1)

  // Assert
  assert.equal(threadId, 2)
  assert.equal(server.paused?.process.role, 'isolated-test')
  assert.deepEqual(await dap.request('threads'), {
    threads: [
      { id: 2, name: `CartTest::testTotal (process ${otherProcesses[0]})` },
    ],
  })
})

// Value: protects=two processes that stop together are shown one after the other, each as itself; fails_when=one pause is lost or takes the place of the other; no_claim=more than two.
test('two processes at a stop are shown one at a time', async (context) => {
  // Arrange
  const { dap, connect, connectRunner, otherProcesses, stopped, server } =
    await startPhpServer(context)
  const runner = await connectRunner()
  const isolated = await connect({ processId: otherProcesses[0]! })
  isolated.test = CHOSEN
  await untilTrue(() => isolated.runsBy, 'the isolated test goes on')
  runner.breakAt(CART, 12, IN_TEST)
  await stopped(1)
  const readsBefore = isolated.commands.length
  isolated.breakAt(CART, 12, ISOLATED)
  await untilTrue(
    () => isolated.commands.length >= readsBefore + 2,
    'the second break was looked at',
  )

  // Act
  const stoppedBefore = dap.bodiesOf('stopped').length
  await dap.request('continue', { threadId: 1 })
  const second = await stopped(2)

  // Assert
  assert.equal(stoppedBefore, 1)
  assert.equal(second.threadId, 2)
  assert.equal(server.paused?.generation, 2)
  assert.equal(isolated.runsBy, undefined)
  assert.deepEqual(dap.order.slice(-3), [
    'event continued',
    'response continue',
    'event stopped',
  ])
})

// Value: protects=the learner's own breakpoint pauses wherever the run stands; fails_when=it is passed over in a fork or outside a test, or a declared stop beside it counts there; no_claim=conditional breakpoints (own test).
test('the learner’s own breakpoint pauses in a fork too', async (context) => {
  // Arrange
  const { connect, connectRunner, otherProcesses, stopped, server, told } =
    await startPhpServer(context, {
      breakpoints: [
        [CART, 12],
        [CART, 20],
      ],
    })
  await connectRunner()
  const fork = await connect({
    processId: otherProcesses[0]!,
    stack: IN_TEST,
  })
  await untilTrue(() => fork.runsBy, 'the fork goes on')

  // Act
  fork.breakAt(CART, 20, IN_TEST)
  const { hitBreakpointIds } = await stopped(1)

  // Assert
  assert.deepEqual(hitBreakpointIds, [2])
  assert.equal(server.paused?.process.role, 'other')
  assert.equal(server.paused?.runningTest, undefined)
  assert.deepEqual(told.passed, [])
})

// Value: protects=a stop the learner took out and set again is theirs, as the editor's gate has it, so it pauses in a fork as well; fails_when=it still counts as the declared one; no_claim=the gate.
test('a declared stop the learner set anew is their own', async (context) => {
  // Arrange
  const { dap, connect, connectRunner, otherProcesses, stopped, told } =
    await startPhpServer(context)
  await connectRunner()
  const source = { path: CART }
  await dap.request('setBreakpoints', { source, breakpoints: [] })
  await dap.request('setBreakpoints', { source, breakpoints: [{ line: 12 }] })
  const fork = await connect({ processId: otherProcesses[0]!, stack: IN_TEST })
  await untilTrue(() => fork.runsBy, 'the fork goes on')

  // Act
  fork.breakAt(CART, 12, IN_TEST)
  await stopped(1)

  // Assert
  assert.deepEqual(told.passed, [])
})

// Value: protects=the learner knows when a breakpoint they set or take out while PHP runs works, and it does then; fails_when=PHP is sent a command while it runs, or never gets the change; no_claim=how soon PHP pauses.
test('a breakpoint set while PHP runs is taken at its next pause', async (context) => {
  // Arrange
  const { dap, connectRunner, stopped } = await startPhpServer(context)
  const php = await connectRunner()
  const commandsBefore = php.commands.length

  // Act
  const answer = await dap.request('setBreakpoints', {
    source: { path: CART },
    breakpoints: [{ line: 12 }, { line: 20 }],
  })
  const sentWhileRunning = php.commands.slice(commandsBefore)
  php.breakAt(CART, 12, IN_TEST)
  await stopped(1)
  await dap.request('setBreakpoints', {
    source: { path: CART },
    breakpoints: [{ line: 20 }],
  })
  await dap.request('continue', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'PHP goes on')

  // Assert
  assert.deepEqual(answer, {
    breakpoints: [
      { id: 1, verified: true, line: 12 },
      {
        id: 2,
        verified: false,
        line: 20,
        message: 'PHP takes this breakpoint at its next pause.',
      },
    ],
  })
  assert.deepEqual(sentWhileRunning, [])
  assert.deepEqual(php.breakpointPlaces, ['Cart.php:20'])
})

// Value: protects=the editor shows a learner's breakpoint on the line PHP chose, and pauses there; fails_when=it stays on the asked line, or the pause on the chosen one is passed over; no_claim=which line PHP chooses.
test('a learner’s breakpoint moves to the line PHP chose', async (context) => {
  // Arrange
  const { dap, connectRunner, stopped } = await startPhpServer(context, {
    breakpoints: [[CART, 18]],
  })
  const php = await connectRunner()

  // Act
  php.load(CART, () => 20)
  php.breakAt(CART, 20, IN_TEST)
  const { hitBreakpointIds } = await stopped(1)

  // Assert
  assert.deepEqual(dap.bodiesOf('breakpoint'), [
    { reason: 'changed', breakpoint: { id: 1, verified: true, line: 20 } },
  ])
  assert.deepEqual(hitBreakpointIds, [1])
})

// Value: protects=a file that changed after the check cannot make a stop pause on another line than the article names; fails_when=the moved stop pauses, stays set, or nobody is told; no_claim=files that change while they run.
test('a declared stop PHP moves to another line is taken back', async (context) => {
  // Arrange
  const { dap, told, connectRunner } = await startPhpServer(context)
  const php = await connectRunner()

  // Act
  php.load(CART, () => 14)
  php.breakAt(CART, 14, IN_TEST)
  await untilTrue(
    () => php.breakpointPlaces.length === 0,
    'the breakpoint left',
  )
  await untilTrue(() => php.runsBy, 'PHP goes on')

  // Assert
  const message =
    'Line 12 holds no code PHP can pause on any more: the file changed after Codebook checked it. This stop is not shown.'
  assert.deepEqual(dap.bodiesOf('breakpoint'), [
    {
      reason: 'changed',
      breakpoint: { id: 1, verified: false, line: 12, message },
    },
  ])
  assert.deepEqual(consoleOf(dap), [message])
  assert.deepEqual(dap.bodiesOf('stopped'), [])
  assert.deepEqual(told.passed, [])
})

// Value: protects=a stop is shown only in the text the article cites, in every process that loads its file; fails_when=a file that was written since the check pauses on the same line number, with another statement's values under the article's words; no_claim=how the run compares the text.
test('a declared stop is taken back when PHP loads another text of its file, also in a later process', async (context) => {
  // Arrange
  let isChanged = false
  const asked: string[] = []
  const { dap, told, connect, connectRunner, stopped, otherProcesses } =
    await startPhpServer(context, {
      target: {
        hasChanged(realPath) {
          asked.push(realPath)
          return isChanged
        },
      },
    })
  const runner = await connectRunner()
  runner.load(CART, (line) => line)
  runner.breakAt(CART, 12, IN_TEST)
  await stopped(1)
  await dap.request('continue', { threadId: 1 })

  // Act
  isChanged = true
  const isolated = await connect({ processId: otherProcesses[0]! })
  isolated.test = CHOSEN
  await untilTrue(() => isolated.runsBy, 'the isolated test was let go')
  isolated.load(CART, (line) => line)
  isolated.breakAt(CART, 12, ISOLATED)
  await untilTrue(
    () => isolated.breakpointPlaces.length === 0,
    'the breakpoint left',
  )
  await untilTrue(() => isolated.runsBy, 'PHP goes on')

  // Assert
  const message =
    'Cart.php changed after Codebook checked it, so line 12 can hold other code now. This stop is not shown.'
  assert.deepEqual(asked, [CART, CART])
  assert.deepEqual(dap.bodiesOf('breakpoint'), [
    {
      reason: 'changed',
      breakpoint: { id: 1, verified: false, line: 12, message },
    },
  ])
  assert.deepEqual(consoleOf(dap), [message])
  assert.equal(dap.bodiesOf('stopped').length, 1)
  assert.deepEqual(told.passed, [])
})

// Value: protects=no expression of a breakpoint runs as code, and the learner reads why; fails_when=a condition, a count or a log message is taken; no_claim=nothing more.
test('a breakpoint with a condition is not taken', async (context) => {
  // Arrange
  const { dap, connectRunner } = await startPhpServer(context, {
    breakpoints: [],
  })

  // Act
  const answer = await dap.request('setBreakpoints', {
    source: { path: CART },
    breakpoints: [{ line: 20, condition: 'system("ls")' }],
  })
  const php = await connectRunner()

  // Assert
  assert.deepEqual(answer, {
    breakpoints: [
      {
        id: 1,
        verified: false,
        line: 20,
        message: "Codebook's PHP debugger takes plain breakpoints only.",
      },
    ],
  })
  assert.deepEqual(php.breakpointPlaces, [])
})

// Value: protects=Continue is answered at once and a test that then runs long is no failure: the editor waits ten seconds for an answer, and a bound of the start must not end it; fails_when=the answer waits for the next pause, or the run ends meanwhile; no_claim=the run's own limit.
test('a test that runs 15 s after Continue is no failure', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { dap, told, connectRunner, stopped } = await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12, IN_TEST)
  await stopped(1)

  // Act
  const answer = await dap.request('continue', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'PHP goes on')
  context.mock.timers.tick(15_000)
  php.breakAt(CART, 12, IN_TEST)
  await stopped(2)

  // Assert
  assert.deepEqual(answer, { allThreadsContinued: false })
  assert.deepEqual(told.outcomes, [])
})

// Value: protects=a key that repeats, or the learner beside the chat, does not let a pause go that nobody saw; fails_when=the second request resumes something; no_claim=which of two comes first.
test('a second Continue while one is under way lets nothing else go', async (context) => {
  // Arrange
  const { dap, connectRunner, stopped } = await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12, IN_TEST)
  await stopped(1)

  // Act
  const answers = await Promise.allSettled([
    dap.request('continue', { threadId: 1 }),
    dap.request('next', { threadId: 1 }),
  ])

  // Assert
  assert.deepEqual(answers, [
    { status: 'fulfilled', value: { allThreadsContinued: false } },
    { status: 'rejected', reason: new Error('PHP is not paused.') },
  ])
  assert.equal(await untilTrue(() => php.runsBy, 'PHP goes on'), 'run')
  await assert.rejects(
    dap.request('stackTrace', { threadId: 1 }),
    new Error('PHP is not paused.'),
  )
})

// Value: protects=a value the chat still reads when the learner goes on is never taken from the next pause; fails_when=the reader of the first pause answers at the second; no_claim=the real reader.
test('the reader of an earlier pause gives nothing', async (context) => {
  // Arrange
  const { dap, server, connectRunner, stopped } = await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12, IN_TEST)
  await stopped(1)
  const { reader } = server.paused!

  // Act
  await dap.request('continue', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'PHP goes on')
  php.breakAt(CART, 12, IN_TEST)
  await stopped(2)

  // Assert
  await assert.rejects(reader.runningTest(), new Error('PHP is not paused.'))
  assert.deepEqual(await server.paused!.reader.runningTest(), CHOSEN)
})

// Value: protects=PHPUnit's own exit code is the result, told to the run before the editor hears of an end; fails_when=PHP is left waiting after its last statement, the code is another one, or the order changes; no_claim=a failed test's code (phpUnderXdebug.test.ts).
test('PHP ends with its own exit code after its last statement', async (context) => {
  // Arrange
  const { told, connectRunner, ended, endProgram } =
    await startPhpServer(context)
  const php = await connectRunner()

  // Act
  php.stopping()
  await untilTrue(() => php.runsBy, 'PHP may end')
  php.die()
  endProgram()
  const outcome = await ended()

  // Assert
  assert.deepEqual(outcome, { kind: 'ended', exitCode: 0 })
  assert.deepEqual(told.order, [
    'contact',
    'outcome ended',
    'exited',
    'terminated',
  ])
})

// Value: protects=a paused process that dies leaves no pause behind that nobody can continue; fails_when=the editor still shows it, or a request still finds it; no_claim=why it died.
test('a connection that closes with a pause open leaves no pause', async (context) => {
  // Arrange
  const { dap, server, connect, connectRunner, otherProcesses, stopped } =
    await startPhpServer(context, { breakpoints: [[CART, 20]] })
  await connectRunner()
  const fork = await connect({ processId: otherProcesses[0]!, stack: IN_TEST })
  await untilTrue(() => fork.runsBy, 'the fork goes on')
  fork.breakAt(CART, 20, IN_TEST)
  await stopped(1)

  // Act
  fork.die()
  await untilTrue(() => dap.bodiesOf('continued').length > 0, 'the pause ended')

  // Assert
  assert.equal(server.paused, undefined)
  assert.deepEqual(dap.bodiesOf('continued'), [
    { threadId: 2, allThreadsContinued: false },
  ])
  await assert.rejects(
    dap.request('continue', { threadId: 2 }),
    new Error('PHP is not paused.'),
  )
})

// Value: protects=a PHP that is killed at its pause ends the run although a process it forked still holds its connection; fails_when=the run waits for a pause nobody can continue; no_claim=who killed it.
test('PHP that ends at its pause ends the run, also when its connection stays open', async (context) => {
  // Arrange
  const { connectRunner, stopped, ended, endProgram } =
    await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12, IN_TEST)
  await stopped(1)

  // Act
  endProgram()
  const outcome = await ended()

  // Assert
  assert.deepEqual(outcome, { kind: 'ended', exitCode: 0, isEndUnseen: true })
})

// Value: protects=a PHP that was killed or crashed ends the run with its own code, and the learner is told that a stop may have been run over unseen; fails_when=it reads as a lost connection or as an ordinary end; no_claim=the words.
test('PHP that ends within a second of a closed connection ends the run unseen', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { told, connectRunner, ended, endProgram, server, serverHasHeard } =
    await startPhpServer(context)
  const php = await connectRunner()

  // Act
  php.die()
  await serverHasHeard()
  endProgram()
  await untilTrue(() => isProcessGone(server.pid!), 'the exit of PHP')
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()
  const outcome = await ended()

  // Assert
  assert.deepEqual(outcome, { kind: 'ended', exitCode: 0, isEndUnseen: true })
  assert.deepEqual(told.order, [
    'contact',
    'outcome ended',
    'exited',
    'terminated',
  ])
})

// Value: protects=a test that runs on without its debugger is ended and told once, as lost, also when PHP then ends with 0; fails_when=it is told as passed, twice, or not ended; no_claim=what was recorded before.
test('a connection that is lost while PHP lives on ends the run as lost, once', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { told, connectRunner, ended, server, serverHasHeard } =
    await startPhpServer(context, { args: ['politely'] })
  const php = await connectRunner()

  // Act
  php.die()
  await serverHasHeard()
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()
  const outcome = await ended()

  // Assert
  assert.deepEqual(outcome, { kind: 'connection-lost' })
  assert.deepEqual(told.order, [
    'contact',
    'outcome connection-lost',
    'terminated',
  ])
  assert.equal(isProcessGone(server.pid!), true)
})

// Value: protects=an isolated test that runs on without its debugger is no silent pass; fails_when=its lost connection is passed over; no_claim=the runner's (test above).
test('a lost isolated test ends the run as lost', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const {
    connect,
    connectRunner,
    ended,
    otherProcesses,
    stopped,
    serverHasHeard,
  } = await startPhpServer(context)
  await connectRunner()
  const isolated = await connect({ processId: otherProcesses[0]! })
  isolated.test = CHOSEN
  await untilTrue(() => isolated.runsBy, 'the isolated test goes on')
  isolated.breakAt(CART, 12, ISOLATED)
  await stopped(1)

  // Act
  isolated.die()
  await serverHasHeard()
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()

  // Assert
  assert.deepEqual(await ended(), { kind: 'connection-lost' })
})

// Value: protects=another process of the run that loses its debugger, or an isolated test that was killed, does not end the test: libraries end a fork with SIGKILL; fails_when=its closed connection ends the run as lost, or is told; no_claim=an isolated test that runs on (test above).
for (const [what, isIsolated] of [
  ['a fork that lives on', false],
  ['an isolated test that was killed', true],
] as const)
  test(`the closed connection of ${what} does not end the run`, async (context) => {
    // Arrange
    context.mock.timers.enable({ apis: ['setTimeout'] })
    const {
      dap,
      connect,
      connectRunner,
      ended,
      endProgram,
      otherProcesses,
      stopped,
      serverHasHeard,
    } = await startPhpServer(context)
    const php = await connectRunner()
    const processId = otherProcesses[0]!
    const other = await connect({
      processId,
      stack: isIsolated ? [] : IN_TEST,
    })
    other.test = CHOSEN
    await untilTrue(() => other.runsBy, 'the other process goes on')
    if (isIsolated) {
      other.breakAt(CART, 12, ISOLATED)
      await stopped(1)
      process.kill(processId, 'SIGKILL')
      await untilTrue(() => isProcessGone(processId), 'the end of the test')
    }

    // Act
    other.die()
    await serverHasHeard()
    context.mock.timers.tick(1_000)
    context.mock.timers.reset()
    // Longer than the look at the process takes, which the server gives no sign of.
    await isProcessRunning(processId)
    await serverHasHeard()
    php.stopping()
    await untilTrue(() => php.runsBy, 'PHP may end')
    php.die()
    endProgram()

    // Assert
    assert.deepEqual(await ended(), { kind: 'ended', exitCode: 0 })
    assert.deepEqual(consoleOf(dap), [])
  })

// Value: protects=a run has one end, the first cause: a Stop while Codebook ends a lost run does not make it a stopped one; fails_when=the later cause is told; no_claim=the run's own time limits.
test('Stop while a lost run is ended does not change its end', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { dap, told, connectRunner, ended, serverHasHeard } =
    await startPhpServer(context)
  const php = await connectRunner()
  php.die()
  await serverHasHeard()

  // Act
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()
  await dap.request('terminate')
  const outcome = await ended()

  // Assert
  assert.deepEqual(outcome, { kind: 'connection-lost' })
  assert.equal(told.outcomes.length, 1)
})

// Value: protects=Stop ends the test and every program of its process group, at a pause and while it runs, tells one end, and the Debug Console promises no more; fails_when=a process is left, a pause stays, the end is told twice, or the sentence speaks of everything the test started; no_claim=a program that ignores SIGTERM (bashScriptStop.test.ts has it for the shared owner).
for (const isPaused of [true, false])
  test(`Stop ${isPaused ? 'at a pause' : 'while PHP runs'} leaves no process`, async (context) => {
    // Arrange
    const { dap, told, server, connectRunner, stopped, ended, otherProcesses } =
      await startPhpServer(context)
    const php = await connectRunner()
    if (isPaused) {
      php.breakAt(CART, 12, IN_TEST)
      await stopped(1)
    }

    // Act
    await dap.request('terminate')
    const outcome = await ended()
    await dap.request('disconnect')

    // Assert
    assert.deepEqual(outcome, { kind: 'stopped', exitCode: 143 })
    assert.deepEqual(told.order, ['contact', 'outcome stopped', 'terminated'])
    assert.equal(server.paused, undefined)
    assert.equal(server.isTreeGone(), true)
    assert.deepEqual([server.pid!, ...otherProcesses].map(isProcessGone), [
      true,
      true,
      true,
    ])
    assert.deepEqual(consoleOf(dap), [
      'Codebook sent SIGTERM to PHP and to every program of its process group; what is left there after 5 seconds is killed. A program that the test put into a session of its own runs on.',
    ])
  })

// Value: protects=PHP is told by the signal, not by its connection: one that closes first would let it run on without a debugger; fails_when=the connection of a running PHP closes before the signal ended it; no_claim=nothing more.
test('Stop closes no connection before PHP has ended', async (context) => {
  // Arrange
  const { dap, server, connectRunner, ended } = await startPhpServer(context)
  const php = await connectRunner()
  let wasGoneAtClose: boolean | undefined
  php.socket.once('close', () => {
    wasGoneAtClose = isProcessGone(server.pid!)
  })

  // Act
  await dap.request('terminate')
  await ended()
  await untilTrue(() => php.isClosed, 'the connection closed')

  // Assert
  assert.equal(wasGoneAtClose, true)
})

// Value: protects=a run stopped before PHP was started starts nothing, and says so; fails_when=PHP starts after the stop, or a code is made up; no_claim=a stop before the launch.
test('Stop before PHP was started starts nothing', async (context) => {
  // Arrange
  const asked = defer<void>()
  const written = defer<string>()
  const outcomes: unknown[] = []
  const server = new PhpDebugServer({
    php: process.execPath,
    connectionToken: TOKEN,
    writeSettings: () => {
      asked.resolve()
      return written.promise
    },
    onStarted: () => assert.fail('PHP was started'),
    shownName: 'CartTest::testTotal',
    projectRoot: '/shop',
    stops: [],
    hasChanged: () => false,
    test: CHOSEN,
    createReader: standInReader,
    mask: {
      hide: (text) => text,
      hidePath: (text) => text,
      knownOutput: {
        mask: (text) => text,
        holdback: () => 0,
        onWithheld: () => undefined,
      },
    },
    onContact: () => undefined,
    onPassed: () => undefined,
    onOutcome: (outcome) => outcomes.push(outcome),
  })
  context.after(() => server.signalTree('SIGKILL'))
  const dap = dapClientOf(server)
  await dap.request('initialize')
  await dap.request('launch', { args: [], cwd: '/', env: {} })
  const configured = assert.rejects(
    dap.request('configurationDone'),
    new Error('The run was stopped before the program started.'),
  )
  await asked.promise

  // Act
  await dap.request('terminate')
  written.resolve('/run')

  // Assert
  await configured
  assert.deepEqual(outcomes, [{ kind: 'stopped' }])
  assert.equal(server.pid, undefined)
  assert.equal(server.isTreeGone(), true)
})

// Value: protects=a PHP whose Xdebug never connects ends the run after ten seconds with what PHP wrote, its secrets masked; fails_when=the run waits on, quotes a secret, or leaves PHP running; no_claim=the words of the refusal.
test('no contact within ten seconds ends the run with PHP’s first lines', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { dap, told, server, ended } = await startPhpServer(context, {
    args: [
      'says',
      'hunter2 one',
      'two',
      'three',
      'four',
      'five',
      'six',
      'seven',
    ],
  })
  await untilTrue(() => outputOf(dap).includes('five'), 'what PHP wrote')

  // Act
  context.mock.timers.tick(10_000)
  context.mock.timers.reset()
  const outcome = await ended()

  // Assert
  assert.equal(outcome.kind, 'no-contact')
  assert.deepEqual(
    outcome.kind === 'no-contact' && outcome.firstLines.split('\n').slice(1),
    ['[masked] one', 'two', 'three', 'four'],
  )
  assert.deepEqual(told.order, ['outcome no-contact', 'terminated'])
  assert.equal(server.isTreeGone(), true)
})

// Value: protects=a PHP that ends before Xdebug connected is no result of the test; fails_when=its exit code is told as one; no_claim=why Xdebug did not connect.
test('PHP that ends before the contact gives no result', async (context) => {
  // Arrange
  const { told, ended, endProgram } = await startPhpServer(context)

  // Act
  endProgram()
  const outcome = await ended()

  // Assert
  assert.equal(outcome.kind, 'no-contact')
  assert.equal(outcome.exitCode, 0)
  assert.deepEqual(told.order, ['outcome no-contact', 'terminated'])
})

// Value: protects=an Xdebug that cannot say where breakpoints stand does not run the test unseen; fails_when=PHP goes on, or the run ends without a reason in the Debug Console; no_claim=which Xdebug that is.
test('an Xdebug without a needed feature runs nothing', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { dap, connect, ended, serverHasHeard } = await startPhpServer(context)

  // Act
  const php = await connect({ refusedFeature: 'resolved_breakpoints' })
  await untilTrue(() => consoleOf(dap).length > 0, 'the reason')
  await serverHasHeard()
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()
  const outcome = await ended()

  // Assert
  assert.equal(outcome.kind, 'no-contact')
  assert.equal(php.runsBy, undefined)
  assert.match(
    consoleOf(dap)[0] ?? '',
    /^Codebook cannot follow PHP process \d+ any more: Error: This Xdebug does not know the feature "resolved_breakpoints"\.$/,
  )
})

// Value: protects=the learner sees the first own frame of a deep stack at once: the editor folds a row of frames that belong to packages; fails_when=a package's frame stands like an own one, an own one is folded, or the frame PHP is paused in is folded and the editor opens its caller; no_claim=how each editor draws it.
test('frames of packages stand back, but never the paused one', async (context) => {
  // Arrange
  const pipeline = '/shop/vendor/laravel/framework/src/Pipeline.php'
  const { dap, connectRunner, stopped } = await startPhpServer(context, {
    stops: [{ index: 0, realPath: pipeline, line: 133 }],
  })
  const php = await connectRunner()
  php.breakAt(pipeline, 133, [
    { where: 'array_reduce', path: pipeline, line: 130 },
    {
      where: 'Tests\\CartTest->testTotal',
      path: '/shop/tests/CartTest.php',
      line: 8,
    },
    {
      where: 'PHPUnit\\run',
      path: '/shop/.phpunit/phpunit-9.6-0/run.php',
      line: 4,
    },
    { where: '{main}', path: '/opt/tools/prepend.php', line: 1 },
  ])
  await stopped(1)

  // Act
  const all = await dap.request<DebugProtocol.StackTraceResponse['body']>(
    'stackTrace',
    { threadId: 1 },
  )
  const part = await dap.request<DebugProtocol.StackTraceResponse['body']>(
    'stackTrace',
    { threadId: 1, startFrame: 1, levels: 2 },
  )

  // Assert
  assert.equal(all.totalFrames, 5)
  assert.deepEqual(all.stackFrames, [
    {
      id: 1,
      name: 'Shop\\Cart->total',
      line: 133,
      column: 1,
      source: { path: pipeline },
    },
    {
      id: 2,
      name: 'array_reduce',
      line: 130,
      column: 1,
      source: {
        path: pipeline,
        presentationHint: 'deemphasize',
        origin: 'below vendor/',
      },
      presentationHint: 'subtle',
    },
    {
      id: 3,
      name: 'Tests\\CartTest->testTotal',
      line: 8,
      column: 1,
      source: { path: '/shop/tests/CartTest.php' },
    },
    {
      id: 4,
      name: 'PHPUnit\\run',
      line: 4,
      column: 1,
      source: {
        path: '/shop/.phpunit/phpunit-9.6-0/run.php',
        presentationHint: 'deemphasize',
        origin: 'below .phpunit/',
      },
      presentationHint: 'subtle',
    },
    {
      id: 5,
      name: '{main}',
      line: 1,
      column: 1,
      source: {
        path: '/opt/tools/prepend.php',
        presentationHint: 'deemphasize',
        origin: 'outside the project',
      },
      presentationHint: 'subtle',
    },
  ])
  assert.deepEqual(
    part.stackFrames.map(({ id }) => id),
    [2, 3],
  )
  assert.equal(part.totalFrames, 5)
})

// Value: protects=the Variables view opens the locals of the paused frame and the arguments of a caller, member by member; fails_when=a frame shows another one's, or a value of an earlier pause opens; no_claim=what the real reader gives.
test('the values of a frame open one level at a time', async (context) => {
  // Arrange
  const { dap, connectRunner, stopped } = await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12, IN_TEST)
  await stopped(1)
  const read = async (variablesReference: number) =>
    (
      await dap.request<DebugProtocol.VariablesResponse['body']>('variables', {
        variablesReference,
      })
    ).variables

  // Act
  const scopesOf = async (frameId: number) =>
    (
      await dap.request<DebugProtocol.ScopesResponse['body']>('scopes', {
        frameId,
      })
    ).scopes
  const [locals] = await scopesOf(1)
  const [passed] = await scopesOf(2)
  const variables = await read(locals!.variablesReference)
  const members = await read(variables[0]!.variablesReference)
  const callers = await read(passed!.variablesReference)

  // Assert
  assert.equal(locals!.name, 'Locals')
  assert.equal(passed!.name, 'Arguments')
  assert.deepEqual(
    variables.map(({ name, value, type }) => `${name} ${type} ${value}`),
    ['$items array array(1)', '$level int 0'],
  )
  assert.deepEqual(members, [
    { name: '[0]', value: "'tea'", type: 'string', variablesReference: 0 },
  ])
  assert.equal(callers[1]?.value, '1')
  await assert.rejects(
    read(99),
    new Error('This value belongs to an earlier pause.'),
  )
})

// Value: protects=the learner reads what to do instead of a request that does nothing; fails_when=a request is answered as if it had worked; no_claim=`evaluate`, which the run refuses before.
test('requests PHP cannot serve are answered with a sentence', async (context) => {
  // Arrange
  const { dap } = await startPhpServer(context)

  // Act / Assert
  await assert.rejects(
    dap.request('pause', { threadId: 1 }),
    new Error(
      'Codebook cannot pause PHP between breakpoints. Stop the run, or wait for its next breakpoint.',
    ),
  )
  await assert.rejects(
    dap.request('setVariable'),
    new Error("Codebook's PHP debugger does not answer setVariable."),
  )
})
