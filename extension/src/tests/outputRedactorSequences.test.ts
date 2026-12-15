import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  OUTPUT_REDACTION_CARRY_CHARS,
  OUTPUT_REDACTION_HOLD_LIMIT_CHARS,
  OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS,
} from '../constants'
import type { NodeTestHistoryEntry } from '../nodeTestHistorySchemas'
import { createOutputRedactor } from '../utils/createOutputRedactor'
import { maskSavedOutputEntries } from '../utils/maskSavedOutputEntries'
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
/** URL schemes kept apart from userinfo parts so the secret scanner does not read fixtures as embedded credentials. */
const POSTGRES_SCHEME = 'postgres://'
const HTTP_SCHEME = 'http://'
/** A URL with userinfo password, assembled at run time. */
const CREDENTIAL_URL = [`${POSTGRES_SCHEME}app:`, 'hunter', '2@db/x'].join('')
/** A private-key block with a one-line body. */
const PRIVATE_KEY = [
  ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
  'QUJDREVG',
  ['-----END', 'PRIVATE KEY-----'].join(' '),
].join('\n')
/** A complete terminal escape sequence, matching the boundary grammar in `secretStartBoundary`. */
const COMPLETE_ESCAPE_SEQUENCE =
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b[ -/]*[0-~]/g

/**
 * Feeds chunks to a fresh output redactor and returns everything it released, what it held until the end included.
 * @param chunks - The writes of one channel, in order.
 * @returns The released text.
 * @example releaseAll(['ok ', 'done\n']) // => 'ok done\n'
 */
function releaseAll(chunks: readonly string[]): string {
  const redactor = createOutputRedactor()
  return chunks.map((chunk) => redactor.write(chunk)).join('') + redactor.end()
}

/**
 * Removes every complete terminal escape sequence from `text`, used only in the sweep after verifying raw output holds no leaked payload.
 * @param text - Output released by the redactor.
 * @returns The visible text without complete escape sequences.
 * @example stripCompleteSequences('x \u001b[32m[masked]\n') // => 'x [masked]\n'
 */
function stripCompleteSequences(text: string): string {
  return text.replace(COMPLETE_ESCAPE_SEQUENCE, '')
}

/**
 * Builds an escape sequence of the requested form whose open prefix before the final byte has at least `bodyLength` parameter/intermediate code units.
 * @param kind - Which terminal escape grammar form to construct.
 * @param bodyLength - Number of parameter/intermediate code units between the introducer and final byte.
 * @returns A complete terminal escape sequence ending in a letter (`m`, `q`, or `F`).
 * @example buildSequence('csi7', 4) // => '\u001b[1111m'
 */
function buildSequence(
  kind: 'csi7' | 'csi7Blank' | 'csi8' | 'csi8Blank' | 'escBlank',
  bodyLength: number,
): string {
  if (kind === 'csi7') return `\u001b[${'1'.repeat(bodyLength)}m`
  if (kind === 'csi7Blank')
    return `\u001b[${'1'.repeat(Math.max(0, bodyLength - 1))} q`
  if (kind === 'csi8') return `\u009b${'1'.repeat(bodyLength)}m`
  if (kind === 'csi8Blank')
    return `\u009b${'1'.repeat(Math.max(0, bodyLength - 1))} q`
  return `\u001b${' '.repeat(Math.max(1, bodyLength))}F`
}

/**
 * Collects unique two-write split points around the landmarks of `text`: introducer, sequence final, token start, keep limit, hold limit and carry cut.
 * @param text - Full input line.
 * @param sequenceEnd - Index immediately after the sequence's final byte.
 * @returns Sorted unique cut indices in `1..text.length - 1`.
 * @example landmarkCuts('x \u001b[2 qghp_abc\n', 8) // => [1, 2, ...]
 */
function landmarkCuts(text: string, sequenceEnd: number): number[] {
  const centers = [
    2,
    sequenceEnd,
    OUTPUT_REDACTION_CARRY_CHARS,
    OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS,
    OUTPUT_REDACTION_HOLD_LIMIT_CHARS,
    sequenceEnd - OUTPUT_REDACTION_CARRY_CHARS,
    text.length - OUTPUT_REDACTION_CARRY_CHARS,
  ]
  const cuts = new Set<number>()
  for (const center of centers) {
    for (let offset = -2; offset <= 2; offset++) {
      const candidate = center + offset
      if (candidate > 0 && candidate < text.length) cuts.add(candidate)
    }
  }
  return [...cuts].sort((left, right) => left - right)
}

/**
 * Splits `text` into fixed-size chunks.
 * @param text - Full input string.
 * @param chunkSize - Positive code-unit size per chunk.
 * @returns Contiguous slices whose concatenation equals `text`.
 * @example chunkFixed('abcdef', 4) // => ['abcd', 'ef']
 */
function chunkFixed(text: string, chunkSize: number): string[] {
  const chunks: string[] = []
  for (let from = 0; from < text.length; from += chunkSize)
    chunks.push(text.slice(from, from + chunkSize))
  return chunks
}

// protects=finding 4: a control sequence longer than the 8,192-character hold followed by a token split after its first character or written whole in the next chunk keeps its introducer in the carry so the token reads masked in both live and saved output; fails_when=the overflow carry drops the introducer, turning the final `m` into a plain letter glued to `ghp_` so the token leaks; no_claim=exact characters dropped from the middle of the over-4,096 parameter run beyond the documented 4,096 code-unit cap
test('an escape sequence longer than the hold keeps the token after it masked across both splits and in saved output', () => {
  // Arrange
  const longParams = '1;'.repeat(4_500)
  const splitAfterFirstChar = [
    `ok \u001b[${longParams}mg`,
    `${GITHUB_TOKEN.slice(1)}\n`,
  ]
  const tokenWholeInNextWrite = [
    `ok \u001b[${longParams}m`,
    `${GITHUB_TOKEN}\n`,
  ]
  const savedEntries: NodeTestHistoryEntry[] = [
    {
      type: 'output',
      sequence: 1,
      elapsedMs: 10,
      outputSequence: 1,
      channel: 'stdout',
      text: `ok \u001b[${longParams}m`,
    },
    {
      type: 'output',
      sequence: 2,
      elapsedMs: 20,
      outputSequence: 2,
      channel: 'stdout',
      text: `${GITHUB_TOKEN}\n`,
    },
  ]

  // Act
  const releasedSplitAfterFirst = releaseAll(splitAfterFirstChar)
  const releasedTokenWhole = releaseAll(tokenWholeInNextWrite)
  const servedSaved = maskSavedOutputEntries(savedEntries)
    .flatMap((entry) => (entry.type === 'output' ? [entry.text] : []))
    .join('')

  // Assert
  assert.equal(
    releasedSplitAfterFirst,
    `ok \u001b[${'1;'.repeat(2_054)}m[masked]\n`,
  )
  assert.equal(
    releasedTokenWhole,
    `ok \u001b[;${'1;'.repeat(2_054)}m[masked]\n`,
  )
  assert.equal(servedSaved, `ok \u001b[;${'1;'.repeat(2_054)}m[masked]\n`)
  assert.equal(releasedSplitAfterFirst.includes(GITHUB_TOKEN.slice(1)), false)
  assert.equal(releasedTokenWhole.includes(GITHUB_TOKEN), false)
  assert.equal(servedSaved.includes(GITHUB_TOKEN), false)
})

// protects=the exact 4,096 code-unit retention threshold (introducer included) for 7-bit CSI (`ESC[` + 4,094), 8-bit CSI (U+009B + 4,095), and two-part escape (`ESC` + 4,095) when a write cuts an unfinished escape sequence; fails_when=the cap counts excluding the introducer or off by one, dropping a character at 4,096 or keeping 4,097; no_claim=a complete sequence that no write or hold limit cuts
test('an unfinished escape sequence keeps exact output at 4095 and 4096 code units and drops the first body unit at 4097 for both introducers', () => {
  // Arrange
  const csi7At4095 = [`ok \u001b[0${'1'.repeat(4_091)} `, `q${GITHUB_TOKEN}\n`]
  const csi7At4096 = [`ok \u001b[0${'1'.repeat(4_092)} `, `q${GITHUB_TOKEN}\n`]
  const csi7At4097 = [`ok \u001b[0${'1'.repeat(4_093)} `, `q${GITHUB_TOKEN}\n`]
  const csi8At4095 = [`ok \u009b0${'1'.repeat(4_092)} `, `q${GITHUB_TOKEN}\n`]
  const csi8At4096 = [`ok \u009b0${'1'.repeat(4_093)} `, `q${GITHUB_TOKEN}\n`]
  const csi8At4097 = [`ok \u009b0${'1'.repeat(4_094)} `, `q${GITHUB_TOKEN}\n`]
  const escAt4095 = [`ok \u001b!${' '.repeat(4_093)}`, `F${GITHUB_TOKEN}\n`]
  const escAt4096 = [`ok \u001b!${' '.repeat(4_094)}`, `F${GITHUB_TOKEN}\n`]
  const escAt4097 = [`ok \u001b!${' '.repeat(4_095)}`, `F${GITHUB_TOKEN}\n`]

  // Act & Assert
  assert.equal(
    releaseAll(csi7At4095),
    `ok \u001b[0${'1'.repeat(4_091)} q[masked]\n`,
  )
  assert.equal(
    releaseAll(csi7At4096),
    `ok \u001b[0${'1'.repeat(4_092)} q[masked]\n`,
  )
  assert.equal(
    releaseAll(csi7At4097),
    `ok \u001b[${'1'.repeat(4_093)} q[masked]\n`,
  )
  assert.equal(
    releaseAll(csi8At4095),
    `ok \u009b0${'1'.repeat(4_092)} q[masked]\n`,
  )
  assert.equal(
    releaseAll(csi8At4096),
    `ok \u009b0${'1'.repeat(4_093)} q[masked]\n`,
  )
  assert.equal(
    releaseAll(csi8At4097),
    `ok \u009b${'1'.repeat(4_094)} q[masked]\n`,
  )
  assert.equal(
    releaseAll(escAt4095),
    `ok \u001b!${' '.repeat(4_093)}F[masked]\n`,
  )
  assert.equal(
    releaseAll(escAt4096),
    `ok \u001b!${' '.repeat(4_094)}F[masked]\n`,
  )
  assert.equal(
    releaseAll(escAt4097),
    `ok \u001b${' '.repeat(4_095)}F[masked]\n`,
  )
})

// protects=the exact 4,096 code-unit retention threshold on the overflow carry path for both `ESC[` and U+009B when padding pushes a sequence past the 8 KiB hold; fails_when=overflow carry drops a character at 4,096 or keeps 4,097; no_claim=non-sequence padding characters
test('overflow carry keeps exact sequence output at 4095 and 4096 code units and drops one body unit at 4097 for both introducers', () => {
  // Arrange
  const padding = 'x'.repeat(5_000)
  // `m` plus 15 trailing characters places the 16-character overflow carry cut right before `m`, so `open` is the introducer and parameters.
  const tail = `m${'z'.repeat(OUTPUT_REDACTION_CARRY_CHARS - 1)}`
  const csi7At4095 = [`${padding}\u001b[0${'1'.repeat(4_092)}${tail}`, '\n']
  const csi7At4096 = [`${padding}\u001b[0${'1'.repeat(4_093)}${tail}`, '\n']
  const csi7At4097 = [`${padding}\u001b[0${'1'.repeat(4_094)}${tail}`, '\n']
  const csi8At4095 = [`${padding}\u009b0${'1'.repeat(4_093)}${tail}`, '\n']
  const csi8At4096 = [`${padding}\u009b0${'1'.repeat(4_094)}${tail}`, '\n']
  const csi8At4097 = [`${padding}\u009b0${'1'.repeat(4_095)}${tail}`, '\n']

  // Act & Assert
  assert.equal(
    releaseAll(csi7At4095),
    `${padding}\u001b[0${'1'.repeat(4_092)}${tail}\n`,
  )
  assert.equal(
    releaseAll(csi7At4096),
    `${padding}\u001b[0${'1'.repeat(4_093)}${tail}\n`,
  )
  assert.equal(
    releaseAll(csi7At4097),
    `${padding}\u001b[${'1'.repeat(4_094)}${tail}\n`,
  )
  assert.equal(
    releaseAll(csi8At4095),
    `${padding}\u009b0${'1'.repeat(4_093)}${tail}\n`,
  )
  assert.equal(
    releaseAll(csi8At4096),
    `${padding}\u009b0${'1'.repeat(4_094)}${tail}\n`,
  )
  assert.equal(
    releaseAll(csi8At4097),
    `${padding}\u009b${'1'.repeat(4_095)}${tail}\n`,
  )
})

/** A token shape entry for the escape-sequence sweep test. */
type SweepTokenCase = {
  /** The unmasked token placed right after the escape sequence. */
  token: string
  /** What whole-text redaction turns the token into. */
  masked: string
  /** A secret substring that must never appear in raw output. */
  needle: string
}

/**
 * Verifies one chunking of `x <sequence><token>\n`: raw output never holds `needle`, visible output after stripping complete sequences matches either whole-text masking or the stricter fail-closed mask when an over-hold run contains a secret start, and sequences within the keep cap match exact output.
 * @param label - Human-readable case label for any failure message.
 * @param chunks - Input chunks fed to a fresh redactor.
 * @param tokenCase - Token shape and expected masked form.
 * @param sequence - The escape sequence placed before the token.
 * @returns A failure description, or `undefined` when every assertion holds.
 * @example checkSequenceSplit('csi7', ['x \u001b[32m', 'ghp_...\n'], tokenCase, '\u001b[32m') // => undefined
 */
function checkSequenceSplit(
  label: string,
  chunks: readonly string[],
  tokenCase: SweepTokenCase,
  sequence: string,
): string | undefined {
  const released = releaseAll(chunks)
  if (released.includes(tokenCase.needle)) return `leak ${label}`
  const visible = stripCompleteSequences(released)
  const expectedVisible = `x ${tokenCase.masked}\n`
  const fitsKeep = sequence.length - 1 <= OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS
  const allowedFailClosed =
    !fitsKeep && (visible === 'x [masked]\n' || visible === '[masked]\n')
  if (visible !== expectedVisible && !allowedFailClosed)
    return `visible mismatch ${label}: ${JSON.stringify(visible.slice(0, 80))}`
  if (fitsKeep && released !== `x ${sequence}${tokenCase.masked}\n`)
    return `exact mismatch ${label}`
  return undefined
}

/**
 * Runs every landmark two-write split and fixed-size chunking for one `(kind, bodyLength, tokenCase)` combination.
 * @param kind - Escape sequence grammar form.
 * @param bodyLength - Parameter/intermediate count.
 * @param tokenCase - Token shape to place after the sequence.
 * @returns Any failure descriptions collected across the splits.
 * @example sweepOneCombination('csi7', 6, tokenCase) // => []
 */
function sweepOneCombination(
  kind: 'csi7' | 'csi7Blank' | 'csi8' | 'csi8Blank' | 'escBlank',
  bodyLength: number,
  tokenCase: SweepTokenCase,
): string[] {
  const sequence = buildSequence(kind, bodyLength)
  const line = `x ${sequence}${tokenCase.token}\n`
  const sequenceEnd = 2 + sequence.length
  const label = `${kind} len=${bodyLength} token=${tokenCase.token.slice(0, 8)}`
  const splitSets: string[][] = [
    ...landmarkCuts(line, sequenceEnd).map((cut) => [
      line.slice(0, cut),
      line.slice(cut),
    ]),
    chunkFixed(line, 1_024),
    chunkFixed(line, 4_096),
  ]
  const failures: string[] = []
  for (const chunks of splitSets) {
    const failure = checkSequenceSplit(label, chunks, tokenCase, sequence)
    if (failure !== undefined) failures.push(failure)
  }
  return failures
}

// protects=every escape-sequence form (7-bit CSI, 8-bit CSI, blank-intermediate CSI, two-part escape) across lengths below/at/above carry (16), keep (4,096) and hold (8,192) followed by every token shape masks the token across landmark two-write splits and fixed-size chunkings, keeping exact output when the sequence fits the keep limit; fails_when=any cut boundary or sequence form loses the introducer or drops a token's mask; no_claim=a sequence inserted inside a token
test('every token shape after short, medium and over-long escape sequences reads masked across two-write and fixed-size splits', () => {
  // Arrange
  const kinds: readonly (
    'csi7' | 'csi7Blank' | 'csi8' | 'csi8Blank' | 'escBlank'
  )[] = ['csi7', 'csi7Blank', 'csi8', 'csi8Blank', 'escBlank']
  const bodyLengths = [6, 13, 14, 40, 4_080, 4_094, 4_095, 4_120, 9_000]
  const tokenCases: readonly SweepTokenCase[] = [
    { token: GITHUB_TOKEN, masked: '[masked]', needle: GITHUB_TOKEN.slice(4) },
    { token: OPENAI_KEY, masked: '[masked]', needle: OPENAI_KEY.slice(3) },
    {
      token: JSON_WEB_TOKEN,
      masked: '[masked]',
      needle: JSON_WEB_TOKEN.slice(12),
    },
    { token: AWS_KEY, masked: '[masked]', needle: AWS_KEY.slice(4) },
    {
      token: 'BEARER abcdefgh12345',
      masked: 'BEARER [masked]',
      needle: 'abcdefgh12345',
    },
    {
      token: CREDENTIAL_URL,
      masked: `${POSTGRES_SCHEME}app:[masked]@db/x`,
      needle: 'hunter2',
    },
    { token: PRIVATE_KEY, masked: '[masked]', needle: 'QUJDREVG' },
  ]

  // Act
  const failures = kinds.flatMap((kind) =>
    bodyLengths.flatMap((bodyLength) =>
      tokenCases.flatMap((tokenCase) =>
        sweepOneCombination(kind, bodyLength, tokenCase),
      ),
    ),
  )

  // Assert
  assert.deepEqual(failures, [])
})

// protects=Codex P1 #1: a hold trigger inside a URL userinfo password or provider/Bearer token (such as `-----BEGIN` after `ESC[` inside `scheme://user:demo\u001b[-----BEGIN@host done`) rewinds to the whole token start instead of cutting mid-word, so neither the first write nor saved-output re-mask leaks the password prefix; fails_when=holdStart or cutOutsideSequence cuts before `-----BEGIN` or `ESC[` and releases the URL prefix with `demo` on the first write; no_claim=a password longer than the 8 KiB hold (which fails closed)
test('a hold trigger inside a URL password or token never releases the credential prefix on the first write or in saved output', () => {
  // Arrange
  const urlWithEscapeBegin = `${HTTP_SCHEME}user:demo\u001b[-----BEGIN@host done`
  const urlWithPlainBegin = `${HTTP_SCHEME}user:demo-----BEGIN@host done`
  const skWithBegin = 'ok sk-abcdefghij-----BEGIN done'
  const bearerWithBegin = 'ok Bearer abcde-----BEGIN done'
  const skWithBearer = 'ok sk-abcdefghij-Bearer '
  const redactorNewline = createOutputRedactor()
  const redactorEnd = createOutputRedactor()
  const redactorPlain = createOutputRedactor()
  const redactorSkBegin = createOutputRedactor()
  const redactorBearerBegin = createOutputRedactor()
  const redactorSkBearer = createOutputRedactor()
  const savedTwoEntries: NodeTestHistoryEntry[] = [
    {
      type: 'output',
      sequence: 1,
      elapsedMs: 10,
      outputSequence: 1,
      channel: 'stdout',
      text: urlWithEscapeBegin,
    },
    {
      type: 'output',
      sequence: 2,
      elapsedMs: 20,
      outputSequence: 2,
      channel: 'stdout',
      text: '\n',
    },
  ]
  const savedOneEntry: NodeTestHistoryEntry[] = [
    {
      type: 'output',
      sequence: 1,
      elapsedMs: 10,
      outputSequence: 1,
      channel: 'stdout',
      text: urlWithEscapeBegin,
    },
  ]

  // Act
  const firstWriteNewline = redactorNewline.write(urlWithEscapeBegin)
  const restWriteNewline = redactorNewline.write('\n') + redactorNewline.end()
  const firstWriteEnd = redactorEnd.write(urlWithEscapeBegin)
  const restWriteEnd = redactorEnd.end()
  const firstWritePlain = redactorPlain.write(urlWithPlainBegin)
  const restWritePlain = redactorPlain.write('\n') + redactorPlain.end()
  const firstSkBegin = redactorSkBegin.write(skWithBegin)
  const restSkBegin = redactorSkBegin.write('\n') + redactorSkBegin.end()
  const firstBearerBegin = redactorBearerBegin.write(bearerWithBegin)
  const restBearerBegin =
    redactorBearerBegin.write('\n') + redactorBearerBegin.end()
  const firstSkBearer = redactorSkBearer.write(skWithBearer)
  const restSkBearer = redactorSkBearer.write('done\n') + redactorSkBearer.end()
  const servedTwo = maskSavedOutputEntries(savedTwoEntries).flatMap((entry) =>
    entry.type === 'output' ? [entry.text] : [],
  )
  const servedOne = maskSavedOutputEntries(savedOneEntry).flatMap((entry) =>
    entry.type === 'output' ? [entry.text] : [],
  )

  // Assert
  assert.equal(firstWriteNewline, '')
  assert.equal(firstWriteNewline.includes('demo'), false)
  assert.equal(restWriteNewline, `${HTTP_SCHEME}user:[masked]@host done\n`)
  assert.equal(firstWriteEnd, '')
  assert.equal(firstWriteEnd.includes('demo'), false)
  assert.equal(restWriteEnd.includes('demo'), false)
  assert.equal(restWriteEnd.startsWith('[masked]'), true)
  assert.equal(firstWritePlain, '')
  assert.equal(restWritePlain, `${HTTP_SCHEME}user:[masked]@host done\n`)
  assert.equal(firstSkBegin, 'ok ')
  assert.equal(restSkBegin, '[masked] done\n')
  assert.equal(firstBearerBegin, 'ok ')
  assert.equal(restBearerBegin, 'Bearer [masked] done\n')
  assert.equal(firstSkBearer, 'ok ')
  assert.equal(restSkBearer, '[masked] done\n')
  assert.deepEqual(servedTwo, ['', `${HTTP_SCHEME}user:[masked]@host done\n`])
  assert.equal(servedOne.join('').includes('demo'), false)
  assert.equal(servedOne.join('').startsWith('[masked]'), true)
})

// protects=Codex P1 #2 and Codex Pass 2 #1: while dropping an oversized token, escape-sequence parser state skips blank intermediates without retaining or re-emitting dropped bytes and keeps dropping until whitespace outside any sequence, so dropped digits (`123456`), ordinary credential suffixes (`SUFFIX`) and glued tokens after `q` never reach raw output while the next whitespace-delimited word survives; fails_when=the drop retains `ESC[123456]`, ends the drop at a blank intermediate, or resumes right after `q` and leaks a credential suffix; no_claim=a complete escape sequence inside a dropped region, which is dropped with the token
test('resuming a dropped token across an escape sequence with a blank intermediate emits no dropped bytes or credential suffix and keeps the next word', () => {
  // Arrange
  const longToken = `ghp_${'x'.repeat(9_000)}`
  const splitBeforeBlank = [`${longToken}\u001b[123456`, ` q${GITHUB_TOKEN}\n`]
  const splitBeforeBlankSuffix = [
    `${longToken}\u001b[123456`,
    ' qCREDENTIAL_SUFFIX next_word\n',
  ]
  const splitBeforeBlankSpaceThenToken = [
    `${longToken}\u001b[123456`,
    ` q ${GITHUB_TOKEN}\n`,
  ]
  const splitBeforeBlankNewline = [`${longToken}\u001b[123456`, ' q\n']
  const splitCsi8 = [`${longToken}\u009b123456`, ` q${GITHUB_TOKEN}\n`]
  const splitTwoPart = [`${longToken}\u001b`, ` F${GITHUB_TOKEN}\n`]
  const sequenceWholeInSecondChunk = [
    longToken,
    `xx\u001b[2 q${GITHUB_TOKEN}\n`,
  ]
  const splitAcrossThreeChunks = [
    `${longToken}\u001b[123456`,
    ' ',
    `q${GITHUB_TOKEN}\n`,
  ]
  const chunkEndsAtFinalByte = [
    `${longToken}\u001b[123456`,
    ' q',
    `${GITHUB_TOKEN}\n`,
  ]
  const urlPasswordColorReset = [
    `${HTTP_SCHEME}user:${'x'.repeat(9_000)}`,
    'xx\u001b[31mSECRET@host\n',
  ]
  const droppedCredentialLineWithEscape = [
    `Cookie: sid=${'x'.repeat(9_000)}`,
    'xx\u001b[123456\nnext\n',
  ]

  // Act
  const outSplitBeforeBlank = releaseAll(splitBeforeBlank)
  const outSplitBeforeBlankSuffix = releaseAll(splitBeforeBlankSuffix)
  const outSplitBeforeBlankSpaceThenToken = releaseAll(
    splitBeforeBlankSpaceThenToken,
  )
  const outSplitBeforeBlankNewline = releaseAll(splitBeforeBlankNewline)
  const outSplitCsi8 = releaseAll(splitCsi8)
  const outSplitTwoPart = releaseAll(splitTwoPart)
  const outSequenceWhole = releaseAll(sequenceWholeInSecondChunk)
  const outThreeChunks = releaseAll(splitAcrossThreeChunks)
  const outEndsAtFinal = releaseAll(chunkEndsAtFinalByte)
  const outUrlColorReset = releaseAll(urlPasswordColorReset)
  const outCredentialLine = releaseAll(droppedCredentialLineWithEscape)

  // Assert — checked against raw output (no escape stripping) so dropped digits and credential suffixes cannot hide inside a sequence.
  assert.equal(outSplitBeforeBlank, '[masked]\n')
  assert.equal(outSplitBeforeBlank.includes('123456'), false)
  assert.equal(outSplitBeforeBlank.includes(GITHUB_TOKEN), false)
  assert.equal(outSplitBeforeBlankSuffix, '[masked] next_word\n')
  assert.equal(outSplitBeforeBlankSuffix.includes('123456'), false)
  assert.equal(outSplitBeforeBlankSuffix.includes('CREDENTIAL_SUFFIX'), false)
  assert.equal(outSplitBeforeBlankSpaceThenToken, '[masked] [masked]\n')
  assert.equal(outSplitBeforeBlankSpaceThenToken.includes('123456'), false)
  assert.equal(outSplitBeforeBlankNewline, '[masked]\n')
  assert.equal(outSplitBeforeBlankNewline.includes('123456'), false)
  assert.equal(outSplitCsi8, '[masked]\n')
  assert.equal(outSplitCsi8.includes('123456'), false)
  assert.equal(outSplitTwoPart, '[masked]\n')
  assert.equal(outSequenceWhole, '[masked]\n')
  assert.equal(outThreeChunks, '[masked]\n')
  assert.equal(outThreeChunks.includes('123456'), false)
  assert.equal(outEndsAtFinal, '[masked]\n')
  assert.equal(outEndsAtFinal.includes('123456'), false)
  assert.equal(outUrlColorReset, '[masked]\n')
  assert.equal(outUrlColorReset.includes('SECRET'), false)
  assert.equal(outCredentialLine, '[masked]\nnext\n')
  assert.equal(outCredentialLine.includes('123456'), false)
})

// protects=Native Pass 2 #1: when an overflowing `Bearer` or `Bearer ` enters token drop, leading horizontal blanks (`' '` or `'\t'`) in the next chunk(s) stay inside the drop so the Bearer token is masked while a line break right after `Bearer ` still resumes on the next line; fails_when=token drop exits at the first leading `' '` or `'\t'` and releases the Bearer token unmasked in live or saved output; no_claim=a Bearer token within the 8 KiB hold, covered by the sweep above
test('an overflowing Bearer prefix keeps dropping across leading spaces and tabs until the token ends, in live and saved output', () => {
  // Arrange
  const bearerValue = 'supersecret123456'
  const overlongEscapeBearerFirstChunk = `x \u001b[${'1'.repeat(9_000)}mBEARER `
  const overlongEscapeBearerSecondChunk = ` ${bearerValue} ok\n`
  const overlongEscapeBearer = [
    overlongEscapeBearerFirstChunk,
    overlongEscapeBearerSecondChunk,
  ]
  const colonBearerDoubleSpace = [
    `${'x'.repeat(8_190)}:Bearer `,
    ` ${bearerValue}\n`,
  ]
  const repeatedBearer = ['Bearer '.repeat(1_200), `\t${bearerValue}\n`]
  const threeChunkBearer = [
    `${'x'.repeat(8_190)}:Bearer `,
    ' \t ',
    `${bearerValue} after\n`,
  ]
  const bearerAtOverflowEnd = [
    `ok ${GITHUB_TOKEN}${'x'.repeat(9_000)}\u001b[32mBearer`,
    ` ${bearerValue} done\n`,
  ]
  const bearerThenNewline = [`${'x'.repeat(8_190)}:Bearer `, '\nnext_line\n']
  const savedEntries: readonly NodeTestHistoryEntry[] = [
    {
      sequence: 1,
      outputSequence: 1,
      elapsedMs: 1,
      type: 'output',
      channel: 'stdout',
      text: overlongEscapeBearerFirstChunk,
    },
    {
      sequence: 2,
      outputSequence: 2,
      elapsedMs: 2,
      type: 'output',
      channel: 'stdout',
      text: overlongEscapeBearerSecondChunk,
    },
  ]

  // Act
  const outOverlongEscape = releaseAll(overlongEscapeBearer)
  const outColonDoubleSpace = releaseAll(colonBearerDoubleSpace)
  const outRepeatedBearer = releaseAll(repeatedBearer)
  const outThreeChunk = releaseAll(threeChunkBearer)
  const outBearerAtEnd = releaseAll(bearerAtOverflowEnd)
  const outBearerNewline = releaseAll(bearerThenNewline)
  const outSaved = maskSavedOutputEntries(savedEntries)
    .flatMap((entry) => (entry.type === 'output' ? [entry.text] : []))
    .join('')

  // Assert
  assert.equal(outOverlongEscape, 'x [masked] ok\n')
  assert.equal(outOverlongEscape.includes(bearerValue), false)
  assert.equal(outColonDoubleSpace, '[masked]\n')
  assert.equal(outColonDoubleSpace.includes(bearerValue), false)
  assert.equal(outRepeatedBearer, '[masked]\n')
  assert.equal(outRepeatedBearer.includes(bearerValue), false)
  assert.equal(outThreeChunk, '[masked] after\n')
  assert.equal(outThreeChunk.includes(bearerValue), false)
  assert.equal(outBearerAtEnd, 'ok [masked] done\n')
  assert.equal(outBearerAtEnd.includes(bearerValue), false)
  assert.equal(outBearerNewline, '[masked]\nnext_line\n')
  assert.equal(outSaved, 'x [masked] ok\n')
  assert.equal(outSaved.includes(bearerValue), false)
})

// protects=Codex Pass 2 fix check P1 (structural class fix): while dropping an oversized token, a multi-word credential opener (`Bearer`, `Basic`, `Authorization:`, `password:`, `-----BEGIN`) arriving after a completed escape sequence or split across the overflow boundary never resumes mid-credential in live or saved output; fails_when=token drop discards the opener label and exits at the space before the credential value, releasing the value unmasked; no_claim=a plain word followed by whitespace after an oversized token, which still resumes
test('multi-word credential openers arriving inside or across an oversized token drop stay masked in live and saved output', () => {
  // Arrange
  const longToken = `ghp_${'x'.repeat(9_000)}`
  const bearerCred = 'placeholder123'
  const basicCred = 'dXNlcjpwYXNzMTIz'
  const fieldSecret = 'my_demo_val_123'
  const pemBody = 'QUJDQUJDQUJDQUJD'
  const pemBegin = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
  const pemEnd = ['-----END', 'PRIVATE KEY-----'].join(' ')
  const afterEscapeBearerFirst = `${longToken}\u001b[2`
  const afterEscapeBearerSecond = ` qBearer ${bearerCred} ok\n`
  const splitOverflowBearer = [
    `${longToken}\u001b[32mBear`,
    `er ${bearerCred} ok\n`,
  ]
  const splitBlankSeqBearer = [
    `${longToken}\u001b[2 qBear`,
    `er ${bearerCred} ok\n`,
  ]
  const afterEscapeBasic = [
    `${longToken}\u001b[2`,
    ` qBasic ${basicCred}\nnext\n`,
  ]
  const afterEscapeAuthHeader = [
    `${longToken}\u001b[2`,
    ` qAuthorization: Basic ${basicCred}\nnext\n`,
  ]
  const afterEscapeKeyLabel = [
    `${longToken}\u001b[2`,
    ` qpassword: ${fieldSecret}\nnext\n`,
  ]
  const longKeyLabelFirst = `${longToken}\u001b[2`
  const longKeyLabelSecond = ` qproduction_database_admin_password: ${fieldSecret}\nnext\n`
  const aspSessionFirst = `${longToken}\u001b[2`
  const aspSessionSecond = ` qASPSESSIONID${'a'.repeat(40)}: ${fieldSecret}\nnext\n`
  const manyEscapeSequences = [
    `${longToken}${'\u001b[0m'.repeat(10_000)}Bearer`,
    ` ${bearerCred} ok\n`,
  ]
  const afterEscapePemBlock = [
    `${longToken}\u001b[2`,
    ` q${pemBegin}\n${pemBody}\n${pemEnd}\nnext\n`,
  ]
  const rsaEnd = ['-----END', 'RSA PRIVATE KEY-----'].join(' ')
  const splitRsaPrivateKey = [
    `${longToken}\u001b[2`,
    ' q-----BEGIN ',
    'RSA PRIVATE ',
    `KEY-----\n${pemBody}\n${rsaEnd}\nnext\n`,
  ]
  const lineDropPemChunks = [
    `${longToken}\u001b[2`,
    ' qpassword: -----BEGIN ',
    'PRIVATE ',
    `KEY-----\n${pemBody}\n${pemEnd}\nnext\n`,
  ]
  const overlappingBeginChunks = [
    `${longToken}\u001b[2`,
    ` q-----BEGIN invalid ${pemBegin}\n${pemBody}\n${pemEnd}\nok\n`,
  ]
  const publicCertificate = [
    `${longToken}\u001b[2`,
    ' q-----BEGIN CERTIFICATE-----\nCERTBODY\n-----END CERTIFICATE-----\ndiagnostic ok\n',
  ]
  const savedAfterEscapeBearer: readonly NodeTestHistoryEntry[] = [
    {
      sequence: 1,
      outputSequence: 1,
      elapsedMs: 1,
      type: 'output',
      channel: 'stdout',
      text: afterEscapeBearerFirst,
    },
    {
      sequence: 2,
      outputSequence: 2,
      elapsedMs: 2,
      type: 'output',
      channel: 'stdout',
      text: afterEscapeBearerSecond,
    },
  ]
  const savedLongKeyLabel: readonly NodeTestHistoryEntry[] = [
    {
      sequence: 1,
      outputSequence: 1,
      elapsedMs: 1,
      type: 'output',
      channel: 'stdout',
      text: longKeyLabelFirst,
    },
    {
      sequence: 2,
      outputSequence: 2,
      elapsedMs: 2,
      type: 'output',
      channel: 'stdout',
      text: longKeyLabelSecond,
    },
  ]
  const savedAspSession: readonly NodeTestHistoryEntry[] = [
    {
      sequence: 1,
      outputSequence: 1,
      elapsedMs: 1,
      type: 'output',
      channel: 'stdout',
      text: aspSessionFirst,
    },
    {
      sequence: 2,
      outputSequence: 2,
      elapsedMs: 2,
      type: 'output',
      channel: 'stdout',
      text: aspSessionSecond,
    },
  ]
  const savedLineDropPem: readonly NodeTestHistoryEntry[] =
    lineDropPemChunks.map((text, position) => ({
      sequence: position + 1,
      outputSequence: position + 1,
      elapsedMs: position + 1,
      type: 'output',
      channel: 'stdout',
      text,
    }))

  // Act
  const outEscapeBearer = releaseAll([
    afterEscapeBearerFirst,
    afterEscapeBearerSecond,
  ])
  const outSplitBearer = releaseAll(splitOverflowBearer)
  const outSplitBlankSeqBearer = releaseAll(splitBlankSeqBearer)
  const outEscapeBasic = releaseAll(afterEscapeBasic)
  const outEscapeAuthHeader = releaseAll(afterEscapeAuthHeader)
  const outEscapeKeyLabel = releaseAll(afterEscapeKeyLabel)
  const outLongKeyLabel = releaseAll([longKeyLabelFirst, longKeyLabelSecond])
  const outAspSession = releaseAll([aspSessionFirst, aspSessionSecond])
  const outManyEscapeSequences = releaseAll(manyEscapeSequences)
  const outEscapePemBlock = releaseAll(afterEscapePemBlock)
  const outSplitRsaKey = releaseAll(splitRsaPrivateKey)
  const outLineDropPem = releaseAll(lineDropPemChunks)
  const outOverlappingBegin = releaseAll(overlappingBeginChunks)
  const outPublicCert = releaseAll(publicCertificate)
  const outSavedEscapeBearer = maskSavedOutputEntries(savedAfterEscapeBearer)
    .flatMap((entry) => (entry.type === 'output' ? [entry.text] : []))
    .join('')
  const outSavedLongKeyLabel = maskSavedOutputEntries(savedLongKeyLabel)
    .flatMap((entry) => (entry.type === 'output' ? [entry.text] : []))
    .join('')
  const outSavedAspSession = maskSavedOutputEntries(savedAspSession)
    .flatMap((entry) => (entry.type === 'output' ? [entry.text] : []))
    .join('')
  const outSavedLineDropPem = maskSavedOutputEntries(savedLineDropPem)
    .flatMap((entry) => (entry.type === 'output' ? [entry.text] : []))
    .join('')

  // Assert
  assert.equal(outEscapeBearer, '[masked] ok\n')
  assert.equal(outEscapeBearer.includes(bearerCred), false)
  assert.equal(outSplitBearer, '[masked] ok\n')
  assert.equal(outSplitBearer.includes(bearerCred), false)
  assert.equal(outSplitBlankSeqBearer, '[masked]\u001b[2 qBearer [masked] ok\n')
  assert.equal(outSplitBlankSeqBearer.includes(bearerCred), false)
  assert.equal(outEscapeBasic, '[masked]\nnext\n')
  assert.equal(outEscapeBasic.includes(basicCred), false)
  assert.equal(outEscapeAuthHeader, '[masked]\nnext\n')
  assert.equal(outEscapeAuthHeader.includes(basicCred), false)
  assert.equal(outEscapeKeyLabel, '[masked]\nnext\n')
  assert.equal(outEscapeKeyLabel.includes(fieldSecret), false)
  assert.equal(outLongKeyLabel, '[masked]\nnext\n')
  assert.equal(outLongKeyLabel.includes(fieldSecret), false)
  assert.equal(outAspSession, '[masked]\nnext\n')
  assert.equal(outAspSession.includes(fieldSecret), false)
  assert.equal(outManyEscapeSequences, '[masked] ok\n')
  assert.equal(outManyEscapeSequences.includes(bearerCred), false)
  assert.equal(outEscapePemBlock, '[masked]\nnext\n')
  assert.equal(outEscapePemBlock.includes(pemBody), false)
  assert.equal(outSplitRsaKey, '[masked]\nnext\n')
  assert.equal(outSplitRsaKey.includes(pemBody), false)
  assert.equal(outLineDropPem, '[masked]\nnext\n')
  assert.equal(outLineDropPem.includes(pemBody), false)
  assert.equal(outOverlappingBegin, '[masked]\nok\n')
  assert.equal(outOverlappingBegin.includes(pemBody), false)
  // Every split inside `-----BEGIN` right at an overflowing credential-line boundary must still promote to block drop.
  const beginMarker = '-----BEGIN'
  for (let cut = 1; cut < beginMarker.length; cut++) {
    const outCredentialSplit = releaseAll([
      `Cookie: sid=${'x'.repeat(9_000)}${beginMarker.slice(0, cut)}`,
      `${beginMarker.slice(cut)} PRIVATE KEY-----\n${pemBody}\n${pemEnd}\nnext\n`,
    ])
    assert.equal(outCredentialSplit, '[masked]\nnext\n')
    assert.equal(outCredentialSplit.includes(pemBody), false)
  }
  assert.equal(
    outPublicCert,
    '[masked]\nCERTBODY\n-----END CERTIFICATE-----\ndiagnostic ok\n',
  )
  assert.equal(outSavedEscapeBearer, '[masked] ok\n')
  assert.equal(outSavedEscapeBearer.includes(bearerCred), false)
  assert.equal(outSavedLongKeyLabel, '[masked]\nnext\n')
  assert.equal(outSavedLongKeyLabel.includes(fieldSecret), false)
  assert.equal(outSavedAspSession, '[masked]\nnext\n')
  assert.equal(outSavedAspSession.includes(fieldSecret), false)
  assert.equal(outSavedLineDropPem, '[masked]\nnext\n')
  assert.equal(outSavedLineDropPem.includes(pemBody), false)
})

// protects=stream-end handling inside and right after an over-long escape sequence, and stream-end URL authority cut when a URL host holds U+009B (`http://\u009b:1234/x<token>`); fails_when=stream end releases the token after a port-closed URL whose host opened an 8-bit sequence, or fails to mask a token right after an over-long sequence; no_claim=a non-secret plain suffix after an over-long sequence, which stays readable
test('stream end handles over-long sequences and a port-closed URL whose host opens an 8-bit sequence', () => {
  // Arrange
  const longDigits = '1'.repeat(9_000)
  const urlWithCsi8 = `see http://\u009b:1234/x${GITHUB_TOKEN}`
  const urlWithCsi8Plain = 'see http://\u009b:1234/xplain'

  // Act
  const endInsideOverlong = releaseAll([`ok \u001b[${longDigits}`])
  const endAfterOverlongWithToken = releaseAll([
    `ok \u001b[${longDigits}m`,
    GITHUB_TOKEN,
  ])
  const endAfterOverlongPlain = releaseAll([
    `ok \u001b[${longDigits}m`,
    'plain',
  ])
  const endUrlCsi8Token = releaseAll([urlWithCsi8])
  const endUrlCsi8Plain = releaseAll([urlWithCsi8Plain])
  const endOpenEscapeBegin = releaseAll(['ok \u001b[-----BEGIN'])

  // Assert
  assert.equal(endInsideOverlong, `ok \u001b[${'1'.repeat(4_110)}`)
  assert.equal(
    endAfterOverlongWithToken,
    `ok \u001b[${'1'.repeat(4_109)}m[masked]`,
  )
  assert.equal(endAfterOverlongWithToken.includes(GITHUB_TOKEN), false)
  assert.equal(endAfterOverlongPlain, `ok \u001b[${'1'.repeat(4_109)}mplain`)
  assert.equal(endUrlCsi8Token, 'see http://\u009b:1234/x[masked]')
  assert.equal(endUrlCsi8Token, redactSecretText(urlWithCsi8))
  assert.equal(endUrlCsi8Plain, urlWithCsi8Plain)
  assert.equal(endOpenEscapeBegin, 'ok [masked]\u001b[-----B')
})
