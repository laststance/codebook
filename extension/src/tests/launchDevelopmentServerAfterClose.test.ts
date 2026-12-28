import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import * as isEndpointClosedModule from '../runtimeSupport/utils/isEndpointClosed'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { launchDevelopmentServer } from '../utils/launchDevelopmentServer'
import { ownedDevelopmentPortState } from '../utils/ownedDevelopmentPorts'
import * as sendGroupSignalModule from '../utils/sendGroupSignal'
import { systemErrorCode } from '../utils/systemErrorCode'

import { endProcessesAfter } from './utils/endProcessesAfter'
import { freeLoopbackPort } from './utils/freeLoopbackPort'
import { occupyPort } from './utils/occupyPort'

/** The real `process.kill`, kept before a test replaces it. */
const realKill = process.kill.bind(process)

/** Launches a Node process, one that only waits unless a script is given, with an `afterClose` the test observes. */
function launchWaiting(
  afterClose: () => Promise<void>,
  { script = 'setInterval(() => {}, 1000)', port = 0 } = {},
) {
  return launchDevelopmentServer(
    process.cwd(),
    process.execPath,
    () => undefined,
    false,
    port,
    {
      arguments: ['-e', script],
      environment: { PATH: process.env.PATH },
      name: 'Stub',
      afterClose,
    },
  )
}

/** Ends the server's group with the test, also when the close or an assertion fails. */
function endServerAfter(
  context: TestContext,
  app: ReturnType<typeof launchWaiting>,
): void {
  const heldPids = (): number[] => (app.pid === undefined ? [] : [app.pid])
  endProcessesAfter(context, heldPids, { group: true, held: heldPids })
}

/** From now on the ended server's number belongs to another program that runs: every signal and look sent to it is kept and answered as a living group answers. */
function giveNumberToAnotherProgram(
  context: TestContext,
  processGroup: number,
): (string | number | undefined)[] {
  const received: (string | number | undefined)[] = []
  context.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      if (pid !== -processGroup) return realKill(pid, signal)
      received.push(signal)
      return true
    },
  )
  return received
}

test('a failed stop still removes the files the server left behind and reports the stop failure', async (context) => {
  // Arrange
  let afterCloseCalls = 0
  const app = launchWaiting(async () => {
    afterCloseCalls += 1
    throw new Error('cleanup failed too')
  })
  endServerAfter(context, app)
  const realSignal = sendGroupSignalModule.sendGroupSignal
  const signalMock = context.mock.method(
    sendGroupSignalModule,
    'sendGroupSignal',
    () => {
      throw new Error('signal delivery failed')
    },
  )
  // Act
  const outcome = await app.close().then(
    () => undefined,
    (cause: unknown) => cause,
  )
  signalMock.mock.restore()
  // The process is still owned: release it for real, so the stop the test mocked away does happen.
  realSignal(app.pid!, 'SIGKILL')
  // Assert
  assert.ok(outcome instanceof Error)
  assert.equal(outcome.message, 'signal delivery failed')
  assert.equal(afterCloseCalls, 1)
})

// Value: protects=a child killed by a signal (OOM kill) is reported as exited with its signal; fails_when=assertRunning keeps returning while exitCode is null; no_claim=the Next library redirect wait or the real OOM killer
test('a server killed by a signal is reported as exited naming the signal', async (context) => {
  // Arrange
  const app = launchWaiting(async () => undefined)
  endServerAfter(context, app)
  app.assertRunning()
  // Act
  process.kill(app.pid!, 'SIGKILL')
  const deadline = Date.now() + 10_000
  let failure: unknown
  while (failure === undefined && Date.now() < deadline) {
    try {
      app.assertRunning()
      await new Promise((resolve) => setImmediate(resolve))
    } catch (cause) {
      failure = cause
    }
  }
  const listenerFailure = await app
    .listening(new AbortController().signal)
    .then(
      () => undefined,
      (cause: unknown) => cause,
    )
  // Assert
  assert.ok(failure instanceof Error)
  assert.match(failure.message, /^Application exited: signal SIGKILL: /)
  assert.ok(listenerFailure instanceof Error)
  assert.match(listenerFailure.message, /^Application exited: signal SIGKILL: /)
})

// Value: protects=a program that got the ended server's number later is never signalled, and not looked at either, when Stop has to be repeated; fails_when=a second close signals after the group was seen gone; no_claim=a number the system really gave to another program (the answer of a living group stands in for it)
test('a repeated Stop leaves a program alone that got the number of the ended server', async (context) => {
  // Arrange
  let cleanups = 0
  const app = launchWaiting(async () => {
    cleanups += 1
    if (cleanups === 1) throw new Error('the folder is busy')
  })
  endServerAfter(context, app)
  // The server ends here, and only the step after it fails.
  await assert.rejects(app.close(), /the folder is busy/)
  const received = giveNumberToAnotherProgram(context, app.pid!)
  // Act
  await app.close()
  // Assert
  assert.deepEqual(received, [])
  assert.equal(cleanups, 2)
})

// Value: protects=Stop of a run whose server crashed long ago ends no program that got its number since; fails_when=the first close signals a group that was gone before it; no_claim=a number given away within the 50 ms before the watch looks
test('a Stop after the server crashed leaves a program alone that got its number', async (context) => {
  // Arrange
  let wasSeenGone = false
  const looks = context.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      try {
        return realKill(pid, signal)
      } catch (cause) {
        if (systemErrorCode(cause) === 'ESRCH') wasSeenGone = true
        throw cause
      }
    },
  )
  const app = launchWaiting(async () => undefined, { script: '' })
  endServerAfter(context, app)
  await waitUntil(() => wasSeenGone, 'the look that sees the group gone')
  looks.mock.restore()
  const received = giveNumberToAnotherProgram(context, app.pid!)
  // Act
  await app.close()
  // Assert
  assert.deepEqual(received, [])
})

// Value: protects=a repeated Stop succeeds although another program listens at the port the ended server gave free; fails_when=the listener is asked again after it was seen gone, so Stop waits for the other program and the port stays claimed; no_claim=a port taken before the first Stop saw it free
test('a repeated Stop does not wait for another program that took the free port', async (context) => {
  // Arrange
  const port = await freeLoopbackPort()
  let cleanups = 0
  const app = launchWaiting(
    async () => {
      cleanups += 1
      if (cleanups === 1) throw new Error('the folder is busy')
    },
    {
      port,
      script: `require('node:http').createServer().listen(${port}, '127.0.0.1', () => console.log('Local: http://localhost:${port}'))`,
    },
  )
  endServerAfter(context, app)
  await app.listening(new AbortController().signal)
  await assert.rejects(app.close(), /the folder is busy/)
  const other = await occupyPort(context, port)
  // Act
  await app.close()
  // Assert
  assert.equal(ownedDevelopmentPortState(port), undefined)
  assert.equal(other.listening, true)
})

// Value: protects=files another server wrote after this one ended are not cleaned up by a repeated Stop; fails_when=a cleanup that succeeded after the end runs again because a later look failed; no_claim=which files a cleanup removes
test('a repeated Stop does not clean up again what it already cleaned up after the end', async (context) => {
  // Arrange
  const port = await freeLoopbackPort()
  let cleanups = 0
  const app = launchWaiting(
    async () => {
      cleanups += 1
    },
    {
      port,
      script: `require('node:http').createServer().listen(${port}, '127.0.0.1', () => console.log('Local: http://localhost:${port}'))`,
    },
  )
  endServerAfter(context, app)
  await app.listening(new AbortController().signal)
  const look = context.mock.method(
    isEndpointClosedModule,
    'isEndpointClosed',
    () => {
      throw new Error('the port could not be asked')
    },
  )
  await assert.rejects(app.close(), /the port could not be asked/)
  look.mock.restore()
  // Act
  await app.close()
  // Assert
  assert.equal(cleanups, 1)
})
