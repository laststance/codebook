import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { NodeServerRuntime, NodeServerView } from '../runtime'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import {
  describeServerAnswers,
  describeServerReplayRow,
} from '../utils/describeNodeServerReplay'
import { presentServerHistory } from '../utils/presentServerHistory'

import { untilView } from './utils/realNodeServerDependencies'
import { viewAt } from './utils/serverReplayModelOf'
import { severalRequestsRun } from './utils/severalRequestsRun'
import { takeNextStep } from './utils/takeNextStep'

/** How long one real-process test may run, its server's start and the stop included. */
const PROCESS_TEST_TIMEOUT_MS = 60_000

const WHO = { method: 'GET', path: '/who' } as const
const CREDENTIALS = {
  contentType: 'application/json',
  body: '{"email":"learner@example.test","password":"learner-password"}',
} as const
const SIGN_IN = {
  path: '/login',
  fields: { email: 'learner@example.test' },
  secretField: 'password',
  secret: 'ask-learner',
} as const

/** Starts the fixture whose answers hold values, prepared, with every value the run registers. */
async function carriedRun(
  t: TestContext,
  options: Omit<Parameters<typeof severalRequestsRun>[1], 'server'>,
) {
  const registered: string[] = []
  const started = await severalRequestsRun(t, {
    ...options,
    server: 'carriedValuesServer',
    // The service registers asynchronously, behind the writes under way.
    registerLearnerSecrets: async (values) => registered.push(...values),
  })
  await started.run.prepare()
  /** Every value the server made, in order. */
  const issued = async (): Promise<string[]> =>
    JSON.parse(
      await readFile(join(started.workspace, 'issued.json'), 'utf8'),
    ) as string[]
  return { ...started, registered, issued }
}

/** What a run gives once it was stopped and its history read again. */
type SavedRun = Awaited<
  ReturnType<Awaited<ReturnType<typeof carriedRun>>['sealAndRead']>
>

/** Continues each pause of a request until it reads its answer. */
async function throughStops(run: NodeServerRuntime): Promise<NodeServerView> {
  for (;;) {
    const view = await untilView(run, ({ state }) =>
      ['paused', 'responded', 'request-failed'].includes(state),
    )
    if (!view.pause) return view
    await run.continue(view.pause)
    await untilView(run, ({ state }) => state !== 'paused')
  }
}

/** Reads the JSON a request was answered with. */
function bodyOf(view: NodeServerView): {
  brought: string[]
  isSignedIn: boolean
} {
  return JSON.parse(view.response?.body ?? 'null') as {
    brought: string[]
    isSignedIn: boolean
  }
}

/** Reads every byte of the saved histories. */
async function savedBytesOf(directory: string): Promise<string> {
  const names = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  })
  const files = names.filter((entry) => entry.isFile())
  const texts = await Promise.all(
    files.map((entry) => readFile(join(entry.parentPath, entry.name), 'utf8')),
  )
  return texts.join('\n')
}

/**
 * Saves an explanation whose figure is a Trace Table, as a chat does: it names stops and facts, never a value.
 * @param input - The store and the history, the stop its one step cites, and the table's columns and rows.
 */
async function explainWithTraceTable(input: {
  serverHistories: SavedRun['serverHistories']
  studyId: string
  cited: { sequence: number; source: { hash: string } }
  columns: { label: string; fact: string }[]
  rows: { stop: number; gaps?: string[] }[]
}): Promise<void> {
  const { serverHistories, studyId, cited, columns, rows } = input
  await serverHistories.saveLearningMaterial(
    studyId,
    0,
    {
      question: 'Where does the value come from?',
      title: 'From the server to the next request',
      summary: 'The server makes it, the next request brings it.',
      participants: [{ id: 'server', label: 'Server' }],
      steps: [
        {
          id: 'made',
          from: 'server',
          to: 'server',
          label: 'Made',
          explanation: 'The server made the value.',
          evidence: 'observed',
          reference: {
            type: 'stop',
            sequence: cited.sequence,
            sourceHash: cited.source.hash,
          },
        },
      ],
    },
    [
      {
        id: 'course',
        kind: 'trace-table',
        title: 'The value',
        point: 'It is made before it is sent.',
        columns,
        rows,
      },
    ],
  )
}

// protects=a question that goes over two requests of one client, such as a cart: the second one arrives with the cookie the first answer set, and the cookie's value stands in no file, output or later stop; fails_when=the cookie does not go along, a request that asks for none gets it, the value is saved from the stop that made it, or the reopened replay does not say that it went along; no_claim=what the chat reads at the stop that makes the value
test(
  'a request carries the cookie an earlier answer set, and the saved replay says so without the value',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, issued, sealAndRead, savedDirectory, registered } =
      await carriedRun(t, {
        request: { method: 'POST', path: '/cart' },
        additionalRequests: [{ ...WHO, carries: { cookies: true } }, WHO],
        stops: [{ at: 'cart' }, { at: 'who' }],
      })

    // Act
    await run.sendRequest('first')
    await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    await run.sendRequest('third')
    const third = await throughStops(run)
    const { history, summary } = await sealAndRead()
    const [cart] = await issued()

    // Assert
    assert.ok(cart)
    assert.deepEqual(bodyOf(second).brought, ['cart=[masked]', '', ''])
    assert.deepEqual(second.request?.carried, ['cookies'])
    assert.deepEqual(bodyOf(third).brought, ['', '', ''])
    assert.equal(third.request?.carried, undefined)
    assert.ok(registered.includes(cart))
    assert.equal(JSON.stringify(events).includes(cart), false)
    assert.equal((await savedBytesOf(savedDirectory)).includes(cart), false)
    assert.equal(summary?.captureComplete, true)
    const { model } = presentServerHistory(history, summary)
    const [cartStop, whoStop] = model.events.filter(
      (event) => event.type === 'stop',
    )
    assert.ok(cartStop && whoStop)
    assert.equal(cartStop.facts['value:cartId'], '[masked]')
    assert.equal(
      viewAt(model, whoStop.sequence).request?.claim,
      'Request sent by Codebook · with the cookies of earlier answers',
    )
    assert.equal(
      viewAt(model, cartStop.sequence).request?.claim,
      'Request sent by Codebook',
    )
  },
)

// protects=the password a chat makes up for an account that the run registers, in a run that carries nothing; fails_when=it can be read in the declaration, a variable, the server's output, the answer or a saved file because it stands there under a name that says nothing; no_claim=a password under 8 characters
test(
  'the password of an account that the run registers is masked by its value, also where the server repeats it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const madeUp = ['orchard', 'Lane', '4471'].join('')
    const { run, events, sealAndRead, savedDirectory, registered } =
      await carriedRun(t, {
        request: {
          method: 'POST',
          path: '/enroll',
          contentType: 'application/json',
          body: JSON.stringify({
            email: 'learner@example.test',
            password: madeUp,
            password_confirmation: madeUp,
          }),
        },
        stops: [{ at: 'enroll' }],
      })

    // Act
    await run.sendRequest('first')
    const answered = await throughStops(run)
    const { history, summary } = await sealAndRead()

    // Assert
    assert.equal(answered.response?.body, '{"welcome":"[masked]"}')
    assert.deepEqual(registered, [madeUp])
    assert.equal(JSON.stringify(events).includes(madeUp), false)
    assert.equal((await savedBytesOf(savedDirectory)).includes(madeUp), false)
    assert.equal(
      history.header.configuration.request.body,
      '{"email":"learner@example.test","password":"[masked]","password_confirmation":"[masked]"}',
    )
    const { model } = presentServerHistory(history, summary)
    const stop = model.events.find((event) => event.type === 'stop')
    assert.equal(stop?.facts['value:repeated'], '[masked]')
    assert.match(
      model.events
        .flatMap((event) =>
          event.type === 'output' && event.channel === 'stdout'
            ? [event.text]
            : [],
        )
        .join(''),
      /^enrolling with \[masked\]\n$/,
    )
  },
)

// protects=an API that signs a client in with a token in its answer: the next request arrives with it, and its value is masked in the very answer that gives it; fails_when=the header is missing or misses its scheme, the answer shows the token, or a file holds it; no_claim=a token in another format than JSON
test(
  'a request carries the token an earlier answer holds, and that answer shows it masked',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const token = { request: 1, field: 'data.accessToken' }
    const { run, events, issued, sealAndRead, savedDirectory } =
      await carriedRun(t, {
        request: { method: 'POST', path: '/token', ...CREDENTIALS },
        additionalRequests: [
          { ...WHO, carries: { token } },
          { ...WHO, carries: { token: { ...token, header: 'X-CSRF-Token' } } },
        ],
        stops: [{ at: 'token' }, { at: 'who' }],
      })

    // Act
    await run.sendRequest('first')
    const first = await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    await run.sendRequest('third')
    const third = await throughStops(run)
    const { history, summary } = await sealAndRead()
    const [made] = await issued()

    // Assert
    assert.ok(made)
    assert.equal(first.response?.body, '{"data":{"accessToken":"[masked]"}}')
    assert.deepEqual(bodyOf(second).brought, ['', 'Bearer [masked]', ''])
    assert.deepEqual(bodyOf(third).brought, ['', '', '[masked]'])
    assert.deepEqual(third.request?.carried, ['token'])
    assert.equal(JSON.stringify(events).includes(made), false)
    assert.equal((await savedBytesOf(savedDirectory)).includes(made), false)
    const { model } = presentServerHistory(history, summary)
    assert.match(
      viewAt(model, model.events.at(-1)?.sequence ?? 0).request?.claim ?? '',
      /with the token of an earlier answer$/,
    )
  },
)

// protects=an early request that fails says what the later one lacks, sends nothing without it, and holds up no other; fails_when=the request goes out without its token, the run ends, or the reason is not the earlier answer; no_claim=what the learner then changes
test(
  'a request whose token was not answered is not sent and says why, and the next one still goes out',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, sealAndRead } = await carriedRun(t, {
      request: {
        method: 'POST',
        path: '/token',
        contentType: 'application/json',
        body: '{"email":"learner@example.test","password":"another"}',
      },
      additionalRequests: [
        {
          ...WHO,
          carries: { token: { request: 1, field: 'data.accessToken' } },
        },
        WHO,
      ],
      stops: [{ at: 'who' }],
    })

    // Act
    await run.sendRequest('first')
    await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    await run.sendRequest('third')
    const third = await throughStops(run)
    const { history, summary } = await sealAndRead()

    // Assert
    assert.equal(second.state, 'request-failed')
    assert.deepEqual(second.requestFailure, {
      code: 'REQUEST_VALUE_MISSING',
      message:
        'Request 2 was not sent: it carries the token of request 1, and its JSON has no property data.accessToken.',
    })
    assert.equal(
      events.filter(({ type }) => type === 'node-server.request').length,
      2,
    )
    assert.equal(third.response?.status, 200)
    assert.deepEqual(
      summary?.requests?.map(({ answer }) => answer),
      ['401', 'REQUEST_VALUE_MISSING', '200'],
    )
    const { model } = presentServerHistory(history, summary)
    const failure = model.events.find(
      (event) => event.type === 'request-failed',
    )
    assert.ok(failure)
    assert.equal(
      viewAt(model, failure.sequence).request?.claim,
      'Request not sent: REQUEST_VALUE_MISSING',
    )
  },
)

// protects=a request never goes out before the value it needs is there; fails_when=the server receives it without its cookie, or nothing says which answer it waits for; no_claim=how long an answer takes
test(
  'a request that carries a cookie waits for the first answer and is refused until then',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, port } = await carriedRun(t, {
      request: { method: 'POST', path: '/cart/late' },
      additionalRequests: [{ ...WHO, carries: { cookies: true } }],
      stops: [{ at: 'who' }],
    })

    // Act
    await run.sendRequest('first')
    const waiting = run.view().nextRequest?.waitsForRequest
    const early = await run
      .sendRequest('second')
      .catch((error: { code: string }) => error.code)
    await takeNextStep(port)
    await throughStops(run)
    const ready = run.view().nextRequest?.waitsForRequest
    await run.sendRequest('second')
    const second = await throughStops(run)

    // Assert
    assert.equal(waiting, 1)
    assert.equal(early, 'RUN_NOT_READY')
    assert.equal(ready, undefined)
    assert.deepEqual(bodyOf(second).brought, ['cart=[masked]', '', ''])
  },
)

// protects=sign in, then create, then list: every request of the run goes out with the session, also with one the first answer rotated; fails_when=the second request is refused or asks for the password again, or goes out with a session that no longer counts; no_claim=the dialog and the password box
test(
  'every request of a run that signs in goes out with the session, as the last answer left it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, issued, sealAndRead, savedDirectory } =
      await carriedRun(t, {
        signIn: SIGN_IN,
        request: WHO,
        additionalRequests: [WHO],
        stops: [{ at: 'who' }],
      })

    // Act
    await run.sendRequest('first', { secret: 'learner-password' })
    const first = await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    const { history, summary } = await sealAndRead()
    const sessions = await issued()

    // Assert
    assert.equal(bodyOf(first).isSignedIn, true)
    assert.equal(bodyOf(second).isSignedIn, true)
    assert.equal(sessions.length, 3)
    const texts = [
      JSON.stringify(events),
      await savedBytesOf(savedDirectory),
    ].join('\n')
    assert.deepEqual(
      sessions.filter((session) => texts.includes(session)),
      [],
    )
    assert.equal(texts.includes('learner-password'), false)
    assert.equal(history.header.formatVersion, 9)
    assert.equal(history.status, 'complete')
    const { model } = presentServerHistory(history, summary)
    assert.deepEqual(
      model.events
        .filter(({ type }) => type !== 'output')
        .map(({ type }) => type),
      ['sign-in', 'request', 'stop', 'response', 'request', 'stop', 'response'],
    )
  },
)

// protects=an API that answers the sign-in with a token: the learner's password is typed in the editor and the requests go out with the token; fails_when=such a sign-in fails for want of a cookie, or a request goes out without the token; no_claim=the password box
test(
  'a sign-in that answers a token signs every request in with it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, issued, sealAndRead, savedDirectory } = await carriedRun(t, {
      signIn: {
        ...SIGN_IN,
        path: '/token',
        token: { field: 'data.accessToken' },
      },
      request: WHO,
      additionalRequests: [WHO],
      stops: [{ at: 'who' }],
    })

    // Act
    await run.sendRequest('first', { secret: 'learner-password' })
    const first = await throughStops(run)
    // Its own reason: the next request would only say that the sign-in failed (seen once in CI, Issue 553).
    assert.equal(first.requestFailure, undefined)
    await run.sendRequest('second')
    const second = await throughStops(run)
    await sealAndRead()
    const [made] = await issued()

    // Assert
    assert.ok(made)
    for (const view of [first, second])
      assert.deepEqual(bodyOf(view).brought, ['', 'Bearer [masked]', ''])
    assert.equal((await savedBytesOf(savedDirectory)).includes(made), false)
  },
)

// protects=a list the learner confirmed with a session never goes out without one; fails_when=a request is sent after the sign-in was refused, or it reads as sent; no_claim=why the server refused
test(
  'a refused sign-in sends no request of the list, and none can be sent after it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, sealAndRead } = await carriedRun(t, {
      signIn: SIGN_IN,
      request: WHO,
      additionalRequests: [WHO],
      stops: [{ at: 'who' }],
    })

    // Act
    await run.sendRequest('first', { secret: 'another-password' })
    const failed = await throughStops(run)
    const later = await run
      .sendRequest('second')
      .catch((error: { code: string }) => error.code)
    const { summary } = await sealAndRead()

    // Assert
    assert.equal(
      failed.requestFailure?.message,
      'The sign-in to /login was refused with HTTP 401, so no request of this run was sent.',
    )
    assert.deepEqual(
      failed.requests?.map(({ state }) => state),
      ['not-sent', 'not-sent'],
    )
    assert.equal(failed.nextRequest, undefined)
    assert.equal(later, 'NODE_SERVER_SIGN_IN_FAILED')
    assert.deepEqual(
      events.filter(({ type }) => type === 'node-server.request'),
      [],
    )
    assert.equal(
      summary?.signInLine,
      'Sign-in failed at /login (NODE_SERVER_SIGN_IN_FAILED)',
    )
  },
)

// protects=a replay of several requests whose sign-in was refused: the learner reads that this is why none of them was sent; fails_when=the row, the status line or the pane says only that they have no response, or the advice is to send them before the stop; no_claim=why the server refused
test(
  'a refused sign-in is named in the row, the status line and the pane of a replay of several requests',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await carriedRun(t, {
      signIn: SIGN_IN,
      request: WHO,
      additionalRequests: [WHO],
      stops: [{ at: 'who' }],
    })
    await run.sendRequest('first', { secret: 'another-password' })
    await throughStops(run)

    // Act
    const { history, summary } = await sealAndRead()

    // Assert
    const unsent =
      'Request 1 (GET /who) was not sent: the sign-in failed with NODE_SERVER_SIGN_IN_FAILED.'
    assert.ok(summary)
    assert.deepEqual(
      [summary.captureMissing[0]?.code, summary.captureMissing[0]?.text],
      ['SERVER_HISTORY_NO_RESPONSE_REQUEST_FAILED', unsent],
    )
    assert.match(
      describeServerReplayRow(summary),
      /GET \/who → not sent · GET \/who → not sent · Sign-in failed at \/login \(NODE_SERVER_SIGN_IN_FAILED\)/,
    )
    const { model, noResponseReason, requestReasons } = presentServerHistory(
      history,
      summary,
    )
    assert.equal(
      describeServerAnswers(model),
      'Sign-in failed: NODE_SERVER_SIGN_IN_FAILED, so no request was sent',
    )
    const signIn = model.events.find(({ type }) => type === 'sign-in')
    assert.ok(signIn)
    assert.equal(
      viewAt(model, signIn.sequence, noResponseReason, requestReasons).response
        ?.state,
      unsent,
    )
  },
)

// protects=an answer that holds several tokens: each one a request names is hidden from the answer on, also one whose request is never sent; fails_when=only the first named one is masked, so the others stand in the answer, an event or the saved replay; no_claim=which header each goes in (nodeServerSeveralRequestsRun.test.ts)
test(
  'every token of one answer that a request names is masked, also when that request is never sent',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, issued, sealAndRead, savedDirectory } =
      await carriedRun(t, {
        request: { method: 'GET', path: '/tokens' },
        additionalRequests: [
          {
            ...WHO,
            carries: {
              token: { request: 1, field: 'csrfToken', header: 'x-csrf-token' },
            },
          },
          { ...WHO, carries: { token: { request: 1, field: 'accessToken' } } },
          {
            ...WHO,
            carries: { token: { request: 1, field: 'refreshToken' } },
          },
        ],
        stops: [{ at: 'who' }],
      })

    // Act
    await run.sendRequest('first')
    const answered = await throughStops(run)
    await run.sendRequest('second')
    await throughStops(run)
    await run.sendRequest('third')
    const third = await throughStops(run)
    await sealAndRead()
    const saved = await savedBytesOf(savedDirectory)

    // Assert
    assert.equal(
      answered.response?.body,
      '{"accessToken":"[masked]","csrfToken":"[masked]","refreshToken":"[masked]"}',
    )
    assert.deepEqual(bodyOf(third).brought, ['', 'Bearer [masked]', ''])
    const values = await issued()
    assert.equal(values.length, 3)
    assert.deepEqual(
      values.filter(
        (value) =>
          saved.includes(value) || JSON.stringify(events).includes(value),
      ),
      [],
    )
  },
)

// protects=a cart or a guest that is named by eight digits or ten letters: the value a request carries is hidden in all the run shows and saves; fails_when=it stands in an answer, an event or the saved replay, or it hides Codebook's own words in another run; no_claim=a value under eight characters, and one that stands in the declaration itself
test(
  'a short carried cookie of digits or letters alone is masked in what the run shows and saves',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, registered, issued, sealAndRead, savedDirectory } =
      await carriedRun(t, {
        request: { method: 'POST', path: '/cart/short' },
        additionalRequests: [{ ...WHO, carries: { cookies: true } }],
        stops: [{ at: 'who' }],
      })

    // Act
    await run.sendRequest('first')
    const made = await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    await sealAndRead()
    const saved = await savedBytesOf(savedDirectory)

    // Assert
    assert.equal(made.response?.body, '{"cart":"[masked]","guest":"[masked]"}')
    assert.equal(
      bodyOf(second).brought[0],
      'cart=[masked]; guest=[masked]; last=who',
    )
    const values = await issued()
    assert.equal(values.length, 2)
    assert.deepEqual(
      values.filter(
        (value) =>
          saved.includes(value) || JSON.stringify(events).includes(value),
      ),
      [],
    )
    // The mask of the whole window holds none of them: it would hide words elsewhere.
    assert.deepEqual(registered, [])
  },
)

// protects=a form that sends the browser on to the cart it just made: the address holds the cookie's own value; fails_when=the run, an event or the saved replay shows it; no_claim=a redirect to another origin, whose address is never shown
test(
  'a redirect to an address that holds a carried cookie shows and saves it masked',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, issued, sealAndRead, savedDirectory } =
      await carriedRun(t, {
        request: { method: 'POST', path: '/cart/form' },
        additionalRequests: [{ ...WHO, carries: { cookies: true } }],
        stops: [{ at: 'who' }],
      })

    // Act
    await run.sendRequest('first')
    const first = await throughStops(run)
    await sealAndRead()
    const [cart] = await issued()

    // Assert
    assert.ok(cart)
    assert.equal(first.response?.status, 303)
    assert.equal(first.response?.location, '/cart/[masked]')
    assert.equal(JSON.stringify(events).includes(cart), false)
    assert.equal((await savedBytesOf(savedDirectory)).includes(cart), false)
  },
)

// protects=register, sign in, read: the account's token stands in a variable two requests before anybody can know that it is one; fails_when=the first stop or the output of the first request is saved with it, or a figure of the replay draws it; no_claim=what the learner and the chat read live at that stop
test(
  'a value that a later answer turns out to give is hidden at every stop before it, also in a figure',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, issued, sealAndRead, savedDirectory } = await carriedRun(t, {
      request: { method: 'POST', path: '/register' },
      additionalRequests: [
        { method: 'POST', path: '/account' },
        {
          ...WHO,
          carries: { token: { request: 2, field: 'data.accessToken' } },
        },
      ],
      stops: [{ at: 'register' }, { at: 'who' }],
    })
    for (const key of ['first', 'second', 'third']) {
      await run.sendRequest(key)
      await throughStops(run)
    }
    const { history, serverHistories, studyId } = await sealAndRead()
    const [registered, asked] = history.entries.filter(
      (entry) => entry.type === 'stop',
    )
    assert.ok(registered && asked)

    // Act
    await explainWithTraceTable({
      serverHistories,
      studyId,
      cited: registered,
      columns: [
        { label: 'Made', fact: 'made' },
        { label: 'Brought', fact: 'brought' },
      ],
      rows: [
        { stop: registered.sequence, gaps: ['brought'] },
        { stop: asked.sequence, gaps: ['made'] },
      ],
    })
    const figures = await serverHistories.readFigures(studyId, 1)
    const [account] = await issued()

    // Assert
    assert.ok(account)
    assert.equal(registered.facts['value:made'], '[masked]')
    assert.equal((await savedBytesOf(savedDirectory)).includes(account), false)
    assert.equal(figures?.[0]?.kind, 'trace-table')
    assert.match(JSON.stringify(figures), /\[masked\]/)
    assert.equal(JSON.stringify(figures).includes(account), false)
  },
)

// protects=the last request of a run that signs in renews the session: no request comes after it, and its stop holds the new session before the answer names it; fails_when=that stop, or a figure drawn from it, shows the session; no_claim=a run without a sign-in, whose last answer teaches nothing
test(
  'a session that the last request renews is hidden at its own stop and in a figure',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, issued, sealAndRead, savedDirectory } = await carriedRun(t, {
      signIn: SIGN_IN,
      request: { method: 'POST', path: '/renew' },
      additionalRequests: [{ method: 'POST', path: '/renew' }],
      stops: [{ at: 'renew' }],
    })
    await run.sendRequest('first', { secret: 'learner-password' })
    await throughStops(run)
    await run.sendRequest('second')
    await throughStops(run)
    const { history, serverHistories, studyId } = await sealAndRead()
    const [first, last] = history.entries.filter(
      (entry) => entry.type === 'stop',
    )
    assert.ok(first && last)

    // Act
    await explainWithTraceTable({
      serverHistories,
      studyId,
      cited: last,
      columns: [{ label: 'Session', fact: 'made' }],
      rows: [{ stop: first.sequence }, { stop: last.sequence }],
    })
    const figures = await serverHistories.readFigures(studyId, 1)

    // Assert
    const sessions = await issued()
    assert.equal(sessions.length, 3)
    assert.equal(first.facts['value:made'], '[masked]')
    assert.equal(last.facts['value:made'], '[masked]')
    const texts = [
      JSON.stringify(figures),
      await savedBytesOf(savedDirectory),
    ].join('\n')
    assert.match(texts, /\[masked\]/)
    assert.deepEqual(
      sessions.filter((made) => texts.includes(made)),
      [],
    )
  },
)

// protects=a learner who stops a run after its first request, while a later one could still have given a value to mask; fails_when=the replay is empty because its records still waited for that answer; no_claim=a value that nobody could know by then
test(
  'a run that is stopped before all its requests went out saves what it recorded',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, sealAndRead } = await carriedRun(t, {
      request: { method: 'POST', path: '/register' },
      additionalRequests: [
        { method: 'POST', path: '/account' },
        {
          ...WHO,
          carries: { token: { request: 2, field: 'data.accessToken' } },
        },
      ],
      stops: [{ at: 'register' }],
    })
    await run.sendRequest('first')
    await throughStops(run)

    // Act
    const { history } = await sealAndRead()

    // Assert
    assert.deepEqual(
      history.entries
        .map(({ type }) => type)
        .filter((type) => ['request', 'stop', 'response'].includes(type)),
      ['request', 'stop', 'response'],
    )
  },
)

/** What a learner steps through between the start and the end of a saved run: output with its channel and text, joined where one text was saved in two entries; the runtime's own lines about its debugger are left out. */
function savedMoments(
  history: SavedRun['history'],
): { what: string; elapsedMs: number }[] {
  const moments: { what: string; elapsedMs: number }[] = []
  for (const entry of history.entries) {
    if (['start', 'source', 'end'].includes(entry.type)) continue
    const { elapsedMs } = entry
    if (entry.type !== 'output') {
      moments.push({ what: entry.type, elapsedMs })
      continue
    }
    if (/^(?:Debugger |For help)/.test(entry.text)) continue
    const what = `${entry.channel}: ${entry.text}`
    const last = moments.at(-1)
    if (
      last?.elapsedMs === elapsedMs &&
      last.what.startsWith(`${entry.channel}: `)
    )
      last.what += entry.text
    else moments.push({ what, elapsedMs })
  }
  return moments
}

// protects=the cause before its effect: an error a server logs before it answers 500 stands before that answer in the replay, in the server's own order across stdout, stderr and the stop, although the run holds the output until the answer names a value to mask; fails_when=one channel is saved behind the other, a line takes the time of the answer, or the id that leaves in two writes shows a part of itself or moves the line between them; no_claim=two lines printed on both channels within one moment, which two pipes cannot order
test(
  'the output of a request whose answer names a secret is saved in the order and at the time the server printed it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, port, events, issued, sealAndRead, savedDirectory } =
      await carriedRun(t, {
        request: { method: 'POST', path: '/cart/steps' },
        additionalRequests: [{ ...WHO, carries: { cookies: true } }],
        stops: [{ at: 'steps' }],
      })
    /** Between which times each step was taken; the server prints one line in each. */
    const steps: { from: number; to: number }[] = []
    const step = async (): Promise<void> => {
      const from = run.elapsedSinceLaunchMs()
      await takeNextStep(port)
      steps.push({ from, to: run.elapsedSinceLaunchMs() })
    }

    // Act
    await run.sendRequest('first')
    await step()
    await step()
    // The third line is printed behind the stop.
    const third = step()
    const { pause } = await untilView(run, ({ state }) => state === 'paused')
    assert.ok(pause)
    await run.continue(pause)
    await third
    await step()
    await step()
    await step()
    // This step is the answer, which names the value.
    await takeNextStep(port)
    await untilView(run, ({ state }) => state === 'responded')
    await step()
    await waitUntil(
      () => JSON.stringify(events).includes('6 closes the price'),
      'the line behind the answer',
    )
    const { history } = await sealAndRead()

    // Assert
    const moments = savedMoments(history)
    assert.deepEqual(
      moments.map(({ what }) => what),
      [
        'request',
        'request-sent',
        'stdout: 1 reads the price\n',
        'stderr: 2 the price is old\n',
        'stop',
        'stdout: 3 opens [masked]',
        'stderr: 4 the stock is low\n',
        'stdout:  for the guest\n',
        'stderr: 5 cannot save the price\n',
        'response-started',
        'response',
        'stdout: 6 closes the price\n',
      ],
    )
    const lines = moments.filter(({ what }) => what.startsWith('std'))
    assert.equal(lines.length, steps.length)
    for (const [index, { what, elapsedMs }] of lines.entries()) {
      const { from = NaN, to = NaN } = steps[index] ?? {}
      assert.ok(from <= elapsedMs && elapsedMs <= to, what)
    }
    const [cartId] = await issued()
    assert.ok(cartId)
    const saved = await savedBytesOf(savedDirectory)
    assert.equal(saved.includes(cartId.slice(0, 9)), false)
    assert.equal(saved.includes(cartId.slice(9)), false)
  },
)
