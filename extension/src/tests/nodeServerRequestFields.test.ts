import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import { describeNodeServerConfigurationIssues } from '../utils/describeNodeServerConfigurationIssues'
import { maskNodeServerConfiguration } from '../utils/maskNodeServerConfiguration'
import { nodeServerHistoryHeaderFormatOf } from '../utils/nodeServerHistoryHeaderFormat'

import { createConfiguredStudy } from './utils/createConfiguredStudy'

/** A declaration of one plain GET, the base every test changes in one place. */
function declarationWith(changes: Record<string, unknown> = {}) {
  const browser = createConfiguredStudy().configuration
  return {
    version: 1,
    adapter: 'node-server',
    book: browser.book,
    entry: 'server.js',
    port: 4100,
    request: { method: 'GET', path: '/' },
    source: { path: 'app.js', hash: browser.source.hash, line: 5, column: 1 },
    inspections: [{ path: 'value', mode: 'value', required: true }],
    ...changes,
  }
}

/** The words a chat reads for a refused declaration, or `accepted`. */
function answerTo(changes: Record<string, unknown>): string {
  const parsed = nodeServerConfigSchema.safeParse(declarationWith(changes))
  return parsed.success
    ? 'accepted'
    : describeNodeServerConfigurationIssues(parsed.error.issues)
}

/** The answer to one declared header. */
function answerToHeader(name: string, value = 'x'): string {
  return answerTo({
    request: { method: 'GET', path: '/', headers: { [name]: value } },
  })
}

// protects=the plain headers questions turn on, in any case; fails_when=one a question needs is refused; no_claim=that a server reads it
test('a request may declare the plain headers a question about a server turns on', () => {
  // Arrange
  const headers = {
    Accept: 'application/json',
    'Accept-Language': 'xx, yy;q=0.5',
    'If-None-Match': 'W/"abc"',
    Origin: 'https://other.example',
    Range: 'bytes=0-99',
    'User-Agent': 'Googlebot/2.1',
    'Idempotency-Key': 'order-1',
    'Last-Event-ID': '7',
    'X-Forwarded-For': '203.0.113.7',
    'HX-Request': 'true',
    'Sec-Fetch-Site': 'cross-site',
    Referer: 'https://other.example/page?tab=2',
  }
  // Act
  const answer = answerTo({ request: { method: 'GET', path: '/', headers } })
  // Assert
  assert.equal(answer, 'accepted')
})

// protects=the learner's credentials: none stands in a saved configuration, by its name or by its value's shape, and the chat reads what to do instead; fails_when=a credential is accepted, or the refusal quotes its value; no_claim=a secret written as plain words under a plain name
test('a credential among the headers is refused by name and by shape, with what to do instead', () => {
  // Arrange
  const names = [
    'Authorization',
    'Cookie',
    'X-Api-Key',
    'X-Auth-Token',
    'X-Auth',
    'X-CSRF-Token',
    'Proxy-Authorization',
    // HTTP reads a name in any case, so an odd one names the same header.
    'X-Api-kEY',
    'X-APIKEY',
    'x-accesstoken',
  ]
  const shaped = 'Bearer abcdefgh12345'
  // Act
  const byName = names.map((name) => answerToHeader(name))
  const byShape = answerToHeader('X-Tenant', shaped)
  const inReferer = answerToHeader('Referer', 'https://a.example/?token=abc123')
  // Assert
  for (const [index, answer] of byName.entries())
    assert.match(
      answer,
      /expected no credential: .* signs the client in\..*declare signIn/,
      names[index],
    )
  for (const answer of [byShape, inReferer]) {
    assert.match(answer, /expected no credential: this value has the shape/)
    assert.equal(answer.includes(shaped), false)
    assert.equal(answer.includes('abc123'), false)
  }
})

// protects=the exchange itself: Codebook's own headers, an unreadable value or a doubled name cannot be declared; fails_when=one of them is accepted; no_claim=the wording
test('a header of the connection, an unknown one, a broken value and a doubled name are refused', () => {
  // Arrange and Act
  const answers = [
    answerToHeader('Host'),
    answerToHeader('Accept-Encoding', 'gzip'),
    answerToHeader('X-Codebook-Run'),
    answerToHeader('Via'),
    answerToHeader('X-Tenant', 'a\r\nCookie: b'),
    answerTo({
      request: {
        method: 'GET',
        path: '/',
        headers: { accept: 'a/b', Accept: 'c/d' },
      },
    }),
    answerTo({ request: { method: 'GET', path: '/', headers: {} } }),
  ]
  // Assert
  assert.match(answers[0]!, /Codebook writes host itself/)
  assert.match(answers[1]!, /Codebook writes accept-encoding itself/)
  assert.match(answers[2]!, /Codebook writes x-codebook-run itself/)
  assert.match(answers[3]!, /expected one of accept, accept-language/)
  assert.match(answers[4]!, /printable ASCII/)
  assert.match(answers[5]!, /expected every header once/)
  assert.match(answers[6]!, /expected 1 to 16 headers/)
})

// protects=a body of a type outside the short list can be sent and is saved only where its secret fields can be masked; fails_when=the header is refused, doubles contentType, or a multipart password reaches the saved history; no_claim=a file upload in binary
test('a body may name its content type as a header, and a body whose fields cannot be read is not saved', () => {
  // Arrange
  const request = (contentType: string, body: string) => ({
    method: 'POST',
    path: '/',
    headers: { 'Content-Type': contentType },
    body,
  })
  const saved = (contentType: string, body: string) =>
    maskNodeServerConfiguration(
      nodeServerConfigSchema.parse(
        declarationWith({ request: request(contentType, body) }),
      ),
    ).request.body
  // Act
  const patch = saved('application/merge-patch+json', '{"password":"p1","a":1}')
  const multipart = saved(
    'multipart/form-data; boundary=b',
    '--b\r\nContent-Disposition: form-data; name="password"\r\n\r\np1\r\n--b--',
  )
  const twice = answerTo({
    request: {
      ...request('application/xml', '<a/>'),
      contentType: 'text/plain',
    },
  })
  const never = answerTo({ request: { method: 'POST', path: '/', body: 'a' } })
  // Assert
  assert.equal(patch, '{"password":"[masked]","a":1}')
  assert.equal(multipart, '[masked]')
  assert.match(twice, /expected the content type once/)
  assert.match(never, /expected the body's content type/)
})

// protects=the server's environment: a plain variable is accepted, a secret, a variable that loads code or decides where programs lie, and a PORT that contradicts the declared one are not; fails_when=one is accepted or the plain one refused; no_claim=what the server does with it
test('a run may declare plain variables and none that holds a secret, loads code or moves the server', () => {
  // Arrange and Act
  const answers = {
    plain: answerTo({
      env: { STREAM_LIMIT: '1', NODE_ENV: 'production', PORT: '4100' },
    }),
    secret: answerTo({ env: { SESSION_SECRET: 'x' } }),
    // Built here, because a scan of the repository refuses an address with a user and a password.
    shape: answerTo({
      env: { UPSTREAM: `smtps://${['mailer', 'pw'].join(':')}@smtp.example` },
    }),
    query: answerTo({
      env: { CALLBACK_URL: 'https://example.org/cb?token=example' },
    }),
    page: answerTo({ env: { HOME_URL: 'https://example.org/list?page=2' } }),
    code: answerTo({ env: { NODE_OPTIONS: '--inspect' } }),
    path: answerTo({ env: { PATH: '/tmp' } }),
    port: answerTo({ env: { PORT: '4200' } }),
    empty: answerTo({ env: {} }),
  }
  // Assert
  assert.equal(answers.plain, 'accepted')
  assert.match(
    answers.secret,
    /configuration\.env\.SESSION_SECRET: expected no secret/,
  )
  assert.match(answers.shape, /expected no secret/)
  assert.match(answers.query, /expected no secret/)
  assert.equal(answers.query.includes('example.org'), false)
  assert.equal(answers.page, 'accepted')
  assert.match(answers.code, /can load code/)
  assert.match(answers.path, /Codebook keeps PATH for the run/)
  assert.match(answers.port, /expected 4100, the declared port/)
  assert.match(answers.empty, /expected 1 to 16 variables/)
})

// protects=the bound of a run and the places a stop may name; fails_when=nine requests, a stop of an undeclared request, or a second request beside signIn is accepted; no_claim=the run's own order
test('a run declares at most eight requests, and a stop names one of them', () => {
  // Arrange
  const more = (count: number) =>
    Array.from({ length: count }, () => ({ method: 'GET', path: '/again' }))
  const { source } = declarationWith()
  // Act
  const answers = {
    eight: answerTo({
      additionalRequests: more(7),
      source: { ...source, afterRequest: 8 },
    }),
    nine: answerTo({ additionalRequests: more(8) }),
    beyond: answerTo({
      additionalRequests: more(1),
      source: { ...source, afterRequest: 3 },
    }),
    single: answerTo({ source: { ...source, afterRequest: 1 } }),
    signIn: answerTo({
      additionalRequests: more(1),
      signIn: {
        path: '/login',
        fields: { email: 'learner@example.test' },
        secretField: 'password',
        secret: 'ask-learner',
      },
    }),
  }
  // Assert
  assert.equal(answers.eight, 'accepted')
  assert.match(answers.nine, /expected at most 7 additional requests/)
  assert.match(
    answers.beyond,
    /source\.afterRequest: expected a request from 1 to 2/,
  )
  assert.match(answers.single, /only beside additionalRequests/)
  assert.match(answers.signIn, /expected no additionalRequests beside signIn/)
})

// protects=older versions: only a run that uses a new field gets a format they list as saved by a newer Codebook, and a plain one keeps its own; fails_when=a plain run changes its format, or a new field is saved in an old one; no_claim=what an older version prints
test('only a run that declares headers, variables or several requests is saved in the new formats', () => {
  // Arrange
  const formatOf = (changes: Record<string, unknown>) =>
    nodeServerHistoryHeaderFormatOf(
      nodeServerConfigSchema.parse(declarationWith(changes)),
    )
  const signIn = {
    path: '/login',
    fields: { email: 'learner@example.test' },
    secretField: 'password',
    secret: 'ask-learner',
  }
  // Act
  const formats = [
    formatOf({}),
    formatOf({ signIn }),
    formatOf({ loader: 'bun' }),
    formatOf({ env: { LIMIT: '1' } }),
    formatOf({ loader: 'bun', env: { LIMIT: '1' } }),
    formatOf({
      request: { method: 'GET', path: '/', headers: { accept: 'a/b' } },
    }),
    formatOf({ additionalRequests: [{ method: 'GET', path: '/' }] }),
    formatOf({ signIn, env: { LIMIT: '1' } }),
  ]
  // Assert
  assert.deepEqual(formats, [2, 3, 4, 8, 8, 8, 8, 9])
})
