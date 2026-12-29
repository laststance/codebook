import assert from 'node:assert/strict'
import { after, mock, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { SECRET_FRAME_OBSERVER_GLOBAL } from '../constants'
import { Cdp } from '../runtimeSupport/cdp'
import {
  SecretFrameGate,
  type SecretFrameFailureReason,
  type SecretFrameVerdict,
} from '../runtimeSupport/secretFrameGate'

import {
  closeRealHeadlessChrome,
  launchRealHeadlessPage,
  type RealHeadlessPage,
} from './utils/realHeadlessPage'

// One headless Chrome serves the whole file (Cycle 0112); it ends with the file.
after(closeRealHeadlessChrome)

const PAGE =
  '<form><input id="pw" type="password" name="pw"></form><p id="note">hello</p>'
/** A pause longer than the margin around an unsafe time, so a frame can fall clearly before or after it. */
const CLEAR_OF_MARGIN_MS = 150

/** Starts a real page with a password control and a gate armed on it. */
async function armedGate(context: TestContext) {
  const page = await launchRealHeadlessPage(context)
  if (!page) return undefined
  await page.load(PAGE)
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw')
  return { page, gate, failures }
}

/** Lets a mutation callback run and the page clock move past `CLEAR_OF_MARGIN_MS`. */
async function settle(page: RealHeadlessPage): Promise<void> {
  await page.evaluate('1')
  await delay(CLEAR_OF_MARGIN_MS)
}

/** Waits two paints of the page, so the observer's check before a paint has run at least once since the call, whatever the machine's load. */
async function paints(page: RealHeadlessPage): Promise<void> {
  await page.evaluate(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(1))))',
  )
}

/** Types `value` into the armed control the way typed text arrives: the value, then an input event. */
async function typeIntoControl(
  page: RealHeadlessPage,
  value: string,
): Promise<void> {
  await page.evaluate(
    `(() => { const control = document.getElementById('pw'); control.value = ${JSON.stringify(value)}; control.dispatchEvent(new Event('input', { bubbles: true })) })()`,
  )
}

// protects=an unarmed gate passes every frame and every screenshot and never asks the page; fails_when=the gate checks images before a secret operation was sent, dropping frames of ordinary runs; no_claim=arming from the operation engine, which another lane wires
test('an unarmed gate passes every frame and screenshot without asking the page', async () => {
  // Arrange
  let asked = 0
  const gate = new SecretFrameGate({
    evaluate: async () => {
      asked += 1
      return null
    },
  })
  // Act
  const frame = await gate.admitFrame(Date.now())
  const capture = await gate.admitCapture(Date.now() - 10, Date.now())
  // Assert
  assert.deepEqual(
    [frame, capture, asked, gate.armed],
    ['pass', 'pass', 0, false],
  )
})

// protects=a gate whose observer stops answering fails the run once and drops every image after; fails_when=an unanswered observer lets frames through or never reports the failure; no_claim=a real page, the answers are scripted
test('an observer that stops answering drops every frame and fails once', async () => {
  // Arrange
  let answering = true
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: async () => (answering ? { ok: true } : null),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw')
  answering = false
  // Act
  const first = await gate.admitFrame(Date.now())
  const second = await gate.admitFrame(Date.now())
  // Assert
  assert.deepEqual([first, second], ['drop', 'drop'])
  assert.deepEqual(failures, ['observer-unanswered'])
  assert.equal(gate.failure, 'observer-unanswered')
})

// protects=ENG-5: frames captured after the old observer last verified the page and before the document replacement was noticed are dropped as an unrecorded gap, and frames after the release pass; fails_when=a show-password toggle followed at once by a navigating submit leaves its frames in the replay, or a frame after the release is dropped; no_claim=a real navigation (the evaluate function stands in for the page and its document time origin)
test('frames between the last verified answer and a document replacement are dropped, later frames pass', async () => {
  // Arrange
  let replaced = false
  let lastAnswer = 0
  const dropped: number[] = []
  const gate = new SecretFrameGate({
    evaluate: async (expression) => {
      if (expression === 'performance.timeOrigin') return replaced ? 2 : 1
      if (expression.includes('query()')) {
        if (replaced) return null
        lastAnswer = Date.now()
        return { now: lastAnswer, open: null, unsafe: [] }
      }
      return { ok: true, origin: 1 }
    },
    onDrop: (detail) => void dropped.push(detail.atMs),
  })
  await gate.arm('#password')
  const verified = await gate.admitFrame(Date.now())
  await delay(10)
  const capturedBeforeReplacement = lastAnswer + 5
  await delay(10)
  replaced = true
  // Act
  const inGap = await gate.admitFrame(capturedBeforeReplacement)
  await delay(10)
  const afterRelease = await gate.admitFrame(Date.now())
  // Assert
  assert.deepEqual(
    [verified, inGap, afterRelease, dropped, gate.armed],
    ['pass', 'drop', 'pass', [capturedBeforeReplacement], false],
  )
})

// protects=a secret too short to tell from page text drops every later image as an unrecorded gap and leaves the run alive, while a longer one keeps today's passing frames; fails_when=frames after a 1-3 character secret pass although its copies are never checked, or the run fails; no_claim=a real page (the evaluate function answers as a healthy page)
test('a 3-character secret drops frames from its send onward without failing the run, a 6-character one keeps passing', async () => {
  // Arrange
  const healthyPage = async (expression: string) => {
    if (expression === 'performance.timeOrigin') return 1
    if (expression.includes('query()'))
      return { now: Date.now(), open: null, unsafe: [] }
    return { ok: true, origin: 1 }
  }
  const failures: SecretFrameFailureReason[] = []
  const shortGate = new SecretFrameGate({
    evaluate: healthyPage,
    onFailure: (reason) => void failures.push(reason),
  })
  const longGate = new SecretFrameGate({ evaluate: healthyPage })
  const beforeSend = Date.now() - 1_000
  // Act
  const beforeShort = await shortGate.admitFrame(beforeSend)
  await shortGate.arm('#pw', 'ab1')
  await delay(10)
  const afterShort = await shortGate.admitFrame(Date.now())
  const laterShort = await shortGate.admitFrame(Date.now())
  await longGate.arm('#pw', 'ab1cd2')
  await delay(10)
  const afterLong = await longGate.admitFrame(Date.now())
  // Assert
  assert.deepEqual(
    [beforeShort, afterShort, laterShort, afterLong, failures],
    ['pass', 'drop', 'drop', 'pass', []],
  )
  assert.equal(shortGate.failure, undefined)
})

// protects=a safe password control lets its frames pass; fails_when=a verification of a safe control drops frames; no_claim=pixels, the gate does not read them
test('frames of a control that stays a password control pass', async (context) => {
  // Arrange
  const armed = await armedGate(context)
  if (!armed) return
  const { page, gate, failures } = armed
  await settle(page)
  // Act
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.equal(verdict, 'pass')
  assert.deepEqual(failures, [])
})

// protects=a password is typed on a later page of a Next 16 application, which keeps the sign-in page before in the document, hidden; fails_when=the hidden field counts, the watcher finds two controls and the run ends before the learner's password is typed; no_claim=what Next itself keeps
test('a password field that React keeps hidden does not stop the watcher of the one that is shown', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<main style="display: none !important"><input type="password"></main><main><input type="password"></main>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  // Act
  await gate.arm('input[type=password]')
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.equal(verdict, 'pass')
  assert.deepEqual(failures, [])
})

// protects=a toggle to text and back drops the frames of the unsafe interval and every frame after it, fails the run, and still passes a frame captured before the toggle; fails_when=a frame from the interval is stored, or the quick return to password lets later frames through; no_claim=the toggle is a script here; Chrome's paint of the dots is not checked
test('a quick toggle to text and back drops the unsafe interval and later frames', async (context) => {
  // Arrange
  const armed = await armedGate(context)
  if (!armed) return
  const { page, gate, failures } = armed
  await settle(page)
  const beforeToggle = Date.now() - 20
  await delay(CLEAR_OF_MARGIN_MS)
  // Act
  await page.evaluate("document.getElementById('pw').type = 'text'")
  await delay(CLEAR_OF_MARGIN_MS)
  const insideInterval = Date.now() - 20
  await page.evaluate("document.getElementById('pw').type = 'password'")
  await settle(page)
  const verdicts = [
    await gate.admitFrame(beforeToggle),
    await gate.admitFrame(insideInterval),
    await gate.admitFrame(Date.now() - 20),
  ]
  // Assert
  assert.deepEqual(verdicts, ['pass', 'drop', 'drop'])
  assert.deepEqual(failures, ['control-not-password'])
})

// protects=a control replaced by a plain control that shows the typed value is unsafe: frames after it are dropped and the run fails; fails_when=a show-password swap to a text input is accepted; no_claim=a framework's own re-render, which the next test covers
test('replacing the control with a plain control that shows the value drops later frames and fails the run', async (context) => {
  // Arrange
  const armed = await armedGate(context)
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'hunter2-shown')
  await settle(page)
  // Act
  await page.evaluate(
    "(() => { const old = document.getElementById('pw'); const plain = document.createElement('input'); plain.type = 'text'; plain.id = 'pw'; plain.value = old.value; old.replaceWith(plain) })()",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.equal(verdict, 'drop')
  assert.deepEqual(failures, ['control-replaced'])
})

// protects=a sign-in form that unmounts after its submit, and a re-render that puts a new password control in its place, show nothing and fail nothing; fails_when=the normal success path of a sign-in (the form leaves the page) fails the run with SECRET_BECAME_VISIBLE; no_claim=a real framework, the DOM changes are scripted
test('removing the control or re-rendering it as another password control keeps frames passing', async (context) => {
  // Arrange
  const armed = await armedGate(context)
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'hunter2-typed')
  await settle(page)
  // Act
  await page.evaluate(
    "(() => { const old = document.getElementById('pw'); old.replaceWith(old.cloneNode()) })()",
  )
  await settle(page)
  const afterRerender = await gate.admitFrame(Date.now() - 20)
  await page.evaluate("document.querySelector('form').remove()")
  await settle(page)
  const afterRemoval = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual(
    [afterRerender, afterRemoval, failures],
    ['pass', 'pass', []],
  )
})

// protects=a frame delivered late whose capture time falls inside an unsafe interval is dropped although the control is safe again when it arrives; fails_when=the verdict follows the control's state at delivery instead of at capture; no_claim=real screencast delay, the timestamp is chosen by the test
test('a delayed frame captured during an unsafe interval is dropped after the control is safe again', async (context) => {
  // Arrange
  const armed = await armedGate(context)
  if (!armed) return
  const { page, gate } = armed
  await settle(page)
  await page.evaluate("document.getElementById('pw').type = 'text'")
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedDuringToggle = Date.now() - 20
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate("document.getElementById('pw').type = 'password'")
  await settle(page)
  // Act
  const verdict = await gate.admitFrame(capturedDuringToggle)
  // Assert
  assert.equal(verdict, 'drop')
})

// protects=a stop screenshot taken while the control draws text is withheld, and one taken while it is a password control is kept; fails_when=the screenshot path skips the gate; no_claim=the PNG is real but its pixels are not inspected
test('a stop screenshot taken during the unsafe window is withheld', async (context) => {
  // Arrange
  const safe = await armedGate(context)
  if (!safe) return
  await settle(safe.page)
  const safeStart = Date.now()
  await safe.page.screenshot()
  const safeVerdict = await safe.gate.admitCapture(safeStart, Date.now())
  await safe.page.evaluate("document.getElementById('pw').type = 'text'")
  await settle(safe.page)
  // Act
  const unsafeStart = Date.now()
  const png = await safe.page.screenshot()
  const unsafeVerdict = await safe.gate.admitCapture(unsafeStart, Date.now())
  // Assert
  assert.ok(png.length > 0)
  assert.deepEqual([safeVerdict, unsafeVerdict], ['pass', 'drop'])
})

// protects=a password value copied into visible text fails the gate; fails_when=the observer watches only the type attribute; no_claim=copies split across elements or transformed
test('a password value copied into visible page text drops frames and fails the run', async (context) => {
  // Arrange
  const armed = await armedGate(context)
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'hunter2-visible')
  await settle(page)
  // Act
  await page.evaluate(
    "document.getElementById('note').textContent = 'you typed hunter2-visible'",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.equal(verdict, 'drop')
  assert.deepEqual(failures, ['value-copied-to-text'])
})

// protects=a secret that the page already shows as text (a "Forgot password?" label for the password "password") lets frames pass, and a real copy still fails; fails_when=any page text containing the value fails a normal run, or the baseline hides a later copy; no_claim=copies split across elements or transformed
test('text the page already showed is no copy, and a later copy of the value still fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<form><input id="pw" type="password"></form><a>Forgot password?</a><p id="note"></p>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw')
  await typeIntoControl(page, 'password')
  await settle(page)
  // Act
  const beforeCopy = await gate.admitFrame(Date.now() - 20)
  await page.evaluate(
    "document.getElementById('note').textContent = 'you typed password'",
  )
  await settle(page)
  const afterCopy = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual(
    [beforeCopy, afterCopy, failures],
    ['pass', 'drop', ['value-copied-to-text']],
  )
})

// protects=a copy of the typed value made after the app cleared the password control still fails the run; fails_when=the observer forgets the value once the control is empty, so a submit handler that copies then clears passes frames; no_claim=copies transformed or split across elements
test('a value copied into text and then cleared from the password control drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<form><input id="pw" type="password"></form><p id="note"></p>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'hunter2-visible')
  await typeIntoControl(page, 'hunter2-visible')
  await settle(page)
  // Act
  await page.evaluate(
    "(() => { document.getElementById('note').textContent = 'you typed hunter2-visible'; document.getElementById('pw').value = '' })()",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// protects=arming on a control that is not a password control fails at once and no frame passes; fails_when=the gate arms on a text control and trusts it; no_claim=text controls with secret names, which the operation engine refuses before it arms
test('arming on a text control fails the gate', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="text">')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  // Act
  await gate.arm('#pw')
  const verdict = await gate.admitFrame(Date.now())
  // Assert
  assert.equal(verdict, 'drop')
  assert.deepEqual(failures, ['control-not-password'])
})

// protects=a copy of the typed value made by a page handler registered before the observer is still a copy; fails_when=the baseline is taken after that handler, so the copy counts as page text and frames pass; no_claim=handlers that transform the value
test('a value copied by an input handler registered before the observer drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    "<form><input id=\"pw\" type=\"password\"></form><p id=\"echo\"></p><script>document.getElementById('pw').addEventListener('input', (event) => { document.getElementById('echo').textContent = 'you typed ' + event.target.value })</script>",
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'hunter2-visible')
  // Act
  await typeIntoControl(page, 'hunter2-visible')
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// protects=every armed control keeps its observer: toggling the first of two secret controls to text fails the run; fails_when=the second arm overwrites the first observer and the first control's unsafe state is never read; no_claim=more than two controls
test('with two armed secret controls, the first turning into a text control drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<form><input id="pw" type="password"><input id="confirm" type="password"></form>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'first-secret')
  await gate.arm('#confirm', 'second-secret')
  const beforeToggle = await gate.admitFrame(Date.now() - 20)
  // Act
  await page.evaluate("document.getElementById('pw').type = 'text'")
  await settle(page)
  const afterToggle = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual(
    [beforeToggle, afterToggle, failures],
    ['pass', 'drop', ['control-not-password']],
  )
})

// protects=a frame captured on the old document after the old observer last vouched for the page is dropped once the new document is noticed, while a frame the old observer verified passes; fails_when=a frame of an unverified gap passes after the release; no_claim=a real navigation (the evaluate function stands in for the page)
test('a frame captured after the last verification of a replaced document is dropped, an earlier verified frame passes', async () => {
  // Arrange
  let replaced = false
  const gate = new SecretFrameGate({
    evaluate: async (expression) => {
      if (expression === 'performance.timeOrigin') return replaced ? 2 : 1
      // The observers of the first document are gone; the one installed after the replacement answers.
      if (expression.includes('query()'))
        return replaced && !expression.includes('Gate2')
          ? null
          : { now: Date.now(), open: null, unsafe: [] }
      return { ok: true, origin: replaced ? 2 : 1 }
    },
  })
  await gate.arm('#password', 'typed-secret')
  const capturedAt = Date.now() - 500
  const verified = await gate.admitFrame(capturedAt)
  await delay(20)
  replaced = true
  // Act
  const unverifiedLate = await gate.admitFrame(Date.now())
  const verifiedAfterRelease = await gate.admitFrame(capturedAt)
  // Assert
  assert.deepEqual(
    [verified, unverifiedLate, verifiedAfterRelease],
    ['pass', 'drop', 'pass'],
  )
})

// protects=a show-password toggle that makes the armed element leave an `input[type="password"]` selector still drops frames and fails the run; fails_when=the type check is skipped because the selector stopped matching; no_claim=other selectors (real Chrome)
test('a toggle that takes the armed control out of its type selector still drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<form><input id="pw" type="password"></form>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('input[type="password"]', 'typed-secret')
  // Act
  await page.evaluate("document.getElementById('pw').type = 'text'")
  await settle(page)
  const afterToggle = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([afterToggle, failures], ['drop', ['control-not-password']])
})

// protects=a replacement text control inside an open shadow root that holds the secret is found; fails_when=only light-DOM controls are read; no_claim=closed shadow roots, cross-origin frames
test('a text control in an open shadow root holding the secret drops frames', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
  })
  await gate.arm('#pw', 'typed-secret')
  // Act
  await page.evaluate(
    `(() => { const input = document.createElement('input'); input.type = 'text'; document.getElementById('host').attachShadow({ mode: 'open' }).append(input); input.value = 'typed-secret' })()`,
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.equal(verdict, 'drop')
})

// protects=a script that shows the secret in a visible text control and clears it again, with no DOM mutation and before any verification, still makes that time unsafe; fails_when=the observer reads the page only on a mutation or a verification; no_claim=exact paint timing
test('a value set by script into a visible text control and cleared again before any verification drops frames of that time', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><input id="plain" type="text">',
  )
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedBefore = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  // The unsafe time starts at the observer's last check that saw the control empty: one after the pause above.
  await paints(page)
  // Act
  await page.evaluate("document.getElementById('plain').value = 'typed-secret'")
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate("document.getElementById('plain').value = ''")
  await settle(page)
  const earlier = await gate.admitFrame(capturedBefore)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual([earlier, during], ['pass', 'drop'])
})

// Value: protects=a secret a script shows in a text control inside an open shadow root and clears again, with no DOM mutation and before any verification, still makes that time unsafe; fails_when=the check before each paint reads only the page's own controls, so the copy is never seen and an image of it is stored; why_new=the shadow-root tests keep the copy until a verification reads it; seam=none; no_claim=closed shadow roots; a copy that a callback after the observer's shows and removes within one paint
test('a value set by script into a text control inside an open shadow root and cleared again before any verification drops frames of that time', async (context) => {
  // Arrange: the shadow root and its control are in the page when the gate is armed.
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  await page.evaluate(
    `(() => { const input = document.createElement('input'); input.type = 'text'; input.id = 'plain'; document.getElementById('host').attachShadow({ mode: 'open' }).append(input) })()`,
  )
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedBefore = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  // The unsafe time starts at the observer's last check that saw the control empty: one after the pause above.
  await paints(page)
  // Act
  await page.evaluate(
    "document.getElementById('host').shadowRoot.getElementById('plain').value = 'typed-secret'",
  )
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    "document.getElementById('host').shadowRoot.getElementById('plain').value = ''",
  )
  await settle(page)
  const earlier = await gate.admitFrame(capturedBefore)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual([earlier, during], ['pass', 'drop'])
})

// Value: protects=a shadow root attached to an element already in the page, which raises no mutation, is read before each paint from the attach on: a secret a script shows in its text control and clears again makes that time unsafe; fails_when=the observer learns of a shadow root only from a full check, so a root attached since the last one is never read; why_new=the other shadow-root tests attach the root before arming or keep the copy until a verification; seam=none; no_claim=closed shadow roots; a realm whose attachShadow cannot be wrapped
test('a value set by script into a text control of a shadow root attached after arming and cleared again before any verification drops frames of that time', async (context) => {
  // Arrange: the host is in the page when the gate is armed; its shadow root is attached afterwards, as a custom element upgraded late does.
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    `(() => { const input = document.createElement('input'); input.type = 'text'; input.id = 'plain'; document.getElementById('host').attachShadow({ mode: 'open' }).append(input) })()`,
  )
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedBefore = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  // The unsafe time starts at the observer's last check that saw the control empty: one after the pause above.
  await paints(page)
  // Act
  await page.evaluate(
    "document.getElementById('host').shadowRoot.getElementById('plain').value = 'typed-secret'",
  )
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    "document.getElementById('host').shadowRoot.getElementById('plain').value = ''",
  )
  await settle(page)
  const earlier = await gate.admitFrame(capturedBefore)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual([earlier, during], ['pass', 'drop'])
})

// Value: protects=on a page that froze the browser's own prototypes, where the observer cannot hear of a new shadow root, a root attached after arming is still read before the paint that shows it: a secret a script shows in its text control and clears again makes that time unsafe; fails_when=a refused wrap of attachShadow leaves such a root unread until a full check happens to come; why_new=every other test runs on a page whose prototypes can be wrapped; seam=none; no_claim=canvas text on such a page (its draw calls cannot be heard, a stated limit)
test('on a page that froze its prototypes, a value set by script into a text control of a shadow root attached after arming and cleared again before any verification drops frames of that time', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  // The frozen prototype itself cannot be sent back as a value: the expression answers 1.
  await page.evaluate('(Object.freeze(Element.prototype), 1)')
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    `(() => { const input = document.createElement('input'); input.type = 'text'; input.id = 'plain'; document.getElementById('host').attachShadow({ mode: 'open' }).append(input) })()`,
  )
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedBefore = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  // The unsafe time starts at the observer's last check that saw the control empty: one after the pause above.
  await paints(page)
  // Act
  await page.evaluate(
    "document.getElementById('host').shadowRoot.getElementById('plain').value = 'typed-secret'",
  )
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    "document.getElementById('host').shadowRoot.getElementById('plain').value = ''",
  )
  await settle(page)
  const earlier = await gate.admitFrame(capturedBefore)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual([earlier, during], ['pass', 'drop'])
})

// Value: protects=a shadow root the page attaches through the browser's own attachShadow, which it kept before the gate was armed, is read before the paint that shows it: a secret a script shows in its text control and clears again makes that time unsafe; fails_when=the observer learns of a new shadow root from a wrapped attachShadow, which a kept reference never calls; why_new=the other attach-after-arming tests call the method through the element; seam=none; no_claim=closed shadow roots
test('a value set by script into a text control of a shadow root attached through a kept reference to attachShadow, cleared again before any verification, drops frames of that time', async (context) => {
  // Arrange: the page keeps the browser's own attachShadow before the gate is armed, as a library that caches platform methods does.
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  await page.evaluate(
    '(window.__attachShadow = Element.prototype.attachShadow, 1)',
  )
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    `(() => { const input = document.createElement('input'); input.type = 'text'; input.id = 'plain'; window.__attachShadow.call(document.getElementById('host'), { mode: 'open' }).append(input) })()`,
  )
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedBefore = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  // The unsafe time starts at the observer's last check that saw the control empty: one after the pause above.
  await paints(page)
  // Act
  await page.evaluate(
    "document.getElementById('host').shadowRoot.getElementById('plain').value = 'typed-secret'",
  )
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    "document.getElementById('host').shadowRoot.getElementById('plain').value = ''",
  )
  await settle(page)
  const earlier = await gate.admitFrame(capturedBefore)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual([earlier, during], ['pass', 'drop'])
})

// Value: protects=the text of a shadow root attached after arming is read as soon as the root is found: a secret shown there as text and removed again before any verification makes that time unsafe; fails_when=a root found before a paint is only observed from then on, so text it already held is read only if a full check happens to come while it is shown; why_new=the text tests keep the copy until a verification reads it; seam=none; no_claim=closed shadow roots
test('a secret shown as text in a shadow root attached after arming and removed again before any verification drops frames of that time', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the root is attached with its text in one step, which raises no mutation the observer is told of.
  await page.evaluate(
    `(() => { const note = document.createElement('p'); note.id = 'note'; note.textContent = 'you typed typed-secret'; document.getElementById('host').attachShadow({ mode: 'open' }).append(note) })()`,
  )
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    "document.getElementById('host').shadowRoot.getElementById('note').remove()",
  )
  await settle(page)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual([during, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=a check that an error of the page ends early vouches for nothing: the images captured since the last full check that saw the page safe are withheld and the run ends, as when a verification gets no answer, while an image captured before that check still passes; fails_when=the failed check is dropped and the checks go on as if it had read the page, so what it would have read is never withheld; why_new=no other test makes a check fail; seam=none; no_claim=a page whose DOM methods fail on every call (the verification itself then gets no answer)
test('a check before a paint that an error of the page ended early ends the run: images captured since the last check that saw the page safe are dropped, an earlier one passes', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><input id="plain" type="text">',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedBeforeTheSafeVerification = Date.now() - 20
  await delay(CLEAR_OF_MARGIN_MS)
  const safeVerdict = await gate.admitFrame(Date.now())
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the page's querySelectorAll fails once, on its next call, which the observer's next check before a paint makes; it then is the browser's own again.
  await page.evaluate(
    "(() => { const original = Document.prototype.querySelectorAll; Document.prototype.querySelectorAll = function () { Document.prototype.querySelectorAll = original; throw new Error('the page failed this call') }; window.__original = original })()",
  )
  await paints(page)
  const failedOnce = await page.evaluate(
    'Document.prototype.querySelectorAll === window.__original',
  )
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedAfterTheFailedCheck = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  const verdicts = [
    await gate.admitFrame(capturedAfterTheFailedCheck),
    await gate.admitFrame(capturedBeforeTheSafeVerification),
  ]
  // Assert
  assert.deepEqual(
    [failedOnce, safeVerdict, verdicts, failures],
    [true, 'pass', ['drop', 'pass'], ['observer-unanswered']],
  )
})

// Value: protects=a value written into a control of a document that a frame no longer shows fails no run: only what the page shows is read; fails_when=the check before a paint still reads the document a frame showed before it loaded another one, so a write nobody could see ends the run with SECRET_BECAME_VISIBLE; why_new=the frame tests write into the document on screen; seam=none; no_claim=documents of another origin
test('a value written into a text control of the document a frame showed before it loaded another one keeps frames passing', async (context) => {
  // Arrange: the frame's first document holds a text control and has loaded before the gate is armed.
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><iframe id="frame" srcdoc="<input id=plain type=text>"></iframe>',
  )
  await page.evaluate(
    "new Promise((resolve) => { const frame = document.getElementById('frame'); if (frame.contentDocument?.getElementById('plain')) resolve(1); else frame.addEventListener('load', () => resolve(1), { once: true }) })",
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await settle(page)
  // Act: the page keeps the frame's first document and writes the value into its control as soon as the frame has loaded the next one, before the next paint.
  await page.evaluate(
    `new Promise((resolve) => { const frame = document.getElementById('frame'); const shownBefore = frame.contentDocument; frame.addEventListener('load', () => { shownBefore.getElementById('plain').value = 'typed-secret'; resolve(1) }, { once: true }); frame.srcdoc = '<p>next document</p>' })`,
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['pass', []])
})

// Value: protects=a secret that is the text of an open shadow root itself, with no element around it, counts as a copy; fails_when=only the text of the root's element children is read, so a root whose text is its own text node shows the secret for the whole run; why_new=the shadow-root text tests put the text into an element; seam=none; no_claim=closed shadow roots
test('a secret set as the text of an open shadow root itself drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  // Act
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).textContent = 'you typed typed-secret', 1)",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=a full check that fails in its last part, after it read the text and the controls, still makes the whole time since the last full check that came to its end unsafe; fails_when=the failed check has already moved the time of the last safe full check to itself, so the images captured between the last completed check and the failed one are stored although nothing vouches for the part that failed (a frame of another origin drawn in that time); why_new=the tests above fail a check before it has read the text; seam=none; no_claim=a page whose calls fail every time
test('a full check that an error of the page ends in its last part withholds the images captured since the last full check that came to its end', async (context) => {
  // Arrange: a frame the observer cannot read, kept off the screen, so the last part of every check asks whether it is drawn.
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><iframe id="frame" sandbox srcdoc="<p>other</p>" style="display: none"></iframe>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  const safeVerdict = await gate.admitFrame(Date.now())
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedAfterTheSafeCheck = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the frame's box cannot be read once, and a full check runs in the same task: it reads the text and the controls, then fails where it asks whether the frame is drawn.
  const failedCheck = await page.evaluate(
    `(() => { const frame = document.getElementById('frame'); frame.getBoundingClientRect = () => { delete frame.getBoundingClientRect; throw new Error('the page failed this call') }; try { window[${JSON.stringify(`${SECRET_FRAME_OBSERVER_GLOBAL}1`)}].query(); return 'answered' } catch (error) { return error.message } })()`,
  )
  const verdict = await gate.admitFrame(capturedAfterTheSafeCheck)
  // Assert
  assert.deepEqual(
    [safeVerdict, failedCheck, verdict, failures],
    ['pass', 'the page failed this call', 'drop', ['observer-unanswered']],
  )
})

// Value: protects=an unsafe time that is already open reaches further back when a later reason was last seen safe earlier: a check that sees the password shown as text and then fails in its last part withholds the images since the last full check that came to its end, not only those since the paint before; fails_when=the open time stays at the paint check that last saw the control safe, so an image captured after the last completed full check is stored although the failed check vouches for nothing since then; why_new=no other test opens an unsafe time for one reason and meets an earlier one in the same check (with the reach back switched off, no test failed); seam=none; no_claim=which of the two reasons the run reports (the first one is kept)
test('a check that sees the password shown as text and then fails in its last part withholds the images captured since the last full check that came to its end', async (context) => {
  // Arrange: a frame the observer cannot read, kept off the screen, so the last part of every check asks whether it is drawn.
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><iframe id="frame" sandbox srcdoc="<p>other</p>" style="display: none"></iframe>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  const safeVerdict = await gate.admitFrame(Date.now())
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedAfterTheSafeCheck = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  // A check before a paint sees the control safe after that capture, so the shown password alone does not reach back to it.
  await paints(page)
  // Act: in one task the control becomes a text input and a full check runs: it sees the control, then fails where it asks whether the frame is drawn.
  const failedCheck = await page.evaluate(
    `(() => { const frame = document.getElementById('frame'); frame.getBoundingClientRect = () => { delete frame.getBoundingClientRect; throw new Error('the page failed this call') }; document.getElementById('pw').type = 'text'; try { window[${JSON.stringify(`${SECRET_FRAME_OBSERVER_GLOBAL}1`)}].query(); return 'answered' } catch (error) { return error.message } })()`,
  )
  const verdict = await gate.admitFrame(capturedAfterTheSafeCheck)
  // Assert
  assert.deepEqual(
    [safeVerdict, failedCheck, verdict, failures],
    ['pass', 'the page failed this call', 'drop', ['control-not-password']],
  )
})

// Value: protects=a secret shown as text in a new shadow root for one paint is withheld although the one check that could read it failed with an error of the page: the failed check makes its time unsafe and the run ends; fails_when=a check that an error ends early leaves no record, so text shown at that paint and removed before the next check is never withheld; why_new=the test above fails a check while the page shows nothing; seam=none; no_claim=a page whose text reads fail on every call
test('a secret shown as text in a new shadow root for one paint is withheld although the only read of it failed with an error of the page', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await settle(page)
  await paints(page)
  // The page's read of rendered text fails once, on its next call, which the full check of the new root makes; it then is the browser's own again.
  await page.evaluate(
    "(() => { const text = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'innerText'); window.__text = text; Object.defineProperty(HTMLElement.prototype, 'innerText', { configurable: true, get() { Object.defineProperty(HTMLElement.prototype, 'innerText', text); throw new Error('the page failed this read') }, set: text.set }) })()",
  )
  // Act: the root is attached with its text in one step, which raises no mutation the observer is told of. The page's own animation callback is registered after the observer's, so it runs after the check of the same paint, whose read of the text fails; the task after that paint removes the text before the next check.
  const shownAt = await page.evaluate(
    `new Promise((resolve) => { const note = document.createElement('p'); note.textContent = 'you typed typed-secret'; document.getElementById('host').attachShadow({ mode: 'open' }).append(note); requestAnimationFrame(() => { const shownAt = Date.now(); setTimeout(() => { note.remove(); resolve(shownAt) }, 0) }) })`,
  )
  const readFailedOnce = await page.evaluate(
    "Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'innerText').get === window.__text.get",
  )
  await settle(page)
  assert.equal(typeof shownAt, 'number')
  const ofThatPaint = await gate.admitFrame(Number(shownAt) + 10)
  // Assert
  assert.deepEqual(
    [readFailedOnce, ofThatPaint, failures],
    [true, 'drop', ['observer-unanswered']],
  )
})

// Value: protects=text that holds the secret off the screen is read as soon as a style change lays it out: an image captured while it showed is withheld although the style was back before any verification; fails_when=rendered text is read only by a full check, and a style rule that comes and goes raises no mutation, so the copy is on screen for many paints unseen; why_new=the style-rule case of the delayed-image test keeps the text on screen until the verification; seam=none; no_claim=text shown and hidden again within a single paint
test('an image captured while the removal of a style rule had text holding the secret on screen is dropped although the rule was back before any verification', async (context) => {
  // Arrange: the page writes the value into text that a style rule keeps off the screen, a mutation that is read at once and shows no copy.
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<style id="hide">#note { display: none }</style><input id="pw" type="password"><p id="note"></p>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await page.evaluate(
    "(document.getElementById('note').textContent = 'you typed typed-secret', 1)",
  )
  await settle(page)
  const whileOffScreen = await gate.admitFrame(Date.now() - 20)
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the rule goes and comes back; neither raises a mutation.
  await page.evaluate(
    "(document.getElementById('hide').sheet.deleteRule(0), 1)",
  )
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    "(document.getElementById('hide').sheet.insertRule('#note { display: none }', 0), 1)",
  )
  await paints(page)
  await settle(page)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual(
    [whileOffScreen, during, failures],
    ['pass', 'drop', ['value-copied-to-text']],
  )
})

// Value: protects=a text control that the page keeps off the screen may hold the value without ending the run: only a control that is laid out shows it; fails_when=every text control that holds the value counts, so a form that keeps its hidden show-password field in step fails each run with SECRET_BECAME_VISIBLE while the learner sees only dots; why_new=the control tests use controls on screen, and the hidden-input test an input of type hidden; seam=none; no_claim=a control that is laid out but covered or fully transparent (it still counts)
test('a text control that the page keeps off the screen may hold the value: frames keep passing and the run goes on', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><input id="plain" type="text" style="display: none">',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  // Act
  await page.evaluate(
    "(document.getElementById('plain').value = 'typed-secret', 1)",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['pass', []])
})

// Value: protects=the hidden twin of a show-password toggle whose value attribute a framework keeps in step (React does for a controlled input) fails no run: an attribute of an input that is not drawn shows nothing; fails_when=the value attribute of every text input counts as a copy, so such a form fails each run with SECRET_BECAME_VISIBLE while the learner sees only dots; why_new=the test above writes the control's value only; seam=none; no_claim=the value attribute of an input that is drawn (it still counts)
test('a text control that the page keeps off the screen may hold the value in its value attribute as well: frames keep passing and the run goes on', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><input id="plain" type="text" style="display: none">',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  // Act
  await page.evaluate(
    "(() => { const plain = document.getElementById('plain'); plain.value = 'typed-secret'; plain.setAttribute('value', 'typed-secret') })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['pass', []])
})

// Value: protects=a text control that holds the value off the screen is read again before every paint: once the removal of a style rule lays it out, frames are dropped and the run fails; fails_when=a control found off the screen is left out for good, so a style change that raises no mutation shows the value unseen; why_new=the test above never brings the control on screen; seam=none; no_claim=a control brought on screen and taken off again within a single paint
test('a text control holding the value that the removal of a style rule brings on screen drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<style id="hide">#plain { display: none }</style><input id="pw" type="password"><input id="plain" type="text">',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await page.evaluate(
    "(document.getElementById('plain').value = 'typed-secret', 1)",
  )
  await settle(page)
  const whileOffScreen = await gate.admitFrame(Date.now() - 20)
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the rule goes, which raises no mutation.
  await page.evaluate(
    "(document.getElementById('hide').sheet.deleteRule(0), 1)",
  )
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  // gstack-timing-ok: the pause is the scenario, not a wait for something: the image's capture time has to lie more than the margin before the check that judges it, and a longer pause on a loaded machine keeps that true.
  await delay(CLEAR_OF_MARGIN_MS)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual(
    [whileOffScreen, during, failures],
    ['pass', 'drop', ['control-replaced']],
  )
})

for (const [split, expectedVerdict, expectedFailures, build] of [
  [
    "two text nodes that are the root's own",
    'drop',
    ['value-copied-to-text'],
    "root.append('you typed typed-', 'secret')",
  ],
  [
    'two inline elements side by side',
    'drop',
    ['value-copied-to-text'],
    "root.innerHTML = '<span>you typed typed-</span><span>secret</span>'",
  ],
  [
    'a text node and the inline element after it',
    'drop',
    ['value-copied-to-text'],
    "root.append('you typed typed-', Object.assign(document.createElement('b'), { textContent: 'secret' }))",
  ],
  [
    'two text nodes with a line break between them that a style takes out of the layout',
    'drop',
    ['value-copied-to-text'],
    "root.append('you typed typed-', Object.assign(document.createElement('br'), { style: 'display: none' }), 'secret')",
  ],
] as const)
  // Value: protects=a secret that a shadow root shows in one line although it is split across the root's own children (two text nodes, two inline elements, a text node and an element) counts as a copy, as it does in a document; fails_when=each child of a shadow root is matched on its own, so a value split across neighbours is on screen for the whole run unseen; why_new=the shadow-root text tests put the whole value into one node; seam=none; no_claim=closed shadow roots
  test(`a secret split across ${split} of an open shadow root drops frames and fails the run`, async (context) => {
    // Arrange
    const page = await launchRealHeadlessPage(context)
    if (!page) return
    await page.load('<input id="pw" type="password"><div id="host"></div>')
    const failures: SecretFrameFailureReason[] = []
    const gate = new SecretFrameGate({
      evaluate: (expression) => page.evaluate(expression),
      onFailure: (reason) => void failures.push(reason),
    })
    await gate.arm('#pw', 'typed-secret')
    // Act
    await page.evaluate(
      `(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); ${build} })()`,
    )
    await paints(page)
    await settle(page)
    const verdict = await gate.admitFrame(Date.now() - 20)
    // Assert
    assert.deepEqual([verdict, failures], [expectedVerdict, expectedFailures])
  })

// Value: protects=a shadow root's own text is matched as the page shows it: a secret with one space that the text holds with two spaces, which the browser draws as one, counts as a copy, as it does inside an element; fails_when=a text node's characters are matched as written, so the collapsed white space the learner sees is never found; why_new=the own-text tests write the value exactly as typed; seam=none; no_claim=a host whose white-space keeps runs of spaces (the text then shows as written)
test('a secret with a space that a shadow root shows from its own text with two spaces drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha beta')
  // Act: two spaces in the text, drawn as one.
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).textContent = 'you typed alpha  beta', 1)",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=text off the screen that would show the secret once its white space collapses is watched like text that holds it as typed: an image captured while a style change showed it is withheld although the style was back before any verification; fails_when=text off the screen is matched as written only, so "alpha  beta" is not taken for a held copy of "alpha beta" and comes on screen and goes again unseen; why_new=the other off-screen tests write the value exactly as typed; seam=none; no_claim=text shown and hidden again within a single paint
test('an image captured while the removal of a style rule had text on screen that shows the secret with its white space collapsed is dropped although the rule was back before any verification', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<style id="hide">#note { display: none }</style><input id="pw" type="password"><p id="note"></p>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha beta')
  await page.evaluate(
    "(document.getElementById('note').textContent = 'you typed alpha  beta', 1)",
  )
  await settle(page)
  const whileOffScreen = await gate.admitFrame(Date.now() - 20)
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the rule goes and comes back; neither raises a mutation.
  await page.evaluate(
    "(document.getElementById('hide').sheet.deleteRule(0), 1)",
  )
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    "(document.getElementById('hide').sheet.insertRule('#note { display: none }', 0), 1)",
  )
  await paints(page)
  await settle(page)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual(
    [whileOffScreen, during, failures],
    ['pass', 'drop', ['value-copied-to-text']],
  )
})

// Value: protects=runs of white space collapse across a shadow root's own neighbouring texts as on screen: a secret with one space is found when two neighbouring texts each carry the space, which the browser draws once; fails_when=each text is matched on its own, so the two spaces stay two and the secret the learner reads is never found; why_new=the other own-text tests keep the value inside one text node; seam=none; no_claim=a host whose white-space keeps runs of spaces (covered by the two-space tests below)
test('a secret with a space that a shadow root shows across two of its own texts that both carry the space drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha beta')
  // Act: two neighbouring text nodes, each with the space; the browser draws one space between the words.
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).append('you typed alpha ', ' beta'), 1)",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=where it cannot be told whether a space shows, the reading that draws more of the value decides, also for text that was on the page before the control was armed: two neighbouring texts that show the words of a secret typed with two spaces are not page text for certain, so the images are withheld and the run fails; fails_when=the uncertain reading is counted as page text when the control is armed, so the same count later, when a style shows both spaces, reads as nothing new and the secret stays in the images; why_new=no other test arms a control while the page shows the words of the secret across such a space; seam=none; no_claim=which of the two readings the browser drew
test('two neighbouring texts that may show a secret typed with two spaces when the control is armed count as a copy, not as page text', async (context) => {
  // Arrange: the two texts are on the page before the control is armed; the space that begins the second one shows or not, which the check cannot tell.
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).append('you typed alpha ', ' beta'), 1)",
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha  beta')
  // Act
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=text that certainly shows the value before the control is armed is page text, not a copy: two neighbouring texts of a host that keeps its spaces show both spaces of a secret typed with two, and the run goes on; fails_when=a space that begins a text is read both ways also where the host keeps it, so text that was there before counts as a possible copy and the run fails although the page copied nothing; why_new=the test above uses a host that collapses spaces, where the reading is uncertain; seam=none; no_claim=a copy the page adds later (the other tests)
test('two neighbouring texts of a host that keeps its spaces, which showed a secret typed with two spaces before the control was armed, are page text', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><div id="host" style="white-space: pre"></div>',
  )
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).append('you typed alpha ', ' beta'), 1)",
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha  beta')
  // Act
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['pass', []])
})

// Value: protects=a host whose white-space keeps runs shows both spaces of two neighbouring texts, and a secret typed with two spaces is found there; fails_when=the join of neighbouring texts drops a space also where the browser keeps it, so a copy drawn with both spaces is never found; why_new=the other tests of neighbouring texts use a host that collapses white space; seam=none; no_claim=none beyond protects
test('a secret typed with two spaces that a shadow root shows across two of its own texts under a white-space that keeps runs drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><div id="host" style="white-space: pre"></div>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha  beta')
  // Act
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).append('you typed alpha ', ' beta'), 1)",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=a non-breaking space takes no following space with it: a secret typed with a non-breaking space and a space is found when two neighbouring texts of a shadow root show both; fails_when=the join of neighbouring texts drops the space after any white space, so the two characters the page draws read as one and the secret is never found; why_new=the other tests of neighbouring texts end the first text with an ordinary space; seam=none; no_claim=other space characters that do not collapse
test('a secret typed with a non-breaking space and a space that a shadow root shows across two of its own texts drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha  beta')
  // Act: the first text ends with a non-breaking space, the second begins with a space; the browser draws both.
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).append('you typed alpha\\u00a0', ' beta'), 1)",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=a space that a style keeps takes no following space with it: a secret typed with two spaces is found when an element of a shadow root that keeps runs ends with a space and the root's own text after it begins with one; fails_when=the join drops the own text's space after any space, so the two spaces the page draws read as one and the secret is never found; why_new=the other tests of neighbouring pieces use texts of one white-space; seam=none; no_claim=an element whose last text sits in a nested shadow root
test('a secret typed with two spaces is found when an element that keeps its spaces ends with one and the own text of the shadow root after it begins with one', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha  beta')
  // Act: the element keeps its last space (white-space: pre), so the space of the text after it shows too.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const kept = document.createElement('span'); kept.style.whiteSpace = 'pre'; kept.textContent = 'you typed alpha '; root.append(kept, ' beta'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=a space that ends an element's text collapses with the space that begins the shadow root's own text after it, as on screen: a secret with one space is found across the two; fails_when=only two own texts are joined, so an element's last space and the next text's first space stay two and the secret the learner reads is never found; why_new=the other tests of neighbouring pieces join two own texts, or an element that keeps its spaces; seam=none; no_claim=an element whose last text sits in a nested shadow root
test('a secret with a space is found when an element of a shadow root ends with the space and the own text after it begins with one', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha beta')
  // Act: the browser draws one space between the two words.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const bold = document.createElement('b'); bold.textContent = 'you typed alpha '; root.append(bold, ' beta'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=a space that the host keeps does not collapse into a space before it: a secret typed with two spaces is found when an element that collapses runs ends with a space and the own text after it, in a host that keeps runs, begins with one; fails_when=the own text's space is dropped after any collapsing space, also where the host keeps it, so the two spaces the page draws read as one; why_new=the other tests give the element and the own text one white-space, or keep the runs in the element; seam=none; no_claim=an element whose last text sits in a nested shadow root
test('a secret typed with two spaces is found when an element that collapses spaces ends with one and the own text after it begins with one in a host that keeps its spaces', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><div id="host" style="white-space: pre"></div>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha  beta')
  // Act: the element's last space collapses with nothing, and the host keeps the own text's first space, so the page draws two.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const bold = document.createElement('b'); bold.style.whiteSpace = 'normal'; bold.textContent = 'you typed alpha '; root.append(bold, ' beta'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=hidden text keeps its place in the line: after an element that ends with text which `visibility` hides, the space that begins the shadow root's own text shows, so a secret typed with two spaces is found there (a document's innerText answers "alpha  beta" for the same nodes); fails_when=the text before is judged by what the element shows ("alpha "), so the own text's space is dropped and the two spaces the page draws read as one; why_new=the other tests put no hidden text between the two spaces; seam=none; no_claim=text hidden by other means than visibility
test('a secret typed with two spaces is found when hidden text stands between an element that ends with a space and the own text of the shadow root that begins with one', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha  beta')
  // Act: the element shows "you typed alpha " and ends with the hidden text "zzz", which stands in the line between the two spaces.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const span = document.createElement('span'); const hidden = document.createElement('i'); hidden.style.visibility = 'hidden'; hidden.textContent = 'zzz'; span.append('you typed alpha ', hidden); root.append(span, ' beta'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=a hidden space that a style keeps takes no following space with it either: after an element that ends with such a space, the space that begins the shadow root's own text shows, so a secret typed with two spaces is found (a document's innerText answers "alpha  beta"); fails_when=only shown text is asked how the element ends, so the collapsing space of "alpha " is taken for the text before and the own text's space is dropped; why_new=the test above hides text that is no space; seam=none; no_claim=text hidden by other means than visibility
test('a secret typed with two spaces is found when a hidden space that a style keeps stands between an element that ends with a space and the own text that begins with one', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha  beta')
  // Act: the element shows "you typed alpha " and ends with a hidden space under white-space: pre.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const span = document.createElement('span'); const hidden = document.createElement('i'); hidden.style.visibility = 'hidden'; hidden.style.whiteSpace = 'pre'; hidden.textContent = ' '; span.append('you typed alpha ', hidden); root.append(span, ' beta'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=after an element with a box of its own, the space that begins the shadow root's own text shows (the element's last space ends its own line): a secret with one space is found across the two (a document's innerText answers "alpha beta" for the same nodes); fails_when=the space is taken to collapse into the space that ends the element's text, so the words read as one and the secret the learner reads is never found; why_new=the other tests put an element that lies in the line before the own text; seam=none; no_claim=other boxes of their own than inline-block
test('a secret with a space is found when an element with a box of its own ends before the space that begins the own text of the shadow root', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha beta')
  // Act: the inline-block shows "you typed alpha" without its last space, and the page draws the space of the text after it.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const chip = document.createElement('span'); chip.style.display = 'inline-block'; chip.textContent = 'you typed alpha '; root.append(chip, ' beta'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=hidden text that is taken out of the line stands between nothing: after an element that ends with a space and with such text, the space that begins the shadow root's own text collapses, so a secret with one space is found across the two; fails_when=the hidden text is taken for the text before, so the own text's space is kept and the one space the page draws reads as two; why_new=the other hidden text stays in the line, where it keeps the two spaces apart; seam=none; no_claim=other ways to take text out of the line than position: absolute
test('a secret with a space is found when hidden text taken out of the line follows the space that ends an element and the own text after it begins with one', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha beta')
  // Act: the element shows "you typed alpha " and holds hidden text with position: absolute, which has no place in the line.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const span = document.createElement('span'); const hidden = document.createElement('i'); hidden.style.visibility = 'hidden'; hidden.style.position = 'absolute'; hidden.textContent = 'zzz'; span.append('you typed alpha ', hidden); root.append(span, ' beta'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=each space that begins an own text of a shadow root is read on its own: a secret with two spaces is found when the page draws the first such space (after an element with a box of its own) and not the second (after a text that ends with a space); fails_when=every such space is read the same way in one reading, all shown or all not shown, so a value that needs one of each is never found; why_new=the other tests cross one such space, or two that read the same way; seam=none; no_claim=how often the value is drawn when its readings overlap
test('a secret with two spaces is found when the page draws the space that begins one own text of a shadow root and not the space that begins the next', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha beta gamma')
  // Act: the inline-block shows "you typed alpha"; the page draws the space of " beta " after it, and not the space of " gamma" after that text's own last space.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const chip = document.createElement('span'); chip.style.display = 'inline-block'; chip.textContent = 'you typed alpha '; root.append(chip, ' beta ', ' gamma'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=the read of a shadow root's text across its cuts answers in time whatever the text holds: a value with many spaces against text that holds a long run of cut marks, and not the value, is read as no copy; fails_when=the cuts are tried in every combination (a pattern that backtracks took 295 ms for 12 spaces and 28 marks, and four times as long for each two more), so such text keeps the page's own thread busy and the check never answers; why_new=the other tests of cuts hold one or two of them; seam=none; no_claim=how long the read takes on a slower machine (the test only needs an answer before its time limit)
test(
  'a secret with many spaces is read as no copy in time when a shadow root holds a long run of cut marks without the secret',
  { timeout: 20_000 },
  async (context) => {
    // Arrange
    const page = await launchRealHeadlessPage(context)
    if (!page) return
    await page.load('<input id="pw" type="password"><div id="host"></div>')
    const failures: SecretFrameFailureReason[] = []
    const gate = new SecretFrameGate({
      evaluate: (expression) => page.evaluate(expression),
      onFailure: (reason) => void failures.push(reason),
    })
    await gate.arm('#pw', `x${' '.repeat(16)}z`)
    // Act: forty cut marks between "x" and "y", and a second text that begins with a space, so the root has a cut of its own.
    await page.evaluate(
      "(document.getElementById('host').attachShadow({ mode: 'open' }).append('x' + '\\u0000'.repeat(40) + 'y', ' tail'), 1)",
    )
    await paints(page)
    await settle(page)
    const verdict = await gate.admitFrame(Date.now() - 20)
    // Assert
    assert.deepEqual([verdict, failures], ['pass', []])
  },
)

// Value: protects=the words of a value with more spaces between them than any reading of the cuts allows are no copy: a secret with one space is not found in a shadow root that shows its two words three kept spaces apart, although the root has a cut elsewhere; fails_when=the read across cuts looks only for the value's characters in order, so any spacing counts and the run fails on text that does not show the value; why_new=the other tests of cuts hold text in which a reading shows the value; seam=none; no_claim=text whose reading does show the value (the other tests)
test('the words of a secret that a shadow root shows three kept spaces apart are no copy of a secret with one space, also when the root has a cut elsewhere', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha beta')
  // Act: the element keeps its three spaces (white-space: pre); the own text after it begins with a space, which is the root's cut.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const kept = document.createElement('span'); kept.style.whiteSpace = 'pre'; kept.textContent = 'you typed alpha   beta'; root.append(kept, ' tail'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['pass', []])
})

// Value: protects=a value that ends with a space is drawn only where a space can follow its last character: a secret typed with a space at its end is not found in a shadow root that shows its words followed at once by a full stop, although the root has a cut elsewhere; fails_when=the read across cuts leaves out the spaces at the value's two ends, so the words alone count and the run fails on text that does not show the value; why_new=the other tests of cuts use values that begin and end with a character; seam=none; no_claim=a value that begins with a space (the same check, at its other end)
test('the words of a secret typed with a space at its end are no copy where a full stop follows them at once, also when the root has a cut elsewhere', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'alpha beta ')
  // Act: the element shows the two words and a full stop right after them; the own text after it begins with a space, which is the root's cut.
  await page.evaluate(
    "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); const sentence = document.createElement('span'); sentence.textContent = 'you typed alpha beta.'; root.append(sentence, ' tail'); return 1 })()",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['pass', []])
})

// Value: protects=two blocks of a shadow root that are drawn on two lines are two texts: a value whose halves end one block and start the next is no copy, as in a document; fails_when=the children of a shadow root are joined with nothing between them, so text on two lines that happens to form the value ends the run; why_new=the split tests above use children that share a line; seam=none; no_claim=a value that the page draws on one line
test('text that ends one block or one line of an open shadow root and starts the next is no copy of the secret: frames keep passing', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  // Act
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<div>you typed typed-</div><div>secret</div><p>typed-</p>secret<span> typed-</span><br><span>secret</span>', 1)",
  )
  await paints(page)
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['pass', []])
})

// Value: protects=an element of a shadow root that a style rule of that root keeps off the screen shows nothing: frames keep passing while it holds the value, and the removal of the rule, which raises no mutation, makes the time unsafe; fails_when=the text of a child with no box counts (an element's own innerText answers its whole text content when the element is not rendered), so text nobody could see ends the run; why_new=the hidden-host test hides the root's own text node, not an element inside the root; seam=none; no_claim=an element hidden by opacity or behind another element, whose text still counts
test('text in an element of a shadow root that a style rule of the root keeps off the screen keeps frames passing until the rule goes', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<style>p { display: none }</style><p>you typed typed-secret</p>', 1)",
  )
  await paints(page)
  await settle(page)
  const whileOffScreen = await gate.admitFrame(Date.now() - 20)
  const failuresWhileOffScreen = [...failures]
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the rule goes, which raises no mutation.
  await page.evaluate(
    "(document.getElementById('host').shadowRoot.querySelector('style').sheet.deleteRule(0), 1)",
  )
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  // gstack-timing-ok: the pause is the scenario, not a wait for something: the image's capture time has to lie more than the margin before the check that judges it, and a longer pause on a loaded machine keeps that true.
  await delay(CLEAR_OF_MARGIN_MS)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual(
    [whileOffScreen, failuresWhileOffScreen, during, failures],
    ['pass', [], 'drop', ['value-copied-to-text']],
  )
})

// Value: protects=the text of a shadow root itself counts only while it is rendered: under a host that a style rule keeps off the screen frames keep passing, and the removal of the rule, which raises no mutation, makes the time unsafe; fails_when=a shadow root's own text counts whatever its host shows (a run fails for text nobody could see), or text under a hidden host is never read again; why_new=the other own-text test shows the text from the start; seam=none; no_claim=a host hidden by content-visibility, whose own text still counts
test('the text of a shadow root itself under a host that a style rule keeps off the screen keeps frames passing until the rule goes', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<style id="hide">#host { display: none }</style><input id="pw" type="password"><div id="host"></div>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await page.evaluate(
    "(document.getElementById('host').attachShadow({ mode: 'open' }).textContent = 'you typed typed-secret', 1)",
  )
  await paints(page)
  await settle(page)
  const whileOffScreen = await gate.admitFrame(Date.now() - 20)
  const failuresWhileOffScreen = [...failures]
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the rule goes, which raises no mutation.
  await page.evaluate(
    "(document.getElementById('hide').sheet.deleteRule(0), 1)",
  )
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  // gstack-timing-ok: the pause is the scenario, not a wait for something: the image's capture time has to lie more than the margin before the check that judges it, and a longer pause on a loaded machine keeps that true.
  await delay(CLEAR_OF_MARGIN_MS)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual(
    [whileOffScreen, failuresWhileOffScreen, during, failures],
    ['pass', [], 'drop', ['value-copied-to-text']],
  )
})

// Value: protects=a value that a script writes into the password control, with no input event, is read with the page's text at the next paint: text that already held it off the screen is watched from then on, and an image captured while a style change showed it is withheld; fails_when=a value first met by the check before a paint gets no full check, so text that held it before it arrived comes on screen and goes again unseen; why_new=the other tests give the gate the value beforehand or type it with an input event; seam=none; no_claim=a value shorter than 4 characters, whose copies are never checked
test('text that held the value before a script wrote it into the password control is withheld when the removal of a style rule shows it, although the rule was back before any verification', async (context) => {
  // Arrange: the page holds the text off the screen from the start, and the gate is armed without the value.
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<style id="hide">#note { display: none }</style><input id="pw" type="password"><p id="note">you typed typed-secret</p>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw')
  await page.evaluate(
    "(document.getElementById('pw').value = 'typed-secret', 1)",
  )
  // The check before the next paint meets the value.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the rule goes and comes back; neither raises a mutation.
  await page.evaluate(
    "(document.getElementById('hide').sheet.deleteRule(0), 1)",
  )
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    "(document.getElementById('hide').sheet.insertRule('#note { display: none }', 0), 1)",
  )
  await paints(page)
  await settle(page)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual([during, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=the document a same-origin frame loads later, which raises no mutation in the page, is read before the paint that shows it: a secret a script shows in its text control and clears again makes that time unsafe; fails_when=a frame's document is read only when a full check happens to come, so a document loaded since the last one is never read; why_new=the frame tests fill the frame's first document and keep the copy until a verification; seam=none; no_claim=frames of another origin (withheld as unreadable)
test('a value set by script into a text control of the document a same-origin frame loaded after arming, cleared again before any verification, drops frames of that time', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><iframe id="frame"></iframe>')
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    `new Promise((resolve) => { const frame = document.getElementById('frame'); frame.addEventListener('load', () => resolve(1), { once: true }); frame.srcdoc = '<input id="plain" type="text">' })`,
  )
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedBefore = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  // The unsafe time starts at the observer's last check that saw the control empty: one after the pause above.
  await paints(page)
  // Act
  await page.evaluate(
    "document.getElementById('frame').contentDocument.getElementById('plain').value = 'typed-secret'",
  )
  // The copy is on screen for at least one paint.
  await paints(page)
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedWhileShown = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate(
    "document.getElementById('frame').contentDocument.getElementById('plain').value = ''",
  )
  await settle(page)
  const earlier = await gate.admitFrame(capturedBefore)
  const during = await gate.admitFrame(capturedWhileShown)
  // Assert
  assert.deepEqual([earlier, during], ['pass', 'drop'])
})

// Value: protects=an image of the paint in which the secret first showed in a text control of the page is withheld although the observer's next check came late: the unsafe time starts at the last check that saw the control safe; fails_when=the unsafe time starts at the check that finds the copy, so a page busy for longer than the margin after that paint lets the image through while the copy is still on screen; why_new=the other tests leave the page idle, so the next check comes within the margin; seam=none; no_claim=a copy that a callback after the observer's shows and removes within one paint
test('an image of the paint in which a later animation callback showed the secret in a text control is dropped although the page stayed busy for 300 ms after that paint', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(
    '<input id="pw" type="password"><input id="plain" type="text">',
  )
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedBefore = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  // Act: the page's own animation callback is registered after the observer's, so it runs after the observer's check of the same paint; a task right after that paint keeps the page busy, and the promise settles with the time of the callback once the page is free again.
  const shownAt = await page.evaluate(
    `new Promise((resolve) => requestAnimationFrame(() => { document.getElementById('plain').value = 'typed-secret'; const shownAt = Date.now(); setTimeout(() => { const until = Date.now() + 300; while (Date.now() < until) {} resolve(shownAt) }, 0) }))`,
  )
  assert.equal(typeof shownAt, 'number')
  const earlier = await gate.admitFrame(capturedBefore)
  const ofThatPaint = await gate.admitFrame(Number(shownAt) + 20)
  // Assert
  assert.deepEqual([earlier, ofThatPaint], ['pass', 'drop'])
})

// protects=a secret copied into the text of a same-origin iframe fails the gate; fails_when=the rendered-text check reads only the top document (an iframe document fails the parent realm's instanceof Document); no_claim=cross-origin iframes (their text cannot be read, a stated limit); real headless Chrome
test('a secret copied into the text of a same-origin iframe drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  // Act
  await page.evaluate(
    `(() => { const frame = document.createElement('iframe'); document.getElementById('host').append(frame); frame.contentDocument.body.textContent = 'you typed typed-secret' })()`,
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// protects=a secret copied into the text of an open shadow root fails the gate; fails_when=shadow roots count as zero occurrences; no_claim=closed shadow roots; real headless Chrome
test('a secret copied into the text of an open shadow root drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  // Act
  await page.evaluate(
    `(() => { const note = document.createElement('p'); note.textContent = 'you typed typed-secret'; document.getElementById('host').attachShadow({ mode: 'open' }).append(note) })()`,
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

for (const [shown, prepare, show] of [
  [
    'copied a secret into the text of a new shadow root',
    '1',
    `const note = document.createElement('p'); note.textContent = 'you typed typed-secret'; document.getElementById('host').attachShadow({ mode: 'open' }).append(note)`,
  ],
  [
    'set a secret as the value of a text control in a new shadow root',
    '1',
    `const input = document.createElement('input'); input.type = 'text'; document.getElementById('host').attachShadow({ mode: 'open' }).append(input); input.value = 'typed-secret'`,
  ],
  [
    'revealed a secret as text by the removal of a style rule',
    // The text is written while a style rule keeps it off the screen, which the mutation's own full check reads as safe; the removal of the rule raises no mutation.
    `(() => { const style = document.createElement('style'); style.id = 'hide'; style.textContent = '#note { display: none }'; const note = document.createElement('p'); note.id = 'note'; note.textContent = 'you typed typed-secret'; document.head.append(style); document.getElementById('host').append(note) })()`,
    `document.getElementById('hide').sheet.deleteRule(0)`,
  ],
] as const)
  // protects=the image of the paint that first shows a secret is withheld although the observer's next check comes late, when the page shows it with no mutation the observer is told of (a new shadow root's text or control, text that the removal of a style rule reveals): the unsafe time starts at the last check that saw that place safe, not at the check that finds it; fails_when=the unsafe time starts when the copy is found, so on a page busy for longer than the margin the image of that paint is stored although it shows the secret (the run then says it kept no image from that time); seam=a real headless page whose own animation callback shows the secret after the observer's check of that paint and then stays busy for 300 ms; no_claim=closed shadow roots, which no script can read
  test(`an image of the paint in which a later animation callback ${shown} is dropped although the page stayed busy for 300 ms after that paint`, async (context) => {
    // Arrange
    const page = await launchRealHeadlessPage(context)
    if (!page) return
    await page.load('<input id="pw" type="password"><div id="host"></div>')
    const gate = new SecretFrameGate({
      evaluate: (expression) => page.evaluate(expression),
    })
    await gate.arm('#pw', 'typed-secret')
    await page.evaluate(prepare)
    await paints(page)
    const verdictBeforeTheSecretShows = await gate.admitFrame(Date.now())
    await delay(CLEAR_OF_MARGIN_MS)

    // Act: the page's own animation callback is registered after the observer's, so it runs after the observer's check of the same paint; a task right after that paint keeps the page busy, and the promise settles with the time of the callback once the page is free again.
    const shownAt = await page.evaluate(
      `new Promise((resolve) => requestAnimationFrame(() => { ${show}; const shownAt = Date.now(); setTimeout(() => { const until = Date.now() + 300; while (Date.now() < until) {} resolve(shownAt) }, 0) }))`,
    )
    assert.equal(typeof shownAt, 'number')
    const ofThatPaint = await gate.admitFrame(Number(shownAt) + 20)

    // Assert
    assert.deepEqual(
      [verdictBeforeTheSecretShows, ofThatPaint],
      ['pass', 'drop'],
    )
  })

// protects=a secret already on screen in a shadow root is withheld from the last safe check on also when another reason opens the unsafe time first: a show-password toggle that the per-paint check sees must not hide the earlier, unseen copy; fails_when=the unsafe time keeps the toggle's time once it is open, so an image captured after the copy and before the toggle is stored although it shows the secret; seam=a real headless page that painted the copy (two animation frames), then changes the armed control's type before any verification; no_claim=closed shadow roots
test('an image captured after a secret showed in a new shadow root is dropped also when a show-password toggle opens the unsafe time later', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
  })
  await gate.arm('#pw', 'typed-secret')
  const verdictBeforeTheSecretShows = await gate.admitFrame(Date.now())
  await delay(CLEAR_OF_MARGIN_MS)

  // Act: the copy is painted, an image of it is captured, and only then the page turns the armed control into a text control.
  await page.evaluate(
    `(() => { const note = document.createElement('p'); note.textContent = 'you typed typed-secret'; document.getElementById('host').attachShadow({ mode: 'open' }).append(note) })()`,
  )
  await page.evaluate(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(1))))',
  )
  const capturedAfterTheCopy = Date.now()
  await delay(CLEAR_OF_MARGIN_MS)
  await page.evaluate("document.getElementById('pw').type = 'text'")
  await settle(page)
  const verdict = await gate.admitFrame(capturedAfterTheCopy)

  // Assert
  assert.deepEqual([verdictBeforeTheSecretShows, verdict], ['pass', 'drop'])
})

// protects=the withholding of a secret that only a full check can see reaches back to the last full check that saw the page safe and no further: an image captured before that check is still stored; fails_when=an unsafe time found late is dated at the gate's arming or drops every earlier image of the run; no_claim=images captured between that check and the secret's appearance, which are withheld on purpose (the observer cannot tell when in that time the secret was drawn)
test('an image captured before the last verification that saw the page safe still passes after a secret shows in a new shadow root', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await delay(CLEAR_OF_MARGIN_MS)
  const capturedBeforeTheSafeVerification = Date.now() - 20
  await delay(CLEAR_OF_MARGIN_MS)
  const safeVerdict = await gate.admitFrame(Date.now())
  await delay(CLEAR_OF_MARGIN_MS)

  // Act
  await page.evaluate(
    `(() => { const note = document.createElement('p'); note.textContent = 'you typed typed-secret'; document.getElementById('host').attachShadow({ mode: 'open' }).append(note) })()`,
  )
  await settle(page)
  const verdicts = [
    await gate.admitFrame(Date.now() - 20),
    await gate.admitFrame(capturedBeforeTheSafeVerification),
  ]

  // Assert
  assert.equal(safeVerdict, 'pass')
  assert.deepEqual(verdicts, ['drop', 'pass'])
  assert.deepEqual(failures, ['value-copied-to-text'])
})

// protects=a plain text control inside a same-origin iframe that holds the secret fails the gate; fails_when=the control test uses the parent realm's HTMLInputElement, which an iframe's input is not; no_claim=cross-origin iframes; real headless Chrome
test('a plain control inside a same-origin iframe holding the secret drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load('<input id="pw" type="password"><div id="host"></div>')
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  // Act
  await page.evaluate(
    `(() => { const frame = document.createElement('iframe'); document.getElementById('host').append(frame); const input = frame.contentDocument.createElement('input'); input.type = 'text'; frame.contentDocument.body.append(input); input.value = 'typed-secret' })()`,
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['control-replaced']])
})

// protects=a full navigation to a page that renders the typed value fails the run and holds its images; fails_when=the gate stops checking after the document is replaced and a server-rendered echo passes; no_claim=a cross-origin page and a navigation the browser blocks: the second document is loaded through the protocol, not a form post
test('a new document that renders the typed value drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(PAGE)
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await typeIntoControl(page, 'typed-secret')
  await gate.admitFrame(Date.now() - 20)
  // Act
  await page.load('<p id="welcome">Welcome, typed-secret</p>')
  // gstack-timing-ok: the pause is the scenario, not a wait for something: the image judged next has to be captured more than the margin after the new document loaded, and a longer pause on a loaded machine keeps that true.
  await delay(CLEAR_OF_MARGIN_MS)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// protects=a new document that does not show the typed value keeps passing frames after a verification, and a later copy of the value in it fails the run; fails_when=the gate releases for good after the navigation, or counts the new page's first copy as page text; no_claim=pixels; real headless Chrome with a protocol navigation
test('after a navigation the typed value is still watched: frames pass while it is absent and a later copy fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(PAGE)
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  await page.load('<p id="welcome">Welcome</p>')
  await delay(CLEAR_OF_MARGIN_MS)
  // Act
  // The first image after the navigation finds the replacement and is held (the time before it was never verified); the next one is verified.
  await gate.admitFrame(Date.now())
  // Not in the millisecond the gap ended in, which the gate treats as inside it.
  await delay(5)
  const before = await gate.admitFrame(Date.now())
  await page.evaluate(
    `document.getElementById('welcome').textContent = 'Welcome, typed-secret'`,
  )
  await settle(page)
  const after = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual(
    [before, after, failures],
    ['pass', 'drop', ['value-copied-to-text']],
  )
})

// protects=a new document that shows the typed value in a plain control fails the run; fails_when=only rendered text is re-checked after a navigation; no_claim=real form posts
test('a new document that shows the typed value in a plain control drops frames and fails the run', async (context) => {
  // Arrange
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  await page.load(PAGE)
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', 'typed-secret')
  // Act
  await page.load('<input id="echo" value="typed-secret">')
  // gstack-timing-ok: the pause is the scenario, not a wait for something: the image judged next has to be captured more than the margin after the new document loaded, and a longer pause on a loaded machine keeps that true.
  await delay(CLEAR_OF_MARGIN_MS)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['control-replaced']])
})

/** A socket that answers every `Runtime.evaluate` as a healthy page of the fake clock would, so the real {@link Cdp} sits between the gate and the page. */
class AnsweringSocket extends EventTarget {
  evaluations = 0
  /** Since when the fake page's control draws its text, or `null` while it is a password control. */
  openSince: number | null = null
  send(value: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    const message = JSON.parse(String(value)) as {
      id: number
      params: { expression: string }
    }
    this.evaluations += 1
    const { expression } = message.params
    let answer: unknown = { ok: true, origin: 1 }
    if (expression.includes('query()'))
      answer = { now: Date.now(), open: this.openSince, unsafe: [] }
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            id: message.id,
            result: { result: { value: answer } },
          }),
        }),
      ),
    )
  }
  close(): void {}
}

/** Lets promise chains and the fake socket's microtasks settle without moving the fake clock. */
const settleMicrotasks = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve))

/** An armed gate over a real {@link Cdp} (quiet requests, as the run sends them) and a fake page, with every journaled event counted. */
async function gateOverCdp() {
  const socket = new AnsweringSocket()
  const journal: string[] = []
  const cdp = new Cdp(socket, (type) => void journal.push(type))
  const summaries: { verifications: number; passes: number; drops: number }[] =
    []
  const gate = new SecretFrameGate({
    evaluate: async (expression, timeoutMs) => {
      const answer = await cdp.requestQuietly(
        'Runtime.evaluate',
        { expression, returnByValue: true },
        timeoutMs,
      )
      return answer.result.value
    },
    onSummary: (summary) => {
      summaries.push(summary)
      journal.push('secret-frame.summary')
    },
  })
  await gate.arm('#pw', 'typed-secret')
  return { socket, cdp, gate, journal, summaries }
}

// protects=a run with the gate armed through five minutes of 30 frames per second and a learning pause stays far below the evidence journal's 10,000 events, sends no verification while no image is captured, and passes every safe frame; fails_when=the gate sends and journals one verification per frame (the native trial's journal filled in about a minute and failed the run); no_claim=a real page and a real clock (the fake clock and a fake socket stand in), the journal's own limit (events are counted here)
test('an armed gate over five minutes of frames and a pause journals few events and sends no verification while paused', async () => {
  // Arrange
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  const { socket, cdp, gate, journal, summaries } = await gateOverCdp()
  const verdicts: Promise<SecretFrameVerdict>[] = []
  let evaluationsWhenPauseBegan = 0
  let evaluationsWhenPauseEnded = 0
  // Act
  for (let frame = 0; frame < 9_000; frame += 1) {
    // The learning pause: no frame arrives for 60 s.
    if (frame === 3_000) {
      // The verification owed to the last frames is sent before the pause is measured.
      mock.timers.tick(200)
      await settleMicrotasks()
      evaluationsWhenPauseBegan = socket.evaluations
      mock.timers.tick(60_000)
      await settleMicrotasks()
      evaluationsWhenPauseEnded = socket.evaluations
    }
    verdicts.push(gate.admitFrame(Date.now()))
    mock.timers.tick(33)
    await settleMicrotasks()
  }
  mock.timers.tick(200)
  await settleMicrotasks()
  gate.flushSummary()
  const results = await Promise.all(verdicts)
  mock.timers.reset()
  cdp.close()
  // Assert
  assert.equal(results.filter((verdict) => verdict === 'pass').length, 9_000)
  assert.equal(gate.failure, undefined)
  assert.equal(evaluationsWhenPauseEnded - evaluationsWhenPauseBegan, 0)
  assert.equal(journal.filter((type) => type.startsWith('cdp.')).length, 0)
  assert.ok(journal.length < 500, `journal held ${journal.length} events`)
  assert.ok(
    socket.evaluations < 3_200,
    `${socket.evaluations} page requests for 9,000 frames`,
  )
  assert.equal(
    summaries.reduce((total, summary) => total + summary.passes, 0),
    9_000,
  )
})

// protects=verifications are spaced at least the minimum interval apart however fast frames arrive, and none is sent once frames stop; fails_when=a verification is sent per frame, or the gate keeps asking the page while nothing was captured; no_claim=real timing (fake clock and socket)
test('verification requests stay within the minimum interval under a burst of frames and stop when frames stop', async () => {
  // Arrange
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 2_000_000 })
  const { socket, cdp, gate } = await gateOverCdp()
  const installs = socket.evaluations
  // Act
  for (let tick = 0; tick < 200; tick += 1) {
    void gate.admitFrame(Date.now())
    mock.timers.tick(5)
    await settleMicrotasks()
  }
  mock.timers.tick(200)
  await settleMicrotasks()
  const afterBurst = socket.evaluations - installs
  mock.timers.tick(30_000)
  await settleMicrotasks()
  const afterQuiet = socket.evaluations - installs
  mock.timers.reset()
  cdp.close()
  // Assert
  assert.equal(afterBurst <= 12, true, `${afterBurst} requests in one second`)
  assert.equal(afterQuiet, afterBurst)
})

// protects=frames captured while the control draws its text are still dropped when verifications are shared and spaced, and earlier frames pass; fails_when=sharing a verification lets an unsafe frame through or drops a safe one; no_claim=a real page (a fake page reports the unsafe time)
test('frames from the time the control draws its text are dropped and earlier frames pass under shared verifications', async () => {
  // Arrange
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 3_000_000 })
  const { socket, cdp, gate } = await gateOverCdp()
  const startedAt = Date.now()
  const outcomes: { atMs: number; verdict: SecretFrameVerdict }[] = []
  // Act
  for (let frame = 0; frame < 100; frame += 1) {
    const atMs = Date.now() - startedAt
    if (atMs >= 2_000 && socket.openSince === null)
      socket.openSince = Date.now()
    void gate
      .admitFrame(Date.now())
      .then((verdict) => outcomes.push({ atMs, verdict }))
    mock.timers.tick(33)
    await settleMicrotasks()
  }
  mock.timers.tick(500)
  await settleMicrotasks()
  mock.timers.reset()
  cdp.close()
  // Assert
  assert.equal(
    outcomes.filter((o) => o.atMs < 1_900 && o.verdict === 'drop').length,
    0,
  )
  assert.equal(
    outcomes.filter((o) => o.atMs >= 2_000 && o.verdict === 'pass').length,
    0,
  )
  assert.equal(outcomes.length, 100)
  assert.equal(gate.failure, 'control-not-password')
})

/** Starts a real page and a gate armed on its password control with a known secret. */
async function armedWithSecret(context: TestContext, secret: string) {
  const page = await launchRealHeadlessPage(context)
  if (!page) return undefined
  await page.load(
    '<input id="pw" type="password"><canvas id="board"></canvas><div id="host"></div><p id="note">hello</p>',
  )
  const failures: SecretFrameFailureReason[] = []
  const gate = new SecretFrameGate({
    evaluate: (expression) => page.evaluate(expression),
    onFailure: (reason) => void failures.push(reason),
  })
  await gate.arm('#pw', secret)
  return { page, gate, failures }
}

// protects=a secret drawn on a canvas with fillText fails the gate; fails_when=the observer reads only controls and innerText, so canvas pixels count as safe; no_claim=WebGL and drawImage of pre-rendered images; real headless Chrome
test('a typed value drawn on a canvas with fillText drops frames and fails the run', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'canvas-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'canvas-secret')
  // Act
  await page.evaluate(
    "document.getElementById('board').getContext('2d').fillText('you typed canvas-secret', 10, 10)",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// protects=a secret drawn on a canvas inside a same-origin iframe fails the gate; fails_when=only the top window's canvas prototype is wrapped; no_claim=a draw made before the observer first reaches the frame
test('a typed value drawn on a canvas in a same-origin iframe drops frames and fails the run', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'frame-canvas-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'frame-canvas-secret')
  await page.evaluate(
    "document.getElementById('host').append(document.createElement('iframe'))",
  )
  await settle(page)
  // Act
  await page.evaluate(
    "(() => { const doc = document.querySelector('iframe').contentDocument; const canvas = doc.createElement('canvas'); doc.body.append(canvas); canvas.getContext('2d').strokeText('frame-canvas-secret', 5, 5) })()",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// Value: protects=a secret drawn on a canvas in the document a same-origin frame loaded later fails the gate: that document's canvas prototypes are wrapped before its first paint; fails_when=the observer counts a frame's realm as wrapped by its window object, which stays the same when the frame loads another document, so the new document's draws are never heard; why_new=the frame canvas test draws in the frame's first document; seam=none; no_claim=a draw made in the new document before its first paint
test('a typed value drawn on a canvas in the document a same-origin frame loaded later drops frames and fails the run', async (context) => {
  // Arrange: the frame's first load keeps the window of its empty first document; its second load brings a new realm behind the same window object.
  const armed = await armedWithSecret(context, 'frame-canvas-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'frame-canvas-secret')
  for (const content of ['<p>first document</p>', '<canvas></canvas>']) {
    await page.evaluate(
      `new Promise((resolve) => { const frame = document.querySelector('iframe') ?? document.getElementById('host').appendChild(document.createElement('iframe')); frame.addEventListener('load', () => resolve(1), { once: true }); frame.srcdoc = ${JSON.stringify(content)} })`,
    )
    await settle(page)
  }
  // Act
  await page.evaluate(
    "document.querySelector('iframe').contentDocument.querySelector('canvas').getContext('2d').strokeText('frame-canvas-secret', 5, 5)",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// protects=a value copied into an attribute that CSS attr() draws fails the gate; fails_when=attribute values are not inspected; no_claim=CSS content with a literal string in a stylesheet the page builds
test('a typed value copied into an attribute drawn by CSS generated content drops frames and fails the run', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'attr-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'attr-secret')
  await settle(page)
  // Act
  await page.evaluate(
    "(() => { const style = document.createElement('style'); style.textContent = '#note::before{content:attr(data-x)}'; document.head.append(style); document.getElementById('note').setAttribute('data-x', 'attr-secret') })()",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// protects=a controlled password input whose value attribute holds the value (React syncs it) keeps frames passing; fails_when=the armed control's own value attribute counts as a copy; no_claim=a page that reveals the value another way
test('a controlled password input whose value attribute holds the value keeps frames passing', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'sync-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'sync-secret')
  // Act
  await page.evaluate(
    "(() => { document.getElementById('pw').setAttribute('value', 'sync-secret'); const second = document.createElement('input'); second.type = 'password'; second.setAttribute('value', 'sync-secret'); document.getElementById('host').append(second) })()",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['pass', []])
})

// protects=arming a second control wraps each canvas drawing method once and every armed observer still sees canvas text; fails_when=each arm wraps fillText again (wrappers pile up) or the first observer stops seeing canvas text; no_claim=WebGL and drawImage; real headless Chrome
test('arming two controls wraps fillText once and the first control still catches its value on a canvas', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'first-canvas-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await page.evaluate(
    "(() => { const second = document.createElement('input'); second.id = 'pw2'; second.type = 'password'; document.getElementById('host').append(second) })()",
  )
  // Act
  await gate.arm('#pw2', 'second-canvas-secret')
  const listenerCount = await page.evaluate(
    "CanvasRenderingContext2D.prototype.fillText[Symbol.for('codebook.secretFrameCanvasListeners')]?.size ?? 0",
  )
  await typeIntoControl(page, 'first-canvas-secret')
  await page.evaluate(
    "document.getElementById('board').getContext('2d').fillText('you typed first-canvas-secret', 10, 10)",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual(
    [listenerCount, verdict, failures],
    [2, 'drop', ['value-copied-to-text']],
  )
})

// protects=one DOM mutation runs one full check, as one explicit query does; fails_when=the page document is observed twice and every mutation reads the page's rendered text twice; no_claim=mutations inside shadow roots and frames; real headless Chrome
test('one DOM mutation runs one full check of the page', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'mutation-secret')
  if (!armed) return
  const { page } = armed
  const globalName = `${SECRET_FRAME_OBSERVER_GLOBAL}1`
  // A full check reads the page's rendered text, which the check before each paint never does: each read of the body's text counts one.
  await page.evaluate(
    "(() => { window.__fullChecks = 0; const text = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'innerText'); Object.defineProperty(HTMLElement.prototype, 'innerText', { configurable: true, get() { if (this === document.body) window.__fullChecks += 1; return text.get.call(this) }, set: text.set }) })()",
  )
  // Act
  await page.evaluate(`window[${JSON.stringify(globalName)}].query()`)
  const readsPerCheck = await page.evaluate('window.__fullChecks')
  await page.evaluate(
    "(() => { window.__fullChecks = 0; document.getElementById('note').textContent = 'changed' })()",
  )
  await settle(page)
  const readsPerMutation = await page.evaluate('window.__fullChecks')
  // Assert
  assert.equal(readsPerCheck, 1)
  assert.equal(readsPerMutation, 1)
})

// protects=a hidden input holding the value keeps frames passing; fails_when=a hidden input's attributes count as a copy; no_claim=hidden inputs the page reveals another way
test('a hidden input holding the value keeps frames passing', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'hidden-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'hidden-secret')
  // Act
  await page.evaluate(
    "(() => { const hidden = document.createElement('input'); hidden.type = 'hidden'; hidden.setAttribute('value', 'hidden-secret'); hidden.value = 'hidden-secret'; document.getElementById('host').append(hidden) })()",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['pass', []])
})

// protects=a textarea that holds the typed value is a plain control that shows it; fails_when=only input elements count as plain controls, so a textarea echo of the secret passes; no_claim=a textarea inside a closed shadow root; real headless Chrome
test('a textarea holding the typed value drops frames and fails the run', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'area-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'area-secret')
  // Act
  await page.evaluate(
    "(() => { const area = document.createElement('textarea'); document.getElementById('host').append(area); area.value = 'area-secret' })()",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['control-replaced']])
})

// protects=a secret drawn with fillText on an OffscreenCanvas context fails the gate, as an on-page canvas does; fails_when=only CanvasRenderingContext2D is wrapped, so offscreen text later shown as a bitmap passes; no_claim=offscreen canvases in workers, WebGL and drawImage; real headless Chrome
test('a typed value drawn on an offscreen canvas drops frames and fails the run', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'offscreen-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'offscreen-secret')
  // Act
  await page.evaluate(
    "new OffscreenCanvas(80, 20).getContext('2d').fillText('offscreen-secret', 5, 5)",
  )
  await settle(page)
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual([verdict, failures], ['drop', ['value-copied-to-text']])
})

// protects=a frame whose document the observer cannot read (a sandboxed frame has an opaque origin) is skipped without breaking the full check, and its drawn frames are withheld instead of failing the run; fails_when=an unreadable frame breaks the full check, so the observer stops answering and the run fails although nothing showed the secret, or its frames pass; no_claim=the frame's own text, which a stated limit leaves unchecked; real headless Chrome
test('a sandboxed frame the observer cannot read withholds frames without failing the run', async (context) => {
  // Arrange
  const armed = await armedWithSecret(context, 'sandbox-secret')
  if (!armed) return
  const { page, gate, failures } = armed
  await typeIntoControl(page, 'sandbox-secret')
  // Act
  await page.evaluate(
    "(() => { const frame = document.createElement('iframe'); frame.setAttribute('sandbox', ''); frame.srcdoc = '<p>elsewhere</p>'; document.getElementById('host').append(frame) })()",
  )
  await settle(page)
  const frameDocumentReadable = await page.evaluate(
    "document.querySelector('iframe').contentDocument !== null",
  )
  const verdict = await gate.admitFrame(Date.now() - 20)
  // Assert
  assert.deepEqual(
    [frameDocumentReadable, verdict, failures],
    [false, 'drop-cross-origin-frame', []],
  )
})

for (const { says, prepare } of [
  {
    says: 'after a way over another site',
    prepare: (gate: SecretFrameGate): void => {
      gate.withholdOtherSite()
      gate.releaseOtherSite()
    },
  },
  {
    says: 'where Chrome tells nothing of the requests',
    prepare: (gate: SecretFrameGate): void => gate.awaitNewsOfSites(),
  },
])
  // Value: protects=no picture of a sign-in service that Chrome restores for the back button is stored: it has no request, and its first picture can come before the news of it (1 of 40 ways in the review of Cycle 0204 part 3); fails_when=a picture is kept at once although the run was at another site before; no_claim=how long Chrome's news takes
  test(`${says} a picture is kept only once no news of another site can follow`, async () => {
    // Arrange
    const gate = new SecretFrameGate({ evaluate: async () => undefined })
    prepare(gate)
    await delay(CLEAR_OF_MARGIN_MS)

    // Act
    const restored = gate.admitCapture(Date.now(), Date.now())
    await delay(10)
    gate.withholdOtherSite()
    const verdict = await restored
    gate.releaseOtherSite()
    await delay(CLEAR_OF_MARGIN_MS)
    const atHome = await gate.admitCapture(Date.now(), Date.now())

    // Assert
    assert.deepEqual([verdict, atHome], ['drop-another-site', 'pass'])
  })
