import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'

import {
  COMPONENT_SOURCE_EXTENSIONS,
  componentScriptLines,
  componentScriptTextsByLine,
  createRegexFailureCache,
  extractComponentScriptBlocks,
  isComponentSourcePath,
  skipJsComment,
  skipRegexLiteral,
  skipTemplateLiteral,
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

// Value: protects=Astro components with UTF-8 BOM directly on the opening `---` fence (`\uFEFF---`), `---` inside strings/templates/comments, plus client `<script>` blocks preserving exact 1-based physical line numbers; fails_when=BOM stripping is removed, a `---` inside a template literal or comment ends frontmatter early, or client `<script>` lines lose their physical line offset; why_new=Cycle 0183 Part 2 (Codex plan review item 9 + OCR BOM fix); seam=none; no_claim=Astro compiler template expressions
test('extracts Astro frontmatter and client script blocks with exact physical lines and ignores inner --- delimiters', () => {
  // Arrange
  const lines = [
    '\uFEFF---',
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
  assert.equal(blocks[0]!.startLine, 1)
  assert.equal(blocks[0]!.endLine, 10)
  assert.equal(blocks[1]!.kind, 'script')
  assert.equal(blocks[1]!.startLine, 16)
  assert.equal(blocks[1]!.endLine, 18)
  assert.deepEqual(
    scriptLines.find((entry) => entry.text.includes('fetchPage')),
    {
      line: 9,
      index: 8,
      text: 'export async function fetchPage(slug: string) {',
    },
  )
  assert.deepEqual(
    scriptLines.find((entry) => entry.text.includes('hydratePage')),
    {
      line: 17,
      index: 16,
      text: '  export function hydratePage() {',
    },
  )
  assert.equal(
    scriptLines.some((entry) => entry.text.includes('fakeInAstroMarkup')),
    false,
  )
})

// Value: protects=negative template-only control and Vue nested `<template v-if>` depth accounting: a fake `<script>` between inner `</template>` and outer `</template>` stays ignored while a real `<script>` after outer `</template>` is extracted; fails_when=template depth resets on the inner `</template>` or stays stuck positive after the outer `</template>`; why_new=Cycle 0183 Part 2 (Codex plan review item 9 + OCR nested template depth fix); seam=none; no_claim=Vue compiler directives
test('ignores template-only Vue markup, nested templates, HTML comments, and non-JS data scripts', () => {
  // Arrange
  const templateOnly = [
    '<template>',
    '  <template v-if="ready">',
    '    <pre>function fakeInTemplate() { return { ok: true } }</pre>',
    '    <script>function fakeNestedScript() {}</script>',
    '  </template>',
    '  <script>function fakeBetweenTemplateClosers() {}</script>',
    '</template>',
    '<!-- <script>function fakeCommentedScript() {}</script> -->',
    '<script type="application/ld+json">',
    '{"function": "fakeJsonLd"}',
    '</script>',
    '<script type="importmap">',
    '{"imports": {"a": "/a.js"}}',
    '</script>',
    '<script src="./external.js" />',
    '<style>',
    '  .card { border: 1px solid #ccc; }',
    '</style>',
  ]
  const nestedTemplateWithRealScript = [
    '<template>',
    '  <template v-if="ready">',
    '    <script>function fakeInsideInnerTemplate() {}</script>',
    '  </template>',
    '  <script>function fakeBetweenClosers() {}</script>',
    '</template>',
    '<script lang="ts">',
    '  export function realAfterOuterTemplate() { return 1 }',
    '</script>',
  ]

  // Act
  const blocks = extractComponentScriptBlocks(templateOnly, 'src/Empty.vue')
  const scriptLines = componentScriptLines(templateOnly, 'src/Empty.vue')
  const nestedLines = componentScriptLines(
    nestedTemplateWithRealScript,
    'src/Nested.vue',
  )

  // Assert
  assert.deepEqual(blocks, [])
  assert.deepEqual(scriptLines, [])
  assert.deepEqual(nestedLines, [
    {
      line: 8,
      index: 7,
      text: '  export function realAfterOuterTemplate() { return 1 }',
    },
  ])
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
  const unclosedQuote = ['<div title="unclosed ' + 'x'.repeat(20_000)]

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

// Value: protects=bracket indexing division (`a[0] / 2`) followed by comments, inline scripts, or Astro frontmatter comments with backticks: `]` never opens a fake regex literal; fails_when=`]` is in `REGEX_PREFIX_PUNCTUATION`, causing `/ 2 /` to parse as a regex literal and break comments, inline script splits, or Astro frontmatter; why_new=Cycle 0183 Part 2 verifier audit finding 1; seam=none; no_claim=full JS expression grammar
test('treats slash after bracket indexing as division rather than a regex literal in scripts and Astro frontmatter', () => {
  // Arrange
  const lineCommentScript = [
    '<script lang="ts">',
    '  const r = a[0] / 2 // </script>',
    '  export function afterLineComment() { return r }',
    '</script>',
  ]
  const blockCommentScript = [
    '<script lang="ts">',
    '  const r = a[0] / 2 /* </script> */',
    '  export function afterBlockComment() { return r }',
    '</script>',
  ]
  const inlineDivisionScripts = [
    '<script>const r = a[0] / 2</script><script>const s = b[0] / 2; export function secondInline() { return s }</script>',
  ]
  const astroDivisionComment = [
    '---',
    'const r = a[0] / 2 // backtick ` in comment',
    'export function afterAstroComment() { return r }',
    '---',
    '<p>body</p>',
  ]

  // Act
  const lineCommentLines = componentScriptLines(
    lineCommentScript,
    'src/DivLine.svelte',
  )
  const blockCommentLines = componentScriptLines(
    blockCommentScript,
    'src/DivBlock.svelte',
  )
  const inlineBlocks = extractComponentScriptBlocks(
    inlineDivisionScripts,
    'src/DivInline.svelte',
  )
  const astroBlocks = extractComponentScriptBlocks(
    astroDivisionComment,
    'src/DivAstro.astro',
  )

  // Assert
  assert.ok(
    lineCommentLines.some(
      (entry) =>
        entry.line === 3 &&
        entry.text.includes('export function afterLineComment'),
    ),
  )
  assert.ok(
    blockCommentLines.some(
      (entry) =>
        entry.line === 3 &&
        entry.text.includes('export function afterBlockComment'),
    ),
  )
  assert.equal(inlineBlocks.length, 2)
  assert.equal(inlineBlocks[0]!.lines[0], 'const r = a[0] / 2')
  assert.ok(inlineBlocks[1]!.lines[0]!.includes('export function secondInline'))
  assert.equal(astroBlocks.length, 1)
  assert.equal(astroBlocks[0]!.kind, 'frontmatter')
  assert.equal(astroBlocks[0]!.startLine, 1)
  assert.equal(astroBlocks[0]!.endLine, 2)
})

// Value: protects=regex literals containing backticks or closing braces inside `${ ... }` template expressions (`` `${s.replace(/`/, "")}` ``, `` `${s.replace(/}/, "")}` ``) keeping template/expression state in phase so `</script>` closes cleanly and following `<template>` markup never leaks; fails_when=`stepTemplateExpression` omits `skipRegexLiteral`; why_new=Cycle 0183 Part 2 verifier audit finding 2; seam=none; no_claim=arbitrary nested JS ASTs
test('skips regex literals containing backticks or braces inside template expressions without leaking template markup', () => {
  // Arrange
  const lines = [
    '<script lang="ts">',
    '  const a = `${s.replace(/`/, "")}`',
    '  const b = `${s.replace(/}/, "")}`',
    '  export function realScriptFn() { return a + b }',
    '</script>',
    '<template>',
    '  function leakedFakeInTemplate() {}',
    '</template>',
    '<script lang="ts">',
    '  export function secondScriptFn() { return 2 }',
    '</script>',
  ]

  // Act
  const blocks = extractComponentScriptBlocks(lines, 'src/TemplateRegex.vue')
  const scriptLines = componentScriptLines(lines, 'src/TemplateRegex.vue')

  // Assert
  assert.equal(blocks.length, 2)
  assert.deepEqual(
    blocks.map((block) => [block.startLine, block.endLine]),
    [
      [1, 3],
      [9, 9],
    ],
  )
  assert.equal(
    scriptLines.some((entry) => entry.text.includes('leakedFakeInTemplate')),
    false,
  )
  assert.ok(
    scriptLines.some(
      (entry) =>
        entry.line === 10 &&
        entry.text.includes('export function secondScriptFn'),
    ),
  )
})

// Value: protects=unquoted `<name ` comparisons in markup/expressions followed by prose apostrophes (`{a<b && ok} It's working`, `x <b and It's fine`) so bare quotes outside `=`-preceded attributes never swallow later `<script>` blocks; fails_when=`findOpeningTagEnd` treats any `'`/`"` as an HTML attribute quote or fails to stop on bare `}`; why_new=Cycle 0183 Part 2 verifier audit finding 3; seam=none; no_claim=HTML5 tokenizer edge cases
test('does not let <name comparisons followed by bare apostrophes swallow later script blocks', () => {
  // Arrange
  const exprWithApostrophe = [
    "<p>{a<b && ok} It's working</p>",
    '<script lang="ts">',
    '  export function afterApostrophe() { return 1 }',
    '</script>',
  ]
  const proseWithApostrophe = [
    "<p>x <b and It's still fine</p>",
    '<script lang="ts">',
    '  export function afterProseApostrophe() { return 2 }',
    '</script>',
  ]
  const attrContainingScriptTag = [
    '<div title="<script>function fakeInAttr() {}</script>">ok</div>',
    '<script lang="ts">',
    '  export function afterQuotedAttr() { return 3 }',
    '</script>',
  ]

  // Act
  const exprLines = componentScriptLines(
    exprWithApostrophe,
    'src/Apostrophe.svelte',
  )
  const proseLines = componentScriptLines(
    proseWithApostrophe,
    'src/Prose.svelte',
  )
  const attrLines = componentScriptLines(
    attrContainingScriptTag,
    'src/Attr.svelte',
  )

  // Assert
  assert.deepEqual(exprLines, [
    {
      line: 3,
      index: 2,
      text: '  export function afterApostrophe() { return 1 }',
    },
  ])
  assert.deepEqual(proseLines, [
    {
      line: 3,
      index: 2,
      text: '  export function afterProseApostrophe() { return 2 }',
    },
  ])
  assert.deepEqual(attrLines, [
    {
      line: 3,
      index: 2,
      text: '  export function afterQuotedAttr() { return 3 }',
    },
  ])
})

// Value: protects=CRLF (`\r`-suffixed) lines passed into `extractComponentScriptBlocks` for Astro frontmatter and multiline self-closing `<script>` tags; fails_when=`astroFrontmatterOpenLine`, `isAstroFenceLineAt`, or `isSelfClosingTag` rejects trailing `\r` across line boundaries; why_new=Cycle 0183 Part 2 verifier audit finding 5 + OCR CRLF test fix; seam=none; no_claim=CR-only files
test('extracts Astro frontmatter and respects self-closing script tags when lines retain trailing CR characters', () => {
  // Arrange
  const lines = [
    '---\r',
    'export function crlfFrontmatter() { return 1 }\r',
    '---\r',
    '<script src="./ext.js" /\r',
    '>\r',
    '<script lang="ts">\r',
    'export function crlfClient() { return 2 }\r',
    '</script>\r',
  ]

  // Act
  const blocks = extractComponentScriptBlocks(lines, 'src/Crlf.astro')

  // Assert
  assert.equal(blocks.length, 2)
  assert.deepEqual(blocks[0], {
    kind: 'frontmatter',
    startLine: 1,
    endLine: 1,
    lines: ['export function crlfFrontmatter() { return 1 }\r'],
  })
  assert.deepEqual(blocks[1], {
    kind: 'script',
    startLine: 6,
    endLine: 6,
    lines: ['export function crlfClient() { return 2 }\r'],
  })
})

// Value: protects=strictly linear O(n) scanning on pathological repeated unclosed regex candidates (`= /[` * 30,000) via per-line visited-failure bitmap; fails_when=repeated unclosed regex candidates degrade to O(n^2) quadratic scanning and stall for seconds; why_new=Cycle 0183 Part 2 OCR finding 1; seam=none; no_claim=exact wall-clock timing across all CPUs
test('scans pathological repeated unclosed regex candidates in strictly linear time', () => {
  // Arrange
  const pathologicalRegex = ['<script>', '= /['.repeat(30_000), '</script>']

  // Act
  const startedAt = performance.now()
  const blocks = extractComponentScriptBlocks(pathologicalRegex, 'Perf.svelte')
  const elapsedMs = performance.now() - startedAt

  // Assert
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0]!.startLine, 1)
  assert.equal(blocks[0]!.endLine, 1)
  // gstack-timing-ok: separates strict O(n) bitmap scanning (under 50 ms locally, < 1000 ms budget for CI jitter) from O(n^2) quadratic backtracking (seconds).
  assert.ok(
    elapsedMs < 1_000,
    `expected O(n) regex scan under 1000 ms, took ${elapsedMs.toFixed(1)} ms`,
  )
})

// Value: protects=linear top-level HTML attribute scanning for `<script>` tags so TypeScript `generics`/`generic`, Astro `define:vars`, positive JS `type` values, `data-type`, adjacent attributes without whitespace, duplicate `type`, and external `src` scripts are classified accurately; fails_when=regex attribute matching confuses `Type = string` inside `generics`, `type=json` inside `define:vars`, misses adjacent `lang="ts"type="application/ld+json"`, or extracts fallback bodies of `<script src=...>`; why_new=Cycle 0183 Part 2 OCR finding 2; seam=none; no_claim=runtime script loading
test('classifies executable vs non-executable script tags using top-level HTML attributes only', () => {
  // Arrange
  const svelteGenerics = [
    '<script lang="ts" generics="T extends Record<string, unknown>, Type = string">',
    '  export function svelteGeneric(item: T) { return item }',
    '</script>',
  ]
  const vueGeneric = [
    '<script setup lang="ts" generic="T, Type = string">',
    '  export function vueGeneric(item: T) { return item }',
    '</script>',
  ]
  const astroDefineVars = [
    '<script define:vars={{ path: "/type=json" }}>',
    '  export function astroVars() { return path }',
    '</script>',
  ]
  const positiveTypes = [
    '<script type="module">',
    '  export function moduleScript() { return 1 }',
    '</script>',
    '<script type="text/javascript; charset=utf-8">',
    '  export function charsetScript() { return 2 }',
    '</script>',
    '<script data-type="application/ld+json">',
    '  export function dataTypeAttrScript() { return 3 }',
    '</script>',
  ]
  const rejectedScripts = [
    '<script lang="ts"type="application/ld+json">',
    '  export function fakeAdjacentType() { return 0 }',
    '</script>',
    '<script data-meta="foo type=module" type="application/ld+json">',
    '  export function fakeDataMetaType() { return 0 }',
    '</script>',
    '<script src="/vendor/a.js">',
    '  export function fakeExternalFallback() { return 0 }',
    '</script>',
    '<script src>',
    '  export function fakeBooleanSrcFallback() { return 0 }',
    '</script>',
    '<script type="application/ld+json" type="module">',
    '  export function fakeSecondTypeIgnored() { return 0 }',
    '</script>',
  ]

  // Act
  const svelteLines = componentScriptLines(svelteGenerics, 'src/Gen.svelte')
  const vueLines = componentScriptLines(vueGeneric, 'src/Gen.vue')
  const astroLines = componentScriptLines(astroDefineVars, 'src/Vars.astro')
  const positiveLines = componentScriptLines(positiveTypes, 'src/Types.svelte')
  const rejectedBlocks = extractComponentScriptBlocks(
    rejectedScripts,
    'src/Rejected.svelte',
  )

  // Assert
  assert.deepEqual(svelteLines, [
    {
      line: 2,
      index: 1,
      text: '  export function svelteGeneric(item: T) { return item }',
    },
  ])
  assert.deepEqual(vueLines, [
    {
      line: 2,
      index: 1,
      text: '  export function vueGeneric(item: T) { return item }',
    },
  ])
  assert.deepEqual(astroLines, [
    {
      line: 2,
      index: 1,
      text: '  export function astroVars() { return path }',
    },
  ])
  assert.deepEqual(
    positiveLines.map((entry) => [entry.line, entry.text.trim()]),
    [
      [2, 'export function moduleScript() { return 1 }'],
      [5, 'export function charsetScript() { return 2 }'],
      [8, 'export function dataTypeAttrScript() { return 3 }'],
    ],
  )
  assert.deepEqual(rejectedBlocks, [])
})

// Value: protects=raw-text/RCDATA `<textarea>` and `<title>` isolation plus `<script>` inside `<template>` containing `</template>` strings; fails_when=markup inside `<textarea>`/`<title>` leaks fake `<script>` blocks or `</template>` inside a template-nested `<script>` decrements `templateDepth` early; why_new=Cycle 0183 Part 2 OCR finding 3; seam=none; no_claim=HTML entity decoding
test('skips raw-text textarea/title bodies and preserves template depth across script elements inside template', () => {
  // Arrange
  const lines = [
    '<title><script>function fakeInTitle() {}</script></title>',
    '<textarea><script>function fakeInTextarea() {}</script></textarea>',
    '<template>',
    '  <script>const closeTag = "</template>"</script>',
    '  <script>function fakeAfterNestedScript() {}</script>',
    '</template>',
    '<script lang="ts">',
    '  export function realAfterRawAndTemplate() { return 1 }',
    '</script>',
  ]

  // Act
  const scriptLines = componentScriptLines(lines, 'src/RawText.vue')

  // Assert
  assert.deepEqual(scriptLines, [
    {
      line: 8,
      index: 7,
      text: '  export function realAfterRawAndTemplate() { return 1 }',
    },
  ])
})

// Value: protects=dotted Svelte 5 / Astro component tags (`<Code.Example ...>`) skipping quoted and `{...}` attributes cleanly; fails_when=`HTML_TAG_NAME` stops at `.` so `<script>` inside a dotted component's attribute leaks as an executable script block; why_new=Cycle 0183 Part 2 OCR finding 4; seam=none; no_claim=Svelte compiler namespaces
test('skips quoted and braced attributes on dotted component tags such as Code.Example', () => {
  // Arrange
  const lines = [
    '<Code.Example title="<script>function fakeInDottedAttr() {}</script>" code={"<script>function fakeInDottedExpr() {}</script>"}>',
    '  <p>demo</p>',
    '</Code.Example>',
    '<script lang="ts">',
    '  export function realAfterDottedComponent() { return 1 }',
    '</script>',
  ]

  // Act
  const scriptLines = componentScriptLines(lines, 'src/Dotted.svelte')

  // Assert
  assert.deepEqual(scriptLines, [
    {
      line: 5,
      index: 4,
      text: '  export function realAfterDottedComponent() { return 1 }',
    },
  ])
})

// Value: protects=`canStartRegexAt` accuracy on `export default /`/g`, `!/`/g`, `[...yield /`/g]` (each isolated in its own `<script>` so unpaired backticks cannot cancel out), plus division after postfix `++`/`--`, TS non-null `!`, member-access keywords (`obj.in`, `obj?.default`, `obj.if`, `obj?.if`), and private fields (`this.#if`, `this.#await`); fails_when=`/` after division tokens opens a fake regex or a valid regex keyword/operator fails to skip its inner backtick; why_new=Cycle 0183 Part 2 OCR finding 5 + Pass 1 Specialist Medium #4/#5; seam=none; no_claim=full JS/TS lexer
test('distinguishes regex literals from division after default, postfix ++/--, TS non-null !, private fields, and member-access keywords', () => {
  // Arrange
  const defaultExportRegex = [
    '<script lang="ts">',
    '  export default /`/g',
    '  export function afterDefaultRegex() { return 1 }',
    '</script>',
    '<p>function fakeAfterDefaultRegex() {}</p>',
  ]
  const logicalNotRegex = [
    '<script lang="ts">',
    '  const notRegex = !/`/g.test("a")',
    '  export function afterLogicalNotRegex() { return notRegex }',
    '</script>',
    '<p>function fakeAfterLogicalNotRegex() {}</p>',
  ]
  const spreadYieldRegex = [
    '<script lang="ts">',
    '  function* gen() { return [...yield /`/g] }',
    '  export function afterSpreadYieldRegex() { return gen }',
    '</script>',
    '<p>function fakeAfterSpreadYieldRegex() {}</p>',
  ]
  const divisionEdgeLines = [
    '<script lang="ts">',
    '  const a = i++ / 2 // </script>',
    '  const b = j-- / 2 // </script>',
    '  const c = count! / 2 // </script>',
    '  const d = obj.in / 2 // </script>',
    '  const e = obj?.default / 2 // </script>',
    '  const f = obj.if / 2 // </script>',
    '  const g = obj?.if / 2 // </script>',
    '  const h = this.#if / 2 // </script>',
    '  const k = this.#await / 2 // </script>',
    '  const m = each / 2 // </script>',
    '  const n = html / 2 // </script>',
    '  export function afterDivisionEdges() { return a + b + c + d + e + f + g + h + k + m + n }',
    '</script>',
  ]

  // Act
  const defaultLines = componentScriptLines(
    defaultExportRegex,
    'src/DefaultRegex.svelte',
  )
  const logicalNotLines = componentScriptLines(
    logicalNotRegex,
    'src/LogicalNotRegex.svelte',
  )
  const spreadYieldLines = componentScriptLines(
    spreadYieldRegex,
    'src/SpreadYieldRegex.svelte',
  )
  const divisionLines = componentScriptLines(
    divisionEdgeLines,
    'src/DivisionEdges.svelte',
  )

  // Assert
  assert.deepEqual(
    defaultLines.map((entry) => [entry.line, entry.text.trim()]),
    [
      [2, 'export default /`/g'],
      [3, 'export function afterDefaultRegex() { return 1 }'],
    ],
  )
  assert.deepEqual(
    logicalNotLines.map((entry) => [entry.line, entry.text.trim()]),
    [
      [2, 'const notRegex = !/`/g.test("a")'],
      [3, 'export function afterLogicalNotRegex() { return notRegex }'],
    ],
  )
  assert.deepEqual(
    spreadYieldLines.map((entry) => [entry.line, entry.text.trim()]),
    [
      [2, 'function* gen() { return [...yield /`/g] }'],
      [3, 'export function afterSpreadYieldRegex() { return gen }'],
    ],
  )
  assert.ok(
    divisionLines.some(
      (entry) =>
        entry.line === 13 &&
        entry.text.includes('export function afterDivisionEdges'),
    ),
  )
})

// Value: protects=markup `{...}` and Vue `{{...}}` expression skipping alongside Astro JSX elements inside `{...}`, Svelte `{/if}` closing blocks before `<p>a/b</p>`, and non-attribute `&&`/`||` comparisons; fails_when=JS string literals in `{...}`/`{{...}}` trigger `<script>`/`<!--`/`<style>`/`</template>`, `{/if}` opens a fake regex across `a/b`, `{a<script && b>c}` opens a fake tag, or Astro `{show && <script>...</script>}` / `{ok && <p>It's fine</p>}` mishandles JSX elements or apostrophes; why_new=Cycle 0183 Part 2 OCR finding 6 + Pass 1 Specialist Medium #4; seam=none; no_claim=arbitrary TSX generics
test('skips JS literals inside markup expressions while preserving JSX elements and rejecting logical comparisons as tags', () => {
  // Arrange
  const svelteExprStrings = [
    "<p>{ '<script>function fakeInExprString() {}</script>' }</p>",
    "<p>{ '<!--' } { '<style>' }</p>",
    '<p>{a<script && b>c} {count <template && total > 0}</p>',
    '<p>a<script || b>c</p>',
    '{#if ok}<p>a</p>{/if}<p>a/b</p> done',
    '<script lang="ts">',
    '  export function afterSvelteExpressions() { return 1 }',
    '</script>',
  ]
  const vueMustache = [
    '<template>',
    '  <p>{{ "</template>" }}</p>',
    '  <script>function fakeStillInVueTemplate() {}</script>',
    '</template>',
    '<script lang="ts">',
    '  export function realVueAfterMustache() { return 2 }',
    '</script>',
  ]
  const astroJsxExpr = [
    '<section>',
    "  {ok && <p>It's fine</p>}",
    '  {show && <script is:inline>export function inAstroJsxExpr() { return 3 }</script>}',
    '</section>',
    '<script>',
    '  export function afterAstroJsxExpr() { return 4 }',
    '</script>',
  ]

  // Act
  const svelteLines = componentScriptLines(svelteExprStrings, 'src/Expr.svelte')
  const vueLines = componentScriptLines(vueMustache, 'src/Mustache.vue')
  const astroLines = componentScriptLines(astroJsxExpr, 'src/JsxExpr.astro')

  // Assert
  assert.deepEqual(svelteLines, [
    {
      line: 7,
      index: 6,
      text: '  export function afterSvelteExpressions() { return 1 }',
    },
  ])
  assert.deepEqual(vueLines, [
    {
      line: 6,
      index: 5,
      text: '  export function realVueAfterMustache() { return 2 }',
    },
  ])
  assert.deepEqual(
    astroLines.map((entry) => [entry.line, entry.text.trim()]),
    [
      [3, 'export function inAstroJsxExpr() { return 3 }'],
      [6, 'export function afterAstroJsxExpr() { return 4 }'],
    ],
  )
})

// Value: protects=strict closing-tag validation (`</name>` / `</>`), CRLF `\\\r\n` string line continuations, isolated abrupt HTML5 comments (`<!-->`, `<!--->` with no trailing `-->`), SVG `<![CDATA[...]]>`, indented inline `<script>` indentation preservation, and `.astro` negative frontmatter controls; fails_when=malformed `</*` or `</template+b}` skips across `<script>` or decrements `templateDepth`, `\\\r\n` ends a JS string early, `<!-->` or `<!--->` swallows later scripts, `<![CDATA[` leaks fake scripts, indented inline `<script>` drops leading indentation, or non-leading `---` in `.astro` opens frontmatter; why_new=Cycle 0183 Part 2 OCR findings 7-11 + Pass 1 Specialist Medium #4; seam=none; no_claim=non-HTML XML processing instructions
test('handles malformed closing tags, CRLF string continuations, abrupt comments, CDATA, indented inline scripts, and Astro without leading frontmatter', () => {
  // Arrange
  const malformedClosers = [
    '<p></* comment */ <script>export function afterSlashStar() { return 1 }</script>',
    '<p></b/.test(s) <script>export function afterSlashRegex() { return 2 }</script>',
  ]
  const badTemplateCloseVue = [
    '<template>',
    '  {a</template+b}',
    '  <script>function fakeAfterBadTemplateClose() {}</script>',
    '</template>',
    '<script lang="ts">',
    '  export function realAfterBadTemplateClose() { return 3 }',
    '</script>',
  ]
  const crlfContinuation = [
    '<script lang="ts">\r',
    '  const s = "\\\r',
    '</script>"\r',
    '  export function afterCrlfContinuation() { return s }\r',
    '</script>\r',
  ]
  const abruptTwoDashComment = [
    '<!-->',
    '<script lang="ts">',
    '  export function afterAbruptTwoDash() { return 21 }',
    '</script>',
  ]
  const abruptThreeDashComment = [
    '<!--->',
    '<script lang="ts">',
    '  export function afterAbruptThreeDash() { return 22 }',
    '</script>',
  ]
  const svgCdata = [
    '<svg><![CDATA[<script>function fakeInCdata() {}</script>]]></svg>',
    '<script lang="ts">',
    '  export function afterSvgCdata() { return 23 }',
    '</script>',
  ]
  const indentedInlineScript = [
    '  <script>export function indentedInline() {',
    '    return 3',
    '  }</script>',
  ]
  const astroWithoutLeadingFrontmatter = [
    '<main>',
    '---',
    'export function fakeBetweenBodyDashes() { return 0 }',
    '---',
    '</main>',
    '<script>',
    '  export function realAstroBodyScript() { return 4 }',
    '</script>',
  ]
  const astroNonAsciiBlankBeforeFence = [
    '\u00A0',
    '---',
    'export function fakeAfterNbsp() { return 0 }',
    '---',
    '<script>',
    '  export function realAfterNbsp() { return 5 }',
    '</script>',
  ]

  // Act
  const malformedLines = componentScriptLines(
    malformedClosers,
    'src/BadClose.svelte',
  )
  const badTemplateCloseLines = componentScriptLines(
    badTemplateCloseVue,
    'src/BadTemplateClose.vue',
  )
  const crlfLines = componentScriptLines(
    crlfContinuation,
    'src/CrlfEscape.svelte',
  )
  const abruptTwoDashLines = componentScriptLines(
    abruptTwoDashComment,
    'src/AbruptTwoDash.svelte',
  )
  const abruptThreeDashLines = componentScriptLines(
    abruptThreeDashComment,
    'src/AbruptThreeDash.svelte',
  )
  const svgCdataLines = componentScriptLines(svgCdata, 'src/SvgCdata.svelte')
  const indentedBlocks = extractComponentScriptBlocks(
    indentedInlineScript,
    'src/IndentedInline.svelte',
  )
  const astroNoFmBlocks = extractComponentScriptBlocks(
    astroWithoutLeadingFrontmatter,
    'src/NoFrontmatter.astro',
  )
  const astroNbspBlocks = extractComponentScriptBlocks(
    astroNonAsciiBlankBeforeFence,
    'src/Nbsp.astro',
  )

  // Assert
  assert.deepEqual(
    malformedLines.map((entry) => [entry.line, entry.text.trim()]),
    [
      [1, 'export function afterSlashStar() { return 1 }'],
      [2, 'export function afterSlashRegex() { return 2 }'],
    ],
  )
  assert.deepEqual(badTemplateCloseLines, [
    {
      line: 6,
      index: 5,
      text: '  export function realAfterBadTemplateClose() { return 3 }',
    },
  ])
  assert.ok(
    crlfLines.some(
      (entry) =>
        entry.line === 4 &&
        entry.text.includes('export function afterCrlfContinuation'),
    ),
  )
  assert.deepEqual(abruptTwoDashLines, [
    {
      line: 3,
      index: 2,
      text: '  export function afterAbruptTwoDash() { return 21 }',
    },
  ])
  assert.deepEqual(abruptThreeDashLines, [
    {
      line: 3,
      index: 2,
      text: '  export function afterAbruptThreeDash() { return 22 }',
    },
  ])
  assert.deepEqual(svgCdataLines, [
    {
      line: 3,
      index: 2,
      text: '  export function afterSvgCdata() { return 23 }',
    },
  ])
  assert.deepEqual(indentedBlocks, [
    {
      kind: 'script',
      startLine: 0,
      endLine: 2,
      lines: ['  export function indentedInline() {', '    return 3', '  }'],
    },
  ])
  assert.deepEqual(astroNoFmBlocks, [
    {
      kind: 'script',
      startLine: 6,
      endLine: 6,
      lines: ['  export function realAstroBodyScript() { return 4 }'],
    },
  ])
  assert.deepEqual(astroNbspBlocks, [
    {
      kind: 'script',
      startLine: 5,
      endLine: 5,
      lines: ['  export function realAfterNbsp() { return 5 }'],
    },
  ])
})

// Value: protects=HTML raw-text closing detection for non-JS data/external `<script>` tags containing URLs (`https://...`) so `//` never swallows `</script>` and hides subsequent executable `<script>` blocks; fails_when=`consumeScriptElement` runs the JS lexer on `type="text/plain"`, `type="application/ld+json"`, or `src="..."` scripts; why_new=Cycle 0183 Part 2 Pass 1 Codex P2; seam=none; no_claim=HTML entity decoding
test('uses raw-text closing detection for non-JS script blocks so URLs with // never swallow subsequent scripts', () => {
  // Arrange
  const plainDataScript = [
    '<script type="text/plain">https://example.com</script>',
    '<script type="application/ld+json">{"url": "https://example.com", note: // not js}</script>',
    '<script src="/vendor/ext.js">https://example.com</script>',
    '<script lang="ts">',
    '  export function afterNonJsUrlScripts() { return 1 }',
    '</script>',
  ]

  // Act
  const scriptLines = componentScriptLines(
    plainDataScript,
    'src/DataScripts.svelte',
  )

  // Assert
  assert.deepEqual(scriptLines, [
    {
      line: 5,
      index: 4,
      text: '  export function afterNonJsUrlScripts() { return 1 }',
    },
  ])
})

// Value: protects=strictly linear O(n) scanning on Astro `{...}` expressions with leading whitespace before `return` followed by thousands of `<></>` / `<!-->` tokens, and thousands of unmatched closing JSX tags (`<a>` * 15,000 + `</b>` * 15,000); fails_when=stale `lastTokenEnd` re-walks leading spaces or `findMatchingJsxFrame` scans all open frames on every unmatched close tag; why_new=Cycle 0183 Part 2 Pass 1 Red Team Major #2 & #3; seam=none; no_claim=exact wall-clock timing across all CPUs
test('scans Astro JSX expressions with repeated fragments, comments, and unmatched closing tags in linear time', () => {
  // Arrange
  const repeatedFragmentsAfterReturn = [
    '{' + ' '.repeat(50_000) + 'return ' + '<></>'.repeat(10_000) + '}',
    '<script>export function afterManyFragments() { return 1 }</script>',
  ]
  const repeatedCommentsAfterReturn = [
    '{' + ' '.repeat(50_000) + 'return ' + '<!-->'.repeat(10_000) + '}',
    '<script>export function afterManyComments() { return 2 }</script>',
  ]
  const unmatchedClosingJsx = [
    '{' + '<a>'.repeat(15_000) + '</b>'.repeat(15_000) + '}',
    '<script>export function afterUnmatchedJsx() { return 3 }</script>',
  ]

  // Act
  const startedAt = performance.now()
  const fragLines = componentScriptLines(
    repeatedFragmentsAfterReturn,
    'src/FragPerf.astro',
  )
  const commentLines = componentScriptLines(
    repeatedCommentsAfterReturn,
    'src/CommentPerf.astro',
  )
  const unmatchedLines = componentScriptLines(
    unmatchedClosingJsx,
    'src/UnmatchedPerf.astro',
  )
  const elapsedMs = performance.now() - startedAt

  // Assert
  assert.deepEqual(fragLines, [
    {
      line: 2,
      index: 1,
      text: 'export function afterManyFragments() { return 1 }',
    },
  ])
  assert.deepEqual(commentLines, [
    {
      line: 2,
      index: 1,
      text: 'export function afterManyComments() { return 2 }',
    },
  ])
  assert.deepEqual(unmatchedLines, [
    {
      line: 2,
      index: 1,
      text: 'export function afterUnmatchedJsx() { return 3 }',
    },
  ])
  // gstack-timing-ok: separates O(n) scanning (under 50 ms locally, < 1000 ms budget for CI jitter) from O(n^2) re-scanning (multi-second stall).
  assert.ok(
    elapsedMs < 1_000,
    `expected O(n) Astro JSX scan under 1000 ms, took ${elapsedMs.toFixed(1)} ms`,
  )
})

// Value: protects=Svelte angle-bracket TS casts inside `{...}`, Astro JSX props with apostrophes or `/*` globs inside opening-tag `{...}` attributes, Svelte block/tag directives before regex literals, Astro `{/foo}/.test(...)` regex expressions, and exported shared JS token helpers; fails_when=Svelte enters JSX mode on `<string>`, Astro prop `{<div>It's fine</div>}` or `{<span>api/*</span>}` swallows `}`, Svelte `{#if /`/g}` / `{:else if /`/g}` / `{@html /`/g}` misses regex literals, or `.astro` triggers Svelte `{/block}` matching on `{/foo}/`; why_new=Cycle 0183 Part 2 Pass 1 Red Team Minor #6, Medium #5, and Specialist Medium #5; seam=none; no_claim=full Svelte/Astro AST parsing
test('handles Svelte TS casts, Astro JSX attribute props, Svelte directive regexes, Astro regex braces, and exported JS token helpers', () => {
  // Arrange
  const svelteTsCast = [
    '<p>{<string>"<script>function fakeInSvelteCast() {}</script>"}</p>',
  ]
  const astroJsxProps = [
    "<Layout header={<div>It's fine</div>}>",
    '  <Badge text={<span>api/*</span>} />',
    '</Layout>',
    '<script>',
    '  export function afterAstroJsxProps() { return 1 }',
    '</script>',
  ]
  const svelteDirectiveRegexCases: readonly [string, string][] = [
    ['{#if /`/g.test(s)}ok{/if}', 'afterHashIf'],
    ['{#if a}x{:else if /`/g.test(s)}ok{/if}', 'afterElseIf'],
    ['{#each /`/g.exec(s) as m}{m}{/each}', 'afterHashEach'],
    ['{#await /`/g.test(s)}ok{/await}', 'afterHashAwait'],
    ['{#key /`/g.source}ok{/key}', 'afterHashKey'],
    ['{@html /`/g.source}', 'afterAtHtml'],
    ['{@render /`/g.source}', 'afterAtRender'],
  ]
  const astroSlashBraceRegex = [
    "<p>{/foo}/.test('<script>function fakeInAstroRegex() {}</script>')}</p>",
    '<script>',
    '  export function afterAstroSlashBraceRegex() { return 2 }',
    '</script>',
  ]

  // Act
  const svelteCastBlocks = extractComponentScriptBlocks(
    svelteTsCast,
    'src/Cast.svelte',
  )
  const astroPropLines = componentScriptLines(
    astroJsxProps,
    'src/JsxProps.astro',
  )
  const directiveResults = svelteDirectiveRegexCases.map(([markup, fnName]) =>
    componentScriptLines(
      [
        markup,
        '<script>',
        `  export function ${fnName}() { return 1 }`,
        '</script>',
      ],
      `src/${fnName}.svelte`,
    ).map((entry) => entry.text.trim()),
  )
  const astroSlashBraceLines = componentScriptLines(
    astroSlashBraceRegex,
    'src/RegexBrace.astro',
  )
  const cache = createRegexFailureCache()
  const commentEnd = skipJsComment('/* c */ x', 0)
  const regexEnd = skipRegexLiteral('return /`/g', 7, cache)
  const templateEnd = skipTemplateLiteral('`a ${1}` + x', 0, cache)

  // Assert
  assert.deepEqual(svelteCastBlocks, [])
  assert.deepEqual(astroPropLines, [
    {
      line: 5,
      index: 4,
      text: '  export function afterAstroJsxProps() { return 1 }',
    },
  ])
  assert.deepEqual(
    directiveResults,
    svelteDirectiveRegexCases.map(([, fnName]) => [
      `export function ${fnName}() { return 1 }`,
    ]),
  )
  assert.deepEqual(astroSlashBraceLines, [
    {
      line: 3,
      index: 2,
      text: '  export function afterAstroSlashBraceRegex() { return 2 }',
    },
  ])
  assert.equal(commentEnd, 7)
  assert.equal(regexEnd, 10)
  assert.equal(templateEnd, 8)
})

// Value: protects=single-pass `<script>` attribute classification during opening-tag scanning, non-recursive iterative `{...}` prop suspension at arbitrary nesting depth, and O(n) HTML ASCII whitespace trimming; fails_when=a second attribute pass misses `type="text/plain"` after JSX apostrophes (`It's`), nested `<script data-a={<script ...>}>` rescans exponentially, 1,000-level nested `<Foo child={...} />` overflows the call stack, or a `type` value with 20,000 spaces stalls; why_new=Cycle 0183 Part 2 Codex final-range P2 #1 & #4; seam=none; no_claim=exact wall-clock timing across all CPUs
test('classifies Astro script attributes in one non-recursive pass across JSX props, deep nesting, and huge MIME whitespace', () => {
  // Arrange
  const jsxPropBeforeNonJsType = [
    '<script data-preview={<span>It\'s ready</span>} type="text/plain">export function fakeNonJs() {}</script>',
  ]
  const nestedSelfClosingScripts =
    '<script data-a={'.repeat(12) + '<script />' + '} />'.repeat(12)
  const nestedOpenScripts =
    '<script data-a={'.repeat(12) +
    '<script></script>' +
    '}></script>'.repeat(12)
  const deepNestedFoo = [
    '<Foo child={'.repeat(1_000) + '<Foo />' + '} />'.repeat(1_000),
    '<script>export function afterDeep() { return 1 }</script>',
  ]
  const hugeTypeWhitespace = [
    `<script type="text/plain${' '.repeat(20_000)}x">export function fakeHugeType() {}</script>`,
  ]
  const unquotedTypes = [
    '<script type=application/json>{"ignored": true}</script>',
    '<script type=module>',
    '  export function fromUnquotedModule() { return 7 }',
    '</script>',
  ]

  // Act
  const jsxNonJsBlocks = extractComponentScriptBlocks(
    jsxPropBeforeNonJsType,
    'src/JsxScriptAttr.astro',
  )
  const nestedStart = performance.now()
  const nestedSelfClosingBlocks = extractComponentScriptBlocks(
    [nestedSelfClosingScripts],
    'src/NestedSelfClosingScripts.astro',
  )
  const nestedOpenBlocks = extractComponentScriptBlocks(
    [nestedOpenScripts],
    'src/NestedOpenScripts.astro',
  )
  const nestedMs = performance.now() - nestedStart
  const deepLines = componentScriptLines(deepNestedFoo, 'src/DeepNested.astro')
  const hugeTypeStart = performance.now()
  const hugeTypeBlocks = extractComponentScriptBlocks(
    hugeTypeWhitespace,
    'src/HugeType.svelte',
  )
  const hugeTypeMs = performance.now() - hugeTypeStart
  const unquotedTypeLines = componentScriptLines(
    unquotedTypes,
    'src/UnquotedType.astro',
  )

  // Assert
  assert.deepEqual(jsxNonJsBlocks, [])
  assert.deepEqual(nestedSelfClosingBlocks, [])
  assert.deepEqual(nestedOpenBlocks, [])
  // gstack-timing-ok: separates strict O(n) single-pass attribute scanning (< 5 ms locally, < 1,000 ms budget under CI coverage load) from O(2^n) exponential rescanning.
  assert.ok(
    nestedMs < 1_000,
    `expected linear nested script scan under 1000 ms, took ${nestedMs.toFixed(1)} ms`,
  )
  assert.deepEqual(deepLines, [
    {
      line: 2,
      index: 1,
      text: 'export function afterDeep() { return 1 }',
    },
  ])
  assert.deepEqual(hugeTypeBlocks, [])
  // gstack-timing-ok: separates O(n) inward pointer trimming (< 5 ms locally, < 1,000 ms budget under CI coverage load) from backtracking regex trimming.
  assert.ok(
    hugeTypeMs < 1_000,
    `expected O(n) MIME type trim under 1000 ms, took ${hugeTypeMs.toFixed(1)} ms`,
  )
  assert.deepEqual(unquotedTypeLines, [
    {
      line: 3,
      index: 2,
      text: '  export function fromUnquotedModule() { return 7 }',
    },
  ])
})

test('componentScriptLines preserves Svelte quoted-attribute braces, ignores Vue top-level custom blocks, and classifies Astro static braced script types', () => {
  // Arrange
  const svelteQuotedBraces = [
    `<div title="a {foo("<script>function decoyOne() {}</script>")} b {'<script>function decoyTwo() {}</script>'}" data-s='x {bar(\`<script>function decoyThree() {}</script>\`)}'></div>`,
    '<script>',
    'export function realSvelte() { return 1 }',
    '</script>',
    '<div data-unclosed="a {foo("b")}',
  ]
  const vueCustomBlock = [
    '<docs>',
    '<script>function exampleInsideDocs() {}</script>',
    '</docs>',
    '<i18n lang="json">{"code": "<script>function exampleInsideI18n() {}</script>"}</i18n>',
    '<script setup lang="ts">',
    'export function realVueSetup() { return 2 }',
    '</script>',
  ]
  const astroBracedTypes = [
    '<script type={"application/ld+json"}>',
    '{"url": "https://example.test"}',
    '</script>',
    `<script type={'text/plain'}>`,
    'https://another.example.test',
    '</script>',
    '<script type={"module"}>',
    'export function fromDoubleBracedModule() { return 3 }',
    '</script>',
    '<script type={`module`}>',
    'export function fromTemplateBracedModule() { return 4 }',
    '</script>',
    '<script type={dynamicType()}>',
    'export function fromDynamicType() { return 5 }',
    '</script>',
    '<script type={`text/${sub}`}>',
    'export function fromInterpolatedType() { return 6 }',
    '</script>',
  ]

  // Act
  const svelteLines = componentScriptLines(
    svelteQuotedBraces,
    'src/QuotedBraces.svelte',
  )
  const vueLines = componentScriptLines(vueCustomBlock, 'src/CustomDocs.vue')
  const astroLines = componentScriptLines(
    astroBracedTypes,
    'src/BracedTypes.astro',
  )

  // Assert
  assert.deepEqual(svelteLines, [
    {
      line: 3,
      index: 2,
      text: 'export function realSvelte() { return 1 }',
    },
  ])
  assert.deepEqual(vueLines, [
    {
      line: 6,
      index: 5,
      text: 'export function realVueSetup() { return 2 }',
    },
  ])
  assert.deepEqual(astroLines, [
    {
      line: 8,
      index: 7,
      text: 'export function fromDoubleBracedModule() { return 3 }',
    },
    {
      line: 11,
      index: 10,
      text: 'export function fromTemplateBracedModule() { return 4 }',
    },
    {
      line: 14,
      index: 13,
      text: 'export function fromDynamicType() { return 5 }',
    },
    {
      line: 17,
      index: 16,
      text: 'export function fromInterpolatedType() { return 6 }',
    },
  ])
})
