import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import type * as AnswerDeepWikiQuestionModule from '../utils/answerDeepWikiQuestion'
import { declarationViewOf } from '../utils/declarationView'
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

/** A long shell tool: 400 lines that mention `cmd_end`, then the function itself. */
const DW_SCRIPT = [
  '#!/bin/bash',
  ...Array.from({ length: 400 }, (_, index) => `# step ${index}: cmd_end end`),
  '',
  '# Ends the walkthrough and puts the windows back.',
  'cmd_end() { # [--keep]',
  '  local keep=$1',
  '  restore_windows "$keep"',
  '}',
  '',
  'cmd_start() {',
  '  echo start',
  '}',
  '',
].join('\n')

// Value: protects=a question that names a long script gets the function it asks about, comment and body, without a routing request; fails_when=the 400 lines that only mention the name fill the excerpt, or the script is not offered; no_claim=the model's answer
test('a question about a shell function in a named script gets its declaration and body', async (context) => {
  // Act
  const { excerpts, requests } = await excerptsFor(
    context,
    {
      'scripts/dw': DW_SCRIPT,
      // More sources than one request may hold, so an unnamed source would cost a routing request first.
      ...Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => [
          `docs/${index}.md`,
          'cmd_end ends it.\n',
        ]),
      ),
    },
    'What is `cmd_end` in scripts/dw?',
  )

  // Assert
  assert.equal(requests, 1)
  assert.equal(excerpts[0]?.path, 'scripts/dw')
  const lines = excerpts[0]?.lines.split('\n') ?? []
  assert.ok(
    lines.includes('403: # Ends the walkthrough and puts the windows back.'),
  )
  assert.ok(lines.includes('404: cmd_end() { # [--keep]'))
  assert.ok(lines.includes('406:   restore_windows "$keep"'))
})

// Value: protects=a question about a Swift type gets its member's own declaration and shows Swift as written; fails_when=Swift is not offered, calls outrank the declaration, or the rewritten line reaches the model; no_claim=two extensions that declare one name
test('a question about a Swift function in a named file gets its declaration as written', async (context) => {
  // Arrange
  const swift = [
    'enum BorderGlow {',
    ...Array.from({ length: 200 }, (_, index) => `  // glowAlpha at ${index}`),
    '',
    '  /// How strong the light is.',
    '  @objc private static func glowAlpha(depth: Double) -> Double {',
    '    return max(0, 1 - depth)',
    '  }',
    '}',
    '',
  ].join('\n')

  // Act
  const { excerpts } = await excerptsFor(
    context,
    { 'hud/BorderGlow.swift': swift },
    'How does glowAlpha in hud/BorderGlow.swift work?',
  )

  // Assert
  const lines = excerpts[0]?.lines.split('\n') ?? []
  assert.ok(lines.includes('203:   /// How strong the light is.'))
  assert.ok(
    lines.includes(
      '204:   @objc private static func glowAlpha(depth: Double) -> Double {',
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

// Value: protects=the declaration rules find Swift and shell declarations while every line keeps its number and indentation; fails_when=a modifier, attribute, `function` form, subshell body or comment sign is not read; no_claim=strings and here-documents that hold declarations
test('Swift and shell lines read like the declarations the shared rules know', () => {
  // Arrange
  const swift = [
    '@MainActor final class Bar: NSView {',
    '  override class var cellClass: AnyClass? {',
    '  fileprivate mutating func tick(now: Double) {',
    '  protocol Host {',
    'extension HUD {',
    '  let functional = make()',
    '  case failed(Error)',
    '  case idle, busy',
    '    case .idle:',
    '    case let value:',
  ]
  const shell = [
    '#!/bin/bash',
    'cmd_end() { # ends it',
    'function gui_lock {',
    'inner() (',
    ')',
    '  # why',
    'local list=(a b)',
    'term_dir() { echo "$DW_HOME/term"; }',
    'later()',
    'readonly LIMIT_MS=500',
    'run | grep x',
  ]

  // Act / Assert
  assert.deepEqual(declarationViewOf(swift, 'hud/Bar.swift'), [
    'class Bar: NSView {',
    '  var cellClass: AnyClass? {',
    '  function tick(now: Double) {',
    '  class Host {',
    'class HUD {',
    '  let functional = make()',
    '  const failed(Error)',
    '  const idle, busy',
    '    case .idle:',
    '    case let value:',
  ])
  assert.deepEqual(declarationViewOf(shell, 'scripts/dw'), [
    '#!/bin/bash',
    'function cmd_end() {',
    'function gui_lock() {',
    'function inner() {',
    '}',
    '  // why',
    'local list=(a b)',
    'function term_dir() { echo "$DW_HOME/term"; }',
    'function later()',
    'const LIMIT_MS=500',
    'run | grep x',
  ])
})

// Value: protects=the routing request offers the functions of a long shell script, so a question in other words can be routed to one; fails_when=the names line reads the script as JavaScript; no_claim=which name the model picks
test('the names a long shell script declares are offered for routing', () => {
  // Arrange
  const lines = [
    '#!/bin/bash',
    ...Array.from({ length: 100 }, () => 'echo step'),
    'cmd_end() {',
    '}',
    'term_dir() { echo "$DW_HOME"; }',
    'function gui_lock',
    '{',
    '}',
  ]

  // Act
  const line = declaredNamesLineOf([{ path: 'scripts/dw', lines }])

  // Assert
  assert.equal(
    line,
    'Declared in long sources: {"scripts/dw":["cmd_end","term_dir","gui_lock"]}',
  )
})

// Value: protects=TypeScript, JavaScript, Rust and Node scripts keep the rules they had; fails_when=a method or field named func, extension or actor, a private #field or a Rust attribute is rewritten; no_claim=none beyond protects
test('sources of other languages are read unchanged', () => {
  // Arrange
  const lines = [
    '#!/usr/bin/env node',
    '  func(a) {',
    '  extension = 1',
    '  actor: string',
    '  #count = 0',
    '#[test]',
  ]

  // Act / Assert
  for (const path of ['src/a.ts', 'src/a.rs', 'scripts/tool', undefined])
    assert.equal(declarationViewOf(lines, path), lines)
})

// Value: protects=only names that look like code steer the excerpt of a named file; fails_when=plain words or the words of the file's own path count, a member name loses its last part, or an acronym name is missed; no_claim=whether the source declares them
test('a question names its identifiers by backticks, members, underscores and capitals, never by its file', () => {
  // Arrange
  const cases: [string, string[], string[]][] = [
    ['What is cmd_end in scripts/dw?', ['scripts/dw'], ['cmd_end']],
    ['How does `tick` move BorderGlow, and when?', [], ['tick', 'borderglow']],
    ['How does src/useCart.ts save the total?', ['src/useCart.ts'], []],
    [
      'What does `CodePreviews.pin()` do in hud/CodePreview.swift?',
      ['hud/CodePreview.swift'],
      ['codepreviews.pin', 'pin'],
    ],
    ['How does RGBAColor work?', [], ['rgbacolor']],
    ['scripts/dwのcmd_endは何をする？', ['scripts/dw'], ['cmd_end']],
    ['How does saving work?', [], []],
    // The name of a script inside an identifier is a part of the identifier.
    ['What does build_project in ./build do?', ['build'], ['build_project']],
    ['What does `dw_build` do in `build`?', ['build'], ['dw_build']],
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

// Value: protects=a one-line shell function reaches the model (desktop-walkthrough's scripts/dw has 38); fails_when=only a function whose brace ends the line is a declaration; no_claim=the model's answer
test('a question about a one-line shell function gets its line', async (context) => {
  // Arrange
  const script = DW_SCRIPT.replace(
    'cmd_start() {',
    'term_dir() { echo "$DW_HOME/term"; }\ncmd_start() {',
  ).replaceAll('cmd_end end', 'term_dir end')

  // Act
  const { excerpts } = await excerptsFor(
    context,
    { 'scripts/dw': script },
    'What does term_dir in scripts/dw do?',
  )

  // Assert
  assert.match(
    excerpts[0]?.lines ?? '',
    /^\d+: term_dir\(\) \{ echo "\$DW_HOME\/term"; \}$/m,
  )
})

// Value: protects=the words of a question find Swift as it is written; fails_when=they are matched on the rewritten line, where extension reads class and private is gone; no_claim=which of several extensions is meant
test('a question word that is a Swift keyword finds the line that holds it', async (context) => {
  // Arrange
  const swift = [
    'final class Explainer {',
    ...Array.from({ length: 200 }, (_, index) => `  let value${index} = 0`),
    '}',
    '',
    'extension HUD {',
    '}',
    '',
  ].join('\n')

  // Act
  const { excerpts } = await excerptsFor(
    context,
    { 'hud/Explainer.swift': swift },
    'What does the extension in hud/Explainer.swift add?',
  )

  // Assert
  assert.ok(excerpts[0]?.lines.includes('204: extension HUD {'))
})

// Value: protects=TypeScript excerpts stay as they were when a question only names its file; fails_when=useCart from src/useCart.ts counts as an identifier and its long function takes the lines that answer; no_claim=questions that name an identifier themselves
test('the name of a TypeScript file in a question does not crowd out the lines that answer it', async (context) => {
  // Arrange
  const source = [
    'export function useCart() {',
    ...Array.from({ length: 150 }, (_, index) => `  step(${index})`),
    '}',
    '',
    'function persist() {',
    ...Array.from({ length: 68 }, (_, index) => `  save(total, ${index})`),
    '}',
    '',
  ].join('\n')

  // Act
  const { excerpts } = await excerptsFor(
    context,
    { 'src/useCart.ts': source },
    'How does src/useCart.ts save the total?',
  )

  // Assert
  const answering = (excerpts[0]?.lines.split('\n') ?? []).filter((line) =>
    line.includes('save(total,'),
  )
  assert.equal(answering.length, 68)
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
  const started = performance.now()

  // Act
  for (let count = 0; count < 20; count += 1) excerptLineOf(line, words)

  // Assert
  assert.ok(performance.now() - started < 3_000)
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
  const started = performance.now()

  // Act
  declarationViewOf(lines, 'scripts/build.sh')
  declarationViewOf(lines, 'hud/Build.swift')

  // Assert
  assert.ok(performance.now() - started < 1_000)
})
