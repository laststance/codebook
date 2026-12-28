import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import {
  answerDeepWikiQuestionWithPrompt,
  type WikiAnswer,
  type WikiQuestionOptions,
} from '../utils/answerDeepWikiQuestion'
import { describeWikiReading } from '../utils/describeWikiReading'

import { quotedSourcesOf } from './utils/quotedSourcesOf'
import { writeWikiSources } from './utils/writeWikiSources'

/**
 * Asks one question about a repository of the given files, with a model that gives the replies in their order.
 * @param context - The test, which removes the repository.
 * @param files - The text of each file by its path.
 * @param question - The learner's question.
 * @param replies - What the model writes to each request.
 * @param options - The conversation and the limit of the request.
 * @returns Every request and the answer.
 */
async function ask(
  context: TestContext,
  files: Record<string, string>,
  question: string,
  replies: string[],
  options: WikiQuestionOptions = {},
): Promise<{ prompts: string[]; answer: WikiAnswer }> {
  const { root, sources } = await writeWikiSources(context, files)
  const prompts: string[] = []
  const answer = await answerDeepWikiQuestionWithPrompt(
    async (prompt, onText) => {
      const reply = replies[prompts.length]
      if (reply === undefined) throw new Error('The model is asked too often.')
      prompts.push(prompt)
      for (let end = 1; end <= reply.length; end++) onText(reply.slice(0, end))
      return reply
    },
    root,
    sources,
    question,
    'vscode',
    [],
    options,
  )
  return { prompts, answer }
}

/** A file of numbered statements that is longer than what a question brings of one file. */
const LONG_FILE = Array.from(
  { length: 2_000 },
  (_, index) => `  step(${index + 1}, 'what the statement does here')`,
)

// Bug: of a file of 117 lines the model got 80, and the answer said that omitted lines kept it from the point.
test('a file of 117 lines reaches the model whole, so no part of the answer is missing for room', async (context) => {
  // Arrange
  const lines = Array.from(
    { length: 117 },
    (_, index) => `  bundle(${index + 1})`,
  )

  // Act
  const { prompts, answer } = await ask(
    context,
    { 'build.config.ts': lines.join('\n') },
    'Which formats does it write?',
    ['Three [[S1:117]].'],
  )

  // Assert
  assert.match(quotedSourcesOf(prompts[0]!), /1:   bundle\(1\)\\n2: /)
  assert.match(quotedSourcesOf(prompts[0]!), /117:   bundle\(117\)/)
  assert.deepEqual(answer.readSources[0]?.shown, 117)
})

// Bug: an answer said that the source does not settle what a file one import further settles.
test('a model that misses code asks for it once, gets the lines, and answers from them', async (context) => {
  // Arrange
  const lines = LONG_FILE.with(1_499, '  if (retries > LIMIT) throw lastError')
  const shown: string[] = []

  // Act
  const { prompts, answer } = await ask(
    context,
    { 'src/long.ts': lines.join('\n') },
    'What does step 3 do?',
    [
      'READ: src/long.ts:1490-1510',
      'After the limit it throws the last error [[S1:1500]].',
    ],
    { onText: (text) => shown.push(text) },
  )

  // Assert
  assert.equal(prompts.length, 2)
  assert.doesNotMatch(prompts[0]!, /lastError/)
  assert.match(
    quotedSourcesOf(prompts[1]!),
    /1500:   if \(retries > LIMIT\) throw lastError/,
  )
  assert.equal(answer.citations[0]?.line, 1_500)
  // The page never showed what the model asked for.
  assert.equal(
    shown.at(-1),
    'After the limit it throws the last error [[S1:1500]].',
  )
  assert.equal(shown.filter((text) => text.includes('READ')).length, 0)
})

test('a model may look twice, and then it is asked to answer from what it has', async (context) => {
  // Act
  const { prompts } = await ask(
    context,
    { 'src/long.ts': LONG_FILE.join('\n') },
    'What does step 3 do?',
    [
      'READ: src/long.ts:900-910',
      'READ: src/long.ts:1800-1810',
      'It writes [[S1:1800]].',
    ],
  )

  // Assert
  assert.equal(prompts.length, 3)
  assert.match(prompts[0]!, /Reply with one line alone: `READ:`/)
  assert.match(prompts[1]!, /Reply with one line alone: `READ:`/)
  assert.doesNotMatch(prompts[2]!, /READ:/)
})

test('a model that asks for something no source holds is asked to answer at once', async (context) => {
  // Act
  const { prompts, answer } = await ask(
    context,
    { 'src/long.ts': LONG_FILE.join('\n') },
    'What does step 3 do?',
    ['READ: src/gone.ts, noSuchName', 'It is not shown [[S1:3]].'],
  )

  // Assert
  assert.equal(prompts.length, 2)
  assert.doesNotMatch(prompts[1]!, /READ:/)
  assert.equal(answer.answer, 'It is not shown [[S1:3]].')
})

test('a model that goes on asking after it was told to answer is reported, and its request is not shown as an answer', async (context) => {
  // Act / Assert
  await assert.rejects(
    ask(
      context,
      { 'src/long.ts': LONG_FILE.join('\n') },
      'What does step 3 do?',
      ['READ: src/gone.ts', 'READ: src/gone.ts'],
    ),
    /The editor model asked for more source and wrote no answer/,
  )
})

test('a model that takes little is not offered to read more', async (context) => {
  // Act
  const { prompts } = await ask(
    context,
    { 'src/long.ts': LONG_FILE.join('\n') },
    'What does step 3 do?',
    ['It writes [[S1:3]].'],
    { promptLimitBytes: 16_384 },
  )

  // Assert
  assert.doesNotMatch(prompts[0]!, /READ:/)
  assert.ok(Buffer.byteLength(prompts[0]!) <= 16_384)
})

for (const [spentMs, isOffered] of [
  [150_000, true],
  [250_000, false],
] as const)
  test(`a model that took ${spentMs / 1_000} s to choose the files is ${isOffered ? '' : 'not '}offered to read more, because two more such requests ${isOffered ? 'fit' : 'do not fit'} into the ten minutes of a question`, async (context) => {
    // Arrange: the clock jumps while the model chooses the files.
    let isLate = false
    const now = performance.now.bind(performance)
    context.mock.method(
      performance,
      'now',
      () => now() + (isLate ? spentMs : 0),
    )
    const files = Object.fromEntries(
      ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => [
        `src/${name}.ts`,
        `export const ${name} = 1\n`,
      ]),
    )
    const { root, sources } = await writeWikiSources(context, files)
    const prompts: string[] = []

    // Act
    await answerDeepWikiQuestionWithPrompt(
      async (prompt) => {
        prompts.push(prompt)
        isLate = true
        return prompts.length === 1
          ? '{"paths":["src/a.ts"],"terms":[]}'
          : 'It is one [[S1:1]].'
      },
      root,
      sources,
      'What is set?',
      'cursor',
    )

    // Assert
    assert.equal(prompts.length, 2)
    assert.equal(prompts[1]!.includes('`READ:`'), isOffered)
  })

// Bug: an answer of more than 12,000 characters was thrown away after the learner had watched it being written.
test('an answer that is too long is shown up to its limit and says that it was cut', async (context) => {
  // Arrange: the cut falls into a block of code.
  const long = `It lists the rows [[S1:1]].\n\n\`\`\`ts\n${'run()\n'.repeat(3_000)}`

  // Act
  const { answer } = await ask(
    context,
    { 'src/a.ts': 'export const a = 1\n' },
    'What is a?',
    [long],
  )

  // Assert
  assert.ok(answer.answer.startsWith('It lists the rows'))
  assert.ok(
    answer.answer.endsWith(
      '\n```\n\nCodebook cut the answer here, because it is longer than 12,000 characters. Ask for the part you miss.',
    ),
  )
  assert.equal(answer.citations[0]?.path, 'src/a.ts')
})

// Bug: a question about a hydration test was answered from two other tests, although one file alone holds the word.
test('the request that chooses files names the file that alone holds a word of the question', async (context) => {
  // Arrange
  const files = Object.fromEntries(
    ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => [
      `src/${name}.ts`,
      `export const ${name} = 1\n`,
    ]),
  )

  // Act
  const { prompts } = await ask(
    context,
    { ...files, 'test/ssr.spec.ts': "it('Handles hydration')\n" },
    'Why does the first hydration fail?',
    ['{"paths":["test/ssr.spec.ts"],"terms":[]}', 'It differs [[S1:1]].'],
  )

  // Assert
  assert.match(
    prompts[0]!,
    /says where to look: \{"hydration":\{"fileCount":1,"files":\["test\/ssr\.spec\.ts"\]\}\}\n/,
  )
})

// Bug: in `hydrationが失敗する` the name was read as one word with the Japanese after it, so no file matched.
test('a code name written against Japanese words is looked for by itself', async (context) => {
  // Arrange
  const files = Object.fromEntries(
    ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => [
      `src/${name}.ts`,
      `export const ${name} = 1\n`,
    ]),
  )

  // Act
  const { prompts } = await ask(
    context,
    { ...files, 'src/z.ts': 'export function saveRow() {}\n' },
    'saveRowはいつ呼ばれますか？',
    ['{"paths":["src/z.ts"],"terms":[]}', '呼ばれません [[S1:1]]。'],
  )

  // Assert
  assert.match(
    prompts[0]!,
    /\{"saverow":\{"fileCount":1,"files":\["src\/z\.ts"\]\}\}/,
  )
})

// Protects: a mark that the page cannot turn into a link, a count drawn as a formula, and a request to read more where nothing is left to read.
test('the request names the marks the page reads, and offers no further file when the only one is read whole', async (context) => {
  // Act
  const { prompts } = await ask(
    context,
    { 'src/a.ts': 'export const a = 1\n' },
    'What is a, and where is it set?',
    ['It is one [[S1:1]].'],
  )

  // Assert
  assert.match(prompts[0]!, /\[\[S1:21\]\] or \[\[S1:20-24\]\]/)
  // An answer showed a count as `$0$`, which the page draws as it stands.
  assert.match(prompts[0]!, /no dollar signs around a value/)
  // One small file is read whole and there is no other, so nothing can be asked for.
  assert.doesNotMatch(prompts[0]!, /READ:/)
})

/** A Python file that is too long to be sent whole: 1,500 lines that mention `減らす` stand before the function itself, and as many behind it. */
const LONG_STOCK_FILE = [
  ...Array.from({ length: 1_500 }, (_, index) =>
    `step(${index}, "before 減らす")`.padEnd(100, '#'),
  ),
  '',
  'def 減らす(数):',
  '    return 数 - 一回分',
  '',
  ...Array.from({ length: 1_500 }, (_, index) =>
    `step(${index}, "after 減らす")`.padEnd(100, '#'),
  ),
].join('\n')

// Value: protects=a learner who asks what a function does without knowing its file: its declaration reaches the model, in any script; fails_when=the names of a question count only in a file it names, or a name outside a to z is dropped from the question or from the model's choice; no_claim=the model's answer
test('a function the question or the model names is sent with its body, whichever file holds it', async (context) => {
  // Arrange
  const others = Object.fromEntries(
    Array.from({ length: 7 }, (_, index) => [
      `src/other${index}.py`,
      `def other${index}():\n    pass\n`,
    ]),
  )

  // Act
  const inFewFiles = await ask(
    context,
    { 'src/stock.py': LONG_STOCK_FILE },
    'What does `減らす` do?',
    ['It takes one.'],
  )
  const namedByTheQuestion = await ask(
    context,
    { 'src/stock.py': LONG_STOCK_FILE, ...others },
    'What does `減らす` do?',
    ['{"paths":["src/stock.py"]}', 'It takes one.'],
  )
  const namedByTheModel = await ask(
    context,
    { 'src/stock.py': LONG_STOCK_FILE, ...others },
    'How does the stock get smaller?',
    ['{"paths":["src/stock.py"],"terms":["減らす"]}', 'It takes one.'],
  )

  // Assert
  for (const { prompts } of [inFewFiles, namedByTheQuestion, namedByTheModel]) {
    assert.match(
      quotedSourcesOf(prompts.at(-1)!),
      /1502: def 減らす\(数\):\\n1503:     return 数 - 一回分/,
    )
  }
})

// Value: protects=a learner whose question is about a file that is not read: the answer names it, and a Wiki of such files alone does not send them to an update that changes nothing; fails_when=the file is left out without a word, or the refusal asks for an update; no_claim=what the model says about it
test('an indexed file of more than 1 MiB is named under the answer, and in the refusal when no other source is left', async (context) => {
  // Arrange
  const large = `${'-- door\n'.repeat(131_073)}`
  const small = 'export const DOORS = 5\n'

  // Act
  const { answer } = await ask(
    context,
    { 'db/seed.sql': large, 'src/doors.ts': small },
    'How many doors are there?',
    ['Five [[S1:1]].'],
  )
  const refusal = ask(
    context,
    { 'db/seed.sql': large },
    'How many doors are there?',
    [],
  )

  // Assert
  assert.deepEqual(describeWikiReading(answer.readSources, answer.notSeen), [
    'Not read, because a question reads files of up to 1 MiB: db/seed.sql.',
  ])
  await assert.rejects(refusal, (error: Error) => {
    assert.match(error.message, /up to 1 MiB: db\/seed\.sql\./)
    assert.doesNotMatch(error.message, /Update/)
    return true
  })
})
