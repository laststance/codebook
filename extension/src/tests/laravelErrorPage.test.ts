import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ErrorPages } from '../configuredBrowserRun/errorPages'
import { SecretFrameGate } from '../runtimeSupport/secretFrameGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { exceptionWordsOf } from '../utils/exceptionWordsOf'

import {
  LARAVEL_ORIGIN,
  laravelRunHarness,
  pausedAt,
  pressAndLeavePageStop,
  type LaravelRunHarness,
} from './utils/laravelRunHarness'

/** The part of Laravel's own exception page that matters here: the exception, and below the trace the headers of the request. */
const EXCEPTION_PAGE = `<!DOCTYPE html><html><head><title>Shop</title></head><body>
<h1 class="text-3xl">RuntimeException</h1><div>app/Models/Order.php:12</div>
<p class="text-xl">
  No order for key made-up-app-key &amp; more.
</p>
<div>cookie</div><div>shop-session=made-up-session-cookie</div></body></html>`

/** The page's browser reports an answer of PHP. */
function answered(
  harness: LaravelRunHarness,
  answer: {
    status: number
    mimeType?: string
    origin?: string
    loaderId?: string
  },
): void {
  harness.emitPageEvent('Network.responseReceived', {
    requestId: '9',
    loaderId: answer.loaderId ?? 'entry',
    response: {
      status: answer.status,
      url: `${answer.origin ?? LARAVEL_ORIGIN}/orders`,
      mimeType: answer.mimeType ?? 'text/html',
    },
  })
  harness.emitPageEvent('Network.loadingFinished', { requestId: '9' })
}

/**
 * Asks for an image taken a second from now, which no error page that is over by now reaches: only one that is still on screen withholds it.
 * @example await verdictLater(harness) // => 'drop-error-page' while an error page is on screen
 */
function verdictLater(harness: LaravelRunHarness) {
  const later = Date.now() + 1_000
  return harness.run.secretFrameGate.admitCapture(later, later)
}

/** Runs one press whose request answers as the test says, up to the result of the run. */
async function runWithAnswer(
  harness: LaravelRunHarness,
  answer: Parameters<typeof answered>[1],
): Promise<void> {
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const request = harness.php.hit(1, await harness.sent('9', 'POST', '/orders'))
  const pause = await pausedAt(harness, 'server')
  // The page gets its answer once PHP goes on.
  void request.then(() => answered(harness, answer))
  await harness.run.continue('server', pause.pause)
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the result of the run',
  )
}

// Value: protects=the cookies that Laravel's exception page prints below the trace reach no picture of the recording, and the learner reads what the page said instead; fails_when=the picture after the press is kept, or its place is empty without a reason; no_claim=the learner's own view of the live page
test('after an error page the picture of the result is not kept, and the run says what the page answered', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    extra: { consultSecretFrameGate: true, responseBody: EXCEPTION_PAGE },
  })
  // Act
  await runWithAnswer(harness, { status: 500 })
  // Assert
  const view = harness.run.view()
  assert.deepEqual(JSON.parse(JSON.stringify(view.captures.after)), {
    status: 'withheld',
    withheldReason: 'error-page',
    error:
      'An image was withheld because the application had answered with an error page, which can print the cookies of your session.',
  })
  assert.deepEqual(
    [...(view.unmetDeclarations ?? [])],
    [
      'The page answered 500: RuntimeException: No order for key [masked] & more. Its picture is not kept, because an error page can print the cookies of your session.',
    ],
  )
  assert.equal(view.captures['paused-server']?.status, 'captured')
  assert.deepEqual(JSON.parse(JSON.stringify(view.withheldImages)), {
    crossOriginFrame: 0,
    secretNotVerified: 0,
    errorPage: 1,
  })
  assert.doesNotMatch(JSON.stringify(view), /made-up-session-cookie/)
})

// Value: protects=the cookies of the learner's session on the exception page that Laravel draws for an HTTP error without a view of its own, here a form sent with the wrong method; fails_when=only a status of 500 or above counts as an error page; no_claim=what a project draws for that status itself
test('after a 405 the picture of the result is not kept, and the run says what the page answered', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    extra: { consultSecretFrameGate: true, responseBody: EXCEPTION_PAGE },
  })
  // Act
  await runWithAnswer(harness, { status: 405 })
  // Assert
  const view = harness.run.view()
  assert.equal(view.captures.after?.status, 'withheld')
  assert.deepEqual(
    [...(view.unmetDeclarations ?? [])],
    [
      'The page answered 405: RuntimeException: No order for key [masked] & more. Its picture is not kept, because an error page can print the cookies of your session.',
    ],
  )
})

// Value: protects=each HTTP status is judged by whether Laravel has a page without the request for it; fails_when=one without such a page (402 has none in Laravel 9.45) lets a picture through, or one with such a page costs the learner the picture; no_claim=which of them a project answers with
test('only the error statuses that Laravel has a page of its own for keep their picture', async () => {
  // Arrange
  const verdicts: Record<number, string> = {}
  const statuses = [
    400, 401, 402, 403, 404, 405, 409, 410, 413, 419, 422, 429, 500, 503,
  ]
  // Act
  for (const status of statuses) {
    const gate = new SecretFrameGate({ evaluate: async () => undefined })
    const listeners = new Map<string, (event: unknown) => void>()
    const channel = {
      on: (name: string, listener: (event: never) => void) =>
        listeners.set(name, listener as (event: unknown) => void),
      requestQuietly: async () => ({ body: '' }),
    } as unknown as Parameters<ErrorPages['watch']>[0]
    new ErrorPages({
      gate,
      isOwned: () => true,
      mask: (text) => text,
      tell: () => undefined,
    }).watch(channel)
    listeners.get('Network.responseReceived')?.({
      requestId: '9',
      loaderId: 'entry',
      response: {
        status,
        url: 'http://localhost:52011/orders',
        mimeType: 'text/html',
      },
    })
    verdicts[status] = await gate.admitFrame(Date.now())
  }
  // Assert
  assert.deepEqual(verdicts, {
    400: 'drop-error-page',
    401: 'pass',
    402: 'drop-error-page',
    403: 'pass',
    404: 'pass',
    405: 'drop-error-page',
    409: 'drop-error-page',
    410: 'drop-error-page',
    413: 'drop-error-page',
    419: 'pass',
    422: 'drop-error-page',
    429: 'pass',
    500: 'drop-error-page',
    503: 'drop-error-page',
  })
})

/** Answers that draw no error page of the application. */
const HARMLESS_ANSWERS = [
  { title: 'a page of the application', status: 200 },
  { title: 'the page that Laravel has for 404', status: 404 },
  { title: 'an error as JSON', status: 500, mimeType: 'application/json' },
  {
    title: 'an error page of another site',
    status: 500,
    origin: 'https://cdn.example.test',
  },
]

for (const { title, ...answer } of HARMLESS_ANSWERS)
  // Value: protects=a run whose page answered normally keeps its last picture; fails_when=every failed request costs the learner the picture of the result; no_claim=what such an answer holds
  test(`${title} costs no picture`, async (context) => {
    // Arrange
    const harness = await laravelRunHarness(context, {
      extra: { consultSecretFrameGate: true },
    })
    // Act
    await runWithAnswer(harness, answer)
    // Assert
    const view = harness.run.view()
    assert.equal(view.captures.after?.status, 'captured')
    assert.equal(view.unmetDeclarations, undefined)
  })

// Value: protects=an error page that the form's own answer became stays hidden for as long as it is on screen, and the page after it is shown again; fails_when=the commit of the error page itself lets pictures through; no_claim=a page that shows the error in a dialog, which the first test covers
test('an error page that is the next document is hidden until another document replaces it', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  const commit = (loaderId?: string): void =>
    harness.emitPageEvent('Page.frameNavigated', {
      frame: { id: 'main', url: `${LARAVEL_ORIGIN}/orders`, loaderId },
    })
  // Act
  const before = await verdictLater(harness)
  answered(harness, { status: 500, loaderId: 'error-document' })
  commit('error-document')
  const onErrorPage = await verdictLater(harness)
  // A commit that does not say which document it is may still be the error page.
  commit()
  const onUnnamedPage = await verdictLater(harness)
  commit('next-document')
  const onNextPage = await verdictLater(harness)
  // Assert
  assert.equal(before, 'pass')
  assert.equal(onErrorPage, 'drop-error-page')
  assert.equal(onUnnamedPage, 'drop-error-page')
  assert.equal(onNextPage, 'pass')
})

// Value: protects=a page whose script got an error first and whose form then led to another error page stays hidden while that page is on screen; fails_when=only the first or only the latest error answer is remembered; no_claim=the order in which a browser reports them
test('an error page stays hidden when another request of the page before it had failed too', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  answered(harness, { status: 500, loaderId: 'form-document' })
  answered(harness, { status: 500, loaderId: 'error-document' })
  answered(harness, { status: 500, loaderId: 'form-document' })
  // Act
  harness.emitPageEvent('Page.frameNavigated', {
    frame: {
      id: 'main',
      url: `${LARAVEL_ORIGIN}/orders`,
      loaderId: 'error-document',
    },
  })
  const onErrorPage = await verdictLater(harness)
  // Assert
  assert.equal(onErrorPage, 'drop-error-page')
})

// Value: protects=an image of the error page that asks late, after the next document came, is withheld too; fails_when=only the moment of asking counts; no_claim=how long an image waits
test('an image taken while an error page was on screen is withheld also when it asks later', async () => {
  // Arrange
  const gate = new SecretFrameGate({ evaluate: async () => undefined })
  gate.withholdErrorPage()
  const takenAtMs = Date.now()
  gate.releaseErrorPage()
  // Act
  const late = await gate.admitFrame(takenAtMs)
  const next = await gate.admitFrame(Date.now() + 1)
  // Assert
  assert.equal(late, 'drop-error-page')
  assert.equal(next, 'pass')
})

// Value: protects=a page without a heading, such as the one of dd(), is told by its status alone; fails_when=its dumped values are quoted, or the values of a query that failed, such as the number of a session; no_claim=every error page a project can write
test('an error page is quoted by its heading and the paragraph below it only', () => {
  // Arrange
  const dumped = '<pre class="sf-dump">array:1 [ "token" => "abc" ]</pre>'
  const asWritten = (text: string): string => text
  // Act
  const words = [
    exceptionWordsOf(EXCEPTION_PAGE, asWritten),
    exceptionWordsOf(dumped, asWritten),
    exceptionWordsOf(`<h1>${'x'.repeat(400)}</h1>`, asWritten).map(
      ({ length }) => length,
    ),
    exceptionWordsOf(
      '<h1>Illuminate\\Database\\QueryException</h1><p>Database file at path [/shop/shop.sqlite] does not exist. Ensure this is an absolute path to the database. (Connection: sqlite, Database: /shop/shop.sqlite, SQL: select * from "sessions" where "id" = made-up-session limit 1)</p>',
      asWritten,
    ),
  ]
  // Assert
  assert.deepEqual(words, [
    ['RuntimeException', 'No order for key made-up-app-key & more.'],
    [],
    [300],
    [
      'Illuminate\\Database\\QueryException',
      'Database file at path [/shop/shop.sqlite] does not exist. Ensure this is an absolute path to the database. (Connection: sqlite, Database: /shop/shop.sqlite)',
    ],
  ])
})

// Value: protects=the learner's session, password hash and mail address, which stand in the statement of a database error and in the row it quotes; fails_when=the statement stays because an older Laravel, another bracket, a sentence behind it or a cut puts it another way, or PostgreSQL's DETAIL line stays; no_claim=a value in the first line of the database's own words, such as MySQL's duplicate entry
test('an error page of a database names what failed and none of the values of the request', () => {
  // Arrange
  const statement =
    'select * from "sessions" where "id" = made-up-session limit 1'
  const failed = 'SQLSTATE[HY000]: General error: 1 no such table: sessions'
  const missing =
    'SQLSTATE[23502]: Not null violation: 7 ERROR:  null value in column "name" of relation "users" violates not-null constraint'
  const messages = [
    `${failed} (SQL: ${statement})`,
    `${failed} (Connection: sqlite, SQL: ${statement})`,
    `The page failed: ${failed} (Connection: sqlite, Database: shop.sqlite, SQL: ${statement}). Try again.`,
    `${failed} [SQL: ${statement}]`,
    `${failed} (Connection: sqlite, SQL: select * from "sessions" where "id" = made-up-se`,
    `${missing}\nDETAIL:  Failing row contains (7, null, made-up-hash). (Connection: pgsql, SQL: insert into "users" values (made-up-hash))`,
    `${missing}\nDETAIL:  Failing row contains (7, null, made-up-hash).`,
    // The row before the line that says what failed.
    `Failing row contains (7, null, made-up-hash).\n${missing}`,
    // PHP lacks the driver of this database, which no number of a database tells.
    `could not find driver (Connection: mysql, SQL: ${statement})`,
    // A value of the request that reads like the line that says what failed.
    `Lost connection (Connection: mysql, SQL: insert into "logs" values ('SQLSTATE[08006] made-up-hash'))`,
    // A page that writes the statement's mark its own way, and one that ends its lines with another sign.
    `could not find driver (Connection: sqlite, sql: ${statement})`,
    `${failed}\u2028Failing row contains (7, null, made-up-hash).`,
    'No order in schema.sqlite: see\nthe second line (of two)',
  ]
  // Act
  const words = messages.map(
    (message) =>
      exceptionWordsOf(
        `<h1>QueryException</h1><p>\n  ${message}\n</p>`,
        (text) => text,
      )[1],
  )
  // Assert
  assert.deepEqual(words, [
    'SQLSTATE[HY000]: General error: 1 no such table: sessions',
    'SQLSTATE[HY000]: General error: 1 no such table: sessions (Connection: sqlite)',
    'SQLSTATE[HY000]: General error: 1 no such table: sessions (Connection: sqlite, Database: shop.sqlite)',
    'SQLSTATE[HY000]: General error: 1 no such table: sessions',
    'SQLSTATE[HY000]: General error: 1 no such table: sessions (Connection: sqlite)',
    'SQLSTATE[23502]: Not null violation: 7 ERROR: null value in column "name" of relation "users" violates not-null constraint',
    'SQLSTATE[23502]: Not null violation: 7 ERROR: null value in column "name" of relation "users" violates not-null constraint',
    'SQLSTATE[23502]: Not null violation: 7 ERROR: null value in column "name" of relation "users" violates not-null constraint',
    'could not find driver (Connection: mysql)',
    undefined,
    'could not find driver (Connection: sqlite)',
    'SQLSTATE[HY000]: General error: 1 no such table: sessions',
    'No order in schema.sqlite: see the second line (of two)',
  ])
})

// Value: protects=the row a database quotes, whichever way the page breaks its message into lines and elements; fails_when=anything is told but the number of the failure where the page parts the message, or a paragraph below a heading that quotes the database; no_claim=a page that puts the row into the first line itself
test('an error page names no row of a database that stands in an element of its own', () => {
  // Arrange
  const failed = 'SQLSTATE[23502]: Not null violation'
  const row = 'Failing row contains (7, made-up-hash).'
  const pages = [
    `<h1>QueryException</h1><p>${failed}<br>DETAIL: ${row}</p>`,
    `<h1>QueryException</h1><p>${failed}<br/><span>DETAIL: ${row}</span></p>`,
    `<h1><div>${failed}</div><div>DETAIL: ${row}</div></h1><p>Try again.</p>`,
    `<h1>${failed}</h1><p>DETAIL: ${row}</p>`,
    `<h1>${failed} (Connection: pgsql, SQL: insert</h1><p>into users values (made-up-hash))</p>`,
    `<h1><div>${failed}</div><span>DETAIL: ${row}</span></h1>`,
    `<h1>QueryException</h1><p>${failed} DETAIL: ${row}</p>`,
    `<h1>QueryException</h1><p>pg_query(): Query failed DETAIL: ${row}</p>`,
    `<h1>QueryException</h1><p>SQL<b>STATE[23502]: ${row}</b></p>`,
    // The row before the statement, and the statement as the first thing that names the database.
    `<h1>QueryException</h1><p>SQL<b>STATE[23502]: failed\n${row} (Connection: pgsql, SQL: insert into t)</b></p>`,
    `<h1>QueryException</h1><p>Query failed<br>SQL: insert into t values (made-up-hash)</p>`,
    `<h1>QueryException</h1><p>Query failed.<br>SQL: insert into t values (made-up-hash)</p>`,
    // A value that reads like the database's number.
    `<h1>QueryException</h1><p>Query failed <b>SQL:</b> insert into t values ('SQLSTATE[12345]')</p>`,
    `<h1>Failure<br>SQL<b>STATE[23502]</b></h1><p>${row}</p>`,
    `<h1>QueryException</h1>\n<p>\n  <!-- what failed -->\n  <span>${failed}</span>\n</p>`,
    `<h1>Payment failed</h1><p>The <b>card</b> of <code>order 7</code> was<br>declined.</p>`,
  ]
  // Act
  const words = pages.map((page) => exceptionWordsOf(page, (text) => text))
  // Assert
  assert.deepEqual(words, [
    ['QueryException', 'SQLSTATE[23502]'],
    ['QueryException', 'SQLSTATE[23502]'],
    ['SQLSTATE[23502]'],
    ['SQLSTATE[23502]: Not null violation'],
    ['SQLSTATE[23502]: Not null violation (Connection: pgsql)'],
    ['SQLSTATE[23502]'],
    ['QueryException', 'SQLSTATE[23502]: Not null violation'],
    ['QueryException'],
    ['QueryException', 'SQLSTATE[23502]'],
    ['QueryException', 'SQLSTATE[23502]'],
    ['QueryException'],
    ['QueryException'],
    ['QueryException'],
    ['SQLSTATE[23502]'],
    ['QueryException', 'SQLSTATE[23502]: Not null violation'],
    ['Payment failed', 'The card of order 7 was declined.'],
  ])
})

// Value: protects=a cookie or a key that an exception quotes far into a long message: the learner reads that something is hidden there, and no part of it; fails_when=the words are cut before the mask sees them, so the beginning of a long secret, or one with a line break in it, is told, or what the mask hides takes the mark away that a statement begins with; no_claim=a secret the run does not know
test('no part of a secret is told where the words of an error page are cut', () => {
  // Arrange
  const cookie = 'made-up-session-of-the-learner.'.repeat(12)
  const key = 'first line of a made-up key\n  its second line'
  const endingInBlank = 'shelf-42 '
  const mask = (text: string): string =>
    text
      .replaceAll(cookie, '[masked]')
      .replaceAll(key, '[masked]')
      .replaceAll(endingInBlank, '[masked]')
      .replaceAll('SQL: select', '[masked]')
  const page = (message: string): string =>
    `<h1>RuntimeException</h1><p>${message}</p>`
  // Act
  const words = [
    exceptionWordsOf(page(`${'x'.repeat(280)} ${cookie}`), mask),
    exceptionWordsOf(page(`Cannot read ${key} here`), mask),
    // Its last blank stands beside the element that holds the rest.
    exceptionWordsOf(page('<b>Refused shelf-42</b> '), mask),
    // The page's own elements and comments part it.
    exceptionWordsOf(
      page(`Token ${cookie.slice(0, 40)}<!-- b --><b>${cookie.slice(40)}</b>`),
      mask,
    ),
    exceptionWordsOf(
      page(`SQLSTATE[1] ${cookie.slice(0, 40)}<b>${cookie.slice(40)}</b>`),
      mask,
    ),
    // A secret that goes on behind the first line, whose beginning also stands alone, and one that is a mark itself.
    exceptionWordsOf(
      page(`SQLSTATE[1] first line of a made-up key\n  its second line`),
      mask,
    ),
    exceptionWordsOf(
      page(`SQLSTATE[1] ${cookie} (SQL: select * from t where id=12345)`),
      mask,
    ),
  ]
  // Assert
  assert.deepEqual(words, [
    ['RuntimeException', `${'x'.repeat(280)} [masked]`],
    ['RuntimeException', 'Cannot read [masked] here'],
    ['RuntimeException', 'Refused [masked]'],
    ['RuntimeException', 'Token [masked]'],
    ['RuntimeException', 'SQLSTATE[1]'],
    ['RuntimeException', 'SQLSTATE[1]'],
    ['RuntimeException', 'SQLSTATE[1] [masked]'],
  ])
})
