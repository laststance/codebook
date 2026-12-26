import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import {
  answerDeepWikiQuestionWithPrompt,
  type WikiAnswer,
  type WikiQuestionOptions,
} from '../utils/answerDeepWikiQuestion'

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

test('a model that took two minutes to choose the files is not offered to read more, so the answer comes within the limit of a question', async (context) => {
  // Arrange: the clock jumps after the files are read.
  let isLate = false
  const now = performance.now.bind(performance)
  context.mock.method(performance, 'now', () => now() + (isLate ? 120_000 : 0))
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
  assert.doesNotMatch(prompts[1]!, /READ:/)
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
    /\nFiles that hold a rare word of the question: \{"hydration":\["test\/ssr\.spec\.ts"\]\}/,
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
  assert.match(prompts[0]!, /\{"saverow":\["src\/z\.ts"\]\}/)
})

test('the request asks for every part of the question, the normal way first, whole conditions, and few words', async (context) => {
  // Act
  const { prompts } = await ask(
    context,
    { 'src/a.ts': 'export const a = 1\n' },
    'What is a, and where is it set?',
    ['It is one [[S1:1]].'],
  )

  // Assert
  assert.match(prompts[0]!, /- Every part has its answer\./)
  assert.match(prompts[0]!, /- The normal way comes first\./)
  assert.match(prompts[0]!, /- A condition is whole: /)
  assert.match(prompts[0]!, /the order of the calls, not of the definitions/)
  assert.match(
    prompts[0]!,
    /- What was asked for stands in the answer itself: /,
  )
  assert.match(prompts[0]!, /- A reason is complete: /)
  assert.match(prompts[0]!, /- Each sentence is true as it stands: /)
  assert.match(prompts[0]!, /about 120 words, fewer when the question is small/)
  // An answer showed a count as `$0$`, which the page draws as it stands.
  assert.match(prompts[0]!, /no dollar signs around a value/)
  // One small file is read whole and there is no other, so nothing can be asked for.
  assert.doesNotMatch(prompts[0]!, /READ:/)
})
