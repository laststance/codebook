import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isPageAddress } from '../utils/isPageAddress'
import { maskLearnerSecretText } from '../utils/maskLearnerSecretText'
import { secretsOfCookies } from '../utils/secretsOfCookies'

const isOwnPage = (text: string): boolean =>
  isPageAddress(text, (origin) => origin === 'http://localhost:3000')

/** An address of the application that holds a name and a made-up word behind it; put together here, since a scan for secrets reads such an address in one piece as a real one. */
function addressWithPassword(): string {
  return ['http://', 'ada', ':', 'made-up-word-0001', '@localhost:3000/'].join(
    '',
  )
}

for (const { says, cookies, secrets } of [
  {
    says: 'a signed cookie, which the proxy takes apart',
    cookies: ['made-up-payload-01.made-up-signature'],
    secrets: [
      'made-up-payload-01.made-up-signature',
      'made-up-payload-01',
      'made-up-signature',
    ],
  },
  {
    says: 'a cookie that holds JSON, also percent-encoded',
    cookies: [
      '%7B%22id%22%3A%22made-up-session-0001%22%2C%22theme%22%3A%22dark%22%7D',
    ],
    secrets: [
      '%7B%22id%22%3A%22made-up-session-0001%22%2C%22theme%22%3A%22dark%22%7D',
      '{"id":"made-up-session-0001","theme":"dark"}',
      'made-up-session-0001',
    ],
  },
  { says: 'a short cookie', cookies: ['dark', 'en-US'], secrets: [] },
  {
    says: 'a cookie that holds JSON as Base64, as Supabase keeps a session',
    cookies: [
      'base64-eyJyZWZyZXNoIjoibWFkZS11cC1zZXNzaW9uLTAwMDEiLCJ1c2VyIjp7Im5hbWUiOiJBZGEifX0',
    ],
    secrets: [
      'base64-eyJyZWZyZXNoIjoibWFkZS11cC1zZXNzaW9uLTAwMDEiLCJ1c2VyIjp7Im5hbWUiOiJBZGEifX0',
      'eyJyZWZyZXNoIjoibWFkZS11cC1zZXNzaW9uLTAwMDEiLCJ1c2VyIjp7Im5hbWUiOiJBZGEifX0',
      '{"refresh":"made-up-session-0001","user":{"name":"Ada"}}',
      'made-up-session-0001',
    ],
  },
  {
    says: 'a cookie that only looks like Base64 of a text',
    cookies: ['base64-__________8'],
    secrets: ['base64-__________8'],
  },
  {
    says: 'the address the visitor came for',
    cookies: [
      'http%3A%2F%2Flocalhost%3A3000%2Forders%2Fnew',
      'http://localhost:3000',
    ],
    secrets: [],
  },
  {
    says: 'an address with a query, which can hold a token, but not its place',
    cookies: ['http://localhost:3000/account/settings?code=made-up-code-0001'],
    secrets: [
      'http://localhost:3000/account/settings?code=made-up-code-0001',
      'made-up-code-0001',
    ],
  },
  {
    says: 'an address whose value holds an encoded separator',
    cookies: ['http://localhost:3000/in?code=made-up%26code-0001'],
    secrets: [
      'http://localhost:3000/in?code=made-up%26code-0001',
      'http://localhost:3000/in?code=made-up&code-0001',
      'made-up%26code-0001',
      'made-up&code-0001',
    ],
  },
  {
    says: 'an address whose fragment holds a signed token',
    cookies: [
      'http://localhost:3000/in#ticket=made-up-payload-01.made-up-signature',
    ],
    secrets: [
      'http://localhost:3000/in#ticket=made-up-payload-01.made-up-signature',
      'ticket=made-up-payload-01.made-up-signature',
      'made-up-payload-01',
      'made-up-signature',
    ],
  },
  {
    says: 'an address that names the page to go on to, which stays readable',
    cookies: [
      'http://localhost:3000/login?next=http%3A%2F%2Flocalhost%3A3000%2Forders',
    ],
    secrets: [
      'http://localhost:3000/login?next=http%3A%2F%2Flocalhost%3A3000%2Forders',
      'http://localhost:3000/login?next=http://localhost:3000/orders',
    ],
  },
  {
    says: 'an address with a password',
    cookies: [encodeURIComponent(addressWithPassword())],
    secrets: [
      encodeURIComponent(addressWithPassword()),
      addressWithPassword(),
      'made-up-word-0001',
    ],
  },
])
  // Value: protects=the learner's session never stands in a recording under the names the proxy gives its parts, while the pages of the application stay readable; fails_when=only the whole cookie is hidden, or the address of a page is
  test(`what a run hides of ${says}`, () => {
    // Act
    const hidden = secretsOfCookies(cookies, isOwnPage)

    // Assert
    assert.deepEqual(hidden, secrets)
  })

// Value: protects=the editor stays alive when a cookie holds an address in an address in an address; fails_when=each layer is looked into twice, which doubles the work with every one
test('an address that holds another one many times over is taken apart at once', () => {
  // Arrange
  const cookie = `${'http://localhost:3000/in?next='.repeat(40)}made-up-session-0001`
  const startedAt = performance.now()

  // Act
  const hidden = secretsOfCookies([cookie], isOwnPage)

  // Assert
  assert.equal(hidden.length, 41)
  assert.equal(hidden.at(-1), 'made-up-session-0001')
  assert.ok(performance.now() - startedAt < 1_000)
})

const LONG = `head-of-the-session-${'x'.repeat(1_200)}-tail-of-the-session`

for (const { says, shown, masked } of [
  {
    says: 'both ends, as js-debug shows a long value',
    shown: `'${LONG.slice(0, 498)}…${LONG.slice(-499)}'`,
    masked: "'[masked]…[masked]'",
  },
  {
    says: 'a member in the one line of an object',
    shown: `{visitor: '${LONG.slice(0, 40)}…${LONG.slice(-41)}', n: 1}`,
    masked: "{visitor: '[masked]…[masked]', n: 1}",
  },
  {
    says: 'the cookies of a request in one text',
    shown: `theme=dark; sid=${LONG.slice(0, 30)}…${LONG.slice(-12)}; lang=en`,
    masked: 'theme=dark; sid=[masked]…[masked]; lang=en',
  },
  {
    says: 'nothing of another text that was cut',
    shown: 'Loading the orders… please wait',
    masked: 'Loading the orders… please wait',
  },
])
  // Value: protects=a session cookie longer than the debugger shows at once is hidden too; fails_when=the mask looks for the whole cookie alone, or hides text that only stands beside an ellipsis
  test(`a secret that the debugger cut in the middle leaves ${says}`, () => {
    // Act
    const text = maskLearnerSecretText(shown, new Set([LONG]))

    // Assert
    assert.equal(text, masked)
  })

// Value: protects=a cut session beside another secret that ends in an ellipsis; fails_when=the mask of the one takes the sign away by which the pieces of the other are found
test('two secrets that meet at an ellipsis are both hidden', () => {
  // Act
  const text = maskLearnerSecretText(
    `'${LONG.slice(0, 498)}…${LONG.slice(-499)}'`,
    new Set([LONG, 'xxx…']),
  )

  // Assert
  assert.equal(text, "'[masked][masked]'")
})

// Value: protects=a password that holds the sign of a cut itself; fails_when=the search for cut pieces takes its beginning away first, and the rest of it stays readable
test('a secret that holds an ellipsis is hidden whole', () => {
  // Act
  const text = maskLearnerSecretText(
    "typed 'red-bicycle…789'",
    new Set(['red-bicycle…789']),
  )

  // Assert
  assert.equal(text, "typed '[masked]'")
})
