import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { OUTPUT_REDACTION_HOLD_LIMIT_CHARS } from '../constants'
import { createRustOutputTail } from '../utils/createRustOutputTail'
import { inspectRustVariables } from '../utils/inspectRustVariables'
import { maskLearnerSecretData } from '../utils/maskLearnerSecretData'
import { maskLearnerSecretJsonText } from '../utils/maskLearnerSecretJsonText'
import { createRootHider } from '../utils/sanitizeCause'

import { rustTestRunHarness } from './utils/rustTestRunHarness'
import {
  createRustWorkspace,
  RUST_TEST_NAME,
} from './utils/rustWorkspaceFixture'

// Credential-shaped fixtures are joined at run time, so this file holds no literal a secret scanner takes for a real credential.
/** A GitHub-shaped token: the prefix and 24 characters, long enough for the token rule. */
const GITHUB_TOKEN = ['ghp', 'pw'.repeat(12)].join('_')
/** A learner secret that holds a backslash: `pw\pw`. */
const LEARNER_SECRET = ['pw', 'pw'].join('\\')

/** The window's private roots of the tail tests: `/Users/learner` as home. */
const HOME_ROOTS = { storage: [], home: '/Users/learner' }

/** 1,361 words of `ab ` (4,083 characters), so a path written after them starts 13 characters before the tail's 4,096-character line bound. */
const FILLER_BEFORE_CUT = 'ab '.repeat(1361)

/** What the tail shows for a line longer than its 4,096-character bound. */
const OVERSIZED_LINE = '[line not shown: longer than 4,096 characters]'

/**
 * Everything the run wrote to its output terminal, in one text.
 * @param harness - The run's harness.
 * @returns The terminal's written text.
 */
function terminalText(harness: ReturnType<typeof rustTestRunHarness>): string {
  return harness.terminals[0]?.written.join('') ?? ''
}

// protects=a private folder that starts before the tail's 4,096-character line bound and ends after it shows none of its path, since such a line reads as the marker line and no line is cut; fails_when=the line is cut at the bound, so `/Users/learne` stays as a fragment no root pattern matches; no_claim=a line within the bound (its folders are hidden on its whole text)
test('a private folder across the tail line bound shows none of its path', () => {
  // Arrange
  const tail = createRustOutputTail(createRootHider(HOME_ROOTS))

  // Act
  tail.push(`${FILLER_BEFORE_CUT}/Users/learner/notes.txt\n`, 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), [OVERSIZED_LINE])
})

// protects=an unfinished line is never cut while it waits for its end: a private folder whose path arrives in two writes past the 4,096-character bound shows none of its path, the line reading as the marker line once it outgrows the bound; fails_when=the unfinished line is cut at the bound, so the kept line ends in `/Users/learne`; no_claim=how lldb-dap sizes its output events
test('a private folder written across two output events past the line bound shows none of its path', () => {
  // Arrange
  const tail = createRustOutputTail(createRootHider(HOME_ROOTS))

  // Act
  tail.push(`${FILLER_BEFORE_CUT}/Users/lear`, 'stdout')
  tail.push('ner/notes.txt', 'stdout')
  tail.push('\n', 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), [OVERSIZED_LINE])
})

// protects=a token that starts before the 4,096-character bound of a line arriving in two writes shows no part of itself in rustTest.outputTail, since the line reads as the marker line; fails_when=the unfinished line is cut before the rest of the token arrives, so its first 18 characters read as no token and reach the chat; no_claim=token shapes redactSecretText does not know
test('a token across the tail line bound in a line written in two events shows no part of itself', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push(`${'-'.repeat(4077)} ${GITHUB_TOKEN}`, 'stdout')
  tail.push(' accepted\n', 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), [OVERSIZED_LINE])
})

// protects=an unfinished line that outgrows the 4,096-character line bound reads as one marker line naming its length class, and the rest of that line is dropped up to its line break, so no part of it reaches the chat and the tail's memory stays bounded; fails_when=the line is kept cut to its first characters, or the text after the bound joins the next line; no_claim=the 4,096 value
test('a line that outgrows the line bound while it waits reads as one marker line', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push('y'.repeat(70_000), 'stdout')
  tail.push('still the same line\nnext line\n', 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), [OVERSIZED_LINE, 'next line'])
})

// protects=a line over the line bound that arrives whole in one event reads as the same marker line as one that arrives in pieces, marked as stderr, so what the chat reads does not depend on how the debugger cut the output; fails_when=a whole oversized line is kept cut to its first characters; no_claim=the 4,096 value
test('a whole stderr line over the line bound reads as the marker line', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push(`${'z'.repeat(70_000)}\n`, 'stderr')

  // Assert
  assert.deepEqual(tail.lines(), [`[stderr] ${OVERSIZED_LINE}`])
})

// protects=a token a test prints right after a color sequence reaches rustTest.outputTail masked, and the tail leaves the color sequences out; fails_when=the line is masked with its sequences in place, so the `m` that ends `ESC[32m` stands right before the token and the token rule takes it for part of a word; no_claim=the output terminal, which shows the test's colors and masks with the shared redactor
test('a colored line with a token right after a color sequence reads masked as a whole in the output tail', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`token: \u001b[32m${GITHUB_TOKEN}\u001b[0m\r\n`)

  // Assert
  assert.deepEqual(harness.run.view().outputTail, ['[masked]'])
})

// protects=a token right after a sequence introducer whose final character would be the token's first (`ESC[` + `ghp_…`) is kept out of the tail's line with no part of it, since the tail masks a line as written before it removes its sequences; fails_when=only the line without sequences is masked, so removing `ESC[g` leaves `hp_…` and the rest of the token reads as text; no_claim=how such a line reads otherwise (the run's stream redactor masks this token before the tail sees it, so this is the tail's own contract)
test('a token whose first letter a terminal sequence would take shows no part in the tail', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push(`token: \u001b[${GITHUB_TOKEN}\n`, 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), ['[masked]'])
})

// protects=a learner secret that holds a backslash is masked in the output tail as the MCP answer serves it, as data and as JSON text, although the tail writes its backslash doubled; fails_when=the learner-secret mask knows the raw, URL-encoded and HTML-encoded forms only, so `pw\\pw` reaches the chat; no_claim=a secret the tail's 4,096-character cut splits
test('a learner secret holding a backslash is masked in the output tail the chat receives', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  const secrets = new Set([LEARNER_SECRET])

  // Act
  harness.debug.output(`signed in with ${LEARNER_SECRET}\r\n`)
  const outputTail = harness.run.view().outputTail
  const asData = maskLearnerSecretData({ outputTail }, secrets)
  const asJsonText = maskLearnerSecretJsonText(
    JSON.stringify({ outputTail }),
    secrets,
  )

  // Assert
  assert.deepEqual(asData.outputTail, ['signed in with [masked]'])
  assert.equal(asJsonText, '{"outputTail":["signed in with [masked]"]}')
})

// protects=a learner secret that holds a backslash is masked in a captured value as the MCP answer serves it, although the inspector writes its backslash doubled; fails_when=the learner-secret mask does not know the Rust-escaped form; no_claim=how lldb-dap's formatter writes a backslash (taken here as the raw character)
test('a learner secret holding a backslash is masked in a captured value the chat receives', async () => {
  // Arrange
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'typed',
      value: `"${LEARNER_SECRET}"`,
      type: '&str',
      variablesReference: 0,
    },
  ]
  const inspected = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    [{ name: 'Locals', variablesReference: 1, expensive: false }],
    [{ path: 'typed', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Act
  const served = maskLearnerSecretData(
    inspected.facts,
    new Set([LEARNER_SECRET]),
  )

  // Assert
  assert.equal(served[0]?.display, '"[masked]"')
})

// protects=a token whose first character came in an earlier output event than the rest reaches the output terminal masked, since the shared redactor judges whole words; fails_when=the redactor releases the lone `g` and then cannot recognize `hp_…`; no_claim=token shapes the shared redactor does not know
test('a token whose first character came in an earlier write reads masked in the output terminal', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output('using g')
  harness.debug.output(`${GITHUB_TOKEN.slice(1)} accepted\r\n`)

  // Assert
  assert.equal(terminalText(harness), 'using [masked] accepted\r\n')
})

// protects=text that ends in a blank (libtest's `test … ... ` before the test's result) shows in the output terminal at once, so the learner sees which test runs while it is paused; fails_when=the run holds output until a line break; no_claim=a word without a blank after it (the next test)
test('a line that ends in a blank shows in the output terminal at once', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`running 1 test\r\ntest ${RUST_TEST_NAME} ... `)

  // Assert
  assert.equal(
    terminalText(harness),
    'running 1 test\r\ntest levenshtein::tests::closest_match_finds_typo ... ',
  )
})

// protects=a word without a blank after it waits until a blank or line break ends it, then shows whole in the output terminal; fails_when=the redactor releases a write that ends inside a word, which is what lets a token's first character through; no_claim=how long a test leaves a word unfinished
test('a word shows in the output terminal once a blank ends it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output('step 1 of 3: load')
  const beforeTheBlank = terminalText(harness)
  harness.debug.output('ing done\n')

  // Assert
  assert.equal(beforeTheBlank, 'step 1 of 3: ')
  assert.equal(terminalText(harness), 'step 1 of 3: loading done\r\n')
})

// protects=a word the test leaves without a blank after it shows in the output terminal and the tail when the test exits; fails_when=the channel's end drops the held word; no_claim=a word held when the run fails or is stopped (the same end)
test('a word left without a blank after it shows when the test exits', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output('all done')
  harness.debug.end(0)

  // Assert
  assert.equal(terminalText(harness), 'all done')
  assert.deepEqual(harness.run.view().outputTail, ['all done'])
})

// protects=a token cut right after its first character at the end of a run without blanks that outgrows the 8 KiB hold never shows in the output terminal: the redactor releases such a run without a secret start but carries its last characters, so the token is judged whole with the next event; the tail shows the marker of a line over its bound; fails_when=the over-long run is released whole, so the lone `g` is gone before `hp_…` arrives; no_claim=the 8 KiB value
test('a token cut after its first character at the end of a run longer than the hold reads masked in the terminal', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`${'-'.repeat(OUTPUT_REDACTION_HOLD_LIMIT_CHARS)}g`)
  harness.debug.output(`${GITHUB_TOKEN.slice(1)}\n`)

  // Assert
  assert.equal(
    terminalText(harness),
    `${'-'.repeat(OUTPUT_REDACTION_HOLD_LIMIT_CHARS)}[masked]\r\n`,
  )
  assert.deepEqual(harness.run.view().outputTail, [OVERSIZED_LINE])
})

// protects=a token that only a color sequence separates from the word before it (`key` + `ESC[32m` + the token) reaches rustTest.outputTail masked: a color change is a boundary for the token rule although the tail shows the text without it; fails_when=only the whole line is masked, as written (the sequence's `m` stands right before the token) and without its sequences (the `y` does), so neither pass sees where the token starts; no_claim=a token joined to a word with no sequence between them, which the shared token rule reads as one word, and the output terminal, whose shared redactor keeps its own token rule
test('a line with a token that only a color sequence separates from the word before it reads masked as a whole', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`key\u001b[32m${GITHUB_TOKEN}\u001b[0m\r\n`)

  // Assert
  assert.deepEqual(harness.run.view().outputTail, ['[masked]'])
})

// protects=a run without blanks and without any secret start longer than the 8 KiB hold that arrives whole with its line break shows in the output terminal as every output terminal shows it (the shared redactor's rule), while the tail reads the marker of a line over its bound; fails_when=the Rust run keeps a redactor rule of its own for long runs, or the tail keeps a part of the line; no_claim=a long run with a secret start, which reads masked (the redactor's own tests)
test('a run without blanks and without a secret longer than the hold shows in the terminal, and the tail reads the marker', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`${'-'.repeat(OUTPUT_REDACTION_HOLD_LIMIT_CHARS + 1)}\n`)

  // Assert
  assert.equal(
    terminalText(harness),
    `${'-'.repeat(OUTPUT_REDACTION_HOLD_LIMIT_CHARS + 1)}\r\n`,
  )
  assert.deepEqual(harness.run.view().outputTail, [OVERSIZED_LINE])
})

// protects=a waiting run that outgrows the 8 KiB hold in the very output event that also brings the blank ending it is judged whole with that event: without a secret start it shows with the word after the blank, and the tail reads the marker of a line over its bound; fails_when=the waiting run is lost, or released apart from the rest of its word; no_claim=a waiting run with a secret start (the redactor's own tests)
test('a waiting run that outgrows the hold in the event that ends it shows whole with the word after it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output('-'.repeat(OUTPUT_REDACTION_HOLD_LIMIT_CHARS))
  harness.debug.output('- done\n')

  // Assert
  assert.equal(
    terminalText(harness),
    `${'-'.repeat(OUTPUT_REDACTION_HOLD_LIMIT_CHARS + 1)} done\r\n`,
  )
  assert.deepEqual(harness.run.view().outputTail, [OVERSIZED_LINE])
})

// protects=a token whose color changes halfway (a color code, the token's first part, another color code, its rest) shows no part of itself in the output tail; fails_when=each stretch between two color codes is masked before the joined line is read, so the first part reads `[masked]` and the rest, which is no token alone, stays in the line; no_claim=the other words of such a line, which the tail gives up together with it
test('a line with a token that changes color halfway reads masked as a whole', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push(
    `token: \u001b[32m${GITHUB_TOKEN}\u001b[33m${'pw'.repeat(12)}\u001b[0m accepted\n`,
    'stdout',
  )

  // Assert
  assert.deepEqual(tail.lines(), ['[masked]'])
})

// protects=a token that starts uncolored and changes color halfway shows no part of itself in rustTest.outputTail, also though the run's stream redactor already masked its first part before the tail saw the line: a line with a color code and a mask reads `[masked]` as a whole; fails_when=the tail shows such a line without its color codes, so the token's second half follows the mask; no_claim=the output terminal, which shows the redactor's own text
test('a line with a token that starts uncolored and changes color halfway reads masked as a whole', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(
    `token: ${GITHUB_TOKEN}\u001b[33m${'pw'.repeat(12)}\u001b[0m accepted\r\n`,
  )

  // Assert
  assert.deepEqual(harness.run.view().outputTail, ['[masked]'])
})

// protects=a colored line without a secret keeps its words in the output tail and loses only its color codes, so libtest's colored result still reads; fails_when=the tail gives up every line that holds a color code; no_claim=a colored line that shows a secret under any reading, which reads `[masked]` whole
test('a colored line without a secret shows its words without the color codes', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push('test parses_rules ... \u001b[32mok\u001b[0m\n', 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), ['test parses_rules ... ok'])
})
