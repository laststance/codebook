import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import {
  NodeServerHistorySinkImpl,
  type NodeServerHistorySink,
} from '../nodeServerHistorySink'

import { defer } from './utils/defer'
import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './utils/nodeServerHistoryFixture'
import {
  readyHarness,
  RESPONSE_200,
  sendRequest,
  until,
} from './utils/nodeServerRunHarness'
import { debuggerCapture } from './utils/serverRunCapture'

/** Registers an account with a password the chat made up: the run hides its value, and no answer names another one. */
const REGISTER = {
  method: 'POST',
  path: '/register',
  contentType: 'application/json',
  body: '{"password":"maple-forest-river"}',
} as const

const JSON_BODY = { contentType: 'application/json', body: '{}' } as const

/** A history sink that keeps each report in the order it was written: output with its channel and text, everything else by its name. */
function savedOrder(): { sink: NodeServerHistorySink; saved: string[] } {
  const saved: string[] = []
  const sink = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (...input: unknown[]): void => {
        saved.push(
          name === 'output' ? `${input[1]}: ${input[2]}` : String(name),
        )
      },
  })
  return { sink, saved }
}

/** Starts a run of {@link REGISTER} over a real saved history, and gives what a reloaded window reads of it. */
async function savedRegisterRun(t: TestContext) {
  const { repository } = await openServerRepository(t)
  const header = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
  const writer = await repository.serverHistories.start(header)
  const sink = new NodeServerHistorySinkImpl({
    writer,
    sanitize: (text) => text,
  })
  const harness = await readyHarness({
    useRealOutputCapture: true,
    request: REGISTER,
    history: sink,
    capture: () => debuggerCapture({ line: 14 }),
  })
  // The server's first line waited for its second, too.
  harness.clock.advance(1_000)
  return {
    harness,
    /** Reads the saved entries between the start and the end, the server's first line left out. */
    sealAndRead: async (): Promise<string[]> => {
      await harness.run.stop()
      sink.flush()
      await writer.seal({
        elapsedMs: harness.run.elapsedSinceLaunchMs(),
        reason: 'stopped',
      })
      const { entries } = await repository.serverHistories.read(header.studyId)
      return entries
        .filter(({ type }) => type !== 'source' && type !== 'end')
        .map((entry) =>
          entry.type === 'output'
            ? `${entry.channel}: ${entry.text}`
            : entry.type,
        )
        .filter((entry) => entry !== 'stdout: server log line\n')
    },
  }
}

// protects=what other threads of the server print around a stop, in a run whose output waits for an answer: before the stop, while the debugger reads it, and while the server stands at it; fails_when=the stop is saved ahead of a line that came before it, or behind one that came after; no_claim=which thread prints
test('output around a stop is saved in its place while an answer that names a value is awaited', async () => {
  // Arrange
  const { sink, saved } = savedOrder()
  const harness = await readyHarness({
    useRealOutputCapture: true,
    additionalRequests: [
      { method: 'GET', path: '/cart', carries: { cookies: true } },
    ],
    history: sink,
  })
  await sendRequest(harness, 'first')
  const read = defer<void>()
  harness.debug.captureGate = read.promise

  // Act
  await harness.emitOutput('looks up the cart\n')
  harness.debug.hit(0)
  await harness.emitOutput('the worker is late\n', 'stderr')
  read.resolve()
  const paused = await until(harness, ({ state }) => state === 'paused')
  await harness.emitOutput('the worker goes on\n', 'stderr')
  await harness.emitOutput('the worker is done\n')
  assert.ok(paused.pause)
  await harness.run.continue(paused.pause)
  await harness.emitOutput('cannot save the cart\n', 'stderr')
  const [first] = harness.sender.exchanges
  first?.onSetCookie?.(['cart=k7Q2xW9bL4; Path=/'])
  first?.onHead?.({ status: 500 })
  harness.sender.response.resolve({ ...RESPONSE_200, status: 500 })
  await until(harness, ({ state }) => state === 'responded')
  await harness.run.stop()

  // Assert
  assert.deepEqual(saved, [
    'stdout: server log line\n',
    'openRequest',
    'markRequestSent',
    'stdout: looks up the cart\n',
    'stderr: the worker is late\n',
    'stop',
    'stderr: the worker goes on\n',
    'stdout: the worker is done\n',
    'stopHeld',
    'stderr: cannot save the cart\n',
    'startResponse',
    'response',
  ])
})

// protects=the error in front of the answer it caused, in a run that hides a value: the line's end may still be the beginning of that value, so it waits; fails_when=the answer is saved ahead of the line, or before a second has passed for a value that never becomes whole; no_claim=the real second (the clock is moved by hand)
test('an answer is saved behind the line before it, also when that line ends in the beginning of a value that never becomes whole', async (t) => {
  // Arrange
  const { harness, sealAndRead } = await savedRegisterRun(t)
  await sendRequest(harness)
  await harness.emitOutput('refuses maple-for', 'stderr')
  harness.sender.response.resolve({ ...RESPONSE_200, status: 500 })
  await until(harness, ({ state }) => state === 'responded')

  // Act
  harness.clock.advance(1_000)
  await harness.emitOutput('est-river for good\n', 'stderr')
  harness.clock.advance(1_000)

  // Assert
  assert.deepEqual(await sealAndRead(), [
    'request',
    'request-sent',
    'stderr: refuses [masked]',
    'response',
    'stderr:  for good\n',
  ])
})

// protects=a stop that arrived before the answer and was read after it, while a line between them still waits to be masked; fails_when=the answer is written ahead of the stop, whose history then drops it; no_claim=how long the debugger reads
test('an answer that waited for a stop is saved behind it, although a line still waited between the two', async (t) => {
  // Arrange
  const { harness, sealAndRead } = await savedRegisterRun(t)
  await sendRequest(harness)
  const read = defer<void>()
  harness.debug.captureGate = read.promise
  harness.debug.hit(0)
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, ({ state }) => state === 'responded')
  await harness.emitOutput('closes the account\n')

  // Act
  read.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  harness.clock.advance(1_000)
  await new Promise((resolve) => setImmediate(resolve))

  // Assert
  assert.deepEqual(await sealAndRead(), [
    'request',
    'request-sent',
    'stop',
    'response',
    'stdout: closes the account\n',
  ])
})

// protects=a learner who reads why a signed-in request got no answer: its output may hold a session nobody named, so it is not shown, and the replay says where it stood; fails_when=the output is saved, or its place is empty without a word; no_claim=the bytes the run reports as withheld (nodeServerSignInRun.test.ts)
test('the output of a signed-in request that breaks without an answer is saved as a mask in front of the failure', async () => {
  // Arrange
  const { sink, saved } = savedOrder()
  const harness = await readyHarness({
    useRealOutputCapture: true,
    signIn: {
      path: '/login',
      fields: { email: 'learner@example.test' },
      secretField: 'credential',
      secret: 'ask-learner',
    },
    history: sink,
  })
  await harness.run.sendRequest('first', { secret: 'maple-forest-river' })
  const [signIn] = harness.sender.exchanges
  signIn?.onSetCookie?.(['sid=session-cookie-alpha-beta; Path=/'])
  signIn?.response.resolve(RESPONSE_200)
  await harness.eventSeen('node-server.request')

  // Act
  await harness.emitOutput('renews the session k7Q2xW9bL4\n')
  harness.sender.exchanges[1]?.response.reject(
    new StudyError('REQUEST_FAILED', 'reset'),
  )
  await until(harness, ({ state }) => state === 'request-failed')

  // Assert
  assert.deepEqual(saved, [
    'stdout: server log line\n',
    'signIn',
    'openRequest',
    'markRequestSent',
    'stdout: [masked]\n',
    'failRequest',
  ])
  await harness.run.stop()
})

// Value: protects=a session that a request printed before the answer that names it, in the run and its replay together; fails_when=a part of it is saved because its two halves arrived apart, with a line of the other channel between them; why_new=the halves were given out, and masked, each for itself; seam=the test's request sender; no_claim=the files of the history (heldServerHistory.test.ts reads the masks)
test('a session that the first request prints in two parts is hidden in the replay once the second answer names it', async () => {
  // Arrange
  const { sink, saved } = savedOrder()
  const harness = await readyHarness({
    useRealOutputCapture: true,
    additionalRequests: [
      { method: 'POST', path: '/login', ...JSON_BODY },
      { method: 'GET', path: '/cart', carries: { cookies: true } },
    ],
    history: sink,
  })
  const answer = async (cookie: string): Promise<void> => {
    const exchange = harness.sender.exchanges.at(-1)
    exchange?.onSetCookie?.([cookie])
    exchange?.onHead?.({ status: 200 })
    exchange?.response.resolve(RESPONSE_200)
    await until(harness, ({ state }) => state === 'responded')
  }
  await sendRequest(harness, 'first')

  // Act
  await harness.emitOutput('made session k7Q2xW9b')
  await harness.emitOutput('the clock is late\n', 'stderr')
  await harness.emitOutput('L4mN8pR5 for ada\n')
  await answer('theme=dark-blue-colour; Path=/')
  await sendRequest(harness, 'second')
  await answer('sid=k7Q2xW9bL4mN8pR5; Path=/')
  await harness.run.stop()

  // Assert
  assert.deepEqual(
    saved.filter((entry) => entry.startsWith('std')),
    [
      'stdout: server log line\n',
      'stdout: made session [masked]',
      'stderr: the clock is late\n',
      'stdout:  for ada\n',
    ],
  )
})

// Value: protects=the reason a server died for, where a learner and the chat look for it: the run's failure, its output and its replay; fails_when=its last words read [masked] because no answer came that could name a value; why_new=its pipes end before the run hears of the exit, and what waited was withheld then; seam=the test's server; no_claim=a run that signs in, which withholds them
test('a server that dies during a request whose answer is awaited still says why, in the failure and in the replay', async () => {
  // Arrange
  const { sink, saved } = savedOrder()
  const harness = await readyHarness({
    useRealOutputCapture: true,
    additionalRequests: [
      { method: 'GET', path: '/cart', carries: { cookies: true } },
    ],
    history: sink,
  })
  await sendRequest(harness, 'first')

  // Act
  await harness.emitOutput('Error: no database\n', 'stderr')
  await harness.emitOutput('    at handler (app.js:3)', 'stderr')
  harness.server.exitNow({ exitCode: 1, signal: null })
  const ended = await until(
    harness,
    ({ runFailure }) => runFailure !== undefined,
  )
  await harness.run.stop()

  // Assert
  assert.equal(ended.runFailure?.code, 'SERVER_EXITED')
  assert.match(
    ended.runFailure?.message ?? '',
    /Error: no database\n {4}at handler \(app\.js:3\)/,
  )
  assert.deepEqual(
    saved.filter((entry) => entry.startsWith('stderr')),
    ['stderr: Error: no database\n    at handler (app.js:3)'],
  )
})

// Value: protects=a run whose server came to its end by itself: Codebook lets its debugger go, so the exit follows; fails_when=Node's notice on stderr is never read because the last word on stdout has no line end, and the server stands under the debugger until somebody stops the run; why_new=a line shorter than the longest hidden value waited without a time limit; seam=the test's clock; no_claim=Node's own notice (launchNodeServer.test.ts)
test('a server that has nothing left to do is let go although its last word had no line end', async () => {
  // Arrange
  const harness = await readyHarness({
    useRealOutputCapture: true,
    request: {
      ...REGISTER,
      body: '{"password":"maple-forest-river-of-the-north-west"}',
    },
    history: savedOrder().sink,
  })
  await sendRequest(harness)
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, ({ state }) => state === 'responded')

  // Act
  await harness.emitOutput('bye')
  await harness.emitOutput(
    'Waiting for the debugger to disconnect...\n',
    'stderr',
  )
  // The server's first line, the word and the notice may each wait a second.
  harness.clock.advance(3_000)
  await new Promise((resolve) => setImmediate(resolve))
  const isLetGo = harness.order.includes('debugger.release')
  await harness.run.stop()

  // Assert
  assert.equal(isLetGo, true)
})

// Value: protects=a learner whose sign-in failed: the session their server made meanwhile stands neither in the run's events, nor in its failure, nor in the replay; fails_when=the label printed before the sign-in takes the withheld session along; why_new=a word belongs to the text it began in, and this one began in output that is shown; seam=the test's request sender; no_claim=what the server prints after the run gave the sign-in up
test('a session printed while a sign-in fails is shown nowhere, also when its label was printed before', async () => {
  // Arrange
  const { sink, saved } = savedOrder()
  const harness = await readyHarness({
    useRealOutputCapture: true,
    signIn: {
      path: '/login',
      fields: { email: 'learner@example.test' },
      secretField: 'credential',
      secret: 'ask-learner',
    },
    history: sink,
  })
  await harness.emitOutput('starting:')
  await harness.run.sendRequest('first', { secret: 'maple-forest-river' })

  // Act
  await harness.emitOutput('FAKEvalue123456\n')
  harness.sender.response.reject(new StudyError('REQUEST_FAILED', 'reset'))
  await until(harness, ({ state }) => state === 'request-failed')
  harness.server.exitNow({ exitCode: 1, signal: null })
  const ended = await until(
    harness,
    ({ runFailure }) => runFailure !== undefined,
  )
  await harness.run.stop()

  // Assert
  assert.equal(
    JSON.stringify([saved, harness.events, ended]).includes('FAKEvalue'),
    false,
  )
  assert.equal(
    saved
      .filter((entry) => entry.startsWith('stdout: '))
      .map((entry) => entry.slice('stdout: '.length))
      .join(''),
    'server log line\n[masked]\n',
  )
})
