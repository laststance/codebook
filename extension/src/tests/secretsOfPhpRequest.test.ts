import assert from 'node:assert/strict'
import { test } from 'node:test'

import { secretsOfPhpRequest } from '../utils/secretsOfPhpRequest'
import { secretsOfSentRequest } from '../utils/secretsOfSentRequest'

/** The headers of one request, by PHP's names for them. */
const requestWith = (headers: Record<string, string>) => ({
  sapi: 'cli-server',
  brought: {
    cookies: [],
    headers: Object.entries(headers).map(([name, text]) => ({
      names: [name],
      text,
    })),
    members: [],
  },
})

// Value: protects=the password of an HTTP login, which the program holds as `$candidate`, also one of several words; fails_when=its first word is taken for the way of signing in, so the rest alone is hidden, or nothing when the rest is an ordinary word; no_claim=how PHP splits the header (phpRequestSecretsOnPhp.test.ts)
test('a password of several words is hidden whole, and a credential without the word before it', () => {
  // Arrange
  const pass = 'the-pass-of-a-reader'
  const request = requestWith({
    PHP_AUTH_PW: 'winter password',
    HTTP_X_API_KEY: 'three plain words',
    HTTP_AUTHORIZATION: `Bearer ${pass}`,
    HTTP_PROXY_AUTHORIZATION: 'Basic the-pass-of-a-proxy',
  })
  // Act
  const secrets = new Set(secretsOfPhpRequest(request))
  // Assert
  assert.deepEqual(
    [...secrets],
    [
      'winter password',
      'three plain words',
      'the-pass-of-a-reader',
      'the-pass-of-a-proxy',
    ],
  )
})

// Value: protects=the dates, prices and counts that the learner reads: 2026-12-18 stays 2026-12-18; fails_when=what is left of `Bearer 1` or `Token abc` is hidden wherever it stands; no_claim=a short secret that a program compares
test('a credential of a few characters hides nothing', () => {
  // Arrange
  const request = requestWith({ HTTP_AUTHORIZATION: 'Bearer 1' })
  const encoded = requestWith({ HTTP_X_API_KEY: 'a%20b%20c' })
  // Act
  const secrets = [secretsOfPhpRequest(request), secretsOfPhpRequest(encoded)]
  // Assert
  assert.deepEqual(secrets, [[], ['a%20b%20c']])
})

// Value: protects=the learner's session in a run that stops in the page's script alone: what the browser sent is hidden by the rule for a request that PHP's debugger read; fails_when=a cookie is known only as the address spells it and not as the program holds it, one the browser kept back or a word such as `dark` is hidden, or the token in a header is missed; no_claim=that Chrome tells its HttpOnly cookies (laravelEntryDocumentInChrome.test.ts)
test('the cookies and the token that the browser sent are hidden, and its ordinary words are not', () => {
  // Arrange
  const cookie = (
    value: string,
    blockedReasons: string[] = [],
  ): Parameters<
    typeof secretsOfSentRequest
  >[0]['associatedCookies'][number] => ({
    blockedReasons: blockedReasons as never[],
    exemptionReason: undefined,
    cookie: { value } as never,
  })
  // Act
  const secrets = secretsOfSentRequest({
    associatedCookies: [
      cookie('a-session-of-the-learner%3D'),
      cookie('dark'),
      cookie('a-cookie-of-another-place', ['SameSiteLax']),
    ],
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'X-CSRF-TOKEN': 'the-token-of-the-form',
    },
  })
  // Assert
  assert.deepEqual(
    [...new Set(secrets)],
    [
      'a-session-of-the-learner%3D',
      'a-session-of-the-learner=',
      'the-token-of-the-form',
    ],
  )
})
