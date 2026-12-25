import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as nextEventLoopTurn } from 'node:timers/promises'

import {
  NODE_SERVER_REQUEST_CONTEXT_EXPRESSION,
  NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS,
} from '../constants'
import type {
  NodeServerDebugger,
  NodeServerDebuggerPause,
} from '../nodeServerDebugger'
import { codebookStopLedger } from '../runtimeSupport/codebookStopLedger'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { defer } from './utils/defer'
import {
  EDITOR_WORKSPACE,
  editorHarness,
  OWNED_IDS,
  STOP_FILE,
} from './utils/nodeServerEditorHarness'

/** The declared stop of every test here: line 14 of the harness's file. */
const ONE_STOP = [{ line: 14, column: 3 }]

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

/** Collects what a debugger reports and lets a test await the next pause. */
function listen(debug: NodeServerDebugger) {
  let waiting = defer<NodeServerDebuggerPause>()
  debug.subscribe({
    onPause: (pause) => {
      waiting.resolve(pause)
      waiting = defer()
    },
    onResume: () => undefined,
    onEnd: () => undefined,
  })
  return { nextPause: () => waiting.promise }
}

/**
 * Attaches the harness's debugger, arms its one stop and releases the entry pause.
 * @param editor - The editor harness.
 * @returns The debugger, its journal and the pauses it reports.
 */
async function releasedDebugger(
  editor: Awaited<ReturnType<typeof editorHarness>>,
) {
  const created = editor.createDebugger(ONE_STOP)
  await created.debug.attach({
    endpoint: 'ws://127.0.0.1:9229/abc',
    packageRoot: EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    signal: AbortSignal.timeout(5_000),
  })
  const heard = listen(created.debug)
  await created.debug.armStops(
    [
      {
        declaredStopIndex: 0,
        path: 'src/routes/users.ts',
        file: STOP_FILE,
        line: 14,
        column: 3,
        hash: 'a'.repeat(64),
        inspections: [],
      },
    ],
    AbortSignal.timeout(5_000),
  )
  await created.debug.releaseEntry(AbortSignal.timeout(5_000))
  return { ...created, heard }
}

// Value: protects=a declared hit inside the request window is reported with the request context its paused top frame answered: one DAP evaluate of the product's expression on that frame, in the repl context the Next route read uses, whose quoted string js-debug renders; fails_when=the debugger reads no context, evaluates on no frame or another expression, or drops the answer, so the run keeps judging by timing; why_new=Issue 388 task 1 (O1): the server run never evaluated in a paused frame; seam=the editor harness's adapter answering the evaluate as js-debug renders a string; no_claim=js-debug's own answer on Node or Bun (the native check)
test('a declared hit inside the request window carries the request context its paused frame answered', async () => {
  // Arrange
  const editor = await editorHarness({
    evaluateAnswer: () => ({
      result: `'{"context":"run-9/declared","seen":["run-9/declared"]}'`,
      variablesReference: 0,
    }),
  })
  const { debug, heard } = await releasedDebugger(editor)
  debug.setRequestWindow(true)
  // Act
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  const pause = await heard.nextPause()
  // Assert
  assert.deepEqual(plain(pause.requestContext), {
    kind: 'read',
    context: 'run-9/declared',
    seen: ['run-9/declared'],
  })
  assert.deepEqual(
    plain(
      editor.requests
        .filter((request) => request.command === 'evaluate')
        .map((request) => request.arguments),
    ),
    [
      {
        expression: NODE_SERVER_REQUEST_CONTEXT_EXPRESSION,
        frameId: 1,
        context: 'repl',
      },
    ],
  )
  await debug.release()
})

// Value: protects=a declared hit that arrived while the request window was closed is reported without any frame read: the run holds it as outside the request whatever its context says; fails_when=the debugger evaluates on every declared hit, adding a read the run never uses; why_new=Issue 388 task 1; seam=the editor harness with the window closed; no_claim=none
test('a declared hit outside the request window is reported without reading its request context', async () => {
  // Arrange
  const editor = await editorHarness({
    evaluateAnswer: () => ({ result: "'no-store'", variablesReference: 0 }),
  })
  const { debug, heard } = await releasedDebugger(editor)
  debug.setRequestWindow(false)
  // Act
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  const pause = await heard.nextPause()
  // Assert
  assert.equal(pause.inRequestWindowAtStop, false)
  assert.equal(pause.requestContext, undefined)
  assert.deepEqual(
    editor.requests.filter((request) => request.command === 'evaluate'),
    [],
  )
  await debug.release()
})

// Value: protects=a declared hit inside the window whose context puts its work outside every request of the run is recorded as no stop of Codebook's, so the learner gets the keyboard at the stop the run holds for them; fails_when=the stop ledger still calls the held stop Codebook's because it came inside the window; why_new=Issue 388 task 1 (O1: the unattributed row); seam=the editor harness's adapter answering a context of null with the run's declared value met; no_claim=the workspace's keyboard handling
test('a declared hit whose request context is outside every request of the run is no stop Codebook caused', async () => {
  // Arrange
  codebookStopLedger.reset()
  const editor = await editorHarness({
    evaluateAnswer: () => ({
      result: `'{"context":null,"seen":["run-9/declared"]}'`,
      variablesReference: 0,
    }),
  })
  const { debug, heard } = await releasedDebugger(editor)
  debug.setRequestWindow(true)
  // Act
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  const pause = await heard.nextPause()
  // Assert
  assert.equal(pause.inRequestWindowAtStop, true)
  assert.equal(
    codebookStopLedger.isCodebookCausedStop('node-server-session'),
    false,
  )
  await debug.release()
})

// Value: protects=a declared hit that arrived while the sign-in's window was open is recorded as no stop of Codebook's even when its context reads as the declared request's, as the run holds such a stop outside the request, so the learner gets the keyboard at the stop the run leaves to them; fails_when=the ledger judges the context without the sign-in phase of the arrival and calls the stop Codebook's while the run holds it for the learner; why_new=Cycle 0155 ship pass 1 (Codex, both passes): the run no longer captures a declared context during the sign-in, and the ledger must read the same verdict; seam=the editor harness's adapter answering the declared request's context in a window the run opened for the sign-in; no_claim=the workspace's keyboard handling
test('a declared hit that arrived in the sign-in window is no stop Codebook caused even in the declared request context', async () => {
  // Arrange
  codebookStopLedger.reset()
  const editor = await editorHarness({
    evaluateAnswer: () => ({
      result: `'{"context":"run-9/declared","seen":["run-9/sign-in","run-9/declared"]}'`,
      variablesReference: 0,
    }),
  })
  const { debug, heard } = await releasedDebugger(editor)
  debug.setRequestWindow(true, { signIn: true })
  // Act
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  const pause = await heard.nextPause()
  // Assert
  assert.equal(pause.inSignInAtStop, true)
  assert.equal(
    codebookStopLedger.isCodebookCausedStop('node-server-session'),
    false,
  )
  await debug.release()
})

// Value: protects=an adapter that refuses the frame read leaves the declared hit without a context, so the run judges it by the request window as before, and the refusal is journaled; fails_when=the refusal fails the classification (the stop is never reported) or invents a context; why_new=Issue 388 task 1 (O1: the no-answer row); seam=the editor harness's adapter throwing on evaluate; no_claim=which runtimes refuse
test('a refused request context read leaves the declared hit without a context and journals the refusal', async () => {
  // Arrange
  const editor = await editorHarness({
    evaluateAnswer: () => {
      throw new Error('Evaluation failed: the frame is not available')
    },
  })
  const { debug, heard, events } = await releasedDebugger(editor)
  debug.setRequestWindow(true)
  // Act
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  const pause = await heard.nextPause()
  // Assert
  assert.equal(pause.declaredStopIndex, 0)
  assert.equal(pause.requestContext, undefined)
  // The thrown error comes from another realm than the loaded debugger's, so only its text is compared.
  const journaled = events
    .filter((event) => event.type === 'node-server.debugger-error')
    .map((event) => JSON.stringify(event.detail))
  assert.equal(journaled.length, 1)
  assert.match(
    journaled[0] ?? '',
    /Evaluation failed: the frame is not available/,
  )
  await debug.release()
})

// Value: protects=a declared hit inside the request window whose request-context read the adapter never answers is still reported once NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS passes, without a context and as Codebook's stop by the window, so the run judges it by timing, and the timeout is journaled; fails_when=the read waits without its bound or with a longer one (the stop is never reported and the server stays paused), or the hit is reported before the bound passed without an answer; why_new=Cycle 0155 review round (D7 lens): no test covered an unanswered read; seam=the editor harness's adapter that never answers evaluate, and node:test's mocked setTimeout, which the loaded debugger and awaitResponse read at call time; no_claim=how fast js-debug answers on a real frame
test('a declared hit whose request context read is never answered is reported by its window once the read bound passes', async (t) => {
  // Arrange
  codebookStopLedger.reset()
  const editor = await editorHarness({
    evaluateAnswer: () => new Promise<never>(() => undefined),
  })
  const { debug, heard, events } = await releasedDebugger(editor)
  debug.setRequestWindow(true)
  const reported: NodeServerDebuggerPause[] = []
  void heard.nextPause().then((pause) => reported.push(pause))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // Act
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  // The harness answers the stack read from a 0 ms timer: one turn arms it, one tick fires it, and one turn lets the debugger send the context read.
  await nextEventLoopTurn()
  t.mock.timers.tick(1)
  await nextEventLoopTurn()
  const contextReads = editor.requests.filter(
    (request) => request.command === 'evaluate',
  ).length
  t.mock.timers.tick(NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS - 1)
  await nextEventLoopTurn()
  const reportedJustBeforeTheBound = reported.length
  t.mock.timers.tick(1)
  await nextEventLoopTurn()
  // Assert
  assert.deepEqual(
    {
      contextReads,
      reportedJustBeforeTheBound,
      reportedAtTheBound: reported.length,
    },
    { contextReads: 1, reportedJustBeforeTheBound: 0, reportedAtTheBound: 1 },
  )
  const [pause] = reported
  assert.equal(pause?.declaredStopIndex, 0)
  assert.equal(pause?.inRequestWindowAtStop, true)
  assert.equal(pause?.requestContext, undefined)
  assert.equal(
    codebookStopLedger.isCodebookCausedStop('node-server-session'),
    true,
  )
  // The timeout comes from another realm than the loaded debugger's, so only its text is compared.
  const journaled = events
    .filter((event) => event.type === 'node-server.debugger-error')
    .map((event) => JSON.stringify(event.detail))
  assert.equal(journaled.length, 1)
  assert.match(
    journaled[0] ?? '',
    /Timed out waiting for the stop's request context/,
  )
  t.mock.timers.reset()
  await debug.release()
})

// Value: protects=a declared hit whose thread runs on while its request context is read is never reported, and the thread's next stop is; fails_when=the hit is reported once its read answers although its thread ran on meanwhile, so the run holds or captures a pause that is gone and mixes two pauses' facts; why_new=the context read is a new wait between the stack read and the report (Issue 388); the ran-on tests of vscodeNodeServerDebugger.test.ts hold the stack read; seam=the editor harness's adapter holding the first evaluate until the thread ran on and stopped again; no_claim=js-debug's real order of a Continue and an evaluate answer
test('a declared hit whose thread runs on while its request context is read is not reported, and the next stop of the thread is', async () => {
  // Arrange
  codebookStopLedger.reset()
  const declaredAnswer = {
    result: `'{"context":"run-9/declared","seen":["run-9/declared"]}'`,
    variablesReference: 0,
  }
  const firstRead = defer<typeof declaredAnswer>()
  let contextReads = 0
  const editor = await editorHarness({
    // The first stop's read waits for the test; the next stop's read answers at once.
    evaluateAnswer: () => {
      contextReads += 1
      return contextReads === 1 ? firstRead.promise : declaredAnswer
    },
  })
  const { debug, heard } = await releasedDebugger(editor)
  debug.setRequestWindow(true)
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  await waitUntil(
    () => contextReads === 1,
    'the request context read of the first stop',
  )
  // Act
  editor.adapter.learnerContinues()
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  firstRead.resolve(declaredAnswer)
  const reported = await heard.nextPause()
  // Assert
  // Tokens count the adapter's stops: 1 the entry, 2 the stop that ran on while its context was read, 3 the current one.
  assert.equal(reported.token, 3)
  assert.equal(contextReads, 2)
  await debug.release()
})

// Value: protects=the run hears a declared hit's arrival before the debugger reads its request context, and a hit whose thread stops again before the reply to the learner's Continue ends with onResume before the newer stop arrives, so the run holds its running-time budget exactly while a stop of the server is being read; fails_when=the debugger announces no arrival (the request's budget runs on while the server is paused for the read) or drops the replaced stop without telling the run (the budget its arrival held never counts again); why_new=Cycle 0155 ship pass 1 (Codex): the request's budget kept running during the context read; seam=the editor harness's adapter holding the first evaluate, a learner Continue whose reply comes after the thread stopped again; no_claim=the run's own hold (ownedNodeServerRunEditor.test.ts covers it)
test('a declared hit is announced before its request context is read, and a hit replaced during the read ends before the next one arrives', async () => {
  // Arrange
  codebookStopLedger.reset()
  const declaredAnswer = {
    result: `'{"context":"run-9/declared","seen":["run-9/declared"]}'`,
    variablesReference: 0,
  }
  const firstRead = defer<typeof declaredAnswer>()
  let contextReads = 0
  const editor = await editorHarness({
    // The first stop's read waits for the test; the next stop's read answers at once.
    evaluateAnswer: () => {
      contextReads += 1
      return contextReads === 1 ? firstRead.promise : declaredAnswer
    },
  })
  const { debug } = await releasedDebugger(editor)
  const heard: string[] = []
  debug.subscribe({
    onArrival: (token) => heard.push(`arrival:${token}`),
    onPause: (pause) => heard.push(`pause:${pause.token}`),
    onResume: (token) => heard.push(`resume:${token}`),
    onEnd: () => undefined,
  })
  debug.setRequestWindow(true)
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  await waitUntil(
    () => contextReads === 1,
    'the request context read of the first stop',
  )
  const heardDuringTheRead = [...heard]
  // Act
  const answerContinue = editor.adapter.learnerSendsContinue()
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  answerContinue()
  firstRead.resolve(declaredAnswer)
  await waitUntil(
    () => heard.includes('pause:3'),
    'the report of the stop that replaced the first',
  )
  // Assert
  // Tokens count the adapter's stops: 1 the entry, 2 the stop replaced while its context was read, 3 the current one.
  assert.deepEqual(heardDuringTheRead, ['arrival:2'])
  assert.deepEqual(heard, ['arrival:2', 'resume:2', 'arrival:3', 'pause:3'])
  await debug.release()
})

// protects=who gets the keyboard at a stop between two requests of a run: a stop whose context names an earlier request is Codebook's, one nobody can place is the learner's, as the run holds it; fails_when=the open window alone makes it Codebook's, so the run and the editor disagree; no_claim=js-debug's own answer
test('between two requests a declared hit is Codebook’s only when its context names a request', async () => {
  // Arrange
  const answers = [
    `'{"context":"run-9/declared","seen":["run-9/declared"]}'`,
    "'no-store'",
  ]
  const verdicts: boolean[] = []
  for (const result of answers) {
    const editor = await editorHarness({
      evaluateAnswer: () => ({ result, variablesReference: 0 }),
    })
    const { debug, heard } = await releasedDebugger(editor)
    debug.setRequestWindow(true, { signIn: false, betweenRequests: true })
    // Act
    editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
      file: STOP_FILE,
      line: 14,
    })
    const pause = await heard.nextPause()
    verdicts.push(codebookStopLedger.isCodebookCausedStop(pause.sessionId))
    await debug.release()
  }
  // Assert
  assert.deepEqual(verdicts, [true, false])
})
