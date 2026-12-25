import assert from 'node:assert/strict'
import { test } from 'node:test'

import { z } from 'zod'

import { operationsRepositoryConfigSchema } from '../repositoryConfigSchemas'

/** The issues the version 3 schema gives a configuration whose one operation types a text, as `path: message` lines, or `accepted`. @example issuesOf({ text: 'cats', typing: { everyMs: 120 } }) // => 'accepted' */
function issuesOf(fields: Record<string, unknown>): string {
  const result = operationsRepositoryConfigSchema.safeParse({
    version: 3,
    adapter: 'vite-dev',
    book: {
      bookId: 'interface',
      revision: 1,
      nodeId: 'search',
      anchorIndex: 0,
    },
    source: {
      path: 'src/search.tsx',
      hash: 'a'.repeat(64),
      line: 12,
      column: 5,
    },
    participant: 'browser',
    afterOperation: 1,
    before: [{ kind: 'visible', selector: '#search' }],
    after: [{ kind: 'visible', selector: '#results' }],
    operations: [
      { kind: 'text', title: 'Type the term', selector: '#search', ...fields },
    ],
    inspections: [{ path: 'term', mode: 'value', required: true }],
  })
  return result.success
    ? 'accepted'
    : result.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('\n')
}

// Protects from: a natural pace or text refused, so a question on a debounce or an autocomplete has no run.
test('a text may be typed key by key at a pace from 30 to 1,000 ms, with letters of any language', () => {
  // Arrange
  const accepted = [
    { text: 'cats', typing: { everyMs: 30 } },
    { text: 'cats', typing: { everyMs: 1_000 } },
    { text: 'Zürich +1 日本 👍🏽', typing: { everyMs: 120 } },
    // 40 characters every 250 ms are 10 s.
    { text: 'a'.repeat(40), typing: { everyMs: 250 } },
  ]

  // Act
  const answers = accepted.map(issuesOf)

  // Assert
  assert.deepEqual(answers, ['accepted', 'accepted', 'accepted', 'accepted'])
})

// Protects from: a run that starts and then meets its 20 s bound in the middle of a typing, a secret whose first characters stand open in the page's values, or a line break sent as text.
test('a typing that cannot end in one operation, a secret and a control character are refused before the run, each with what to change', () => {
  // Arrange
  const refused: [Record<string, unknown>, string][] = [
    [
      { text: 'a'.repeat(41), typing: { everyMs: 30 } },
      'operations.0.typing: typing takes 1 to 40 characters, and this text has 41. Type the part the question is about.',
    ],
    [
      { text: '', typing: { everyMs: 30 } },
      'operations.0.typing: typing takes 1 to 40 characters, and this text has 0. Type the part the question is about.',
    ],
    [
      { text: 'a'.repeat(21), typing: { everyMs: 500 } },
      'operations.0.typing: typing may last 10 s in all, and 21 characters every 500 ms last 10.5 s. Shorten the text or the pace.',
    ],
    [
      { text: 'cats\n', typing: { everyMs: 120 } },
      'operations.0.typing: typing takes no line break, tab or other control character: declare a press operation with Enter or Tab for that key.',
    ],
    [
      { secret: 'ask-learner', typing: { everyMs: 120 } },
      'operations.0.typing: typing goes with text only: a secret is never typed key by key. Leave typing out.',
    ],
  ]
  for (const [fields, message] of refused) {
    // Act
    const issues = issuesOf(fields)
    // Assert
    assert.equal(issues, message)
  }
  // The field's own bounds.
  assert.match(
    issuesOf({ text: 'cats', typing: { everyMs: 29 } }),
    /^operations\.0\.typing\.everyMs: /,
  )
  assert.match(
    issuesOf({ text: 'cats', typing: { everyMs: 1_001 } }),
    /^operations\.0\.typing\.everyMs: /,
  )
})

// Protects from: a chat that never learns of the field, because the tool's own schema does not offer it.
test('the start schema a chat reads offers typing with its bounds beside text', () => {
  // Act
  const schema = JSON.stringify(
    z.toJSONSchema(operationsRepositoryConfigSchema, {
      io: 'input',
      unrepresentable: 'any',
    }),
  )

  // Assert
  assert.ok(
    schema.includes(
      '"typing":{"type":"object","properties":{"everyMs":{"type":"integer","minimum":30,"maximum":1000}},"required":["everyMs"],"additionalProperties":false}',
    ),
  )
})
