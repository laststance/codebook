import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'
import { createStateChangingRequestAsker } from '../utils/askToSendStateChangingRequest'
import { assertPlaceholdersDeclared } from '../utils/assertPlaceholdersDeclared'
import { assertSavedDeclarationReads } from '../utils/assertSavedDeclarationReads'
import { CarriedValues, type OutgoingRequest } from '../utils/carriedValues'
import { describeNodeServerConfigurationIssues } from '../utils/describeNodeServerConfigurationIssues'
import { describeServerEventRow } from '../utils/describeNodeServerReplay'
import { expandLearnerSecretForms } from '../utils/expandLearnerSecretForms'
import { maskNodeServerConfiguration } from '../utils/maskNodeServerConfiguration'
import { nodeServerHistoryHeaderFormatOf } from '../utils/nodeServerHistoryHeaderFormat'
import { presentServerHistory } from '../utils/presentServerHistory'

import { createHarness } from './helpers'
import { createConfiguredStudy } from './utils/createConfiguredStudy'
import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './utils/nodeServerHistoryFixture'
import { nodeServerConfigurationOf } from './utils/startFakeNodeServerRun'

const VALUES = [{ name: 'id', request: 1, field: 'id' }]
const ARCHIVE = {
  method: 'POST',
  path: '/items/{{id}}/archive',
  carries: { values: VALUES },
}

/** A declaration of a first POST and of what comes after it. */
function declarationOf(
  additionalRequests: readonly unknown[],
  changes: Record<string, unknown> = {},
) {
  const { book, source } = createConfiguredStudy().configuration
  return {
    version: 1,
    adapter: 'node-server',
    book,
    entry: 'server.js',
    port: 4100,
    request: { method: 'POST', path: '/items' },
    additionalRequests,
    source: { path: 'app.js', hash: source.hash, line: 5, column: 1 },
    inspections: [{ path: 'value', mode: 'value', required: true }],
    ...changes,
  }
}

/** What a chat reads when its second request is refused at the start, or `accepted`. */
function answerTo(second: unknown): string {
  const parsed = nodeServerConfigSchema.safeParse(declarationOf([second]))
  return parsed.success
    ? 'accepted'
    : describeNodeServerConfigurationIssues(parsed.error.issues)
}

/** A PATCH whose JSON body takes the id. */
function patchWith(body: string, changes: Record<string, unknown> = {}) {
  return {
    method: 'PATCH',
    path: '/items',
    contentType: 'application/json',
    body,
    carries: { values: VALUES },
    ...changes,
  }
}

/** The second request as it goes out after the first one answered a body. */
function outgoingAfter(
  answered: string | Buffer,
  second: unknown,
  run: {
    secrets?: readonly string[]
    signInPath?: string
    setCookies?: readonly string[]
    /** The status of the first answer; 200 when left out. */
    status?: number
  } = {},
): OutgoingRequest {
  const declared = nodeServerConfigSchema.parse(
    declarationOf([second], {
      ...(run.signInPath
        ? {
            signIn: {
              path: run.signInPath,
              fields: { email: 'learner@example.test' },
              secretField: 'password',
              secret: 'ask-learner',
            },
          }
        : {}),
    }),
  )
  const values = new CarriedValues(declared)
  values.takeCookies(1, run.setCookies ?? [], '/items')
  values.takeBody(1, Buffer.from(answered), {
    isCut: false,
    status: run.status ?? 200,
  })
  return values.requestFor(2, {
    forms: expandLearnerSecretForms(new Set(run.secrets ?? []), true),
    hideRoots: (text) => text.replaceAll('/Users/ada', '~'),
  })
}

/** Writes the journal of a run with these later requests up to its second one, which took a value, as the service does. */
async function journalOf(
  t: TestContext,
  additionalRequests: readonly unknown[],
  value = '42',
) {
  const configuration = nodeServerConfigSchema.parse(
    declarationOf(additionalRequests),
  )
  const { repository } = await openServerRepository(t)
  const header = {
    ...nodeServerHistoryHeader(SERVER_WORKSPACE_KEY),
    configuration: maskNodeServerConfiguration(configuration),
    declaredRequest: { method: 'POST' as const, path: '/items' },
  }
  const writer = await repository.serverHistories.start(header)
  t.after(() => writer.abandon())
  await writer.appendRequest({
    elapsedMs: 1,
    attempt: 1,
    requestNumber: 1,
    method: 'POST',
    path: '/items',
    bodyBytes: 0,
  })
  await writer.appendRequestSent({ elapsedMs: 2, attempt: 1 })
  const second = writer
    .appendRequest({
      elapsedMs: 3,
      attempt: 2,
      requestNumber: 2,
      method: 'POST',
      path: '/items/42/archive',
      bodyBytes: 0,
      carriedValues: [{ request: 1, field: 'id', value }],
    })
    .then(
      () => 'accepted',
      (error: Error) => error.message,
    )
  return { second: await second, header, writer, repository }
}

// protects=the three places a value may go to; fails_when=one of them is refused at the start; no_claim=what the server makes of it
test('a later request may take an id into a segment of its path, into its query and into its JSON body', () => {
  // Arrange and Act
  const answers = [
    answerTo(ARCHIVE),
    answerTo({
      ...ARCHIVE,
      method: 'GET',
      path: '/items?parent={{id}}&page=2',
    }),
    answerTo(patchWith('{"item":{"id":"{{id}}"},"tags":["{{id}}","new"]}')),
    answerTo({
      ...ARCHIVE,
      carries: {
        cookies: true,
        values: [{ ...VALUES[0], field: 'items.0.id' }],
      },
    }),
  ]
  // Assert
  assert.deepEqual(answers, ['accepted', 'accepted', 'accepted', 'accepted'])
})

// protects=a run that would send its braces, or half a value: everything that can be judged is judged before the first request changes data; fails_when=a placeholder in a name, beside other text, undeclared, unused, in a header or in a body that is no JSON is accepted, or the answer does not say what to change; no_claim=the value itself
test('a placeholder that stands wrongly, is not declared or is not used is refused at the start with what to change', () => {
  // Arrange and Act
  const answers = {
    besideText: answerTo({ ...ARCHIVE, path: '/items/a-{{id}}' }),
    inAName: answerTo(patchWith('{"{{id}}":1,"id":"{{id}}"}')),
    inAQueryName: answerTo({ ...ARCHIVE, path: '/items/{{id}}?{{id}}=1' }),
    undeclared: answerTo({ ...ARCHIVE, path: '/items/{{id}}/{{other}}' }),
    unused: answerTo({ ...ARCHIVE, path: '/items' }),
    twice: answerTo({
      ...ARCHIVE,
      carries: { values: [...VALUES, ...VALUES] },
    }),
    bareInJson: answerTo(patchWith('{"id":{{id}}}')),
    inPlainText: answerTo(
      patchWith('{{id}}', { contentType: 'text/plain', path: '/items/{{id}}' }),
    ),
    inAHeader: answerTo({
      ...ARCHIVE,
      headers: { 'if-match': '{{id}}' },
    }),
    ofItself: answerTo({
      ...ARCHIVE,
      carries: { values: [{ ...VALUES[0], request: 2 }] },
    }),
    dotSegment: answerTo({ ...ARCHIVE, path: '/items/./{{id}}' }),
    manyPlaces: answerTo(
      patchWith(JSON.stringify(Array.from({ length: 9 }, () => '{{id}}'))),
    ),
  }
  // Assert
  assert.match(
    answers.besideText,
    /additionalRequests\[0\]\.path: expected each \{\{name\}\} alone: as a whole segment of the path/,
  )
  assert.match(
    answers.inAName,
    /additionalRequests\[0\]\.body: expected a placeholder only for a value, never in a name/,
  )
  assert.match(
    answers.inAQueryName,
    /path: expected a placeholder only for a value/,
  )
  assert.match(
    answers.undeclared,
    /path: expected other among the names of carries\.values/,
  )
  assert.match(
    answers.unused,
    /carries\.values\[0\]\.name: expected \{\{id\}\} in the path or in the JSON body/,
  )
  assert.match(answers.twice, /values\[1\]\.name: expected every name once/)
  assert.match(
    answers.bareInJson,
    /body: expected valid JSON with a JSON content type/,
  )
  assert.match(
    answers.inPlainText,
    /body: expected valid JSON with a JSON content type/,
  )
  assert.match(
    answers.inAHeader,
    /headers\.if-match: expected no placeholder in a header/,
  )
  assert.match(
    answers.ofItself,
    /carries\.values\[0\]\.request: expected an earlier request, from 1 to 1/,
  )
  assert.match(answers.dotSegment, /path: expected no "\." segment/)
  assert.match(answers.manyPlaces, /expected at most 8 places/)
})

// protects=a secret never takes the way of a plain value, whatever its own property is called: the names around it and those of the place it goes to are read too; fails_when=a declaration is accepted that takes a session's id, or puts a value where Codebook masks one; no_claim=a secret whose names say nothing (the test of the values)
test('a value from or for a place that is named like a secret is refused at the start, nested names too', () => {
  // Arrange
  const taking = (field: string) =>
    answerTo({ ...ARCHIVE, carries: { values: [{ ...VALUES[0], field }] } })
  // Act
  const refused = {
    token: taking('data.accessToken'),
    sessionId: taking('session.id'),
    inTokens: taking('tokens.0.id'),
    ownName: answerTo({
      ...ARCHIVE,
      path: '/items/{{token}}',
      carries: { values: [{ ...VALUES[0], name: 'token' }] },
    }),
    segment: answerTo({ ...ARCHIVE, path: '/reset/token/{{id}}' }),
    segmentOfWords: answerTo({ ...ARCHIVE, path: '/access-tokens/{{id}}' }),
    segmentKey: answerTo({ ...ARCHIVE, path: '/key/{{id}}/use' }),
    segmentSessionId: answerTo({ ...ARCHIVE, path: '/session-id/{{id}}' }),
    query: answerTo({ ...ARCHIVE, path: '/items?api_key={{id}}' }),
    callback: answerTo({ ...ARCHIVE, path: '/callback?code={{id}}' }),
    property: answerTo(patchWith('{"auth":{"password":["{{id}}"]}}')),
    record: answerTo(patchWith('[{"name":"api_token","value":"{{id}}"}]')),
  }
  // Assert
  for (const [place, answer] of Object.entries(refused))
    assert.match(
      answer,
      /a token goes along with carries\.token, which masks it/,
      place,
    )
})

// protects=an application whose things are called sessions (workouts, chats): their id is as plain as an item's, so a run may create one and change it; fails_when=a path word alone refuses the id, or a property or a parameter called session takes one; no_claim=what the value is, which is judged when it was answered
test('an id may go into a path behind a plain word, also behind sessions, and into no property or parameter of that name', () => {
  // Arrange
  const pathOf = (path: string) => answerTo({ ...ARCHIVE, path })
  // Act
  const accepted = [
    '/sessions/{{id}}',
    '/api/workout-sessions/{{id}}/archive',
    '/tokens/used/{{id}}',
    '/monkey/{{id}}',
  ].map(pathOf)
  const refused = [
    pathOf('/items?session={{id}}'),
    answerTo(patchWith('{"session":{"id":"{{id}}"}}')),
  ]
  // Assert
  assert.deepEqual(accepted, ['accepted', 'accepted', 'accepted', 'accepted'])
  for (const answer of refused)
    assert.match(
      answer,
      /a token goes along with carries\.token, which masks it/,
    )
})

// protects=what the server receives: a number as the number the server answered, also one above 2^53, a text as a text, and every other byte as it was declared; fails_when=an id loses digits, a quote or a `$&` in a value breaks the JSON, a value that looks like a placeholder is filled in again, the rest of the body is written anew, or a body beyond the declared limit goes out; no_claim=the wire itself (the test with a real server)
test('a value goes into the JSON body once and with its own type, and nothing else of the body changes', () => {
  // Arrange
  const values = [
    { name: 'id', request: 1, field: 'id' },
    { name: 'title', request: 1, field: 'title' },
  ]
  const second = patchWith(
    '{ "id": "{{id}}", "parent": 9007199254740995, "title": "{{title}}",\n "note": "a \\"plain\\" one", "id2": "{{id}}" }',
    { carries: { values } },
  )
  // Act
  const { request } = outgoingAfter(
    '{"id":9007199254740993,"title":"a \\"quoted\\" {{id}} $& one"}',
    second,
  )
  const whole = outgoingAfter('{"id":7,"title":"{{id}}"}', second).request.body
  const tooLong = outgoingAfter(
    JSON.stringify({ id: 'x'.repeat(16_384) }),
    patchWith('{"id":"{{id}}"}'),
  )
  // Assert
  assert.equal(
    request.body,
    '{ "id": 9007199254740993, "parent": 9007199254740995, "title": "a \\"quoted\\" {{id}} $& one",\n "note": "a \\"plain\\" one", "id2": 9007199254740993 }',
  )
  assert.equal(
    whole,
    '{ "id": 7, "parent": 9007199254740995, "title": "{{id}}",\n "note": "a \\"plain\\" one", "id2": 7 }',
  )
  assert.match(tooLong.problem ?? '', /expected at most 16384 bytes/)
})

// protects=the route the learner agreed to: no answer can turn the path into another one; fails_when=a value of dots or slashes, one that is too long or one that makes the path the sign-in's goes out, or the reason quotes the value; no_claim=a server that decodes a path twice
test('a value that would lead the path to another route is not sent', () => {
  // Arrange
  const pathWith = (value: string, signInPath?: string, path?: string) =>
    outgoingAfter(
      JSON.stringify({ id: value }),
      { ...ARCHIVE, path: path ?? ARCHIVE.path },
      signInPath ? { signInPath } : {},
    )
  // Act
  const refused = {
    up: pathWith('..'),
    same: pathWith('.'),
    slash: pathWith('7/../../admin'),
    backslash: pathWith('7\\admin'),
    long: pathWith('x'.repeat(2_048)),
    broken: pathWith('\ud800'),
    signIn: pathWith('login', '/api/login', '/api/{{id}}'),
    signInOtherwise: pathWith('LogIn', '/api/login', '/api/{{id}}/'),
  }
  const accepted = {
    text: pathWith('a b&c?d#e%2F').request.path,
    query: pathWith('a/b&c', undefined, '/items?file={{id}}').request.path,
    besideSignIn: pathWith('logout', '/api/login', '/api/{{id}}').request.path,
  }
  // Assert
  for (const [value, { problem, request }] of Object.entries(refused)) {
    assert.match(problem ?? '', /^Request 2 was not sent: /, value)
    assert.match(request.path, /\{\{id\}\}/, value)
  }
  assert.equal(
    refused.up.problem,
    'Request 2 was not sent: with the values of earlier answers in it, it breaks a rule of every request: expected no "." or ".." segment in the path.',
  )
  assert.match(refused.slash.problem ?? '', /%2e, %2f, %5c/)
  assert.equal(refused.slash.problem?.includes('admin'), false)
  assert.match(refused.long.problem ?? '', /at most 2048 characters/)
  assert.match(
    refused.signIn.problem ?? '',
    /expected a request other than the signIn route/,
  )
  assert.deepEqual(accepted, {
    text: '/items/a%20b%26c%3Fd%23e%252F/archive',
    query: '/items?file=a%2Fb%26c',
    besideSignIn: '/api/logout',
  })
})

// protects=the path and the body a learner reads: no answer can name the place its other value stands in as one for a secret; fails_when=`/{{kind}}/{{id}}` goes out and is shown as /token/<value>, or an ordinary word there keeps the request back; no_claim=a word that no list knows as one for a secret
test('a value does not go into a place that another value of the answer names like a secret', () => {
  // Arrange
  const values = [
    { name: 'kind', request: 1, field: 'kind' },
    { name: 'id', request: 1, field: 'id' },
  ]
  const pathWith = (kind: string) =>
    outgoingAfter(JSON.stringify({ kind, id: '42' }), {
      method: 'POST',
      path: '/{{kind}}/{{id}}',
      carries: { values },
    })
  const recordWith = (kind: string) =>
    outgoingAfter(JSON.stringify({ kind, id: '42' }), {
      ...patchWith('{"name":"{{kind}}","value":"{{id}}"}'),
      carries: { values },
    })
  // Act
  const outcomes = {
    path: pathWith('token').problem,
    record: recordWith('api_token').problem,
    ordinaryPath: pathWith('items').request.path,
    ordinaryRecord: recordWith('color').request.body,
  }
  // Assert
  const refusal =
    'Request 2 was not sent: with the values of earlier answers in it, one of them stands in a place named like a secret; a token goes along with carries.token, which masks it.'
  assert.deepEqual(outcomes, {
    path: refusal,
    record: refusal,
    ordinaryPath: '/items/42',
    ordinaryRecord: '{"name":"color","value":"42"}',
  })
})

// Value: protects=the chat whose request takes an answer's word as the name of a record while it wrote the record's value itself: it goes out, as with the name written out; fails_when=a fixed value, or an answer that reads "[masked]", counts as a carried value in a secret place, so the refusal names something that is not there; why_new=the review of 0.2.201; seam=the run's own reading of the answers; no_claim=what the masks hide of such a request where it is shown
test('a request goes out when an answer names a record whose value the chat wrote itself, and when an answer reads [masked]', () => {
  // Arrange
  const carries = {
    values: [
      { name: 'kind', request: 1, field: 'kind' },
      { name: 'id', request: 1, field: 'id' },
    ],
  }
  const bodyAfter = (kind: string, body: string) =>
    outgoingAfter(JSON.stringify({ kind, id: 42 }), {
      ...patchWith(body),
      carries,
    })

  // Act
  const ownValue = bodyAfter(
    'password',
    '{"name":"{{kind}}","value":"dark","id":"{{id}}"}',
  )
  const maskWord = bodyAfter('[masked]', '{"note":"{{kind}}","id":"{{id}}"}')
  const carriedNumber = bodyAfter(
    'password',
    '{"key":"{{kind}}","value":"{{id}}"}',
  )

  // Assert
  assert.equal(ownValue.problem, undefined)
  assert.equal(
    ownValue.request.body,
    '{"name":"password","value":"dark","id":42}',
  )
  assert.equal(maskWord.problem, undefined)
  assert.equal(maskWord.request.body, '{"note":"[masked]","id":42}')
  assert.match(
    carriedNumber.problem ?? '',
    /one of them stands in a place named like a secret/,
  )
})

// protects=the credential under the harmless name `id`: its shape, or a value the run hides in any form it may be written in, keeps it from the path; fails_when=it goes out, or an ordinary id is refused because its digits stand somewhere in a token; no_claim=a random secret nothing names, which looks like a random id
test('a credential under a harmless name is not sent, and an ordinary id is, although its digits stand in a token', () => {
  // Arrange
  const token = ['k3J9xQ2mV8aZ', '42', 'pL/+7=='].join('')
  const shapes = {
    webToken: `eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(12)}`,
    providerKey: `ghp_${'x'.repeat(24)}`,
    authorization: `Basic ${Buffer.from('learner:example').toString('base64')}`,
    cookieHeader: 'sid=abc123; theme=dark',
    callback: '/cb?code=abc123',
  }
  const forms = {
    itself: token,
    percentEncoded: encodeURIComponent(token),
    inCapitals: token.toUpperCase(),
    part: token.slice(2, 12),
    inOtherText: `id-${token}`,
  }
  const answerFor = (id: unknown) =>
    outgoingAfter(JSON.stringify({ id }), ARCHIVE, { secrets: [token] })
  // Act
  const refused = Object.entries({ ...shapes, ...forms }).map(
    ([name, value]) => [name, answerFor(value).problem] as const,
  )
  const record = outgoingAfter(
    '{"entry":{"name":"api_token","value":"plain"}}',
    {
      ...ARCHIVE,
      carries: { values: [{ ...VALUES[0], field: 'entry.value' }] },
    },
  )
  const ordinary = [42, '42', '0198c1f0-7a4e-7cc2-9d1a-3f1f5b9a2c11'].map(
    (id) => answerFor(id).request.path,
  )
  // Assert
  for (const [name, problem] of [...refused, ['record', record.problem]])
    assert.match(
      problem ?? '',
      /^Request 2 was not sent: it carries the .* of request 1's answer, and that value is a secret or looks like one/,
      name,
    )
  assert.deepEqual(ordinary, [
    '/items/42/archive',
    '/items/42/archive',
    '/items/0198c1f0-7a4e-7cc2-9d1a-3f1f5b9a2c11/archive',
  ])
})

// protects=what is told of an answer that holds no value to take; fails_when=the request goes out with `undefined` or an object in it, or the chat does not read which property is missing; no_claim=an answer that was cut or never ended (the test with a real server)
test('an answer without the value says what it lacks', () => {
  // Arrange
  const problemAfter = (answered: string) =>
    outgoingAfter(answered, ARCHIVE).problem?.split(', and ')[1]
  // Act
  const problems = [
    problemAfter('{"error":"no"}'),
    problemAfter('{"id":null}'),
    problemAfter('{"id":[]}'),
    problemAfter('{"id":{"text":"7"}}'),
    problemAfter('{"id":true}'),
    problemAfter('{"id":""}'),
    problemAfter('<p>7</p>'),
  ]
  // Assert
  assert.deepEqual(problems, [
    'its JSON has no property id.',
    'its id is null.',
    'its id is neither text nor a number.',
    'its id is neither text nor a number.',
    'its id is neither text nor a number.',
    'its id is empty.',
    'its body is not JSON.',
  ])
})

// protects=a cookie that belongs to one thing of the application (`Path=/items/7`): it goes along with a request that reaches that thing by its value; fails_when=the cookies are chosen by the path as it was declared; no_claim=which cookies a server sets
test('the cookies that go along are those of the real path', () => {
  // Arrange
  const setCookies = ['draft=one; Path=/items/7', 'other=two; Path=/items/8']
  const second = { ...ARCHIVE, carries: { cookies: true, values: VALUES } }
  // Act
  const { cookie, request, carried } = outgoingAfter('{"id":7}', second, {
    setCookies,
  })
  // Assert
  assert.equal(request.path, '/items/7/archive')
  assert.equal(cookie, 'draft=one')
  assert.deepEqual(carried, ['cookies'])
})

// protects=the learner's own folders and terminal: the server gets the value whole, the words beside it and the shown path hide a private folder and hold no control character; fails_when=what is shown is what is sent, or a line break in a value begins a line of its own; no_claim=how the terminal draws it
test('what is shown of a value is not what goes over the wire', () => {
  // Arrange
  const second = { ...ARCHIVE, method: 'GET', path: '/files?at={{id}}' }
  const long = `one\n\u001b[31mCodebook ${'x'.repeat(200)}`
  // Act
  const file = outgoingAfter('{"id":"/Users/ada/notes"}', second)
  const text = outgoingAfter(JSON.stringify({ id: long }), second)
  // Assert
  assert.equal(file.request.path, '/files?at=%2FUsers%2Fada%2Fnotes')
  assert.equal(file.shownPath, '/files?at=~%2Fnotes')
  assert.equal(file.carriedValues[0]?.value, '~/notes')
  assert.match(text.carriedValues[0]?.value ?? '', /^one Codebook x+… \[cut\]$/)
  assert.equal(text.carriedValues[0]?.value.length, 128)
})

// protects=the one question before the first request: every place a value will go to stands in it, with the answer it comes from; fails_when=a place is missing, a name of the body begins a line that looks like another request, or a size is told that nobody knows yet; no_claim=how the editor draws the modal
test('the confirmation names every place a value of an earlier answer goes to', async () => {
  // Arrange
  const shown: string[] = []
  const ask = createStateChangingRequestAsker((_message, detail) => {
    shown.push(detail)
    return Promise.resolve('Send')
  })
  const requests: NodeServerRequestDeclaration[] = [
    { method: 'POST', path: '/items' },
    {
      method: 'POST',
      path: '/items/{{itemId}}/archive?by={{itemId}}',
      carries: {
        cookies: true,
        values: [{ name: 'itemId', request: 1, field: 'id' }],
      },
    },
    {
      method: 'PATCH',
      path: '/items',
      contentType: 'application/json',
      body: '{"item":{"id":"{{itemId}}"},"a\\n4. GET /safe":"{{owner}}"}',
      carries: {
        values: [
          { name: 'itemId', request: 1, field: 'id' },
          { name: 'owner', request: 2, field: 'owner.id' },
        ],
      },
    },
  ]
  // Act
  await ask(
    { runId: 'run-1', ...requests[0]!, requests },
    new AbortController().signal,
  )
  // Assert
  assert.equal(shown.length, 1)
  assert.deepEqual(
    shown[0]?.split('\n').filter((line) => /^\d\. /.test(line)),
    [
      '1. POST /items · may change data',
      "2. POST /items/{{itemId}}/archive?by={{itemId}} · may change data · with the cookies of earlier answers · with the id of request 1's answer in the path (items/{{itemId}}) and in the query (by)",
      "3. PATCH /items · may change data · body (application/json) · with the id of request 1's answer in the body (item.id) · with the owner.id of request 2's answer in the body (a 4. GET /safe)",
    ],
  )
})

// protects=replays of both ages: a run with a value is saved in a format an earlier Codebook lists as newer, and one without stays in the format that version reads; fails_when=an earlier Codebook meets a field its strict schema refuses as corrupt; no_claim=the earlier version's own code
test('only a run that takes a value is saved in the new format, and only its journal says which values went along', async (t) => {
  // Arrange and Act
  const withValues = await journalOf(t, [ARCHIVE])
  const without = await journalOf(t, [
    { method: 'POST', path: '/items/42/archive' },
  ])
  const formats = [
    declarationOf([ARCHIVE]),
    declarationOf([ARCHIVE], {
      signIn: {
        path: '/login',
        fields: { email: 'learner@example.test' },
        secretField: 'password',
        secret: 'ask-learner',
      },
    }),
    declarationOf([{ method: 'GET', path: '/', carries: { cookies: true } }]),
  ].map((declaration) =>
    nodeServerHistoryHeaderFormatOf(nodeServerConfigSchema.parse(declaration)),
  )
  // Assert
  assert.equal(withValues.second, 'accepted')
  assert.equal(
    without.second,
    'Node server history holds a fact of API 1.72 without a format 10 header.',
  )
  assert.deepEqual(formats, [10, 11, 8])
})

// protects=the replay of a saved file whose value holds a control that turns the reading direction around: the learner reads what was sent; fails_when=the pane prints the recorded text as it stands; no_claim=a value recorded by this version, which holds none
test('the replay shows a saved value without its control characters', async (t) => {
  // Arrange
  const { header, writer, repository } = await journalOf(
    t,
    [ARCHIVE],
    '4\u202E2',
  )
  await writer.seal({ elapsedMs: 9, reason: 'stopped' })
  // Act
  const { shownModel } = presentServerHistory(
    await repository.serverHistories.read(header.studyId),
    await repository.serverHistories.summarize(header.studyId),
  )
  const second = shownModel.events.find(
    (event) => event.type === 'request' && event.requestNumber === 2,
  )
  // Assert
  assert.ok(second)
  assert.equal(
    describeServerEventRow(second, shownModel).body,
    "POST /items/42/archive\nwith the id of request 1's answer (42)",
  )
})

// protects=a declaration whose saved form still reads as the declaration: secrets masked in it, its placeholders whole; fails_when=the masked body no longer parses by the same rules and the replay cannot be opened, or one that would be cut there is accepted; no_claim=the bounds of a request without values
test('the saved declaration of a request with values keeps its placeholders and reads by the same rules', () => {
  // Arrange
  const body = '{"id":"{{id}}","password":"workout12"}'
  const declared = nodeServerConfigSchema.parse(
    declarationOf([patchWith(body)]),
  )
  const shortSecrets = JSON.stringify({
    id: '{{id}}',
    list: Array.from({ length: 900 }, () => ({ pwd: 'x' })),
  })
  // Act
  const saved = maskNodeServerConfiguration(declared)
  const readAgain = nodeServerConfigSchema.safeParse(saved)
  const tooLongOnceMasked = answerTo(patchWith(shortSecrets))
  // Assert
  assert.equal(
    saved.additionalRequests?.[0]?.body,
    '{"id":"{{id}}","password":"[masked]"}',
  )
  assert.equal(readAgain.success, true)
  assert.match(
    tooLongOnceMasked,
    /body: expected at most 16384 bytes with its secret values masked/,
  )
})

// protects=a chat that writes {{id}} in a path and forgets to say where the value stands: it reads so before the learner is asked, and a replay an earlier Codebook saved with such a path still opens; fails_when=the braces go out as they are, or the schema that also reads saved replays refuses them; no_claim=every other place (the next test)
test('a placeholder in a path without a declared value is refused at the start, and read in a saved declaration', async (t) => {
  // Arrange
  const harness = await createHarness()
  t.after(() => harness.close())
  const undeclared = { method: 'GET', path: '/items/{{id}}' } as const
  // Act
  const start = () =>
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'node-server',
      key: 'undeclared',
      configuration: nodeServerConfigurationOf(harness, undefined, undefined, {
        additionalRequests: [undeclared],
      }),
    })
  const saved = nodeServerConfigSchema.safeParse(declarationOf([undeclared]))
  // Assert
  assert.throws(start, {
    code: 'INVALID_CONFIGURATION',
    message:
      'configuration.additionalRequests[0].path: expected id among the names of carries.values, which says where an earlier answer holds it. See codebook://help/node-server.',
  })
  assert.equal(saved.success, true)
})

/** What a chat reads at the start about a request beside a first one, by the guard of the start alone. */
function guardAnswerTo(second: unknown): string {
  try {
    assertPlaceholdersDeclared(
      nodeServerConfigSchema.parse(declarationOf([second])),
    )
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

// Value: protects=a chat that writes {{itemId}} into a body, a header or beside other text and forgets carries.values: it reads what to declare before the learner is asked; fails_when=the request would go out with its braces after the first one changed data, or an application's own template text is refused; why_new=only a whole segment or query value was refused, while the README promised every place; seam=none
test('a placeholder nobody fills in is refused at the start in every place of a request, and braces inside a longer text of a body or a header are left alone', () => {
  // Arrange
  const post = (body: string, changes: Record<string, unknown> = {}) => ({
    method: 'POST',
    path: '/items',
    contentType: 'application/json',
    body,
    ...changes,
  })
  // Act
  const refused = {
    besideText: guardAnswerTo({ method: 'GET', path: '/items/a-{{itemId}}/b' }),
    query: guardAnswerTo({ method: 'GET', path: '/items?parent={{itemId}}' }),
    placeInAnswer: guardAnswerTo({ method: 'GET', path: '/items/{{item.id}}' }),
    body: guardAnswerTo(post('{"item":{"id":"{{itemId}}"}}')),
    bodyWithCookies: guardAnswerTo(
      post('["{{itemId}}"]', { carries: { cookies: true } }),
    ),
    header: guardAnswerTo({
      method: 'GET',
      path: '/items',
      headers: { 'x-item': '{{itemId}}' },
    }),
  }
  const accepted = [
    guardAnswerTo(post('{"text":"Dear {{name}}, welcome"}')),
    guardAnswerTo(post('{"words":{"{{name}}":"Ada"}}')),
    guardAnswerTo(post('{{name}}', { contentType: 'text/plain' })),
    guardAnswerTo({
      method: 'GET',
      path: '/items?q={{',
      headers: { 'x-note': 'for {{name}}' },
    }),
  ]
  // Assert
  assert.deepEqual(refused, {
    besideText:
      'configuration.additionalRequests[0].path: expected itemId among the names of carries.values, which says where an earlier answer holds it, and {{itemId}} alone, as a whole segment of the path or a whole query value. See codebook://help/node-server.',
    query:
      'configuration.additionalRequests[0].path: expected itemId among the names of carries.values, which says where an earlier answer holds it. See codebook://help/node-server.',
    placeInAnswer:
      'configuration.additionalRequests[0].path: expected a name of carries.values between the braces, such as {{itemId}}; item.id belongs in its field. See codebook://help/node-server.',
    body: 'configuration.additionalRequests[0].body: expected itemId among the names of carries.values, which says where an earlier answer holds it: a text of the JSON body that is {{itemId}} and nothing else stands for a value. See codebook://help/node-server.',
    bodyWithCookies:
      'configuration.additionalRequests[0].body: expected itemId among the names of carries.values, which says where an earlier answer holds it: a text of the JSON body that is {{itemId}} and nothing else stands for a value. See codebook://help/node-server.',
    header:
      'configuration.additionalRequests[0].headers.x-item: expected no placeholder in a header. See codebook://help/node-server.',
  })
  assert.deepEqual(accepted, ['accepted', 'accepted', 'accepted', 'accepted'])
})

// Value: protects=the replay of a run that takes a value: a declaration that cannot be read again once its secrets are hidden is refused before the server starts, with what to write in another way; fails_when=the run goes on without a history and the chat reads the validator's own JSON, or a run without values is refused by the same rule; why_new=the start checked only that hiding makes nothing too long; seam=the service's start
test('a declaration whose placeholder would be lost in the saved copy is refused at the start, for a run that takes a value alone', async (t) => {
  // Arrange
  const harness = await createHarness()
  t.after(() => harness.close())
  const start = (second: NodeServerRequestDeclaration) => (): unknown =>
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'node-server',
      key: 'unread',
      configuration: nodeServerConfigurationOf(
        harness,
        {
          method: 'POST',
          path: '/register',
          contentType: 'application/json',
          body: '{"password":"workout12"}',
        },
        undefined,
        { additionalRequests: [second] },
      ),
    })
  const patch = { method: 'PATCH', path: '/items' } as const
  const JSON_TYPE = { contentType: 'application/json' } as const
  // Act
  const starts = {
    equalNames: start({
      ...patch,
      ...JSON_TYPE,
      body: '{"id":"{{id}}","id":"a"}',
      carries: { values: VALUES },
    }),
    unreadableQueryName: start({
      ...patch,
      path: '/items?100%={{id}}',
      carries: { values: VALUES },
    }),
    passwordInTheName: start({
      ...patch,
      path: '/items/{{workout12}}',
      carries: { values: [{ ...VALUES[0]!, name: 'workout12' }] },
    }),
    passwordInTheFieldOfTheToken: start({
      ...patch,
      carries: { token: { request: 1, field: 'workout12.token' } },
    }),
  }
  const withoutValues = (): void =>
    assertSavedDeclarationReads(
      nodeServerConfigSchema.parse(
        declarationOf([
          { ...patch, ...JSON_TYPE, body: '{"id":"a","id":"b"}' },
        ]),
      ),
    )
  // Assert
  for (const [reason, startRun] of Object.entries(starts))
    assert.throws(
      startRun,
      {
        code: 'INVALID_CONFIGURATION',
        message:
          /^configuration\.additionalRequests\[0\]: expected a request that still reads once its saved copy hides every secret, or the run would have no replay: .* See codebook:\/\/help\/node-server\.$/,
      },
      reason,
    )
  assert.doesNotThrow(withoutValues)
})

// Value: protects=the learner's session: a value that repeats a cookie of an answer goes into no path, also when no request of the run sends cookies, and the chat reads the way a cookie does take; fails_when=the id of POST /sessions is the session of its own Set-Cookie header and stands in the path, the terminal and the replay, or a cart's number is refused with the advice to send it as a token; why_new=a run without carries.cookies never looked at the cookies; seam=none
test('a value that repeats a cookie of an answer is not sent, whether or not the run sends cookies, and the reason names carries.cookies', () => {
  // Arrange
  const session = ['k3J9xQ2m', 'V8aZ77pLq0'].join('')
  const problemWith = (
    id: string | number,
    cookie: string,
    carries: Record<string, unknown> = {},
  ) =>
    outgoingAfter(
      JSON.stringify({ id }),
      { ...ARCHIVE, carries: { values: VALUES, ...carries } },
      { setCookies: [cookie] },
    ).problem
  // Act
  const refused = [
    problemWith(session, `sid=${session}; HttpOnly; Path=/`),
    problemWith(session, `sid=s%3A${session}.c2lnbmF0dXJl; Path=/`),
    problemWith(90417253, 'cart=90417253; Path=/'),
    problemWith(90417253, 'cart=90417253; Path=/', { cookies: true }),
  ]
  const ordinary = problemWith(42, `sid=${session}; Path=/`)
  // Assert
  for (const problem of refused)
    assert.equal(
      problem,
      "Request 2 was not sent: it carries the id of request 1's answer, and that value is also a cookie the server set, which Codebook never shows, so it cannot stand in a path or in a body: carries.cookies sends it as the cookie it is.",
    )
  assert.equal(ordinary, undefined)
})

// Value: protects=the thing a later request changes is one the first request made: an answer that failed names something else (the thing that was there before, the number of the error); fails_when=DELETE goes to the id of a 409 or of a 500, the reason does not name the status, or an answer below 400 gives no value; why_new=the status was not looked at; seam=none
test('a value is taken only from an answer below 400, and the reason names the status', () => {
  // Arrange
  const after = (status: number) =>
    outgoingAfter('{"id":3}', ARCHIVE, { status })
  // Act
  const problems = [400, 409, 500].map((status) => after(status).problem)
  const paths = [200, 201, 302].map((status) => after(status).request.path)
  // Assert
  assert.deepEqual(problems, [
    "Request 2 was not sent: it carries the id of request 1's answer, and that request was answered with HTTP 400: a value is taken only from an answer below 400.",
    "Request 2 was not sent: it carries the id of request 1's answer, and that request was answered with HTTP 409: a value is taken only from an answer below 400.",
    "Request 2 was not sent: it carries the id of request 1's answer, and that request was answered with HTTP 500: a value is taken only from an answer below 400.",
  ])
  assert.deepEqual(paths, [
    '/items/3/archive',
    '/items/3/archive',
    '/items/3/archive',
  ])
})

// Value: protects=the request goes to the thing the server named: an answer in another encoding gives no value; fails_when=the id caf\u00e9 in Latin-1 goes out with a replacement character and the replay shows that as the answer's id, or a byte order mark before valid JSON hides the value; why_new=each invalid byte was read as U+FFFD and sent; seam=none
test('a value of an answer that is not valid UTF-8 is not sent, and a byte order mark is no reason', () => {
  // Arrange
  const latin1 = Buffer.from('{"id":"caf\u00e9"}', 'latin1')
  // Act
  const { problem } = outgoingAfter(latin1, ARCHIVE)
  const accented = outgoingAfter('{"id":"caf\u00e9"}', ARCHIVE).request.path
  const marked = outgoingAfter('\uFEFF{"id":7}', ARCHIVE).request.path
  // Assert
  assert.equal(
    problem,
    "Request 2 was not sent: it carries the id of request 1's answer, and its body is not valid UTF-8.",
  )
  assert.equal(accented, '/items/caf%C3%A9/archive')
  assert.equal(marked, '/items/7/archive')
})

// Value: protects=what the learner reads of a value: a control character that is taken out for the terminal puts no credential and no private folder together; fails_when=the key ghp_ with a bell inside stands whole in the terminal, or the home folder with one inside can be read in the value or in the shown path; why_new=the raw text was judged and the stripped one was shown; seam=none
test('a control character inside a credential or a private folder does not bring it onto the screen', () => {
  // Arrange
  const second = { ...ARCHIVE, method: 'GET', path: '/files?at={{id}}' }
  const known = ['k3J9xQ2m', 'V8aZ'].join('')
  const answerFor = (id: string) =>
    outgoingAfter(JSON.stringify({ id }), second, { secrets: [known] })
  // Act
  const refused = [
    answerFor(`ghp_\u0007${'x'.repeat(24)}`),
    answerFor(`k3J9\u0007${known.slice(4)}`),
  ]
  const folder = answerFor('/Users/\u0007ada/notes')
  // Assert
  for (const { problem } of refused)
    assert.match(problem ?? '', /that value is a secret or looks like one/)
  assert.equal(folder.carriedValues[0]?.value, '~/notes')
  assert.equal(folder.shownPath, '/files?at=~%2Fnotes')
  assert.equal(folder.request.path, '/files?at=%2FUsers%2F%07ada%2Fnotes')
})

// Value: protects=the learner agrees to every place: two places of one name are told as two, and a place at the end of a path the dialog cuts is named by the segment before it; fails_when=one of two list items or of two segments is missing from the question, or a long path hides where the id goes; why_new=equal words were joined into one and a path place was named by the placeholder alone; seam=the dialog's text
test('the confirmation says how many places have one name and where in a long path the value goes', async () => {
  // Arrange
  const shown: string[] = []
  const ask = createStateChangingRequestAsker((_message, detail) => {
    shown.push(detail)
    return Promise.resolve('Send')
  })
  const requests: NodeServerRequestDeclaration[] = [
    { method: 'POST', path: '/items' },
    {
      method: 'PATCH',
      path: '/items',
      contentType: 'application/json',
      body: '{"items":[{"id":"{{id}}"},{"id":"{{id}}"}],"keep":"{{id}}"}',
      carries: { values: VALUES },
    },
    {
      method: 'POST',
      path: '/items',
      contentType: 'application/json',
      body: '["{{id}}","{{id}}"]',
      carries: { values: VALUES },
    },
    {
      method: 'DELETE',
      path: `/tenants/${'t'.repeat(170)}/users/{{id}}/users/{{id}}`,
      carries: { values: VALUES },
    },
    { method: 'GET', path: '/{{id}}', carries: { values: VALUES } },
  ]
  // Act
  await ask(
    { runId: 'run-1', ...requests[0]!, requests },
    new AbortController().signal,
  )
  const places = shown[0]
    ?.split('\n')
    .filter((line) => /^[2-5]\. /.test(line))
    .map((line) => line.split(" · with the id of request 1's answer ")[1])
  // Assert
  assert.deepEqual(places, [
    'in the body (items.id, 2 places) and in the body (keep)',
    'in the body (2 places)',
    'in the path (users/{{id}}, 2 places)',
    'in the path (/{{id}})',
  ])
})
