import assert from 'node:assert/strict'
import { after, test, type TestContext } from 'node:test'

import type { Cdp } from '../runtimeSupport/cdp'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import {
  typeKeyByKey,
  type TypingPort,
  type TypingProgress,
} from '../typeKeyByKey'

import { closeRealChrome, openRealChromePage } from './utils/realChromePage'

after(closeRealChrome)

/** A page with one search field that notes every trusted input event, as `type:key or data:value`. */
const LOGGING_PAGE = `<!doctype html><input id="q" type="search"><input id="secret" type="password"><script>
  window.seen = []
  window.at = []
  const q = document.querySelector('#q')
  for (const type of ['keydown', 'keypress', 'beforeinput', 'input', 'keyup'])
    q.addEventListener(type, (event) => {
      if (event.isTrusted) window.seen.push(type + ':' + (event.key ?? event.data) + ':' + q.value)
    })
  q.addEventListener('keydown', (event) => window.at.push(event.timeStamp))
</script>`

/** Opens a page, focuses its field and follows its pauses as a run does. @example const field = await openField(context, LOGGING_PAGE); if (!field) return */
async function openField(context: TestContext, html: string) {
  const page = await openRealChromePage(context, html)
  if (!page) return undefined
  const { cdp, origin } = page
  const read = async (expression: string): Promise<unknown> =>
    (await cdp.request('Runtime.evaluate', { expression, returnByValue: true }))
      .result.value
  const pauses = { isPaused: false, count: 0, resumedAtMs: -Infinity }
  cdp.on('Debugger.paused', () => {
    pauses.isPaused = true
    pauses.count += 1
  })
  cdp.on('Debugger.resumed', () => {
    pauses.isPaused = false
    pauses.resumedAtMs = performance.now()
  })
  await cdp.request('Debugger.enable', {})
  await read(`document.querySelector('#q').focus()`)
  const { result } = await cdp.request('Runtime.evaluate', {
    expression: `document.querySelector('#q')`,
  })
  const way = { isToOtherSite: false }
  const port: TypingPort = {
    cdp,
    origins: () => [origin],
    assertCurrent: () => {},
    mayShowOtherSite: () => way.isToOtherSite,
    sleep: (delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)),
    isHeld: () => pauses.isPaused,
    lastResumeAtMs: () => pauses.resumedAtMs,
    pagePauseCount: () => pauses.count,
  }
  const progress: TypingProgress[] = []
  const type = (text: string, everyMs: number): Promise<void> =>
    typeKeyByKey(
      port,
      { objectId: result.objectId!, classifiedAs: undefined, text, everyMs },
      (step) => progress.push(step),
    )
  return { cdp, read, pauses, progress, type, way }
}

/** Resumes the paused page. @example await resume(field.cdp) */
const resume = (cdp: Cdp): Promise<unknown> =>
  cdp.request('Debugger.resume', {})

// Protects from: an app that listens to the keys (a shortcut, a mask, an autocomplete) seeing something else than a person's typing.
test('each character is one key press with the events a person gives, and a character without a key is inserted alone', async (context) => {
  // Arrange
  const field = await openField(context, LOGGING_PAGE)
  if (!field) return

  // Act
  await field.type('aBé', 30)

  // Assert
  assert.deepEqual(await field.read('window.seen'), [
    'keydown:a:',
    'keypress:a:',
    'beforeinput:a:',
    'input:a:a',
    'keyup:a:a',
    'keydown:B:a',
    'keypress:B:a',
    'beforeinput:B:a',
    'input:B:aB',
    'keyup:B:aB',
    'beforeinput:é:aB',
    'input:é:aBé',
  ])
  assert.deepEqual(field.progress.at(-1), { received: 3 })
})

// Protects from: a lost or a doubled character when an app's timer pauses the page at the moment a key is on its way.
test('a text typed while timers keep pausing the page arrives whole, each character once', async (context) => {
  // Arrange: five pauses, each from a timer, at moments no key knows of.
  const field = await openField(context, LOGGING_PAGE)
  if (!field) return
  const { cdp, pauses } = field
  cdp.on('Debugger.paused', () => setTimeout(() => void resume(cdp), 25))
  await field.read(
    `for (const at of [40, 95, 150, 205, 260]) setTimeout(() => { debugger }, at); 0`,
  )

  // Act
  await field.type('autocomplete', 30)

  // Assert
  await waitUntil(() => pauses.count === 5 && !pauses.isPaused, 'every timer')
  assert.equal(
    await field.read(`document.querySelector('#q').value`),
    'autocomplete',
  )
  assert.equal(
    await field.read(
      `window.seen.filter((entry) => entry.startsWith('keydown')).length`,
    ),
    12,
  )
})

// Protects from: a burst of keys right after a long explanation, which would hide what the app does between two of them.
test('the pace starts again when the page goes on after a stop, and no key comes before it', async (context) => {
  // Arrange: the second key's handler stops, as a declared stop does.
  const field = await openField(context, LOGGING_PAGE)
  if (!field) return
  const { cdp, pauses, progress } = field
  await field.read(
    `q.addEventListener('input', () => { if (q.value.length === 2) debugger }); 0`,
  )

  // Act
  const typed = field.type('cat', 100)
  await waitUntil(() => pauses.isPaused, 'the stop in the second key')
  // Longer than the pace, as an explanation is.
  await new Promise((resolve) => setTimeout(resolve, 300))
  const atTheStop = progress.length
  await resume(cdp)
  await typed

  // Assert: the third character was sent, and it came one pace after the page went on.
  assert.deepEqual(progress[atTheStop - 1], {
    received: 1,
    underWay: { counter: 'keydown', before: 1 },
  })
  const third = await field.read('window.at[2] - window.at[1]')
  assert.ok(Number(third) >= 400, `the third key came after ${third} ms`)
})

// Protects from: a question on a debounce that no run can answer: with one insertion there is no earlier timer that a later key could cancel.
test('a debounced search is cancelled by each next key and runs once, with the whole text, after the last', async (context) => {
  // Arrange: the callback stops in the debugger, as a declared stop does.
  const field = await openField(
    context,
    `<!doctype html><input id="q"><script>
      window.cancelled = 0
      window.searched = []
      let timer
      document.querySelector('#q').addEventListener('input', (event) => {
        if (timer) { clearTimeout(timer); window.cancelled += 1 }
        const term = event.target.value
        timer = setTimeout(() => { debugger; window.searched.push(term) }, 1500)
      })
    </script>`,
  )
  if (!field) return
  const { cdp, pauses, progress } = field

  // Act
  const typed = field.type('query', 60)
  await waitUntil(() => pauses.isPaused, 'the stop in the callback')
  const atTheStop = progress.at(-1)
  await resume(cdp)
  await typed

  // Assert
  assert.deepEqual(atTheStop, { received: 5 })
  assert.equal(pauses.count, 1)
  assert.equal(await field.read('window.cancelled'), 4)
  await waitUntil(
    async () => (await field.read('window.searched.length')) === 1,
    'the search',
  )
  assert.deepEqual(await field.read('window.searched'), ['query'])
})

// Protects from: the rest of a chat's text landing in a password field that the page put the focus on, or that the field itself became.
test('typing ends before the next key when the focus goes to another field or the field turns into a password field', async (context) => {
  // Arrange
  const turns = [
    [
      `document.querySelector('#secret').focus()`,
      'the page received 2 of 5 characters for certain, then the field lost the focus',
    ],
    [
      `q.type = 'password'`,
      'the page received 2 of 5 characters for certain, then the field became a secret one',
    ],
  ] as const
  for (const [change, message] of turns) {
    const field = await openField(context, LOGGING_PAGE)
    if (!field) return
    await field.read(
      `q.addEventListener('keyup', () => { if (q.value.length === 2) ${change} }); 0`,
    )

    // Act
    const typing = field.type('hello', 30)

    // Assert
    await assert.rejects(typing, { message })
    assert.equal(await field.read('q.value'), 'he')
    assert.equal(
      await field.read(`document.querySelector('#secret').value`),
      '',
    )
  }
})

// Value: protects=no key of a text reaches a sign-in service that the page asked for while the text was typed, also when the old field still answers; fails_when=only the field's own answer decides
test('typing ends once the page asks for another site, though its field still answers', async (context) => {
  // Arrange
  const field = await openField(context, LOGGING_PAGE)
  if (!field) return
  // The page stands still at the release of the second key until the way out is told.
  await field.read(
    `q.addEventListener('keyup', (event) => { if (event.key === 'b') debugger }); 0`,
  )

  // Act
  const typed = field.type('abcd', 30).then(
    () => undefined,
    (error: unknown) => (error instanceof Error ? error.message : error),
  )
  await waitUntil(() => field.pauses.isPaused, 'the second key was up')
  field.way.isToOtherSite = true
  await resume(field.cdp)
  const outcome = await typed

  // Assert
  assert.equal(
    outcome,
    'the page received 2 of 4 characters for certain, then the page left the field',
  )
  assert.equal(await field.read('window.seen.at(-1)'), 'keyup:b:ab')
})

// Value: protects=the page a key leads to (a search field that opens its result page at the second letter): nothing of the text is typed into that page's own field, and no key arrives twice; fails_when=the typing goes on in the next document because a field has the focus there too, sends the key again because its page no longer answers, or counts a whole text as cut short; why_new=no test let a key load another document; seam=a real headless Chrome with a page of its own; no_claim=a page that leaves later than the next key is due: that key still belongs to the old page
test('typing ends with the document its key made the page leave, and nothing reaches the next page', async (context) => {
  // Arrange: both addresses serve this document, which notes the keys of every page in one place.
  const leavingPage = `<!doctype html><input id="q" autofocus><script>
    const q = document.querySelector('#q')
    const note = (event) => {
      if (event.isTrusted)
        sessionStorage.seen = (sessionStorage.seen ?? '') + event.type + ':' + (event.key ?? event.data) + '@' + location.pathname + ' '
    }
    q.addEventListener('keydown', note)
    q.addEventListener('input', (event) => {
      note(event)
      if (q.value === 'he') location.href = '/results'
    })
  </script>`
  const typings = [
    { text: 'he', ending: undefined },
    {
      text: 'hey',
      ending:
        'the page received 2 of 3 characters for certain, then the page left the field',
    },
  ]
  for (const { text, ending } of typings) {
    const field = await openField(context, leavingPage)
    if (!field) return

    // Act
    const outcome = await field.type(text, 1_000).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : error),
    )
    await waitUntil(
      async () =>
        (await field.read(
          `location.pathname === '/results' && document.readyState === 'complete' && document.activeElement === document.querySelector('#q')`,
        )) === true,
      'the next page with its field focused',
    )

    // Assert
    assert.equal(outcome, ending)
    assert.equal(
      await field.read('sessionStorage.seen'),
      'keydown:h@/ input:h@/ keydown:e@/ input:e@/ ',
    )
    assert.equal(await field.read(`document.querySelector('#q').value`), '')
    assert.deepEqual(field.progress.at(-1), { received: 2 })
  }
})
