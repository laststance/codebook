import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  PhpMemberName,
  PhpNamingTexts,
  PhpValue,
} from '../phpReaderSchemas'
import { isSecretPhpPath, judgePhpMembers } from '../utils/judgePhpMembers'
import { phpPathSteps } from '../utils/phpPathSteps'

const base64 = (text: string): string => Buffer.from(text).toString('base64')

/** A member with a text, named by a key, by an index or by a property's exact name. */
const memberOf = (
  name: string | number,
  text: string,
): { name: PhpMemberName; value: PhpValue } => ({
  name:
    typeof name === 'number'
      ? { kind: 'index', index: name }
      : { kind: name.startsWith('\0') ? 'member' : 'key', name: base64(name) },
  value: { kind: 'string', size: text.length, bytes: base64(text) },
})

const masked = (
  members: Array<[name: string | number, text: string]>,
  naming: PhpNamingTexts = {},
): number[] => [
  ...judgePhpMembers({
    members: members.map(([name, text]) => memberOf(name, text)),
    naming,
  }),
]

// Value: protects=secrets in a list of members; fails_when=a private or protected property named for a secret is shown because PHP writes its class before the name, or the value beside a name is shown because the name is private or stands on another page; no_claim=names that isSecretName does not know
test('a member is secret by its own name and by the texts of its container, also those that are not on the page', () => {
  // Act
  const judged = [
    masked([
      ['title', 'a'],
      ['password', 'b'],
      ['tokenCount', 'c'],
    ]),
    masked([
      ['\0*\0token', 'a'],
      ['\0App\\User\0apiKey', 'b'],
      ['\0*\0title', 'c'],
    ]),
    masked(
      [
        ['\0App\\Cookie\0name', 'sid'],
        ['\0App\\Cookie\0value', 'a'],
      ],
      { names: [base64('sid')] },
    ),
    masked(
      [
        ['value', 'a'],
        ['size', 'b'],
      ],
      { names: [base64('password')] },
    ),
    masked([['value', 'a']], { names: [base64('session')] }),
    masked([['value', 'a']], { names: [base64('title')] }),
    // An object can have a property `name` for each of its classes.
    masked([['value', 'a']], { names: [base64('title'), base64('sid')] }),
    // Names that PHP and its frameworks have of their own.
    masked([
      ['password_confirmation', 'a'],
      ['PHP_AUTH_PW', 'b'],
      ['php-auth-pw', 'c'],
      ['PHP_AUTH_USER', 'd'],
      ['APP_KEY', 'e'],
      ['app.previous_keys', 'f'],
      ['mapKey', 'g'],
    ]),
    masked([['value', 'a']], { names: [base64('php-auth-pw')] }),
  ]

  // Assert
  assert.deepEqual(judged, [
    [1],
    [0, 1],
    [1],
    [0],
    [0],
    [],
    [0],
    [0, 1, 2, 4, 5],
    [0],
  ])
})

// Value: protects=credentials in a flat list of headers; fails_when=the element after 'Cookie' or 'Authorization' is shown on a page that begins behind or right after the name; no_claim=lists of words, which stay readable
test('the element after the name of a credential header is secret wherever the page begins', () => {
  // Act
  const judged = [
    masked([
      [0, 'Host'],
      [1, 'x'],
      [2, 'Cookie'],
      [3, 'sid=a'],
    ]),
    masked([
      [100, 'Authorization'],
      [101, 'a'],
      [102, 'b'],
    ]),
    masked(
      [
        [3, 'sid=a'],
        [4, 'Accept'],
      ],
      { before: base64('Cookie') },
    ),
    // Not the pair of a name and its value: the name stands at an odd place, or the element between is missing.
    masked([
      [1, 'Cookie'],
      [2, 'a'],
    ]),
    masked([
      [2, 'Cookie'],
      [5, 'a'],
    ]),
    masked([
      [0, 'name'],
      [1, 'email'],
      [2, 'password'],
      [3, 'remember'],
    ]),
    // The password of an HTTP login, a header that PHP alone has.
    masked([
      [0, 'PHP-Auth-Pw'],
      [1, 'a'],
    ]),
  ]

  // Assert
  assert.deepEqual(judged, [[3], [1], [0], [], [], [], [1]])
})

// Value: protects=a secret whose name nobody could read; fails_when=the value of a key that is too long to be sent is shown as if its name said nothing; no_claim=the length of a key
test('a member whose key is too long to be sent is masked, since nobody can judge it', () => {
  // Act
  const judged = judgePhpMembers({
    members: [
      {
        name: { kind: 'long-key', size: 5_000 },
        value: { kind: 'int', text: '1' },
      },
    ],
    naming: {},
  })

  // Assert
  assert.deepEqual([...judged], [0])
})

// Value: protects=a declared path into a secret; fails_when=only the last step is judged, so what stands below a secret name or below the value beside one is shown, or an answer that left a container out counts as harmless; no_claim=the texts of the containers, which the reader sends
test('a path is secret by any of its steps and by what stands beside each of them', () => {
  // Arrange
  const judge = (path: string, ...naming: PhpNamingTexts[]): boolean =>
    isSecretPhpPath(phpPathSteps(path), naming)

  // Act
  const judged = {
    ownName: judge('$token', {}),
    above: judge("$user->credentials['raw'][0]", {}, {}, {}, {}),
    besideAbove: judge(
      "$record['value']['raw']",
      {},
      { names: [base64('password')] },
      {},
    ),
    besideVariable: judge('$value', { names: [base64('api_token')] }),
    afterHeader: judge('$headers[3]', {}, { before: base64('Cookie') }),
    headerItself: judge('$headers[2]', {}, { before: base64('x') }),
    plain: judge(
      "$record['title']['raw']",
      {},
      { names: [base64('page')] },
      {},
    ),
    containerMissing: judge("$record['title']['raw']", {}, {}),
  }

  // Assert
  assert.deepEqual(judged, {
    ownName: true,
    above: true,
    besideAbove: true,
    besideVariable: true,
    afterHeader: true,
    headerItself: false,
    plain: false,
    containerMissing: true,
  })
})
