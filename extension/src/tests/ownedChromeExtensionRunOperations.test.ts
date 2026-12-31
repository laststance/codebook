import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createChromeExtensionActionExecutor,
  type ExtensionClickReceipt,
} from '../chromeExtensionActionExecutor'
import type { ChromeExtensionConfiguration } from '../chromeExtensionConfigSchemas'
import type { ChromeExtensionHistorySink } from '../chromeExtensionHistorySink'
import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  createRunHarness,
  HARNESS_CONFIGURATION,
  resolvedHarnessRun,
  settledReceipt,
  type HarnessBehaviour,
} from './utils/chromeExtensionRunHarness'
import { defer } from './utils/defer'

/** A run over fake parts, with everything it told its history in the order of telling. */
function recordingHarness(behaviour: HarnessBehaviour = {}) {
  const told: string[] = []
  const endedTitles: (string | undefined)[] = []
  const results: Parameters<ChromeExtensionHistorySink['resultObserved']>[1][] =
    []
  const history: ChromeExtensionHistorySink = {
    frameObserver: {
      elapsedMs: () => 0,
      frame: () => undefined,
      closed: () => undefined,
    },
    livePartialCode: undefined,
    pauseOpened: ({ stopIndex }) => told.push(`paused at stop ${stopIndex}`),
    pinned: () => undefined,
    captured: () => undefined,
    nowMs: () => 0,
    pauseClosed: (_pauseId, reason) => told.push(`pause ended: ${reason}`),
    operationBegun: ({ index, kind, title }) =>
      told.push(`began ${index} ${kind} ${title}`),
    operationEnded: (index, outcome, title) => {
      told.push(`ended ${index} ${outcome}`)
      endedTitles.push(title)
    },
    resultObserved: (_observed, facts) => {
      told.push('result')
      results.push(facts)
    },
    surfaceEnded: () => undefined,
  }
  const harness = createRunHarness({
    ...behaviour,
    beginHistory: async () => history,
  })
  return { harness, told, endedTitles, results }
}

/** Runs a click that is refused or fails, and gives the code of its error. */
async function codeOfClick(
  harness: ReturnType<typeof createRunHarness>,
): Promise<string> {
  const failure = await harness.run.click().then(
    () => undefined,
    (error: unknown) => error,
  )
  assert.ok(failure instanceof StudyError)
  return failure.code
}

// Value: protects=the learner sees the press first and then what it set off, and sees when its work ended; fails_when=an operation is told behind its own pause, its end before its work ended, or behind the result; no_claim=the real executor's moment of telling (chromeExtensionActionExecutor.test.ts)
test('a run tells an operation before the pause it causes, and its end once its work has ended', async (context) => {
  // Arrange
  const worked = defer<void>()
  const { harness, told } = recordingHarness({
    receipts: {
      1: async () => {
        harness.openDeclaredPause(1, 'page')
        return settledReceipt(1, worked.promise, 'paused')
      },
    },
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act
  await harness.run.click()
  const whilePaused = [...told]
  const pause = harness.run.view().pauses[0]
  assert.ok(pause?.continueArguments)
  await harness.run.continue(pause.continueArguments)
  const whileWorking = [...told]
  worked.resolve()
  await waitUntil(
    () => harness.run.view().procedure.clickWorkPending !== true,
    "the first operation's work to end",
  )
  await harness.run.click()
  await waitUntil(
    () => harness.run.view().phase === 'completed',
    'the run to end',
  )

  // Assert
  assert.deepEqual(whilePaused, [
    'began 1 click Open dialog',
    'paused at stop 1',
  ])
  assert.deepEqual(whileWorking, [
    'began 1 click Open dialog',
    'paused at stop 1',
    'pause ended: continue',
  ])
  assert.deepEqual(told, [
    'began 1 click Open dialog',
    'paused at stop 1',
    'pause ended: continue',
    'ended 1 done',
    'began 2 click Confirm',
    'ended 2 done',
    'result',
  ])
})

// Value: protects=a replay never tells of an end that nobody saw; fails_when=an operation that Stop cut off, or whose last answer was lost, is told as done or as failed; no_claim=how the executor finds that an answer was lost
test('an operation that Stop cuts off, or whose answer was lost, has no end in the history', async () => {
  // Arrange
  const cutOff = defer<void>()
  const stopped = recordingHarness({
    receipts: { 1: async () => settledReceipt(1, cutOff.promise, 'running') },
  })
  const lost = recordingHarness({
    receipts: {
      1: async (): Promise<ExtensionClickReceipt> => {
        throw new StudyError(
          'CLICK_OUTCOME_UNKNOWN',
          "The click's outcome is unknown; the extension may have reacted.",
        )
      },
    },
  })
  await stopped.harness.run.prepare()
  await lost.harness.run.prepare()

  // Act
  await stopped.harness.run.click()
  const stopping = stopped.harness.run.stop()
  cutOff.reject(new Error('The run is ending.'))
  await stopping
  const code = await codeOfClick(lost.harness)

  // Assert
  assert.equal(code, 'CLICK_OUTCOME_UNKNOWN')
  assert.deepEqual(stopped.told, ['began 1 click Open dialog'])
  assert.deepEqual(lost.told, ['began 1 click Open dialog'])
})

// Value: protects=an operation that did not go through reads as failed, and the same one can be tried again; fails_when=a failure is left without an end although it is known, or a refusal before the first input leaves a trace; no_claim=which refusals reach the page
test('an operation that fails is told as failed, one that is refused before its first input is not told at all', async (context) => {
  // Arrange
  const refusal = new StudyError(
    'SELECTOR_NOT_FOUND',
    'No element matches #open in the extension surface.',
  )
  let attempts = 0
  const tried = recordingHarness({
    receipts: {
      1: async () => {
        attempts += 1
        if (attempts === 1) throw refusal
        return settledReceipt(1)
      },
    },
  })
  const untouched = recordingHarness({
    ensureWorkerReadyFailure: new StudyError(
      'SERVICE_WORKER_NOT_ATTACHED',
      "The extension's service worker did not start.",
    ),
  })
  context.after(() => tried.harness.run.stop())
  context.after(() => untouched.harness.run.stop())
  await tried.harness.run.prepare()
  await untouched.harness.run.prepare()

  // Act
  const code = await codeOfClick(tried.harness)
  await tried.harness.run.click()
  const untouchedCode = await codeOfClick(untouched.harness)

  // Assert
  assert.equal(code, 'SELECTOR_NOT_FOUND')
  assert.deepEqual(tried.told, [
    'began 1 click Open dialog',
    'ended 1 failed',
    'began 1 click Open dialog',
    'ended 1 done',
  ])
  assert.equal(untouchedCode, 'SERVICE_WORKER_NOT_ATTACHED')
  assert.deepEqual(untouched.told, [])
})

// Value: protects=nothing that a learner typed, no folder of their computer and no sign that acts on a screen gets into a saved replay by way of a title or of a sentence about a control; fails_when=a title or such a sentence reaches the history as it was written; no_claim=the titles in the chat's own declaration
test('titles and sentences about controls reach the history without typed values, private folders and control signs', async (context) => {
  // Arrange
  const { harness, told, results } = recordingHarness({
    configuration: {
      ...(HARNESS_CONFIGURATION as ChromeExtensionConfiguration),
      seed: { secrets: ['note'] },
    },
    askStoredValues: async () => new Map([['note', 'summer-garden']]),
    resolved: resolvedHarnessRun({
      clicks: [
        {
          index: 1,
          title:
            'Open \u001b[31msummer-\u0007garden\u001b[0m\nin /repo/extension/popup.html',
          selector: '#open',
          kind: 'click',
          inputs: [],
        },
      ],
    }),
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act
  harness.executorInput.current?.onValueNote?.(
    'Operation 1 (summer-garden): the field shows\nsummer-garden of /repo/extension.',
  )
  await harness.run.click()
  await waitUntil(
    () => harness.run.view().phase === 'completed',
    'the run to end',
  )

  // Assert
  assert.equal(
    told[0],
    'began 1 click Open [masked] in <workspace>/extension/popup.html',
  )
  assert.deepEqual(results[0]?.valueNotes, [
    'Operation 1 ([masked]): the field shows [masked] of <workspace>/extension.',
  ])
  assert.deepEqual(harness.run.view().valueNotes, results[0]?.valueNotes)
})

/** One declared click on a button that saves. */
const SAVE = {
  index: 1,
  title: 'Save',
  selector: '#save',
  kind: 'click',
  inputs: [],
} as const

/** What the storage of an extension answers in which `saved` holds a value. */
const STORED_TEA: HarnessBehaviour['surfaceAnswers'] = {
  'Extensions.getStorageItems': () => ({ data: { saved: 'Tea' } }),
  'Target.createTarget': () => ({ targetId: 'host-page' }),
  'Target.attachToTarget': () => ({ sessionId: 'host-session' }),
}

// Value: protects=a popup whose button saves and closes it is told as it was: the press went through, and what it stored is read; fails_when=the end of an operation is told only after the wait for a stop, in which the popup goes, or the result of such a run is left unread; no_claim=when Chrome tells of the closed popup (chromeExtensionRunReplayRealChrome.test.ts)
test('a click whose own handler closes the popup is told as done, and what it stored is read', async (context) => {
  // Arrange
  let closePopup = (): void => undefined
  const { harness, told } = recordingHarness({
    createExecutor: createChromeExtensionActionExecutor,
    resolved: resolvedHarnessRun({
      clicks: [SAVE],
      observe: { kind: 'storage', key: 'saved' },
    }),
    surfaceAnswers: {
      ...STORED_TEA,
      'Input.dispatchMouseEvent': ({ type }) => {
        if (type === 'mouseReleased') setImmediate(() => closePopup())
        return {}
      },
    },
    timings: { settleMs: 300 },
  })
  closePopup = (): void =>
    harness.surface.emit('Target.targetDestroyed', {
      targetId: 'surface-target',
    })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act
  const answer = await harness.run.click()
  await waitUntil(() => harness.run.view().phase === 'failed', 'the run to end')

  // Assert
  assert.deepEqual(told, ['began 1 click Save', 'ended 1 done', 'result'])
  assert.deepEqual([answer.outcome, answer.clickDispatched], ['settled', true])
  assert.equal(harness.run.view().runFailure?.code, 'SURFACE_LOST')
  assert.deepEqual(harness.run.view().observed?.after, { value: 'Tea' })
})

// Value: protects=a press that went through reads as done also when the learner stops the run right after it; fails_when=its end is told only once no stop came for a second; no_claim=a press whose answer Stop cuts off (the test above of an operation that Stop cuts off)
test('a click that went through is told as done when the run is stopped right behind it', async () => {
  // Arrange
  const { harness, told } = recordingHarness({
    createExecutor: createChromeExtensionActionExecutor,
    resolved: resolvedHarnessRun({ clicks: [SAVE] }),
    timings: { settleMs: 300 },
  })
  await harness.run.prepare()

  // Act
  const answer = harness.run.click()
  await waitUntil(
    () =>
      harness.surface.sent.some(
        ({ params }) => params.type === 'mouseReleased',
      ),
    'the release to be sent',
  )
  await harness.run.stop()
  await answer

  // Assert
  assert.deepEqual(told.slice(0, 2), ['began 1 click Save', 'ended 1 done'])
})

// Value: protects=a stop that the learner let go in the editor's own toolbar reads as over at the operation that followed, and one that still stood does not; fails_when=the end of the first is told behind the operation; no_claim=how the replay shows both (extensionOperationReplay.test.ts)
test('a stop that was let go in the editor has ended before the next operation is told', async (context) => {
  // Arrange
  const { harness, told } = recordingHarness()
  context.after(() => harness.run.stop())
  await harness.run.prepare()
  const pause = harness.openDeclaredPause(1, 'page')
  harness.pauses.close(pause.sessionId, pause.threadId)

  // Act
  await harness.run.click()

  // Assert
  assert.deepEqual(told.slice(0, 3), [
    'paused at stop 1',
    'pause ended: continue',
    'began 1 click Open dialog',
  ])
})

/** Answers of a form with the field `#user`, whose text the page corrects, and the password field `#pw`. */
const SIGN_IN_FORM: HarnessBehaviour['surfaceAnswers'] = {
  'Runtime.callFunctionOn': (params) => {
    const declaration = String(params.functionDeclaration)
    if (declaration.includes('element-has-no-size'))
      return { result: { value: { ready: true, x: 1, y: 1 } } }
    const control = { type: params.objectId === '#pw' ? 'password' : 'text' }
    const isCorrected =
      params.objectId === '#user' &&
      JSON.stringify(params.arguments).includes('verify')
    return {
      result: {
        value: isCorrected
          ? { ready: false, reason: 'input-result-changed' }
          : { ready: true, control },
      },
    }
  },
}

// Value: protects=a password that the chat repeats in the title of its click is in no saved replay, no answer and no view of the run, and a name that its field shows stays readable; fails_when=the title is kept with a text whose field was not looked at yet, never gets back the name that is no secret, or a line that names the title is left as it was written; no_claim=a password that the extension itself shows or stores
test('a title that repeats what the click types is kept and told without the password', async (context) => {
  // Arrange
  const { harness, told, endedTitles, results } = recordingHarness({
    createExecutor: createChromeExtensionActionExecutor,
    resolved: resolvedHarnessRun({
      clicks: [
        {
          index: 1,
          title: 'Sign in as anna with river lantern',
          selector: '#go',
          kind: 'click',
          inputs: [
            { selector: '#user', text: 'anna' },
            { selector: '#pw', text: 'river lantern' },
          ],
        },
      ],
    }),
    surfaceAnswers: SIGN_IN_FORM,
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act
  const answer = await harness.run.click()
  await waitUntil(
    () => harness.run.view().phase === 'completed',
    'the run to end',
  )

  // Assert
  const note =
    'Input 1 of operation 1 (Sign in as anna with [masked]) was sent, but its control does not hold what was sent: the app changed it.'
  assert.equal(told[0], 'began 1 click Sign in as [masked] with [masked]')
  assert.deepEqual(endedTitles, ['Sign in as anna with [masked]'])
  assert.deepEqual(answer.valueNotes, [note])
  assert.deepEqual(results[0]?.valueNotes, [note])
  assert.deepEqual(harness.run.view().inputStates, [['plain', 'secret']])
  assert.ok(
    harness.viewportCalls.some(
      ([, text]) =>
        text === 'Performed "Sign in as anna with [masked]" (1 of 1)',
    ),
  )
  assert.equal(
    JSON.stringify([
      harness.viewportCalls,
      harness.journal,
      harness.run.view(),
    ]).includes('river lantern'),
    false,
  )
})

// Value: protects=a refused password is not told either, by the refusal that names its action; fails_when=the sentence of the answer or of the Application view repeats the title as it was written; no_claim=which fields the engine refuses
test('a refusal that names its action leaves out the password in the title', async (context) => {
  // Arrange
  const { harness } = recordingHarness({
    resolved: resolvedHarnessRun({
      clicks: [
        {
          index: 1,
          title: 'Type river lantern',
          kind: 'text',
          selector: '#pw',
          text: 'river lantern',
          inputs: [],
        },
      ],
    }),
    receipts: {
      1: async () => {
        throw new StudyError(
          'SECRET_INPUT_FROM_CHAT',
          'Operation 1 (Type river lantern) was not sent: its control reads as a secret.',
        )
      },
    },
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act
  const failure = await harness.run.click().then(
    () => undefined,
    (error: unknown) => error,
  )

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(
    [failure.code, failure.message],
    [
      'SECRET_INPUT_FROM_CHAT',
      'Operation 1 (Type [masked]) was not sent: its control reads as a secret.',
    ],
  )
  assert.equal(
    JSON.stringify([harness.viewportCalls, failure.causeDetail]).includes(
      'river lantern',
    ),
    false,
  )
})

// Value: protects=a password that a later action types is not kept in the title of an earlier one, which names it first; fails_when=only the action that types a text hides it, or a short text of another action hides letters of ordinary words; no_claim=a title that names a later text of fewer than four characters
test('a title that names the password of a later action is kept without it', async (context) => {
  // Arrange
  const { harness, told, endedTitles } = recordingHarness({
    resolved: resolvedHarnessRun({
      clicks: [
        {
          index: 1,
          title: 'Open the account of river lantern as a guest',
          selector: '#open',
          kind: 'click',
          inputs: [],
        },
        {
          index: 2,
          title: 'Sign in',
          selector: '#go',
          kind: 'click',
          inputs: [
            { selector: '#initial', text: 'a' },
            { selector: '#pw', text: 'river lantern' },
          ],
        },
      ],
    }),
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act
  await harness.run.click()
  await waitUntil(() => endedTitles.length > 0, 'the end of the first action')

  // Assert
  const title = 'Open the account of [masked] as a guest'
  assert.equal(told[0], `began 1 click ${title}`)
  assert.deepEqual(endedTitles, [title])
})

// Value: protects=a password of digits stays hidden in a title that is worded like one of Codebook's own sentences; fails_when=the number that such a sentence begins with is left out of the hiding for declared titles too; no_claim=the sentences themselves
test('a declared title that begins like a sentence of Codebook hides its password', async (context) => {
  // Arrange
  const { harness, told } = recordingHarness({
    resolved: resolvedHarnessRun({
      clicks: [
        {
          index: 1,
          title: 'Operation 7391 (Unlock)',
          selector: '#go',
          kind: 'click',
          inputs: [{ selector: '#pw', text: '7391' }],
        },
      ],
    }),
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act
  await harness.run.click()
  await waitUntil(() => told.length > 0, 'the operation')

  // Assert
  assert.equal(told[0], 'began 1 click Operation [masked] (Unlock)')
})

// Value: protects=an action that a stop held, and that is refused only once the learner continued, does not tell the password that its title repeats; fails_when=the refusal behind the stop goes to the run as it was worded; no_claim=a refusal before the call answered (the test above)
test('a refusal behind a stop leaves out the password in the title', async (context) => {
  // Arrange
  const worked = defer<void>()
  const { harness } = recordingHarness({
    resolved: resolvedHarnessRun({
      clicks: [
        {
          index: 1,
          title: 'Type river lantern',
          kind: 'text',
          selector: '#pw',
          text: 'river lantern',
          inputs: [],
        },
      ],
    }),
    receipts: {
      1: async () => settledReceipt(1, worked.promise, 'paused'),
    },
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()
  await harness.run.click()

  // Act
  worked.reject(
    new StudyError(
      'INPUT_PARTIAL',
      'Operation 1 (Type river lantern) was not sent: its control reads as a secret.',
    ),
  )
  await waitUntil(() => harness.run.view().phase === 'failed', 'the end')

  // Assert
  const told = JSON.stringify([harness.viewportCalls, harness.run.view()])
  assert.match(told, /Operation 1 \(Type \[masked\]\) was not sent/)
  assert.equal(told.includes('river lantern'), false)
})

// Value: protects=on a page that is loaded again the learner still sees each pause under the operation that caused it; fails_when=the next operation is told while a pause of the last one still waits for its page to be identified, and so stands before it; no_claim=how a page is identified (chromeExtensionContentScripts.test.ts)
test('an operation waits its turn behind a pause whose page is still being identified', async (context) => {
  // Arrange
  const identified = defer<Record<string, unknown>>()
  let isLoadingAgain = false
  const { harness, told } = recordingHarness({
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: 'http://127.0.0.1:41234/index.html',
      port: 41_234,
      isRunning: () => true,
      close: async () => undefined,
    }),
    resolved: {
      ...resolvedHarnessRun(),
      surface: { kind: 'content-script', path: 'built-in-host.html' },
      hostPage: {
        kind: 'built-in',
        hostname: '127.0.0.1',
        pathname: '/index.html',
      },
      stops: [
        {
          index: 1,
          path: 'content.js',
          absolutePath: '/repo/extension/content.js',
          line: 3,
          context: 'content-script',
          text: '',
          sha256: 'aa',
        },
      ],
    },
    surfaceAnswers: {
      'Page.getFrameTree': () =>
        isLoadingAgain
          ? identified.promise
          : { frameTree: { frame: { id: 'main', loaderId: 'first' } } },
    },
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act: the pause of a reload opens and is let go on before the page is known.
  isLoadingAgain = true
  harness.executorInput.current?.onDocumentReloadStarted?.()
  const pause = harness.openDeclaredPause(1, 'content-script')
  harness.pauses.close(pause.sessionId, pause.threadId)
  await harness.run.click()
  const beforeKnown = [...told]
  identified.resolve({
    frameTree: { frame: { id: 'main', loaderId: 'second' } },
  })
  await waitUntil(() => told.includes('ended 1 done'), 'the operation is told')

  // Assert
  assert.deepEqual(beforeKnown, [])
  assert.deepEqual(told.slice(0, 4), [
    'paused at stop 1',
    'pause ended: continue',
    'began 1 click Open dialog',
    'ended 1 done',
  ])
})

// Value: protects=a password that an action typed is read at no stop, whatever the variable is called, while the text of a plain field stays readable; fails_when=a value is hidden by its name alone, so `const field = 'river lantern'` shows it to the chat and in the replay; seam=the mask that the run gives its debugger; no_claim=how a debugger's values go through that mask (captureReplayDebugSnapshot.test.ts)
test('a stop hides a password that an action typed in a variable with a plain name', async (context) => {
  // Arrange
  const { harness } = recordingHarness({
    createExecutor: createChromeExtensionActionExecutor,
    resolved: resolvedHarnessRun({
      clicks: [
        {
          index: 1,
          title: 'Sign in',
          selector: '#go',
          kind: 'click',
          inputs: [
            { selector: '#user', text: 'annabel' },
            { selector: '#pw', text: 'river lantern' },
          ],
        },
      ],
    }),
    surfaceAnswers: SIGN_IN_FORM,
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act
  await harness.run.click()
  const shown = harness.debuggerState.input?.maskKnownText?.(
    "{who: 'annabel', field: 'river lantern'}",
  )

  // Assert
  assert.equal(shown, "{who: 'annabel', field: '[masked]'}")
})

// Value: protects=a stop in the handler of the typing hides the password too when the page turned a plain field into a password field as it got the focus; fails_when=the field is looked at once, with the focus, and again only after the text; seam=the page's answers; no_claim=a page that changes the field in the very moment of the text
test('a stop while a text is typed hides it when the field became one for passwords after it got the focus', async (context) => {
  // Arrange
  const shownWhileTyped: (string | undefined)[] = []
  const { harness } = recordingHarness({
    createExecutor: createChromeExtensionActionExecutor,
    resolved: resolvedHarnessRun({
      clicks: [
        {
          index: 1,
          title: 'Sign in',
          selector: '#go',
          kind: 'click',
          inputs: [{ selector: '#pw', text: 'river lantern' }],
        },
      ],
    }),
    surfaceAnswers: {
      'Runtime.callFunctionOn': (params) => {
        if (String(params.functionDeclaration).includes('element-has-no-size'))
          return { result: { value: { ready: true, x: 1, y: 1 } } }
        const isFocus = JSON.stringify(params.arguments).includes('"focus"')
        return {
          result: {
            value: {
              ready: true,
              control: { type: isFocus ? 'text' : 'password' },
            },
          },
        }
      },
      'Input.insertText': () => {
        shownWhileTyped.push(
          harness.debuggerState.input?.maskKnownText?.(
            "{field: 'river lantern'}",
          ),
        )
        return {}
      },
    },
  })
  context.after(() => harness.run.stop())
  await harness.run.prepare()

  // Act
  await harness.run.click()

  // Assert
  assert.deepEqual(shownWhileTyped, ["{field: '[masked]'}"])
})
