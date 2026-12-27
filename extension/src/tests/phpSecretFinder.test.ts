import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

import { createKnownValueMaskStage } from '../utils/createKnownValueMaskStage'
import { PhpSecretFinder } from '../utils/phpSecretFinder'

import { manualTimer } from './utils/manualTimer'
import { NO_PHP } from './utils/phpOnThisMachine'

/** Passwords of which each holds signs that PHP writes in several ways; the first three were shown once. */
const PASSWORDS = [
  'pássword123',
  'summer&<88',
  "blue'river&9",
  `pw/1+2 é~"it's"*<&>\\\u2028!`,
  String.raw`C:\new\tab\x41`,
  '100%41&lt;5%',
  '\u{1F375} tea\u{1F375} time',
  'fjord-fjäll',
  '日本語のパスワード',
  'line one\nline two\t!',
]

/** Writes each password as PHP does with every flag by itself and with several, and that once more in JSON, in HTML, in an address and in a trace. */
const PROGRAM = `
$json = [0, JSON_HEX_TAG, JSON_HEX_AMP, JSON_HEX_APOS, JSON_HEX_QUOT, JSON_UNESCAPED_SLASHES, JSON_UNESCAPED_UNICODE,
  JSON_HEX_TAG | JSON_UNESCAPED_UNICODE, JSON_HEX_AMP | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES];
$quotes = [ENT_QUOTES, ENT_COMPAT, ENT_NOQUOTES];
$kinds = [ENT_HTML401, ENT_XML1, ENT_XHTML, ENT_HTML5];
$ways = [];
foreach ($json as $flags) $ways["json_encode $flags"] = fn($s) => json_encode($s, $flags);
foreach ($quotes as $q) foreach ($kinds as $k) {
  $ways["htmlspecialchars $q $k"] = fn($s) => htmlspecialchars($s, $q | $k);
  $ways["htmlentities $q $k"] = fn($s) => htmlentities($s, $q | $k);
}
$ways['urlencode'] = urlencode(...);
$ways['rawurlencode'] = rawurlencode(...);
$ways['addslashes'] = addslashes(...);
$ways['preg_quote'] = fn($s) => preg_quote($s, '/');
$ways['addcslashes'] = fn($s) => addcslashes($s, "\\177..\\377");
$ways['getTraceAsString'] = function ($s) {
  $trace = (fn($argument) => (new Exception)->getTraceAsString())($s);
  return substr($trace, strpos($trace, "('") + 2, strpos($trace, "')\\n") - strpos($trace, "('") - 2);
};
$outer = ['json_encode 0', 'htmlspecialchars ' . ENT_QUOTES . ' ' . ENT_HTML5, 'urlencode', 'getTraceAsString'];
$written = [];
foreach (json_decode(stream_get_contents(STDIN)) as $password) foreach ($ways as $way => $write) {
  $once = $write($password);
  $written[] = [$password, $way, "<$once>"];
  foreach ($outer as $other) $written[] = [$password, "$other of $way", '<' . $ways[$other]($once) . '>'];
}
echo json_encode($written);`

// Value: protects=a password of the project however PHP wrote it: each flag of json_encode and htmlspecialchars by itself, a trace that escapes bytes, and one of them inside another; fails_when=a character of it has a form of its own that nobody listed, and the rest can be read back; no_claim=a secret that was changed as a whole, as by base64_encode, and an application that writes every letter as an entity
test(
  'a password is hidden in each form that PHP’s own functions write, also in one inside another',
  { skip: NO_PHP },
  () => {
    // Arrange
    const written: Array<[password: string, way: string, text: string]> =
      JSON.parse(
        execFileSync(
          'php',
          [
            '-n',
            '-d',
            'zend.exception_ignore_args=0',
            '-d',
            'zend.exception_string_param_max_len=1000',
            '-r',
            PROGRAM,
          ],
          { input: JSON.stringify(PASSWORDS), encoding: 'utf8' },
        ),
      )
    /** The quotes that a function writes around a text, in the forms of another. */
    const onlyQuotes =
      /^<(?:\\*"|&quot;|%22){0,2}\[masked\](?:\\*"|&quot;|%22){0,2}>$/

    // Act
    const shown = written.filter(
      ([password, , text]) =>
        !onlyQuotes.test(new PhpSecretFinder([password]).mask(text)),
    )

    // Assert
    assert.equal(written.length, 1_950)
    assert.deepEqual(shown, [])
  },
)

// Value: protects=the same on a machine without PHP, with the texts PHP 8.5 wrote; fails_when=one sign of a password is escaped and the next is not, or a byte is written as \xC3, and the password stays readable; no_claim=which function wrote it
test('a password of which PHP escaped some signs and left others is hidden', () => {
  // Arrange
  const finder = new PhpSecretFinder(PASSWORDS)
  const texts = [
    String.raw`Login->check('p\xC3\xA1ssword123')`,
    String.raw`{"x":"summer&\u003C88"}`,
    'blue&apos;river&amp;9',
    'p&aacute;ssword123 p&#225;ssword123 p&#xe1;ssword123 p%C3%A1ssword123',
    String.raw`"{\"x\":\"p\\u00e1ssword123\"}"`,
  ]

  // Act
  const shown = texts.map(finder.mask)

  // Assert
  assert.deepEqual(shown, [
    "Login->check('[masked]')",
    '{"x":"[masked]"}',
    '[masked]',
    '[masked] [masked] [masked] [masked]',
    String.raw`"{\"x\":\"[masked]\"}"`,
  ])
})

// Value: protects=the values a learner came to see beside a password; fails_when=a text that only resembles a secret is hidden: another sign, a letter more or less inside, a longer escape; no_claim=a text that is the secret but for its backslashes
test('a text that is another one than the password stays readable', () => {
  // Arrange
  const finder = new PhpSecretFinder(['summer&<88', 'pass-word-1'])
  const texts = [
    'summer&>88',
    'summer&lt;88',
    String.raw`summer&\u003E88`,
    'pass word 1',
    'password1',
    'pass-ward-1',
    '100% of &c. \\ + %',
  ]

  // Act
  const shown = texts.map(finder.mask)

  // Assert
  assert.deepEqual(shown, texts)
})

// Value: protects=a password in the beginning that a trace of PHP or a report of PHPUnit shows, cut in the middle of an escaped character too; fails_when=the first 15 bytes of an argument stay readable because one of them is written as \xC3; no_claim=a cut shorter than 8 characters
test('the beginning of a password that a trace cut is hidden when it holds escapes', () => {
  // Arrange
  const finder = new PhpSecretFinder(['pássword-of-thé-shop-1234567'])

  // Act
  const shown = [
    String.raw`Db->open('p\xC3\xA1ssword-of-t...')`,
    String.raw`Db->open('p\xC3\xA1ssword-of-th\xC3...')`,
    String.raw`"p\u00e1ssword-of-th\u00e9...1234567"`,
    'p&aacute;ss... is too short',
  ].map(finder.mask)

  // Assert
  assert.deepEqual(shown, [
    "Db->open('[masked]')",
    "Db->open('[masked]')",
    '"[masked]"',
    'p&aacute;ss... is too short',
  ])
})

// Value: protects=output that comes in pieces: a password divided inside of an escape is hidden whole, and everything else is shown at once; fails_when=half of an escape or of the password is shown, or a line without a secret waits; no_claim=how long a real channel stays silent
test('a password that two chunks of output divide, also inside of an escape, is hidden, and other output does not wait', () => {
  // Arrange
  const clock = manualTimer()
  const stage = createKnownValueMaskStage(
    new PhpSecretFinder(['pássword123', 'pássword123-and-more']),
    clock.timer,
  )

  // Act
  const pieces = [
    stage.write('OK (3 tests)\n'),
    stage.write(String.raw`first p\xC`),
    stage.write(String.raw`3\xA1ssword123!`),
    stage.write(' then pás'),
  ]
  clock.fire()
  pieces.push(
    stage.write('sword'),
    stage.write('123-and-'),
    stage.write('more, last p'),
  )
  const end = stage.end()

  // Assert
  assert.deepEqual(pieces, [
    'OK (3 tests)\n',
    'first ',
    '[masked]!',
    ' then ',
    '[masked]',
    '[masked]',
    '[masked], last ',
  ])
  assert.deepEqual(clock.released, ['[masked]'])
  assert.equal(end, '[masked]')
})

// Value: protects=the editor while a test prints a long text: the time grows with the text and not with the number of ways to read it; fails_when=signs that can be read in two ways are tried in every combination, or each one reads the rest of the text again; no_claim=the speed of a machine, so the bound is wide: a text this long takes a tenth of a second
test('a long text of signs that can each be read in several ways is read once', () => {
  // Arrange
  const finder = new PhpSecretFinder([
    '\\'.repeat(12) + 'x',
    '&amp;'.repeat(4) + 'x',
    '%25'.repeat(8) + 'x',
    'a+'.repeat(20) + 'x',
    `${'0'.repeat(64)}1`,
    ...PASSWORDS,
  ])
  const texts = [
    '\\',
    '&amp;',
    '%25',
    '%2525',
    'a+',
    '0',
    '\\/',
    '\\u0061',
    '&',
  ]

  // Act
  const startedAt = performance.now()
  const found = texts.map(
    (sign) =>
      finder.find(sign.repeat(Math.ceil(262_144 / sign.length))).ranges.length,
  )
  const elapsedMs = performance.now() - startedAt

  // Assert
  assert.deepEqual(found, [0, 0, 0, 0, 0, 0, 0, 0, 0])
  // gstack-timing-ok: the bound is the contract; the nine texts take about a second, and reading every combination would take hours
  assert.ok(elapsedMs < 30_000, `took ${Math.round(elapsedMs)} ms`)
})
