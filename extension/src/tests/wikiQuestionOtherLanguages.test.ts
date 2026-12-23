import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import type * as AnswerDeepWikiQuestionModule from '../utils/answerDeepWikiQuestion'
import { declarationViewOf } from '../utils/declarationView'
import { declaredNamesOf } from '../utils/declaredNamesOf'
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
    { 'scripts/dw': DW_SCRIPT, 'README.md': 'cmd_end ends it.\n' },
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
  ]
  const shell = [
    '#!/bin/bash',
    'cmd_end() { # ends it',
    'function gui_lock {',
    'inner() (',
    ')',
    '  # why',
    'local list=(a b)',
  ]

  // Act / Assert
  assert.deepEqual(declarationViewOf(swift, 'hud/Bar.swift'), [
    'class Bar: NSView {',
    '  var cellClass: AnyClass? {',
    '  function tick(now: Double) {',
    '  class Host {',
    'class HUD {',
    '  let functional = make()',
  ])
  assert.deepEqual(declarationViewOf(shell, 'scripts/dw'), [
    '#!/bin/bash',
    'function cmd_end() {',
    'function gui_lock() {',
    'function inner() {',
    '}',
    '  // why',
    'local list=(a b)',
  ])
  assert.deepEqual(
    declaredNamesOf(declarationViewOf(shell, 'scripts/dw'), 'scripts/dw'),
    ['cmd_end', 'gui_lock', 'inner'],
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

// Value: protects=only names that look like code steer the excerpt of a named file; fails_when=plain words or parts of the file's path count, or a backticked plain name does not; no_claim=whether the source declares them
test('a question names its identifiers by backticks, underscores and inner capitals', () => {
  // Act / Assert
  assert.deepEqual(questionIdentifiersOf('What is cmd_end in scripts/dw?'), [
    'cmd_end',
  ])
  assert.deepEqual(
    questionIdentifiersOf('How does `tick` move BorderGlow, and when?'),
    ['tick', 'borderglow'],
  )
  assert.deepEqual(questionIdentifiersOf('How does saving work?'), [])
})
