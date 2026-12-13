import assert from 'node:assert/strict'
import { test } from 'node:test'

import { OUTPUT_REDACTION_HOLD_LIMIT_CHARS } from '../constants'
import { createOutputRedactor } from '../utils/createOutputRedactor'
import { redactSecretText } from '../utils/redactSecretText'

// Credential-shaped fixtures are joined at run time, so this file holds no literal a secret scanner takes for a real credential.
/** A GitHub-shaped token: the prefix and 24 characters. */
const GITHUB_TOKEN = ['ghp', 'pw'.repeat(12)].join('_')
/** An OpenAI-style key: `sk-` and 20 characters. */
const OPENAI_KEY = ['sk', 'pw'.repeat(10)].join('-')
/** A JSON Web Token: three dot-joined segments, the first two starting `eyJ`. */
const JSON_WEB_TOKEN = ['eyJhbGciOi', 'eyJzdWIiOi', 'c2lnbmF0dXJl'].join('.')
/** An AWS access key shape: `AKIA` and 16 capitals. */
const AWS_KEY = ['AKIA', 'PW'.repeat(8)].join('')
/** A private-key block with a one-line body. */
const PRIVATE_KEY = [
  ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
  'QUJDREVG',
  ['-----END', 'PRIVATE KEY-----'].join(' '),
].join('\n')
/** A green color code, as a test runner writes it before a result. */
const GREEN = '\u001b[32m'
/** The color code that resets the terminal's colors. */
const RESET = '\u001b[0m'

/**
 * Feeds chunks to a fresh output redactor and returns everything it released, what it held until the end included.
 * @param chunks - The writes of one channel, in order.
 * @returns The released text.
 * @example releaseAll(['using g', 'hp_…\n']) // => 'using [masked]\n'
 */
function releaseAll(chunks: readonly string[]): string {
  const redactor = createOutputRedactor()
  return chunks.map((chunk) => redactor.write(chunk)).join('') + redactor.end()
}

// protects=a token whose first character came in an earlier write than the rest reaches no output terminal or saved output, for every token shape the redactor masks (GitHub, OpenAI-style, JWT, AWS, a `Bearer` value in capitals, a private-key block), and reads as it reads when written whole; fails_when=the redactor releases a trailing run that shows only one character of a secret's start (or two of a `Bearer` word in another letter case), so the rest is judged without it; no_claim=a token that a whitespace character splits, which is no token
test('a token whose first character came in an earlier write reads masked, as when it is written whole', () => {
  // Arrange
  const splits: Array<{ chunks: string[]; expected: string }> = [
    {
      chunks: ['using g', `${GITHUB_TOKEN.slice(1)} accepted\n`],
      expected: 'using [masked] accepted\n',
    },
    {
      chunks: ['key s', `${OPENAI_KEY.slice(1)}\n`],
      expected: 'key [masked]\n',
    },
    {
      chunks: ['jwt e', `${JSON_WEB_TOKEN.slice(1)}\n`],
      expected: 'jwt [masked]\n',
    },
    { chunks: ['aws A', `${AWS_KEY.slice(1)}\n`], expected: 'aws [masked]\n' },
    {
      chunks: ['auth: BE', 'ARER abcdefgh12345\n'],
      expected: 'auth: BEARER [masked]\n',
    },
    {
      chunks: ['pem: -', `${PRIVATE_KEY.slice(1)}\nnext\n`],
      expected: 'pem: [masked]\nnext\n',
    },
  ]

  // Act
  const results = splits.map(({ chunks, expected }) => ({
    split: releaseAll(chunks),
    whole: releaseAll([chunks.join('')]),
    expected,
  }))

  // Assert
  for (const { split, whole, expected } of results) {
    assert.equal(split, expected)
    assert.equal(whole, expected)
  }
})

// protects=the word rule every output terminal and saved output follows: text up to and including the last whitespace character shows at once, the word after it shows once a blank, a line break or the stream's end completes it; fails_when=a write that ends inside a word is released, which is what lets a token's first character through, or a held word is lost; no_claim=the delay of a word, accepted: it can move behind later output of the other channel or a debugger stop
test('a word shows once a blank, a line break or the end of the output completes it', () => {
  // Arrange
  const redactor = createOutputRedactor()

  // Act
  const beforeTheBlank = redactor.write('step 1 of 3: load')
  const stillInTheWord = redactor.write('ing')
  const atTheBlank = redactor.write(' done')
  const atTheLineBreak = redactor.write('!\nready ')
  const atTheEnd = redactor.write('now') + redactor.end()

  // Assert
  assert.equal(beforeTheBlank, 'step 1 of 3: ')
  assert.equal(stillInTheWord, '')
  assert.equal(atTheBlank, 'loading ')
  assert.equal(atTheLineBreak, 'done!\nready ')
  assert.equal(atTheEnd, 'now')
})

// protects=a token a test prints right after a color code reads masked in the output terminal while the color codes stay, so the terminal keeps its colors; fails_when=the token rule's left boundary reads the `m` that ends `ESC[32m` as a letter of the token's word; no_claim=a token whose color changes halfway (the Rust tail's own stricter rule)
test('a token right after a color code reads masked in the output and the color codes stay', () => {
  // Arrange
  const line = `token: ${GREEN}${GITHUB_TOKEN}${RESET}\n`

  // Act
  const released = releaseAll([line])

  // Assert
  assert.equal(released, `token: ${GREEN}[masked]${RESET}\n`)
})

// protects=whole-text masking (errors, diagnostics, captured values) reads the end of a terminal escape sequence as a word's start for every token shape: a control sequence, one with a long parameter list, a two-part escape ending in a capital; the sequences stay; a token joined to a letter with no sequence between stays the word it is; fails_when=any token rule keeps its old left boundary, so the sequence's last character hides the token, or the boundary accepts a plain letter; no_claim=shapes of Cookie and Authorization lines, which have their own rules
test('every token shape right after a terminal escape sequence is masked in whole text and the sequence stays', () => {
  // Arrange
  const longParameters = `\u001b[${'0;'.repeat(33)}32m`
  const cases: Array<{ text: string; expected: string }> = [
    { text: `${GREEN}${GITHUB_TOKEN}`, expected: `${GREEN}[masked]` },
    { text: `\u001b[1;31m${OPENAI_KEY}`, expected: '\u001b[1;31m[masked]' },
    { text: `${RESET}${JSON_WEB_TOKEN}`, expected: `${RESET}[masked]` },
    { text: `\u001b(B${AWS_KEY}`, expected: '\u001b(B[masked]' },
    {
      text: '\u001b[1mBearer abcdefgh12345',
      expected: '\u001b[1mBearer [masked]',
    },
    {
      text: `\u001b[4mpostgres://app:${'hunter2'}@db/x`,
      expected: '\u001b[4mpostgres://app:[masked]@db/x',
    },
    {
      text: `${longParameters}${GITHUB_TOKEN}`,
      expected: `${longParameters}[masked]`,
    },
    { text: `x${GITHUB_TOKEN}`, expected: `x${GITHUB_TOKEN}` },
  ]

  // Act
  const masked = cases.map(({ text }) => redactSecretText(text))

  // Assert
  assert.deepEqual(
    masked,
    cases.map(({ expected }) => expected),
  )
})

// protects=a `Bearer` value that a test prints after a colored `Bearer` word, with the write ending at the blank, reads masked; fails_when=the hold of a trailing `Bearer` word keeps its old left boundary, so the colored word is released and its value is judged alone; no_claim=a value shorter than 8 characters, which is no token
test('a Bearer value after a colored Bearer word split at the blank reads masked', () => {
  // Arrange
  const chunks = ['auth \u001b[1mBearer ', 'abcdefgh12345\n']

  // Act
  const released = releaseAll(chunks)

  // Assert
  assert.equal(released, 'auth \u001b[1mBearer [masked]\n')
})

// protects=a write that ends inside a control sequence whose intermediate is a blank (`ESC[ ` of `ESC[ A`) does not end a word there, so the token right after the sequence reads masked; fails_when=the word rule releases the text up to the sequence's blank, so the next write sees the token after a bare letter; no_claim=operating system commands, whose text holds no token rule
test('a token right after a control sequence with a blank inside reads masked when a write ends at the blank', () => {
  // Arrange
  const chunks = ['x \u001b[ ', `A${GITHUB_TOKEN}\n`]

  // Act
  const released = releaseAll(chunks)

  // Assert
  assert.equal(released, 'x \u001b[ A[masked]\n')
})

// protects=a colored token that is the last thing of the output, with no blank or line break after it, reads masked at the stream's end and the color reset after it stays, so the terminal's colors end as the test wrote them; fails_when=the end-of-stream mask does not see the token after the color code, or drops the reset with the token; no_claim=an over-long token that fails closed before the end (its drop removes what follows it up to the next blank)
test('a colored token at the end of the output reads masked and its color reset stays', () => {
  // Arrange
  const chunks = [`${GREEN}${GITHUB_TOKEN}${RESET}`]

  // Act
  const released = releaseAll(chunks)

  // Assert
  assert.equal(released, `${GREEN}[masked]${RESET}`)
})

// protects=when a run without blanks outgrows the hold, the carry it keeps never starts inside a color code, so a token cut after its first character right after a long color code still reads masked; fails_when=the carry starts inside the sequence, so the next write sees the token after the sequence's last letter without the sequence; no_claim=a sequence longer than the hold itself
test('a token cut after its first character right after a long color code at the end of an over-long run reads masked', () => {
  // Arrange
  const truecolor = '\u001b[38;2;255;255;255m'
  const padding = '-'.repeat(OUTPUT_REDACTION_HOLD_LIMIT_CHARS - 2)
  const chunks = [`${padding}${truecolor}g`, `${GITHUB_TOKEN.slice(1)}\n`]

  // Act
  const released = releaseAll(chunks)

  // Assert
  assert.equal(released, `${padding}${truecolor}[masked]\n`)
})

// protects=a private-key header whose BEGIN marker ends a word longer than the hold drops the key's body: the overflow opens a block from its last BEGIN marker, wherever it stands; fails_when=only an overflow that starts with the marker opens a block, so the word is dropped as a token up to the label's blank and the body after it is released; no_claim=a certificate header in the same place, which is dropped the same way (shows less)
test('a private-key header that ends an over-long word drops the key body', () => {
  // Arrange
  const chunks = [
    `${'x'.repeat(OUTPUT_REDACTION_HOLD_LIMIT_CHARS + 1)}-----BEGIN`,
    ` ${PRIVATE_KEY.slice('-----BEGIN '.length)}\nnext\n`,
  ]

  // Act
  const released = releaseAll(chunks)

  // Assert
  assert.equal(released, '[masked]\nnext\n')
})
