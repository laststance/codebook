import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { createRustOutputTail } from '../utils/createRustOutputTail'
import { inspectRustVariables } from '../utils/inspectRustVariables'
import { maskLearnerSecretData } from '../utils/maskLearnerSecretData'
import { maskLearnerSecretJsonText } from '../utils/maskLearnerSecretJsonText'
import { createRootHider } from '../utils/sanitizeCause'

import { rustTestRunHarness } from './utils/rustTestRunHarness'
import { createRustWorkspace } from './utils/rustWorkspaceFixture'

// Credential-shaped fixtures are joined at run time, so this file holds no literal a secret scanner takes for a real credential.
/** A GitHub-shaped token: the prefix and 24 characters, long enough for the token rule. */
const GITHUB_TOKEN = ['ghp', 'pw'.repeat(12)].join('_')
/** A learner secret that holds a backslash: `pw\pw`. */
const LEARNER_SECRET = ['pw', 'pw'].join('\\')

/** The window's private roots of the tail tests: `/Users/learner` as home. */
const HOME_ROOTS = { storage: [], home: '/Users/learner' }

/** 1,361 words of `ab ` (4,083 characters), so a path written after them starts 13 characters before the tail's 4,096-character cut. */
const FILLER_BEFORE_CUT = 'ab '.repeat(1361)

// protects=a private folder that starts before the tail's 4,096-character cut and ends after it is hidden on the whole line, so rustTest.outputTail shows none of its path; fails_when=the line is cut before its folders are hidden, so `/Users/learne` stays as a fragment no root pattern matches; no_claim=a line longer than the 65,536-character raw bound (it reads as a marker line)
test('a private folder across the tail line cut shows none of its path', () => {
  // Arrange
  const tail = createRustOutputTail(createRootHider(HOME_ROOTS))

  // Act
  tail.push(`${FILLER_BEFORE_CUT}/Users/learner/notes.txt\n`, 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), [`${FILLER_BEFORE_CUT}~/notes.txt`])
})

// protects=an unfinished line is never cut while it waits for its end, so a private folder whose path arrives in two writes past the 4,096-character cut is still hidden whole; fails_when=the unfinished line is cut at the display limit, so the kept line ends in `/Users/learne`; no_claim=how lldb-dap sizes its output events
test('a private folder written across two output events past the cut shows none of its path', () => {
  // Arrange
  const tail = createRustOutputTail(createRootHider(HOME_ROOTS))

  // Act
  tail.push(`${FILLER_BEFORE_CUT}/Users/lear`, 'stdout')
  tail.push('ner/notes.txt', 'stdout')
  tail.push('\n', 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), [`${FILLER_BEFORE_CUT}~/notes.txt`])
})

// protects=a token that starts before the 4,096-character cut of a line arriving in two writes is masked on the whole line, so rustTest.outputTail shows no part of it; fails_when=the unfinished line is cut before the rest of the token arrives, so its first 18 characters read as no token and reach the chat; no_claim=token shapes redactSecretText does not know
test('a token across the tail line cut in a line written in two events reads masked', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push(`${'-'.repeat(4077)} ${GITHUB_TOKEN}`, 'stdout')
  tail.push(' accepted\n', 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), [`${'-'.repeat(4077)} [masked] accepted`])
})

// protects=an unfinished line that outgrows the 65,536-character raw bound reads as one marker line naming its length class, and the rest of that line is dropped up to its line break, so no part of it reaches the chat and the tail's memory stays bounded; fails_when=the line is kept cut to its first characters, or the text after the bound joins the next line; no_claim=the 65,536 value
test('a line that outgrows the raw bound while it waits reads as one marker line', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push('y'.repeat(70_000), 'stdout')
  tail.push('still the same line\nnext line\n', 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), [
    '[line not shown: longer than 65,536 characters]',
    'next line',
  ])
})

// protects=a line over the raw bound that arrives whole in one event reads as the same marker line as one that arrives in pieces, marked as stderr, so what the chat reads does not depend on how the debugger cut the output; fails_when=a whole oversized line is kept cut to its first characters; no_claim=the 65,536 value
test('a whole stderr line over the raw bound reads as the marker line', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push(`${'z'.repeat(70_000)}\n`, 'stderr')

  // Assert
  assert.deepEqual(tail.lines(), [
    '[stderr] [line not shown: longer than 65,536 characters]',
  ])
})

// protects=a token a test prints right after a color sequence reaches rustTest.outputTail masked, and the tail leaves the color sequences out; fails_when=the line is masked with its sequences in place, so the `m` that ends `ESC[32m` stands right before the token and the token rule takes it for part of a word; no_claim=the output terminal, which shows the test's colors and masks with the shared redactor
test('a token printed right after a color sequence reads masked in the output tail', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`token: \u001b[32m${GITHUB_TOKEN}\u001b[0m\r\n`)

  // Assert
  assert.deepEqual(harness.run.view().outputTail, ['token: [masked]'])
})

// protects=a token right after a sequence introducer whose final character would be the token's first (`ESC[` + `ghp_…`) is kept out of the tail's line with no part of it, since the tail masks a line as written before it removes its sequences; fails_when=only the line without sequences is masked, so removing `ESC[g` leaves `hp_…` and the rest of the token reads as text; no_claim=how such a line reads otherwise (the run's stream redactor masks this token before the tail sees it, so this is the tail's own contract)
test('a token whose first letter a terminal sequence would take shows no part in the tail', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push(`token: \u001b[${GITHUB_TOKEN}\n`, 'stdout')

  // Assert
  const lines = tail.lines()
  assert.equal(lines.length, 1)
  assert.equal(lines[0]?.startsWith('token: '), true)
  assert.equal(lines[0]?.includes('pwpw'), false)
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
