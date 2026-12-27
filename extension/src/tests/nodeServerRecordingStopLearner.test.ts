import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { NodeServerHistorySink } from '../nodeServerHistorySink'

import { defer } from './utils/defer'
import {
  editorRun,
  hitDeclaredStop,
  RUN_STOP_FILE,
} from './utils/nodeServerEditorRunHarness'
import {
  RESPONSE_200,
  until,
  type HarnessOptions,
} from './utils/nodeServerRunHarness'

const TEST_TIMEOUT_MS = 15_000

/** A history that takes every report. */
const OPEN_HISTORY = new Proxy({} as NodeServerHistorySink, {
  get: (_target, name) => () => (name === 'takesNothing' ? false : undefined),
})

/** A run with its request out, whose debugger is the editor's real one. */
async function runWithLearner(run: HarnessOptions) {
  const { editor, harness } = await editorRun({
    run: { history: OPEN_HISTORY, ...run },
  })
  await harness.run.sendRequest('key-1')
  const { customRequest } = editor.session
  return {
    editor,
    harness,
    /** How many continues the adapter got after the one that released the entry pause. */
    continues: (): number =>
      editor.requests.filter(({ command }) => command === 'continue').length -
      1,
    /** Keeps the debugger at reading a stop until the returned function is called, as a busy adapter does. */
    holdReading: (): (() => void) => {
      const read = defer<void>()
      editor.session.customRequest = async (command, arguments_) => {
        if (command === 'evaluate') await read.promise
        return customRequest.call(editor.session, command, arguments_)
      }
      return (): void => read.resolve()
    },
  }
}

// Value: protects=a learner who walks through a handler with Step Over: js-debug reports the landing on a recorded line as a plain breakpoint hit, and the server ran off to its answer; fails_when=the automatic continue takes the landing for the server's own hit, or the stops after it go on holding; why_new=no test stepped; seam=the editor's real debugger, a step in the message order js-debug 1.151 was seen to send
test(
  'a learner who steps onto a recorded line stays there, and the next hit goes on by itself again',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness, continues } = await runWithLearner({
      stops: 2,
      recording: [false, true],
    })
    hitDeclaredStop(editor, 0)
    await until(harness, (view) => view.pause?.stopNumber === 1)

    // Act
    editor.adapter.learnerSendsStep()()
    hitDeclaredStop(editor, 1)
    const landed = await until(harness, (view) => view.pause?.stopNumber === 2)
    const continuesAtTheLanding = continues()
    editor.adapter.learnerContinues()
    hitDeclaredStop(editor, 1)
    const wentOn = await until(
      harness,
      (view) => view.captures[2]?.heldMs !== undefined,
    )
    await harness.run.stop()

    // Assert
    assert.equal(landed.pause?.heldBecause, 'the learner stepped here')
    assert.equal(continuesAtTheLanding, 0)
    assert.equal(wentOn.pause, undefined)
    assert.equal(continues(), 1)
  },
)

// Value: protects=the same learner on the way from their own breakpoint, with a Step that a recorded line inside the called function ends; fails_when=only a step from one of Codebook's own stops counts; why_new=no test stepped; seam=the editor's real debugger behind the run
test(
  'a step from the learner own breakpoint that ends at a recorded line stays there',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness, continues } = await runWithLearner({
      recording: [true],
    })
    editor.adapter.stop('breakpoint', [12], { file: RUN_STOP_FILE, line: 10 })
    await until(harness, (view) => view.state === 'learner-paused')

    // Act
    editor.adapter.learnerSendsStep()()
    hitDeclaredStop(editor, 0)
    const landed = await until(harness, (view) => view.state === 'paused')
    await harness.run.stop()

    // Assert
    assert.equal(landed.pause?.heldBecause, 'the learner stepped here')
    assert.equal(continues(), 0)
  },
)

// Value: protects=a Step pressed while Codebook reads the values: a second continue behind it runs past the line the step leads to; fails_when=a continue is sent while the step has no answer, or the run goes on reading paused after it; why_new=only a Pause on its way was tested; seam=the editor's real debugger, a step whose answer waits
test(
  'a recorded stop sends no continue while a step of the learner is on its way, and ends with that step',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness, continues, holdReading } = await runWithLearner({
      recording: [true],
    })
    const finishReading = holdReading()
    hitDeclaredStop(editor, 0)

    // Act
    const answerStep = editor.adapter.learnerSendsStep()
    finishReading()
    const kept = await until(harness, (view) => view.state === 'paused')
    answerStep()
    const stepped = harness.run.view()
    await harness.run.stop()

    // Assert
    assert.equal(
      kept.pause?.heldBecause,
      'a Continue or a step for it is already on its way',
    )
    assert.equal(continues(), 0)
    assert.equal(stepped.pause, undefined)
    assert.equal(stepped.state, 'request-in-flight')
  },
)

// Value: protects=the next stop that holds: behind the learner's Continue a second one releases it unseen, and the replay says it was never reached; fails_when=a continue is sent while the learner's has no answer, or the stop vanishes although the adapter refused theirs; why_new=only a Pause on its way was tested; seam=the editor's real debugger, a Continue the adapter refuses late
test(
  'a recorded stop sends no continue while a Continue of the learner is on its way, and stands when that one is refused',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness, continues, holdReading } = await runWithLearner({
      recording: [true],
    })
    const finishReading = holdReading()
    hitDeclaredStop(editor, 0)

    // Act
    const answerContinue = editor.adapter.learnerSendsContinue()
    finishReading()
    await until(harness, (view) => view.state === 'paused')
    answerContinue({ rejected: true })
    const refused = harness.run.view()
    await harness.run.stop()

    // Assert
    assert.equal(continues(), 0)
    assert.equal(refused.pause?.stopNumber, 1)
  },
)

// Value: protects=the rest of the run after a Pause that came a moment behind a stop: js-debug accepts it and sends no stop for it, so the run waited for one and refused every later request; fails_when=the next request is refused with LEARNER_PAUSED once the stop was continued; why_new=the test of the kept stop ended there; seam=the editor's real debugger, the answer js-debug 1.151 gives on Node and on Bun
test(
  'a Pause pressed while a recorded stop stands is over once that stop is continued, and the next request goes out',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness, holdReading } = await runWithLearner({
      recording: [true],
      additionalRequests: [{ method: 'GET', path: '/second' }],
    })
    const finishReading = holdReading()
    hitDeclaredStop(editor, 0)

    // Act
    editor.adapter.learnerPauses()
    finishReading()
    const kept = await until(harness, (view) => view.state === 'paused')
    assert.ok(kept.pause)
    await harness.run.continue(kept.pause)
    harness.sender.response.resolve(RESPONSE_200)
    await until(harness, (view) => view.state === 'responded')
    await harness.run.sendRequest('key-2')
    await harness.run.stop()

    // Assert
    assert.equal(
      kept.pause.heldBecause,
      'the learner holds or asked for a pause',
    )
    assert.equal(harness.sender.exchanges.length, 2)
  },
)

// Value: protects=the values of a stop that the learner continued before the chat read the run: they were in no list the chat reads; fails_when=the stop is missing after the answer, does not say why it stood, or is listed while it still stands; why_new=the list was read only while the stop stood; seam=the editor's real debugger, the learner's own Continue
test(
  'a recorded stop that stood until the learner continued it is listed after the answer with the reason',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness, holdReading } = await runWithLearner({
      recording: [true],
    })
    const finishReading = holdReading()
    hitDeclaredStop(editor, 0)
    editor.adapter.learnerPauses()
    finishReading()
    const kept = await until(harness, (view) => view.state === 'paused')

    // Act
    editor.adapter.learnerContinues()
    harness.sender.response.resolve(RESPONSE_200)
    const answered = await until(harness, (view) => view.state === 'responded')
    await harness.run.stop()

    // Assert
    assert.deepEqual(kept.recordedStops, [])
    assert.deepEqual(
      answered.recordedStops?.map(({ stopNumber, heldBecause, heldMs }) => ({
        stopNumber,
        heldBecause,
        heldMs,
      })),
      [
        {
          stopNumber: 1,
          heldBecause: 'the learner holds or asked for a pause',
          heldMs: 0,
        },
      ],
    )
  },
)

// Value: protects=a learner who steps through a loop past the 16 stops a run records: the hit that is not recorded any more let the server run off too; fails_when=the seventeenth hit is continued although the learner stepped to it; why_new=the budget was tested without a learner; seam=the editor's real debugger, 16 hits that go on by themselves
test(
  'a learner who steps onto a recorded line after sixteen recorded stops stays there',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness, continues } = await runWithLearner({
      recording: [true],
    })
    for (let hit = 0; hit < 16; hit += 1) {
      hitDeclaredStop(editor, 0)
      await until(harness, (view) => view.captures[hit]?.heldMs !== undefined)
    }
    editor.adapter.stop('breakpoint', [12], { file: RUN_STOP_FILE, line: 10 })
    await until(harness, (view) => view.state === 'learner-paused')

    // Act
    editor.adapter.learnerSendsStep()()
    hitDeclaredStop(editor, 0)
    const landed = await until(harness, (view) => view.heldPause?.line === 14)
    await harness.run.stop()

    // Assert
    assert.equal(landed.state, 'learner-paused')
    assert.equal(landed.captureBudgetExhausted, true)
    assert.equal(continues(), 16)
  },
)

// Value: protects=the same learner at a recorded line that belongs to another request: Codebook lets such a hit pass without recording it, and the server ran off under the learner; fails_when=the hit is continued although the learner stepped to it; why_new=a passed stop was tested without a learner; seam=the editor's real debugger, a stop of request 2 that request 1 reaches
test(
  'a learner who steps onto a recorded line of another request stays there',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness, continues } = await runWithLearner({
      recording: [true],
      afterRequests: [2],
      additionalRequests: [{ method: 'GET', path: '/second' }],
    })
    editor.adapter.stop('breakpoint', [12], { file: RUN_STOP_FILE, line: 10 })
    await until(harness, (view) => view.state === 'learner-paused')

    // Act
    editor.adapter.learnerSendsStep()()
    hitDeclaredStop(editor, 0)
    const landed = await until(harness, (view) => view.heldPause?.line === 14)
    await harness.run.stop()

    // Assert
    assert.equal(landed.state, 'learner-paused')
    assert.deepEqual(landed.stopsHitByOtherRequests, [0])
    assert.equal(continues(), 0)
  },
)
