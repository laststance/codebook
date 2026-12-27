import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import { describeNodeServerConfigurationIssues } from '../utils/describeNodeServerConfigurationIssues'
import { maskNodeServerConfiguration } from '../utils/maskNodeServerConfiguration'
import { nodeServerHistoryHeaderFormatOf } from '../utils/nodeServerHistoryHeaderFormat'

import { createConfiguredStudy } from './utils/createConfiguredStudy'

/** A sign-in as a chat declares it. */
const SIGN_IN = {
  path: '/login',
  fields: { email: 'learner@example.test' },
  secretField: 'password',
  secret: 'ask-learner',
}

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

// protects=the bound of a run and the places a stop may name; fails_when=nine requests or a stop of an undeclared request is accepted, or a second request behind a sign-in is refused; no_claim=the run's own order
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
    signIn: answerTo({ additionalRequests: more(1), signIn: SIGN_IN }),
  }
  // Assert
  assert.equal(answers.eight, 'accepted')
  assert.match(
    answers.nine,
    /expected at most 7 additional requests; send the rest in another run\./,
  )
  assert.match(
    answers.beyond,
    /source\.afterRequest: expected a request from 1 to 2/,
  )
  assert.match(answers.single, /only beside additionalRequests/)
  assert.equal(answers.signIn, 'accepted')
})

// protects=older versions: only a run that uses a new field gets a format they list as saved by a newer Codebook, and a plain one keeps its own; fails_when=a plain run changes its format, or a new field is saved in an old one; no_claim=what an older version prints
test('only a run that declares headers, variables or several requests is saved in the new formats', () => {
  // Arrange
  const formatOf = (changes: Record<string, unknown>) =>
    nodeServerHistoryHeaderFormatOf(
      nodeServerConfigSchema.parse(declarationWith(changes)),
    )
  const signIn = SIGN_IN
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
    formatOf({ signIn: { ...signIn, token: { field: 'token' } } }),
  ]
  // Assert
  assert.deepEqual(formats, [2, 3, 4, 8, 8, 8, 8, 9, 9])
})

/** The answer to what the second of two requests carries. */
function answerToCarries(
  carries: unknown,
  changes: Record<string, unknown> = {},
): string {
  return answerTo({
    additionalRequests: [{ method: 'GET', path: '/', ...changes, carries }],
  })
}

// protects=a chat that needs a session cookie, a CSRF token or a bearer token of an earlier answer can say where it stands; fails_when=one of these declarations is refused; no_claim=that the answer holds it
test('a later request may carry the cookies and a token of earlier answers', () => {
  // Arrange
  const token = { request: 1, field: 'data.accessToken' }
  // Act
  const answers = [
    answerToCarries({ cookies: true }),
    answerToCarries({ token }),
    answerToCarries({
      cookies: true,
      token: { ...token, header: 'X-CSRF-Token', scheme: '' },
    }),
    answerTo({ signIn: { ...SIGN_IN, token: { field: 'token' } } }),
  ]
  // Assert
  assert.deepEqual(answers, ['accepted', 'accepted', 'accepted', 'accepted'])
})

// protects=each refusal says what to change, and no value of a token gets into a saved declaration; fails_when=a request may carry from itself or a later one, a token value is taken for a property name, or two values claim one header; no_claim=the run
test('a carried value no earlier answer can give, or that is written out, is refused with what to change', () => {
  // Arrange
  const token = { request: 1, field: 'token' }
  const written = `eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(12)}`
  // Act
  const answers = {
    first: answerTo({
      request: { method: 'GET', path: '/', carries: { cookies: true } },
    }),
    itself: answerToCarries({ token: { ...token, request: 2 } }),
    empty: answerToCarries({}),
    value: answerToCarries({ token: { ...token, field: written } }),
    host: answerToCarries({ token: { ...token, header: 'Host' } }),
    cookie: answerToCarries({ token: { ...token, header: 'cookie' } }),
    twice: answerToCarries(
      { token: { ...token, header: 'x-tenant' } },
      { headers: { 'X-Tenant': 'b' } },
    ),
    signInToo: answerTo({
      signIn: { ...SIGN_IN, token: { field: 'token' } },
      additionalRequests: [{ method: 'GET', path: '/', carries: { token } }],
    }),
    cookiesOfTheFirst: answerToCarries({ cookies: 1 }),
    cookiesOfItself: answerToCarries({ cookies: 2 }),
  }
  // Assert
  assert.match(
    answers.first,
    /request\.carries: expected no carries on the first request.*declare signIn/,
  )
  assert.match(
    answers.itself,
    /carries\.token\.request: expected an earlier request, from 1 to 1/,
  )
  assert.match(answers.empty, /expected cookies, token or values/)
  assert.match(answers.value, /expected the name of the JSON property/)
  assert.equal(answers.value.includes('aaaa'), false)
  assert.match(
    answers.host,
    /expected the name of a header the server reads the token from/,
  )
  assert.match(answers.cookie, /for cookies use carries\.cookies/)
  assert.match(answers.twice, /expected x-tenant once/)
  assert.match(answers.signInToo, /expected another header than authorization/)
  assert.equal(answers.cookiesOfTheFirst, 'accepted')
  assert.match(
    answers.cookiesOfItself,
    /carries\.cookies: expected an earlier request, from 1 to 1/,
  )
})

// protects=the sign-in of a list: it goes out once, and its token in its own header; fails_when=a later request may be the sign-in route, or a declared header takes the place of the token while the replay says that the token went along; no_claim=what the server reads
test('no request of a list may repeat the sign-in or declare the header of its token', () => {
  // Arrange
  const signIn = { ...SIGN_IN, token: { field: 'token', header: 'X-Key' } }
  const plain = { method: 'GET', path: '/' }
  const keyed = { ...plain, headers: { 'x-key': 'plain' } }
  // Act
  const answers = {
    repeated: answerTo({
      signIn: SIGN_IN,
      request: plain,
      additionalRequests: [plain, { method: 'POST', path: '/login?again=1' }],
    }),
    keyedFirst: answerTo({ signIn, request: keyed }),
    keyedLater: answerTo({
      signIn,
      request: plain,
      additionalRequests: [keyed],
    }),
    otherHeader: answerTo({
      signIn,
      request: { ...plain, headers: { 'x-tenant': 'a' } },
    }),
  }
  // Assert
  assert.match(
    answers.repeated,
    /additionalRequests\S*1\S*path: expected a request other than the signIn route/,
  )
  for (const answer of [answers.keyedFirst, answers.keyedLater])
    assert.match(
      answer,
      /headers\.x-key: expected another header than x-key, which carries the token of the sign-in/,
    )
  assert.equal(answers.otherHeader, 'accepted')
})
