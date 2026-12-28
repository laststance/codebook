import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import {
  answerDeepWikiQuestionWithPrompt,
  type WikiAnswer,
  type WikiQuestionOptions,
} from '../utils/answerDeepWikiQuestion'
import { definitionsOfQuotedNames } from '../utils/definitionsOfQuotedNames'
import {
  describeChangedSources,
  describeWikiReading,
} from '../utils/describeWikiReading'

import { writeWikiSources } from './utils/writeWikiSources'

/** One excerpt of the answer request. */
type Excerpt = {
  id: string
  path: string
  shown: number
  total: number
  lines: string
}

/**
 * Asks one question about a repository of the given files and reads what left for the editor's model.
 * @param context - The test, which removes the repository.
 * @param files - The text of each file by its path.
 * @param question - The learner's question.
 * @param route - The model's reply to the request that chooses files, when one is sent.
 * @param options - The conversation and the limit of the request.
 * @returns Every request, the excerpts of the last one and the answer.
 */
async function ask(
  context: TestContext,
  files: Record<string, string>,
  question: string,
  route = '{"paths":[],"terms":[]}',
  options: WikiQuestionOptions = {},
): Promise<{ prompts: string[]; excerpts: Excerpt[]; answer: WikiAnswer }> {
  const { root, sources } = await writeWikiSources(context, files)
  const prompts: string[] = []
  let excerpts: Excerpt[] = []
  const answer = await answerDeepWikiQuestionWithPrompt(
    async (prompt) => {
      prompts.push(prompt)
      const [, quoted] = prompt.split('Source excerpts: ')
      if (quoted === undefined) return route
      excerpts = JSON.parse(quoted)
      const line = Number(excerpts[0]!.lines.split(':')[0])
      return `{"answer":"See the excerpt.","citations":[{"id":"S1","line":${line}}]}`
    },
    root,
    sources,
    question,
    'vscode',
    [],
    options,
  )
  return { prompts, excerpts, answer }
}

/** The numbered lines the model got of one file. */
const linesOf = (excerpts: readonly Excerpt[], path: string): string[] =>
  excerpts.find((excerpt) => excerpt.path === path)?.lines.split('\n') ?? []

/** Lines of code that hold no word of a test's question, to make a file longer than its excerpt. */
const padding = (count: number, name: string): string[] =>
  Array.from({ length: count }, (_, index) => `  ${name}${index}()`)

/** `BashResult.tsx` of the audit: 131 lines, the constant on line 21, its use on line 111; the lines between match the question better than the constant does, so they take the places of the excerpt. */
const BASH_RESULT = [
  "import { ClampedText } from './blocks'",
  ...padding(18, 'alpha'),
  '/** Lines a result shows before it is cut. */',
  'const OUTPUT_ROWS = 5',
  ...padding(88, 'bashOutputRows'),
  'export const BashResult = ({ text }) => (',
  '  <ClampedText limit={OUTPUT_ROWS} label="Bash output rows shown" text={text} />',
  ')',
  ...padding(19, 'gamma'),
].join('\n')
/** `blocks.tsx`: its comment still says three rows. */
const BLOCKS = [
  ...padding(100, 'delta'),
  '/**',
  ' * Shows a text cut to its first rows.',
  ' * Bash output rows shown: 3, see OUTPUT_ROWS.',
  ' */',
  'export function ClampedText({ limit, text }) {',
  '  return text.split("\\n").slice(0, limit)',
  '}',
  ...padding(40, 'epsilon'),
].join('\n')

// Bug: the answer said 3 rows, from a comment in another file, while the constant that decides says 5: the excerpt showed where OUTPUT_ROWS is used and not where it is set.
test('a question about a value brings the line that sets the constant its code uses, and tells the model that code decides over comments', async (context) => {
  // Act
  const { prompts, excerpts, answer } = await ask(
    context,
    { 'src/BashResult.tsx': BASH_RESULT, 'src/blocks.tsx': BLOCKS },
    'How many rows of Bash output are shown, and where is that decided?',
  )

  // Assert
  assert.equal(BASH_RESULT.split('\n').length, 131)
  const bashResult = linesOf(excerpts, 'src/BashResult.tsx')
  assert.ok(bashResult.includes('21: const OUTPUT_ROWS = 5'))
  assert.ok(
    bashResult.includes('20: /** Lines a result shows before it is cut. */'),
  )
  assert.ok(
    linesOf(excerpts, 'src/blocks.tsx').includes(
      '105: export function ClampedText({ limit, text }) {',
    ),
  )
  assert.match(
    prompts.at(-1)!,
    /The code decides\. A comment, a document or the name of a test can be out of date\./,
  )
  // Both files fit whole, so the page has nothing to say about what was not read.
  assert.deepEqual(describeWikiReading(answer.readSources, answer.notSeen), [])
})

// Bug: a constant that lives in another file was missing from the excerpt, so the model guessed its value.
test('a constant imported under another name, through a file that only passes it on, reaches the model with its value from the file that sets it', async (context) => {
  // Arrange: seven other files, so the model is asked to choose and the constants file is not chosen.
  const others = Object.fromEntries(
    padding(7, 'other').map((_, index) => [
      `src/other${index}.ts`,
      `export const other${index} = ${index}\n`,
    ]),
  )

  // Act
  const { excerpts, answer } = await ask(
    context,
    {
      ...others,
      'src/reader.ts':
        "import { FILE_LIMIT as fileLimit } from './limits'\nexport const readFiles = (files) => files.slice(0, fileLimit)\n",
      'src/limits/index.ts': "export { FILE_LIMIT } from './files'\n",
      'src/limits/files.ts':
        '// At most this many.\nexport const FILE_LIMIT = MATCH_LIMIT\nexport const OTHER = 1\nconst MATCH_LIMIT = 6\n',
    },
    'How many files are read?',
    '{"paths":["src/reader.ts"],"terms":["readFiles"]}',
  )

  // Assert: the constant and, once more, the constant it is made of.
  assert.deepEqual(linesOf(excerpts, 'src/limits/files.ts'), [
    '1: // At most this many.',
    '2: export const FILE_LIMIT = MATCH_LIMIT',
    '4: const MATCH_LIMIT = 6',
  ])
  assert.deepEqual(answer.notSeen.names, [])
})

// Bug: Swift needs no import, so the constant of another file was never looked for.
test('a Swift constant of another file, named after its type, reaches the model with its value', async (context) => {
  // Act
  const { excerpts } = await ask(
    context,
    {
      'overlay/Bar.swift': [
        ...padding(200, 'alpha'),
        '    let edgeGap = PlacingRule.edgeMargin // the label stays this far from the edge',
        ...padding(200, 'beta'),
      ].join('\n'),
      'overlay/PlacingRules.swift': [
        // These match the question better than the constant, so they take the places of the excerpt.
        ...padding(120, 'edgeLabelFar'),
        'enum PlacingRule {',
        '    /// Points between the edge and a label.',
        '    static let edgeMargin: CGFloat = 8.0',
        '}',
        ...padding(120, 'delta'),
      ].join('\n'),
      'overlay/Other.swift':
        'struct Other {\n    static let edgeMargin = 99\n}\n',
    },
    'How far from the edge must the label in overlay/Bar.swift stay?',
  )

  // Assert
  assert.ok(
    linesOf(excerpts, 'overlay/PlacingRules.swift').includes(
      '123:     static let edgeMargin: CGFloat = 8.0',
    ),
  )
})

// Bug: with the definitions, hard-coded keys would leave the machine more often than before.
test('the value of a constant named for a secret and a key of a known shape in a quoted line never leave for the model, and the page names what was not sent', async (context) => {
  // Arrange
  const shapedKey = ['ghp', 'b'.repeat(24)].join('_')
  const files = {
    'src/client.ts': `import { API_KEY, CLIENT_NAME } from './config'\nexport const client = connect(API_KEY, CLIENT_NAME)\nconst fallback = '${shapedKey}'\n`,
    'src/config.ts':
      "export const API_KEY = 'hunter2'\nexport const CLIENT_NAME = 'reader'\n",
    ...Object.fromEntries(
      padding(6, 'other').map((_, index) => [
        `src/other${index}.ts`,
        `const password = 'hunter3'\nexport const other${index} = '${shapedKey}'\n`,
      ]),
    ),
  }

  // Act
  const { prompts, excerpts, answer } = await ask(
    context,
    files,
    'Which client is connected?',
    '{"paths":["src/client.ts","src/other1.ts"],"terms":["connect"]}',
  )

  // Assert
  assert.equal(prompts.length, 2)
  for (const secret of ['hunter2', 'hunter3', shapedKey])
    assert.ok(
      prompts.every((prompt) => !prompt.includes(secret)),
      `${secret.slice(0, 7)} left for the model`,
    )
  assert.deepEqual(linesOf(excerpts, 'src/config.ts'), [
    '1: export const API_KEY = [masked]',
    "2: export const CLIENT_NAME = 'reader'",
  ])
  assert.deepEqual(answer.notSeen.withheldNames, ['API_KEY'])
  assert.ok(
    describeWikiReading(answer.readSources, answer.notSeen).includes(
      'Not sent, because it can be a secret: the value of API_KEY. A secret whose name does not say so can still be sent.',
    ),
  )
})

// Bug: a definition step that opened files itself would bring a file the question's checks refused.
test('the constant of a source that is excluded or changed since the Wiki was made does not reach the model, and its name is reported', async (context) => {
  // Arrange
  const { root, sources } = await writeWikiSources(context, {
    'src/view.ts':
      "import { ROWS_LIMIT } from './limits'\nimport { ROWS_STEP } from './secrets/step'\nexport const rows = [ROWS_LIMIT, ROWS_STEP]\n",
    'src/limits.ts': 'export const ROWS_LIMIT = 71\n',
    'src/secrets/step.ts': 'export const ROWS_STEP = 72\n',
  })
  const prompts: string[] = []

  // Act: the manifest knows an older text of the limits.
  const answer = await answerDeepWikiQuestionWithPrompt(
    async (prompt) => {
      prompts.push(prompt)
      return '{"answer":"Unknown.","citations":[{"id":"S1","line":3}]}'
    },
    root,
    sources.map((source) =>
      source.path === 'src/limits.ts'
        ? { ...source, sha256: '0'.repeat(64) }
        : source,
    ),
    'How many rows?',
    'vscode',
  )

  // Assert
  assert.equal(prompts.length, 1)
  assert.doesNotMatch(prompts[0]!, /71|72/)
  assert.match(
    prompts[0]!,
    /Names whose definition is not in the excerpts: \["ROWS_LIMIT","ROWS_STEP"\]/,
  )
  assert.deepEqual(answer.notSeen, {
    names: ['ROWS_LIMIT', 'ROWS_STEP'],
    withheldNames: [],
    changedPaths: ['src/limits.ts'],
    droppedMarks: 0,
  })
  assert.deepEqual(describeWikiReading(answer.readSources, answer.notSeen), [
    'No definition read for: ROWS_LIMIT, ROWS_STEP.',
  ])
  assert.deepEqual(describeChangedSources(answer.notSeen), [
    'Not read, because it changed after this Wiki was made: src/limits.ts. Update LLM Wiki before you rely on this answer.',
  ])
})

// Bug: each answer about a component listed `useMemo` and `useRef` as names without a definition, because one file of the project hands React on.
test('a name of a package that a file of the project only hands on is not reported as unread, and one the file should declare is', async (context) => {
  // Act
  const { answer } = await ask(
    context,
    {
      'src/utils/react.ts':
        "import * as React from 'react'\nexport { React }\n",
      'src/rows.tsx':
        "import { React } from './utils/react'\nimport { countRows } from './utils/react'\nexport const useRows = (rows) => React.useMemo(() => countRows(rows), [rows])\n",
    },
    'When are the rows counted in src/rows.tsx?',
  )

  // Assert
  assert.deepEqual(answer.notSeen.names, ['countRows'])
})

// Bug: one of two constants of the same name was taken for the one the code uses.
test('a constant that two files declare, and no import tells apart, is reported and not guessed', async (context) => {
  // Arrange: six files come before the two in the order of equal matches, so neither is quoted by itself.
  const others = Object.fromEntries(
    padding(6, 'other').map((_, index) => [
      `a/Other${index}.swift`,
      `let other${index} = ${index}\n`,
    ]),
  )

  // Act
  const { prompts, answer } = await ask(
    context,
    {
      ...others,
      'src/Rows.swift': 'let rows = Array(all.prefix(ROW_COUNT))\n',
      'z/One.swift': 'let ROW_COUNT = 41\n',
      'z/Two.swift': 'let ROW_COUNT = 42\n',
    },
    'What does src/Rows.swift take?',
  )

  // Assert
  assert.deepEqual(answer.notSeen.names, ['ROW_COUNT'])
  assert.doesNotMatch(prompts.at(-1)!, /41|42/)
})

// Bug: a Wiki far behind its code stored thousands of paths with each answer, which pushed the earlier turns out of the conversation.
test('an answer names the first five files that changed since the Wiki was made and counts the others', async (context) => {
  // Arrange: one current file and seven the manifest knows another text of.
  const { root, sources } = await writeWikiSources(
    context,
    Object.fromEntries(
      ['now', 'a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => [
        `src/${name}.ts`,
        `export const ${name} = 1\n`,
      ]),
    ),
  )

  // Act
  const answer = await answerDeepWikiQuestionWithPrompt(
    async () => 'It is one [[S1:1]].',
    root,
    sources.map((source) =>
      source.path === 'src/now.ts'
        ? source
        : { ...source, sha256: '0'.repeat(64) },
    ),
    'What is now?',
    'vscode',
  )

  // Assert
  assert.deepEqual(answer.notSeen.changedPaths.length, 5)
  assert.deepEqual(describeChangedSources(answer.notSeen), [
    'Not read, because it changed after this Wiki was made: src/a.ts, src/b.ts, src/c.ts, src/d.ts, src/e.ts and 2 more. Update LLM Wiki before you rely on this answer.',
  ])
})

/** Asks how many rows one file shows in a repository where seven others come before the file with the definition, so only the file that is asked about is chosen. */
async function askForRows(
  context: TestContext,
  path: string,
  files: Record<string, string>,
): Promise<{ request: string; excerpts: Excerpt[]; unseen: string[] }> {
  const others = Object.fromEntries(
    padding(7, 'other').map((_, index) => [
      `a/other${index}.ts`,
      `export const other${index} = 'rows'\n`,
    ]),
  )
  const { prompts, excerpts, answer } = await ask(
    context,
    { ...others, ...files },
    'How many rows are shown?',
    JSON.stringify({ paths: [path], terms: ['rows'] }),
  )
  assert.equal(excerpts[0]!.path, path)
  return { request: prompts.at(-1)!, excerpts, unseen: answer.notSeen.names }
}

// Bug: an import that was commented out gave the model the value of the old file.
test('a constant comes from the import that runs, not from one in a comment or a text above it', async (context) => {
  // Act
  const { request, excerpts } = await askForRows(context, 'src/table.ts', {
    'src/table.ts':
      "// import { ROWS } from './legacy'\n/* import { ROWS } from './legacy' */\nexport const help = `import { ROWS } from './legacy'`\nimport { ROWS } from './limits'\nexport const table = () => show(ROWS)\n",
    'src/legacy.ts': 'export const ROWS = 91\n',
    'src/limits.ts': 'export const ROWS = 5\n',
  })

  // Assert
  assert.deepEqual(linesOf(excerpts, 'src/limits.ts'), [
    '1: export const ROWS = 5',
  ])
  assert.doesNotMatch(request, /91/)
})

// Bug: a constant whose own file the Wiki does not hold was answered with the value another file gives the same name.
for (const { language, path, use, decoy, value } of [
  {
    language: 'a TypeScript file',
    path: 'src/table.ts',
    use: "import { ROWS } from './limits'\nexport const table = () => show(ROWS)\n",
    decoy: 'src/legacy.ts',
    value: 'export const ROWS = 91\n',
  },
  {
    language: 'a TypeScript file of a workspace',
    path: 'src/table.ts',
    use: "import { ROWS } from '@acme/limits'\nexport const table = () => show(ROWS)\n",
    decoy: 'src/legacy.ts',
    value: 'export const ROWS = 91\n',
  },
  {
    language: 'a TypeScript file, after its owner',
    path: 'src/table.ts',
    use: "import { Limits } from './limits'\nexport const table = () => show(Limits.ROWS)\n",
    decoy: 'src/legacy.ts',
    value: 'export const Limits = {\n  ROWS: 91,\n}\n',
  },
  {
    language: 'a Rust file',
    path: 'src/table.rs',
    use: 'use crate::limits::{\n    ROWS,\n};\npub fn table() -> usize {\n    show(ROWS)\n}\n',
    decoy: 'src/legacy.rs',
    value: 'pub const ROWS: usize = 91;\n',
  },
])
  test(`a constant that ${language} imports from a file the Wiki does not hold is reported as not read, although another file declares the name`, async (context) => {
    // Act
    const { request, unseen } = await askForRows(context, path, {
      [path]: use,
      [decoy]: value,
    })

    // Assert
    assert.ok(unseen.includes('ROWS'))
    assert.match(
      request,
      /Names whose definition is not in the excerpts: \["ROWS"[\],]/,
    )
    assert.doesNotMatch(request, /91/)
  })

// Bug: `Limits.ROWS` was answered with a constant of the same name that stands behind the end of `Limits`.
for (const { language, use, path, limits } of [
  {
    language: 'an object',
    path: 'src/table.ts',
    use: "import { Limits } from './limits'\nexport const table = () => show(Limits.ROWS)\n",
    limits: ['export const Limits = {', '  ROWS: 5,', '}'],
  },
  {
    language: 'a Python class',
    path: 'src/table.py',
    use: 'from src.limits import Limits\nshow(Limits.ROWS)\n',
    limits: ['class Limits:', '    ROWS = 5'],
  },
])
  test(`a constant named after its owner comes from the body of ${language}, not from behind its end, and is reported when the body does not hold it`, async (context) => {
    // Arrange: another constant of the same name follows the owner.
    const extension = path.split('.').at(-1)!
    const limitsPath = `src/limits.${extension}`
    const behind =
      extension === 'py' ? 'ROWS = 91\n' : 'export const ROWS = 91\n'
    const askWith = (
      body: string[],
    ): Promise<{ request: string; excerpts: Excerpt[]; unseen: string[] }> =>
      askForRows(context, path, {
        [path]: use,
        [limitsPath]: [...body, behind].join('\n'),
      })

    // Act
    const held = await askWith(limits)
    const missing = await askWith(
      limits.map((line) => line.replace('ROWS', 'COLUMNS')),
    )

    // Assert
    assert.ok(
      linesOf(held.excerpts, limitsPath).some((line) =>
        /^2: +ROWS(?:: 5,| = 5)$/.test(line),
      ),
    )
    assert.deepEqual(held.unseen, [])
    assert.deepEqual(missing.unseen, ['ROWS'])
    assert.doesNotMatch(held.request + missing.request, /91/)
  })

// Bug: a request made shorter for a small model lost the line that sets a constant, and neither the model nor the page was told.
test('a definition that does not fit into the request of a small model is reported as not read', async (context) => {
  // Arrange
  const files = {
    ...Object.fromEntries(
      padding(7, 'other').map((_, index) => [`a/other${index}.ts`, '\n']),
    ),
    'src/table.ts':
      "import { ROWS } from './limits'\nexport const table = () => show(ROWS)\n",
    'src/limits.ts': 'export const ROWS = 5\n',
  }
  const askWithin = (promptLimitBytes: number): ReturnType<typeof ask> =>
    ask(
      context,
      files,
      'How many rows are shown?',
      '{"paths":["src/table.ts"],"terms":["rows"]}',
      { promptLimitBytes },
    )
  const whole = await askWithin(20_000)
  const wholeBytes = Buffer.byteLength(whole.prompts.at(-1)!)

  // Act: the model takes one byte less.
  const cut = await askWithin(wholeBytes - 1)

  // Assert
  assert.deepEqual(linesOf(whole.excerpts, 'src/limits.ts'), [
    '1: export const ROWS = 5',
  ])
  assert.deepEqual(whole.answer.notSeen.names, [])
  assert.deepEqual(
    cut.excerpts.map(({ path }) => path),
    ['src/table.ts'],
  )
  assert.deepEqual(cut.answer.notSeen.names, ['ROWS'])
  assert.match(
    cut.prompts.at(-1)!,
    /Names whose definition is not in the excerpts: \["ROWS"\]/,
  )
  assert.ok(Buffer.byteLength(cut.prompts.at(-1)!) < wholeBytes)
})

// Bug: a request that fitted to the byte was refused, or lost a definition, because room was kept for naming definitions it held.
test('a request that takes exactly what the model takes is sent whole and names no definition as missing', async (context) => {
  // Arrange
  const askWithin = (promptLimitBytes: number): ReturnType<typeof ask> =>
    ask(
      context,
      { 'src/limits.ts': 'export const ROWS = 5\n' },
      'What is ROWS in src/limits.ts?',
      undefined,
      { promptLimitBytes },
    )
  const whole = await askWithin(20_000)

  // Act
  const exact = await askWithin(Buffer.byteLength(whole.prompts[0]!))

  // Assert
  assert.equal(exact.prompts[0], whole.prompts[0])
  assert.deepEqual(exact.answer.notSeen.names, [])
})

// Bug: a constant whose line was sent was reported as not read when only the comment above it had been left out for room.
test('a constant counts as read when its line is sent without the comment above it', async (context) => {
  // Arrange
  const askWithin = (promptLimitBytes: number): ReturnType<typeof ask> =>
    ask(
      context,
      {
        'src/limits.ts':
          '// Chosen by eye.\nexport const ROWS = 5\nexport const show = () => ROWS\n',
      },
      'What is ROWS in src/limits.ts?',
      undefined,
      { promptLimitBytes },
    )
  const whole = await askWithin(20_000)

  // Act: one byte less, so half of the lines go.
  const cut = await askWithin(Buffer.byteLength(whole.prompts[0]!) - 1)

  // Assert
  assert.ok(
    linesOf(whole.excerpts, 'src/limits.ts').includes('1: // Chosen by eye.'),
  )
  const kept = linesOf(cut.excerpts, 'src/limits.ts')
  assert.ok(kept.includes('2: export const ROWS = 5'))
  assert.ok(!kept.includes('1: // Chosen by eye.'))
  assert.deepEqual(cut.answer.notSeen.names, [])
})

// Bug: the constant of the file an import names was not found when the import listed another name before it and a second imported file declared the name too.
test('a Rust constant comes from the module its grouped import names, although another imported module declares the name', async (context) => {
  // Act
  const { request, excerpts, unseen } = await askForRows(
    context,
    'src/table.rs',
    {
      'src/table.rs':
        'use crate::legacy::OLD;\nuse crate::limits::{COLUMNS, ROWS};\npub fn table() -> usize {\n    show(ROWS, OLD, COLUMNS)\n}\n',
      'src/legacy.rs':
        'pub const ROWS: usize = 91;\npub const OLD: usize = 1;\n',
      'src/limits.rs':
        'pub const COLUMNS: usize = 3;\npub const ROWS: usize = 5;\n',
    },
  )

  // Assert
  assert.ok(
    linesOf(excerpts, 'src/limits.rs').includes(
      '2: pub const ROWS: usize = 5;',
    ),
  )
  assert.deepEqual(unseen, [])
  assert.doesNotMatch(request, /91/)
})

// Bug: a definition came from another declaration of the same name: that of a default import's module, of another imported module, of another function or of the module around a class.
for (const { what, path, files, own, unseen } of [
  {
    what: 'a default import whose module exports a value without a name',
    path: 'src/table.ts',
    files: {
      'src/table.ts':
        "import ROWS from './limits'\nexport const table = () => show(ROWS)\n",
      'src/limits.ts': 'const ROWS = 91\nexport default 5\n',
    },
    own: undefined,
    unseen: ['ROWS'],
  },
  {
    what: 'a default import whose module exports a named constant',
    path: 'src/table.ts',
    files: {
      'src/table.ts':
        "import ROWS from './limits'\nexport const table = () => show(ROWS)\n",
      'src/limits.ts': 'const ROWS = 91\nconst MOST = 5\nexport default MOST\n',
    },
    own: 'const MOST = 5',
    unseen: [],
  },
  {
    what: 'a default import whose module exports what it computes from a constant',
    path: 'src/table.ts',
    files: {
      'src/table.ts':
        "import ROWS from './limits'\nexport const table = () => show(ROWS)\n",
      'src/limits.ts': 'const BASE = 91\nexport default BASE * 2\n',
    },
    own: undefined,
    unseen: ['ROWS'],
  },
  {
    what: 'a default import whose module goes on with the constant on the next line',
    path: 'src/table.ts',
    files: {
      'src/table.ts':
        "import ROWS from './limits'\nexport const table = () => show(ROWS)\n",
      'src/limits.ts': 'const BASE = 91\nexport default BASE\n  * 2\n',
    },
    own: undefined,
    unseen: ['ROWS'],
  },
  {
    what: 'a default import whose module passes on a constant of another module that has the name of its own',
    path: 'src/table.ts',
    files: {
      'src/table.ts':
        "import ROWS from './limits'\nexport const table = () => show(ROWS)\n",
      'src/limits.ts':
        "const COUNT = 91\nexport { COUNT as default } from './other'\n",
      'src/other.ts': 'export const COUNT = 5\n',
    },
    own: undefined,
    unseen: ['ROWS'],
  },
  {
    what: 'a default import whose module names it in its list of exports',
    path: 'src/table.ts',
    files: {
      'src/table.ts':
        "import ROWS from './limits'\nexport const table = () => show(ROWS)\n",
      'src/limits.ts':
        'const ROWS = 91\nconst MOST = 5\nexport { ROWS as OTHER, MOST as default }\n',
    },
    own: 'const MOST = 5',
    unseen: [],
  },
  {
    what: 'a Rust import from a module the Wiki does not hold',
    path: 'src/table.rs',
    files: {
      'src/table.rs':
        'use crate::legacy::OTHER;\nuse crate::limits::ROWS;\npub fn table() {\n    show(ROWS, OTHER)\n}\n',
      'src/legacy.rs':
        'pub const ROWS: usize = 91;\npub const OTHER: usize = 1;\n',
    },
    own: undefined,
    unseen: ['ROWS'],
  },
  {
    what: 'a name that another function above declares for itself',
    path: 'src/table.ts',
    files: {
      'src/table.ts':
        "import { ROWS } from './limits'\nexport const first = () => {\n  const ROWS = 7\n  return show(ROWS, 'rows')\n}\nexport const second = () => {\n  return show(ROWS, 'rows')\n}\n",
      'src/limits.ts': 'export const ROWS = 5\n',
    },
    own: 'export const ROWS = 5',
    unseen: [],
  },
])
  test(`the definition of ${what} is its own or none`, async (context) => {
    // Act
    const found = await askForRows(context, path, files)

    // Assert
    const definitions = found.excerpts.slice(1).flatMap(({ lines }) => lines)
    if (own) assert.ok(definitions.join('\n').includes(own))
    assert.deepEqual(found.unseen, unseen)
    assert.doesNotMatch(found.request, /91/)
  })

// Bug: a function that no longer fitted beside two others was missing without a word, and the answer guessed what it does.
test('a definition that has no room is reported as not read', async (context) => {
  // Arrange: three functions of another file, of which the second alone takes more than all definitions may.
  const names = ['firstRows', 'secondRows', 'thirdRows']
  const bodyOf = (name: string): string =>
    name === 'secondRows'
      ? "  step('what the statement does here')\n".repeat(1_000)
      : '  return read()\n'

  // Act
  const { excerpts, unseen } = await askForRows(context, 'src/table.ts', {
    'src/table.ts': `import { ${names.join(', ')} } from './rows'\nexport const rows = () => [${names.map((name) => `${name}()`).join(', ')}]\n`,
    'src/rows.ts': names
      .map((name) => `export function ${name}() {\n${bodyOf(name)}}\n`)
      .join(''),
  })

  // Assert
  const quoted = linesOf(excerpts, 'src/rows.ts').join('\n')
  assert.match(quoted, /firstRows/)
  assert.match(quoted, /thirdRows/)
  assert.doesNotMatch(quoted, /secondRows/)
  assert.deepEqual(unseen, ['secondRows'])
})

// Bug: the file a function is imported from was not found when its name says it is a secret, because the path of the module was hidden with the line.
test('a function named for a secret is followed to its file, and the line that imports it can be read', async (context) => {
  // Act
  const { request, excerpts } = await askForRows(context, 'src/table.ts', {
    'src/table.ts':
      "import { rowsOfSession } from './session'\nimport { readToken } from './auth'\nexport const table = () => show(rowsOfSession, readToken())\n// rows\n",
    'src/auth.ts': 'export const readToken = () => read()\n',
  })

  // Assert
  assert.deepEqual(linesOf(excerpts, 'src/auth.ts'), [
    '1: export const readToken = () => read()',
  ])
  assert.match(request, /import \{ readToken \} from '\.\/auth'/)
})

// Bug: a long Rust file was read again for its imports once for every other file and every name, which held the editor for more than a second.
test('the imports of a long file are read once, however many files and names a question looks through', () => {
  // Arrange: 5,000 lines that import twelve names no file declares, beside 1,000 other files that hold the names.
  const names = Array.from({ length: 12 }, (_, index) => `ROWS_${index}`)
  const imported = names.map((name) => `use crate::limits::${name};`)
  const table = {
    path: 'src/table.rs',
    lines: [
      ...imported,
      ...names.map((name) => `show(${name});`),
      ...Array.from({ length: 5_000 }, (_, index) => `    step(${index});`),
    ],
    selectedLines: names.map((_, index) => names.length + index),
  }
  const others = Array.from({ length: 1_000 }, (_, index) => ({
    path: `src/other${index}.rs`,
    lines: names.map((name) => `show(${name});`),
    selectedLines: [],
  }))

  // Act: the time of this process alone, so a busy machine changes nothing.
  const before = process.cpuUsage()
  const { unseenNames } = definitionsOfQuotedNames({
    selected: [table],
    candidates: [table, ...others],
    words: { terms: ['rows'], identifiers: [] },
    importsOf: () => [],
  })
  const { user, system } = process.cpuUsage(before)

  // Assert
  assert.deepEqual(unseenNames, names)
  const usedMs = Math.round((user + system) / 1_000)
  // gstack-timing-ok: the bound is the contract and counts this process's own time, not the clock; reading the imports again for every file and name takes 1,400 ms
  assert.ok(usedMs < 700, `the search took ${usedMs} ms`)
})
