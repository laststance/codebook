import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createRustOutputTail } from '../utils/createRustOutputTail'
import { maskLearnerSecretData } from '../utils/maskLearnerSecretData'

import { rustTestRunHarness } from './utils/rustTestRunHarness'
import { createRustWorkspace } from './utils/rustWorkspaceFixture'

// Fixtures are joined at run time, so this file holds no literal a secret scanner takes for a real credential.
/** A learner secret of 16 characters, which the protocol masks in what the chat receives; the Rust modules never see it. */
const LEARNER_SECRET = ['orchid', 'sapphire7'].join('-')
/** A GitHub-shaped token: the prefix and 24 characters. */
const GITHUB_TOKEN = ['ghp', 'pw'.repeat(12)].join('_')

/** What the tail shows for a line longer than its 4,096-character bound. */
const OVERSIZED_LINE = '[line not shown: longer than 4,096 characters]'
/** What the tail shows for a line the run was stopped or failed in. */
const UNFINISHED_LINE = '[line not shown: unfinished when the run ended]'

/**
 * Everything the run wrote to its output terminal, in one text.
 * @param harness - The run's harness.
 * @returns The terminal's written text.
 */
function terminalText(harness: ReturnType<typeof rustTestRunHarness>): string {
  return harness.terminals[0]?.written.join('') ?? ''
}

/**
 * The run's output tail as the chat receives it: the protocol's learner-secret mask applied to it.
 * @param harness - The run's harness.
 * @returns The served tail.
 */
function servedTail(harness: ReturnType<typeof rustTestRunHarness>): string[] {
  return maskLearnerSecretData(
    { outputTail: harness.run.view().outputTail },
    new Set([LEARNER_SECRET]),
  ).outputTail
}

// protects=a learner secret that the tail's old 4,096-character cut of one output line split leaves no prefix in rustTest.outputTail as the chat receives it (hosted review: 4,080 characters, a blank, a 16-character secret left its first 15 characters), since a line over the bound reads one marker line and no line is cut; fails_when=the tail keeps a long line's first 4,096 characters, so the protocol's whole-secret mask sees only a prefix; no_claim=a secret that holds a line break, which the tail frames into two lines
test('a learner secret that a long output line puts across the line bound leaves no prefix in the tail', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`${'a'.repeat(4080)} ${LEARNER_SECRET}\r\n`)
  const served = servedTail(harness)

  // Assert
  assert.deepEqual(served, [OVERSIZED_LINE])
  assert.equal(
    JSON.stringify(served).includes(LEARNER_SECRET.slice(0, 8)),
    false,
  )
})

// protects=an unfinished line that outgrows the 4,096-character bound while it waits reads the marker at once, so a learner secret near the bound leaves no prefix in rustTest.outputTail when the line ends later; fails_when=an unfinished line waits up to a larger bound and is then cut to its first 4,096 characters; no_claim=how lldb-dap sizes its output events
test('an unfinished line that outgrows the line bound with a learner secret in it leaves no prefix in the tail', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`${'a '.repeat(2041)}${LEARNER_SECRET} `)
  harness.debug.output('done\r\n')
  const served = servedTail(harness)

  // Assert
  assert.deepEqual(served, [OVERSIZED_LINE])
  assert.equal(
    JSON.stringify(served).includes(LEARNER_SECRET.slice(0, 8)),
    false,
  )
})

// protects=a line of exactly 4,096 characters is kept whole, so the protocol masks the learner secret at its end as a whole; fails_when=the bound takes a line at the bound for a longer one (`>=`), so a line the tail can show reads as the marker; no_claim=the 4,096 value
test('a line of exactly the line bound shows whole with its learner secret masked', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`${'a'.repeat(4079)} ${LEARNER_SECRET}\r\n`)
  const served = servedTail(harness)

  // Assert
  assert.deepEqual(served, [`${'a'.repeat(4079)} [masked]`])
})

// protects=a line the run is stopped in shows none of its text in rustTest.outputTail, so a learner secret whose first part the test wrote before the stop leaves no prefix there, while the output terminal still shows the learner what was written; fails_when=the stop ends the unfinished line as if the test had ended it, so `orchid-` reaches the chat; no_claim=a line the test itself ends by exiting, which is whole and shows
test('a line the run is stopped in reads as the unfinished-line marker in the tail, and the terminal keeps its text', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.output(`signed in as ${LEARNER_SECRET.slice(0, 7)}`)

  // Act
  await harness.run.stop()
  const served = servedTail(harness)

  // Assert
  assert.deepEqual(served, [UNFINISHED_LINE])
  assert.equal(terminalText(harness), 'signed in as orchid-')
})

// protects=a line whose line end arrives split between its carriage return and its line feed reads the same as the line written at once, also at the 4,096-character bound; fails_when=the waiting carriage return is counted as a character of the line, so the line reads as the marker only when the debugger split its line end; no_claim=a lone carriage return inside a line (a progress rewrite), which counts
test('a line at the bound whose carriage return and line feed come apart shows whole', () => {
  // Arrange
  const tail = createRustOutputTail()

  // Act
  tail.push(`${'x'.repeat(4096)}\r`, 'stdout')
  tail.push('\n', 'stdout')

  // Assert
  assert.deepEqual(tail.lines(), ['x'.repeat(4096)])
})

// protects=a token a Rust test prints right after a color code reads masked in the Codebook output terminal, which keeps the test's colors; fails_when=the shared token rule takes the `m` that ends the color code for a letter of the token's word, so the terminal shows the token (the gap the README named before); no_claim=a token whose color changes halfway, which the terminal can still show
test('a token right after a color code reads masked in the Rust output terminal and the colors stay', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`token: \u001b[32m${GITHUB_TOKEN}\u001b[0m\r\n`)

  // Assert
  assert.equal(terminalText(harness), 'token: \u001b[32m[masked]\u001b[0m\r\n')
})
