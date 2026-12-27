import assert from 'node:assert/strict'
import { test } from 'node:test'

import { maskFactString } from '../utils/maskFactString'
import { maskSavedDebugSnapshot } from '../utils/maskSavedDebugSnapshot'
import { shownPhpValue } from '../utils/shownPhpValue'

import { bashScriptRun } from './utils/bashScriptRunHarness'
import { BASHES } from './utils/bashUnderDebugger'
import { phpMaskOf } from './utils/phpMaskOf'
import { debuggerStateOf } from './utils/recordedStopEntry'

/** What the editor and the chat show live of a PHP text. */
const livePhpTextOf = (text: string): string =>
  shownPhpValue(
    '$x',
    {
      kind: 'string',
      size: Buffer.byteLength(text),
      bytes: Buffer.from(text).toString('base64'),
    },
    { mask: phpMaskOf(), open: () => Promise.resolve([]) },
  ).value

/** What the replay shows of a text that was recorded as it was shown live. */
const replayedTextOf = (live: string): string | undefined =>
  maskSavedDebugSnapshot(debuggerStateOf('show', [['Locals', { $x: live }]]))
    .variables[0]?.value

// Value: protects=a credential in a plainly named PHP variable, which the chat would read, repeat and save; fails_when=a cookie, a Basic credential, the code in a URL or a password in JSON shows live, also in JSON of several lines and in JSON that wrote / as \/, or the replay shows the same text another way than the live view; no_claim=a secret without a known shape
test('a PHP text whose shape gives a credential away is hidden live, and reads the same in the chat, the history and the replay', () => {
  // Arrange
  const texts = [
    'https://shop.test/cb?code=abcdefgh12345&page=2',
    'sid=k9x2m4; theme=dark',
    'Basic dXNlcjpwYXNzMTIz',
    '{"password":"opaque-77","total":3}',
    '{\n    "password": "opaque-77",\n    "total": 3\n}',
    '{"password":"opa\\"que-77","total":3}',
    '{"dsn":"mysql:\\/\\/root:pa9word77@db\\/shop"}',
    'it\'s `x` in {"password":"opaque-77","total":3}',
    'GET / HTTP/1.1\r\nAuthorization: Basic dXNlcjpwYXNzMTIz\r\nHost: shop',
    // A key that was cut hides everything to the end of the text.
    ['-----BEGIN', 'PRIVATE KEY-----\nMIIEabc'].join(' '),
  ]

  // Act
  const live = texts.map(livePhpTextOf)

  // Assert
  assert.deepEqual(live, [
    "'https://shop.test/cb?code=[masked]&page=2'",
    '[masked]',
    '[masked]',
    '\'{"password":[masked],"total":3}\'',
    String.raw`"{\n    \"password\": [masked],\n    \"total\": 3\n}"`,
    '\'{"password":[masked],"total":3}\'',
    String.raw`'{"dsn":"mysql:\\/\\/root:[masked]@db\\/shop"}'`,
    String.raw`'it\'s ${'`x`'} in {"password":[masked],"total":3}'`,
    String.raw`"GET / HTTP/1.1\r\nAuthorization: [masked]\r\nHost: shop"`,
    '[masked]',
  ])
  assert.deepEqual(live.map(maskFactString), live)
  assert.deepEqual(live.map(replayedTextOf), live)
})

// Value: protects=the ordinary texts a learner came to see; fails_when=a word such as token or password in a sentence, a class name, a date, a path that ends in a backslash or a text with every kind of quote is masked, cut or written another way; no_claim=texts that look like a credential
test('an ordinary PHP text stays as the program holds it', () => {
  // Arrange
  const texts = [
    'tea',
    '',
    'App\\Models\\Diary',
    'C:\\shop\\',
    'Basic information',
    'Invalid token: expected ;',
    'page=2',
    '{"total":3}',
    'it\'s `a` "b" \\ c',
    'it\'s "x" ` token: tea',
    '[masked]',
  ]

  // Act
  const live = texts.map(livePhpTextOf)

  // Assert
  assert.deepEqual(live, [
    "'tea'",
    "''",
    "'App\\\\Models\\\\Diary'",
    "'C:\\\\shop\\\\'",
    "'Basic information'",
    "'Invalid token: expected ;'",
    "'page=2'",
    '\'{"total":3}\'',
    String.raw`'it\'s ${'`a`'} "b" \\ c'`,
    String.raw`'it\'s "x" ${'`'} token: tea'`,
    "'[masked]'",
  ])
})

// Value: protects=a credential in a plainly named variable of a Bash script: an answer of curl, a header, a URL; fails_when=the chat or the editor shows it live where the replay hides it, the JSON of an answer shows it in both because Bash's quotes are written before the text is judged, or an element of an array shows it; no_claim=what the script prints
test(
  'at a stop in a Bash script the chat and the replay hide a credential by its shape, also in the JSON of an answer',
  { skip: BASHES[0]?.skip },
  async (context) => {
    // Arrange
    const { run, reaches, heard } = await bashScriptRun(context, {
      files: {
        tool: [
          '#!/bin/bash',
          "url='https://shop.test/cb?code=abcdefgh12345&page=2'",
          "header='sid=k9x2m4; theme=dark'",
          'answer=\'{"password":"opaque-77","total":3}\'',
          "basic='Basic dXNlcjpwYXNzMTIz'",
          "raw=(Host shop Cookie 'sid=abc123')",
          "plain='usage: tool [low|high]'",
          'echo end',
          '',
        ].join('\n'),
      },
      script: 'tool',
      stops: [
        {
          path: 'tool',
          line: 8,
          values: ['url', 'header', 'answer', 'basic', 'raw', 'plain'],
        },
      ],
    })

    // Act
    await run.prepare()
    const { captures } = await reaches('paused')

    // Assert
    const facts = captures[0]?.facts.map(({ display }) => display) ?? []
    assert.deepEqual(facts, [
      '"https://shop.test/cb?code=[masked]&page=2"',
      '[masked]',
      String.raw`"{\"password\":[masked],\"total\":3}"`,
      '[masked]',
      '([0]="Host" [1]="shop" [2]="Cookie" [3]=[masked])',
      '"usage: tool [low|high]"',
    ])
    assert.deepEqual(facts.map(maskFactString), facts)
    // What stands in the Variables view is what the snapshot of the stop records.
    assert.doesNotMatch(
      JSON.stringify(heard.stops[0]?.snapshot?.variables),
      /abcdefgh12345|k9x2m4|opaque-77|dXNlcjpw|abc123/,
    )
  },
)
