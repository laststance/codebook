import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { LaravelEntryAnswer } from '../laravelRunTypes'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { refusalFailureOf } from '../utils/refusalFailureOf'

import {
  laravelRunHarness,
  pausedAt,
  pressAndLeavePageStop,
  type LaravelRunHarness,
} from './utils/laravelRunHarness'

/** Waits until the run failed and let everything go. @returns Its failures. */
async function failuresOf(harness: LaravelRunHarness): Promise<string[]> {
  await waitUntil(() => harness.run.view().cleaned, 'the failed run let go')
  return [...harness.run.view().failures]
}

/** What the start of a run was refused with; the class is another realm's, so the fields are read. */
async function refusalOf(
  harness: LaravelRunHarness,
): Promise<{ code: unknown; message: unknown; details: unknown }> {
  const error: unknown = await harness.run.prepare().catch((cause) => cause)
  assert.ok(typeof error === 'object' && error !== null)
  const details: unknown = Reflect.get(error, 'details')
  return {
    code: Reflect.get(error, 'code'),
    message: Reflect.get(error, 'message'),
    details: details && JSON.parse(JSON.stringify(details)),
  }
}

// Value: protects=a learner who stops at a pause knows that the save they looked at was not carried out: PHP is ended before the page, its debugger and Vite are let go; fails_when=the page's session closes first and the request runs on, or PHP is left; no_claim=the signals of the real server
test('Stop at a pause ends PHP first, and the request that stood there never goes on', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const request = harness.php.hit(1, await harness.sent('9', 'POST', '/orders'))
  await pausedAt(harness, 'server')
  const releasedBefore = harness.releases.length
  // Act
  await harness.run.stop()
  // Assert
  assert.equal(await request, 'ended at the stop')
  const released = harness.releases.slice(releasedBefore)
  assert.equal(released[0], 'php ended')
  assert.ok(released.includes('cdp'))
  assert.ok(released.indexOf('application') > released.indexOf('cdp'))
  assert.equal(harness.run.view().laravel?.state, 'ended')
  assert.equal(harness.run.view().status, 'cancelled')
})

// Value: protects=a hit that comes while the run ends gets no answer that lets it write; fails_when=the end of the run answers an open hit with "run on"; no_claim=a request that never reached a declared line
test('a request whose hit is being judged when the run is stopped does not run on', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const unreported = await harness.sent('9', 'POST', '/orders', {
    report: 'never',
  })
  let end: string | undefined
  // Act: the run waits up to a second for the browser's record of this request, and is stopped meanwhile.
  void harness.php.hit(1, unreported).then((how) => {
    end = how
  })
  await harness.run.stop()
  // Assert
  assert.equal(end, undefined)
  assert.deepEqual(harness.php.passedHits(1), {})
})

// Value: protects=a PHP that dies during the run is named as the cause, with its last lines, whatever else breaks after it; fails_when=the run waits for a stop nobody can reach, or blames the page; no_claim=why PHP ended
test("PHP's web server that ends by itself ends the run with its exit code and its last lines", async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  // Act
  harness.php.crash({
    exitCode: 255,
    outputTail: 'PHP Fatal error: Out of memory, key made-up-app-key',
  })
  const failures = await failuresOf(harness)
  // Assert
  assert.deepEqual(failures, [
    "LARAVEL_SERVER_FAILED(server-exited): PHP's web server ended during the run (exit code 255): PHP Fatal error: Out of memory, key [masked]",
  ])
  assert.equal(harness.run.view().laravel?.state, 'failed')
})

/** Ways in which PHP's debugger loses a server that runs on, with the reason it gives. */
const LOSSES = [
  {
    reason: 'connection-lost',
    message:
      "The connection to PHP's Xdebug broke while a request stood at a stop, so Codebook ended the run.",
  },
  {
    reason: 'pause-failed',
    message: 'The values at the stop could not be read: key made-up-app-key.',
  },
  { reason: 'debugger-exited', message: "PHP's debugger ended." },
]

for (const { reason, message } of LOSSES)
  // Value: protects=a learner whose PHP can no longer be followed reads why, in the debugger's own words, and PHP is ended; fails_when=the run waits for a stop that cannot come, the reason is lost on the way, or the loss is an unhandled error of the editor; no_claim=what made the debugger lose PHP
  test(`a PHP that its debugger can no longer follow ends the run with the reason ${reason}`, async (context) => {
    // Arrange
    const harness = await laravelRunHarness(context)
    await harness.run.prepare()
    // Act
    harness.php.lose(
      new StudyError(
        'LARAVEL_SERVER_FAILED',
        message,
        undefined,
        undefined,
        undefined,
        { reason },
      ),
    )
    const [failure = ''] = await failuresOf(harness)
    // Assert
    const shown = message.replace('made-up-app-key', '[masked]')
    assert.equal(failure, `LARAVEL_SERVER_FAILED(${reason}): ${shown}`)
    assert.deepEqual(refusalFailureOf(failure), {
      code: 'LARAVEL_SERVER_FAILED',
      message: shown,
      libraryDetails: { reason, sideEffects: 'unknown' },
    })
    assert.equal(harness.steps.at(-1), 'php ended')
  })

// Value: protects=a server that is lost while it starts, or while the learner stops the run, is told once, by the start or not at all; fails_when=the same loss fails the run a second time or stays an unhandled error, which this runner reports; no_claim=the words of the start's own failure
test('a PHP that is lost while it starts is told by the start alone', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    parts: (parts) => ({
      ...parts,
      createServer: (input) =>
        Object.assign(parts.createServer(input), {
          start: async () => {
            const refusal = new StudyError(
              'LARAVEL_SERVER_FAILED',
              "PHP's web server did not start on 127.0.0.1:52011: Address already in use",
              undefined,
              undefined,
              undefined,
              { reason: 'server-not-started', sideEffects: 'unknown' },
            )
            harness.php.lose(refusal)
            throw refusal
          },
        }),
    }),
  })
  // Act
  const refusal = await refusalOf(harness)
  await harness.run.stop()
  // Assert
  assert.deepEqual(refusal, {
    code: 'LARAVEL_SERVER_FAILED',
    message:
      "PHP's web server did not start on 127.0.0.1:52011: Address already in use",
    details: { reason: 'server-not-started', sideEffects: 'unknown' },
  })
  assert.deepEqual([...harness.run.view().failures], [])
})

// Value: protects=PHP that the run ends itself is told as no failure; fails_when=the server's own end after Stop is read as a crash; no_claim=its exit code
test('the end of PHP that follows a Stop is no failure', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  // Act
  await harness.run.stop()
  harness.php.crash({ exitCode: null, outputTail: '' })
  await Promise.resolve()
  // Assert
  assert.deepEqual([...harness.run.view().failures], [])
})

// Value: protects=a step or Continue in the editor's own toolbar ends the run as it does at a stop of the page; fails_when=the run goes on as if the pause still stood; no_claim=the toolbar itself
test("a move by the editor's own buttons at a PHP pause ends the run", async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const stamp = await harness.sent('9', 'POST', '/orders')
  void harness.php.hit(1, stamp)
  await pausedAt(harness, 'server')
  // Act
  harness.php.moveByEditor()
  // Assert
  assert.deepEqual(await failuresOf(harness), [
    'Manual or competing resume invalidated live pause',
  ])
})

// Value: protects=a process group that may still run is named, everything else is let go, and the next Stop tries again; fails_when=the run reads as released, or a second Stop does nothing; no_claim=what still runs in the group
test('a PHP whose end cannot be confirmed is named, and the next Stop ends it', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  harness.php.unconfirmedEnds = 1
  // Act
  const first: unknown = await harness.run.stop().catch((error) => error)
  const afterFirst = harness.run.view()
  await harness.run.stop()
  const afterSecond = harness.run.view()
  // Assert
  assert.match(
    String(first),
    /owned Laravel server stop: Error: the end of PHP's process group 4242 could not be confirmed/,
  )
  assert.equal(afterFirst.cleaned, false)
  assert.equal(afterFirst.laravel?.leftGroup, 4242)
  assert.ok(harness.releases.includes('application'))
  assert.equal(afterSecond.cleaned, true)
  assert.equal(afterSecond.laravel?.leftGroup, undefined)
})

// Value: protects=a learner who says no, or a project that cannot start, has nothing of it run: no Vite, no PHP, no browser; fails_when=anything starts before the answer; no_claim=the words of the question
test('nothing starts when the learner does not agree', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    parts: (parts) => ({
      ...parts,
      confirm: async () => {
        throw new StudyError(
          'LARAVEL_NOT_CONFIRMED',
          'The learner declined starting the Laravel application, so nothing was run.',
        )
      },
    }),
  })
  // Act
  const refusal = await refusalOf(harness)
  // Assert
  assert.equal(refusal.code, 'LARAVEL_NOT_CONFIRMED')
  assert.deepEqual(harness.steps, ['planned'])
  assert.deepEqual(harness.viteRequests.started, [])
})

// Value: protects=the order of the start: the learner agrees, Vite listens, PHP starts, its entry page answers, and only then the page's stops are sealed from Vite and the browser opens the page at PHP's origin; fails_when=a step comes before the one it needs, or the page is opened at Vite; no_claim=how long each takes
test('the start asks the learner, then starts Vite and PHP, and opens the page at the origin of PHP', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  // Act
  await harness.run.prepare()
  // Assert
  assert.deepEqual(harness.steps, [
    'planned',
    'confirmed service-run-224',
    'vite started',
    'php started',
    'php asked /orders/create',
  ])
  assert.deepEqual(harness.navigations, [
    'http://localhost:52011/orders/create',
  ])
  const view = harness.run.view()
  assert.equal(view.applicationOrigin, 'http://localhost:52011')
  assert.deepEqual(JSON.parse(JSON.stringify(view.laravel)), {
    state: 'serving',
    laravelVersion: '13.41.0',
    phpVersion: '8.5.13',
    origin: 'http://localhost:52011',
    viteOrigin: 'http://127.0.0.1:4321',
  })
  assert.deepEqual(
    [...(view.startNotes ?? [])],
    ['The page request of this run takes longer than usual.'],
  )
  assert.equal(view.participants.server?.phase, 'running')
  assert.deepEqual(harness.serverLaunches, [])
  // The page comes from PHP, its modules from Vite: a stop in the page is read where the browser loads it from.
  assert.deepEqual(
    [...harness.viteRequests.sealedFrom],
    ['http://127.0.0.1:4321'],
  )
})

// Value: protects=the run says what holds when it starts, not what held before the question; fails_when=the notes of the plan the learner was asked about stay; no_claim=what the second look finds, which laravelRunParts.test.ts has
test('the notes of a run are those of the look after the learner agreed', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    parts: (parts) => ({
      ...parts,
      confirm: async (plan) => ({
        ...plan,
        notes: ['The page takes its scripts from your dev server.'],
      }),
    }),
  })
  // Act
  await harness.run.prepare()
  // Assert
  assert.deepEqual(
    [...(harness.run.view().startNotes ?? [])],
    ['The page takes its scripts from your dev server.'],
  )
})

/** The way on for a visitor without a session, where a saved session can be set up. */
const SET_UP =
  'If the page needs a sign-in, run Codebook: Set Up Saved Session… and sign in there. Otherwise'
/** What everybody reads whom the application sends to https. */
const FORCES_HTTPS =
  "The page /orders/create answered 302, a redirect to its own address over https, and PHP's web server speaks http only. The application forces https, for example with `URL::forceScheme('https')`: it has to leave that out on this machine, as with `php artisan serve`. Then start again."
/** An entry page that ends the start of a run without a session, and what the learner reads. */
const REFUSED_ENTRIES: {
  title: string
  answer: LaravelEntryAnswer
  reason?: 'entry-not-found'
  message: string
}[] = [
  {
    title: 'asks a guest for a sign-in of its own kind',
    answer: { status: 401 },
    message: `The page /orders/create answered 401 for a visitor who is not signed in. ${SET_UP} open the application as you usually do to see whether it runs, then start again.`,
  },
  {
    title: 'is refused to a guest',
    answer: { status: 403 },
    message: `The page /orders/create answered 403 for a visitor who is not signed in. ${SET_UP} open the application as you usually do to see whether it runs, then start again.`,
  },
  {
    title: 'is not there for a guest',
    answer: { status: 404 },
    reason: 'entry-not-found',
    message: `The application has no page at /orders/create for a visitor who is not signed in (404). ${SET_UP} declare the path as its address bar shows it. A route that belongs to a domain of its own (\`Route::domain\`) has no page at localhost.`,
  },
  {
    title: 'reads the name of a member who is not there',
    answer: {
      status: 500,
      exception: 'ErrorException: Attempt to read property "name" on null',
    },
    message: `The page /orders/create answered 500 for a visitor who is not signed in: ErrorException: Attempt to read property "name" on null. ${SET_UP} open the application as you usually do to see whether it runs, then start again.`,
  },
  {
    title: 'leads to another site',
    answer: { status: 302, location: { isOwn: false, path: '/' } },
    message: `The page /orders/create answered 302 for a visitor who is not signed in, a redirect to another site. ${SET_UP} open the application as you usually do to see whether it runs, then start again.`,
  },
  {
    title: 'leads to https',
    answer: {
      status: 302,
      location: { isOwn: false, path: '/login', isOverHttps: true },
    },
    message: FORCES_HTTPS,
  },
]

for (const { title, answer, reason, message } of REFUSED_ENTRIES) {
  // Value: protects=a learner without a saved session whose entry page cannot be opened reads for whom it failed and how to sign in, before any browser opens, and PHP and Vite are gone afterwards; fails_when=the run goes on to a page that is not the learner's, blames the application alone, or leaves a server; no_claim=what the application did for that one request
  test(`an entry page that ${title} ends the start before the browser opens`, async (context) => {
    // Arrange
    const harness = await laravelRunHarness(context, { answer })
    // Act
    const refusal = await refusalOf(harness)
    await harness.run.stop()
    // Assert
    assert.deepEqual(refusal, {
      code: 'LARAVEL_SERVER_FAILED',
      message,
      details: {
        reason: reason ?? 'entry-error',
        sideEffects: 'unknown',
        status: answer.status,
      },
    })
    assert.deepEqual([...harness.navigations], [])
    assert.equal(harness.steps.at(-1), 'php ended')
    assert.ok(harness.releases.includes('application'))
  })

  // Value: protects=a member studies a page that hides itself from guests or fails for them: with the saved session the browser's own load decides; fails_when=the answer to Codebook's request without a session ends the run; no_claim=that the session still holds
  test(`an entry page that ${title} opens for a member with the saved session`, async (context) => {
    // Arrange
    const harness = await laravelRunHarness(context, {
      answer,
      extra: { savedSession: { admission: 'saved' } },
    })
    // Act
    await harness.run.prepare()
    // Assert
    assert.equal(harness.run.view().status, 'ready')
    assert.deepEqual(
      [...harness.navigations],
      ['http://localhost:52011/orders/create'],
    )
  })
}

/** What the browser of a member gets for the entry page, and what the learner reads. */
const REFUSED_TO_MEMBER = [
  {
    status: 403,
    reason: 'entry-error',
    message:
      'The page /orders/create answered 403 with your saved session: RuntimeException: No order for key [masked]. Declare a page that this member may open, or run Codebook: Set Up Saved Session… again and sign in as one who may. Then start again.',
  },
  {
    status: 404,
    reason: 'entry-not-found',
    message:
      'The application has no page at /orders/create with your saved session (404). Declare the path as its address bar shows it while you are signed in. A route that belongs to a domain of its own (`Route::domain`) has no page at localhost.',
  },
  {
    status: 500,
    reason: 'entry-error',
    message:
      'The page /orders/create answered 500 with your saved session: RuntimeException: No order for key [masked]. Open the application as you usually do to see whether it runs, then start again.',
  },
]

for (const { status, reason, message } of REFUSED_TO_MEMBER)
  // Value: protects=a member whose own page fails reads what it answered them, at once and before anything is sent; fails_when=the run waits for conditions of a page that never shows, tells the guest's answer, or shows a secret of the error page; no_claim=an error page without a heading, whose status alone is told
  test(`a member's entry page that answers ${status} ends the start with that answer`, async (context) => {
    // Arrange
    const harness = await laravelRunHarness(context, {
      pageStatus: status,
      extra: {
        savedSession: { admission: 'saved' },
        responseBody:
          '<h1>RuntimeException</h1><p>No order for key made-up-app-key.</p>',
      },
    })
    // Act
    const refusal = await refusalOf(harness)
    await harness.run.stop()
    // Assert
    assert.deepEqual(refusal, {
      code: 'LARAVEL_SERVER_FAILED',
      message,
      details: { reason, sideEffects: 'unknown', status },
    })
    assert.equal(harness.run.view().captures.before?.status, undefined)
    assert.equal(harness.steps.at(-1), 'php ended')
  })

// Value: protects=a member whose own page leads to https reads that cause at once; fails_when=the run waits on the browser's error page for conditions that never hold, or calls it another site; no_claim=what Chrome reports, which laravelEntryDocumentInChrome.test.ts shows
test('a member whom the application sends to https reads so', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    pageLeadsTo: 'https://localhost:52011/orders/create?token=made-up',
    extra: { savedSession: { admission: 'saved' } },
  })
  // Act
  const refusal = await refusalOf(harness)
  await harness.run.stop()
  // Assert
  assert.deepEqual(refusal, {
    code: 'LARAVEL_SERVER_FAILED',
    message: FORCES_HTTPS,
    details: { reason: 'entry-error', sideEffects: 'unknown', status: 302 },
  })
  assert.equal(harness.steps.at(-1), 'php ended')
})

// Value: protects=the cookie of the learner's session in a run that stops in the page's script alone, where no debugger of PHP reads a request: their own entry page fails, quotes it, and the refusal goes to the chat; fails_when=only a request that PHP's debugger read tells the run what to hide; no_claim=a value that the application made out of the cookie
test("an entry page that quotes the cookie of the learner's session is told without it, also with stops in the page alone", async (context) => {
  // Arrange
  const cookie = 'a-session-of-the-learner-in-a-cookie'
  const harness = await laravelRunHarness(context, {
    stops: [{ participant: 'browser' }],
    pageStatus: 500,
    pageCookie: `${cookie}%3D`,
    extra: {
      savedSession: { admission: 'saved' },
      responseBody: `<h1>DecryptException</h1><p>Nobody can read ${cookie}=.</p>`,
    },
  })
  // Act
  const { message } = await refusalOf(harness)
  // Assert
  assert.equal(
    message,
    'The page /orders/create answered 500 with your saved session: DecryptException: Nobody can read [masked]. Open the application as you usually do to see whether it runs, then start again.',
  )
})

// Value: protects=the way on that the learner reads works for their run: a chat that declared a fresh profile drops the declaration, since a setup would change nothing; fails_when=both runs read the same step; no_claim=an application below the opened folder's root, whose step laravelEntryRefusal's own test names
test('a run that declared a fresh profile is told to use the saved session', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    answer: { status: 404 },
    operationOptions: { session: 'fresh' },
  })
  // Act
  const { message } = await refusalOf(harness)
  // Assert
  assert.equal(
    message,
    'The application has no page at /orders/create for a visitor who is not signed in (404). If the page needs a sign-in, remove session: "fresh" from the configuration, so that the run uses the saved session. Otherwise declare the path as its address bar shows it. A route that belongs to a domain of its own (`Route::domain`) has no page at localhost.',
  )
})

// Value: protects=an application that shows every page only after a sign-in tells a run without one so, and one whose entry page leads to another of its own pages runs; fails_when=each redirect is refused, or a sign-in page is taken for the entry page; no_claim=the saved session's age
test('a redirect to a declared sign-in path asks for a sign-in, and one to another page of the application is followed', async (context) => {
  // Arrange
  const toSignIn = await laravelRunHarness(context, {
    answer: { status: 302, location: { isOwn: true, path: '/login' } },
    operationOptions: { signInPaths: ['/login'] },
  })
  const toHome = await laravelRunHarness(context, {
    answer: { status: 302, location: { isOwn: true, path: '/home' } },
    operationOptions: { signInPaths: ['/login'] },
  })
  // Act
  await toSignIn.run.prepare().catch(() => undefined)
  await toHome.run.prepare()
  // Assert
  assert.match(
    [...toSignIn.run.view().failures].join(),
    /^SIGN_IN_REQUIRED\(no-saved-session\): /,
  )
  assert.deepEqual(toSignIn.navigations, [])
  assert.equal(toHome.run.view().status, 'ready')
})

// Value: protects=nothing of the project runs without the part that asks the learner; fails_when=Vite or a browser starts for a run that got no parts; no_claim=a run as the window makes it, which has them
test('a laravel-dev run without its parts starts nothing', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    extra: { laravel: undefined },
  })
  // Act
  const refusal = await refusalOf(harness)
  // Assert
  assert.equal(
    refusal.message,
    "A laravel-dev run cannot start without Laravel's side",
  )
  assert.deepEqual([...harness.viteRequests.started], [])
  assert.deepEqual([...harness.navigations], [])
})
