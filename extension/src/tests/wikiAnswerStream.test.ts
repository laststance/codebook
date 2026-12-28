import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { WIKI_CURSOR_PROMPT_LIMIT_BYTES } from '../constants'
import { answerDeepWikiQuestionWithPrompt } from '../utils/answerDeepWikiQuestion'
import { createCursorStreamReader } from '../utils/cursorStreamText'
import { requestEditorModelText } from '../utils/requestEditorModelText'

import { writeWikiSources } from './utils/writeWikiSources'

/** One event of the Cursor CLI's stream as its line. */
const line = (event: object): string => `${JSON.stringify(event)}\n`
const chunk = (text: string): string =>
  line({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
    session_id: 's',
    timestamp_ms: 1,
  })
const wholeMessage = (text: string, more: object = {}): string =>
  line({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
    session_id: 's',
    ...more,
  })
const result = (text: string, more: object = {}): string =>
  line({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    session_id: 's',
    ...more,
  })
const requestLine = line({
  type: 'user',
  message: {
    role: 'user',
    content: [
      { type: 'text', text: 'q'.repeat(WIKI_CURSOR_PROMPT_LIMIT_BYTES) },
    ],
  },
})

// Bug: the page showed nothing until the whole answer was there; and the stream repeats the request and holds each message twice.
test('Cursor’s stream gives the answer as it is written and each sentence once, in the forms of both Cursor CLIs', () => {
  // Arrange: Cursor's own CLI ends with the whole message; the one built on Grok Build writes thoughts between and names a model call.
  const streams = [
    [
      line({ type: 'system', subtype: 'init', cwd: '/tmp' }),
      requestLine,
      chunk('Five '),
      chunk('rows.'),
      wholeMessage('Five rows.'),
      result('Five rows.'),
    ],
    [
      line({ type: 'system', subtype: 'init', model: 'grok-4' }),
      requestLine,
      line({
        type: 'thinking',
        subtype: 'delta',
        text: 'Hm.',
        timestamp_ms: 1,
      }),
      line({ type: 'thinking', subtype: 'completed', timestamp_ms: 1 }),
      chunk('Five '),
      wholeMessage('Five ', { timestamp_ms: 1, model_call_id: 'm' }),
      'a warning the CLI prints\n',
      chunk('rows.'),
      wholeMessage('rows.'),
      result('Five rows.'),
    ],
  ]

  // Act: the bytes come cut anywhere, also inside a character.
  const read = streams.map((lines) => {
    const seen: string[] = []
    const reader = createCursorStreamReader((text) => seen.push(text))
    const bytes = Buffer.from(lines.join(''))
    for (let from = 0; from < bytes.length; from += 7)
      reader.push(bytes.subarray(from, from + 7))
    return { seen, whole: reader.end() }
  })

  // Assert
  assert.deepEqual(read, [
    { seen: ['Five ', 'Five rows.'], whole: 'Five rows.' },
    { seen: ['Five ', 'Five rows.'], whole: 'Five rows.' },
  ])
})

/** Reads a recorded stream of the real Cursor CLI, whose paths and ids are replaced. Tests run from `dist/tests`. */
const recordedStream = (name: string): Promise<Buffer> =>
  readFile(
    join(__dirname, '../../src/tests/fixtures/cursor-streams', `${name}.jsonl`),
  )

/** Reads a stream as the page hears it. */
function readStream(stream: Buffer | string): {
  seen: string[]
  whole: string
} {
  const seen: string[] = []
  const reader = createCursorStreamReader((text) => seen.push(text))
  reader.push(Buffer.from(stream))
  return { seen, whole: reader.end() }
}
const toolCall = line({
  type: 'tool_call',
  subtype: 'started',
  timestamp_ms: 1,
})

// Bug: when the model said a sentence and then tried a tool, the page showed the sentence twice until the answer was complete.
test('a part of an answer that Cursor writes once more before a tool call stands once on the page at every moment, and so does a word it repeats', async () => {
  // Arrange: a stream of Cursor CLI 2.0.25 without a tool call, and one whose first part cites a line and repeats a word and a line end.
  const streams = [
    await recordedStream('one-part'),
    [
      ...['ha', 'ha', '\n', '\n', 'ha [[S1:1]]'].map(chunk),
      chunk('haha\n\nha [[S1:1]]'),
      toolCall,
      chunk('!'),
      wholeMessage('!'),
      result('haha\n\nha [[S1:1]]!'),
    ].join(''),
  ]

  // Act
  const read = streams.map(readStream)

  // Assert
  assert.deepEqual(
    read.map(({ whole }) => whole),
    [
      'I will list the numbers one through five in words, one per line.\n\none\ntwo\nthree\nfour\nfive',
      'haha\n\nha [[S1:1]]!',
    ],
  )
  for (const { seen, whole } of read) {
    assert.ok(seen.length > 1)
    // Every text the page got is the beginning of the answer.
    assert.deepEqual(
      seen.filter((text) => !whole.startsWith(text)),
      [],
    )
    assert.equal(seen.at(-1), whole)
  }
})

// Bug: an answer in Cursor began with what the model was about to do ("I first check the skill's steps"), before a tool call that is always denied.
test('what Cursor’s model says before it tries a tool leaves the page at the tool call and is no part of the answer', async () => {
  // Arrange: a stream of Cursor CLI 2.0.25.
  const stream = await recordedStream('two-parts')

  // Act
  const { seen, whole } = readStream(stream)

  // Assert
  assert.equal(whole, '合計は 58 です。')
  const emptiedAt = seen.indexOf('')
  assert.equal(seen[emptiedAt - 1], 'values.txt を読んで数値の合計を出します。')
  assert.equal(seen.at(-1), '合計は 58 です。')
})

// Bug: taking plans out must not take out an answer, the first sentence of a retried one, the reply that chooses files, or all there is.
test('before a tool call a text with a citation, a reply in JSON, the words a retried answer begins with and a text nothing follows stay', () => {
  // Arrange
  const streams = [
    [
      chunk('I look.'),
      toolCall,
      chunk('Five rows [[S1:2]].'),
      toolCall,
      chunk(' I look again.'),
      toolCall,
      chunk(' Not three.'),
      result('I look.Five rows [[S1:2]]. I look again. Not three.'),
    ],
    [
      chunk('{ "paths": ["src/a.ts"] }'),
      toolCall,
      chunk('Done.'),
      result('{ "paths": ["src/a.ts"] }Done.'),
    ],
    [chunk('Five rows.'), toolCall, result('Five rows.')],
    // After a retry the final text is the last attempt alone, which begins as the one before it.
    [
      chunk('Five rows.'),
      toolCall,
      chunk('Five rows.'),
      chunk(' [[S1:1]]'),
      result('Five rows. [[S1:1]]'),
    ],
    // The final text holds something else, so nothing is taken from it.
    [chunk('I look.'), toolCall, chunk('Five.'), result('Five. I look.')],
  ]

  // Act
  const answers = streams.map((lines) => readStream(lines.join('')).whole)

  // Assert
  assert.deepEqual(answers, [
    'Five rows [[S1:2]]. Not three.',
    '{ "paths": ["src/a.ts"] }Done.',
    'Five rows.',
    'Five rows. [[S1:1]]',
    'Five. I look.',
  ])
})

// Bug: text that stood twice in the stream, after the CLI sent a model call again, stayed doubled in the answer.
test('the result of Cursor’s stream decides, also when a part of it stood in the stream twice', () => {
  // Arrange
  const reader = createCursorStreamReader(() => {})
  const lines = [
    chunk('Five '),
    wholeMessage('Five ', { timestamp_ms: 1 }),
    line({ type: 'retry', subtype: 'starting', attempt: 1, timestamp_ms: 1 }),
    chunk('Five rows: 五'),
    result('Five rows: 五'),
  ]

  // Act
  reader.push(Buffer.from(lines.join('')))

  // Assert
  assert.equal(reader.end(), 'Five rows: 五')
})

// Bug: a run that failed half way was shown as a complete answer.
test('a stream without a result, with a failed or empty one, or with a line without end is no answer', () => {
  // Arrange
  const readerOf = (lines: string[]): (() => string) => {
    const reader = createCursorStreamReader(() => {})
    return () => {
      reader.push(Buffer.from(lines.join('')))
      return reader.end()
    }
  }

  // Act / Assert
  assert.throws(readerOf([chunk('Five ')]), /could not answer/)
  assert.throws(
    readerOf([result('No.', { subtype: 'error', is_error: true })]),
    /could not answer/,
  )
  assert.throws(readerOf([result('  ')]), /empty Wiki answer/)
  assert.throws(readerOf(['x'.repeat(1_048_577)]), /response limit/)
  // Counted in bytes, and of a line that is complete as well.
  assert.throws(readerOf(['五'.repeat(350_000)]), /response limit/)
  assert.throws(readerOf([`${'x'.repeat(1_048_577)}\n`]), /response limit/)
})

test('a stream that wrote more than an answer may hold is full, and what came is kept without a result', () => {
  // Arrange
  const reader = createCursorStreamReader(() => {})

  // Act
  reader.push(Buffer.from(chunk('x'.repeat(12_000))))
  const isFullAtLimit = reader.isFull()
  reader.push(Buffer.from(chunk('y')))

  // Assert
  assert.equal(isFullAtLimit, false)
  assert.equal(reader.isFull(), true)
  assert.equal(reader.end(), `${'x'.repeat(12_000)}y`)
})

/** A model of the editor whose chunks a test releases one by one. */
function createHeldModel(): {
  model: Parameters<typeof requestEditorModelText>[0]
  write(chunk: string): Promise<void>
  finish(): Promise<void>
} {
  const waiting: ((step: IteratorResult<string>) => void)[] = []
  const settle = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve))
  const text = {
    [Symbol.asyncIterator]: () => ({
      next: () =>
        new Promise<IteratorResult<string>>((resolve) => {
          waiting.push(resolve)
        }),
    }),
  }
  return {
    model: { sendRequest: async () => ({ text, stream: text }) },
    async write(value): Promise<void> {
      waiting.shift()!({ value, done: false })
      await settle()
    },
    async finish(): Promise<void> {
      waiting.shift()!({ value: undefined, done: true })
      await settle()
    },
  }
}

// Bug: a model that stopped in the middle of a sentence kept the question running for ever; and a limit from the start would cut the time a learner needs for the consent dialog.
test('a VS Code model may take its time to begin, and is given up two minutes after its last words', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { model, write } = createHeldModel()
  const heard: string[] = []
  const answer = requestEditorModelText(model, {} as never, undefined, (text) =>
    heard.push(text),
  ).then(
    () => 'answered',
    (error: Error) => error.message,
  )
  await new Promise((resolve) => setImmediate(resolve))

  // Act: the learner reads the consent dialog for five minutes; the model writes twice and falls silent.
  context.mock.timers.tick(300_000)
  await write('Five ')
  context.mock.timers.tick(119_000)
  await write('rows')
  context.mock.timers.tick(120_000)

  // Assert
  assert.deepEqual(heard, ['Five ', 'Five rows'])
  assert.equal(
    await answer,
    'The editor model wrote nothing more for 120 seconds. Ask again or choose another model.',
  )
})

// Bug: the text came to the page only once the whole answer was checked, and one wrong line cost all of it.
test('an answer is told while it is written, its files first, its citations with it, and without the signs that are not whole', async (context) => {
  // Arrange
  const { root, sources } = await writeWikiSources(context, {
    'src/rows.ts': 'const OUTPUT_ROWS = 5\nshow(OUTPUT_ROWS)\n',
  })
  const told: unknown[] = []

  // Act
  const answer = await answerDeepWikiQuestionWithPrompt(
    async (_prompt, onText) => {
      onText('It shows **five** rows [[S1')
      onText('It shows **five** rows [[S1:1]]. Not three [[S1:77]].')
      return 'It shows **five** rows [[S1:1]]. Not three [[S1:77]].'
    },
    root,
    sources,
    'How many rows are shown?',
    'vscode',
    [],
    {
      onReading: ({ readSources }) =>
        told.push(readSources.map(({ path }) => path)),
      onText: (text, citations) => told.push([text, Object.keys(citations)]),
    },
  )

  // Assert
  assert.deepEqual(told, [
    ['src/rows.ts'],
    ['It shows **five** rows', []],
    ['It shows **five** rows [[S1:1]]. Not three.', ['S1:1']],
  ])
  assert.equal(answer.answer, 'It shows **five** rows [[S1:1]]. Not three.')
  assert.equal(answer.notSeen.droppedMarks, 1)
  assert.equal(answer.citations[0]?.path, 'src/rows.ts')
})
