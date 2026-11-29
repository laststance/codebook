import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { codebookStopLedger } from '../runtimeSupport/codebookStopLedger'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { defer } from './utils/defer'
import {
  editorRun,
  hitDeclaredStop,
  RUN_STOP_FILE,
} from './utils/nodeServerEditorRunHarness'
import {
  type HarnessOptions,
  RESPONSE_200,
  until,
} from './utils/nodeServerRunHarness'

const SECRET = 'hunter2-correct-horse'
/** A signed session cookie as express-session writes it: percent-encoded, with a signature. */
const SIGN_IN_RESPONSE_HEADER =
  'sid=s%3Asid1234567890abcdef.sigABCDEFGHIJKLMNOP; Path=/'
const SIGN_IN = {
  path: '/login',
  fields: { email: 'learner@example.test' },
  secretField: 'password',
  secret: 'ask-learner' as const,
}

/** What a promise rejects with, so a test reads the refusal. */
async function refusalOf(call: Promise<unknown>): Promise<unknown> {
  try {
    await call
  } catch (error) {
    return error
  }
  return undefined
}

// protects=a node server run writes no request byte while a stop of the server is still being read: the adapter already knows execution stopped, so the learner's exception must not be followed by a state-changing request; fails_when=the unreported-stop check runs only for a Bun run, so a node run whose exception stop is read while the peer check finishes writes the request and then reports the learner's held exception (Cycle 0153 ship pass 1 S1); seam=the editor's real debugger behind the run, a held stack read and a held peer check; no_claim=the adapter's real message timing
test(
  'a node run writes no request while an exception stop of the server is still being read',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const stackRead = defer<void>()
    const peerCheck = defer<void>()
    const peerCheckEntered = defer<void>()
    const { editor, harness } = await editorRun({
      editor: { stackTraceGate: stackRead.promise },
      run: {
        peerCheckGate: peerCheck.promise,
        onPeerCheckEntered: () => peerCheckEntered.resolve(),
      },
    })
    // Act
    const sending = refusalOf(harness.run.sendRequest('key-1'))
    await peerCheckEntered.promise
    editor.adapter.stop('exception', undefined, {
      file: RUN_STOP_FILE,
      line: 30,
    })
    peerCheck.resolve()
    const refusal = await sending
    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'RUN_NOT_READY')
    assert.match(refusal.message, /A pause of the server is still being read/)
    assert.equal(harness.sender.bytesWritten, 0)
    stackRead.resolve()
    await harness.run.stop()
  },
)

// protects=a Pause the learner sent while the sign-in's peer check ran keeps the sign-in unwritten and its stop the learner's: the run's intent to send never opens the attribution window over an outstanding Pause; fails_when=the window opens in the pre-write check, so the sign-in is written and the learner's stop on a declared line is recorded as the sign-in's and continued by Codebook (Cycle 0153 ship pass 1 S2); seam=the editor's real debugger behind a sign-in run, a held peer check and the adapter's Pause reply after the check; no_claim=the adapter's real Pause timing
test(
  "a Pause sent during the sign-in peer check refuses the sign-in and its stop on a declared line stays the learner's",
  { timeout: 15_000 },
  async () => {
    // Arrange
    const peerCheck = defer<void>()
    const peerCheckEntered = defer<void>()
    const { editor, harness } = await editorRun({
      run: {
        signIn: SIGN_IN,
        peerCheckGate: peerCheck.promise,
        onPeerCheckEntered: () => peerCheckEntered.resolve(),
      },
    })
    const continuesAfterEntry = editor.requests.filter(
      (request) => request.command === 'continue',
    ).length
    // Act
    const sending = refusalOf(
      harness.run.sendRequest('key-1', { secret: SECRET }),
    )
    await peerCheckEntered.promise
    const answerPause = editor.adapter.learnerSendsPause()
    peerCheck.resolve()
    const refusal = await sending
    answerPause()
    hitDeclaredStop(editor, 0)
    const held = await until(harness, (view) => view.heldPause !== undefined)
    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'LEARNER_PAUSED')
    assert.equal(harness.sender.bytesWritten, 0)
    assert.equal(held.heldPause?.reason, 'breakpoint')
    assert.equal(
      editor.requests.filter((request) => request.command === 'continue')
        .length,
      continuesAfterEntry,
    )
    assert.deepEqual(held.stopsHitDuringSignIn, [])
  },
)

// protects=a request is not written after the debug session of the run ended: the editor ends the session before the run learns whether the server exited, and nothing observes a request written in between; fails_when=the session's end leaves the write eligible, so the peer check finishing within that wait writes the request and reopens the ledger window of the dead session (Cycle 0153 ship pass 1 S4); seam=the editor's real debugger behind the run, the editor's termination event, a held peer check and an exit check that stays open; no_claim=js-debug's real termination timing
test(
  'a node run writes no request once its debug session ended while the exit of the server is still being checked',
  { timeout: 15_000 },
  async () => {
    // Arrange
    codebookStopLedger.reset()
    const peerCheck = defer<void>()
    const peerCheckEntered = defer<void>()
    const exitCheck = defer<void>()
    const { editor, harness } = await editorRun({
      run: {
        peerCheckGate: peerCheck.promise,
        onPeerCheckEntered: () => peerCheckEntered.resolve(),
      },
    })
    // The run waits for the server's exit after the session ended; the check stays open, as the real 500 ms wait does.
    harness.server.waitForExit = async () => {
      await exitCheck.promise
      return undefined
    }
    // Act
    const sending = refusalOf(harness.run.sendRequest('key-1'))
    await peerCheckEntered.promise
    editor.adapter.end()
    peerCheck.resolve()
    const refusal = await sending
    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'RUN_NOT_READY')
    assert.match(refusal.message, /debug session of the server ended/)
    assert.equal(harness.sender.bytesWritten, 0)
    assert.equal(codebookStopLedger.isWindowOpen('node-server-session'), false)
    exitCheck.resolve()
    await harness.run.stop()
  },
)

// protects=a declared stop that arrived inside the request stays the request's capture when the response settles before the stop's stack read does: the run keeps the owned breakpoints' binding until every stop that already arrived is classified, and judges the stop by its arrival; fails_when=the response retires the breakpoints and closes the window first, so the stop read afterwards is held as unattributed with no capture (Cycle 0153 ship pass 1 S6, OV6); seam=the editor's real debugger behind the run, a second declared stop whose stack read is held, the response delivered before it is released; no_claim=the real timing of an adapter's stack read
test(
  'a declared stop that arrived inside the request is captured when the response is delivered before its stack read finished',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const editorOptions: { stackTraceGate?: Promise<void> } = {}
    const { editor, harness } = await editorRun({
      editor: editorOptions,
      run: { stops: 2 },
    })
    await harness.run.sendRequest('key-1')
    hitDeclaredStop(editor, 0)
    await until(harness, (view) => view.state === 'paused')
    editor.adapter.learnerContinues()
    const secondStackRead = defer<void>()
    editorOptions.stackTraceGate = secondStackRead.promise
    hitDeclaredStop(editor, 1)
    // Act
    harness.sender.exchanges[0]?.response.resolve(RESPONSE_200)
    await until(harness, (view) => view.state === 'responded')
    secondStackRead.resolve()
    const view = await until(
      harness,
      (current) => current.captures.length === 2,
    )
    // Assert
    assert.deepEqual(view.stopsReached, [0, 1])
    assert.equal(view.heldPause, undefined)
    await harness.run.stop()
  },
)

// protects=an accepted learner Pause that lands on an armed declared line before the server is ready stays the learner's: it is held, never continued as a start hit; fails_when=the run takes the stop for a declared stop hit during startup, so Codebook sends a continue the learner never asked for (Cycle 0153 ship pass 1 S8); seam=the editor's real debugger behind the run, a held readiness check, the editor's Pause with its accepted reply and a breakpoint stop on the declared line; no_claim=js-debug's real reason for a pause that lands on a breakpoint
test(
  'a learner Pause that lands on a declared line before the server is ready is held and never continued',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const readiness = defer<void>()
    const { editor, harness } = await editorRun({
      prepare: false,
      run: {
        waitForReadiness: async () => {
          await readiness.promise
          return { host: '127.0.0.1', bothAccept: false }
        },
      },
    })
    const preparing = harness.run.prepare()
    await harness.readinessStarted
    const continuesAfterEntry = editor.requests.filter(
      (request) => request.command === 'continue',
    ).length
    // Act
    editor.adapter.learnerPauses()
    hitDeclaredStop(editor, 0)
    await until(harness, (view) => view.heldPause !== undefined)
    readiness.resolve()
    await preparing
    // Assert
    const view = harness.run.view()
    assert.equal(view.state, 'learner-paused')
    assert.equal(view.heldPause?.kind, 'learner')
    assert.deepEqual(view.stopsHitAtStart, [])
    assert.equal(
      editor.requests.filter((request) => request.command === 'continue')
        .length,
      continuesAfterEntry,
    )
    await harness.run.stop()
  },
)

// protects=a sign-in whose connection failed closes its attribution window at once, so a declared line hit while the exit of the server is still being checked is held as a stop outside the request instead of being continued as the sign-in's; fails_when=the window stays open until the error report finishes its exit check, so the stop reads as arrived during the sign-in and Codebook continues it (Cycle 0153 ship pass 1 S9); seam=the editor's real debugger behind a sign-in run, a rejected sign-in response and an exit check that stays open; no_claim=a real connection reset
test(
  'a declared line hit after the sign-in connection failed is held and not continued while the server exit is still being checked',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const exitCheck = defer<void>()
    const { editor, harness } = await editorRun({ run: { signIn: SIGN_IN } })
    harness.server.waitForExit = async () => {
      await exitCheck.promise
      return undefined
    }
    await harness.run.sendRequest('key-1', { secret: SECRET })
    const continuesBefore = editor.requests.filter(
      (request) => request.command === 'continue',
    ).length
    // Act
    harness.sender.exchanges[0]?.response.reject(
      new StudyError('REQUEST_FAILED', 'connection reset'),
    )
    // Let the rejection reach the run before the stop arrives.
    await new Promise((resolve) => setImmediate(resolve))
    hitDeclaredStop(editor, 0)
    const held = await until(harness, (view) => view.heldPause !== undefined)
    // Assert
    assert.deepEqual(held.stopsHitDuringSignIn, [])
    assert.equal(
      editor.requests.filter((request) => request.command === 'continue')
        .length,
      continuesBefore,
    )
    exitCheck.resolve()
    await harness.run.stop()
  },
)

// protects=a declared breakpoint that is hit right after the learner pressed Continue on the last held learner pause, before the adapter answered, is the request's capture: the window the run intends counts while that Continue is in flight; fails_when=the held pause still closes the window when the stop arrives, so the stop is recorded as arrived outside the request and held as unattributed although the Continue reply reopened the window an instant later (Cycle 0153 ship pass 1 OV4); seam=the editor's real debugger behind the run, the editor's Pause with its stop, a Continue request whose reply is held and a declared hit before it; no_claim=the adapter's real message order (the native check covers it)
test(
  "a declared breakpoint hit before the reply to the learner Continue of the last held pause is captured as the request's",
  { timeout: 15_000 },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun()
    await harness.run.sendRequest('key-1')
    editor.adapter.learnerPauses()
    editor.adapter.stop('pause', undefined, { file: RUN_STOP_FILE, line: 30 })
    await until(harness, (view) => view.state === 'learner-paused')
    const answerContinue = editor.adapter.learnerSendsContinue()
    // Act
    hitDeclaredStop(editor, 0)
    answerContinue()
    const view = await until(
      harness,
      (current) => current.captures.length === 1,
    )
    // Assert
    assert.deepEqual(view.stopsReached, [0])
    assert.equal(view.heldPause, undefined)
    await harness.run.stop()
  },
)

// protects=a declared stop that hit while the sign-in was out is the sign-in's even when its stack read is delivered after the sign-in answered, and the phase comes from the window the real sign-in send opened; fails_when=the sign-in's send stops marking its window as the sign-in's, or the phase is read when the stack read finishes, so the late stop is captured as the declared request's hit (Cycle 0153 ship pass 1 S14, which replaces the hand-supplied phase of the isolated run test and the manually opened sign-in window of the isolated adapter test with the real send path); seam=the editor's real debugger behind a sign-in run, a held stack read delivered after the sign-in's response (the declared request is refused meanwhile, since a pause is still being read); no_claim=a real server's handler timing
test(
  'a declared stop that hit during the sign-in is resumed and not captured when its stack read is delivered after the sign-in answered',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const stackRead = defer<void>()
    const { editor, harness } = await editorRun({
      editor: { stackTraceGate: stackRead.promise },
      run: { signIn: SIGN_IN },
    })
    await harness.run.sendRequest('key-1', { secret: SECRET })
    hitDeclaredStop(editor, 0)
    const continuesBefore = editor.requests.filter(
      (request) => request.command === 'continue',
    ).length
    harness.sender.exchanges[0]?.onSetCookie?.([SIGN_IN_RESPONSE_HEADER])
    harness.sender.exchanges[0]?.response.resolve(RESPONSE_200)
    // The declared request is refused while the stop is still being read; the stop's delivery comes after that.
    await until(harness, (current) => current.requestFailure !== undefined)
    // Act
    stackRead.resolve()
    const view = await until(
      harness,
      (current) => current.stopsHitDuringSignIn?.length === 1,
    )
    // Assert
    assert.deepEqual(view.stopsHitDuringSignIn, [0])
    assert.deepEqual(view.captures, [])
    assert.deepEqual(view.stopsReached, [])
    await waitUntil(
      () =>
        editor.requests.filter((request) => request.command === 'continue')
          .length ===
        continuesBefore + 1,
      'the sign-in hit continued',
      5_000,
    )
    await harness.run.stop()
  },
)

/** The sentence a declared request carries when a pause of the server was still being read after the sign-in ran: it asks for no Continue, since whose pause it is stays unknown. */
const TERMINAL_PAUSE_SENTENCE =
  'The sign-in ran, but the declared request was not sent: a pause of the server was still being read. Stop this run (codebook_stop) and start a new run.'

// protects=a declared request refused after its sign-in because a pause of the server is still being read says the sign-in ran, the request was not sent, and the run must be stopped and started again, and asks for no Continue because whose pause it is is not known yet: the run consumed its one request, so no send is left; fails_when=the refusal keeps the generic sentence that asks to send again once the pause is reported, omits the stop that releases the running server, or says the learner held the pause although it may be a stop Codebook would resume (Cycle 0153 ship pass 1 S13, ship pass 2 T13); seam=the editor's real debugger behind a sign-in run, an exception stop whose stack read is held and the sign-in's response; no_claim=the learner's reading of the sentence
test(
  'a declared request refused after the sign-in while a pause is still being read tells the chat to stop the run and start a new one',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const stackRead = defer<void>()
    const { editor, harness } = await editorRun({
      editor: { stackTraceGate: stackRead.promise },
      run: { signIn: SIGN_IN },
    })
    await harness.run.sendRequest('key-1', { secret: SECRET })
    editor.adapter.stop('exception', undefined, {
      file: RUN_STOP_FILE,
      line: 30,
    })
    // Act
    harness.sender.exchanges[0]?.onSetCookie?.([SIGN_IN_RESPONSE_HEADER])
    harness.sender.exchanges[0]?.response.resolve(RESPONSE_200)
    const view = await until(
      harness,
      (current) => current.requestFailure !== undefined,
    )
    // Assert
    assert.equal(view.requestFailure?.code, 'REQUEST_FAILED')
    assert.equal(view.requestFailure?.message, TERMINAL_PAUSE_SENTENCE)
    stackRead.resolve()
    await harness.run.stop()
  },
)

// protects=a declared request whose own peer check finishes while a pause of the server is still being read ends with the same terminal sentence as the refusal before it; fails_when=the refusal at the write keeps the generic sentence that asks to send again (Cycle 0153 ship pass 1 S13); seam=the editor's real debugger behind a sign-in run, a held peer check of the declared request and an exception stop whose stack read is held; no_claim=the learner's reading of the sentence
test(
  'a declared request whose peer check ends while a pause is still being read ends with the terminal sentence',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const stackRead = defer<void>()
    const peerCheck = defer<void>()
    const peerCheckEntered = defer<void>()
    const runOptions: HarnessOptions = { signIn: SIGN_IN }
    const { editor, harness } = await editorRun({
      editor: { stackTraceGate: stackRead.promise },
      run: runOptions,
    })
    await harness.run.sendRequest('key-1', { secret: SECRET })
    // The declared request's peer check stays open until the stop arrived.
    runOptions.peerCheckGate = peerCheck.promise
    runOptions.onPeerCheckEntered = (): void => peerCheckEntered.resolve()
    harness.sender.exchanges[0]?.onSetCookie?.([SIGN_IN_RESPONSE_HEADER])
    harness.sender.exchanges[0]?.response.resolve(RESPONSE_200)
    await peerCheckEntered.promise
    // Act
    editor.adapter.stop('exception', undefined, {
      file: RUN_STOP_FILE,
      line: 30,
    })
    peerCheck.resolve()
    const view = await until(
      harness,
      (current) => current.requestFailure !== undefined,
    )
    // Assert
    assert.equal(view.requestFailure?.code, 'REQUEST_FAILED')
    assert.equal(view.requestFailure?.message, TERMINAL_PAUSE_SENTENCE)
    stackRead.resolve()
    await harness.run.stop()
  },
)

// protects=a declared request refused after the sign-in because the learner's Pause has produced no stop yet says the server has not stopped, not that the learner holds a pause to continue; fails_when=the refusal reads like a held pause, so the chat asks the learner to continue a stop that may never come (Cycle 0153 ship pass 3 U8); seam=the editor's real debugger behind a sign-in run, a held peer check of the declared request and an accepted Pause that no stop met; no_claim=the learner's reading of the sentence
test(
  'a declared request refused after the sign-in while the learner Pause has produced no stop says the server has not stopped yet',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const peerCheck = defer<void>()
    const peerCheckEntered = defer<void>()
    const runOptions: HarnessOptions = { signIn: SIGN_IN }
    const { editor, harness } = await editorRun({ run: runOptions })
    await harness.run.sendRequest('key-1', { secret: SECRET })
    // The declared request's peer check stays open until the learner pressed Pause.
    runOptions.peerCheckGate = peerCheck.promise
    runOptions.onPeerCheckEntered = (): void => peerCheckEntered.resolve()
    harness.sender.exchanges[0]?.onSetCookie?.([SIGN_IN_RESPONSE_HEADER])
    harness.sender.exchanges[0]?.response.resolve(RESPONSE_200)
    await peerCheckEntered.promise
    // Act
    editor.adapter.learnerPauses()
    peerCheck.resolve()
    const view = await until(
      harness,
      (current) => current.requestFailure !== undefined,
    )
    // Assert
    assert.equal(view.requestFailure?.code, 'REQUEST_FAILED')
    assert.equal(
      view.requestFailure?.message,
      'The declared request was not sent because the learner pressed Pause after the sign-in, which already ran, and the server has not stopped yet; Codebook never writes a request while a pause is pending. Let the learner continue the server in the debugger once it stops, then stop this run (codebook_stop) and start a new run.',
    )
    await harness.run.stop()
  },
)

// protects=a declared stop whose thread stopped again as an exception before the stop's stack read finished is no capture: the exception owns the thread's frames, so its variables never appear under the declared stop and the exception stays the learner's held pause; fails_when=the older stop is classified and captured after the thread stopped again, so the exception's local values are saved as the declared stop's capture (Cycle 0153 ship pass 2 T2); seam=the editor's real debugger behind the run, a held stack read, a learner Continue still waiting for its answer and an exception on the same thread and line; no_claim=the adapter's real message order
test(
  'an exception that stops the thread again before a declared stop was read is held and never captured as the declared stop',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const stackRead = defer<void>()
    const { editor, harness } = await editorRun({
      editor: { stackTraceGate: stackRead.promise },
      run: { stops: 2 },
    })
    await harness.run.sendRequest('key-1')
    hitDeclaredStop(editor, 0)
    const answerContinue = editor.adapter.learnerSendsContinue()
    // Act
    editor.adapter.stop('exception', undefined, {
      file: RUN_STOP_FILE,
      line: 14,
    })
    stackRead.resolve()
    const view = await until(
      harness,
      (current) => current.heldPause !== undefined,
    )
    answerContinue()
    // Assert
    assert.deepEqual(view.captures, [])
    assert.deepEqual(view.stopsReached, [])
    assert.equal(view.heldPause?.reason, 'exception')
    assert.equal(view.runFailure, undefined)
    await harness.run.stop()
  },
)

// protects=a sign-in hit whose thread stopped again before its stack read finished is dropped without failing the run: the refused automatic Continue of the replaced stop is no run failure, and the server keeps running with the newer stop held; fails_when=the replaced stop is reported as the sign-in's hit and its Continue, refused because the thread stopped again, ends the run with RUNTIME_FAILED (Cycle 0153 ship pass 2 T2); seam=the editor's real debugger behind a sign-in run, a held stack read and an exception on the same thread; no_claim=a real server's handler timing
test(
  'an exception that stops the thread again before a sign-in hit was read is held and does not fail the run',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const stackRead = defer<void>()
    const { editor, harness } = await editorRun({
      editor: { stackTraceGate: stackRead.promise },
      run: { signIn: SIGN_IN },
    })
    await harness.run.sendRequest('key-1', { secret: SECRET })
    hitDeclaredStop(editor, 0)
    const continuesBefore = editor.requests.filter(
      (request) => request.command === 'continue',
    ).length
    // Act
    editor.adapter.stop('exception', undefined, {
      file: RUN_STOP_FILE,
      line: 14,
    })
    stackRead.resolve()
    const view = await until(
      harness,
      (current) => current.heldPause !== undefined,
    )
    // Assert
    assert.equal(view.heldPause?.reason, 'exception')
    assert.equal(view.runFailure, undefined)
    assert.deepEqual(view.stopsHitDuringSignIn, [])
    assert.equal(
      editor.requests.filter((request) => request.command === 'continue')
        .length,
      continuesBefore,
    )
    await harness.run.stop()
  },
)

// protects=a request refused while the learner's Pause has produced no stop yet says the server has not stopped and names no stop to continue; fails_when=the refusal asks the learner to continue a pause that does not exist yet (Cycle 0153 ship pass 2 L1); seam=the editor's real debugger behind the run and an accepted Pause with no stop; no_claim=the learner's reading of the sentence
test(
  'a request refused while the learner Pause has produced no stop yet says the server has not stopped',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun()
    editor.adapter.learnerPauses()
    // Act
    const refusal = await refusalOf(harness.run.sendRequest('key-1'))
    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'LEARNER_PAUSED')
    assert.match(refusal.message, /has not stopped yet/)
    assert.equal(harness.sender.bytesWritten, 0)
    await harness.run.stop()
  },
)

// protects=a declared hit that arrived while the learner's Continue of the last held pause was still unanswered is neither captured nor continued before the answer: when the adapter then refuses the Continue the stop was never inside the request's window and is held as outside it; fails_when=the stop's stack read finishes first and the run publishes it as a capture on the verdict of the Continue, which the later refusal cannot take back (Cycle 0153 ship pass 2 T5, OV2, L3); seam=the editor's real debugger behind the run, the editor's Pause with its stop, a Continue request whose answer comes after the hit's stack read, then a refused answer; no_claim=the adapter's real message order
test(
  'a declared hit read before the learner Continue is refused is held outside the request and never captured',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun()
    await harness.run.sendRequest('key-1')
    editor.adapter.learnerPauses()
    editor.adapter.stop('pause', undefined, { file: RUN_STOP_FILE, line: 30 })
    await until(harness, (view) => view.state === 'learner-paused')
    const answerContinue = editor.adapter.learnerSendsContinue()
    const stackReadsBefore = editor.requests.filter(
      (request) => request.command === 'stackTrace',
    ).length
    hitDeclaredStop(editor, 0)
    await waitUntil(
      () =>
        editor.requests.filter((request) => request.command === 'stackTrace')
          .length > stackReadsBefore,
      "the hit's stack read",
      5_000,
    )
    // Let the stack read's answer reach the debugger before the Continue is answered.
    await new Promise((resolve) => setImmediate(resolve))
    // Act
    answerContinue({ rejected: true })
    // The learner's Pause stop was the run's first pause, the hit its second.
    await waitUntil(
      () => harness.run.view().pauseGeneration >= 2,
      'the hit reached the run',
      5_000,
    )
    // Assert
    const view = harness.run.view()
    assert.deepEqual(view.captures, [])
    assert.deepEqual(view.stopsReached, [])
    assert.equal(view.state, 'learner-paused')
    await harness.run.stop()
  },
)

// protects=a declared hit that arrived while the learner's Continue was unanswered is held outside the request when the answer lets only one thread run on and the learner's Pause of another thread is still held; fails_when=the stop keeps the window the Continue promised although thread 1 is still stopped, so it is captured while the learner holds a pause (Cycle 0153 ship pass 2 T5, OV2); seam=the editor's real debugger behind the run, two Pause stops (threads 1 and 2), a Continue for thread 2 answered with allThreadsContinued false and a declared hit on thread 3; no_claim=js-debug's per-thread semantics
test(
  'a declared hit is held outside the request when the answered Continue left another thread of the learner paused',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun()
    await harness.run.sendRequest('key-1')
    editor.adapter.learnerPauses({}, 1)
    editor.adapter.stop(
      'pause',
      undefined,
      { file: RUN_STOP_FILE, line: 30 },
      1,
    )
    editor.adapter.learnerPauses({}, 2)
    editor.adapter.stop(
      'pause',
      undefined,
      { file: RUN_STOP_FILE, line: 31 },
      2,
    )
    await until(harness, (view) => view.state === 'learner-paused')
    const answerContinue = editor.adapter.learnerSendsContinue(2)
    const stackReadsBefore = editor.requests.filter(
      (request) => request.command === 'stackTrace',
    ).length
    hitDeclaredStop(editor, 0, 3)
    await waitUntil(
      () =>
        editor.requests.filter((request) => request.command === 'stackTrace')
          .length > stackReadsBefore,
      "the hit's stack read",
      5_000,
    )
    await new Promise((resolve) => setImmediate(resolve))
    // Act
    answerContinue({ allThreadsContinued: false })
    // The two Pause stops were the run's first pauses, the hit its third.
    await waitUntil(
      () => harness.run.view().pauseGeneration >= 3,
      'the hit reached the run',
      5_000,
    )
    // Assert
    const view = harness.run.view()
    assert.deepEqual(view.captures, [])
    assert.deepEqual(view.stopsReached, [])
    assert.equal(view.state, 'learner-paused')
    await harness.run.stop()
  },
)

/** The arguments of the `continue` requests Codebook itself sent through the editor's adapter, in order, copied out of the loaded module's realm. */
function continueRequestsOf(
  editor: Awaited<ReturnType<typeof editorRun>>['editor'],
): unknown[] {
  return editor.requests
    .filter((request) => request.command === 'continue')
    .map((request): unknown => JSON.parse(JSON.stringify(request.arguments)))
}

// protects=Codebook never continues a sign-in hit while the learner holds an exception on another thread when the adapter cannot continue one thread alone: the continue would run every thread and erase the learner's exception; the hit stays held and the run keeps going; fails_when=the automatic continue names thread 2 alone, the adapter answers that every thread ran and the learner's exception disappears without the learner acting (Cycle 0153 ship pass 2 T6); seam=the editor's real debugger behind a sign-in run, an exception held on thread 1 and a declared hit on thread 2 during the sign-in; no_claim=js-debug's per-thread semantics
test(
  'a sign-in hit on another thread is held and not continued while the learner holds an exception and the adapter cannot continue one thread alone',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun({ run: { signIn: SIGN_IN } })
    await harness.run.sendRequest('key-1', { secret: SECRET })
    editor.adapter.stop(
      'exception',
      undefined,
      { file: RUN_STOP_FILE, line: 30 },
      1,
    )
    await until(harness, (view) => view.heldPause !== undefined)
    const continuesBefore = continueRequestsOf(editor).length
    // Act
    hitDeclaredStop(editor, 0, 2)
    await until(harness, (view) => view.pauseGeneration >= 2)
    // Assert
    const view = harness.run.view()
    assert.equal(continueRequestsOf(editor).length, continuesBefore)
    assert.equal(view.heldPause?.reason, 'exception')
    assert.equal(view.state, 'learner-paused')
    assert.equal(view.runFailure, undefined)
    await harness.run.stop()
  },
)

// protects=Codebook continues a sign-in hit on one thread alone when the adapter supports it, so the learner's exception on another thread stays held; fails_when=the continue names the thread without singleThread, and the adapter runs every thread (Cycle 0153 ship pass 2 T6); seam=the editor's real debugger behind a sign-in run whose adapter announces single-thread execution, an exception held on thread 1 and a declared hit on thread 2 during the sign-in; no_claim=js-debug's per-thread semantics
test(
  'a sign-in hit on another thread is continued on its own thread alone while the learner holds an exception',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun({
      editor: { supportsSingleThreadExecution: true },
      run: { signIn: SIGN_IN },
    })
    await harness.run.sendRequest('key-1', { secret: SECRET })
    editor.adapter.stop(
      'exception',
      undefined,
      { file: RUN_STOP_FILE, line: 30 },
      1,
    )
    await until(harness, (view) => view.heldPause !== undefined)
    const continuesBefore = continueRequestsOf(editor).length
    // Act
    hitDeclaredStop(editor, 0, 2)
    await waitUntil(
      () => continueRequestsOf(editor).length === continuesBefore + 1,
      'the sign-in hit continued',
      5_000,
    )
    await until(harness, (view) => view.stopsHitDuringSignIn?.length === 1)
    // Assert
    const view = harness.run.view()
    assert.deepEqual(continueRequestsOf(editor).slice(continuesBefore), [
      { threadId: 2, singleThread: true },
    ])
    assert.equal(view.heldPause?.reason, 'exception')
    assert.equal(view.runFailure, undefined)
    await harness.run.stop()
  },
)

// protects=a stop that names no thread closes the write guard until every thread ran on: the run writes no request while the server is stopped, and writes one once the learner continued it; fails_when=the stop is discarded because it carries no thread id, so the next request is written into a stopped server (Cycle 0153 ship pass 2 T7, OV1); seam=the editor's real debugger behind the run, an all-threads stop with no thread id and the learner's Continue; no_claim=which adapters report such a stop
test(
  'a stop that names no thread refuses the request until the learner continues it',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun()
    editor.adapter.stoppedWithoutThread()
    // Act
    const refusal = await refusalOf(harness.run.sendRequest('key-1'))
    const bytesWhileStopped = harness.sender.bytesWritten
    editor.adapter.learnerContinues()
    await harness.run.sendRequest('key-1')
    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'LEARNER_PAUSED')
    assert.equal(bytesWhileStopped, 0)
    assert.ok(harness.sender.bytesWritten > 0)
    await harness.run.stop()
  },
)

// protects=a declared request whose connection failed closes its attribution window at once, so a declared line hit while the exit of the server is still being checked is held outside the request and never captured as the failed request's stop; fails_when=the window stays open until the error report finishes its exit check, so the hit is captured as request stop 0 after the request already failed (Cycle 0153 ship pass 2 T8, OV4); seam=the editor's real debugger behind the run, a rejected declared response and an exit check that stays open; no_claim=a real connection reset
test(
  'a declared line hit after the declared request connection failed is held and not captured while the server exit is still being checked',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const exitCheck = defer<void>()
    const { editor, harness } = await editorRun()
    harness.server.waitForExit = async () => {
      await exitCheck.promise
      return undefined
    }
    await harness.run.sendRequest('key-1')
    // Act
    harness.sender.exchanges[0]?.response.reject(
      new StudyError('REQUEST_FAILED', 'connection reset'),
    )
    // Let the rejection reach the run before the stop arrives.
    await new Promise((resolve) => setImmediate(resolve))
    hitDeclaredStop(editor, 0)
    await until(
      harness,
      (view) => view.heldPause !== undefined || view.captures.length > 0,
    )
    // Assert
    const view = harness.run.view()
    assert.deepEqual(view.captures, [])
    assert.deepEqual(view.stopsReached, [])
    assert.equal(view.heldPause?.kind, 'unattributed')
    exitCheck.resolve()
    await harness.run.stop()
  },
)

// protects=the declared request that follows a sign-in closes its attribution window at once when its own connection fails, like the plain declared request; fails_when=only the sign-in's rejection closes the window, so a declared line hit while the exit check is open is captured as the failed request's stop (Cycle 0153 ship pass 2 T8, OV4); seam=the editor's real debugger behind a sign-in run, a declared exchange rejected after the sign-in answered and an exit check that stays open; no_claim=a real connection reset
test(
  'a declared line hit after the connection of the request that follows the sign-in failed is held and not captured',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const exitCheck = defer<void>()
    const { editor, harness } = await editorRun({ run: { signIn: SIGN_IN } })
    harness.server.waitForExit = async () => {
      await exitCheck.promise
      return undefined
    }
    await harness.run.sendRequest('key-1', { secret: SECRET })
    harness.sender.exchanges[0]?.onSetCookie?.([SIGN_IN_RESPONSE_HEADER])
    harness.sender.exchanges[0]?.response.resolve(RESPONSE_200)
    await waitUntil(
      () => harness.sender.exchanges.length === 2,
      'the declared request after the sign-in',
      5_000,
    )
    // Act
    harness.sender.exchanges[1]?.response.reject(
      new StudyError('REQUEST_FAILED', 'connection reset'),
    )
    await new Promise((resolve) => setImmediate(resolve))
    hitDeclaredStop(editor, 0)
    await until(
      harness,
      (view) => view.heldPause !== undefined || view.captures.length > 0,
    )
    // Assert
    const view = harness.run.view()
    assert.deepEqual(view.captures, [])
    assert.deepEqual(view.stopsReached, [])
    assert.equal(view.heldPause?.kind, 'unattributed')
    exitCheck.resolve()
    await harness.run.stop()
  },
)

// protects=a request is not written once the adapter reported the debuggee terminated, before the editor's own termination notice: nothing observes a request written then; fails_when=only the editor's termination notice ends the session for the write check, so a request goes out after the adapter's terminated event (Cycle 0153 ship pass 2 T9); seam=the editor's real debugger behind the run, a DAP terminated event, a held peer check and an exit check that stays open; no_claim=js-debug's real event order
test(
  'a node run writes no request once the adapter reported the session terminated before the editor ended it',
  { timeout: 15_000 },
  async () => {
    // Arrange
    codebookStopLedger.reset()
    const peerCheck = defer<void>()
    const peerCheckEntered = defer<void>()
    const { editor, harness } = await editorRun({
      run: {
        peerCheckGate: peerCheck.promise,
        onPeerCheckEntered: () => peerCheckEntered.resolve(),
      },
    })
    // Act
    const sending = refusalOf(harness.run.sendRequest('key-1'))
    await peerCheckEntered.promise
    editor.adapter.terminated()
    peerCheck.resolve()
    const refusal = await sending
    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'RUN_NOT_READY')
    assert.match(refusal.message, /debug session of the server ended/)
    assert.equal(harness.sender.bytesWritten, 0)
    assert.equal(codebookStopLedger.isWindowOpen('node-server-session'), false)
    await harness.run.stop()
  },
)

// protects=a request refused after the adapter reported the session terminated names the ended session, not a learner Pause that can never produce its stop; fails_when=the Pause the learner sent stays pending after the terminated event, so the chat is told to wait for a stop of a session that is gone (Cycle 0153 ship pass 3 U9); seam=the editor's real debugger behind the run, an accepted Pause and a DAP terminated event before the editor's termination notice; no_claim=js-debug's real event order
test(
  'a request refused after the adapter reported the session terminated names the ended session even with a Pause sent',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun()
    editor.adapter.learnerPauses()
    editor.adapter.terminated()
    // Act
    const refusal = await refusalOf(harness.run.sendRequest('key-1'))
    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'RUN_NOT_READY')
    assert.match(refusal.message, /debug session of the server ended/)
    assert.equal(harness.sender.bytesWritten, 0)
    await harness.run.stop()
  },
)

// protects=the response and the seventeenth hit may end the request's stops in the same turn and share one retirement: the answered request stays answered and the hit beyond the capture budget is continued uncaptured; fails_when=both callers retire the same breakpoints, one throws that a retirement is already pending, and an HTTP 200 turns into a run failure (Cycle 0153 ship pass 2 T10, OV5); seam=the editor's real debugger behind the run, sixteen captured hits, a seventeenth whose stack read is held and the response delivered before it is released; no_claim=the real timing of an adapter's stack read
test(
  'the response and the seventeenth hit share one retirement and leave the answered request answered',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const editorOptions: { stackTraceGate?: Promise<void> } = {}
    const { editor, harness } = await editorRun({ editor: editorOptions })
    await harness.run.sendRequest('key-1')
    for (let hit = 1; hit <= 16; hit += 1) {
      hitDeclaredStop(editor, 0)
      await until(harness, (view) => view.captures.length === hit)
      editor.adapter.learnerContinues()
      await until(harness, (view) => view.state === 'request-in-flight')
    }
    const lastStackRead = defer<void>()
    editorOptions.stackTraceGate = lastStackRead.promise
    hitDeclaredStop(editor, 0)
    const continuesBefore = continueRequestsOf(editor).length
    // Act
    harness.sender.exchanges[0]?.response.resolve(RESPONSE_200)
    await until(harness, (view) => view.state === 'responded')
    lastStackRead.resolve()
    await waitUntil(
      () =>
        harness.run.view().runFailure !== undefined ||
        continueRequestsOf(editor).length > continuesBefore,
      'the seventeenth hit continued or the run failed',
      5_000,
    )
    // Assert
    const view = harness.run.view()
    assert.equal(view.runFailure, undefined)
    assert.equal(view.captureBudgetExhausted, true)
    assert.equal(view.state, 'responded')
    await harness.run.stop()
  },
)

// protects=a response that ends the request while two stack reads are queued, each within its own deadline, keeps both hits as captures and leaves the run alive: the queue is drained under the reads' own deadlines, not one deadline for all of them; fails_when=the retirement waits for the whole queue under the deadline of a single read, so cumulative latency of healthy reads fails the run with RUNTIME_FAILED (Cycle 0153 ship pass 2 T11, OV6); seam=the editor's real debugger behind the run, a 600 ms read deadline in place of 20 s, two hits of the same declared stop on two threads whose stack reads take 350 ms each, and the response delivered at once; no_claim=the real adapter's latency
test(
  'two slow stack reads queued around the response each get their own deadline and the run stays alive',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun({
      editor: { stackTraceDelayMs: 350, readDeadlineMs: 600 },
    })
    await harness.run.sendRequest('key-1')
    hitDeclaredStop(editor, 0, 1)
    hitDeclaredStop(editor, 0, 2)
    // Act
    harness.sender.exchanges[0]?.response.resolve(RESPONSE_200)
    await until(harness, (view) => view.state === 'responded')
    await waitUntil(
      () =>
        harness.run.view().runFailure !== undefined ||
        harness.run.view().captures.length === 2,
      'both hits captured or the run failed',
      5_000,
    )
    // Assert
    const view = harness.run.view()
    assert.equal(view.runFailure, undefined)
    assert.deepEqual(view.stopsReached, [0, 0])
    await harness.run.stop()
  },
)

// Value: protects=a request near its 30 s running-time budget is not failed with REQUEST_TIMEOUT while its declared stop's request context is read: the budget stops counting when the stop arrives, the stop is captured as the request's, and once Codebook continues it the budget counts again for exactly the running time the request had left; fails_when=the budget runs on until the stop's classification reaches the run, so the request fails with REQUEST_TIMEOUT while the server stands at the right line, or the time held at the arrival is never given back; why_new=Cycle 0155 ship pass 1 (Codex): the context read, bounded by NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS (2 s), ran before onPause reached the pause's hold; seam=the editor's real debugger behind the run, the adapter holding the stop's evaluate until the test answers it, and the run harness's hand-moved clock; no_claim=how long js-debug takes to answer a real read
test(
  'a request whose running time would run out while its declared stop request context is read does not time out, and counts again after the stop is continued',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const contextRead = defer<{ result: string; variablesReference: number }>()
    let contextReads = 0
    const { editor, harness } = await editorRun({
      editor: {
        evaluateAnswer: () => {
          contextReads += 1
          return contextRead.promise
        },
      },
    })
    await harness.run.sendRequest('key-1')
    // 29 s of the request's 30 s of running time pass before the stop.
    harness.clock.advance(29_000)
    hitDeclaredStop(editor, 0)
    await waitUntil(
      () => contextReads === 1,
      'the request context read of the stop',
    )
    // Act
    // The read takes its whole 2 s bound by the run's clock.
    harness.clock.advance(2_000)
    const failureWhileRead = harness.run.view().requestFailure
    contextRead.resolve({
      result: `'{"context":"run-1/declared","seen":["run-1/declared"]}'`,
      variablesReference: 0,
    })
    const paused = await until(harness, (view) => view.state === 'paused')
    await harness.run.continue(paused.pause!)
    harness.clock.advance(999)
    const failureJustBeforeTheBudget = harness.run.view().requestFailure
    harness.clock.advance(1)
    const failureAtTheBudget = harness.run.view().requestFailure
    // Assert
    assert.equal(failureWhileRead, undefined)
    assert.equal(paused.captures[0]?.attribution, 'request')
    assert.equal(failureJustBeforeTheBudget, undefined)
    assert.equal(failureAtTheBudget?.code, 'REQUEST_TIMEOUT')
    await harness.run.stop()
  },
)

// Value: protects=a declared stop whose thread runs on while its request context is read gives the request back the running time its arrival held: the budget is held during the read and counts again from the learner's Continue, so the request still times out once the running time it had left has passed, and the stop is never captured; fails_when=the debugger drops the stop without telling the run, so the hold of its arrival is never released and the 30 s budget stops counting for good (only the 15-minute wall backstop is left), or the budget runs on during the read; why_new=Cycle 0155 ship pass 1 (Codex): the budget is held from a stop's arrival now, so a stop that is never reported must release it; seam=the editor's real debugger behind the run, the adapter holding the stop's evaluate while the learner's Continue is answered, and the run harness's hand-moved clock; no_claim=js-debug's real order of a Continue and an evaluate answer
test(
  'a declared stop whose thread runs on while its request context is read gives the request back its running time',
  { timeout: 15_000 },
  async () => {
    // Arrange
    const contextRead = defer<{ result: string; variablesReference: number }>()
    let contextReads = 0
    const { editor, harness } = await editorRun({
      editor: {
        evaluateAnswer: () => {
          contextReads += 1
          return contextRead.promise
        },
      },
    })
    await harness.run.sendRequest('key-1')
    // 29 s of the request's 30 s of running time pass before the stop.
    harness.clock.advance(29_000)
    hitDeclaredStop(editor, 0)
    await waitUntil(
      () => contextReads === 1,
      'the request context read of the stop',
    )
    harness.clock.advance(2_000)
    const failureWhileRead = harness.run.view().requestFailure
    // Act
    editor.adapter.learnerContinues()
    contextRead.resolve({
      result: `'{"context":"run-1/declared","seen":["run-1/declared"]}'`,
      variablesReference: 0,
    })
    harness.clock.advance(999)
    const failureJustBeforeTheBudget = harness.run.view().requestFailure
    harness.clock.advance(1)
    const failureAtTheBudget = harness.run.view().requestFailure
    // Assert
    assert.equal(failureWhileRead, undefined)
    assert.equal(failureJustBeforeTheBudget, undefined)
    assert.equal(failureAtTheBudget?.code, 'REQUEST_TIMEOUT')
    assert.deepEqual(harness.run.view().captures, [])
    await harness.run.stop()
  },
)
