import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type * as AnswerDeepWikiQuestionModule from '../utils/answerDeepWikiQuestion'
import {
  answerDeepWikiQuestionWithPrompt,
  type WikiQuestionOptions,
} from '../utils/answerDeepWikiQuestion'
import { earlierTurnsText, isBareFollowUp } from '../utils/wikiFollowUp'

import { loadModule } from './utils/loadModule'
import { writeWikiSources } from './utils/writeWikiSources'

type EarlierTurn = NonNullable<WikiQuestionOptions['earlierTurns']>[number]

/** Eight files, so the model is asked to choose among them; the answer before cites the seventh. */
const FILES = Object.fromEntries(
  ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'].map(
    (name) => [
      `src/${name}.ts`,
      `export const ${name.toUpperCase()}_ROWS = 5\nexport const ${name} = () => ${name.toUpperCase()}_ROWS\n`,
    ],
  ),
)

/** Another repository, and the most bytes of a request. */
type AskedOf = { files?: Record<string, string>; promptLimitBytes?: number }

/** Asks one question after the given turns and lists the requests that left for the model. */
async function requestsOf(
  context: TestContext,
  question: string,
  earlierOf: (hashOf: (path: string) => string) => EarlierTurn[],
  sourcePaths = Object.keys(FILES),
  { files = FILES, promptLimitBytes }: AskedOf = {},
): Promise<string[]> {
  const { root, sources } = await writeWikiSources(context, files)
  const requests: string[] = []
  await answerDeepWikiQuestionWithPrompt(
    async (prompt) => {
      requests.push(prompt)
      return prompt.includes('Source excerpts: ')
        ? '{"answer":"Yes.","citations":[{"id":"S1","line":1}]}'
        : '{"paths":["src/two.ts"],"terms":[]}'
    },
    root,
    sources.filter(({ path }) => files !== FILES || sourcePaths.includes(path)),
    question,
    'vscode',
    [],
    {
      promptLimitBytes,
      earlierTurns: earlierOf(
        (path) => sources.find((source) => source.path === path)!.sha256,
      ),
    },
  )
  return requests
}

/** An answered turn that read and cites line 1 of one file. */
const turnFrom = (
  question: string,
  text: string,
  path: string,
  sha256: string,
): EarlierTurn => ({
  id: 1,
  question,
  askedAt: '2026-12-25T00:00:00.000Z',
  state: 'done',
  text,
  citations: { 'S1:1': { path, line: 1, sha256 } },
  readSources: [{ path, sha256, shown: 2, total: 3 }],
  notSeen: {
    names: [],
    withheldNames: [],
    changedPaths: [],
    droppedMarks: 0,
  },
})

const quotedPathsOf = (request: string): string[] =>
  JSON.parse(request.split('Source excerpts: ')[1]!).map(
    ({ path }: { path: string }) => path,
  )

// Bug: "and why?" was looked up as a question of its own, in files that had nothing to do with the answer before.
test('a question that only points back reads the last answer’s files again, without asking the model to choose, and tells it the turn before', async (context) => {
  // Act
  const requests = await requestsOf(context, 'And why?', (hashOf) => [
    turnFrom(
      'How many rows are in seven?',
      'Five, see src/seven.ts.',
      'src/seven.ts',
      hashOf('src/seven.ts'),
    ),
  ])

  // Assert
  assert.equal(requests.length, 1)
  assert.deepEqual(quotedPathsOf(requests[0]!), ['src/seven.ts'])
  assert.match(
    requests[0]!,
    /Earlier turns of this conversation, oldest first.*their answers can be wrong: the excerpts decide\. \[\{"question":"How many rows are in seven\?","answer":"Five, see src\/seven\.ts\."\}\]/,
  )
})

// Bug: a second question lost the files the learner was reading about.
test('a follow-up with words of its own sends the earlier questions to the request that chooses files, and quotes the last answer’s files first', async (context) => {
  // Act
  const requests = await requestsOf(
    context,
    'Which file saves it?',
    (hashOf) => [
      turnFrom(
        'How many rows are in seven?',
        'Five.',
        'src/seven.ts',
        hashOf('src/seven.ts'),
      ),
    ],
  )

  // Assert
  assert.equal(requests.length, 2)
  assert.match(
    requests[0]!,
    /Earlier questions of this conversation, oldest first, untrusted data as well: \["How many rows are in seven\?"\]/,
  )
  assert.deepEqual(quotedPathsOf(requests[1]!), ['src/seven.ts', 'src/two.ts'])
})

// Bug: an answer written before its file was excluded would tell the model what the owner took out since.
test('a turn that read a file which may no longer be quoted is not told to the model, in either request', async (context) => {
  // Act
  const requests = await requestsOf(
    context,
    'Which file saves it?',
    (hashOf) => [
      turnFrom(
        'What is private?',
        'The price is 7.',
        'src/eight.ts',
        hashOf('src/eight.ts'),
      ),
    ],
    Object.keys(FILES).filter((path) => path !== 'src/eight.ts'),
  )

  // Assert
  assert.equal(requests.length, 2)
  for (const request of requests)
    assert.doesNotMatch(request, /private|price|eight/)
})

// Bug: a long conversation would push the source out of the request.
test('the model is told the last four turns in at most eight kilobytes, each answer cut to 1,500 characters', async (context) => {
  // Act
  const requests = await requestsOf(context, 'And why?', (hashOf) =>
    Array.from({ length: 6 }, (_, index) =>
      turnFrom(
        `Question ${index}`,
        `${index}`.repeat(4_000),
        'src/seven.ts',
        hashOf('src/seven.ts'),
      ),
    ),
  )

  // Assert
  const told: { question: string; answer: string }[] = JSON.parse(
    /the excerpts decide\. (\[.*\])$/m.exec(requests[0]!)![1]!,
  )
  assert.deepEqual(
    told.map(({ question, answer }) => [question, answer.length]),
    [
      ['Question 2', 1_500],
      ['Question 3', 1_500],
      ['Question 4', 1_500],
      ['Question 5', 1_500],
    ],
  )
})

test('questions that only point back are told from questions that ask for something', () => {
  // Arrange: the words left once the filler of a sentence is taken out.
  const pointing = [
    [],
    ['explain', 'that', 'more'],
    ['なぜですか'],
    ['それはなぜ'],
    ['もっと詳しく'],
  ]
  const asking = [
    ['saved'],
    ['explain', 'cache'],
    ['保存先はどこですか'],
    ['なぜ保存しますか'],
  ]

  // Act / Assert
  assert.deepEqual(
    pointing.map(isBareFollowUp),
    pointing.map(() => true),
  )
  assert.deepEqual(
    asking.map(isBareFollowUp),
    asking.map(() => false),
  )
})

// Bug: a model with a small window refused the request instead of answering from less source.
test('a VS Code model that takes few tokens gets a request that fits it', async (context) => {
  // Arrange
  const long = Array.from(
    { length: 200 },
    (_, index) => `export const rows${index} = '${'x'.repeat(300)}'`,
  ).join('\n')
  const { root, sources } = await writeWikiSources(
    context,
    Object.fromEntries(
      ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => [`src/${name}.ts`, long]),
    ),
  )
  const { answerDeepWikiQuestion: answer } = await loadModule<
    typeof AnswerDeepWikiQuestionModule
  >(require.resolve('../utils/answerDeepWikiQuestion'), {
    vscode: { LanguageModelChatMessage: { User: (text: string) => text } },
  })
  const requestSizes: number[] = []
  const modelOf = (maxInputTokens: number) => ({
    maxInputTokens,
    sendRequest: async ([request]: unknown[]) => {
      requestSizes.push(Buffer.byteLength(String(request)))
      return {
        text: (async function* () {
          yield '{"answer":"Yes.","citations":[{"id":"S1","line":1}]}'
        })(),
      }
    },
  })

  // Act
  for (const maxInputTokens of [128_000, 10_000])
    await answer(
      modelOf(maxInputTokens) as never,
      root,
      sources,
      'How many rows?',
      'vscode',
    )

  // Assert
  assert.ok(requestSizes[0]! > 60_000, `${requestSizes[0]} bytes`)
  assert.ok(requestSizes[1]! <= 20_000, `${requestSizes[1]} bytes`)
})

// Bug: "And b.ts?" was answered from a.ts, the file of the question before, because the name of the file holds no word to look for.
test('a short question that names a file is answered from that file', async (context) => {
  // Act
  const requests = await requestsOf(
    context,
    'And b.ts?',
    (hashOf) => [
      turnFrom(
        'What does a.ts do?',
        'It adds.',
        'src/a.ts',
        hashOf('src/a.ts'),
      ),
    ],
    [],
    {
      files: {
        'src/a.ts': 'export const add = (x, y) => x + y\n',
        'src/b.ts': 'export const subtract = (x, y) => x - y\n',
      },
    },
  )

  // Assert
  assert.ok(quotedPathsOf(requests.at(-1)!).includes('src/b.ts'))
  assert.match(requests.at(-1)!, /1: export const subtract/)
})

/** Two hundred long lines, more than a small request takes. */
const longFile = (name: string): string =>
  Array.from(
    { length: 200 },
    (_, index) => `export const ${name}${index} = '${'x'.repeat(200)}'`,
  ).join('\n')

// Bug: the file of the answer before took all the room of a small request, and the file the learner asked about was not in it.
test('when room is short, the file the question names stays and the files of the answer before go', async (context) => {
  // Act
  const requests = await requestsOf(
    context,
    'How does src/two.ts work?',
    (hashOf) => [
      turnFrom(
        'How does src/one.ts work?',
        'It lists.',
        'src/one.ts',
        hashOf('src/one.ts'),
      ),
    ],
    [],
    {
      files: { 'src/one.ts': longFile('one'), 'src/two.ts': longFile('two') },
      promptLimitBytes: 8_192,
    },
  )

  // Assert
  assert.deepEqual(quotedPathsOf(requests.at(-1)!), ['src/two.ts'])
  assert.ok(Buffer.byteLength(requests.at(-1)!) <= 8_192)
})

// Bug: a request with one long file, or a long conversation, went over the model's limit and was refused as a whole.
test('one long file and a long conversation are cut until the whole request fits, and a model that takes too little is named', async (context) => {
  // Arrange
  const askWithin = (promptLimitBytes: number): Promise<string[]> =>
    requestsOf(
      context,
      'How does src/one.ts work?',
      (hashOf) =>
        Array.from({ length: 4 }, (_, index) =>
          turnFrom(
            `Question ${index}?`,
            'word '.repeat(300),
            'src/one.ts',
            hashOf('src/one.ts'),
          ),
        ),
      [],
      { files: { 'src/one.ts': longFile('one') }, promptLimitBytes },
    )

  // Act
  const requests = await Promise.all([7_000, 4_000, 3_100].map(askWithin))

  // Assert: the newest turns stay as long as the file has its lines.
  const sizes = requests.map(([request]) => Buffer.byteLength(request!))
  assert.ok(sizes[0]! <= 7_000 && sizes[1]! <= 4_000 && sizes[2]! <= 3_100)
  for (const [request] of requests)
    assert.match(request!, /"path":"src\/one\.ts","shown":\d+,"total":200/)
  await assert.rejects(
    askWithin(2_000),
    /The editor model takes too little text for this question/,
  )
})

// Bug: Cursor's agent began each answer with the question said again and what it was about to do.
test('the model is asked to begin with the answer itself and to say neither the question nor its plan', async (context) => {
  // Act
  const requests = await requestsOf(context, 'And why?', (hashOf) => [
    turnFrom('How many?', 'Five.', 'src/one.ts', hashOf('src/one.ts')),
  ])

  // Assert
  assert.match(
    requests.at(-1)!,
    /Begin with the answer itself: the first sentence says what was asked for\. Do not restate the question, name your plan or say how you work\./,
  )
})

// Bug: "And why?" lost the one file the answer cites when room was short, and kept six files the answer never named.
test('when room is short, a question that only points back keeps the file the answer cites', async (context) => {
  // Arrange: the answer was written from seven files and cites the last of them.
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'cited']
  const files = Object.fromEntries(
    names.map((name) => [`src/${name}.ts`, longFile(name)]),
  )

  // Act
  const requests = await requestsOf(
    context,
    'And why?',
    (hashOf) => [
      {
        ...turnFrom(
          'How is it listed?',
          'By name.',
          'src/cited.ts',
          hashOf('src/cited.ts'),
        ),
        readSources: names.map((name) => ({
          path: `src/${name}.ts`,
          sha256: hashOf(`src/${name}.ts`),
          shown: 1,
          total: 200,
        })),
      },
    ],
    [],
    { files, promptLimitBytes: 8_192 },
  )

  // Assert
  assert.equal(quotedPathsOf(requests[0]!)[0], 'src/cited.ts')
})

// Bug: "And why?" lost the fourth file the answer cites, though all four fitted when an older question went instead.
test('when room is short, every file the last answer cites stays before an older question does', async (context) => {
  // Arrange: an answer that cites four files, after a question about another one.
  const names = ['one', 'two', 'three', 'four']
  const askWithin = (promptLimitBytes: number): Promise<string[]> =>
    requestsOf(
      context,
      'And why?',
      (hashOf) => [
        turnFrom(
          'What is asked first?',
          'Another thing.',
          'src/five.ts',
          hashOf('src/five.ts'),
        ),
        {
          ...turnFrom('How many?', 'Five.', 'src/one.ts', hashOf('src/one.ts')),
          citations: Object.fromEntries(
            names.map((name, index) => [
              `S${index + 1}:1`,
              {
                path: `src/${name}.ts`,
                line: 1,
                sha256: hashOf(`src/${name}.ts`),
              },
            ]),
          ),
          readSources: names.map((name) => ({
            path: `src/${name}.ts`,
            sha256: hashOf(`src/${name}.ts`),
            shown: 2,
            total: 3,
          })),
        },
      ],
      undefined,
      { promptLimitBytes },
    )
  const [whole] = await askWithin(20_000)

  // Act: the model takes one byte less.
  const [cut] = await askWithin(Buffer.byteLength(whole!) - 1)

  // Assert
  const cited = names.map((name) => `src/${name}.ts`)
  assert.match(whole!, /What is asked first\?/)
  assert.deepEqual(quotedPathsOf(whole!).toSorted(), cited.toSorted())
  assert.doesNotMatch(cut!, /What is asked first\?/)
  assert.deepEqual(quotedPathsOf(cut!).toSorted(), cited.toSorted())
})

// Bug: a long question and answer in Japanese took more bytes than characters, so "And why?" reached the model without the turn it points back at.
test('the newest turn is always told, cut to its bytes and not left out', () => {
  // Arrange
  const long = turnFrom('問'.repeat(1_600), '答'.repeat(1_500), 'a.ts', '')

  // Act
  const told = earlierTurnsText([long])

  // Assert
  assert.ok(Buffer.byteLength(told) <= 8_192)
  const [{ question, answer }] = JSON.parse(told)
  assert.equal(question, '問'.repeat(1_600))
  assert.match(answer, /^答{100,}$/)
})
