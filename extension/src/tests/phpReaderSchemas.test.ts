import assert from 'node:assert/strict'
import { test } from 'node:test'

import { phpReadAnswerSchema } from '../phpReaderSchemas'

/** A PHP text as the reader sends it. */
const bytesOf = (text: string): string => Buffer.from(text).toString('base64')

const isAnswer = (answer: unknown): boolean =>
  phpReadAnswerSchema.safeParse(answer).success

/** The answer to a path that gave a value. */
function valueAnswer(value: unknown, more: Record<string, unknown> = {}) {
  return { kind: 'value', value, naming: [], isCut: false, ...more }
}

// Value: protects=a learner opens an object in an array in an object; fails_when=a level below the first is dropped or refused; no_claim=what the reader finds in a program
test('an answer holds values in values, as deep as they were asked for', () => {
  // Arrange
  const answer = valueAnswer(
    {
      kind: 'object',
      className: bytesOf('Shop\\Cart'),
      count: 3,
      naming: {},
      members: [
        {
          name: { kind: 'member', name: bytesOf('\0Shop\\Cart\0lines') },
          value: {
            kind: 'array',
            count: 120,
            naming: {},
            members: [
              {
                name: { kind: 'index', index: 0 },
                value: { kind: 'object', className: bytesOf('Shop\\Line') },
              },
            ],
          },
        },
        {
          name: { kind: 'member', name: bytesOf('paidAt') },
          value: { kind: 'uninitialized' },
        },
        {
          name: { kind: 'long-key', size: 5000 },
          value: { kind: 'null' },
        },
      ],
    },
    { isCut: true },
  )

  // Act
  const parsed = phpReadAnswerSchema.parse(answer)

  // Assert
  assert.deepEqual(parsed, answer)
})

// Value: protects=a secret that only the text beside it names, on whatever page it was asked for; fails_when=members or a leaf can arrive without what is needed to judge them; no_claim=the rule that judges them
test('members come with the texts that can name them a secret, and a path with those of each container', () => {
  // Arrange
  const members = [
    { name: { kind: 'index', index: 3 }, value: { kind: 'string', size: 7 } },
  ]
  const leaf = valueAnswer(
    { kind: 'string', size: 7, bytes: bytesOf('hunter2') },
    {
      naming: [{ names: [bytesOf('password')] }, { before: bytesOf('Cookie') }],
    },
  )

  // Assert
  assert.ok(
    isAnswer(
      valueAnswer({
        kind: 'array',
        count: 4,
        members,
        naming: { before: bytesOf('Cookie') },
      }),
    ),
  )
  assert.equal(
    isAnswer(valueAnswer({ kind: 'array', count: 4, members })),
    false,
  )
  assert.deepEqual(phpReadAnswerSchema.parse(leaf), leaf)
  assert.equal(isAnswer({ ...leaf, naming: undefined }), false)
})

// Value: protects=numbers and long texts read as PHP has them, and no part of a long text leaves the program; fails_when=a number is rounded by JSON, or a text above the bound arrives in part without its size; no_claim=the bound itself
test('a number travels as text, and a long text as its size alone', () => {
  for (const value of [
    { kind: 'int', text: '9223372036854775807' },
    { kind: 'float', text: '-0.0' },
    { kind: 'string', size: 5000 },
    { kind: 'string', size: 3, bytes: bytesOf('tea') },
  ])
    assert.ok(isAnswer(valueAnswer(value)), JSON.stringify(value))
  for (const value of [
    { kind: 'int', text: 5 },
    { kind: 'string', bytes: bytesOf('tea') },
  ])
    assert.equal(isAnswer(valueAnswer(value)), false, JSON.stringify(value))
})

// Value: protects=the chat reads a value or the reason why there is none, and the editor the test and its data set; fails_when=an answer has both or neither, or a data set without a name loses its number; no_claim=how a reason is worded
test('a path gives a value or a reason, and a test its data set by name or number', () => {
  // Arrange
  const missing = {
    kind: 'value',
    missing: 'not-set',
    naming: [],
    isCut: false,
  }
  const running = {
    className: bytesOf('Shop\\Tests\\CartTest'),
    methodName: bytesOf('testTotal'),
  }

  // Assert
  assert.ok(isAnswer(missing))
  assert.equal(isAnswer({ ...missing, value: { kind: 'null' } }), false)
  assert.equal(isAnswer({ kind: 'value', naming: [], isCut: false }), false)
  for (const answer of [
    { kind: 'test' },
    { kind: 'test', test: running },
    { kind: 'test', test: { ...running, dataSet: bytesOf('one tea') } },
    { kind: 'test', test: { ...running, dataSet: 0 } },
  ])
    assert.deepEqual(phpReadAnswerSchema.parse(answer), answer)
})

// Value: protects=Codebook from a program that answers in the reader's place; fails_when=an answer with an unknown kind, a text that is no Base64 or a field of its own is used; no_claim=who can write to the connection
test('an answer that is not the reader’s is refused as a whole', () => {
  for (const answer of [
    valueAnswer({ kind: 'closure' }),
    valueAnswer({ kind: 'string', size: 3, bytes: 'not base64!' }),
    { kind: 'variables', variables: [], isCut: false, note: 'more' },
    { kind: 'value', missing: 'forbidden', naming: [], isCut: false },
    { variables: [], isCut: false },
    null,
  ])
    assert.equal(isAnswer(answer), false, JSON.stringify(answer))
  assert.ok(isAnswer({ kind: 'variables', variables: [], isCut: false }))
  assert.ok(isAnswer({ kind: 'failed', message: 'Error at line 3' }))
})
