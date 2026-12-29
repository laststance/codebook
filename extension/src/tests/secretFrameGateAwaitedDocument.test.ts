import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { AwaitedDocument } from '../configuredBrowserRun/awaitedDocument'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import {
  SecretFrameGate,
  type SecretFrameFailureReason,
} from '../runtimeSupport/secretFrameGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  LARAVEL_ORIGIN,
  laravelRunHarness,
  pausedAt,
  pressAndLeavePageStop,
} from './utils/laravelRunHarness'
import { closeRealChrome, openRealChromePage } from './utils/realChromePage'
import {
  APP_ORIGIN,
  publishedPause,
  routeHandlerHit,
  routeHandlerRunHarness,
  sendOperation,
} from './utils/routeHandlerRunHarness'

after(closeRealChrome)

const PASSWORD = 'made-up-passphrase'

/** A page whose answers a test writes: `documentOrigin` names the document that stands, `isSilent` holds every question as Chrome does, and each document has its own observers. */
function scriptedPage() {
  const page = {
    isSilent: false,
    documentOrigin: 1,
    /** What the observers of the current document report. */
    unsafeSinceMs: undefined as number | undefined,
    asked: 0,
    observed: new Set<string>(),
    /** Another document takes the place of this one, and its observers with it. */
    commit(): void {
      page.documentOrigin += 1
      page.observed.clear()
      page.isSilent = false
    },
    async evaluate(expression: string): Promise<unknown> {
      page.asked += 1
      if (page.isSilent) throw new Error('Runtime.evaluate timed out')
      if (expression === 'performance.timeOrigin') return page.documentOrigin
      const name = /__codebookSecretFrameGate\d+/.exec(expression)?.[0] ?? ''
      if (!expression.startsWith('window[')) {
        page.observed.add(name)
        return { ok: true, origin: page.documentOrigin }
      }
      if (!page.observed.has(name)) return null
      return {
        now: Date.now(),
        open: page.unsafeSinceMs ?? null,
        unsafe: [],
        ...(page.unsafeSinceMs !== undefined && {
          reason: 'control-not-password',
        }),
      }
    },
  }
  return page
}

/** Arms a gate on a scripted page. */
async function armedOn(page: ReturnType<typeof scriptedPage>) {
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => failures.push(reason),
  })
  await gate.arm('#password', PASSWORD)
  return { gate, failures }
}

// Value: protects=a sign-in form that loads a document keeps its run while the server holds the answer back, and keeps no picture nobody checked; fails_when=the silence of the page counts as a password control that stopped being safe, or each image waits for an answer; no_claim=a real page, whose answers are scripted here
test('while the page waits for its next document images are withheld without a question, and the new document is checked again', async () => {
  // Arrange
  const page = scriptedPage()
  const { gate, failures } = await armedOn(page)
  gate.awaitDocument()
  page.isSilent = true
  const askedBefore = page.asked
  // Act
  const meanwhile = await gate.admitFrame(Date.now())
  const pictureMeanwhile = await gate.admitCapture(Date.now(), Date.now())
  const askedMeanwhile = page.asked - askedBefore
  page.commit()
  gate.endDocumentWait()
  const first = await gate.admitFrame(Date.now())
  await delay(5)
  const next = await gate.admitFrame(Date.now())
  // Assert
  assert.deepEqual([meanwhile, pictureMeanwhile], ['drop', 'drop'])
  assert.equal(askedMeanwhile, 0)
  // Its time touches the wait, which nobody can vouch for afterwards.
  assert.equal(first, 'drop')
  assert.equal(next, 'pass')
  assert.deepEqual(failures, [])
  assert.deepEqual(gate.withheld, { crossOriginFrame: 0, secretNotVerified: 3 })
})

// Value: protects=the same when the question went out right before Codebook heard of the form's request; fails_when=only a wait that began before the question excuses the silence, also when it is over as the question runs out of time; no_claim=how long a question may take
test('a question that the wait for the next document held up fails nothing', async () => {
  // Arrange
  const page = scriptedPage()
  const { gate, failures } = await armedOn(page)
  const answer = page.evaluate
  let runOutOfTime: (() => void) | undefined
  page.evaluate = () =>
    new Promise((_resolve, reject) => {
      runOutOfTime = (): void => reject(new Error('Runtime.evaluate timed out'))
    })
  // Act
  const image = gate.admitFrame(Date.now())
  await waitUntil(() => runOutOfTime !== undefined, 'the question')
  gate.awaitDocument()
  page.commit()
  gate.endDocumentWait()
  page.evaluate = answer
  runOutOfTime?.()
  const verdict = await image
  await delay(5)
  const next = await gate.admitFrame(Date.now())
  // Assert
  assert.deepEqual([verdict, next], ['drop', 'pass'])
  assert.deepEqual(failures, [])
})

// Value: protects=the gate stays closed on doubt: a page that answers nothing although it waits for no document still ends the run; fails_when=a wait that is over excuses every later silence; no_claim=why the page is silent
test('a page that stays silent after its next document came ends the run', async () => {
  // Arrange
  const page = scriptedPage()
  const { gate, failures } = await armedOn(page)
  gate.awaitDocument()
  page.commit()
  gate.endDocumentWait()
  await delay(5)
  page.isSilent = true
  // Act
  const verdict = await gate.admitFrame(Date.now())
  // Assert
  assert.equal(verdict, 'drop')
  assert.deepEqual(failures, ['observer-unanswered'])
})

// Value: protects=a page that kept its document (an answer without content, a download) and showed the password meanwhile still ends the run; fails_when=the wait forgets what the page's observer saw; no_claim=how the page came to show it
test('a password shown while a request led to no document ends the run', async () => {
  // Arrange
  const page = scriptedPage()
  const { gate, failures } = await armedOn(page)
  gate.awaitDocument()
  page.unsafeSinceMs = Date.now()
  const meanwhile = await gate.admitFrame(Date.now())
  // Act
  gate.endDocumentWait()
  const later = await gate.admitFrame(Date.now())
  // Assert
  assert.deepEqual([meanwhile, later], ['drop', 'drop'])
  assert.deepEqual(failures, ['control-not-password'])
})

// Value: protects=a sign-in that leads over a page which goes on by itself is followed, with the typed password watched on the page where it ends; fails_when=the page between, which was left before its check was in place, ends the run, or the password is forgotten there; no_claim=more such pages than the gate follows in a row
test('a page that leads on to a further document before its check is in place is followed', async () => {
  // Arrange
  const page = scriptedPage()
  const { gate, failures } = await armedOn(page)
  gate.awaitDocument()
  page.commit()
  gate.endDocumentWait()
  const isInstall = (expression: string): boolean =>
    !expression.startsWith('window[') && expression !== 'performance.timeOrigin'
  const answer = page.evaluate
  page.evaluate = async (expression) => {
    // The page between asks for the next document as soon as the gate looks at it.
    if (page.documentOrigin === 2 && isInstall(expression)) {
      gate.awaitDocument()
      throw new Error('Runtime.evaluate timed out')
    }
    return answer(expression)
  }
  await delay(5)
  // Act
  const between = await gate.admitFrame(Date.now())
  page.commit()
  gate.endDocumentWait()
  await gate.admitFrame(Date.now())
  await delay(5)
  const atTheEnd = await gate.admitFrame(Date.now())
  const failuresOfTheWay = [...failures]
  page.unsafeSinceMs = Date.now()
  await gate.admitFrame(Date.now() + 100)
  // Assert
  assert.equal(between, 'drop')
  assert.equal(atTheEnd, 'pass')
  assert.deepEqual(failuresOfTheWay, [])
  assert.deepEqual(failures, ['control-not-password'])
})

/** A sign-in form without a script, whose answer the server holds back until the test lets it go. */
async function signInServer(
  context: TestContext,
  answer: { status: number; location?: string },
  home: string,
) {
  let letGo = (): void => undefined
  const held = new Promise<void>((resolve) => (letGo = resolve))
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    if (request.method === 'POST') {
      void held.then(() => {
        response.writeHead(
          answer.status,
          answer.location ? { location: answer.location } : {},
        )
        response.end()
      })
      return
    }
    response.end(
      request.url === '/home'
        ? home
        : '<!doctype html><form method="post" action="/login"><input id="password" type="password" name="password"></form>',
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  return { origin: `http://127.0.0.1:${port}`, letGo }
}

/**
 * Types the password into a real form, sends it, and asks for a picture while the server holds the answer back, then for some after it came.
 * @returns The verdicts and what the gate failed with; `undefined` without a Chrome on this machine.
 */
async function signedInThrough(
  context: TestContext,
  answer: { status: number; location?: string },
  home = '<!doctype html><h1>Welcome</h1>',
) {
  const page = await openRealChromePage(context, '<body></body>')
  if (!page) return undefined
  const { cdp } = page
  const { origin, letGo } = await signInServer(context, answer, home)
  const evaluate = async (expression: string): Promise<unknown> => {
    const { result } = await cdp.requestQuietly(
      'Runtime.evaluate',
      { expression, returnByValue: true },
      2_000,
    )
    return result.value
  }
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate,
    onFailure: (reason) => failures.push(reason),
  })
  const waits: string[] = []
  let mainFrameId: string | undefined
  const awaited = new AwaitedDocument({
    gate: {
      awaitDocument: () => {
        waits.push('begins')
        gate.awaitDocument()
      },
      endDocumentWait: () => {
        waits.push('ends')
        gate.endDocumentWait()
      },
      withholdOtherSite: () => gate.withholdOtherSite(),
      releaseOtherSite: () => gate.releaseOtherSite(),
    },
    isMainFrame: (frameId) => frameId === mainFrameId,
    isOwned: (asked) => asked === origin,
    onSentBack: () => undefined,
    onLongFormSentBack: () => undefined,
  })
  awaited.watch(cdp)
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (frame.parentId) return
    mainFrameId = frame.id
    awaited.noteDocument(frame)
  })
  await cdp.request('Page.enable', undefined)
  await cdp.request('Network.enable', {})
  await cdp.request('Page.navigate', { url: `${origin}/login` })
  await waitUntil(
    async () =>
      (await evaluate(
        "location.pathname === '/login' && document.readyState === 'complete'",
      )) === true,
    'the form',
  )
  await gate.arm('#password', PASSWORD)
  await evaluate("document.querySelector('#password').focus()")
  await cdp.request('Input.insertText', { text: PASSWORD })
  const typed = await gate.admitCapture(Date.now(), Date.now())
  waits.length = 0
  await evaluate('document.forms[0].submit()')
  await waitUntil(() => waits.length > 0, 'the request of the form')
  const whileHeld = await gate.admitCapture(Date.now(), Date.now())
  const failuresWhileHeld = [...failures]
  letGo()
  // A redirect tells of the same request once more, so the last word counts.
  await waitUntil(() => waits.at(-1) === 'ends', 'the end of the wait')
  // The first question finds the new document, whose check then begins.
  await gate.admitCapture(Date.now(), Date.now())
  await delay(150)
  const afterwards = await gate.admitCapture(Date.now(), Date.now())
  return { typed, whileHeld, failuresWhileHeld, afterwards, failures, waits }
}

// Value: protects=the run of a sign-in form without a script in a real browser: it goes on while the server stands, without a picture of that time, and the page after it is recorded again; fails_when=Chrome's silence during the navigation ends the run, or the wait has no end; no_claim=a browser other than Chrome
test('in Chrome a sign-in form keeps its run while the server holds the answer, and the next page is recorded', async (context) => {
  // Act
  const signedIn = await signedInThrough(context, {
    status: 303,
    location: '/home',
  })
  if (!signedIn) return
  // Assert
  assert.deepEqual(signedIn, {
    typed: 'pass',
    whileHeld: 'drop',
    failuresWhileHeld: [],
    afterwards: 'pass',
    failures: [],
    waits: ['begins', 'begins', 'ends'],
  })
})

// Value: protects=an answer that leaves the form on screen (204) ends the wait, so the form is recorded and watched again; fails_when=only a commit ends the wait and every later picture is lost; no_claim=a download, which Chrome reports the same way
test('in Chrome an answer without a page ends the wait, and the form is recorded again', async (context) => {
  // Act
  const signedIn = await signedInThrough(context, { status: 204 })
  if (!signedIn) return
  // Assert
  assert.deepEqual(signedIn, {
    typed: 'pass',
    whileHeld: 'drop',
    failuresWhileHeld: [],
    afterwards: 'pass',
    failures: [],
    waits: ['begins', 'ends'],
  })
})

// Value: protects=no picture shows a password that the page after the form prints; fails_when=the wait lets the new page through unchecked; no_claim=a password the page changed before it printed it
test('in Chrome a page after the form that prints the password ends the run', async (context) => {
  // Act
  const signedIn = await signedInThrough(
    context,
    { status: 303, location: '/home' },
    `<!doctype html><p>Your password is ${PASSWORD}</p>`,
  )
  if (!signedIn) return
  // Assert
  assert.deepEqual(signedIn.failuresWhileHeld, [])
  assert.equal(signedIn.afterwards, 'drop')
  assert.deepEqual(signedIn.failures, ['value-copied-to-text'])
})

const PASSWORD_OPERATION: RepositoryOperation = {
  kind: 'text',
  title: 'Password',
  selector: '#password',
  secret: 'ask-learner',
}
const SIGN_IN: RepositoryOperation = {
  kind: 'click',
  title: 'Sign in',
  selector: '#sign-in',
}
const PASSWORD_CONTROL = {
  '#password': { tagName: 'input', type: 'password' },
} as const

// Value: protects=the learner sees PHP at the stop that their sign-in form reached, with its values, and the page after it; fails_when=the run ends with SECRET_BECAME_VISIBLE and a cause that is not true; no_claim=a real page, whose silence the stand-in repeats
test('a run stops in the PHP that a sign-in form without a script reached, and goes on to its result', async (context) => {
  // Arrange
  let isWaiting = false
  const harness = await laravelRunHarness(context, {
    operations: [PASSWORD_OPERATION, SIGN_IN],
    operationOptions: { stopOperations: [2, 2], controls: PASSWORD_CONTROL },
    extra: {
      consultSecretFrameGate: true,
      isGateUnanswered: () => isWaiting,
    },
  })
  const { run } = harness
  await run.prepare()
  run.action('op-1', 'repository-operation', { learnerSecret: PASSWORD })
  await waitUntil(() => run.view().status === 'ready', 'the typed password')
  await pressAndLeavePageStop(harness, 2)
  // Act
  isWaiting = true
  const request = harness.php.hit(
    1,
    await harness.sent('9', 'POST', '/login', { type: 'Document' }),
  )
  const stop = await pausedAt(harness, 'server')
  const pictureAtTheStop = run.view().captures['paused-server']
  await run.continue('server', stop.pause)
  await request
  isWaiting = false
  harness.emitPageEvent('Page.frameNavigated', {
    frame: { id: 'main', url: `${LARAVEL_ORIGIN}/home`, loaderId: 'loader' },
  })
  await waitUntil(
    () => ['completed', 'failed'].includes(run.view().status),
    'the end of the run',
  )
  // Assert
  assert.deepEqual([...run.view().failures], [])
  assert.equal(run.view().status, 'completed')
  assert.equal(pictureAtTheStop?.status, 'withheld')
  assert.equal(pictureAtTheStop?.withheldReason, 'secret-not-verified')
  assert.equal(
    stop.apiRequest?.state === 'attributed' && stop.apiRequest.path,
    '/login',
  )
  assert.equal(run.view().captures.after?.status, 'captured')
})

// Value: protects=the same form in a Next.js app, whose route handler stands at a stop; fails_when=only the run of a Laravel page is told of the page's document request; no_claim=a server action, which Next sends as a fetch
test('a run stops in the route handler that a sign-in form without a script reached', async (context) => {
  // Arrange
  let isWaiting = false
  const harness = await routeHandlerRunHarness(context, {
    operations: [PASSWORD_OPERATION, SIGN_IN],
    stopOperations: [2],
    extra: {
      consultSecretFrameGate: true,
      isGateUnanswered: () => isWaiting,
      operations: {
        operations: [PASSWORD_OPERATION, SIGN_IN],
        stopOperations: [2],
        stopParticipants: ['server'],
        controls: PASSWORD_CONTROL,
      },
    },
  })
  const { run } = harness
  await run.prepare()
  run.action('op-1', 'repository-operation', { learnerSecret: PASSWORD })
  await waitUntil(() => run.view().status === 'ready', 'the typed password')
  await sendOperation(harness, 2)
  // Act
  isWaiting = true
  harness.pageRequest.start(
    '9',
    `${APP_ORIGIN}/api/todos`,
    'Document',
    'main',
    'POST',
  )
  routeHandlerHit(harness, { handlerName: 'POST' })
  await publishedPause(harness)
  // Assert
  assert.deepEqual([...run.view().failures], [])
  assert.equal(run.view().captures['paused-server']?.status, 'withheld')
})
