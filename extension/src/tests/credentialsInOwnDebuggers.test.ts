import assert from 'node:assert/strict'
import { test } from 'node:test'

import { maskFactString } from '../utils/maskFactString'
import { maskSavedDebugSnapshot } from '../utils/maskSavedDebugSnapshot'
import { shownPhpValue } from '../utils/shownPhpValue'

import { bashScriptRun } from './utils/bashScriptRunHarness'
import { BASHES } from './utils/bashUnderDebugger'
import { phpMaskOf } from './utils/phpMaskOf'
import { phpTestRun } from './utils/phpTestRunHarness'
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

// Value: protects=a password that is typed twice and the key of a Laravel application inside of a text, live and in the replay; fails_when=`password_confirmation` in the JSON of a request shows what `password` beside it hides, or a script in JavaScript hides the public `appKey` of a push service; no_claim=JSON that the program prints
test('a PHP text hides what only PHP’s own names call secret, in JSON, in an address and beside a name', () => {
  // Arrange
  const texts = [
    '{"password":"peach-7490","password_confirmation":"peach-7490","total":3}',
    "['app_key' => 'opaque-77', 'total' => 3]",
    '/register?password_confirmation=opaque-77&page=2',
    '{"name":"app_key","value":"opaque-77"}',
  ]
  const inFile = (name: string) => (text: string) => {
    const state = debuggerStateOf('show', [['Locals', { $x: `'${text}'` }]])
    const [frame] = state.frames
    const source = { text: '', hash: 'a'.repeat(64), line: 1, name }
    return maskSavedDebugSnapshot({
      ...state,
      frames: [{ ...frame!, source }],
    }).variables[0]?.value
  }

  // Act
  const live = texts.map(livePhpTextOf)
  const replayed = [texts[0]!, texts[2]!, texts[3]!].map(inFile('src/A.php'))
  const javaScript = inFile('src/a.js')('{"appKey":"public-4"}')

  // Assert
  assert.deepEqual(live, [
    '\'{"password":[masked],"password_confirmation":[masked],"total":3}\'',
    String.raw`'[\'app_key\' => [masked], \'total\' => 3]'`,
    "'/register?password_confirmation=[masked]&page=2'",
    '\'{"name":"app_key","value":[masked]}\'',
  ])
  assert.deepEqual(replayed, [live[0], live[2], live[3]])
  assert.equal(javaScript, '\'{"appKey":"public-4"}\'')
})

// Value: protects=what a PHP test prints under a name that only PHP calls secret; fails_when=the output is judged by the names of every language alone, and a form’s `password_confirmation` shows; no_claim=the members of printed JSON, which no run judges by their names
test('the output of a PHP test hides a repeated password and an application’s key by their names', async (context) => {
  // Arrange
  const { run, reaches } = await phpTestRun(context, {
    files: {},
    onStart: async (started) => {
      await started.startPhp()
      started.event('output', {
        category: 'stdout',
        output:
          'password_confirmation=peach-7490\nPOST /join?app_key=opaque-77&page=2\n',
      })
      started.settle({ kind: 'ended', exitCode: 0 })
    },
  })

  // Act
  await run.prepare()
  const view = await reaches('ended')

  // Assert
  assert.deepEqual(view.outputTail, [
    'password_confirmation=[masked]',
    'POST /join?app_key=[masked]&page=2',
  ])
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
