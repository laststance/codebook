import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PhpDebugServer } from '../phpDebugServer'
import { isProcessGone } from '../utils/isProcessGone'
import { isProcessRunning } from '../utils/isProcessRunning'

import { consoleOf, dapClientOf } from './utils/dapClientOf'
import {
  CART,
  nothingTold,
  phpTargetOf,
  type PhpServerHarness,
  startPhpServer,
} from './utils/phpServerHarness'
import { untilTrue } from './utils/untilTrue'

/** Lets a played PHP run its last statement and close its connection, as PHP does before it connects again. */
async function finishes(
  php: Awaited<ReturnType<PhpServerHarness['connect']>>,
): Promise<void> {
  php.stopping()
  await untilTrue(() => php.runsBy, 'PHP may end')
  php.die()
}

// Value: protects=a test pauses behind a preload script of the learner's php.ini, which connects before it from the same process; fails_when=the test's own connection is refused, or it takes no pause as PHPUnit's process; no_claim=a real preload (phpUnderXdebug.test.ts).
test('a stop pauses in a test that follows a preload script in the same process', async (context) => {
  // Arrange
  const { dap, told, server, connectRunner, stopped, ended, endProgram } =
    await startPhpServer(context)
  const preload = await connectRunner()
  await finishes(preload)

  // Act
  const php = await connectRunner()
  php.breakAt(CART, 12)
  const { threadId } = await stopped(1)
  const { process } = server.paused!
  await dap.request('continue', { threadId })
  await untilTrue(() => php.runsBy, 'PHP goes on')
  await finishes(php)
  endProgram()

  // Assert
  assert.equal(threadId, 1)
  assert.deepEqual(process, { processId: server.pid, role: 'runner' })
  assert.deepEqual(await ended(), { kind: 'ended', exitCode: 0 })
  assert.deepEqual(told.order, [
    'contact',
    'outcome ended',
    'exited',
    'terminated',
  ])
})

// Value: protects=a test that is killed behind a preload script is not told as one that ended in sight; fails_when=the end of the preload script stands for the test's; no_claim=who killed it.
test('the end of a preload script does not stand for the test’s own', async (context) => {
  // Arrange
  const { connectRunner, stopped, ended, endProgram } =
    await startPhpServer(context)
  await finishes(await connectRunner())
  const php = await connectRunner()
  php.breakAt(CART, 12)
  await stopped(1)

  // Act
  endProgram()

  // Assert
  assert.deepEqual(await ended(), {
    kind: 'ended',
    exitCode: 0,
    isEndUnseen: true,
  })
})

// Value: protects=a breakpoint of the learner in a file that `php -S` serves pauses at every request, each of which is a connection of one process, as the README says; fails_when=only the first request pauses, or each one reads as another thread; no_claim=a real `php -S`.
test('the learner’s breakpoint pauses at each request of a server the test started', async (context) => {
  // Arrange
  const { dap, connect, connectRunner, otherProcesses, stopped } =
    await startPhpServer(context, { breakpoints: [[CART, 20]] })
  await connectRunner()
  const threadIds: number[] = []

  // Act
  for (const count of [1, 2]) {
    const request = await connect({ processId: otherProcesses[0]! })
    await untilTrue(() => request.runsBy, 'the request goes on')
    request.breakAt(CART, 20)
    const { threadId = 0 } = await stopped(count)
    threadIds.push(threadId)
    await dap.request('continue', { threadId })
    await untilTrue(() => request.runsBy, 'the request goes on again')
    await finishes(request)
  }

  // Assert
  assert.deepEqual(threadIds, [2, 2])
})

// Value: protects=a `php` that is a script which asks PHP its version first pauses the test all the same; fails_when=the question counts as PHPUnit's process, so the stop is counted as run over outside the test; no_claim=wrappers that put PHP into another process group (next test).
test('a stop pauses although a wrapper of php asked PHP something first', async (context) => {
  // Arrange
  const { told, server, connect, connectRunner, otherProcesses, stopped } =
    await startPhpServer(context)
  const question = await connect({ processId: otherProcesses[0]! })
  await untilTrue(() => question.runsBy, 'the question goes on')
  await finishes(question)

  // Act
  const php = await connectRunner()
  php.breakAt(CART, 12)
  await stopped(1)

  // Assert
  assert.equal(server.paused?.process.role, 'runner')
  assert.deepEqual(told.passed, [])
})

// Value: protects=a PHP of the run that Codebook cannot follow is told, in the Debug Console and by the run's end: a stop in it may have been run over; fails_when=it gets a command, nobody hears of it, or the end reads as one that was seen; no_claim=another program's connection, of which nothing is said (phpDebugServer.test.ts).
test('a PHP of the run that is not followed is named, and the end says that a stop may be missed', async (context) => {
  // Arrange
  const { dap, connect, connectRunner, ended, endProgram, server } =
    await startPhpServer(context)
  const php = await connectRunner()

  // Act
  const refused = [
    // The test's own process stands in another group.
    await connect({ processId: process.pid }),
    // The runner is connected already.
    await connect(),
  ]
  await untilTrue(
    () => refused.every(({ isClosed }) => isClosed),
    'the refusal',
  )
  await finishes(php)
  endProgram()
  const outcome = await ended()

  // Assert
  assert.deepEqual(
    refused.map(({ commands }) => commands),
    [[], []],
  )
  assert.deepEqual(
    consoleOf(dap).toSorted(),
    [
      `Codebook does not follow PHP process ${process.pid}: it left the process group of the test, so Stop would not end it. It runs on without a pause, and nobody sees whether it runs over a stop.`,
      `Codebook does not follow PHP process ${server.pid}: it connected again while its first connection is open. It runs on without a pause, and nobody sees whether it runs over a stop.`,
    ].toSorted(),
  )
  assert.deepEqual(outcome, { kind: 'ended', exitCode: 0, isEndUnseen: true })
})

// Value: protects=a fork that is killed while it connects is no hole in what was seen; fails_when=it is told as a PHP that runs on; no_claim=who killed it.
test('a PHP that ends while it connects is not told as one that runs on', async (context) => {
  // Arrange
  const { dap, connect, connectRunner, ended, endProgram, serverHasHeard } =
    await startPhpServer(context)
  const php = await connectRunner()

  // Act
  const killed = await connect({ processId: process.pid })
  killed.die()
  // Longer than the look at its group takes, which the server gives no sign of.
  await isProcessRunning(process.pid)
  await isProcessRunning(process.pid)
  await serverHasHeard()
  await finishes(php)
  endProgram()

  // Assert
  assert.deepEqual(await ended(), { kind: 'ended', exitCode: 0 })
  assert.deepEqual(consoleOf(dap), [])
})

// Value: protects=a PHP the test started that Codebook had to let go may be an isolated test, so the end says that a stop may be missed; fails_when=the end reads as one that was seen; no_claim=the runner, whose loss ends the run (phpDebugServer.test.ts).
test('the end says that a stop may be missed when a PHP could not be followed any more', async (context) => {
  // Arrange
  const { dap, connect, connectRunner, ended, endProgram, otherProcesses } =
    await startPhpServer(context)
  const php = await connectRunner()

  // Act
  const other = await connect({
    processId: otherProcesses[0]!,
    refusedFeature: 'resolved_breakpoints',
  })
  await untilTrue(() => other.isClosed, 'its connection is given up')
  await finishes(php)
  endProgram()

  // Assert
  assert.deepEqual(await ended(), {
    kind: 'ended',
    exitCode: 0,
    isEndUnseen: true,
  })
  assert.deepEqual(consoleOf(dap), [
    `Codebook cannot follow PHP process ${otherProcesses[0]} any more: Error: This Xdebug does not know the feature "resolved_breakpoints".`,
  ])
})

// Value: protects=a PHP that runs another PHP in its place (`pcntl_exec`) is seen from its first statement on, so the run goes on; fails_when=the run ends as lost a second later, or the new PHP takes no pause; no_claim=a real exec.
test('a process that starts anew after its connection closed is not lost', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { told, connectRunner, stopped, serverHasHeard } =
    await startPhpServer(context)
  const first = await connectRunner()
  first.die()
  await serverHasHeard()

  // Act
  const second = await connectRunner()
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()
  second.breakAt(CART, 12)
  await stopped(1)

  // Assert
  assert.deepEqual(told.outcomes, [])
})

// Value: protects=a PHP that lost its debugger and comes back in the middle of its work ran on unseen, so the run ends as lost; fails_when=its new connection hides the gap; no_claim=why it connects again.
test('a process that comes back in the middle of its stack is lost all the same', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { connect, connectRunner, ended, server, serverHasHeard } =
    await startPhpServer(context, { args: ['politely'] })
  const php = await connectRunner()
  php.die()
  await serverHasHeard()

  // Act
  const back = await connect({
    stack: [{ where: 'Shop\\Cart->total', path: CART, line: 9 }],
  })
  await untilTrue(() => back.runsBy, 'it goes on')
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()

  // Assert
  assert.deepEqual(await ended(), { kind: 'connection-lost' })
  assert.equal(isProcessGone(server.pid!), true)
})

// Value: protects=a PHP that never started is told as that, with the system's sentence and no secret in it: nothing of the test ran; fails_when=it reads as a PHP that ran without its debugger; no_claim=the run's words.
for (const [what, differs, reason] of [
  [
    'whose settings cannot be written',
    {
      writeSettings: async (): Promise<string> => {
        throw new Error('ENOSPC: no space left on device, open hunter2.ini')
      },
    },
    'ENOSPC: no space left on device, open [masked].ini',
  ],
  [
    'that is gone from its place',
    { php: '/nowhere/php' },
    'spawn /nowhere/php ENOENT',
  ],
] as const)
  test(`a PHP ${what} is told as not started`, async () => {
    // Arrange
    const told = nothingTold()
    const server = new PhpDebugServer(phpTargetOf(told, differs))
    const dap = dapClientOf(server)
    await dap.request('initialize')
    await dap.request('launch', { args: [], cwd: '/', env: {} })

    // Act
    await dap.request('configurationDone').catch(() => undefined)
    await untilTrue(() => told.outcomes.length > 0, 'the outcome')

    // Assert
    assert.deepEqual(told.outcomes, [{ kind: 'not-started', reason }])
    assert.equal(told.startedAs.length, 0)
    assert.equal(server.isTreeGone(), true)
  })

// Value: protects=a PHP that is paused in a group nobody could end stays where it stands: closed, its connection would let it run on and write, before anyone knows that it is left; fails_when=its connection closes with the end, it is told to go on, or a value asked for keeps the run waiting; no_claim=how a program outlives SIGKILL.
test('a paused PHP that outlives the end of the run does not run on', async (context) => {
  // Arrange
  const { told, server, connectRunner, stopped, ended, endProgram } =
    await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12)
  await stopped(1)
  php.answersReader = false
  const open = server.paused!.reader.runningTest().catch(String)
  const { kill } = process
  // The system takes signals to the group and ends nothing.
  const signals = context.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number) =>
      pid > 0 ? kill.call(process, pid, signal) : true,
  )

  // Act
  endProgram()
  const outcome = await ended()
  const answer = await open
  signals.mock.restore()

  // Assert
  assert.deepEqual(outcome, {
    kind: 'ended',
    exitCode: 0,
    isEndUnseen: true,
    leftGroup: server.pid,
  })
  assert.equal(told.order.at(-1), 'terminated')
  assert.equal(answer, 'Error: The run is over.')
  assert.equal(php.isClosed, false)
  assert.equal(php.runsBy, undefined)
})
