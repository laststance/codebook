import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'

import {
  COMPONENT_SOURCE_EXTENSIONS,
  componentScriptLines,
  componentScriptTextsByLine,
  extractComponentScriptBlocks,
  isComponentSourcePath,
} from '../utils/componentScriptLines'

// Value: protects=Svelte dual-script components (`<script module>` + `<script lang="ts">`) keeping exact 1-based physical line numbers across both script blocks while skipping markup and `<style>`; fails_when=blocks are concatenated so the second `<script>` shifts its line numbers, or `<style>`/`<div>` text leaks into extracted script lines; why_new=Cycle 0183 Part 2 (Codex plan review item 9 positive second-script offset control); seam=none; no_claim=Svelte compiler semantics
test('extracts Svelte module and instance script blocks with exact 1-based physical line numbers', () => {
  // Arrange
  const lines = [
    '<!-- line 1: leading comment -->',
    '<script module lang="ts">',
    '  export function formatTotal(cents: number): string {',
    '    return `$${(cents / 100).toFixed(2)}`',
    '  }',
    '</script>',
    '',
    '<script lang="ts" generics="T extends Record<string, any>">',
    '  export function submitOrder(items: T[]) {',
    '    return formatTotal(items.length * 100)',
    '  }',
    '</script>',
    '',
    '<section>',
    '  <p>function fakeInMarkup() { return 0 }</p>',
    '</section>',
    '<style>',
    '  /* <script>function fakeInStyle() {}</script> */',
    '  section { color: blue; }',
    '</style>',
  ]

  // Act
  const blocks = extractComponentScriptBlocks(
    lines,
    'src/components/Order.svelte',
  )
  const scriptLines = componentScriptLines(lines, 'src/components/Order.svelte')

  // Assert
  assert.deepEqual(COMPONENT_SOURCE_EXTENSIONS, ['.svelte', '.vue', '.astro'])
  assert.equal(isComponentSourcePath('src/components/Order.svelte'), true)
  assert.equal(isComponentSourcePath('src/components/ORDER.SVELTE'), true)
  assert.equal(isComponentSourcePath('src/utils/format.ts'), false)
  assert.deepEqual(blocks, [
    {
      kind: 'script',
      startLine: 2,
      endLine: 4,
      lines: [
        '  export function formatTotal(cents: number): string {',
        '    return `$${(cents / 100).toFixed(2)}`',
        '  }',
      ],
    },
    {
      kind: 'script',
      startLine: 8,
      endLine: 10,
      lines: [
        '  export function submitOrder(items: T[]) {',
        '    return formatTotal(items.length * 100)',
        '  }',
      ],
    },
  ])
  assert.deepEqual(
    scriptLines.map((entry) => [entry.line, entry.text.trim()]),
    [
      [3, 'export function formatTotal(cents: number): string {'],
      [4, 'return `$${(cents / 100).toFixed(2)}`'],
      [5, '}'],
      [9, 'export function submitOrder(items: T[]) {'],
      [10, 'return formatTotal(items.length * 100)'],
      [11, '}'],
    ],
  )
})

// Value: protects=Astro components with leading `--- ... ---` frontmatter (even with UTF-8 BOM, leading blank lines, and `---` inside strings/templates/comments) plus client `<script>` blocks preserving exact 1-based physical line numbers; fails_when=a `---` inside a template literal or comment ends frontmatter early, or client `<script>` lines lose their physical line offset; why_new=Cycle 0183 Part 2 (Codex plan review item 9); seam=none; no_claim=Astro compiler template expressions
test('extracts Astro frontmatter and client script blocks with exact physical lines and ignores inner --- delimiters', () => {
  // Arrange
  const lines = [
    '\uFEFF',
    '---',
    "import { loadDocs } from '../lib/docs'",
    'const divider = `',
    '---',
    '`',
    '/*',
    '---',
    '*/',
    'export async function fetchPage(slug: string) {',
    '  return loadDocs(slug) + divider',
    '}',
    '---',
    '<article>',
    '  <pre>function fakeInAstroMarkup() {}</pre>',
    '</article>',
    '<script is:inline>',
    '  export function hydratePage() {',
    '    return true',
    '  }',
    '</script>',
  ]

  // Act
  const blocks = extractComponentScriptBlocks(
    lines,
    'apps/content/src/pages/guide.astro',
  )
  const scriptLines = componentScriptLines(
    lines,
    'apps/content/src/pages/guide.astro',
  )

  // Assert
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0]!.kind, 'frontmatter')
  assert.equal(blocks[0]!.startLine, 2)
  assert.equal(blocks[0]!.endLine, 11)
  assert.equal(blocks[1]!.kind, 'script')
  assert.equal(blocks[1]!.startLine, 17)
  assert.equal(blocks[1]!.endLine, 19)
  assert.deepEqual(
    scriptLines.find((entry) => entry.text.includes('fetchPage')),
    {
      line: 10,
      index: 9,
      text: 'export async function fetchPage(slug: string) {',
    },
  )
  assert.deepEqual(
    scriptLines.find((entry) => entry.text.includes('hydratePage')),
    {
      line: 18,
      index: 17,
      text: '  export function hydratePage() {',
    },
  )
  assert.equal(
    scriptLines.some((entry) => entry.text.includes('fakeInAstroMarkup')),
    false,
  )
})

// Value: protects=negative template-only control and Vue nested `<template v-if>` isolation: markup containing `function fakeInTemplate() {}`, braces, or literal `<script>` tags inside `<template>` never yields executable script lines; fails_when=template text or nested `<template>` blocks leak into extracted script blocks; why_new=Cycle 0183 Part 2 (Codex plan review item 9 negative template-only control); seam=none; no_claim=Vue compiler directives
test('ignores template-only Vue markup, nested templates, HTML comments, and non-JS data scripts', () => {
  // Arrange
  const templateOnly = [
    '<template>',
    '  <template v-if="ready">',
    '    <pre>function fakeInTemplate() { return { ok: true } }</pre>',
    '    <script>function fakeNestedScript() {}</script>',
    '  </template>',
    '</template>',
    '<!-- <script>function fakeCommentedScript() {}</script> -->',
    '<script type="application/ld+json">',
    '{"function": "fakeJsonLd"}',
    '</script>',
    '<script src="./external.js" />',
    '<style>',
    '  .card { border: 1px solid #ccc; }',
    '</style>',
  ]

  // Act
  const blocks = extractComponentScriptBlocks(templateOnly, 'src/Empty.vue')
  const scriptLines = componentScriptLines(templateOnly, 'src/Empty.vue')

  // Assert
  assert.deepEqual(blocks, [])
  assert.deepEqual(scriptLines, [])
})

// Value: protects=JS strings, nested template literals, regex literals (including `` /`/ ``), and comments containing `</script>` inside `<script>` blocks, plus unclosed tags and same-line dual `<script>` elements; fails_when=`</script>` inside a literal or comment ends the script block early, or an unclosed `<script>` / frontmatter crashes or drops code; why_new=Cycle 0183 Part 2; seam=none; no_claim=full JS AST parsing
test('handles </script> inside strings, backticks, regexes, and comments, plus unclosed tags and inline scripts', () => {
  // Arrange
  const svelteWithLiterals = [
    '<button on:click={() => a < b && c > d}>{x<y}</button>',
    '<script lang="ts">',
    '  const closing = "</script>"',
    '  const regexBacktick = /`/',
    '  const nested = `before ${`inner </script>`} after </script>`',
    '  // </script>',
    '  /* </script> */',
    '  export function surviveLiterals() {',
    '    return closing + nested + String(regexBacktick)',
    '  }',
    '</script>',
  ]
  const unclosedScript = [
    '<div>hello</div>',
    '<script lang="ts">',
    '  export function unclosedTail() {',
    '    return 42',
    '  }',
  ]
  const unclosedAstro = ['---', 'export function unclosedFrontmatter() {}']
  const inlineDual = [
    '<script>export function firstInline() {}</script><script>export function secondInline() {}</script>',
  ]

  // Act
  const literalLines = componentScriptLines(
    svelteWithLiterals,
    'src/Safe.svelte',
  )
  const unclosedScriptLines = componentScriptLines(
    unclosedScript,
    'src/Unclosed.svelte',
  )
  const unclosedAstroLines = componentScriptLines(
    unclosedAstro,
    'src/Unclosed.astro',
  )
  const inlineBlocks = extractComponentScriptBlocks(
    inlineDual,
    'src/Inline.svelte',
  )
  const inlineMap = componentScriptTextsByLine(inlineBlocks)

  // Assert
  assert.deepEqual(
    literalLines.find((entry) => entry.text.includes('surviveLiterals')),
    {
      line: 8,
      index: 7,
      text: '  export function surviveLiterals() {',
    },
  )
  assert.deepEqual(
    unclosedScriptLines.map((entry) => [entry.line, entry.text.trim()]),
    [
      [3, 'export function unclosedTail() {'],
      [4, 'return 42'],
      [5, '}'],
    ],
  )
  assert.deepEqual(unclosedAstroLines, [
    { line: 2, index: 1, text: 'export function unclosedFrontmatter() {}' },
  ])
  assert.deepEqual(inlineMap.get(0), [
    'export function firstInline() {}',
    'export function secondInline() {}',
  ])
})

// Value: protects=linear-time scanning against ReDoS or quadratic backtracking on pathological repeated unclosed tags and attribute fragments; fails_when=scanning 40,000 malformed `<a ` fragments stalls for seconds or fails to extract a following `<script>` block; why_new=Cycle 0183 Part 2; seam=none; no_claim=exact wall-clock timing across machines
test('scans pathological malformed SFC markup in linear time without backtracking', () => {
  // Arrange
  const repeatedMalformed = [
    '<a '.repeat(40_000),
    '<script lang="ts">',
    'export function afterNoise() { return 1 }',
    '</script>',
  ]
  const unclosedQuote = ['<div title="unclosed '.repeat(1) + 'x'.repeat(20_000)]

  // Act
  const startedAt = performance.now()
  const blocks = extractComponentScriptBlocks(
    repeatedMalformed,
    'src/Pathological.svelte',
  )
  const unclosedBlocks = extractComponentScriptBlocks(
    unclosedQuote,
    'src/UnclosedQuote.svelte',
  )
  const elapsedMs = performance.now() - startedAt

  // Assert
  assert.deepEqual(blocks, [
    {
      kind: 'script',
      startLine: 2,
      endLine: 2,
      lines: ['export function afterNoise() { return 1 }'],
    },
  ])
  assert.deepEqual(unclosedBlocks, [])
  // gstack-timing-ok: separates linear O(n) scanning (under 50 ms) from quadratic/ReDoS backtracking (many seconds).
  assert.ok(
    elapsedMs < 2_000,
    `expected linear scan under 2000 ms, took ${elapsedMs.toFixed(1)} ms`,
  )
})

// Value: protects=non-component `.ts`/`.rs` files passing through componentScriptLines unchanged with exact 1-based physical lines; fails_when=non-component paths are stripped or shifted; why_new=Cycle 0183 Part 2; seam=none; no_claim=component extensions
test('returns all physical lines unchanged for non-component files', () => {
  // Arrange
  const lines = [
    'export function add(a: number, b: number) {',
    '  return a + b',
    '}',
  ]

  // Act
  const scriptLines = componentScriptLines(lines, 'src/math.ts')

  // Assert
  assert.deepEqual(scriptLines, [
    { line: 1, index: 0, text: 'export function add(a: number, b: number) {' },
    { line: 2, index: 1, text: '  return a + b' },
    { line: 3, index: 2, text: '}' },
  ])
})
