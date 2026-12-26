import assert from 'node:assert/strict'
import { test } from 'node:test'

import { applySetCookies, cookieHeaderOf } from '../utils/applySetCookies'
import { buildSignInBody } from '../utils/buildSignInBody'
import { CarriedValues } from '../utils/carriedValues'
import { cookieMaskValues } from '../utils/cookieMaskValues'
import { signInProblemOf } from '../utils/signInProblemOf'

const NOW_MS = Date.parse('2026-11-06T00:00:00Z')

// protects=the sign-in body carries the declared fields and the typed secret under secretField; fails_when=the secret is missing, misnamed, or a field is dropped; no_claim=the server accepts the body; plain object stands for the parsed config
test('sign-in body holds every declared field and the secret under its field name', () => {
  // Arrange
  const signIn = {
    path: '/api/auth/sign-in/email',
    fields: { email: 'learner@example.test', remember: 'yes' },
    secretField: 'password',
    secret: 'ask-learner' as const,
  }
  // Act
  const body = buildSignInBody(signIn, 'p4ss"word')
  // Assert
  assert.equal(
    body,
    '{"email":"learner@example.test","remember":"yes","password":"p4ss\\"word"}',
  )
})

// protects=cookies are kept in order and replaced by name; fails_when=a later pair does not replace an earlier one or order is lost; no_claim=real Set-Cookie headers from a server
test('later cookie of the same name replaces the earlier one and the header keeps insertion order', () => {
  // Arrange
  const headers = ['a=1; Path=/', 'b=2', 'a=3; HttpOnly']
  // Act
  const cookies = applySetCookies(headers, NOW_MS)
  // Assert
  assert.equal(cookieHeaderOf(cookies, '/'), 'a=3; b=2')
})

// protects=attributes never leak into the value or name; fails_when=Domain, Secure, SameSite or HttpOnly changes what is sent; no_claim=Domain scoping (one server)
test('Domain, Secure, SameSite and HttpOnly are ignored', () => {
  // Arrange
  const headers = [
    ' sid = abc123 ; Path=/; Domain=example.test; Secure; SameSite=Lax; HttpOnly',
  ]
  // Act
  const cookies = applySetCookies(headers, NOW_MS)
  // Assert
  assert.equal(cookieHeaderOf(cookies, '/'), 'sid=abc123')
})

// protects=same-name cookies under different paths are separate and only the one whose path matches is sent; fails_when=the later cookie replaces the earlier by name alone, so sid=other reaches /api/rpc/x; no_claim=Domain scoping
test('the same cookie name under /api and /login sends only the /api one to an /api path', () => {
  // Arrange
  const cookies = applySetCookies(
    ['sid=session; Path=/api', 'sid=other; Path=/login'],
    NOW_MS,
  )
  // Act
  const toApi = cookieHeaderOf(cookies, '/api/rpc/x')
  const toLogin = cookieHeaderOf(cookies, '/login')
  // Assert
  assert.equal(toApi, 'sid=session')
  assert.equal(toLogin, 'sid=other')
})

// protects=a cookie with Path=/ (as Better Auth sets) is sent to every path, with or without a query; fails_when=Path=/ stops matching deeper paths; no_claim=none
test('a cookie with Path=/ from a deep sign-in path is sent to every path', () => {
  // Arrange
  const cookies = applySetCookies(
    ['sid=session; Path=/; HttpOnly'],
    NOW_MS,
    undefined,
    '/api/auth/sign-in/email',
  )
  // Act
  const headers = ['/', '/api/rpc/x', '/api/rpc/x?y=1'].map((path) =>
    cookieHeaderOf(cookies, path),
  )
  // Assert
  assert.deepEqual(headers, ['sid=session', 'sid=session', 'sid=session'])
})

// protects=a cookie without Path takes the RFC default path of the sign-in request (its directory); fails_when=it is sent outside that directory, or not sent inside it; no_claim=none
test('a cookie without Path from POST /api/auth/sign-in/email is scoped to /api/auth/sign-in', () => {
  // Arrange
  const cookies = applySetCookies(
    ['sid=session'],
    NOW_MS,
    undefined,
    '/api/auth/sign-in/email',
  )
  // Act
  const outside = cookieHeaderOf(cookies, '/api/rpc/x')
  const sibling = cookieHeaderOf(cookies, '/api/auth/sign-in-other')
  const inside = cookieHeaderOf(cookies, '/api/auth/sign-in/session')
  // Assert
  assert.equal(outside, undefined)
  assert.equal(sibling, undefined)
  assert.equal(inside, 'sid=session')
})

// protects=a Set-Cookie with several Path attributes is scoped by the last one, as RFC 6265 5.3 and browsers do; fails_when=the first Path wins and the session cookie is left off the declared request; no_claim=none
test('a cookie with two Path attributes is sent by the last one', () => {
  // Arrange
  const cookies = applySetCookies(
    ['sid=session; Path=/login; Path=/'],
    NOW_MS,
    undefined,
    '/api/auth/sign-in/email',
  )
  // Act
  const toApi = cookieHeaderOf(cookies, '/api/rpc/x')
  // Assert
  assert.equal(toApi, 'sid=session')
})

// protects=a last Path attribute that is empty or does not start with "/" stands for the default path; fails_when=an earlier valid Path still scopes the cookie; no_claim=none
test('a last Path without a leading slash scopes the cookie to the sign-in directory', () => {
  // Arrange
  const cookies = applySetCookies(
    ['sid=session; Path=/; Path=api'],
    NOW_MS,
    undefined,
    '/api/auth/sign-in/email',
  )
  // Act
  const outside = cookieHeaderOf(cookies, '/api/rpc/x')
  const inside = cookieHeaderOf(cookies, '/api/auth/sign-in/session')
  // Assert
  assert.equal(outside, undefined)
  assert.equal(inside, 'sid=session')
})

// protects=a deletion removes only the cookie with the same name and path; fails_when=a deletion at one path removes the same-named cookie of another path; no_claim=none
test('a deletion removes only the pair with the same name and path', () => {
  // Arrange
  const previous = applySetCookies(
    ['sid=session; Path=/api', 'sid=other; Path=/login'],
    NOW_MS,
  )
  // Act
  const cookies = applySetCookies(
    ['sid=; Path=/login; Max-Age=0'],
    NOW_MS,
    previous,
  )
  // Assert
  assert.equal(cookieHeaderOf(cookies, '/api/rpc/x'), 'sid=session')
  assert.equal(cookieHeaderOf(cookies, '/login'), undefined)
})

// protects=longer paths come first in the Cookie header, then insertion order; fails_when=the shorter path is listed first; no_claim=none
test('cookies with a longer matching path are listed first', () => {
  // Arrange
  const cookies = applySetCookies(
    [
      'a=root; Path=/',
      'b=deep; Path=/api/rpc',
      'c=mid; Path=/api',
      'd=root2; Path=/',
    ],
    NOW_MS,
  )
  // Act
  const header = cookieHeaderOf(cookies, '/api/rpc/x')
  // Assert
  assert.equal(header, 'b=deep; c=mid; a=root; d=root2')
})

// protects=lines that are not cookies are skipped; fails_when=a line without = or with an empty name adds a cookie; no_claim=none
test('malformed cookie lines are ignored', () => {
  // Arrange
  const headers = ['justtext', '=novalue', '  =x', 'ok=1']
  // Act
  const cookies = applySetCookies(headers, NOW_MS)
  // Assert
  assert.equal(cookieHeaderOf(cookies, '/'), 'ok=1')
  assert.deepEqual(cookies.seenValues, ['1'])
})

// protects=a deletion removes the session cookie; fails_when=empty value, Max-Age 0, negative Max-Age or past Expires leaves the cookie; no_claim=timezone parsing beyond GMT dates
test('empty value, Max-Age zero, negative Max-Age and past Expires each delete the cookie', () => {
  // Arrange
  const deletions = [
    'sid=',
    'sid=x1; Max-Age=0',
    'sid=x1; Max-Age=-5',
    'sid=x1; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ]
  for (const deletion of deletions) {
    // Act
    const cookies = applySetCookies(
      [deletion],
      NOW_MS,
      applySetCookies(['sid=abcdef', 'keep=1'], NOW_MS),
    )
    // Assert
    assert.equal(cookieHeaderOf(cookies, '/'), 'keep=1', deletion)
  }
})

// protects=a future Expires and a positive Max-Age keep the cookie; fails_when=they are treated as deletions; no_claim=expiry later in the run
test('future Expires and positive Max-Age keep the cookie', () => {
  // Arrange
  const headers = [
    'a=1; Expires=Fri, 01 Jan 2100 00:00:00 GMT',
    'b=2; Max-Age=60',
  ]
  // Act
  const cookies = applySetCookies(headers, NOW_MS)
  // Assert
  assert.equal(cookieHeaderOf(cookies, '/'), 'a=1; b=2')
})

// protects=every value ever seen stays maskable; fails_when=a replaced or deleted value is forgotten, or a value is duplicated; no_claim=none
test('seen values keep replaced and deleted values without duplicates', () => {
  // Arrange
  const first = applySetCookies(['sid=old-value', 'x=same'], NOW_MS)
  // Act
  const second = applySetCookies(
    ['sid=new-value', 'x=same', 'sid=; Max-Age=0'],
    NOW_MS,
    first,
  )
  // Assert
  assert.deepEqual(second.seenValues, ['old-value', 'same', 'new-value'])
  assert.equal(cookieHeaderOf(second, '/'), 'x=same')
})

// protects=previous cookies are not mutated; fails_when=applying headers changes the earlier result; no_claim=none
test('applying cookies leaves the previous result unchanged', () => {
  // Arrange
  const previous = applySetCookies(['a=1'], NOW_MS)
  // Act
  applySetCookies(['a=2', 'b=3'], NOW_MS, previous)
  // Assert
  assert.equal(cookieHeaderOf(previous, '/'), 'a=1')
  assert.deepEqual(previous.seenValues, ['1'])
})

// protects=no cookie header when nothing is left; fails_when=an empty string is returned; no_claim=none
test('cookie header is undefined when no cookie remains', () => {
  // Arrange
  const cookies = applySetCookies([], NOW_MS)
  // Act
  const header = cookieHeaderOf(cookies, '/')
  // Assert
  assert.equal(header, undefined)
})

// protects=express-session style signed value is masked in every echoed form; fails_when=decoded form, s: stripped form, payload or signature is missing; no_claim=the server echoes these forms
test('mask values for an express-session cookie cover encoded, decoded, unprefixed and split forms', () => {
  // Arrange
  const values = ['s%3Asid1234567890abcdef.sigABCDEFGHIJKLMNOP']
  // Act
  const masked = cookieMaskValues(values)
  // Assert
  assert.deepEqual(masked, [
    's%3Asid1234567890abcdef.sigABCDEFGHIJKLMNOP',
    's:sid1234567890abcdef.sigABCDEFGHIJKLMNOP',
    'sid1234567890abcdef.sigABCDEFGHIJKLMNOP',
    'sid1234567890abcdef',
    'sigABCDEFGHIJKLMNOP',
  ])
})

// protects=Better Auth token.signature is split at the last dot; fails_when=split happens at the first dot; no_claim=signature encoding
test('mask values split a token and signature at the last dot', () => {
  // Arrange
  const values = ['abc.def.signature1234567']
  // Act
  const masked = cookieMaskValues(values)
  // Assert
  assert.deepEqual(masked, ['abc.def.signature1234567', 'signature1234567'])
})

// protects=short parts and duplicates never become masks; fails_when=a part under sixteen characters is kept or a candidate repeats; no_claim=none
test('mask values drop parts under sixteen characters, dedupe and sort longest first', () => {
  // Arrange
  const values = [
    'abc.defghijklmnopqrstu',
    'abc.defghijklmnopqrstu',
    'tiny',
    'bad%zzvaluebad%zzvalue',
  ]
  // Act
  const masked = cookieMaskValues(values)
  // Assert
  assert.deepEqual(masked, [
    'abc.defghijklmnopqrstu',
    'bad%zzvaluebad%zzvalue',
    'defghijklmnopqrstu',
  ])
})

// protects=non-session cookie values stay unmasked so protocol words survive; fails_when=a 15-character value is masked or a 16-character one is not; no_claim=which cookie names a server sets
test('mask values keep a 16-character cookie value and skip a 15-character one and theme=system', () => {
  // Arrange
  const values = ['system', 'failed', 'a'.repeat(15), 'b'.repeat(16)]
  // Act
  const masked = cookieMaskValues(values)
  // Assert
  assert.deepEqual(masked, ['b'.repeat(16)])
})

// protects=a digit-bearing cookie value of 8 to 15 characters is masked while protocol words and short or digitless values are not; fails_when=a 12-character digit value is skipped, or a digitless 10-character word or a 7-character value is kept; no_claim=which cookie names a server sets
test('mask values keep digit-bearing values of 8 or more characters and skip protocol words', () => {
  // Arrange
  const values = [
    'k3J9xQ2mV8aZ',
    'abcdefghij',
    'system',
    'failed',
    'signed-in',
    'a1b2c3d',
  ]
  // Act
  const masked = cookieMaskValues(values)
  // Assert
  assert.deepEqual(masked, ['k3J9xQ2mV8aZ'])
})

// protects=pure-digit values such as a date are never masked while a letter-and-digit value of 8 or more characters is; fails_when=20261106 or 1234567890 is registered, or k3J9xQ2mV8aZ is not; no_claim=which cookie names a server sets
test('mask values skip pure-digit values and keep letter-and-digit ones', () => {
  // Arrange
  const values = ['20261106', '1234567890', 'k3J9xQ2mV8aZ', 'system', 'failed']
  // Act
  const masked = cookieMaskValues(values)
  // Assert
  assert.deepEqual(masked, ['k3J9xQ2mV8aZ'])
})

// protects=short cookies that look like words: they are masked in their own run, and Codebook's own words and the declared paths stay readable; fails_when=a value under eight characters is taken, a declared word is masked, or one of them reaches the mask of the whole window; no_claim=what a server stores in a cookie
test('a carried cookie of letters or digits alone is given for the mask of its run, unless the declaration names it', () => {
  // Arrange
  const values = new CarriedValues({
    request: { method: 'GET', path: '/dashboard' },
    additionalRequests: [
      { method: 'GET', path: '/cart', carries: { cookies: true } },
    ],
  })
  // Act
  const learned = values.takeCookies(
    1,
    [
      'last=dashboard; Path=/',
      'theme=system; Path=/',
      'guest=quietriver; Path=/',
      'cart=90417253; Path=/',
      'sid=k3J9xQ2mV8aZ; Path=/',
    ],
    '/dashboard',
  )
  // Assert
  assert.deepEqual(learned, {
    secrets: ['k3J9xQ2mV8aZ'],
    words: ['quietriver', '90417253'],
  })
})

// protects=a quoted cookie value is masked with and without its quotes and split unquoted; fails_when=only the quoted form is kept or the signature stays unmasked; no_claim=server quoting rules
test('mask values cover a quoted cookie value both quoted and unquoted', () => {
  // Arrange
  const values = ['"token1234567890ab.signatureABCDEFGH"']
  // Act
  const masked = cookieMaskValues(values)
  // Assert
  assert.deepEqual(masked, [
    '"token1234567890ab.signatureABCDEFGH"',
    'token1234567890ab.signatureABCDEFGH',
    'token1234567890ab',
    'signatureABCDEFGH',
  ])
})

// protects=a sign-in counts only when the server accepted it and gave something to send; fails_when=a redirect, an error or a 2xx without a session counts as signed in, or the reason is lost; no_claim=the server's real status for wrong passwords
test('a sign-in has a problem for every status but 2xx, and for a 2xx that gives no session', () => {
  // Arrange
  const noCookie = {
    reason: 'no-session-cookie',
    what: 'without a session cookie',
  } as const
  // Act
  const problems = [200, 204, 302, 401, 500].map((status) =>
    signInProblemOf(status, undefined),
  )
  const withoutSession = signInProblemOf(200, noCookie)
  // Assert
  assert.deepEqual(problems, [
    undefined,
    undefined,
    { reason: 'rejected', words: 'was refused with HTTP 302' },
    { reason: 'rejected', words: 'was refused with HTTP 401' },
    { reason: 'rejected', words: 'was refused with HTTP 500' },
  ])
  assert.deepEqual(withoutSession, {
    reason: 'no-session-cookie',
    words: 'answered HTTP 200 without a session cookie',
  })
})
