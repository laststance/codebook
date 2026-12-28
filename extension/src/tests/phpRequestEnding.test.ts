import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PhpHitVerdict } from '../laravelRunTypes'
import { isProcessGone } from '../utils/isProcessGone'

import { consoleOf } from './utils/dapClientOf'
import { defer } from './utils/defer'
import {
  PAUSE_FOR_POST,
  STAMPS,
  startPhpRequestServer,
  STORE,
} from './utils/phpRequestHarness'
import { untilTrue } from './utils/untilTrue'

// Value: protects=Stop at a pause ends the request where it stands: what the learner's press asked for is not written behind their back; fails_when=a connection closes, or PHP is told to go on, before the signal ended it, or a worker is left with the port; no_claim=a real PHP (phpRequestOnPhp.test.ts).
test('Stop at a pause lets no request go on and leaves no worker', async (context) => {
  // Arrange
  const { server, dap, told, connectRequest, stopped, ended, otherProcesses } =
    await startPhpRequestServer(context)
  const php = await connectRequest({ processId: otherProcesses[0]! })
  php.breakAt(STORE, 33)
  await stopped(1)
  let wereGoneAtClose: boolean[] | undefined
  php.socket.once('close', () => {
    wereGoneAtClose = [server.pid!, ...otherProcesses].map(isProcessGone)
  })

  // Act
  await dap.request('terminate')
  const outcome = await ended()
  await untilTrue(() => wereGoneAtClose, 'the connection closed')

  // Assert
  assert.deepEqual(outcome, { kind: 'stopped', exitCode: 143 })
  assert.deepEqual(wereGoneAtClose, [true, true, true])
  assert.equal(php.runsBy, undefined)
  assert.equal(told.outcomes.length, 1)
  assert.deepEqual(consoleOf(dap), [
    'Codebook sent SIGTERM to PHP and to every program of its process group; what is left there after 5 seconds is killed. A program that the application put into a session of its own runs on.',
  ])
})

// Value: protects=a request that connects, or is judged, while the run ends stands there until the signal ends it; fails_when=it is told to go on, or loses its debugger and runs on; no_claim=how long a program takes to end.
for (const [what, isJudged] of [
  ['connects', false],
  ['is judged', true],
] as const)
  test(`a request that ${what} while the run ends does not run on`, async (context) => {
    // Arrange
    const verdict = defer<PhpHitVerdict>()
    const {
      server,
      dap,
      told,
      connect,
      connectRequest,
      ended,
      serverHasHeard,
    } = await startPhpRequestServer(context, {
      judgeHit: () => verdict.promise,
    })
    const php = isJudged ? await connectRequest() : await connect()
    if (isJudged) {
      php.breakAt(STORE, 33)
      await untilTrue(
        () => told.order.includes(`judge 0 ${STAMPS[0]}`),
        'the judge',
      )
    } else {
      // It is not the page's, so nobody but the end holds it.
      php.answersReader = false
      await untilTrue(
        () => php.commands.at(-1)?.name === 'eval',
        'the question',
      )
    }
    const asked = php.commands.length
    const { kill } = process
    // The signal takes its time.
    const signals = context.mock.method(
      process,
      'kill',
      (pid: number, signal?: string | number) =>
        pid > 0 ? kill.call(process, pid, signal) : true,
    )

    // Act
    await dap.request('terminate')
    verdict.resolve(PAUSE_FOR_POST)
    php.answersReader = true
    if (!isJudged) php.answerLast()
    await serverHasHeard()
    const commandsAfterEnd = php.commands.slice(asked)
    const wasClosed = php.isClosed
    signals.mock.restore()
    server.signalTree('SIGKILL')
    await ended()

    // Assert
    assert.deepEqual(commandsAfterEnd, [])
    assert.equal(wasClosed, false)
  })

// Value: protects=a request that dies at its pause ends the run, told once as lost, since the learner would look at nothing; fails_when=the run waits for ever, reads as if the learner had let PHP go on, or a worker is left; no_claim=why it died.
test('a request that is lost at its pause ends the run as lost', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const {
    server,
    dap,
    connectRequest,
    stopped,
    ended,
    serverHasHeard,
    otherProcesses,
  } = await startPhpRequestServer(context)
  const php = await connectRequest({ processId: otherProcesses[0]! })
  php.breakAt(STORE, 33)
  await stopped(1)

  // Act
  php.die()
  await serverHasHeard()
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()

  // Assert
  assert.deepEqual(await ended(), { kind: 'connection-lost' })
  assert.deepEqual(dap.bodiesOf('continued'), [])
  assert.deepEqual([server.pid!, ...otherProcesses].map(isProcessGone), [
    true,
    true,
    true,
  ])
})

// Value: protects=a request that dies while it runs is the application's own matter: the server lives on and the next request pauses; fails_when=the run ends, or something is said about it; no_claim=what the page shows then.
test('a request that is lost while it runs leaves the server and the stop as they are', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { told, dap, connectRequest, stopped, serverHasHeard } =
    await startPhpRequestServer(context)
  const crashed = await connectRequest()

  // Act
  crashed.die()
  await serverHasHeard()
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()
  const next = await connectRequest({ stamp: STAMPS[1] })
  next.breakAt(STORE, 33)
  await stopped(1)

  // Assert
  assert.deepEqual(told.outcomes, [])
  assert.deepEqual(consoleOf(dap), [])
})

// Value: protects=a request that is gone when its verdict comes takes no stop from the next one; fails_when=the stop is spent on it and the learner's press runs over it; no_claim=nothing more.
test('a request that dies while it is judged does not use the stop up', async (context) => {
  // Arrange
  const verdict = defer<PhpHitVerdict>()
  const { server, told, connectRequest, stopped, serverHasHeard } =
    await startPhpRequestServer(context, { judgeHit: () => verdict.promise })
  const crashed = await connectRequest()
  crashed.breakAt(STORE, 33)
  await untilTrue(
    () => told.order.includes(`judge 0 ${STAMPS[0]}`),
    'the judge',
  )
  crashed.die()
  await serverHasHeard()

  // Act
  verdict.resolve(PAUSE_FOR_POST)
  const next = await connectRequest({ stamp: STAMPS[1] })
  next.breakAt(STORE, 33)
  await stopped(1)

  // Assert
  assert.equal(server.paused?.php.stamp, STAMPS[1])
})

// Value: protects=PHP's server that ends by itself takes its workers along at once, also one that stands at a stop: a worker would keep the port and serve on; fails_when=the end waits for the pause or for the output that the workers hold open, or reads as a lost request; no_claim=a real PHP (phpRequestOnPhp.test.ts).
test('a server that ends by itself takes a paused worker along', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { told, connectRequest, stopped, ended, endLeader, otherProcesses } =
    await startPhpRequestServer(context)
  const php = await connectRequest({ processId: otherProcesses[0]! })
  php.breakAt(STORE, 33)
  await stopped(1)

  // Act: no timer of the end runs, so what the end waits for shows.
  endLeader()
  await untilTrue(() => otherProcesses.every(isProcessGone), 'the workers')
  php.die()
  context.mock.timers.tick(1_000)
  context.mock.timers.reset()
  const outcome = await ended()

  // Assert
  assert.deepEqual(outcome, { kind: 'ended', exitCode: 0 })
  assert.deepEqual(told.order.slice(-3), [
    'outcome ended',
    'exited',
    'terminated',
  ])
})

// Value: protects=a request that stands at its stop in a server nobody could end does not run on: the learner's data stays as it is until its process ends, and the run is told which group is left; fails_when=its connection closes with the run's end, or the group is not named; no_claim=how a program outlives SIGKILL.
test('a paused request that outlives the end of the run does not run on', async (context) => {
  // Arrange
  const { server, told, connectRequest, stopped, ended, endLeader } =
    await startPhpRequestServer(context)
  const php = await connectRequest()
  php.breakAt(STORE, 33)
  await stopped(1)
  const { kill } = process
  // The system takes signals to the group and ends nothing.
  const signals = context.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number) =>
      pid > 0 ? kill.call(process, pid, signal) : true,
  )

  // Act
  endLeader()
  await ended()
  signals.mock.restore()

  // Assert
  assert.deepEqual(told.outcomes, [{ kind: 'ended', exitCode: 0 }])
  assert.deepEqual(told.leftGroups, [server.pid])
  assert.equal(php.isClosed, false)
  assert.equal(php.runsBy, undefined)
})
