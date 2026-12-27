import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { NodeServerStopCapture } from '../nodeServerDebugger'
import type { NodeServerHistorySink } from '../nodeServerHistorySink'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { defer } from './utils/defer'
import {
  editorRun,
  hitDeclaredStop,
  RUN_STOP_FILE,
} from './utils/nodeServerEditorRunHarness'
import {
  readyHarness,
  RESPONSE_200,
  sendRequest,
  until,
  type HarnessOptions,
} from './utils/nodeServerRunHarness'

const TEST_TIMEOUT_MS = 15_000

/** A history that keeps every report, and takes nothing more once a test closes it. */
function openHistory() {
  const reports: [name: string, ...input: unknown[]][] = []
  const state = { isClosed: false }
  const sink = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (...input: unknown[]): unknown =>
        name === 'takesNothing'
          ? state.isClosed
          : void reports.push([String(name), ...input]),
  })
  return {
    sink,
    state,
    /** What was reported about stops, in order: the declared index and generation of each, and how each hold ended. */
    stops: () =>
      reports.flatMap(([name, , first, generation]) => {
        if (name === 'stopHeld') return [first]
        return name === 'stop'
          ? [
              {
                stop: (first as { declaredStopIndex: number })
                  .declaredStopIndex,
                generation,
              },
            ]
          : []
      }),
  }
}

/** A run whose declared stops go on by themselves, with its request out. */
async function recordingRun(options: HarnessOptions = {}) {
  const history = openHistory()
  const harness = await readyHarness({
    recording: [true, true],
    history: history.sink,
    ...options,
  })
  await sendRequest(harness)
  return { harness, history }
}

/** The continue requests the adapter got after the one that released the entry pause. */
function continuesOf(editor: Awaited<ReturnType<typeof editorRun>>['editor']) {
  return editor.requests
    .filter(({ command }) => command === 'continue')
    .slice(1)
    .map((request): unknown => ({ ...Object(request.arguments) }))
}

/** Lets everything a settled promise starts run. */
const settle = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve))

// protects=the server's own time: a stop that is declared so is recorded and goes on without the chat, and the chat reads it after the answer; fails_when=the run reads paused, the stop is continued twice, or its values are missing, or listed before the answer; seam=the editor's real debugger behind the run; no_claim=js-debug itself
test(
  'a recorded stop goes on by itself, and the run lists it with its values once the request is answered',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const history = openHistory()
    const { editor, harness } = await editorRun({
      run: { recording: [true], history: history.sink },
      capture: () => ({
        path: 'src/routes/users.ts',
        line: 14,
        sourceHash: 'cited-hash',
        facts: [{ path: 'user.id', mode: 'value', display: '7' }],
        unavailable: ['value:user.name'],
        snapshot: { version: 1, frames: [], variables: [], limitations: [] },
      }),
    })
    const states = new Set<string>()
    harness.run.onDidChange(() => states.add(harness.run.view().state))
    await harness.run.sendRequest('key-1')

    // Act
    hitDeclaredStop(editor, 0)
    await until(harness, (view) => view.captures[0]?.heldMs !== undefined)
    const beforeTheAnswer = harness.run.view()
    harness.sender.response.resolve(RESPONSE_200)
    const answered = await until(harness, (view) => view.state === 'responded')
    await harness.run.stop()

    // Assert
    assert.deepEqual(continuesOf(editor), [{ threadId: 1 }])
    assert.equal(states.has('paused'), false)
    assert.deepEqual(beforeTheAnswer.stopsReached, [0])
    assert.deepEqual(beforeTheAnswer.recordedStops, [])
    assert.deepEqual(answered.recordedStops, [
      {
        declaredStopIndex: 0,
        stopNumber: 1,
        pauseGeneration: 1,
        path: 'src/routes/users.ts',
        line: 14,
        sourceHash: 'cited-hash',
        facts: { 'value:user.id': '7' },
        unavailable: [
          {
            path: 'value:user.name',
            reason:
              'The debugger could not read this required value at the stop.',
          },
        ],
        capturedAtMs: 12,
        attribution: 'timing',
        heldMs: 0,
      },
    ])
    assert.deepEqual(history.stops(), [
      { stop: 0, generation: 1 },
      { generation: 1, heldMs: 0, until: 'went-on' },
    ])
  },
)

// protects=the learner's Pause while Codebook records a stop: their pause comes first, so the stop waits for them; fails_when=Codebook continues the server although the learner asked for a pause; seam=the editor's real debugger, an unanswered Pause request while the capture is read; no_claim=how an adapter answers a Pause of a thread that stands
test(
  'a recorded stop stays held when the learner asks for a pause while it is recorded, and says so',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const history = openHistory()
    const read = defer<void>()
    const { editor, harness } = await editorRun({
      run: { recording: [true], history: history.sink },
    })
    await harness.run.sendRequest('key-1')
    editor.session.customRequest = withGate(
      editor.session.customRequest.bind(editor.session),
      'evaluate',
      read.promise,
    )
    hitDeclaredStop(editor, 0)

    // Act
    editor.adapter.learnerSendsPause()
    read.resolve()
    const kept = await until(
      harness,
      (view) => view.state === 'paused' || view.state === 'learner-paused',
    )
    await harness.run.stop()

    // Assert
    assert.deepEqual(continuesOf(editor), [])
    assert.equal(kept.state, 'paused')
    assert.equal(
      kept.pause?.heldBecause,
      'the learner holds or asked for a pause',
    )
    assert.deepEqual(kept.recordedStops, [])
  },
)

/** Holds each request of one kind until a gate opens, as a busy adapter does. */
function withGate(
  send: (command: string, arguments_?: unknown) => Promise<unknown>,
  held: string,
  gate: Promise<void>,
): typeof send {
  return async (command, arguments_) => {
    if (command === held) await gate
    return send(command, arguments_)
  }
}

// protects=another stop of Codebook's own that the chat is still explaining: today's continue leaves such a stop out of its look at other threads, so an automatic one could let it go; fails_when=any continue is sent, or the first stop is no longer there to be continued; seam=the editor's real debugger whose adapter runs every thread; no_claim=that js-debug has two threads in one session
test(
  'a recorded stop stays held while another declared stop stands and the debugger cannot continue one thread alone',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const history = openHistory()
    const { editor, harness } = await editorRun({
      run: { stops: 2, recording: [false, true], history: history.sink },
    })
    await harness.run.sendRequest('key-1')
    hitDeclaredStop(editor, 0, 1)
    await until(harness, (view) => view.pause?.stopNumber === 1)

    // Act
    hitDeclaredStop(editor, 1, 2)
    const kept = await until(harness, (view) => view.pause?.stopNumber === 2)
    const continuesWhileBothStand = continuesOf(editor)
    assert.ok(kept.pause)
    await harness.run.continue(kept.pause)
    const next = harness.run.view()
    await harness.run.stop()

    // Assert
    assert.deepEqual(continuesWhileBothStand, [])
    assert.equal(
      kept.pause.heldBecause,
      'another thread of the server is stopped, and this debugger cannot continue one thread alone',
    )
    assert.equal(next.pause?.stopNumber, undefined)
  },
)

// protects=the same stop where the debugger can continue one thread alone: the recorded one goes on by its name only; fails_when=the continue names no single thread, or the stop the chat explains is gone; seam=the editor's real debugger whose adapter announces single-thread execution; no_claim=js-debug's per-thread semantics
test(
  'a recorded stop goes on alone while another declared stop stands, when the debugger can continue one thread',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const history = openHistory()
    const { editor, harness } = await editorRun({
      editor: { supportsSingleThreadExecution: true },
      run: { stops: 2, recording: [false, true], history: history.sink },
    })
    await harness.run.sendRequest('key-1')
    hitDeclaredStop(editor, 0, 1)
    await until(harness, (view) => view.pause?.stopNumber === 1)

    // Act
    hitDeclaredStop(editor, 1, 2)
    await until(harness, (view) => view.captures[1]?.heldMs !== undefined)
    const view = harness.run.view()
    await harness.run.stop()

    // Assert
    assert.deepEqual(continuesOf(editor), [{ threadId: 2, singleThread: true }])
    assert.equal(view.state, 'paused')
    assert.equal(view.pause?.stopNumber, 1)
  },
)

// protects=an exception the learner looks at on another thread; fails_when=the recorded stop's continue releases it; seam=the editor's real debugger whose adapter runs every thread; no_claim=uncaught exceptions
test(
  'a recorded stop stays held while the learner looks at an exception and the debugger cannot continue one thread alone',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const history = openHistory()
    const { editor, harness } = await editorRun({
      run: { recording: [true], history: history.sink },
    })
    await harness.run.sendRequest('key-1')
    editor.adapter.stop(
      'exception',
      undefined,
      { file: RUN_STOP_FILE, line: 30 },
      1,
    )
    await until(harness, (view) => view.heldPause !== undefined)

    // Act
    hitDeclaredStop(editor, 0, 2)
    const kept = await until(harness, (view) => view.pause !== undefined)
    await harness.run.stop()

    // Assert
    assert.deepEqual(continuesOf(editor), [])
    assert.equal(kept.state, 'learner-paused')
    assert.equal(kept.heldPause?.reason, 'exception')
  },
)

// protects=the next stop of a fast server, which arrives before the debugger answered the continue of the one before; fails_when=the late answer ends the newer pause, the newer stop is lost, or a hold is told twice; no_claim=the adapter's own order
test('a stop reached before the answer to the last continue is recorded too, and the late answer ends nothing of it', async () => {
  // Arrange
  const { harness, history } = await recordingRun({
    stops: 2,
    recording: [true, false],
  })
  const answer = defer<void>()
  harness.debug.resumeGate = answer.promise
  harness.debug.hit(0)
  await waitUntil(
    () => harness.order.includes('resume:1'),
    'the first continue was sent',
    5_000,
  )

  // Act
  harness.clock.advance(40)
  harness.debug.hit(1)
  const second = await until(harness, (view) => view.state === 'paused')
  answer.resolve()
  await settle()
  const afterTheLateAnswer = harness.run.view()

  // Assert
  assert.equal(second.pause?.stopNumber, 2)
  assert.deepEqual(afterTheLateAnswer.pause, second.pause)
  assert.equal(harness.debug.retireCount, 0)
  assert.deepEqual(history.stops(), [
    { stop: 0, generation: 1 },
    { generation: 1, heldMs: 40, until: 'went-on' },
    { stop: 1, generation: 2 },
  ])
})

// protects=the order of two threads' stops in the replay: the one the server reached first stands first, however long its values take to read; fails_when=the quicker read is saved ahead; no_claim=that a server has two such threads
test('two stops whose values are read at the same time are recorded in the order the server reached them', async () => {
  // Arrange
  const { harness, history } = await recordingRun({ stops: 2 })
  const slowRead = defer<void>()
  harness.debug.captureGate = slowRead.promise
  harness.debug.pause({ declaredStopIndex: 0, threadId: 1 })
  harness.debug.captureGate = undefined

  // Act
  harness.debug.pause({ declaredStopIndex: 1, threadId: 2 })
  await settle()
  const beforeTheFirstRead = harness.run.view().stopsReached
  slowRead.resolve()
  const view = await until(harness, ({ captures }) => captures.length === 2)

  // Assert
  assert.deepEqual(beforeTheFirstRead, [])
  assert.deepEqual(view.stopsReached, [0, 1])
  assert.deepEqual(
    history.stops().filter((report) => Object.hasOwn(Object(report), 'stop')),
    [
      { stop: 0, generation: 1 },
      { stop: 1, generation: 2 },
    ],
  )
})

// protects=the 16 stops a run records: stops that arrive while others are still read count, so no 17th is taken; fails_when=the budget is checked against the captures that are finished; no_claim=the real debugger's limits
test('a seventeenth stop that arrives while sixteen are still being read is not recorded', async () => {
  // Arrange
  const { harness } = await recordingRun()
  const read = defer<void>()
  harness.debug.captureGate = read.promise
  for (let threadId = 1; threadId <= 16; threadId += 1)
    harness.debug.pause({ declaredStopIndex: 0, threadId })

  // Act
  harness.debug.pause({ declaredStopIndex: 0, threadId: 17 })
  read.resolve()
  const view = await until(harness, ({ captures }) => captures.length === 16)
  await settle()

  // Assert
  assert.equal(view.captureBudgetExhausted, true)
  assert.equal(harness.run.view().captures.length, 16)
  assert.equal(harness.debug.retireCount, 1)
})

// protects=the time a stop held the server, which decides whether a failure may be the stops' own: from the arrival of the native stop, not from the end of its reading; fails_when=the time the debugger needs to read the stop is left out; no_claim=the debugger's own delay before it reports a stop
test('the time a stop held the server counts from the arrival of the stop', async () => {
  // Arrange
  const { harness, history } = await recordingRun()
  harness.debug.handlers?.onArrival?.(1)
  harness.clock.advance(300)
  const answer = defer<void>()
  harness.debug.resumeGate = answer.promise

  // Act
  harness.debug.hit(0)
  await waitUntil(
    () => harness.order.includes('resume:1'),
    'the continue was sent',
    5_000,
  )
  harness.clock.advance(20)
  answer.resolve()
  await until(harness, (view) => view.captures[0]?.heldMs !== undefined)
  harness.sender.response.resolve(RESPONSE_200)
  const answered = await until(harness, (view) => view.state === 'responded')

  // Assert
  assert.deepEqual(history.stops().at(-1), {
    generation: 1,
    heldMs: 320,
    until: 'went-on',
  })
  assert.equal(answered.recordedStops?.[0]?.heldMs, 320)
  assert.equal(answered.response?.heldMs, 320)
})

// protects=a learner who would look for the stop in a replay that cannot hold it; fails_when=the server goes on although nothing can be recorded any more; no_claim=why the history was closed
test('a recorded stop stays held when the history takes no more entries', async () => {
  // Arrange
  const { harness, history } = await recordingRun()
  history.state.isClosed = true

  // Act
  harness.debug.hit(0)
  const kept = await until(harness, (view) => view.state === 'paused')

  // Assert
  assert.deepEqual(harness.debug.resumed, [])
  assert.equal(
    kept.pause?.heldBecause,
    "this run's history takes no more entries",
  )
  assert.ok(kept.pause)
  await harness.run.continue(kept.pause)
  assert.deepEqual(harness.debug.resumed, [1])
})

// protects=a run without a history, where only the live debugger shows the values; fails_when=the server goes on and the values are nowhere to be seen; no_claim=why no history started
test('a recorded stop stays held in a run that has no history', async () => {
  // Arrange
  const { harness } = await recordingRun({ history: undefined })

  // Act
  harness.debug.hit(0)
  const kept = await until(harness, (view) => view.state === 'paused')

  // Assert
  assert.deepEqual(harness.debug.resumed, [])
  assert.equal(
    kept.pause?.heldBecause,
    'this run has no history to record it in',
  )
})

// protects=a run that still waits to learn its secrets, whose history stays in memory meanwhile: the server that stands gives no answer, so waiting for the file would wait forever; fails_when=such a run holds its recorded stops, or never goes on; no_claim=what is masked later
test('a recorded stop goes on while the history still waits for an answer that names a value to mask', async () => {
  // Arrange
  const { harness } = await recordingRun({
    additionalRequests: [
      { method: 'GET', path: '/cart', carries: { cookies: true } },
    ],
  })

  // Act
  harness.debug.hit(0)
  const view = await until(
    harness,
    ({ captures }) => captures[0]?.heldMs !== undefined,
  )

  // Assert
  assert.deepEqual(harness.debug.resumed, [1])
  assert.equal(view.pause, undefined)
})

// protects=a value an answer names after the stop was recorded; fails_when=the listed stop shows a cookie the run hides everywhere else; no_claim=the saved history, which waits for the answer by itself
test('a value that the answer names as a cookie is hidden in the recorded stop listed after it', async () => {
  // Arrange
  const { harness } = await recordingRun({
    additionalRequests: [
      { method: 'GET', path: '/cart', carries: { cookies: true } },
    ],
    capture: (): NodeServerStopCapture => ({
      path: 'src/routes/users.ts',
      line: 14,
      sourceHash: 'cited-hash',
      facts: [{ path: 'made', mode: 'value', display: 'k7Q2xW9bL4mZ' }],
      unavailable: [],
      snapshot: { version: 1, frames: [], variables: [], limitations: [] },
    }),
  })
  harness.debug.hit(0)
  await until(harness, ({ captures }) => captures[0]?.heldMs !== undefined)

  // Act
  const [first] = harness.sender.exchanges
  first?.onSetCookie?.(['cart=k7Q2xW9bL4mZ; Path=/'])
  first?.onHead?.({ status: 200 })
  harness.sender.response.resolve(RESPONSE_200)
  const answered = await until(harness, (view) => view.state === 'responded')

  // Assert
  assert.deepEqual(answered.recordedStops?.[0]?.facts, {
    'value:made': '[masked]',
  })
})

// protects=a request that nobody watches: while the server stands for the recording it can take none; fails_when=the next request is written into the server that stands, or the chat is told to continue a stop it cannot continue; no_claim=the time a recording takes
test('the next request is refused while a stop is being recorded, and says to send it again', async () => {
  // Arrange
  const { harness } = await recordingRun({
    additionalRequests: [{ method: 'GET', path: '/second' }],
  })
  const read = defer<void>()
  harness.debug.captureGate = read.promise
  harness.debug.hit(0)

  // Act
  const refusal = await harness.run
    .sendRequest('key-2')
    .catch((error: unknown) => error)
  read.resolve()
  await until(harness, ({ captures }) => captures[0]?.heldMs !== undefined)
  await harness.run.sendRequest('key-2')

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'RUN_NOT_READY')
  assert.equal(
    refusal.message,
    'Codebook is recording a stop of the server, which goes on by itself in a moment. Nothing was sent; send the request again with the same key.',
  )
  assert.equal(harness.sender.exchanges.length, 2)
})

// protects=a source that the learner changes while a stop is recorded: today's rules for a changed source count here too; fails_when=the server goes on past a line whose text is no longer the cited one; no_claim=a file changed on disk, which the capture itself refuses
test('a recorded stop stays held when its source changed in the editor meanwhile', async () => {
  // Arrange
  const { harness } = await recordingRun()
  harness.debug.assertSourcesUnchanged = (): void => {
    throw new StudyError('SOURCE_CHANGED', 'The cited source changed.')
  }

  // Act
  harness.debug.hit(0)
  const kept = await until(harness, (view) => view.state === 'paused')

  // Assert
  assert.deepEqual(harness.debug.resumed, [])
  // Each sentence that tells it brings its own full stop.
  assert.equal(kept.pause?.heldBecause, 'The cited source changed')
})

// protects=what ends a run today still ends it: a stop whose file no longer holds the cited text is no evidence; fails_when=the server goes on as if the stop had been recorded; no_claim=how the debugger finds the change
test('a recorded stop whose source changed on disk ends the run, and no continue is sent', async () => {
  // Arrange
  const { harness } = await recordingRun({
    capture: () => {
      throw new StudyError('SOURCE_CHANGED', 'The cited source changed.')
    },
  })

  // Act
  harness.debug.hit(0)
  const ended = await until(harness, (view) => view.state === 'stopped')

  // Assert
  assert.equal(ended.runFailure?.code, 'SOURCE_CHANGED')
  assert.deepEqual(harness.debug.resumed, [])
  assert.deepEqual(ended.recordedStops, [])
})

// protects=a continue the debugger refuses: the server still stands, so somebody has to know; fails_when=the run ends, or reads request-in-flight for good; no_claim=why an adapter refuses
test('a recorded stop whose continue fails stands as a pause and says why', async () => {
  // Arrange
  const { harness } = await recordingRun()
  harness.debug.resume = async (): Promise<void> => {
    throw new Error('Unable to resume')
  }

  // Act
  harness.debug.hit(0)
  const kept = await until(harness, (view) => view.state === 'paused')

  // Assert
  assert.equal(kept.pause?.heldBecause, 'Unable to resume')
  assert.equal(kept.runFailure, undefined)
})

// protects=paused code never runs on after a Stop; fails_when=the capture that ends behind the stop still continues the server; no_claim=the group's end
test('a run that is stopped while a stop is recorded sends no continue afterwards', async () => {
  // Arrange
  const { harness } = await recordingRun()
  const read = defer<void>()
  harness.debug.captureGate = read.promise
  harness.debug.hit(0)

  // Act
  const stopped = harness.run.stop()
  read.resolve()
  await stopped
  await settle()

  // Assert
  assert.deepEqual(harness.debug.resumed, [])
  assert.deepEqual(harness.run.view().captures, [])
})

// protects=the replay of a run that ends right after its last answer: the server may have run on before the debugger said so; fails_when=the replay says that the server stood at the stop until the run ended, although Codebook had sent the continue; no_claim=which of the two happened
test('a run that ends before the debugger answered a continue does not say that the server stood there until its end', async () => {
  // Arrange
  const { harness, history } = await recordingRun()
  const answer = defer<void>()
  harness.debug.resumeGate = answer.promise
  harness.debug.hit(0)
  await waitUntil(
    () => harness.order.includes('resume:1'),
    'the continue was sent',
    5_000,
  )

  // Act
  await harness.run.stop()
  answer.resolve()
  await settle()

  // Assert
  assert.deepEqual(history.stops(), [{ stop: 0, generation: 1 }])
})

// protects=a stop the server never reaches: it is told like any other, so the chat does not explain it; fails_when=a recorded stop that no work reached is listed or counted as reached; no_claim=the reason in the seal
test('a recorded stop that is never reached is not listed', async () => {
  // Arrange
  const { harness } = await recordingRun({ stops: 2 })
  harness.debug.hit(0)
  await until(harness, ({ captures }) => captures[0]?.heldMs !== undefined)

  // Act
  harness.sender.response.resolve(RESPONSE_200)
  const answered = await until(harness, (view) => view.state === 'responded')

  // Assert
  assert.deepEqual(answered.stopsReached, [0])
  assert.deepEqual(
    answered.recordedStops?.map(({ stopNumber }) => stopNumber),
    [1],
  )
})
