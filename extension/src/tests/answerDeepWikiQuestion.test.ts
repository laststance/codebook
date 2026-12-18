import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type * as AnswerDeepWikiQuestionModule from '../utils/answerDeepWikiQuestion'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

test('Wiki question cites only lines from unchanged repository source', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-answer-'))
  const root = await realpath(directory)
  const source = 'export function createInvoice() {\n  return "saved";\n}\n'
  await writeFile(join(root, 'actions.ts'), source)
  const hash = createHash('sha256').update(source).digest('hex')
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  let prompt = ''
  const model = {
    sendRequest: async (messages: { text: string }[]) => {
      prompt = messages[0]!.text
      return {
        text: (async function* () {
          yield JSON.stringify({
            answer: 'It saves the invoice.',
            citations: [{ id: 'S1', line: 2 }],
          })
        })(),
      }
    },
  }
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestion(
      model as never,
      root,
      [{ path: 'actions.ts', sha256: hash }],
      'Where is createInvoice saved?',
      'vscode',
    )
    // Assert
    assert.match(prompt, /2:   return/)
    assert.equal(answer.answer, 'It saves the invoice.')
    assert.equal(answer.citations[0]?.path, 'actions.ts')
    assert.equal(answer.citations[0]?.line, 2)
    assert.match(
      answer.citations[0].uri,
      /^vscode:\/\/laststance\.codebook\/source\?/,
    )
    assert.equal(answer.sourceChanged, false)
  } finally {
    await removeTestFolder(directory)
  }
})

test('Wiki question refuses changed source rather than presenting stale model context', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-answer-stale-'))
  const root = await realpath(directory)
  await writeFile(join(root, 'actions.ts'), 'export const answer = 2;\n')
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  let calls = 0
  const model = {
    sendRequest: async () => {
      calls += 1
      throw new Error('Model must not see changed source.')
    },
  }
  try {
    // Act / Assert
    await assert.rejects(
      boundary.answerDeepWikiQuestion(
        model,
        root,
        [{ path: 'actions.ts', sha256: 'a'.repeat(64) }],
        'What does it do?',
        'vscode',
      ),
      /No unchanged, readable Wiki source/,
    )
    assert.equal(calls, 0)
  } finally {
    await removeTestFolder(directory)
  }
})

test('Japanese Wiki question routes to a relevant English source before answering', async () => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-answer-japanese-'),
  )
  const root = await realpath(directory)
  const paths = [
    'alpha.ts',
    'beta.ts',
    'gamma.ts',
    'delta.ts',
    'epsilon.ts',
    'zeta.ts',
    'invoice.ts',
  ]
  const sources = await Promise.all(
    paths.map(async (path) => {
      const content =
        path === 'invoice.ts'
          ? 'export function createInvoice() { return "saved"; }\n'
          : 'export const item = 1;\n'
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const model = {
    sendRequest: async (messages: { text: string }[]) => {
      prompts.push(messages[0]!.text)
      const result =
        prompts.length === 1
          ? { paths: ['invoice.ts'] }
          : {
              answer: 'The invoice function saves it.',
              citations: [{ id: 'S1', line: 1 }],
            }
      return {
        text: (async function* () {
          yield JSON.stringify(result)
        })(),
      }
    },
  }
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestion(
      model as never,
      root,
      sources,
      '請求書はどこで作成されますか？',
      'vscode',
    )
    // Assert
    assert.equal(prompts.length, 2)
    assert.match(prompts[0]!, /Choose up to/)
    assert.match(prompts[1]!, /createInvoice/)
    assert.equal(answer.citations[0]?.path, 'invoice.ts')
  } finally {
    await removeTestFolder(directory)
  }
})

test('a large Wiki index keeps the source-routing request within the Cursor prompt limit and still offers the best-matching source', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-route-budget-'))
  const root = await realpath(directory)
  const filler = `export const setting = "${'x'.repeat(380)}";\n`
  const sources = await Promise.all(
    Array.from({ length: 600 }, async (_, index) => {
      const path = `module-${String(index).padStart(3, '0')}.ts`
      const content =
        index === 437
          ? 'export function createInvoice() { return "saved"; }\n'
          : filler
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const model = {
    sendRequest: async (messages: { text: string }[]) => {
      prompts.push(messages[0]!.text)
      const result =
        prompts.length === 1
          ? { paths: ['module-437.ts'] }
          : {
              answer: 'createInvoice returns saved.',
              citations: [{ id: 'S1', line: 1 }],
            }
      return {
        text: (async function* () {
          yield JSON.stringify(result)
        })(),
      }
    },
  }
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestion(
      model as never,
      root,
      sources,
      'Where is createInvoice saved?',
      'cursor',
    )

    // Assert
    assert.ok(
      Buffer.byteLength(prompts[0]!, 'utf8') <= 131_072,
      `route request was ${Buffer.byteLength(prompts[0]!, 'utf8')} bytes`,
    )
    assert.match(
      prompts[0]!,
      /"path":"module-437\.ts","opening":"export function createInvoice/,
    )
    assert.equal(answer.citations[0]?.path, 'module-437.ts')
  } finally {
    await removeTestFolder(directory)
  }
})

test('Wiki question still cites verified source when optional model routing is malformed', async () => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-route-fallback-'),
  )
  const root = await realpath(directory)
  await mkdir(join(root, 'app', 'lib'), { recursive: true })
  const paths = [
    'alpha.ts',
    'beta.ts',
    'gamma.ts',
    'delta.ts',
    'epsilon.ts',
    'zeta.ts',
    'app/lib/utils.ts',
    'app/lib/utils.test.ts',
  ]
  const sources = await Promise.all(
    paths.map(async (path) => {
      const content =
        path === 'app/lib/utils.ts'
          ? 'export function generateYAxis(revenue: number[]) {\n  if (revenue.length === 0) return "$0K";\n  return "$1K";\n}\n'
          : path === 'app/lib/utils.test.ts'
            ? 'import { generateYAxis } from "./utils";\ntest("empty revenue uses a zero axis", () => {\n  expect(generateYAxis([])).toEqual("$0K");\n});\n'
            : 'export const unrelated = 1;\n'
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {},
  )
  const prompts: string[] = []
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      async (prompt) => {
        prompts.push(prompt)
        if (prompts.length === 1)
          return 'I found relevant sources, but cannot format the route.'
        return JSON.stringify({
          answer:
            'Empty revenue uses the $0K axis, covered by the empty revenue test.',
          citations: [
            { id: 'S1', line: 2 },
            { id: 'S2', line: 2 },
          ],
        })
      },
      root,
      sources,
      'How does generateYAxis handle empty revenue, and which test covers it?',
      'vscode',
    )
    // Assert
    assert.equal(prompts.length, 2)
    assert.match(prompts[0]!, /Choose up to/)
    assert.match(prompts[1]!, /app\/lib\/utils\.test\.ts/)
    assert.match(prompts[1]!, /app\/lib\/utils\.ts/)
    assert.equal(answer.citations[0]?.path, 'app/lib/utils.test.ts')
    assert.equal(answer.citations[1]?.path, 'app/lib/utils.ts')
    assert.equal(answer.citations[0]?.line, 2)
    assert.equal(answer.citations[1]?.line, 2)
  } finally {
    await removeTestFolder(directory)
  }
})

test('application database questions include the runtime client instead of only the seed client', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-runtime-db-'))
  const root = await realpath(directory)
  await mkdir(join(root, 'app', 'lib'), { recursive: true })
  await mkdir(join(root, 'db'), { recursive: true })
  const contentByPath = new Map([
    [
      'app/lib/data.ts',
      "import { db } from '@/db'\nexport const rows = db.select()\n",
    ],
    [
      'db/index.ts',
      "import { drizzle } from 'drizzle-orm/postgres-js'\nimport postgres from 'postgres'\nconst client = postgres(process.env.POSTGRES_URL!)\nexport const db = drizzle(client)\n",
    ],
    [
      'db/seed.ts',
      `${'const seedValue = db.select()\n'.repeat(120)}const db = drizzle(client)\n`,
    ],
    ['app/lib/definitions.ts', 'export type Row = { id: string }\n'],
    ['app/lib/actions.ts', 'export const action = db.select()\n'],
    ['app/lib/utils.ts', 'export const format = (db: string) => db\n'],
    ['app/lib/billing.ts', 'export const billing = db.select()\n'],
    ['app/lib/auth.ts', 'export const auth = db.select()\n'],
    ['app/lib/format.ts', 'export const display = db.select()\n'],
    ['app/ui.ts', 'export const title = "database"\n'],
    ['app/page.ts', 'export const page = "dashboard"\n'],
  ])
  const sources = await Promise.all(
    [...contentByPath].map(async ([path, content]) => {
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {},
  )
  let answerPrompt = ''
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      async (prompt) => {
        answerPrompt = prompt
        const runtimeSource = JSON.parse(
          prompt.split('Source excerpts: ')[1] ?? '[]',
        ).find((source: { path: string }) => source.path === 'db/index.ts')
        return JSON.stringify({
          answer: 'The runtime client uses postgres-js.',
          citations: [{ id: runtimeSource.id, line: 4 }],
        })
      },
      root,
      sources,
      'In the application runtime, where is the exported db imported by app/lib/data.ts constructed, and which driver does it use?',
      'cursor',
    )
    // Assert
    assert.match(answerPrompt, /db\/index\.ts/)
    assert.match(answerPrompt, /drizzle-orm\/postgres-js/)
    assert.match(answerPrompt, /postgres\(process\.env/)
    assert.equal(answer.citations[0]?.path, 'db/index.ts')
    assert.equal(answer.citations[0]?.line, 4)
  } finally {
    await removeTestFolder(directory)
  }
})

test('natural database question reaches the runtime driver without naming a source file', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-generic-db-'))
  const root = await realpath(directory)
  await mkdir(join(root, 'app', 'lib'), { recursive: true })
  await mkdir(join(root, 'app', 'ui'), { recursive: true })
  await mkdir(join(root, 'db'), { recursive: true })
  const contentByPath = new Map([
    [
      'app/lib/data.ts',
      "import { db } from '@/db'\nexport const rows = db.select()\n",
    ],
    [
      'db/index.ts',
      "import { drizzle } from 'drizzle-orm/postgres-js'\nimport postgres from 'postgres'\nconst client = postgres(process.env.POSTGRES_URL!)\nexport const db = drizzle(client)\n",
    ],
    [
      'db/seed.ts',
      `${'const seedValue = db.select()\n'.repeat(120)}const db = drizzle(client)\n`,
    ],
    ['app/ui/nav.tsx', "'use client'\n// This application has a database.\n"],
    [
      'app/ui/error.tsx',
      "'use client'\nexport const message = 'Database error'\n",
    ],
    ['app/lib/actions.ts', 'export const action = db.select()\n'],
    ['app/lib/utils.ts', 'export const format = (db: string) => db\n'],
    ['app/layout.tsx', 'export const title = "Application"\n'],
  ])
  const sources = await Promise.all(
    [...contentByPath].map(async ([path, content]) => {
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {},
  )
  const prompts: string[] = []
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      async (prompt) => {
        prompts.push(prompt)
        if (prompts.length === 1)
          return `I found the runtime module. ${JSON.stringify({ paths: ['db/index.ts', 'app/lib/data.ts'] })}`
        return `The cited driver is clear. ${JSON.stringify({ answer: 'The runtime client uses postgres-js.', citations: [{ id: 'S1', line: 4 }] })}`
      },
      root,
      sources,
      'Where is the application database client created and what driver does it use?',
      'cursor',
    )
    // Assert
    assert.equal(prompts.length, 2)
    assert.match(prompts[0]!, /Choose up to/)
    assert.match(prompts[1]!, /drizzle-orm\/postgres-js/)
    assert.match(prompts[1]!, /postgres\(process\.env/)
    assert.equal(answer.citations[0]?.path, 'db/index.ts')
    assert.equal(answer.citations[0]?.line, 4)
  } finally {
    await removeTestFolder(directory)
  }
})

test('Wiki explains a later invoice update guard after routing to a long source file', async () => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-late-function-'),
  )
  const root = await realpath(directory)
  const paths = [
    'actions.ts',
    'alpha.ts',
    'beta.ts',
    'gamma.ts',
    'delta.ts',
    'epsilon.ts',
    'zeta.ts',
  ]
  const sources = await Promise.all(
    paths.map(async (path) => {
      const content =
        path === 'actions.ts'
          ? `${'// unrelated setup\n'.repeat(100)}export async function updateInvoice(input: unknown) {\n  const validatedFields = schema.safeParse(input);\n  if (!validatedFields.success) {\n    return { errors: validatedFields.error };\n  }\n  await database.update(validatedFields.data);\n}\n`
          : 'export const unrelated = 1;\n'
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {},
  )
  const prompts: string[] = []
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      async (prompt) => {
        prompts.push(prompt)
        if (prompts.length === 1)
          return JSON.stringify({ paths: ['actions.ts'] })
        return JSON.stringify({
          answer: 'Validation returns errors before the database update.',
          citations: [{ id: 'S1', line: 104 }],
        })
      },
      root,
      sources,
      'What prevents an invoice with invalid fields from reaching the database when it is updated?',
      'cursor',
    )
    // Assert
    assert.equal(prompts.length, 2)
    assert.match(prompts[1]!, /101: export async function updateInvoice/)
    assert.match(prompts[1]!, /103:   if \(!validatedFields.success\)/)
    assert.match(prompts[1]!, /104:     return/)
    assert.match(prompts[1]!, /106:   await database.update/)
    assert.equal(answer.citations[0]?.path, 'actions.ts')
    assert.equal(answer.citations[0]?.line, 104)
  } finally {
    await removeTestFolder(directory)
  }
})

test('Cursor browser question shows only answers citing unchanged excerpt lines', async () => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-cursor-answer-'),
  )
  const root = await realpath(directory)
  const content =
    'export function validate(input: string) {\n  return input.length > 0;\n}\n'
  await writeFile(join(root, 'validate.ts'), content)
  const source = {
    path: 'validate.ts',
    sha256: createHash('sha256').update(content).digest('hex'),
  }
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {},
  )
  try {
    // Act / Assert
    await assert.rejects(
      boundary.answerDeepWikiQuestionWithPrompt(
        async () => 'It accepts the input.',
        root,
        [source],
        'What does input.length check?',
        'cursor',
      ),
      /structured Wiki answer/,
    )
    await assert.rejects(
      boundary.answerDeepWikiQuestionWithPrompt(
        async () =>
          '{"answer":"First","citations":[{"id":"S1","line":2}]} {"answer":"Second","citations":[{"id":"S1","line":2}]}',
        root,
        [source],
        'What does input.length check?',
        'cursor',
      ),
      /structured Wiki answer/,
    )
    await assert.rejects(
      boundary.answerDeepWikiQuestionWithPrompt(
        async () =>
          JSON.stringify({
            answer: 'It accepts the input.',
            citations: [{ id: 'S1', line: 8 }],
          }),
        root,
        [source],
        'What does input.length check?',
        'cursor',
      ),
      /outside its source excerpts/,
    )
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      async () =>
        JSON.stringify({
          answer: 'It rejects an empty string.',
          citations: [{ id: 'S1', line: 2 }],
        }),
      root,
      [source],
      'What does input.length check?',
      'cursor',
    )
    assert.equal(answer.answer, 'It rejects an empty string.')
    assert.equal(answer.citations[0]?.line, 2)
    assert.match(
      answer.citations[0].uri,
      /^cursor:\/\/laststance\.codebook\/source\?/,
    )
  } finally {
    await removeTestFolder(directory)
  }
})

/**
 * Runs one Wiki question over three sources that all define `createInvoice`, with a model stub that replies as given.
 * @param reply - The model's JSON reply text.
 * @param firstLine - First line of every source file; defaults to a comment without id-shaped words.
 * @returns The prompt the model saw and the answer the reader receives.
 */
async function askWithThreeSources(
  reply: string,
  firstLine = '// saves invoices',
  question = 'Where is createInvoice saved?',
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-answer-ids-'))
  const root = await realpath(directory)
  const content = `${firstLine}\nexport function createInvoice() {\n  return "saved";\n}\n`
  const sources = await Promise.all(
    ['a.ts', 'b.ts', 'c.ts'].map(async (path) => {
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  let prompt = ''
  const model = {
    sendRequest: async (messages: { text: string }[]) => {
      prompt = messages[0]!.text
      return {
        text: (async function* () {
          yield reply
        })(),
      }
    },
  }
  try {
    const answer = await boundary.answerDeepWikiQuestion(
      model as never,
      root,
      sources,
      question,
      'vscode',
    )
    return { prompt, answer }
  } finally {
    await removeTestFolder(directory)
  }
}

// Value: protects=a learner reading a Wiki answer sees file paths where the model wrote excerpt ids, because the reader's citation list carries no ids; fails_when=the answer reaches the reader with `S2` or `S3` still in its text; why_new=Cycle 0113 (C113-W2); seam=answerDeepWikiQuestion over a stubbed editor model; no_claim=which excerpt the editor model prefers or how the reader lays the answer out
test('Wiki answer names files instead of the excerpt ids the model wrote', async () => {
  // Arrange
  const reply = JSON.stringify({
    answer: 'It returns saved (S2, line 2); S3 repeats it.',
    citations: [{ id: 'S2', line: 2 }],
  })
  // Act
  const { answer } = await askWithThreeSources(reply)
  // Assert
  assert.equal(
    answer.answer,
    'It returns saved (b.ts, line 2); c.ts repeats it.',
  )
  assert.equal(answer.citations[0]!.path, 'b.ts')
})

// Value: protects=an id that names no excerpt of this prompt is left as the model wrote it instead of being guessed into a file; fails_when=`S9` is replaced or removed; why_new=Cycle 0113 (C113-W2); seam=answerDeepWikiQuestion over a stubbed editor model; no_claim=how a model's own use of the letter S is read
test('Wiki answer keeps an id that names no excerpt as written', async () => {
  // Arrange
  const reply = JSON.stringify({
    answer: 'See S9 and S1.',
    citations: [{ id: 'S1', line: 2 }],
  })
  // Act
  const { answer } = await askWithThreeSources(reply)
  // Assert
  assert.equal(answer.answer, 'See S9 and a.ts.')
})

// Value: protects=the model is told to name files in its prose, so ids rarely reach the reader at all; fails_when=the prompt drops the instruction to name sources by file path; why_new=Cycle 0113 (C113-W2); seam=the prompt answerDeepWikiQuestion sends to the editor model; no_claim=whether a given model obeys it
test('Wiki prompt asks the model to name files rather than excerpt ids', async () => {
  // Arrange
  const reply = JSON.stringify({
    answer: 'It saves.',
    citations: [{ id: 'S1', line: 2 }],
  })
  // Act
  const { prompt } = await askWithThreeSources(reply)
  // Assert
  assert.match(
    prompt,
    /In the answer text, name a source by its file path \(with line numbers when useful\), never by its excerpt id such as S1; the ids belong only in citations\./,
  )
})

// Value: protects=a real word such as the service name S3 in the source stays in a Wiki answer instead of being rewritten into a file path; fails_when=`S3` becomes `c.ts` although the excerpts mention S3 themselves; why_new=Cycle 0113 (C113-W2); seam=answerDeepWikiQuestion over a stubbed editor model; no_claim=how a model's own prose about S3 is judged
test('Wiki answer keeps an id-shaped word the source itself uses', async () => {
  // Arrange
  const reply = JSON.stringify({
    answer: 'Files go to S3 (see S1).',
    citations: [{ id: 'S1', line: 3 }],
  })
  // Act
  const { answer } = await askWithThreeSources(reply, '// upload to S3')
  // Assert
  assert.equal(answer.answer, 'Files go to S3 (see a.ts).')
})

// Value: protects=an id-shaped word the learner's own question uses (a service named S3) stays in the answer instead of being rewritten into a file path; fails_when=the question is left out of the words the rewrite treats as the learner's own, so `S3` becomes `c.ts`; why_new=C113 review round; seam=answerDeepWikiQuestion over a stubbed editor model with a question naming S3; no_claim=how a model's own prose about S3 is judged
test('Wiki answer keeps an id-shaped word the question itself uses', async () => {
  // Arrange
  const reply = JSON.stringify({
    answer: 'Files go to S3 (see S1).',
    citations: [{ id: 'S1', line: 2 }],
  })
  // Act
  const { answer } = await askWithThreeSources(
    reply,
    '// saves invoices',
    'Does S3 hold files?',
  )
  // Assert
  assert.equal(answer.answer, 'Files go to S3 (see a.ts).')
})

// Value: protects=only a whole-word excerpt id becomes a file path, so `AS1` and `S1x` stay as written; fails_when=the id pattern loses its lookaround boundaries and rewrites an id inside a longer word; why_new=C113 review round; seam=answerDeepWikiQuestion over a stubbed editor model; no_claim=other punctuation around ids
test('Wiki answer rewrites an excerpt id only where it stands as a whole word', async () => {
  // Arrange
  const reply = JSON.stringify({
    answer: 'Use AS1 and S1x and S1.',
    citations: [{ id: 'S1', line: 2 }],
  })
  // Act
  const { answer } = await askWithThreeSources(reply)
  // Assert
  assert.equal(answer.answer, 'Use AS1 and S1x and a.ts.')
})

// Value: protects=a full-width excerpt id the model wrote is named by file too; fails_when=`Ｓ２` reaches the reader as written; why_new=Cycle 0113 (C113-W2); seam=answerDeepWikiQuestion over a stubbed editor model; no_claim=other full-width wording
test('Wiki answer names the file for a full-width excerpt id', async () => {
  // Arrange
  const reply = JSON.stringify({
    answer: '返します（Ｓ２、2行）。',
    citations: [{ id: 'S1', line: 2 }],
  })
  // Act
  const { answer } = await askWithThreeSources(reply)
  // Assert
  assert.equal(answer.answer, '返します（b.ts、2行）。')
})

/**
 * Runs one Wiki question over six small sources so a reply can cite several lines of every excerpt.
 * @param reply - The model's JSON reply text.
 * @returns The answer the reader receives, or the error text when the answer is refused.
 */
async function askWithSixSources(reply: string) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-answer-lines-'))
  const root = await realpath(directory)
  const content =
    '// saves invoices\nexport function createInvoice() {\n  return "saved";\n}\n'
  const sources = await Promise.all(
    ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'].map(async (path) => {
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {},
  )
  try {
    return await boundary
      .answerDeepWikiQuestionWithPrompt(
        async () => reply,
        root,
        sources,
        'Where is createInvoice saved?',
        'cursor',
      )
      .then(
        (answer) => ({ answer, error: '' }),
        (error: unknown) => ({
          answer: undefined,
          // The module loads in its own realm, so `instanceof Error` cannot recognize its errors.
          error:
            typeof error === 'object' && error !== null && 'message' in error
              ? String(error.message)
              : String(error),
        }),
      )
  } finally {
    await removeTestFolder(directory)
  }
}

// Value: protects=a Cursor learner whose model cites several lines of each excerpt gets the answer instead of a refusal; fails_when=a reply with more citations than excerpts (14 lines over 6 excerpts) is refused as having no usable citations; why_new=C113-W4 native Cursor Q&A refusal; seam=answerDeepWikiQuestionWithPrompt over a stubbed Cursor reply; no_claim=how many lines a real model chooses to cite
test('answers a Cursor question whose model cites several lines of each excerpt', async () => {
  // Arrange
  const lineCountsPerExcerpt = [3, 3, 3, 2, 2, 1]
  const citations = lineCountsPerExcerpt.flatMap((lineCount, index) =>
    Array.from({ length: lineCount }, (_, lineIndex) => ({
      id: `S${index + 1}`,
      line: lineIndex + 1,
    })),
  )
  const reply = JSON.stringify({ answer: 'It saves.', citations })
  // Act
  const { answer, error } = await askWithSixSources(reply)
  // Assert
  assert.equal(error, '')
  assert.equal(answer?.answer, 'It saves.')
  assert.deepEqual(
    // Spread: the module's realm builds arrays with another prototype, which deepEqual treats as unequal.
    [...(answer?.citations ?? [])].map(
      (citation) => `${citation.path}:${citation.line}`,
    ),
    [
      'a.ts:1',
      'a.ts:2',
      'a.ts:3',
      'b.ts:1',
      'b.ts:2',
      'b.ts:3',
      'c.ts:1',
      'c.ts:2',
      'c.ts:3',
      'd.ts:1',
      'd.ts:2',
      'e.ts:1',
      'e.ts:2',
      'f.ts:1',
    ],
  )
})

// Value: protects=the reader's citation list shows each source line once; fails_when=a line the model cites twice appears twice in the list; why_new=C113-W4 native Cursor Q&A refusal; seam=answerDeepWikiQuestionWithPrompt over a stubbed Cursor reply; no_claim=the order a model prefers
test('lists a source line once when the model cites it repeatedly', async () => {
  // Arrange
  const reply = JSON.stringify({
    answer: 'It saves.',
    citations: [
      { id: 'S2', line: 2 },
      { id: 'S1', line: 3 },
      { id: 'S2', line: 2 },
      { id: 'S1', line: 3 },
    ],
  })
  // Act
  const { answer } = await askWithSixSources(reply)
  // Assert
  assert.deepEqual(
    // Spread: the module's realm builds arrays with another prototype, which deepEqual treats as unequal.
    [...(answer?.citations ?? [])].map(
      (citation) => `${citation.path}:${citation.line}`,
    ),
    ['b.ts:2', 'a.ts:3'],
  )
})

// Value: protects=a runaway model reply stays bounded; fails_when=41 citations are accepted instead of refused with the usable-citations sentence; why_new=C113-W4 native Cursor Q&A refusal; seam=answerDeepWikiQuestionWithPrompt over a stubbed Cursor reply; no_claim=that 40 is the right number for every model
test('refuses a Cursor reply carrying 41 citations as unbounded', async () => {
  // Arrange
  const citations = Array.from({ length: 41 }, (_, index) => ({
    id: 'S1',
    line: (index % 4) + 1,
  }))
  const reply = JSON.stringify({ answer: 'It saves.', citations })
  // Act
  const { answer, error } = await askWithSixSources(reply)
  // Assert
  assert.equal(answer, undefined)
  assert.equal(
    error,
    'The editor model returned a Wiki answer without usable source citations.',
  )
})

// Value: protects=a reply at the citation limit is still answered; fails_when=the limit check refuses a reply of exactly 40 citations (the comparison turns from `>` to `>=`); why_new=C113 review round; seam=answerDeepWikiQuestionWithPrompt over a stubbed Cursor reply; no_claim=that 40 is the right number for every model
test('answers a Cursor reply carrying exactly 40 citations', async () => {
  // Arrange
  const citations = Array.from({ length: 40 }, (_, index) => ({
    id: 'S1',
    line: (index % 4) + 1,
  }))
  const reply = JSON.stringify({ answer: 'It saves.', citations })
  // Act
  const { answer, error } = await askWithSixSources(reply)
  // Assert
  assert.equal(error, '')
  assert.deepEqual(
    // Spread: the module's realm builds arrays with another prototype, which deepEqual treats as unequal.
    [...(answer?.citations ?? [])].map(
      (citation) => `${citation.path}:${citation.line}`,
    ),
    ['a.ts:1', 'a.ts:2', 'a.ts:3', 'a.ts:4'],
  )
})

// Value: protects=the prompt keeps the model's citations focused; fails_when=the prompt no longer asks for at most 12 supporting lines; why_new=C113-W4 native Cursor Q&A refusal; seam=the prompt answerDeepWikiQuestion sends to the editor model; no_claim=whether a given model obeys it
test('Wiki prompt asks the model to cite at most 12 directly supporting lines', async () => {
  // Arrange
  const reply = JSON.stringify({
    answer: 'It saves.',
    citations: [{ id: 'S1', line: 2 }],
  })
  // Act
  const { prompt } = await askWithThreeSources(reply)
  // Assert
  assert.match(
    prompt,
    /only the lines that support the answer most directly \(at most 12\)/,
  )
})

// Value: protects=reader questions on a large repository whose words match no path, such as a Japanese question about English code: the route request lists the Wiki's own pages with their sources, so an implementation file that a path-ordered candidate list leaves out still reaches the model, and the reply's identifiers choose its answering lines past the first 80; fails_when=the route request lists candidates in path order and ends before the implementation (Cycle 0119 F1: TanStack/query's core was source 1,994 of 2,483 and the list held 298), or the excerpt keeps only a long file's first lines; why_new=Cycle 0119 (H1 E2 step 6, F1); seam=a stub request function stands in for Cursor Agent; no_claim=that a real model picks the right page
test('a question whose words match no source routes through the Wiki pages to an implementation file a path-ordered list leaves out', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-page-route-'))
  const root = await realpath(directory)
  const filler = `export const setting = "${'x'.repeat(380)}";\n`
  const sources = await Promise.all(
    Array.from({ length: 600 }, async (_, index) => {
      const path = `module-${String(index).padStart(3, '0')}.ts`
      await writeFile(join(root, path), filler)
      return {
        path,
        sha256: createHash('sha256').update(filler).digest('hex'),
      }
    }),
  )
  const queryLines = Array.from(
    { length: 200 },
    (_, index) => `// step ${index + 1}`,
  )
  queryLines[149] =
    "    if (this.state.fetchStatus !== 'idle') return this.retryer.promise"
  const query = `${queryLines.join('\n')}\n`
  await mkdir(join(root, 'packages/core/src'), { recursive: true })
  await writeFile(join(root, 'packages/core/src/query.ts'), query)
  sources.push({
    path: 'packages/core/src/query.ts',
    sha256: createHash('sha256').update(query).digest('hex'),
  })
  const pageGuide = [
    {
      title: 'Query cache',
      summary: 'How a query fetches and reuses a request already in flight.',
      sources: ['packages/core/src/query.ts'],
    },
    {
      title: 'Settings',
      summary: 'Constant settings.',
      sources: ['module-000.ts', 'module-001.ts'],
    },
  ]
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: ['packages/core/src/query.ts'], terms: ['fetchStatus'] }
        : {
            answer: 'A fetch already in flight is reused.',
            citations: [{ id: 'S1', line: 150 }],
          },
    )
  }
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      '同じクエリを2回取得するとどうなりますか？',
      'cursor',
      pageGuide,
    )

    // Assert
    assert.match(prompts[0]!, /\nPages: \[\{"title":"Query cache"/)
    assert.match(prompts[0]!, /"sources":\["packages\/core\/src\/query\.ts"\]/)
    assert.match(
      prompts[1]!,
      /150:     if \(this\.state\.fetchStatus !== 'idle'\)/,
    )
    assert.equal(answer.citations[0]?.path, 'packages/core/src/query.ts')
    assert.equal(answer.citations[0]?.line, 150)
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=the excerpt of a routed long file when the question's own words match none of its lines: the identifiers the route reply names choose the lines, a dotted name finds its call site by its last part, and entries that are no identifier or have one character are ignored; fails_when=the excerpt keeps only the file's first 80 lines, so the answer cannot cite the line that answers the question (also when the reply names the identifier only as QueryOptions.cancelRefetch), or `step 1` or `x` is used as a search term and pulls in line 1 or line 2, or the reply's ninth identifier or one of 65 characters is searched (limits of 8 and 64) and pulls in its line; why_new=Cycle 0119 (F1: a Japanese question's excerpts held only the first lines of each file; review round: one-character and dotted identifiers); seam=a stub editor model; no_claim=that a real model names the right identifiers
test('the identifiers a route reply names choose the answering lines of a long routed file', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-route-terms-'))
  const root = await realpath(directory)
  const sources = await Promise.all(
    [
      'alpha.ts',
      'beta.ts',
      'gamma.ts',
      'delta.ts',
      'epsilon.ts',
      'zeta.ts',
    ].map(async (path) => {
      const content = 'export const item = 1;\n'
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const queryLines = Array.from(
    { length: 200 },
    (_, index) => `// step ${index + 1}`,
  )
  queryLines[1] = '// x marks an early line'
  queryLines[149] = '  const cancelRefetch = options.cancelRefetch ?? true'
  const longIdentifier = `identifier${'x'.repeat(55)}`
  queryLines[100] = `  ${longIdentifier}()`
  queryLines[190] = '  ninthidentifier()'
  const query = `${queryLines.join('\n')}\n`
  await writeFile(join(root, 'query.ts'), query)
  sources.push({
    path: 'query.ts',
    sha256: createHash('sha256').update(query).digest('hex'),
  })
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const model = {
    sendRequest: async (messages: { text: string }[]) => {
      prompts.push(messages[0]!.text)
      const result =
        prompts.length === 1
          ? {
              paths: ['query.ts'],
              terms: [
                'step 1',
                'x',
                longIdentifier,
                'QueryOptions.cancelRefetch',
                'fillerone',
                'fillertwo',
                'fillerthree',
                'fillerfour',
                'fillerfive',
                'fillersix',
                'fillerseven',
                'ninthidentifier',
              ],
            }
          : {
              answer: 'A new fetch cancels the running one by default.',
              citations: [{ id: 'S1', line: 150 }],
            }
      return {
        text: (async function* () {
          yield JSON.stringify(result)
        })(),
      }
    },
  }
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestion(
      model as never,
      root,
      sources,
      '再取得中にもう一度取得すると、前の取得はどうなりますか？',
      'vscode',
    )

    // Assert
    assert.match(prompts[1]!, /150:   const cancelRefetch/)
    assert.doesNotMatch(prompts[1]!, /"1: \/\/ step 1\\n/)
    assert.doesNotMatch(prompts[1]!, /2: \/\/ x marks an early line/)
    assert.doesNotMatch(prompts[1]!, /ninthidentifier/)
    assert.doesNotMatch(prompts[1]!, /identifierxxxx/)
    assert.equal(answer.citations[0]?.path, 'query.ts')
    assert.equal(answer.citations[0]?.line, 150)
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=the size of a route request on a Wiki whose pages cannot all be listed: the pages that fit are kept in order within the 98,304-byte budget, and a page too long to fit (a generated title of 120,000 characters) is left out instead of taking the whole request; fails_when=the fallback keeps a leading page whatever its size, so the page list passes the budget (the review round's finding on the page-count loop), or the list drops every page after the long one; why_new=Cycle 0119 review round (route list fallback); seam=a stub request function stands in for Cursor Agent; no_claim=which pages a real model then chooses
test('a route request keeps the Wiki pages that fit its budget and leaves out a page too long to fit', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-page-budget-'))
  const root = await realpath(directory)
  const paths = [
    'alpha.ts',
    'beta.ts',
    'gamma.ts',
    'delta.ts',
    'epsilon.ts',
    'zeta.ts',
    'eta.ts',
  ]
  const sources = await Promise.all(
    paths.map(async (path) => {
      const content = 'export const item = 1;\n'
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const pageGuide = [
    {
      title: `Long ${'t'.repeat(120_000)}`,
      summary: 'A page whose title alone is longer than the budget.',
      sources: ['alpha.ts'],
    },
    ...Array.from({ length: 400 }, (_, index) => ({
      title: `Page ${String(index).padStart(3, '0')}`,
      summary: 's'.repeat(240),
      sources: ['alpha.ts', 'beta.ts', 'gamma.ts', 'delta.ts'],
    })),
  ]
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: ['alpha.ts'] }
        : {
            answer: 'It exports one item.',
            citations: [{ id: 'S1', line: 1 }],
          },
    )
  }
  try {
    // Act
    await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'どのページから読めばよいですか？',
      'cursor',
      pageGuide,
    )

    // Assert
    const pageList = prompts[0]!.slice(prompts[0]!.indexOf('\nPages: ') + 8)
    const listedPages: { title: string }[] = JSON.parse(pageList)
    const listedTitles = listedPages.map((page) => page.title)
    assert.ok(Buffer.byteLength(pageList, 'utf8') <= 98_304)
    assert.equal(listedTitles[0], 'Page 000')
    assert.equal(listedTitles.includes('Page 399'), false)
    assert.equal(
      listedTitles.some((title) => title.startsWith('Long ')),
      false,
    )
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=the sources a route request keeps for a page when the page list must be cut to its byte budget: implementation sources come before documentation and examples, so the cut drops the supporting files and the model still sees where the code lives; fails_when=a page keeps its sources in manifest order, so a leading docs or examples path takes a place from the implementation (Cycle 0119: a package page cited its README and examples before its source); why_new=Cycle 0119 (route list orders implementation sources first; no other test names a docs or examples path); seam=a stub request function stands in for Cursor Agent; no_claim=which source a real model then chooses
test('a route request cut to its budget keeps a page implementation sources and drops its docs source', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-page-order-'))
  const root = await realpath(directory)
  const padding = 'p'.repeat(70)
  const docsPath = `docs/${padding}-guide.md`
  const implementationPaths = ['a', 'b', 'c', 'd'].map(
    (name) => `src/${padding}-${name}.ts`,
  )
  const fillerPaths = ['one', 'two', 'three'].map((name) => `lib/${name}.ts`)
  await mkdir(join(root, 'docs'), { recursive: true })
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, 'lib'), { recursive: true })
  const content = 'export const item = 1;\n'
  const sources = await Promise.all(
    [docsPath, ...implementationPaths, ...fillerPaths].map(async (path) => {
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  // 150 pages of five sources overflow the budget at eight sources per page but fit at four.
  const pageGuide = Array.from({ length: 150 }, (_, index) => ({
    title: `Page ${String(index).padStart(3, '0')}`,
    summary: 's'.repeat(240),
    sources: [docsPath, ...implementationPaths],
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: [implementationPaths[0]] }
        : {
            answer: 'It exports one item.',
            citations: [{ id: 'S1', line: 1 }],
          },
    )
  }
  try {
    // Act
    await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'どこから読めばよいですか？',
      'cursor',
      pageGuide,
    )

    // Assert
    const pageList = prompts[0]!.slice(prompts[0]!.indexOf('\nPages: ') + 8)
    const listedPages: { sources: string[] }[] = JSON.parse(pageList)
    assert.ok(Buffer.byteLength(pageList, 'utf8') <= 98_304)
    assert.equal(listedPages.length, 150)
    assert.deepEqual(listedPages[0]!.sources, implementationPaths)
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a route request on a Wiki whose pages cite no source the reader can verify (a page cites a file the published hashes no longer match, or one outside the index): the request falls back to the ranked candidate list instead of an empty page list; fails_when=the route request lists `Pages: []` or no candidates, so the model cannot choose a path and the question is answered from the lexical ranking alone; why_new=Cycle 0119 (pageRouteList returns undefined when no page cites a verified source); seam=a stub request function stands in for Cursor Agent; no_claim=that a real model picks the right candidate
test('a route request lists the candidates when no Wiki page cites a verified source', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-page-none-'))
  const root = await realpath(directory)
  const content = 'export const item = 1;\n'
  const sources = await Promise.all(
    ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta'].map(
      async (name) => {
        await writeFile(join(root, `${name}.ts`), content)
        return {
          path: `${name}.ts`,
          sha256: createHash('sha256').update(content).digest('hex'),
        }
      },
    ),
  )
  const pageGuide = [
    {
      title: 'Removed file',
      summary: 'Cites a path the index does not hold.',
      sources: ['removed/gone.ts'],
    },
  ]
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: ['alpha.ts'] }
        : {
            answer: 'It exports one item.',
            citations: [{ id: 'S1', line: 1 }],
          },
    )
  }
  try {
    // Act
    await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'どこから読めばよいですか？',
      'cursor',
      pageGuide,
    )

    // Assert
    assert.match(prompts[0]!, /\nCandidates: \[/)
    assert.match(prompts[0]!, /"path":"alpha\.ts"/)
    assert.doesNotMatch(prompts[0]!, /\nPages: /)
    assert.doesNotMatch(prompts[0]!, /removed\/gone\.ts/)
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=the question's best lexical match when a route request must leave pages out to stay within its 98,304-byte budget (even the short index of every page, titles of 120 characters with one source each, passes it): the page holding the match is kept, and the kept pages stay in the Wiki's order; fails_when=the cut keeps pages in Wiki order alone, so the one page whose source holds the question's identifier is dropped because it comes last (Cycle 0119 /ship smoke: 319 of 400 pages kept, the matching one cut); why_new=Cycle 0119 /ship pass 1 (Codex outside voice finding 2; smoke captures 004 and 005), resized after the hosted review's page index so the cut is still reached; seam=a stub request function stands in for Cursor Agent; no_claim=that a real model then picks the matching source
test('a route request cut to its budget keeps the page whose source best matches the question', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-page-rank-'))
  const root = await realpath(directory)
  await mkdir(join(root, 'src'), { recursive: true })
  const sources = await Promise.all(
    Array.from({ length: 800 }, async (_, index) => {
      const path = `src/module-${String(index).padStart(3, '0')}.ts`
      const content =
        index === 799
          ? 'export function refreshAuthToken() {}\n'
          : `export const value${index} = ${index};\n`
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  // 800 pages whose titles take the guide's 120 characters do not fit the budget even as titles with one source each.
  const pageGuide = sources.map((source, index) => ({
    title: `Module ${String(index).padStart(3, '0')} ${'t'.repeat(109)}`,
    summary: 's'.repeat(240),
    sources: [source.path],
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: ['src/module-799.ts'] }
        : {
            answer: 'It is defined in src/module-799.ts.',
            citations: [{ id: 'S1', line: 1 }],
          },
    )
  }
  try {
    // Act
    await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'refreshAuthToken はどこで定義されていますか？',
      'cursor',
      pageGuide,
    )

    // Assert
    const pageList = prompts[0]!.slice(prompts[0]!.indexOf('\nPages: ') + 8)
    const listedTitles = (JSON.parse(pageList) as { title: string }[]).map(
      (page) => page.title,
    )
    assert.ok(Buffer.byteLength(pageList, 'utf8') <= 98_304)
    assert.ok(listedTitles.length < 800)
    assert.equal(listedTitles[0], `Module 000 ${'t'.repeat(109)}`)
    assert.equal(
      listedTitles[listedTitles.length - 1],
      `Module 799 ${'t'.repeat(109)}`,
    )
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=the question's best lexical match among a page's sources when a route request can list only some sources of each page: within the implementation sources the best match comes first, so the per-page cut keeps it; fails_when=a page keeps its sources in its own order, so the source holding the question's identifier is cut because the page lists it last; why_new=Cycle 0119 /ship pass 1 (Codex outside voice finding 2: sources were kept in a fixed order); seam=a stub request function stands in for Cursor Agent; no_claim=that a real model then picks the matching source
test('a route request that lists only some sources of each page keeps the one that best matches the question', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-page-best-'))
  const root = await realpath(directory)
  const padding = 'p'.repeat(70)
  const otherPaths = ['a', 'b', 'c', 'd'].map(
    (name) => `src/${padding}-${name}.ts`,
  )
  const matchingPath = `src/${padding}-token.ts`
  const fillerPaths = ['one', 'two', 'three'].map((name) => `lib/${name}.ts`)
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, 'lib'), { recursive: true })
  const sources = await Promise.all(
    [...otherPaths, matchingPath, ...fillerPaths].map(async (path) => {
      const content =
        path === matchingPath
          ? 'export function refreshAuthToken() {}\n'
          : 'export const item = 1;\n'
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  // 150 pages of five sources overflow the budget at eight sources per page but fit at four.
  const pageGuide = Array.from({ length: 150 }, (_, index) => ({
    title: `Page ${String(index).padStart(3, '0')}`,
    summary: 's'.repeat(240),
    sources: [...otherPaths, matchingPath],
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: [matchingPath] }
        : {
            answer: 'It is defined in the token module.',
            citations: [{ id: 'S1', line: 1 }],
          },
    )
  }
  try {
    // Act
    await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'refreshAuthToken はどこで定義されていますか？',
      'cursor',
      pageGuide,
    )

    // Assert
    const pageList = prompts[0]!.slice(prompts[0]!.indexOf('\nPages: ') + 8)
    const listedPages: { sources: string[] }[] = JSON.parse(pageList)
    assert.ok(Buffer.byteLength(pageList, 'utf8') <= 98_304)
    assert.equal(listedPages.length, 150)
    assert.deepEqual(listedPages[0]!.sources, [
      matchingPath,
      ...otherPaths.slice(0, 3),
    ])
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=the question's best lexical match among a page's sources when a route request can list only some sources of each page, also when that source is documentation: the best match comes first, and implementation before documentation only breaks a tie; fails_when=implementation sources always come first, so a page that lists four implementation sources cuts the documentation file holding the question's word (Cycle 0119 hosted review); why_new=Cycle 0119 hosted CodeRabbit review of PR #307 (Major, orderedPageSources); seam=a stub request function stands in for Cursor Agent; no_claim=that a real model then picks the documentation file
test('a route request that lists only some sources of each page keeps a documentation source that best matches the question', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-page-docs-'))
  const root = await realpath(directory)
  const padding = 'p'.repeat(70)
  const docsPath = `docs/${padding}-guide.md`
  const implementationPaths = ['a', 'b', 'c', 'd'].map(
    (name) => `src/${padding}-${name}.ts`,
  )
  const fillerPaths = ['one', 'two', 'three'].map((name) => `lib/${name}.ts`)
  await mkdir(join(root, 'docs'), { recursive: true })
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, 'lib'), { recursive: true })
  const sources = await Promise.all(
    [docsPath, ...implementationPaths, ...fillerPaths].map(async (path) => {
      const content =
        path === docsPath
          ? 'Failed queries retry three times before they report an error.\n'
          : 'export const item = 1;\n'
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  // 150 pages of five sources overflow the budget at eight sources per page but fit at four.
  const pageGuide = Array.from({ length: 150 }, (_, index) => ({
    title: `Page ${String(index).padStart(3, '0')}`,
    summary: 's'.repeat(240),
    sources: [...implementationPaths, docsPath],
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: [docsPath] }
        : {
            answer: 'A failed query retries three times.',
            citations: [{ id: 'S1', line: 1 }],
          },
    )
  }
  try {
    // Act
    await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'retry は何回行われますか？',
      'cursor',
      pageGuide,
    )

    // Assert
    const pageList = prompts[0]!.slice(prompts[0]!.indexOf('\nPages: ') + 8)
    const listedPages: { sources: string[] }[] = JSON.parse(pageList)
    assert.ok(Buffer.byteLength(pageList, 'utf8') <= 98_304)
    assert.equal(listedPages.length, 150)
    assert.deepEqual(listedPages[0]!.sources, [
      docsPath,
      ...implementationPaths.slice(0, 3),
    ])
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a file the question's words match that no Wiki page cites: the route request offers it before the pages, and the offered files and the page list together stay within the 98,304-byte budget, the pages then listed with fewer sources each; fails_when=a route request offers only the files the pages cite, so the question's best lexical match never reaches the model (Cycle 0119 hosted review), or the offered files are added without taking their bytes from the page list's budget; why_new=Cycle 0119 hosted CodeRabbit review of PR #307 (Major, routePromptOf); seam=a stub request function stands in for Cursor Agent; no_claim=that a real model picks the offered file
test('a route request offers the file that best matches the question when no Wiki page cites it, within its budget', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-page-uncited-'))
  const root = await realpath(directory)
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, 'lib'), { recursive: true })
  const citedPaths = ['alpha', 'beta', 'gamma', 'delta'].map(
    (name) => `src/${name}.ts`,
  )
  const content = 'export const item = 1;\n'
  const sources = await Promise.all(
    [...citedPaths, 'lib/one.ts', 'lib/two.ts'].map(async (path) => {
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const retryerContent =
    'export function shouldRetry(failureCount: number, retry: number) {\n  return failureCount < retry\n}\n'
  await writeFile(join(root, 'src/retryer.ts'), retryerContent)
  sources.push({
    path: 'src/retryer.ts',
    sha256: createHash('sha256').update(retryerContent).digest('hex'),
  })
  // 252 pages of four sources take 98,281 bytes: within the whole budget, but not once the offered-files line takes its 41 bytes, so a list that ignored that line would pass the budget.
  const pageGuide = Array.from({ length: 252 }, (_, index) => ({
    title: `Page ${String(index).padStart(3, '0')}`,
    summary: 's'.repeat(285),
    sources: citedPaths,
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: ['src/retryer.ts'] }
        : {
            answer: 'A numeric retry is compared with the failure count.',
            citations: [{ id: 'S1', line: 2 }],
          },
    )
  }
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'retryer はどの条件で再試行しますか？',
      'cursor',
      pageGuide,
    )

    // Assert
    const prompt = prompts[0]!
    const matchingStart = prompt.indexOf('\nOther matching files: ')
    const pagesStart = prompt.indexOf('\nPages: ')
    const matchingLine = prompt.slice(matchingStart, pagesStart)
    const pageList = prompt.slice(pagesStart + 8)
    const listedPages: { sources: string[] }[] = JSON.parse(pageList)
    assert.equal(matchingLine, '\nOther matching files: ["src/retryer.ts"]')
    assert.match(prompt, /or the other files that match the question's words/)
    assert.ok(
      Buffer.byteLength(matchingLine, 'utf8') +
        Buffer.byteLength(pageList, 'utf8') <=
        98_304,
    )
    assert.equal(listedPages.length, 252)
    assert.deepEqual(listedPages[0]!.sources, ['src/alpha.ts', 'src/beta.ts'])
    assert.equal(answer.citations[0]?.path, 'src/retryer.ts')
    assert.equal(answer.citations[0]?.line, 2)
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=the excerpt lines of a long routed file when the question's own words match many of its lines: the line holding an identifier the route reply named comes before lines that only match question words, so the answering line reaches the model and its citation stands; fails_when=route identifiers and question words weigh the same, so 120 lines matching two question words take all 80 excerpt lines and the identifier's line is left out (Cycle 0119 hosted review); why_new=Cycle 0119 hosted CodeRabbit review of PR #307 (Major, routedSources and selectWikiSourceLines); seam=a stub request function stands in for Cursor Agent; no_claim=that a real model names the right identifier
test('the identifiers a route reply names win the excerpt lines of a long routed file over common question words', async () => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-route-priority-'),
  )
  const root = await realpath(directory)
  const sources = await Promise.all(
    [
      'alpha.ts',
      'beta.ts',
      'gamma.ts',
      'delta.ts',
      'epsilon.ts',
      'zeta.ts',
    ].map(async (path) => {
      const content = 'export const item = 1;\n'
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const queryLines = Array.from({ length: 200 }, (_, index) =>
    index < 120
      ? `// the query cache keeps entry ${index + 1}`
      : `// step ${index + 1}`,
  )
  queryLines[149] = "    this.dispatch({ type: 'invalidate' })"
  const query = `${queryLines.join('\n')}\n`
  await writeFile(join(root, 'query.ts'), query)
  sources.push({
    path: 'query.ts',
    sha256: createHash('sha256').update(query).digest('hex'),
  })
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: ['query.ts'], terms: ['dispatch'] }
        : {
            answer: 'Invalidating dispatches an invalidate action.',
            citations: [{ id: 'S1', line: 150 }],
          },
    )
  }
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'query cache を無効にすると何が起きますか？',
      'cursor',
    )

    // Assert
    assert.match(
      prompts[1]!,
      /150: {5}this\.dispatch\(\{ type: 'invalidate' \}\)/,
    )
    assert.equal(answer.citations[0]?.path, 'query.ts')
    assert.equal(answer.citations[0]?.line, 150)
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a Wiki answer about a function whose doc comment matches the question in a long routed file where 100 lines match its words: the excerpt carries the function's body, so the answer's citation of the line that answers stands; fails_when=the excerpt keeps only matching lines once 80 or more lines of the file match, so the comment reaches the model without the body and a citation of the body is refused (Cycle 0121 F3: P03's createStore.ts doc comments at :339 and :351 arrived without :364-372, and the answer called the behavior unknown); why_new=Cycle 0122 F3 (hypothesis A); seam=a stub request function stands in for the editor model; no_claim=that a real model answers correctly from the body
test('a doc comment matching the question brings the function body into the excerpt of a long routed file', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-code-unit-'))
  const root = await realpath(directory)
  const sources = await Promise.all(
    [
      'alpha.ts',
      'beta.ts',
      'gamma.ts',
      'delta.ts',
      'epsilon.ts',
      'zeta.ts',
    ].map(async (path) => {
      const content = 'export const item = 1;\n'
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  const storeLines = [
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index + 1} = ${index + 1}`,
    ),
    '/**',
    ' * Lets observable libraries read the store.',
    ' * @returns An object whose method sends values to an observer.',
    ' */',
    'export function asSource(getState) {',
    '  return {',
    '    watch(observer) {',
    '      observer.next(getState())',
    '      return () => undefined',
    '    },',
    '  }',
    '}',
  ]
  const store = `${storeLines.join('\n')}\n`
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src/store.ts'), store)
  sources.push({
    path: 'src/store.ts',
    sha256: createHash('sha256').update(store).digest('hex'),
  })
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {},
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: ['src/store.ts'] }
        : {
            answer:
              'A watcher first receives the current state, sent once when it starts watching.',
            citations: [{ id: 'S1', line: 108 }],
          },
    )
  }
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'When the store is handed to an observable library, what reaches a watcher first?',
      'cursor',
    )

    // Assert
    assert.equal(prompts.length, 2)
    assert.match(prompts[1]!, /105: export function asSource\(getState\) \{/)
    assert.match(prompts[1]!, /107: {5}watch\(observer\) \{/)
    assert.match(prompts[1]!, /108: {7}observer\.next\(getState\(\)\)/)
    assert.equal(answer.citations[0]?.path, 'src/store.ts')
    assert.equal(answer.citations[0]?.line, 108)
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=a question whose words match no file on a Wiki too large for its page list (400 pages whose summaries take 123,201 bytes): every page stays in the route request by its title and its first source, so a question in another language than the code can still reach the last page's code; fails_when=the route request leaves pages out in the Wiki's order, so the last pages and their code never reach the model when nothing in the question matches (Cycle 0119 hosted review: 319 of 400 pages kept); why_new=Cycle 0119 hosted CodeRabbit review of PR #307 (Major, unverified by the reviewer, pagesThatFit); seam=a stub request function stands in for Cursor Agent; no_claim=that a real model picks the right page from its title
test('a route request on a Wiki too large for its page list still lists every page by its title and first source', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-page-index-'))
  const root = await realpath(directory)
  await mkdir(join(root, 'src'), { recursive: true })
  const sources = await Promise.all(
    Array.from({ length: 400 }, async (_, index) => {
      const path = `src/module-${String(index).padStart(3, '0')}.ts`
      const content =
        index === 399
          ? 'export function refreshAuthToken() {}\n'
          : `export const value${index} = ${index};\n`
      await writeFile(join(root, path), content)
      return {
        path,
        sha256: createHash('sha256').update(content).digest('hex'),
      }
    }),
  )
  // 400 pages with 240-character summaries pass the budget even with one source each; their titles with one source each take 22,001 bytes.
  const pageGuide = sources.map((source, index) => ({
    title: `Module ${String(index).padStart(3, '0')}`,
    summary: 's'.repeat(240),
    sources: [source.path],
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const requestText = async (prompt: string): Promise<string> => {
    prompts.push(prompt)
    return JSON.stringify(
      prompts.length === 1
        ? { paths: ['src/module-399.ts'] }
        : {
            answer: 'The token is refreshed in src/module-399.ts.',
            citations: [{ id: 'S1', line: 1 }],
          },
    )
  }
  try {
    // Act
    const answer = await boundary.answerDeepWikiQuestionWithPrompt(
      requestText,
      root,
      sources,
      'トークンの更新はどこで行われますか？',
      'cursor',
      pageGuide,
    )

    // Assert
    const pageList = prompts[0]!.slice(prompts[0]!.indexOf('\nPages: ') + 8)
    const listedPages: { title: string; sources: string[] }[] =
      JSON.parse(pageList)
    assert.ok(Buffer.byteLength(pageList, 'utf8') <= 98_304)
    assert.equal(listedPages.length, 400)
    assert.deepEqual(listedPages[399], {
      title: 'Module 399',
      sources: ['src/module-399.ts'],
    })
    assert.equal(answer.citations[0]?.path, 'src/module-399.ts')
  } finally {
    await removeTestFolder(directory)
  }
})

// Value: protects=Rust Wiki Q&A when a question directly names a `.rs` file: its local Rust module dependencies (`mod`, `use super::`, `use crate::`) are pulled into the answer prompt just like JS/TS relative imports; fails_when=importTargetsForNamedSources parses only JS/TS `from '...'` imports; why_new=Cycle 0178 (Rust LLM Wiki); seam=a stub request function stands in for the editor model; no_claim=external crate dependencies outside indexed sources
test('Wiki question naming a Rust source file includes its indexed mod, super:: and crate:: module targets', async (context) => {
  // Arrange: six distractor files match the question word `validate` so only `importTargetsForNamedSources` brings in `semver_range.rs`, `config.rs` and `graph.rs`.
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-rust-imports-'))
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  const files: Record<string, string> = {
    'crates/graph/src/resolve/mod.rs': [
      'pub mod semver_range;',
      'use crate::config::WorkspaceConfig;',
      'use super::graph::ModuleGraph;',
      'pub fn run_all(cfg: &WorkspaceConfig, g: &ModuleGraph) {',
      '    let _ = semver_range::check("^1.0", "1.2.0");',
      '}',
    ].join('\n'),
    'crates/graph/src/resolve/semver_range.rs':
      'pub fn check(_spec: &str, _ver: &str) -> bool { true }\n',
    'crates/graph/src/config.rs': 'pub struct WorkspaceConfig;\n',
    'crates/graph/src/graph.rs': 'pub struct ModuleGraph;\n',
    'crates/graph/src/resolve/validate_a.rs':
      'pub fn validate_a() { /* validate inputs */ }\n',
    'crates/graph/src/resolve/validate_b.rs':
      'pub fn validate_b() { /* validate inputs */ }\n',
    'crates/graph/src/resolve/validate_c.rs':
      'pub fn validate_c() { /* validate inputs */ }\n',
    'crates/graph/src/resolve/validate_d.rs':
      'pub fn validate_d() { /* validate inputs */ }\n',
    'crates/graph/src/resolve/validate_e.rs':
      'pub fn validate_e() { /* validate inputs */ }\n',
    'crates/graph/src/resolve/validate_f.rs':
      'pub fn validate_f() { /* validate inputs */ }\n',
  }
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = join(root, relativePath)
      await mkdir(join(fullPath, '..'), { recursive: true })
      await writeFile(fullPath, content)
    }),
  )
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  let answerPrompt = ''

  // Act
  await boundary.answerDeepWikiQuestionWithPrompt(
    async (prompt) => {
      answerPrompt = prompt
      return JSON.stringify({
        answer:
          'crates/graph/src/resolve/mod.rs delegates checks to crates/graph/src/resolve/semver_range.rs.',
        citations: [{ id: 'S1', line: 5 }],
      })
    },
    root,
    sources,
    'How does crates/graph/src/resolve/mod.rs validate inputs?',
    'vscode',
  )

  // Assert
  assert.ok(answerPrompt.includes('crates/graph/src/resolve/semver_range.rs'))
  assert.ok(answerPrompt.includes('crates/graph/src/config.rs'))
  assert.ok(answerPrompt.includes('crates/graph/src/graph.rs'))
})

// Value: protects=Rust Wiki Q&A routing when the model returns a `::`-qualified Rust identifier (`ModuleGraph::build`) and when a page lists Rust implementation files beside `benches/` and `tests.rs` files; fails_when=routeTermsOf drops terms holding `::` or SUPPORTING_PATH does not deprioritize Rust `benches/` and `tests.rs`; why_new=Cycle 0178 (Rust LLM Wiki); seam=a stub request function stands in for the editor model; no_claim=which terms a real LLM picks
test('Wiki question routing keeps ::-qualified Rust terms and prefers implementation .rs files over benches and tests.rs', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-rust-route-'))
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  const longGraph = [
    ...Array.from(
      { length: 90 },
      (_, index) => `pub const FILLER_${index}: usize = ${index};`,
    ),
    'impl ModuleGraph {',
    '    pub fn build(files: &[String]) -> Self {',
    '        Self { count: files.len() }',
    '    }',
    '}',
  ].join('\n')
  const files: Record<string, string> = {
    'crates/core/benches/perf.rs': 'pub fn bench_graph() {}\n',
    'crates/core/src/tests.rs': 'pub fn test_graph() {}\n',
    'crates/core/src/graph.rs': longGraph,
    'crates/core/src/a.rs': 'pub fn a() {}\n',
    'crates/core/src/b.rs': 'pub fn b() {}\n',
    'crates/core/src/c.rs': 'pub fn c() {}\n',
    'crates/core/src/d.rs': 'pub fn d() {}\n',
  }
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = join(root, relativePath)
      await mkdir(join(fullPath, '..'), { recursive: true })
      await writeFile(fullPath, content)
    }),
  )
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  const pageGuide = [
    {
      title: 'Core graph',
      summary: 'Builds the module graph.',
      sources: [
        'crates/core/benches/perf.rs',
        'crates/core/src/tests.rs',
        'crates/core/src/graph.rs',
      ],
    },
  ]
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []

  // Act
  await boundary.answerDeepWikiQuestionWithPrompt(
    async (prompt) => {
      prompts.push(prompt)
      return JSON.stringify(
        prompts.length === 1
          ? {
              paths: ['crates/core/src/graph.rs'],
              terms: ['ModuleGraph::build'],
            }
          : {
              answer: 'ModuleGraph::build constructs the graph.',
              citations: [{ id: 'S1', line: 92 }],
            },
      )
    },
    root,
    sources,
    'モジュールグラフはどこで構築されますか？',
    'cursor',
    pageGuide,
  )

  // Assert: route request orders implementation graph.rs ahead of benches/perf.rs and tests.rs; answer prompt receives lines around `pub fn build` (line 92) past line 80.
  const routePrompt = prompts[0]!
  const pageJson = routePrompt.slice(
    routePrompt.indexOf('\nPages: ') + 8,
    routePrompt.indexOf('\nDeclared in long sources: '),
  )
  const listedPages: { sources: string[] }[] = JSON.parse(pageJson)
  assert.deepEqual(listedPages[0]?.sources, [
    'crates/core/src/graph.rs',
    'crates/core/benches/perf.rs',
    'crates/core/src/tests.rs',
  ])
  assert.ok(prompts[1]!.includes('92:     pub fn build('))
})

// Value: protects=long imported Rust modules (`mod parser;` where `parse_tokens` sits past line 80) plus Rust comments/raw strings, inline `mod outer { mod inner; }`, `use crate::prelude::*;`, `use crate::config::{self};` and `use crate::r#type::Item;` in named-source Q&A; fails_when=importTargetsForNamedSources overwrites selectedLines with `[0..79]`, reads commented `mod fake;`, ignores inline module nesting, or drops glob/`self`/`r#` imports; why_new=Cycle 0178 review round; seam=a stub request function stands in for the editor model; no_claim=external crate dependencies outside indexed sources
test('Wiki question naming a Rust file preserves matched lines past line 80 in imported modules and handles comments, inline mod, globs, self and r# identifiers', async (context) => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-rust-mod-edge-'),
  )
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  const longParser = [
    ...Array.from(
      { length: 95 },
      (_, index) => `pub const PARSER_PAD_${index}: usize = ${index};`,
    ),
    'pub fn parse_tokens(input: &str) -> usize {',
    '    input.len()',
    '}',
  ].join('\n')
  const files: Record<string, string> = {
    'crates/core/src/lib.rs': [
      '/* mod fake; */',
      'const DOC: &str = r#"mod fake;"#;',
      'pub mod parser;',
      'use crate::prelude::*;',
      'use crate::config::{self};',
      'use crate::r#type::Item;',
      'mod outer {',
      '    pub mod inner;',
      '}',
      'pub fn entry(s: &str) -> usize { parser::parse_tokens(s) }',
    ].join('\n'),
    'crates/core/src/fake.rs': 'pub fn fake() {}\n',
    'crates/core/src/parser.rs': longParser,
    'crates/core/src/prelude.rs': 'pub fn prelude_init() {}\n',
    'crates/core/src/config.rs': 'pub struct Config;\n',
    'crates/core/src/type.rs': 'pub struct Item;\n',
    'crates/core/src/outer/inner.rs': 'pub fn inner_step() {}\n',
    'crates/core/src/inner.rs': 'pub fn wrong_root_inner() {}\n',
  }
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = join(root, relativePath)
      await mkdir(join(fullPath, '..'), { recursive: true })
      await writeFile(fullPath, content)
    }),
  )
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  let answerPrompt = ''

  // Act
  await boundary.answerDeepWikiQuestionWithPrompt(
    async (prompt) => {
      answerPrompt = prompt
      return JSON.stringify({
        answer:
          'crates/core/src/lib.rs calls parse_tokens in crates/core/src/parser.rs.',
        citations: [{ id: 'S1', line: 10 }],
      })
    },
    root,
    sources,
    'How does crates/core/src/lib.rs run parse_tokens?',
    'vscode',
  )

  // Assert: matched line 96 (`parse_tokens`) in long parser.rs survives, real targets resolve, fake/wrong_root_inner stay out.
  assert.ok(answerPrompt.includes('96: pub fn parse_tokens('))
  assert.ok(answerPrompt.includes('crates/core/src/prelude.rs'))
  assert.ok(answerPrompt.includes('crates/core/src/config.rs'))
  assert.ok(answerPrompt.includes('crates/core/src/type.rs'))
  assert.ok(answerPrompt.includes('crates/core/src/outer/inner.rs'))
  assert.equal(answerPrompt.includes('crates/core/src/fake.rs'), false)
  assert.equal(answerPrompt.includes('crates/core/src/inner.rs'), false)
})

// Value: protects=named Rust entry files with >=6 `mod` targets (the named file itself is never evicted by its own imports), multi-line string continuations, nested `use crate::a::{self, b::{c, d::*}};`, integration tests (`tests/api.rs` -> `tests/common.rs`) and `src/bin/tool.rs` (`crate::helper::run` -> `src/bin/helper.rs`); fails_when=importedTargets evict namedInQuestion, line-continued strings leak into later `mod` lines, nested use groups drop inner branches, or tests/src-bin roots resolve relative to the wrong folder; why_new=Cycle 0178 final-range review; seam=a stub request function stands in for the editor model; no_claim=custom Cargo.toml `[[bin]]` paths outside standard Cargo layouts
test('Wiki question naming a Rust file keeps the named file with 6+ imports and resolves nested use trees, string continuations, tests/ and src/bin/ roots', async (context) => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-rust-mod-nested-'),
  )
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  const files: Record<string, string> = {
    'crates/core/src/lib.rs': [
      'const BANNER: &str = "hello \\',
      '  mod fake_continued;";',
      'pub mod m1;',
      'pub mod m2;',
      'pub mod m3;',
      'pub mod m4;',
      'pub mod m5;',
      'pub mod m6;',
      'pub fn run_all() {}',
    ].join('\n'),
    'crates/core/src/fake_continued.rs': 'pub fn fake_continued() {}\n',
    'crates/core/src/m1.rs': 'pub fn f1() {}\n',
    'crates/core/src/m2.rs': 'pub fn f2() {}\n',
    'crates/core/src/m3.rs': 'pub fn f3() {}\n',
    'crates/core/src/m4.rs': 'pub fn f4() {}\n',
    'crates/core/src/m5.rs': 'pub fn f5() {}\n',
    'crates/core/src/m6.rs': 'pub fn f6() {}\n',
    'crates/core/src/bin/tool.rs': [
      'use crate::a::{self, b::{c::C, d::*}};',
      'fn main() {}',
    ].join('\n'),
    // Decoys with higher-priority names (`bin_00..bin_07`) ensure ranking alone does not pick `a/*` or `tests/common.rs` without Rust import resolution.
    'crates/core/src/bin/aaa_decoy_01.rs': 'pub fn decoy_bin_1() {}\n',
    'crates/core/src/bin/aaa_decoy_02.rs': 'pub fn decoy_bin_2() {}\n',
    'crates/core/src/bin/aaa_decoy_03.rs': 'pub fn decoy_bin_3() {}\n',
    'crates/core/src/bin/aaa_decoy_04.rs': 'pub fn decoy_bin_4() {}\n',
    'crates/core/src/bin/aaa_decoy_05.rs': 'pub fn decoy_bin_5() {}\n',
    'crates/core/src/bin/aaa_decoy_06.rs': 'pub fn decoy_bin_6() {}\n',
    'crates/core/src/bin/a/mod.rs': 'pub mod b;\n',
    'crates/core/src/bin/a/b/c.rs': 'pub struct C;\n',
    'crates/core/src/bin/a/b/d.rs': 'pub fn d() {}\n',
    'crates/core/tests/aaa_decoy_01.rs': 'pub fn decoy_test_1() {}\n',
    'crates/core/tests/aaa_decoy_02.rs': 'pub fn decoy_test_2() {}\n',
    'crates/core/tests/aaa_decoy_03.rs': 'pub fn decoy_test_3() {}\n',
    'crates/core/tests/aaa_decoy_04.rs': 'pub fn decoy_test_4() {}\n',
    'crates/core/tests/aaa_decoy_05.rs': 'pub fn decoy_test_5() {}\n',
    'crates/core/tests/aaa_decoy_06.rs': 'pub fn decoy_test_6() {}\n',
    'crates/core/tests/api.rs': 'mod common;\nfn test_api() {}\n',
    'crates/core/tests/common.rs': 'pub fn setup() {}\n',
  }
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = join(root, relativePath)
      await mkdir(join(fullPath, '..'), { recursive: true })
      await writeFile(fullPath, content)
    }),
  )
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const prompts: string[] = []
  const ask = async (question: string): Promise<string> => {
    prompts.length = 0
    await boundary.answerDeepWikiQuestionWithPrompt(
      async (prompt) => {
        prompts.push(prompt)
        return JSON.stringify({
          answer: 'Explained from the cited Rust files.',
          citations: [{ id: 'S1', line: 1 }],
        })
      },
      root,
      sources,
      question,
      'vscode',
    )
    return prompts[prompts.length - 1] ?? ''
  }

  // Act
  const libPrompt = await ask('Explain crates/core/src/lib.rs')
  const binPrompt = await ask('Explain crates/core/src/bin/tool.rs')
  const testPrompt = await ask('Explain crates/core/tests/api.rs')

  // Assert
  assert.ok(
    libPrompt.includes('pub fn run_all() {}'),
    'named file body stays in Source excerpts with 6+ imports',
  )
  assert.equal(
    libPrompt.includes('crates/core/src/fake_continued.rs'),
    false,
    'line-continued string literal does not yield a fake mod',
  )
  assert.ok(binPrompt.includes('crates/core/src/bin/a/mod.rs'))
  assert.ok(binPrompt.includes('crates/core/src/bin/a/b/c.rs'))
  assert.ok(binPrompt.includes('crates/core/src/bin/a/b/d.rs'))
  assert.ok(testPrompt.includes('crates/core/tests/common.rs'))
})

// Value: protects=case-insensitive direct path lookup with path boundaries (`crates/core/src/lib.rs` does not spuriously match `src/lib.rs`), top-level grouped `use {crate::..., std::fmt};`, and raw-identifier `r#use`/`r#mod` guards; fails_when=asking about `CRATES/CORE/SRC/LIB.RS` misses grouped imports, `src/lib.rs` matches inside `crates/core/src/lib.rs`, or `r#use`/`r#mod` pull false targets; why_new=Cycle 0179 audit + PR #451 CodeRabbit; seam=a stub request function stands in for the editor model; no_claim=external crates outside indexed sources
test('Wiki question naming a Rust file matches case-insensitively on path boundaries, follows top-level grouped use and ignores r#use/r#mod', async (context) => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-rust-mod-grouped-'),
  )
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  const files: Record<string, string> = {
    'crates/core/src/aaa_01.rs': 'pub fn pad_1() {}\n',
    'crates/core/src/aaa_02.rs': 'pub fn pad_2() {}\n',
    'crates/core/src/aaa_03.rs': 'pub fn pad_3() {}\n',
    'crates/core/src/aaa_04.rs': 'pub fn pad_4() {}\n',
    'crates/core/src/aaa_05.rs': 'pub fn pad_5() {}\n',
    'crates/core/src/aaa_06.rs': 'pub fn pad_6() {}\n',
    'src/lib.rs':
      'mod zzz_root_dep;\npub fn root_unrelated() { zzz_root_dep::root_dep_only(); }\n',
    'src/zzz_root_dep.rs': 'pub fn root_dep_only() {}\n',
    'src/lib.rs.snap': 'pub fn root_snapshot() {}\n',
    'crates/core/src/lib.rs': [
      'use {crate::zzz_lexer::tokenize, std::fmt};',
      'macro_rules! ignore_tokens { ($($t:tt)*) => {}; }',
      'ignore_tokens!(r#mod zzz_mod_false;);',
      'pub fn run() { let r#use = crate::zzz_false::nope(); let _ = (r#use, tokenize()); }',
    ].join('\n'),
    'crates/core/src/zzz_lexer.rs': 'pub fn tokenize() {}\n',
    'crates/core/src/zzz_false.rs': 'pub fn nope() {}\n',
    'crates/core/src/zzz_mod_false.rs': 'pub fn mod_nope() {}\n',
  }
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = join(root, relativePath)
      await mkdir(join(fullPath, '..'), { recursive: true })
      await writeFile(fullPath, content)
    }),
  )
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  const ask = async (question: string): Promise<string> => {
    let lastPrompt = ''
    await boundary.answerDeepWikiQuestionWithPrompt(
      async (received) => {
        lastPrompt = received
        return JSON.stringify({
          answer: 'Explained from the cited Rust files.',
          citations: [{ id: 'S1', line: 1 }],
        })
      },
      root,
      sources,
      question,
      'vscode',
    )
    return lastPrompt
  }

  // Act
  const prompt = await ask('Explain CRATES/CORE/SRC/LIB.RS.')
  const dotSlashPrompt = await ask('Explain ./crates/core/src/lib.rs')
  const snapPrompt = await ask('Explain src/lib.rs.snap')

  // Assert
  assert.ok(
    prompt.includes('crates/core/src/zzz_lexer.rs'),
    'case-insensitive direct path lookup resolves top-level grouped use {crate::...}',
  )
  assert.equal(
    prompt.includes('crates/core/src/zzz_false.rs'),
    false,
    'r#use is not treated as a Rust use statement',
  )
  assert.equal(
    prompt.includes('crates/core/src/zzz_mod_false.rs'),
    false,
    'r#mod is not treated as a Rust mod declaration',
  )
  assert.equal(
    prompt.includes('root_unrelated'),
    false,
    'shorter indexed path src/lib.rs does not match inside crates/core/src/lib.rs',
  )
  assert.ok(
    dotSlashPrompt.includes('crates/core/src/zzz_lexer.rs'),
    'explicit workspace-relative ./ prefix still matches direct path and resolves its imports',
  )
  assert.equal(
    snapPrompt.includes('src/zzz_root_dep.rs'),
    false,
    'longer extension path src/lib.rs.snap does not spuriously match src/lib.rs or pull its local imports',
  )
})

// Value: protects=multi-file `src/bin/<name>/main.rs` binaries resolving `crate::` local imports inside `src/bin/<name>/` rather than parent `src/`; fails_when=`crateSrcBaseOf` walks up to `src/` instead of keeping `src/bin/tool/`; why_new=Cycle 0179 audit + PR #451 CodeRabbit test split; seam=a stub request function stands in for the editor model; no_claim=external crates outside indexed sources
test('Wiki question naming a multi-file Rust src/bin/<name>/main.rs resolves crate:: imports inside its own binary folder', async (context) => {
  // Arrange
  const directory = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-rust-bin-root-'),
  )
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  const files: Record<string, string> = {
    'crates/core/src/bin/tool/aaa_01.rs': 'pub fn bpad_1() {}\n',
    'crates/core/src/bin/tool/aaa_02.rs': 'pub fn bpad_2() {}\n',
    'crates/core/src/bin/tool/aaa_03.rs': 'pub fn bpad_3() {}\n',
    'crates/core/src/bin/tool/aaa_04.rs': 'pub fn bpad_4() {}\n',
    'crates/core/src/bin/tool/aaa_05.rs': 'pub fn bpad_5() {}\n',
    'crates/core/src/bin/tool/aaa_06.rs': 'pub fn bpad_6() {}\n',
    'crates/core/src/bin/tool/main.rs':
      'use crate::zzz_cli_helper::run_cli;\nfn main() { run_cli(); }\n',
    'crates/core/src/bin/tool/zzz_cli_helper.rs': 'pub fn run_cli() {}\n',
    'crates/core/src/zzz_cli_helper.rs': 'pub fn wrong_root_helper() {}\n',
  }
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = join(root, relativePath)
      await mkdir(join(fullPath, '..'), { recursive: true })
      await writeFile(fullPath, content)
    }),
  )
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )
  let prompt = ''

  // Act
  await boundary.answerDeepWikiQuestionWithPrompt(
    async (received) => {
      prompt = received
      return JSON.stringify({
        answer: 'Explained from the cited Rust binary files.',
        citations: [{ id: 'S1', line: 1 }],
      })
    },
    root,
    sources,
    'Explain crates/core/src/bin/tool/main.rs',
    'vscode',
  )

  // Assert
  assert.ok(
    prompt.includes('crates/core/src/bin/tool/zzz_cli_helper.rs'),
    'multi-file src/bin/<name>/main.rs resolves crate:: to its bin directory',
  )
  assert.equal(
    prompt.includes('crates/core/src/zzz_cli_helper.rs'),
    false,
    'multi-file src/bin/<name>/main.rs does not resolve crate:: to parent src/',
  )
})

// Value: protects=browser Wiki Q&A over `.svelte`, `.vue`, and `.astro` components: admits SFC sources, preserves exact 1-based physical line numbers across `<script module>` + `<script>`, Vue `<script setup>`, and Astro `--- ... ---` frontmatter, resolves local relative imports from scripts/frontmatter (including explicit `.svelte`/`.vue`/`.astro` and ESM `.js` -> `.ts` specifiers), and ignores fake imports inside bare Svelte markup, Vue `<template>`, and Astro markup; fails_when=`answerDeepWikiQuestionWithPrompt` rejects SFC extensions, shifts line numbers, misses explicit SFC/ESM local imports, or follows fake markup imports; why_new=Cycle 0183 Part 2 + OCR review; seam=a stub request function stands in for the editor model; no_claim=real LLM answer accuracy
test('Wiki Q&A accepts .svelte, .vue, and .astro sources, preserves second-script physical line numbers, and follows only script/frontmatter local imports', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-sfc-qa-'))
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  const files: Record<string, string> = {
    'src/aaa_01.ts': 'export const pad1 = 1\n',
    'src/aaa_02.ts': 'export const pad2 = 2\n',
    'src/aaa_03.ts': 'export const pad3 = 3\n',
    'src/aaa_04.ts': 'export const pad4 = 4\n',
    'src/aaa_05.ts': 'export const pad5 = 5\n',
    'src/aaa_06.ts': 'export const pad6 = 6\n',
    'src/components/Order.svelte': [
      '<script module lang="ts">',
      "  import { formatCents } from '../utils/format.js'",
      '  export function displayPrice(cents: number) {',
      '    return formatCents(cents)',
      '  }',
      '</script>',
      '',
      '<script lang="ts">',
      "  import Badge from './Badge.svelte'",
      '  export function submitOrder(total: number) {',
      '    return displayPrice(total)',
      '  }',
      '</script>',
      '<section>',
      "  import { fakeOnly } from '../utils/fake'",
      '  function fakeInBareMarkup() { return 0 }',
      '</section>',
    ].join('\n'),
    'src/components/Badge.svelte':
      '<script lang="ts">\nexport const badgeKind = "paid"\n</script>\n',
    'src/components/Card.vue': [
      '<script setup lang="ts">',
      "import { formatCents } from '../utils/format.js'",
      'export function renderCard(cents: number) {',
      '  return formatCents(cents)',
      '}',
      '</script>',
      '<template>',
      "  import { fakeOnly } from '../utils/fake'",
      '  <div>{{ renderCard(100) }}</div>',
      '</template>',
    ].join('\n'),
    'src/utils/format.ts':
      'export function formatCents(cents: number) {\n  return `$${cents}`\n}\n',
    'src/utils/fake.ts': 'export const fakeOnly = true\n',
    'src/pages/Guide.astro': [
      '---',
      "import Layout from '../layouts/Layout.astro'",
      'export function loadGuide() {',
      '  return Layout',
      '}',
      '---',
      '<main>',
      "  import { fakeOnly } from '../utils/fake'",
      '</main>',
      '<script>',
      '  export function hydrateGuide() {',
      '    return true',
      '  }',
      '</script>',
    ].join('\n'),
    'src/layouts/Layout.astro':
      '---\nexport const layoutName = "docs"\n---\n<slot />\n',
  }
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = join(root, relativePath)
      await mkdir(join(fullPath, '..'), { recursive: true })
      await writeFile(fullPath, content)
    }),
  )
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )

  // Act: ask about Svelte (citing line 10 in second `<script>`), Vue (`<script setup>` line 3), and Astro (client `<script>` line 11).
  let sveltePrompt = ''
  const svelteAnswer = await boundary.answerDeepWikiQuestionWithPrompt(
    async (received) => {
      sveltePrompt = received
      return JSON.stringify({
        answer:
          'submitOrder in src/components/Order.svelte calls displayPrice.',
        citations: [{ id: 'S1', line: 10 }],
      })
    },
    root,
    sources,
    'Explain src/components/Order.svelte',
    'vscode',
  )
  let vuePrompt = ''
  const vueAnswer = await boundary.answerDeepWikiQuestionWithPrompt(
    async (received) => {
      vuePrompt = received
      return JSON.stringify({
        answer: 'renderCard in src/components/Card.vue formats cents.',
        citations: [{ id: 'S1', line: 3 }],
      })
    },
    root,
    sources,
    'Explain src/components/Card.vue',
    'vscode',
  )
  let astroPrompt = ''
  const astroAnswer = await boundary.answerDeepWikiQuestionWithPrompt(
    async (received) => {
      astroPrompt = received
      return JSON.stringify({
        answer:
          'hydrateGuide in src/pages/Guide.astro initializes client state.',
        citations: [{ id: 'S1', line: 11 }],
      })
    },
    root,
    sources,
    'Explain src/pages/Guide.astro',
    'vscode',
  )

  // Assert
  assert.ok(
    sveltePrompt.includes('10:   export function submitOrder(total: number) {'),
    'Svelte excerpt preserves exact 1-based physical line 10 in the second <script> block',
  )
  assert.ok(
    sveltePrompt.includes('src/utils/format.ts'),
    'Svelte <script module> ESM .js import resolves to src/utils/format.ts',
  )
  assert.ok(
    sveltePrompt.includes('src/components/Badge.svelte'),
    'Svelte second <script> explicit .svelte import resolves to Badge.svelte',
  )
  assert.equal(
    sveltePrompt.includes('src/utils/fake.ts'),
    false,
    'fake import inside bare Svelte markup is ignored',
  )
  assert.equal(svelteAnswer.citations[0]!.path, 'src/components/Order.svelte')
  assert.equal(svelteAnswer.citations[0]!.line, 10)
  assert.ok(
    vuePrompt.includes('3: export function renderCard(cents: number) {'),
    'Vue <script setup> excerpt preserves exact 1-based physical line 3',
  )
  assert.ok(
    vuePrompt.includes('src/utils/format.ts'),
    'Vue <script setup> ESM .js import resolves to src/utils/format.ts',
  )
  assert.equal(
    vuePrompt.includes('src/utils/fake.ts'),
    false,
    'fake import inside Vue <template> is ignored',
  )
  assert.equal(vueAnswer.citations[0]!.path, 'src/components/Card.vue')
  assert.equal(vueAnswer.citations[0]!.line, 3)
  assert.ok(
    astroPrompt.includes('11:   export function hydrateGuide() {'),
    'Astro excerpt preserves exact 1-based physical line 11 in client <script>',
  )
  assert.ok(
    astroPrompt.includes('src/layouts/Layout.astro'),
    'Astro frontmatter explicit .astro import resolves to Layout.astro',
  )
  assert.equal(
    astroPrompt.includes('src/utils/fake.ts'),
    false,
    'fake import inside Astro markup is ignored',
  )
  assert.equal(astroAnswer.citations[0]!.path, 'src/pages/Guide.astro')
  assert.equal(astroAnswer.citations[0]!.line, 11)
})

// Value: protects=JS/TS and SFC local import resolution edge cases in browser Q&A: leading `/* @ts-expect-error */ import`, dynamic `import('./Modal.vue')`, trailing-slash `../utils/`, `?raw` query suffixes, `.jsx -> .tsx` fallback, and strict rejection of commented, stringified, template-literal, method-call `obj.import(...)`, and cross-`<script>`-block concatenated fake imports; fails_when=`jsImportTargetsOf` uses line-anchored regexes, concatenates SFC blocks across `</script>`, double-slashes trailing-slash directories, or follows comments/strings; why_new=Cycle 0183 Part 2 OCR review; seam=a stub request function stands in for the editor model; no_claim=bundler alias maps outside `@/`
test('Wiki Q&A local import scanning handles comments, strings, dynamic imports, query suffixes, trailing slashes, and separate SFC script blocks', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-import-edge-'))
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  const files: Record<string, string> = {
    'src/aaa_01.ts': 'export const pad1 = 1\n',
    'src/aaa_02.ts': 'export const pad2 = 2\n',
    'src/aaa_03.ts': 'export const pad3 = 3\n',
    'src/aaa_04.ts': 'export const pad4 = 4\n',
    'src/aaa_05.ts': 'export const pad5 = 5\n',
    'src/aaa_06.ts': 'export const pad6 = 6\n',
    'src/components/Widget.svelte': [
      '<script module lang="ts">',
      "  /* @ts-expect-error */ import { barrel } from '../utils/'",
      "  import rawSpec from './Button.jsx?raw#section'",
      '  const from = 1',
      '</script>',
      '<script lang="ts">',
      "  '../utils/crossBlock'",
      "  const modal = () => import('./Modal.vue')",
      "  // import { lineCommented } from '../utils/fakeComment'",
      "  /* import { blockCommented } from '../utils/fakeBlock' */",
      '  const doc = "import { inString } from \'../utils/fakeString\'"',
      "  const tmpl = `import { inTemplate } from '../utils/fakeTemplate'`",
      "  const custom = loader.import('../utils/fakeMethod')",
      '  export function runWidget() { return [barrel, rawSpec, modal, doc, tmpl, custom, from] }',
      '</script>',
    ].join('\n'),
    'src/utils/index.mts': 'export const barrel = true\n',
    'src/components/Button.tsx': 'export const Button = () => null\n',
    'src/components/Modal.vue':
      '<script setup lang="ts">\nexport const open = true\n</script>\n',
    'src/utils/crossBlock.ts': 'export const crossBlock = false\n',
    'src/utils/fakeComment.ts': 'export const lineCommented = false\n',
    'src/utils/fakeBlock.ts': 'export const blockCommented = false\n',
    'src/utils/fakeString.ts': 'export const inString = false\n',
    'src/utils/fakeTemplate.ts': 'export const inTemplate = false\n',
    'src/utils/fakeMethod.ts': 'export const inMethod = false\n',
  }
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = join(root, relativePath)
      await mkdir(join(fullPath, '..'), { recursive: true })
      await writeFile(fullPath, content)
    }),
  )
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )

  // Act
  let prompt = ''
  await boundary.answerDeepWikiQuestionWithPrompt(
    async (received) => {
      prompt = received
      return JSON.stringify({
        answer:
          'runWidget in src/components/Widget.svelte uses barrel and Modal.',
        citations: [{ id: 'S1', line: 14 }],
      })
    },
    root,
    sources,
    'Explain src/components/Widget.svelte',
    'vscode',
  )

  // Assert
  assert.ok(
    prompt.includes('src/utils/index.mts'),
    'leading block-commented import with trailing slash resolves to index.mts',
  )
  assert.ok(
    prompt.includes('src/components/Button.tsx'),
    '.jsx import with ?raw#section query/hash resolves to Button.tsx',
  )
  assert.ok(
    prompt.includes('src/components/Modal.vue'),
    'dynamic import("./Modal.vue") resolves to Modal.vue',
  )
  for (const fakePath of [
    'src/utils/crossBlock.ts',
    'src/utils/fakeComment.ts',
    'src/utils/fakeBlock.ts',
    'src/utils/fakeString.ts',
    'src/utils/fakeTemplate.ts',
    'src/utils/fakeMethod.ts',
  ]) {
    assert.equal(
      prompt.includes(fakePath),
      false,
      `${fakePath} must not be followed as a local import`,
    )
  }
})

// Value: protects=browser Q&A import scanning against Pass 1 Codex/Red Team/Specialist findings: regex literals (`/[/*]/`, `` /`/ ``, `/'/`), template `${...}` comments/regexes, deeply nested iterative templates (no stack overflow), complete-literal-only dynamic `import()`, directory-only `./account/` vs `account.ts`, `@//...` leading-slash rejection, and prioritizing implementation imports ahead of side-effect `.css` imports within the 6-source cap; fails_when=any of these regresses plain TS or SFC Q&A evidence selection; why_new=Cycle 0183 Part 2 /gstack-ship Pass 1; seam=a stub request function stands in for the editor model; no_claim=bundler alias maps outside `@/`
test('Wiki Q&A import scanning handles regex literals, nested templates without stack overflow, directory-only imports, partial dynamic imports, and implementation import priority', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-pass1-imp-'))
  context.after(() => removeTestFolder(directory))
  const root = await realpath(directory)
  const files: Record<string, string> = {
    'src/aaa_01.ts': 'export const pad1 = 1\n',
    'src/aaa_02.ts': 'export const pad2 = 2\n',
    'src/aaa_03.ts': 'export const pad3 = 3\n',
    'src/aaa_04.ts': 'export const pad4 = 4\n',
    'src/aaa_05.ts': 'export const pad5 = 5\n',
    'src/aaa_06.ts': 'export const pad6 = 6\n',
    'src/main.ts': [
      "import './style1.css'",
      "import './style2.css'",
      "import './style3.css'",
      "import './style4.css'",
      "import './style5.css'",
      'const pattern = /[/*]/',
      'const strip = (s: string) => s.replace(/`/g, "")',
      "const quoteRe = /'/; export { bootstrap } from './init'",
      'const tmpl = `${/* { */ x}${x.replace(/`/, "")}${x.replace(/{/, "")}`',
      "export { afterTmpl } from './afterTmpl'",
      "const lazyPage = (name: string) => import('./pages/' + name + '.vue')",
      "import { denied } from '@//etc/passwd'",
      'export function start() { return [pattern, strip, quoteRe, tmpl, afterTmpl, lazyPage, denied] }',
    ].join('\n'),
    'src/style1.css': '.a { color: red; }\n',
    'src/style2.css': '.b { color: red; }\n',
    'src/style3.css': '.c { color: red; }\n',
    'src/style4.css': '.d { color: red; }\n',
    'src/style5.css': '.e { color: red; }\n',
    'src/init.ts': 'export function bootstrap() { return "booted" }\n',
    'src/afterTmpl.ts': 'export const afterTmpl = true\n',
    'src/pages/index.ts': 'export const unrelatedIndex = true\n',
    'src/Main.vue': [
      '<script setup lang="ts">',
      "import { login } from './account/'",
      "const dynamicOk = () => import('./modal.vue', { with: { type: 'vue' } })",
      'export function runMain() { return [login, dynamicOk] }',
      '</script>',
    ].join('\n'),
    'src/account.ts': 'export const wrongSiblingFile = true\n',
    'src/account/index.ts': 'export function login() { return "dir-index" }\n',
    'src/modal.vue': '<script setup>export const modal = true</script>\n',
    'src/deepTemplate.ts': [
      `const deep = ${'`${'.repeat(6000)}`,
      'export const survived = true',
    ].join('\n'),
    'src/JsxSelfClose.tsx': [
      'export function View(props: Record<string, unknown>) {',
      '  const a = <Widget {...props} />; const loadA = () => import("./init")',
      '  const b = <div>hi</div>; const loadB = () => import("./afterTmpl")',
      '  const c = <>ok</>; const loadC = () => import("./modal.vue")',
      '  return [a, b, c, loadA, loadB, loadC]',
      '}',
    ].join('\n'),
    'src/Promote.astro': [
      '---',
      "import './style1.css'",
      "import './init'",
      "import { p1 } from './aaa_01'",
      "import { p2 } from './aaa_02'",
      "import { p3 } from './aaa_03'",
      "import { p4 } from './aaa_04'",
      '---',
      '<script>',
      "  import { bootstrap } from './init'",
      '  export function runPromote() { return [p1, p2, p3, p4, bootstrap] }',
      '</script>',
    ].join('\n'),
  }
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const fullPath = join(root, relativePath)
      await mkdir(join(fullPath, '..'), { recursive: true })
      await writeFile(fullPath, content)
    }),
  )
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )

  // Act
  let mainPrompt = ''
  await boundary.answerDeepWikiQuestionWithPrompt(
    async (received) => {
      mainPrompt = received
      return JSON.stringify({
        answer: 'src/main.ts delegates startup to bootstrap in src/init.ts.',
        citations: [{ id: 'S1', line: 8 }],
      })
    },
    root,
    sources,
    'How does src/main.ts bootstrap?',
    'vscode',
  )
  let vuePrompt = ''
  await boundary.answerDeepWikiQuestionWithPrompt(
    async (received) => {
      vuePrompt = received
      return JSON.stringify({
        answer: 'src/Main.vue calls login from src/account/index.ts.',
        citations: [{ id: 'S1', line: 2 }],
      })
    },
    root,
    sources,
    'Explain src/Main.vue',
    'vscode',
  )
  let jsxPrompt = ''
  await boundary.answerDeepWikiQuestionWithPrompt(
    async (received) => {
      jsxPrompt = received
      return JSON.stringify({
        answer:
          'src/JsxSelfClose.tsx dynamically imports init, afterTmpl, and modal.',
        citations: [{ id: 'S1', line: 2 }],
      })
    },
    root,
    sources,
    'Explain src/JsxSelfClose.tsx',
    'vscode',
  )
  let promotePrompt = ''
  await boundary.answerDeepWikiQuestionWithPrompt(
    async (received) => {
      promotePrompt = received
      return JSON.stringify({
        answer: 'src/Promote.astro imports bootstrap from src/init.ts.',
        citations: [{ id: 'S1', line: 10 }],
      })
    },
    root,
    sources,
    'Explain src/Promote.astro',
    'vscode',
  )
  const deepAnswer = await boundary.answerDeepWikiQuestionWithPrompt(
    async () =>
      JSON.stringify({
        answer: 'src/deepTemplate.ts scanned iteratively.',
        citations: [{ id: 'S1', line: 2 }],
      }),
    root,
    sources,
    'Explain src/deepTemplate.ts',
    'vscode',
  )

  // Assert
  assert.ok(
    mainPrompt.includes('src/init.ts'),
    'implementation import ./init survives after 5 side-effect CSS imports and regex literals',
  )
  assert.ok(
    mainPrompt.includes('src/afterTmpl.ts'),
    'implementation import ./afterTmpl survives after template ${...} comments and regex literals',
  )
  assert.equal(
    mainPrompt.includes('src/pages/index.ts'),
    false,
    'partial dynamic import("./pages/" + name + ".vue") must not resolve src/pages/index.ts',
  )
  assert.ok(
    vuePrompt.includes('src/account/index.ts'),
    'trailing-slash import ./account/ resolves directory index file',
  )
  assert.equal(
    vuePrompt.includes('src/account.ts'),
    false,
    'trailing-slash import ./account/ must not select sibling src/account.ts',
  )
  assert.ok(
    vuePrompt.includes('src/modal.vue'),
    'complete dynamic import with import attributes resolves src/modal.vue',
  )
  assert.ok(
    jsxPrompt.includes('src/init.ts'),
    'JSX self-closing <Widget {...props} /> does not swallow following import("./init")',
  )
  assert.ok(
    jsxPrompt.includes('src/afterTmpl.ts'),
    'JSX closing </div> does not swallow following import("./afterTmpl")',
  )
  assert.ok(
    jsxPrompt.includes('src/modal.vue'),
    'JSX fragment closing </> does not swallow following import("./modal.vue")',
  )
  assert.ok(
    promotePrompt.includes('src/init.ts'),
    'later non-side-effect import promotes src/init.ts from secondary to primary',
  )
  assert.equal(deepAnswer.citations[0]!.path, 'src/deepTemplate.ts')
})

test('Wiki question excludes in-repo symlinks to excluded files, resolves line-continued specifiers, ignores spaced member import(), and rejects concurrent file edits before excerpt read', async (t) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-cr-'))
  const root = await realpath(directory)
  t.after(() => removeTestFolder(directory))

  const envText = 'DEMO_FLAG=from-env-file\n'
  const entryText = [
    "import { help } from './\\",
    "helper.vue'",
    "import { other } from './\\\r\nother.ts'",
    "const ignored = loader . import('./zdecoy')",
    'export function runEntry() { return [help, other, ignored] }',
    '',
  ].join('\n')
  const helperText =
    '<script setup>\nexport function help() { return 1 }\n</script>\n'
  const otherText = 'export function other() { return 2 }\n'
  const decoyText = 'export function decoy() { return 3 }\n'
  const fillerFiles = Array.from({ length: 5 }, (_, index) => ({
    path: `src/fill${index + 1}.ts`,
    text: `export function filler${index + 1}() { return 'work' }\n`,
  }))

  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, '.env'), envText)
  await symlink(join(root, '.env'), join(root, 'src/Linked.astro'))
  await writeFile(join(root, 'src/entry.ts'), entryText)
  await writeFile(join(root, 'src/helper.vue'), helperText)
  await writeFile(join(root, 'src/other.ts'), otherText)
  await writeFile(join(root, 'src/zdecoy.ts'), decoyText)
  for (const filler of fillerFiles) {
    await writeFile(join(root, filler.path), filler.text)
  }

  const sha = (text: string) => createHash('sha256').update(text).digest('hex')
  const sources = [
    { path: 'src/Linked.astro', sha256: sha(envText) },
    { path: 'src/entry.ts', sha256: sha(entryText) },
    { path: 'src/helper.vue', sha256: sha(helperText) },
    { path: 'src/other.ts', sha256: sha(otherText) },
    { path: 'src/zdecoy.ts', sha256: sha(decoyText) },
    ...fillerFiles.map((filler) => ({
      path: filler.path,
      sha256: sha(filler.text),
    })),
  ]

  const boundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
    },
  )

  let capturedPrompt = ''
  // Act
  const answer = await boundary.answerDeepWikiQuestionWithPrompt(
    async (prompt) => {
      capturedPrompt = prompt
      return JSON.stringify({
        answer: 'runEntry uses help and other.',
        citations: [{ id: 'S1', line: 5 }],
      })
    },
    root,
    sources,
    'How does src/entry.ts and src/Linked.astro work?',
    'vscode',
  )

  // Verify concurrent save between resolveDeepWikiSource and readFile sets sourceChanged and refuses stale hash pairing.
  const fsPromises = await import('node:fs/promises')
  let entryReads = 0
  const toctouBoundary = await loadModule<typeof AnswerDeepWikiQuestionModule>(
    resolve(__dirname, '../utils/answerDeepWikiQuestion.js'),
    {
      vscode: {
        LanguageModelChatMessage: { User: (text: string) => ({ text }) },
      },
      'node:fs/promises': {
        ...fsPromises,
        readFile: async (
          filePath: Parameters<typeof fsPromises.readFile>[0],
          options?: Parameters<typeof fsPromises.readFile>[1],
        ) => {
          if (String(filePath).endsWith('entry.ts')) {
            entryReads += 1
            if (entryReads === 1)
              return Buffer.from('export function mutatedDuringRead() {}\n')
          }
          return options === undefined
            ? fsPromises.readFile(filePath)
            : fsPromises.readFile(filePath, options)
        },
      },
    },
  )

  // Assert
  const excerptsSection = capturedPrompt.slice(
    capturedPrompt.indexOf('Source excerpts: '),
  )
  assert.equal(
    excerptsSection.includes('DEMO_FLAG=from-env-file'),
    false,
    'symlink from non-hidden .astro path to in-repo .env must never enter Q&A excerpts',
  )
  assert.equal(
    excerptsSection.includes('src/Linked.astro'),
    false,
    'symlink to in-repo .env must not appear in Q&A excerpts',
  )
  assert.ok(
    excerptsSection.includes('src/helper.vue'),
    'LF line-continued specifier resolves src/helper.vue',
  )
  assert.ok(
    excerptsSection.includes('src/other.ts'),
    'CRLF line-continued specifier resolves src/other.ts',
  )
  assert.equal(
    excerptsSection.includes('src/zdecoy.ts'),
    false,
    'whitespace-separated member call loader . import(...) must not resolve src/zdecoy.ts',
  )
  assert.equal(answer.citations[0]!.path, 'src/entry.ts')

  await assert.rejects(
    () =>
      toctouBoundary.answerDeepWikiQuestionWithPrompt(
        async () =>
          JSON.stringify({
            answer: 'should not run',
            citations: [{ id: 'S1', line: 1 }],
          }),
        root,
        [{ path: 'src/entry.ts', sha256: sha(entryText) }],
        'How does src/entry.ts work?',
        'vscode',
      ),
    /No unchanged, readable Wiki source is available/,
  )
})
