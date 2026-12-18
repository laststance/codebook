import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  codeUnitOfLine,
  enclosingLongDeclarationOf,
  longDeclarationHeadOfLine,
} from '../utils/codeUnitOfLine'

// Value: protects=negative template-only control for SFC code units: `function fakeInTemplate() { ... }` and braces in `<template>` or `<style>` return undefined for `codeUnitOfLine`, `longDeclarationHeadOfLine`, and `enclosingLongDeclarationOf`; fails_when=markup lines produce code units or corrupt brace/indentation tracking; why_new=Cycle 0183 Part 2 (Codex plan review item 9); seam=none; no_claim=ranking inside selectWikiSourceLines (tested in selectWikiSourceLines.test.ts)
test('codeUnitOfLine, longDeclarationHeadOfLine, and enclosingLongDeclarationOf ignore fake declarations in SFC template and style markup', () => {
  // Arrange
  const lines = [
    '<template>',
    '  function fakeInTemplate() {',
    '    return 1',
    '  }',
    '  function fakeLongInTemplate() {',
    ...Array.from({ length: 42 }, (_, index) => `    step(${index})`),
    '  }',
    '</template>',
    '<style>',
    '  function fakeInStyle() {',
    '    color: red;',
    '  }',
    '</style>',
  ]

  // Act
  const unit = codeUnitOfLine(lines, 1, 'src/FakeOnly.vue')
  const head = longDeclarationHeadOfLine(lines, 4, 'src/FakeOnly.vue')
  const enclosing = enclosingLongDeclarationOf(lines, 20, 'src/FakeOnly.vue')
  const styleUnit = codeUnitOfLine(lines, 50, 'src/FakeOnly.vue')

  // Assert
  assert.equal(unit, undefined)
  assert.equal(head, undefined)
  assert.equal(enclosing, undefined)
  assert.equal(styleUnit, undefined)
})

// Value: protects=positive second-`<script>`-block and Astro frontmatter + `<script>` line-offset controls: returned 0-based indices match exact physical lines (1-based line = index + 1) across multiple script blocks without shifting offsets or crossing `</script>` boundaries; fails_when=blocks are concatenated so the second `<script>` shifts line indices, or an unclosed column-0 block in `<script module>` closes on a `}` in `<script>` or encloses lines in the second `<script>`; why_new=Cycle 0183 Part 2 (Codex plan review item 9 + OCR review); seam=none; no_claim=unformatted code
test('codeUnitOfLine, longDeclarationHeadOfLine, and enclosingLongDeclarationOf preserve exact physical line offsets in second script blocks and Astro frontmatter', () => {
  // Arrange: Svelte file with `<script module>` (lines 1-5) and second `<script>` (lines 7-58), both using column-0 declarations so block isolation is proved independently of indentation.
  const svelteLines = [
    '<script module lang="ts">',
    '// Unclosed column-0 opening brace in first script must not cross into second script.',
    'export function brokenModule() {',
    '  return 1',
    '</script>',
    '',
    '<script lang="ts">',
    '/** Formats the invoice subtotal. */',
    'export function formatSubtotal(cents: number) {',
    '  return cents / 100',
    '}',
    'export function processLedger(items: number[]) {',
    ...Array.from(
      { length: 42 },
      (_, index) => `  const step${index} = items[${index}] ?? 0`,
    ),
    '  return step0',
    '}',
    '</script>',
  ]
  // Arrange: unclosed column-0 long declaration in `<script module>` above an indented line in the second `<script>`.
  const unclosedLongModuleSvelte = [
    '<script module lang="ts">',
    'export function unclosedLongModule() {',
    ...Array.from({ length: 42 }, (_, index) => `  const m${index} = ${index}`),
    '</script>',
    '<script lang="ts">',
    '  const insideSecondScript = 1',
    '}',
    '</script>',
  ]
  const astroLines = [
    '---',
    'export function loadArticle(slug: string) {',
    '  return slug.trim()',
    '}',
    '---',
    '<main><h1>Docs</h1></main>',
    '<script>',
    'export function attachCopyButton() {',
    '  return true',
    '}',
    '</script>',
  ]

  // Act
  const brokenCrossBlock = codeUnitOfLine(svelteLines, 2, 'src/Ledger.svelte')
  const crossBlockEnclosing = enclosingLongDeclarationOf(
    unclosedLongModuleSvelte,
    46,
    'src/UnclosedModule.svelte',
  )
  const secondScriptUnit = codeUnitOfLine(svelteLines, 7, 'src/Ledger.svelte')
  const secondScriptHead = longDeclarationHeadOfLine(
    svelteLines,
    11,
    'src/Ledger.svelte',
  )
  const secondScriptEnclosing = enclosingLongDeclarationOf(
    svelteLines,
    30,
    'src/Ledger.svelte',
  )
  const astroFrontmatterUnit = codeUnitOfLine(
    astroLines,
    1,
    'src/pages/doc.astro',
  )
  const astroClientScriptUnit = codeUnitOfLine(
    astroLines,
    7,
    'src/pages/doc.astro',
  )

  // Assert
  assert.equal(brokenCrossBlock, undefined)
  assert.equal(crossBlockEnclosing, undefined)
  // Physical 1-based lines 8..11 (0-based 7..10) in the second `<script>` block.
  assert.deepEqual(secondScriptUnit, [7, 8, 9, 10])
  // Physical 1-based line 12 (0-based 11) through 51 (0-based 50) for the 40-line head.
  assert.equal(secondScriptHead?.[0], 11)
  assert.equal(secondScriptHead?.length, 40)
  assert.equal(secondScriptHead?.at(-1), 50)
  // Enclosing long function starts at physical 0-based 11 (1-based 12) and closes at 0-based 55 (1-based 56).
  assert.deepEqual(secondScriptEnclosing, { first: 11, last: 55 })
  assert.deepEqual(astroFrontmatterUnit, [1, 2, 3])
  assert.deepEqual(astroClientScriptUnit, [7, 8, 9])
})

// Value: protects=inline `<script>` blocks sharing one physical line and indented inline `<script>` tags: overlapping blocks combine/resolve rather than short-circuiting on the first block's `undefined` result; fails_when=`mapComponentBlocks` stops at the first matching block whose local lookup returns `undefined` or loses indentation on inline scripts; why_new=Cycle 0183 Part 2 OCR review; seam=none; no_claim=minified single-line multi-function bundles
test('codeUnitOfLine handles multiple inline script blocks sharing one physical line and indented inline script tags', () => {
  // Arrange: line 0 closes one inline `<script>` (a statement with no declaration) and opens a second `<script>` declaring a function across lines 0..2.
  const overlappingLines = [
    '<script>const x = 1</script><script>export function secondInline() {',
    '  return x + 1',
    '}</script>',
  ]
  const dualInlineFunctionLines = [
    '<script>export function firstInline() { return 1 }</script><script>export function mergedSecondInline() {',
    '  return 2',
    '}</script>',
  ]
  const indentedInlineLines = [
    '  <script lang="ts">export function indentedInline() {',
    '    return 42',
    '  }</script>',
  ]

  // Act
  const overlappingUnit = codeUnitOfLine(
    overlappingLines,
    0,
    'src/InlineOverlap.svelte',
  )
  const mergedBothUnits = codeUnitOfLine(
    dualInlineFunctionLines,
    0,
    'src/DualInline.svelte',
  )
  const indentedUnit = codeUnitOfLine(
    indentedInlineLines,
    0,
    'src/IndentedInline.svelte',
  )

  // Assert
  assert.deepEqual(overlappingUnit, [0, 1, 2])
  assert.deepEqual(mergedBothUnits, [0, 1, 2])
  assert.deepEqual(indentedUnit, [0, 1, 2])
})
