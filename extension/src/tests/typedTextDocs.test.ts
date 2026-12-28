import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { operationsHelp } from '../operationsHelp'
import { operationsRepositoryConfigSchema } from '../repositoryConfigSchemas'

import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** Lists the phrases a text lacks. */
const missingFrom = (text: string, phrases: readonly string[]): string[] =>
  phrases.filter((phrase) => !text.includes(phrase))

// Protects from: a chat that plans single key strokes, or takes a plain text for typing, because the help says so, and gets no answer from a search box that waits for keys.
test('the help says that a plain text arrives at once, when to type it key by key, and what a stop in the middle shows', () => {
  // Arrange
  const { kinds, typing } = operationsHelp().operationsDeclare
  const text = JSON.stringify(typing)

  // Act
  const missing = [
    ...missingFrom(kinds[0]!, [
      'puts the whole text into a text-like input, a textarea or a number input at once: one insertion with one input event and no key events',
      'Add typing to type it key by key',
    ]),
    ...missingFrom(text, [
      'a debounce, a throttle, an autocomplete, a request that the next key cancels, a check on each key',
      'Never split it into several text or press operations',
      'typing: { everyMs }, one key every everyMs ms (30 to 1000)',
      '1 to 40 characters and 10 s in all',
      'no secret',
      'not composed with an input method (IME)',
      'No key is sent while a participant is paused',
      'typedCharacters and typedSoFar',
      'put the stop into the callback of the timer',
      '"minimumApi":"1.69"',
    ]),
  ]

  // Assert
  assert.deepEqual(missing, [])
  // The example is one the schema takes.
  const parsed = operationsRepositoryConfigSchema.shape.operations.safeParse([
    typing.example,
  ])
  assert.equal(parsed.success, true)
})

// Protects from: a chat that starts without the help's section, or a learner whose README does not say what the new run does and which Codebook opens it.
test('the skill reference sends questions about typing to the field, and the README says what it does, its limits and its saved format', async () => {
  // Arrange
  const reference = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )

  // Act
  const missing = [
    ...missingFrom(reference, [
      'A `text` arrives at once; for a question about what happens while someone types (a debounce, an autocomplete, a cancelled search) add `typing: { everyMs }` (API 1.69, `operationsDeclare.typing` in the help).',
    ]),
    ...missingFrom(readme, [
      '**Type a text key by key (MCP API 1.69).**',
      'one insertion, one `input` event and no key events',
      'one every 30 to 1,000 ms, up to 40 characters and 10 s in all',
      'no key is sent while the app is paused',
      'A secret is never typed this way',
      'saved as format 32 (`.study.v32.json`)',
      'a Codebook older than API 1.69 lists it as saved by a newer Codebook and keeps it',
    ]),
  ]

  // Assert
  assert.deepEqual(missing, [])
})
