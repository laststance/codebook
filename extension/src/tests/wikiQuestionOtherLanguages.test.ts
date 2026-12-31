import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import type * as AnswerDeepWikiQuestionModule from '../utils/answerDeepWikiQuestion'
import { declarationOnLine } from '../utils/declarationOnLine'
import { declaredNamesLineOf } from '../utils/declaredNamesLineOf'
import { excerptLineOf } from '../utils/excerptLineOf'
import { questionIdentifiersOf } from '../utils/questionIdentifiersOf'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

/** One excerpt of the answer request: its source and its numbered lines. */
type Excerpt = { id: string; path: string; lines: string }

/**
 * Writes the files as an indexed repository, asks one question and returns the excerpts the model gets for its answer.
 * @param context - The test, which removes the folder.
 * @param files - File text by repository path.
 * @param question - The reader's question.
 * @returns The excerpts, in order, and how many requests the question sent.
 */
async function excerptsFor(
  context: TestContext,
  files: Record<string, string>,
  question: string,
): Promise<{ excerpts: Excerpt[]; requests: number }> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-lang-')),
  )
  context.after(() => removeTestFolder(root))
  const sources = []
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
    sources.push({
      path,
      sha256: createHash('sha256').update(text).digest('hex'),
    })
  }
  const { answerDeepWikiQuestionWithPrompt } = await loadModule<
    typeof AnswerDeepWikiQuestionModule
  >(resolve(__dirname, '../utils/answerDeepWikiQuestion.js'), { vscode: {} })
  const prompts: string[] = []
  await answerDeepWikiQuestionWithPrompt(
    async (prompt) => {
      prompts.push(prompt)
      throw new Error('stop after the request')
    },
    root,
    sources,
    question,
    'vscode',
  ).catch(() => undefined)
  const marker = 'Source excerpts: '
  const request = prompts.at(-1) ?? ''
  const at = request.indexOf(marker)
  return {
    excerpts: at < 0 ? [] : JSON.parse(request.slice(at + marker.length)),
    requests: prompts.length,
  }
}

/** A shell tool too long to be sent whole: 1,000 lines that mention `stop_all`, then the function itself. */
const TOOL_SCRIPT = [
  '#!/bin/bash',
  ...Array.from({ length: 1_000 }, (_, index) =>
    `# step ${index}: stop_all end`.padEnd(100, '.'),
  ),
  '',
  '# Ends the run and puts the rows back.',
  'stop_all() { # [--keep]',
  '  local keep=$1',
  '  restore_rows "$keep"',
  '}',
  '',
  'start_all() {',
  '  echo start',
  '}',
  '',
].join('\n')

/** Gives the milliseconds that this process itself has worked since a moment, so a busy machine changes nothing. @example ownMilliseconds(process.cpuUsage()) // => 0 */
function ownMilliseconds(before: NodeJS.CpuUsage): number {
  const { user, system } = process.cpuUsage(before)
  return (user + system) / 1_000
}

// Value: protects=a question that names a long script gets the function it asks about, comment and body, without a routing request; fails_when=the 1,000 lines that only mention the name fill the excerpt, or the script is not offered; no_claim=the model's answer
test('a question about a shell function in a named script gets its declaration and body', async (context) => {
  // Act
  const { excerpts, requests } = await excerptsFor(
    context,
    {
      'scripts/tool': TOOL_SCRIPT,
      // More sources than one request may hold, so an unnamed source would cost a routing request first.
      ...Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => [
          `docs/${index}.md`,
          'stop_all ends it.\n',
        ]),
      ),
    },
    'What is `stop_all` in scripts/tool?',
  )

  // Assert
  assert.equal(requests, 1)
  assert.equal(excerpts[0]?.path, 'scripts/tool')
  const lines = excerpts[0]?.lines.split('\n') ?? []
  assert.ok(lines.includes('1003: # Ends the run and puts the rows back.'))
  assert.ok(lines.includes('1004: stop_all() { # [--keep]'))
  assert.ok(lines.includes('1006:   restore_rows "$keep"'))
})

// Value: protects=a question about a Swift type gets its member's own declaration and shows Swift as written; fails_when=Swift is not offered, calls outrank the declaration, or the rewritten line reaches the model; no_claim=two extensions that declare one name
test('a question about a Swift function in a named file gets its declaration as written', async (context) => {
  // Arrange
  const swift = [
    'enum RowView {',
    ...Array.from({ length: 200 }, (_, index) => `  // rowAlpha at ${index}`),
    '',
    '  /// How strong the light is.',
    '  @objc private static func rowAlpha(depth: Double) -> Double {',
    '    return max(0, 1 - depth)',
    '  }',
    '}',
    '',
  ].join('\n')

  // Act
  const { excerpts } = await excerptsFor(
    context,
    { 'views/RowView.swift': swift },
    'How does rowAlpha in views/RowView.swift work?',
  )

  // Assert
  const lines = excerpts[0]?.lines.split('\n') ?? []
  assert.ok(lines.includes('203:   /// How strong the light is.'))
  assert.ok(
    lines.includes(
      '204:   @objc private static func rowAlpha(depth: Double) -> Double {',
    ),
  )
  assert.ok(lines.includes('205:     return max(0, 1 - depth)'))
})

// Value: protects=a TypeScript import still means the module beside it; fails_when=a shell script named like the module (src/util beside src/util.ts) is taken for it, or a script's here-document adds imports; no_claim=imports of other languages
test('a script without an extension never stands in for an imported module', async (context) => {
  // Arrange
  const others = Object.fromEntries(
    Array.from({ length: 8 }, (_, index) => [
      `src/other${index}.ts`,
      `export const work${index} = 'does entry work'\n`,
    ]),
  )

  // Act
  const { excerpts } = await excerptsFor(
    context,
    {
      'src/entry.ts': "import { help } from './util'\nhelp()\n",
      'src/util': '#!/bin/bash\necho helper script\n',
      'src/util.ts': 'export function help() { return 1 }\n',
      ...others,
    },
    'How does src/entry.ts do its work?',
  )

  // Assert
  const paths = excerpts.map((excerpt) => excerpt.path)
  assert.equal(paths[0], 'src/entry.ts')
  assert.ok(paths.includes('src/util.ts'))
  assert.ok(!paths.includes('src/util'))
})

// Value: protects=a source written on one line cannot fill the prompt; fails_when=the whole line is sent; no_claim=the prompt's total size
test('a very long line is cut in the excerpt', async (context) => {
  // Act
  const { excerpts } = await excerptsFor(
    context,
    { 'src/data.ts': `export const data = '${'x'.repeat(50_000)}'\n` },
    'What is src/data.ts?',
  )

  // Assert
  assert.equal(excerpts[0]?.lines.split('\n')[0]?.length, 1_004)
  assert.ok(excerpts[0]?.lines.split('\n')[0]?.endsWith('…'))
})

// Value: protects=a value a question asks for is found where it is set, in the way each language sets one; fails_when=a language's values are not read, a type is taken for the name, or an argument, a comparison or a case of a switch counts as a declaration; no_claim=several values on one line
test('a value is read from the line that declares it, in every language', () => {
  // Arrange
  const rows: [path: string, line: string, name: string | undefined][] = [
    ['a.ts', 'export const MAX_ROWS = 5', 'MAX_ROWS'],
    ['a.ts', 'maxRows = 5', undefined],
    ['a.rs', 'pub static mut MAX_ROWS: usize = 5;', 'MAX_ROWS'],
    ['a.go', 'const MaxRows int = 5', 'MaxRows'],
    ['a.kt', 'private const val MAX_ROWS = 5', 'MAX_ROWS'],
    ['a.swift', '  fileprivate static let maxRows = 5', 'maxRows'],
    ['a.swift', '  case idle, busy', 'idle'],
    ['a.swift', '    case .idle:', undefined],
    ['a.php', '    public const MAX_ROWS = 5;', 'MAX_ROWS'],
    ['a.php', '    final public const int MAX_ROWS = 5;', 'MAX_ROWS'],
    ['a.php', '    const string|int|null DEFAULT_ROW = null;', 'DEFAULT_ROW'],
    ['a.php', '    const \\Shop\\Rows ALL_ROWS = self::A;', 'ALL_ROWS'],
    ['a.ts', 'const rowsOf: Map<string, Row> = new Map()', 'rowsOf'],
    ['a.py', 'größe = 5', 'größe'],
    ['a.ts', 'const 一回分 = 5', '一回分'],
    ['A.java', 'private static final int ZEILEN_GRÖSSE = 5;', 'ZEILEN_GRÖSSE'],
    ['a.py', 'MAX_ROWS: int = 5', 'MAX_ROWS'],
    ['a.py', '    max_rows=5,', undefined],
    ['a.rb', 'MAX_ROWS = 5', 'MAX_ROWS'],
    ['a.rb', 'if rows == 5', undefined],
    ['scripts/tool', 'readonly MAX_ROWS=5', 'MAX_ROWS'],
    ['A.java', 'private static final int MAX_ROWS = 5;', 'MAX_ROWS'],
    ['A.java', 'rows = 5;', undefined],
    ['A.cs', 'public const int MaxRows = 5;', 'MaxRows'],
    ['a.c', '#define MAX_ROWS 5', 'MAX_ROWS'],
    ['a.cpp', 'static const char *names[] = {', 'names'],
    ['a.scala', 'lazy val maxRows = 5', 'maxRows'],
    ['a.ts', '// const MAX_ROWS = 5', undefined],
  ]

  // Act
  const found = rows.map(([path, line]) => declarationOnLine(line, path))

  // Assert
  assert.deepEqual(
    found.map((declared) => declared?.name),
    rows.map(([, , name]) => name),
  )
  assert.ok(found.every((declared) => declared?.isUnit !== true))
})

// Value: protects=a function whose name is written in another script or behind type parameters is found where it is declared; fails_when=a name ends at its first letter outside a to z, or the first type of a line is taken for the name; no_claim=names outside the Basic Multilingual Plane
test('a function is read from the line that declares it, whatever script its name is in', () => {
  // Arrange
  const rows: [path: string, line: string, name: string | undefined][] = [
    ['a.py', 'def größe(tür):', 'größe'],
    ['a.ts', 'export function 減らす(数: number) {', '減らす'],
    ['a.ts', '  async 減らす(数: number): Promise<void> {', '減らす'],
    ['A.java', '  public int größe(int tür) {', 'größe'],
    ['A.cs', '  Map<Key> Load<T, U<V>>(T key) {', 'Load'],
    ['a.go', 'func (s *Server) Öffne(w Writer) {', 'Öffne'],
    ['a.ts', '  減らす(数)', undefined],
  ]

  // Act
  const found = rows.map(([path, line]) => declarationOnLine(line, path))

  // Assert
  assert.deepEqual(
    found.map((declared) => declared?.name),
    rows.map(([, , name]) => name),
  )
})

// Value: protects=the routing request offers the functions of a shell script, so a question in other words can be routed to one; fails_when=the names line reads the script as JavaScript; no_claim=which name the model picks
test('the names a shell script declares are offered for routing', () => {
  // Arrange
  const lines = [
    '#!/bin/bash',
    ...Array.from({ length: 100 }, () => 'echo step'),
    'stop_all() {',
    '}',
    'term_dir() { echo "$TOOL_HOME"; }',
    'function hold_lock',
    '{',
    '}',
  ]

  // Act
  const line = declaredNamesLineOf([{ path: 'scripts/tool', lines }])

  // Assert
  assert.equal(
    line,
    'Declared names: {"scripts/tool":["stop_all","term_dir","hold_lock"]}',
  )
})

// Value: protects=only names that look like code steer the excerpt of a named file; fails_when=plain words or the words of the file's own path count, a member name loses its last part, or an acronym name is missed; no_claim=whether the source declares them
test('a question names its identifiers by backticks, members, underscores and capitals, never by its file', () => {
  // Arrange
  const cases: [string, string[], string[]][] = [
    ['What is stop_all in scripts/tool?', ['scripts/tool'], ['stop_all']],
    ['How does `tick` move RowView, and when?', [], ['tick', 'rowview']],
    ['How does src/useCart.ts save the total?', ['src/useCart.ts'], []],
    [
      'What does `RowViews.pin()` do in views/RowView.swift?',
      ['views/RowView.swift'],
      ['rowviews.pin', 'pin'],
    ],
    ['How does RGBAColor work?', [], ['rgbacolor']],
    ['scripts/toolのstop_allは何をする？', ['scripts/tool'], ['stop_all']],
    ['How does saving work?', [], []],
    ['What does `größe` do, and what `減らす()`?', [], ['größe', '減らす']],
    ['maxGrößeは何をする？', [], ['maxgröße']],
    ['在庫を減らすのはどこ？', [], []],
    // The name of a script inside an identifier is a part of the identifier.
    ['What does build_project in ./build do?', ['build'], ['build_project']],
    ['What does `tool_build` do in `build`?', ['build'], ['tool_build']],
  ]

  // Act
  const found = cases.map(([question, paths]) =>
    questionIdentifiersOf(question, paths),
  )

  // Assert
  assert.deepEqual(
    found,
    cases.map(([, , identifiers]) => identifiers),
  )
})

// Value: protects=a one-line shell function reaches the model; fails_when=only a function whose brace ends the line is a declaration; no_claim=the model's answer
test('a question about a one-line shell function gets its line', async (context) => {
  // Arrange
  const script = TOOL_SCRIPT.replace(
    'start_all() {',
    'term_dir() { echo "$TOOL_HOME/term"; }\nstart_all() {',
  ).replaceAll('stop_all end', 'term_dir end')

  // Act
  const { excerpts } = await excerptsFor(
    context,
    { 'scripts/tool': script },
    'What does term_dir in scripts/tool do?',
  )

  // Assert
  assert.match(
    excerpts[0]?.lines ?? '',
    /^\d+: term_dir\(\) \{ echo "\$TOOL_HOME\/term"; \}$/m,
  )
})

// Value: protects=the words of a question find Swift as it is written; fails_when=they are matched on the rewritten line, where extension reads class and private is gone; no_claim=which of several extensions is meant
test('a question word that is a Swift keyword finds the line that holds it', async (context) => {
  // Arrange
  const swift = [
    'final class Detail {',
    ...Array.from({ length: 200 }, (_, index) => `  let value${index} = 0`),
    '}',
    '',
    'extension Panel {',
    '}',
    '',
  ].join('\n')

  // Act
  const { excerpts } = await excerptsFor(
    context,
    { 'views/Detail.swift': swift },
    'What does the extension in views/Detail.swift add?',
  )

  // Assert
  assert.ok(excerpts[0]?.lines.includes('204: extension Panel {'))
})

// Value: protects=a repository's root script named like a word leaves the routing step on; fails_when=`build` in a sentence counts as naming the script; no_claim=what the router answers
test('a word that is also the name of a root script does not name it, and the same word written as code does', async (context) => {
  // Arrange
  const files = {
    build: '#!/bin/bash\necho build\n',
    ...Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [
        `src/module${index}.ts`,
        `export const module${index} = 'build'\n`,
      ]),
    ),
  }

  // Act
  const word = await excerptsFor(
    context,
    files,
    'build はモジュールをどう解決しますか？',
  )
  const code = await excerptsFor(context, files, 'What does `build` do?')

  // Assert
  assert.deepEqual(word.excerpts, [])
  assert.equal(code.excerpts[0]?.path, 'build')
})

// Value: protects=the part of a long paragraph that answers is what the model sees; fails_when=the cut keeps the line's start alone; no_claim=questions whose words stand far apart
test('a long line is cut around the words of the question', () => {
  // Arrange
  const line = `${'Over the years. '.repeat(100)}A Draft over 1 MB is not written.${' More text.'.repeat(200)}`

  // Act
  const shown = excerptLineOf(line, ['draft', 'over', 'mb'])

  // Assert
  assert.ok(shown.includes('A Draft over 1 MB is not written.'))
  assert.equal(shown.length, 1_002)
  assert.equal(excerptLineOf('a short line', ['short']), 'a short line')
})

// Value: protects=a long line with Turkish text shows the model the code the question names; fails_when=the place found in the lower-case line, where each `İ` takes two characters, is used in the line itself, so only the comment behind the code is shown; no_claim=other languages' lower case, which keeps the length
test('a long line with İ before the words of the question is cut around those words', () => {
  // Arrange
  const line = `label('${'İ'.repeat(1_000)}'); target() // ${'later '.repeat(500)}`

  // Act
  const shown = excerptLineOf(line, ['target'])

  // Assert
  assert.ok(shown.includes("İİ'); target() // later"))
  assert.equal(shown.length, 1_002)
})

// Value: protects=the evidence for which the model's routing chose a long line stays in the prompt; fails_when=the cut follows the question's words alone, which the line repeats far away from the named identifier; no_claim=lines with two far identifiers
test('a long line chosen for an identifier is cut around the identifier, not around the words of the question', () => {
  // Arrange
  const line = `${'keep the note and save the note. '.repeat(60)}persistDraft(${'x, '.repeat(400)})`

  // Act
  const shown = excerptLineOf(line, ['save', 'note', 'keep'], ['persistdraft'])

  const short = excerptLineOf(
    `targetId and presets ${'filler '.repeat(300)}get(draft)`,
    ['draft'],
    ['get', 'set'],
  )

  // Assert
  assert.ok(shown.includes('persistDraft('))
  // `get` inside `targetId` is another name.
  assert.ok(short.endsWith('get(draft)'))
})

// Value: protects=a question whose best sources are documents with long lines is answered in Cursor too, whose agent takes 131,072 bytes; fails_when=the excerpts of large files pass the limit and the whole question fails (/gstack-ship pass 1 of Cycle 0192); no_claim=the other models' limits
test('the excerpts of several long Japanese documents fit the prompt', async (context) => {
  // Arrange
  const document = Array.from(
    { length: 300 },
    (_, index) =>
      `${index} 下書きの保存。${'保存した下書きを次の画面で開く。'.repeat(36)}`,
  ).join('\n')

  // Act
  const { excerpts } = await excerptsFor(
    context,
    { 'docs/a.md': document, 'docs/b.md': document, 'docs/c.md': document },
    '下書きの保存 docs/a.md docs/b.md docs/c.md',
  )

  // Assert
  assert.deepEqual(excerpts.map(({ path }) => path).sort(), [
    'docs/a.md',
    'docs/b.md',
    'docs/c.md',
  ])
  assert.ok(Buffer.byteLength(JSON.stringify(excerpts)) <= 114_688)
})

// Value: protects=a question with hundreds of words over long lines does not hold the editor; fails_when=every place of every word is weighed against every word (25 s for a pasted dump before the bound); no_claim=the time of ordinary questions
test('cutting long lines for a question of 600 words stays quick', () => {
  // Arrange
  const words = Array.from({ length: 600 }, (_, index) => `w${index}`)
  const line = words.join(' ').repeat(300)
  const before = process.cpuUsage()

  // Act
  for (let count = 0; count < 20; count += 1) excerptLineOf(line, words)

  // Assert
  // gstack-timing-ok: weighing every word against every place takes 25 s; this counts the process's own time, not the clock
  assert.ok(ownMilliseconds(before) < 3_000)
})

// Value: protects=a file of long words, such as an encoded one with a code file's name, does not stop the editor for many seconds at a question; fails_when=a pattern begins anew at each letter of a word (20,000 such lines took 18 s); no_claim=the time of ordinary files
test('20,000 lines of one long word each are read at once', () => {
  // Arrange
  const word = 'a'.repeat(985)
  const lines = [`${word}.(`, `${word}(`, `x ${word} =(`, `${word}<(`]
  const before = process.cpuUsage()

  // Act
  for (const path of ['a.ts', 'A.java', 'scripts/tool', 'a.php'])
    for (const line of lines)
      for (let count = 0; count < 1_250; count += 1)
        declarationOnLine(line, path)

  // Assert
  // gstack-timing-ok: a reading that is not linear takes minutes, this one far under a second
  assert.ok(ownMilliseconds(before) < 10_000)
})

// Value: protects=one hostile or damaged line of a shell file cannot freeze the editor for every question; fails_when=the time grows with the square of the spaces (12 s for 152 KB in the first version); no_claim=the time of ordinary files
test('a shell line with hundreds of thousands of spaces is read at once', () => {
  // Arrange
  const spaces = ' '.repeat(400_000)
  const lines = [
    '#!/bin/bash',
    `function a${spaces}x`,
    `a(${spaces}x`,
    `a()${spaces}x`,
    `${spaces}x`,
    `case${spaces}x`,
    // A line end that `.` does not match, behind a long name.
    `function ${'a'.repeat(400_000)}\rx`,
    `function ${'a'.repeat(400_000)}\u2028x`,
  ]
  const before = process.cpuUsage()

  // Act
  for (const path of ['scripts/build.sh', 'src/Build.swift', 'src/Build.java'])
    for (const line of lines) declarationOnLine(line, path)

  // Assert
  // gstack-timing-ok: a reading that is not linear takes 12 s; this counts the process's own time, not the clock
  assert.ok(ownMilliseconds(before) < 1_000)
})
