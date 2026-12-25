// pregate-literal: API_VERSION=1.60 Cycle 0190 introduced SFC support at API 1.60 (VITE_SFC_STOP_MINIMUM_API)
// Value: protects=Cycle 0190 .svelte and .vue SFC browser stop sealing in vite-dev (MCP API 1.60, bundled skill 1.1.6) and Issue #479 follow-ups (configuredBrowserRun.ts < 1 MiB, custom HTML readiness observation & VITE_SETUP_DEADLINE side-effects, debugger regex comment detection, neutral teardown wording, and virtual SFC style walk filtering); fails_when=SFC block containment leaks across <script>/<template>/<style>, Svelte dev <style> HMR ' *{}' accepts a non-top-level </style> or shifts executable citation columns, split Vue/Svelte sub-modules bypass rejection via exact-content shortcut, virtual style modules exhaust walk budgets, or #479 regressions reappear; why_new=Cycle 0190 feature + #479 closure; seam=local HTTP stub servers and in-memory module sources for Vite sealing; no_claim=live Chrome/VS Code CDP debugger execution (covered by Native QA in local:codebook-qa)

import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { CONFIGURED_PROFILE } from '../configuredProfile'
import {
  API_VERSION,
  VITE_RAW_JS_EXTENSIONS,
  VITE_SFC_STOP_MINIMUM_API,
  VITE_SETUP_STEPS,
  VITE_STOP_EXTENSIONS,
} from '../constants'
import { ERROR_RECOVERY, StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { createCommentPositionChecker } from '../utils/isCommentPosition'
import { launchDevelopmentServer } from '../utils/launchDevelopmentServer'
import { ReadinessEntryRecord } from '../utils/readinessEntryRecord'
import {
  normalizeServedMap,
  readViteServedModule,
} from '../utils/readViteServedModule'
import {
  extractScriptBlockLines,
  isLineAllowedBySfcRegion,
  resolveSfcStopRegion,
  scanRuntimeComponentBlocks,
} from '../utils/runtimeComponentScriptRange'
import { sealViteLibraryStop } from '../utils/sealViteLibraryStop'
import { selectViteLibraryCandidate } from '../utils/selectViteLibraryCandidate'
import { selfDeclaredInspectionHint } from '../utils/selfDeclaredInspectionHint'
import {
  isUnsupportedSplitSfcModuleUrl,
  isVirtualSfcStyleRequest,
} from '../utils/sfcServedModuleUrl'
import {
  createSfcScopedBindingRule,
  declarationScopeForStop,
  isPositionAllowedForStop,
  isStopLineBlankOrComment,
  requiredBindingsDeclaredOn,
  resolveSealedSfcStopRegion,
} from '../utils/sfcStopPlacement'
import { sourceMapMappedPositions } from '../utils/sourceMapMappedPositions'
import { verifySvelteStyleHmrMatch } from '../utils/svelteStyleHmrMatch'
import {
  formatReportedContentType,
  verifyCustomHtmlEntry,
} from '../utils/verifyCustomHtmlEntry'
import { verifyViteServedSourceMatch } from '../utils/verifyViteServedSourceMatch'
import { viteModuleUrl } from '../utils/viteModuleUrl'
import { walkViteLibraryModules } from '../utils/walkViteLibraryModules'
import { withSetupDeadlineSideEffects } from '../utils/withSetupDeadlineSideEffects'
import { viteHelp } from '../viteHelp'
import {
  viteSetupDeadlineSentence,
  viteSetupDeadlineText,
} from '../viteRefusals'

import { readBundledSkillFile } from './utils/readBundledSkillFile'
import { removeTestFolder } from './utils/removeTestFolder'

const PROTOCOL_PATH = resolve(__dirname, '../../src/protocol.ts')
const README_PATH = resolve(__dirname, '../../README.md')
const CONFIGURED_BROWSER_RUN_PATH = resolve(
  __dirname,
  '../../src/configuredBrowserRun.ts',
)

/**
 * Encodes a JS body with an inline base64 source map naming one source file and its retained `sourcesContent`.
 * @example inlineSfcModule('export default 1', '/repo/src/App.svelte', '<script>const a = 1</script>')
 */
function inlineSfcModule(
  code: string,
  sourcePath: string,
  sourcesContent: string,
  mappings = 'AAAA',
): string {
  const map = {
    version: 3,
    file: sourcePath,
    sources: [sourcePath],
    sourcesContent: [sourcesContent],
    names: [],
    mappings,
  }
  const encoded = Buffer.from(JSON.stringify(map), 'utf8').toString('base64')
  return `${code}\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${encoded}\n`
}

/**
 * Starts a local loopback HTTP fixture serving static responses by request URL.
 * @example const origin = await startFixture(context, { '/src/App.svelte': 'export default 1' })
 */
async function startFixture(
  context: test.TestContext,
  routes: Record<string, string>,
): Promise<string> {
  const server = createServer((request, response) => {
    const body = routes[request.url ?? '/']
    if (body === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('not found')
      return
    }
    response.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
    })
    response.end(body)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  context.after(async () => {
    server.closeAllConnections()
    await new Promise<void>((done) => server.close(() => done()))
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}`
}

test('runtime SFC scanner preserves exact UTF-16 columns across same-line multi-block, CRLF, multiline tags, raw </script>, Svelte mustaches, and Vue nested <template>', () => {
  // Arrange: same-line multi-block Svelte file
  const sameLine =
    '<script>const a = 1</script><script module>const b = 2</script><button>{a}</button>'
  // Arrange: CRLF + multiline opening tag + raw `// </script>` closing rule
  const crlfAndRawClose = [
    '<script',
    '  lang="ts">',
    '  const x = 1',
    '  // </script>',
    '  const afterClose = 2',
    '<p>{x}</p>',
  ].join('\r\n')
  // Arrange: Svelte mustache with template literal containing fake `<script>` and `</style>`
  const svelteMustache = [
    '<script>',
    '  let n = 1',
    '</script>',
    '<p>{`${"<script>fake</script></style>"}`}</p>',
    '<style>',
    '  p { color: red; }',
    '</style>',
  ].join('\n')
  // Arrange: Vue SFC with nested `<template v-if>` and external `<script src>`
  const vueNested = [
    '<template>',
    '  <template v-if="ok"><span>{{ "<script>fake</script>" }}</span></template>',
    '</template>',
    '<script setup lang="ts">',
    'const count = 0',
    '</script>',
    '<style scoped>',
    'span { color: blue; }',
    '</style>',
  ].join('\n')
  const externalScript = '<script src="./logic.ts"></script>\n<p>hi</p>\n'

  // Act
  const block1Hit = resolveSfcStopRegion(sameLine, 'src/Multi.svelte', 1, 10)
  const block2Hit = resolveSfcStopRegion(sameLine, 'src/Multi.svelte', 1, 46)
  const templateHit = resolveSfcStopRegion(sameLine, 'src/Multi.svelte', 1, 66)
  const ambiguousTagHit = resolveSfcStopRegion(
    sameLine,
    'src/Multi.svelte',
    1,
    1,
  )
  const crlfScan = scanRuntimeComponentBlocks(
    crlfAndRawClose,
    'src/Crlf.svelte',
  )
  const mustacheScan = scanRuntimeComponentBlocks(
    svelteMustache,
    'src/Mustache.svelte',
  )
  const vueScriptHit = resolveSfcStopRegion(vueNested, 'src/Nested.vue', 5, 1)
  const vueStyleHit = resolveSfcStopRegion(vueNested, 'src/Nested.vue', 8, 1)
  const vueTemplateHit = resolveSfcStopRegion(vueNested, 'src/Nested.vue', 2, 5)
  const externalHit = resolveSfcStopRegion(externalScript, 'src/Ext.vue', 1, 5)

  // Assert
  assert.equal(block1Hit.kind, 'script')
  assert.equal(block1Hit.block.startColumn, 9)
  assert.equal(block1Hit.block.endColumnExclusive, 20)
  assert.equal(block2Hit.kind, 'script')
  assert.equal(block2Hit.block.startColumn, 44)
  assert.equal(block2Hit.block.endColumnExclusive, 55)
  assert.equal(templateHit.kind, 'template')
  assert.equal(ambiguousTagHit.kind, 'ambiguous')

  assert.equal(crlfScan.ambiguous, false)
  assert.equal(crlfScan.blocks.length, 1)
  assert.equal(crlfScan.blocks[0]!.tagStartLine, 1)
  assert.equal(crlfScan.blocks[0]!.startLine, 2)
  assert.equal(crlfScan.blocks[0]!.endLine, 4)

  assert.equal(mustacheScan.ambiguous, false)
  assert.deepEqual(
    mustacheScan.blocks.map((block) => block.kind),
    ['script', 'style'],
  )

  assert.equal(vueScriptHit.kind, 'script')
  assert.equal(vueScriptHit.block.startLine, 4)
  assert.equal(vueScriptHit.block.endLine, 6)
  assert.equal(vueStyleHit.kind, 'style')
  assert.equal(vueTemplateHit.kind, 'template')
  assert.equal(externalHit.kind, 'ambiguous')
  assert.match(externalHit.reason, /external <script src="\.\.\.">/)

  const extracted = extractScriptBlockLines(
    sameLine.split('\n'),
    block1Hit.block,
  )
  assert.equal(extracted[0], '        const a = 1')
})

test('runtime SFC scanner handles Svelte 5 blocks/expressions, case-sensitive tags, nested styles, Vue custom blocks, static script attrs, bounded recursion, and self-closing edge syntax', () => {
  // Arrange: Svelte 5 inline arrow handler, backtick attribute, mustache regex/division, `{#if}`/`{/if}`/`{#each}`/`{/each}`/`{:else if}`/`{@html}`/`c++ / 2`, compound & >32-char tag names, capitalized `<Script>`/`<Style>` components, `<svelte:head>` with `{#if}`, static `generics` attr, empty HTML5 comments, and \r comment in mustache
  const complexSvelte = [
    '<!--><!---><script lang="ts" generics="T extends Record<string, \'{\'>" data-note="from src dir">',
    '  let html = ""',
    '  let count = 0',
    '  const decoy = "</SCRIPT><style>p{}</style><script>"',
    '  const decoySlash = "</script/>"',
    '</script>',
    '<svelte:head>',
    '  {#if count > 0}<title>Hi</title>{/if}',
    '  <style>body { margin: 0; }</style>',
    '  <script type="application/ld+json">{"a":1}</script>',
    '</svelte:head>',
    '<Script>component</Script>',
    '<Style>component</Style>',
    '<Dialog.Root label="<style>fake</style>">',
    "  <VeryLongComponentNameExceedingThirtyTwoChars title={`User's profile`} class=\"a {'<script>fake</script>'}\">",
    '    {#if /[\'"]/.test(html)}',
    "      <button onclick={() => { if (count > 0) /<script>/.test(html); html = '<style>p{}</style>' }}>",
    "        {/}/.test(html) ? '<style>b</style>' : html.replace(/'/g, '')}",
    '        {count++ / 2}',
    '      </button>',
    '    {:else if /}/.test("<style>")}',
    '      {@html /}<script>/.source}',
    '    {/if}',
    '    {#each [1] as item}<span>{item}</span>{/each}',
    '  </VeryLongComponentNameExceedingThirtyTwoChars>',
    '</Dialog.Root>',
    '  <style>',
    '    button { color: green; }',
    '  </style>',
  ].join('\n')
  const singleLineBlockBypass =
    '<div>{#if ok}hi{/if}</div><style>p { color: red }</style><div>ok</div>}'
  const nestedStyleSvelte = [
    '<script>let a = 1</script>',
    '<div><style>button { color: blue; }</style></div>',
  ].join('\n')
  const crMustacheComment =
    '<script>let a = 1</script>\r<p>{// cr comment\ra}</p>\r<style>p{}</style>'
  const vueWithCustomAndUnquoted = [
    '<docs>',
    'Use <script setup> in components.',
    '</docs>',
    '<i18n lang="json">',
    '{"en": {"note": "see <style> docs"}}',
    '</i18n>',
    '<template>',
    '  <template v-if=ok/>',
    '  <span>{{ a < b ? "</template>" : /}}/.test(s) }}</span>',
    '  <span>{{ count++ / 2 }}</span>',
    '</template>',
    '  <script setup lang="ts">',
    '    const a = 1',
    '  </script>',
  ].join('\n')
  const tightSrcAttr = '<script lang="ts"src="./ext.ts"></script>\n<p>x</p>'
  const deepNestedTemplate = `<script>let x = 1</script>\n<p>{${'`${'.repeat(90)}1${'}`'.repeat(90)}}</p>`
  const trailingWhitespaceStyle =
    '<script>let a = 1</script>\n<style>\n  p { color: red }\n</style>   \n<p>{a}</p>\n'

  // Act
  const complexScan = scanRuntimeComponentBlocks(
    complexSvelte,
    'src/Complex.SVELTE',
  )
  const indentedStyleHit = resolveSfcStopRegion(
    complexSvelte,
    'src/Complex.SVELTE',
    27,
    1,
  )
  const capitalStyleComponentHit = resolveSfcStopRegion(
    complexSvelte,
    'src/Complex.SVELTE',
    13,
    1,
  )
  const singleLineBypassHit = resolveSfcStopRegion(
    singleLineBlockBypass,
    'src/Bypass.svelte',
    1,
    38,
  )
  const nestedStyleScan = scanRuntimeComponentBlocks(
    nestedStyleSvelte,
    'src/NestedStyle.svelte',
  )
  const nestedStyleHmr = verifySvelteStyleHmrMatch({
    retained: nestedStyleSvelte.replace('</style>', ' *{}</style>'),
    sourceText: nestedStyleSvelte,
    realPath: '/repo/src/NestedStyle.svelte',
    citationRange: { startLine: 1, endLine: 1 },
  })
  const scriptStringDecoyHmr = verifySvelteStyleHmrMatch({
    retained: complexSvelte.replace(
      '</SCRIPT><style>p{}</style><script>',
      '</SCRIPT><style>p{} *{}</style><script>',
    ),
    sourceText: complexSvelte,
    realPath: '/repo/src/Complex.svelte',
    citationRange: { startLine: 2, endLine: 2 },
  })
  const crScan = scanRuntimeComponentBlocks(
    crMustacheComment,
    'src/CrComment.svelte',
  )
  const vueScan = scanRuntimeComponentBlocks(
    vueWithCustomAndUnquoted,
    'src/Interp.VUE',
  )
  const indentedVueScriptHit = resolveSfcStopRegion(
    vueWithCustomAndUnquoted,
    'src/Interp.VUE',
    12,
    1,
  )
  const tightSrcHit = resolveSfcStopRegion(tightSrcAttr, 'src/Tight.vue', 1, 10)
  const deepNestedScan = scanRuntimeComponentBlocks(
    deepNestedTemplate,
    'src/Deep.svelte',
  )
  const trailingStyleWsHit = resolveSfcStopRegion(
    trailingWhitespaceStyle,
    'src/TrailWs.svelte',
    4,
    10,
  )

  // Assert
  assert.equal(complexScan.ambiguous, false)
  assert.deepEqual(
    complexScan.blocks.map((block) => ({
      kind: block.kind,
      hasSrcAttr: block.hasSrcAttr,
    })),
    [
      { kind: 'script', hasSrcAttr: false },
      { kind: 'style', hasSrcAttr: false },
    ],
  )
  assert.equal(indentedStyleHit.kind, 'style')
  assert.equal(capitalStyleComponentHit.kind, 'template')
  assert.equal(singleLineBypassHit.kind, 'style')
  assert.equal(nestedStyleScan.ambiguous, false)
  assert.deepEqual(
    nestedStyleScan.blocks.map((block) => block.kind),
    ['script'],
  )
  assert.deepEqual(nestedStyleHmr, {
    kind: 'mismatch',
    reason: 'unverified-transform',
  })
  assert.deepEqual(scriptStringDecoyHmr, {
    kind: 'mismatch',
    reason: 'unverified-transform',
  })
  assert.equal(crScan.ambiguous, false)
  assert.deepEqual(
    crScan.blocks.map((block) => block.kind),
    ['script', 'style'],
  )
  assert.equal(vueScan.ambiguous, false)
  assert.deepEqual(
    vueScan.blocks.map((block) => block.kind),
    ['script'],
  )
  assert.equal(indentedVueScriptHit.kind, 'script')
  assert.equal(tightSrcHit.kind, 'ambiguous')
  assert.match(tightSrcHit.reason, /external <script src="\.\.\.">/)
  assert.equal(deepNestedScan.ambiguous, true)
  assert.equal(trailingStyleWsHit.kind, 'style')

  // Codex final-range regressions: nested styles excluded from breakpoint placement AND HMR, conditional `{#if}<style>` excluded from HMR, Vue `</SCRIPT>` case-insensitive close, implicit `<li>` end tags, `<textarea><i></textarea>` RCDATA, and CRLF backslash line continuation in JS strings
  const nestedStyleWithButton = [
    '<script>let n = 0</script>',
    '<div>',
    '  <style>',
    '    button { color: blue; }',
    '  </style>',
    '  <button onclick={() => (n += 1)}>Click</button>',
    '</div>',
  ].join('\n')
  const nestedStyleCssHit = resolveSfcStopRegion(
    nestedStyleWithButton,
    'src/NestedCss.svelte',
    4,
    5,
  )
  const conditionalStyleSvelte = [
    '<script>let n = true</script>',
    '{#if n}<style>body { color: red; }</style>{/if}',
  ].join('\n')
  const conditionalStyleHmr = verifySvelteStyleHmrMatch({
    retained: conditionalStyleSvelte.replace('</style>', ' *{}</style>'),
    sourceText: conditionalStyleSvelte,
    realPath: '/repo/src/CondStyle.svelte',
    citationRange: { startLine: 1, endLine: 1 },
  })
  const conditionalStyleHit = resolveSfcStopRegion(
    conditionalStyleSvelte,
    'src/CondStyle.svelte',
    2,
    18,
  )
  const vueUppercaseClose = [
    '<script>const a = 1</SCRIPT>',
    '<template><button @click="go">Go</button></template>',
    '<script setup>const go = () => a</script>',
  ].join('\n')
  const vueTemplateAfterUpperClose = resolveSfcStopRegion(
    vueUppercaseClose,
    'src/UpperClose.vue',
    2,
    12,
  )
  const implicitListSvelte = [
    '<ul><li>one<li>two</ul>',
    '<script>let a = 1</script>',
    '<style>li { color: red; }</style>',
  ].join('\n')
  const implicitListHmr = verifySvelteStyleHmrMatch({
    retained: implicitListSvelte.replace('</style>', ' *{}</style>'),
    sourceText: implicitListSvelte,
    realPath: '/repo/src/ImplicitList.svelte',
    citationRange: { startLine: 2, endLine: 2 },
  })
  const textareaMarkupSvelte = [
    '<script>let a = 1</script>',
    '<textarea><i></textarea>',
    '<style>textarea { width: 100%; }</style>',
  ].join('\n')
  const textareaHmr = verifySvelteStyleHmrMatch({
    retained: textareaMarkupSvelte.replace('</style>', ' *{}</style>'),
    sourceText: textareaMarkupSvelte,
    realPath: '/repo/src/Textarea.svelte',
    citationRange: { startLine: 1, endLine: 1 },
  })
  const crlfEscapedStringSvelte =
    '<script>let s = ""</script>\r\n<button onclick={() => (s = "a\\\r\nb")}>Go</button>\r\n<style>button { color: red; }</style>\r\n'
  const crlfEscapedScan = scanRuntimeComponentBlocks(
    crlfEscapedStringSvelte,
    'src/CrlfEscape.svelte',
  )

  assert.equal(nestedStyleCssHit.kind, 'style')
  assert.deepEqual(conditionalStyleHmr, {
    kind: 'mismatch',
    reason: 'unverified-transform',
  })
  assert.equal(conditionalStyleHit.kind, 'style')
  assert.equal(vueTemplateAfterUpperClose.kind, 'template')
  assert.deepEqual(implicitListHmr, { kind: 'verified-svelte-hmr' })
  assert.deepEqual(textareaHmr, { kind: 'verified-svelte-hmr' })
  assert.equal(crlfEscapedScan.ambiguous, false)
  assert.deepEqual(
    crlfEscapedScan.blocks.map((block) => block.kind),
    ['script', 'style'],
  )
})

test('Svelte dev <style> HMR verifier accepts exact 4-byte insertion at confirmed top-level </style> and rejects spoofed </style> inside <script> or shifted same-line executable code', async () => {
  // Arrange
  const normalSvelte = [
    '<script>',
    '  let count = 0',
    '  function inc() {',
    '    count += 1',
    '  }',
    '</script>',
    '<button onclick={inc}>{count}</button>',
    '<style>',
    '  button { color: red; }',
    '</style>',
  ].join('\n')
  const normalRetained = normalSvelte.replace('</style>', ' *{}</style>')

  const spoofedScript = [
    '<style>p { color: red; }</style>',
    '<script>',
    '  const marker = "</style>"',
    '</script>',
  ].join('\n')
  const spoofedIdx = spoofedScript.lastIndexOf('</style>')
  const spoofedRetained =
    spoofedScript.slice(0, spoofedIdx) +
    ' *{}' +
    spoofedScript.slice(spoofedIdx)

  const sameLineTrailingCode =
    '<style>p { color: red; }</style><script>const x = 1</script>'
  const sameLineRetained = sameLineTrailingCode.replace(
    '</style>',
    ' *{}</style>',
  )

  // Act
  const normalWholeFileCitation = verifySvelteStyleHmrMatch({
    retained: normalRetained,
    sourceText: normalSvelte,
    realPath: '/repo/src/Counter.svelte',
    citationRange: { startLine: 1, endLine: 10 },
  })
  const spoofedResult = verifySvelteStyleHmrMatch({
    retained: spoofedRetained,
    sourceText: spoofedScript,
    realPath: '/repo/src/Spoof.svelte',
    citationRange: { startLine: 2, endLine: 4 },
  })
  const sameLineShifted = verifySvelteStyleHmrMatch({
    retained: sameLineRetained,
    sourceText: sameLineTrailingCode,
    realPath: '/repo/src/Inline.svelte',
    citationRange: { startLine: 1, endLine: 1 },
  })
  const vueRejected = await verifyViteServedSourceMatch({
    retained: normalRetained,
    sourceText: normalSvelte,
    javascript: 'export default 1',
    sourceCount: 1,
    mappings: 'AAAA',
    modulePath: '/src/Counter.vue',
    realPath: '/repo/src/Counter.vue',
    citationRange: { startLine: 1, endLine: 10 },
    allowSvelteHmr: true,
  })
  const packedRejected = await verifyViteServedSourceMatch({
    retained: normalRetained,
    sourceText: normalSvelte,
    javascript: 'export default 1',
    sourceCount: 1,
    mappings: 'AAAA',
    modulePath: '/@fs/repo/packages/ui/src/Counter.svelte',
    realPath: '/repo/packages/ui/src/Counter.svelte',
    citationRange: { startLine: 1, endLine: 10 },
    allowSvelteHmr: false,
  })

  // Assert
  assert.deepEqual(normalWholeFileCitation, { kind: 'verified-svelte-hmr' })
  assert.deepEqual(spoofedResult, {
    kind: 'mismatch',
    reason: 'unverified-transform',
  })
  assert.deepEqual(sameLineShifted, {
    kind: 'mismatch',
    reason: 'citation-line-shifted',
  })
  assert.deepEqual(vueRejected, {
    kind: 'mismatch',
    reason: 'unverified-transform',
  })
  assert.deepEqual(packedRejected, {
    kind: 'mismatch',
    reason: 'unverified-transform',
  })
})

test('readViteServedModule seals direct .svelte with dev <style> HMR and .vue SFCs, while refusing split sub-modules and .astro', async (context) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-sfc-app-')),
  )
  context.after(() => removeTestFolder(root))
  const svelteSource = [
    '<script lang="ts">',
    '  let count = 0',
    '  function inc() { count += 1 }',
    '</script>',
    '<button onclick={inc}>{count}</button>',
    '<style>',
    '  button { color: blue; }',
    '</style>',
    '',
  ].join('\n')
  const vueSource = [
    '<script setup lang="ts">',
    'const label = "ready"',
    '</script>',
    '<template><p>{{ label }}</p></template>',
    '',
  ].join('\n')
  const svelteAbs = join(root, 'Counter.svelte')
  const vueAbs = join(root, 'Badge.vue')
  const upperSvelteAbs = join(root, 'Upper.SVELTE')
  const upperVueAbs = join(root, 'Upper.VUE')
  const astroAbs = join(root, 'Page.astro')
  const shiftedSvelteSource =
    '<style>p { color: red; }</style><script>let count = 1</script>\n'
  const shiftedSvelteAbs = join(root, 'Shifted.svelte')
  await writeFile(svelteAbs, svelteSource, 'utf8')
  await writeFile(vueAbs, vueSource, 'utf8')
  await writeFile(upperSvelteAbs, svelteSource, 'utf8')
  await writeFile(upperVueAbs, vueSource, 'utf8')
  await writeFile(astroAbs, '---\nconst x = 1\n---\n<p>{x}</p>\n', 'utf8')
  await writeFile(shiftedSvelteAbs, shiftedSvelteSource, 'utf8')

  const vueWithHmrAbs = join(root, 'HmrVue.vue')
  await writeFile(
    vueWithHmrAbs,
    `${vueSource}<style>p { color: red; }</style>\n`,
    'utf8',
  )
  const vueWithHmrSource = `${vueSource}<style>p { color: red; }</style>\n`

  const origin = await startFixture(context, {
    '/Counter.svelte': inlineSfcModule(
      'export default function Counter() {}',
      '/Counter.svelte',
      svelteSource.replace('</style>', ' *{}</style>'),
    ),
    '/Badge.vue': inlineSfcModule(
      'export default { name: "Badge" }',
      '/Badge.vue',
      vueSource,
    ),
    '/Upper.SVELTE': inlineSfcModule(
      'export default function Upper() {}',
      '/Upper.SVELTE',
      svelteSource.replace('</style>', ' *{}</style>'),
    ),
    '/Upper.VUE': inlineSfcModule(
      'export default { name: "UpperVue" }',
      '/Upper.VUE',
      vueSource,
    ),
    '/Shifted.svelte': inlineSfcModule(
      'export default function Shifted() {}',
      '/Shifted.svelte',
      shiftedSvelteSource.replace('</style>', ' *{}</style>'),
    ),
    '/HmrVue.vue': inlineSfcModule(
      'export default { name: "HmrVue" }',
      '/HmrVue.vue',
      vueWithHmrSource.replace('</style>', ' *{}</style>'),
    ),
  })

  // Act
  const svelteSealed = await readViteServedModule(
    root,
    origin,
    { path: 'Counter.svelte', hash: sha256(svelteSource), line: 3, column: 3 },
    new AbortController().signal,
    'Counter.svelte',
    8,
  )
  const vueSealed = await readViteServedModule(
    root,
    origin,
    { path: 'Badge.vue', hash: sha256(vueSource), line: 2, column: 1 },
    new AbortController().signal,
    'Badge.vue',
    4,
  )
  const upperSvelteSealed = await readViteServedModule(
    root,
    origin,
    { path: 'Upper.SVELTE', hash: sha256(svelteSource), line: 3, column: 3 },
    new AbortController().signal,
    'Upper.SVELTE',
    8,
  )
  const upperVueSealed = await readViteServedModule(
    root,
    origin,
    { path: 'Upper.VUE', hash: sha256(vueSource), line: 2, column: 1 },
    new AbortController().signal,
    'Upper.VUE',
    4,
  )
  const svelteUrl = await viteModuleUrl(root, 'Counter.svelte', origin)
  const vueUrl = await viteModuleUrl(root, 'Badge.vue', origin)

  // Assert
  assert.equal(svelteUrl.url, `${origin}/Counter.svelte`)
  assert.equal(vueUrl.url, `${origin}/Badge.vue`)
  assert.equal(svelteSealed.bundle.source, svelteSource)
  assert.equal(vueSealed.bundle.source, vueSource)
  assert.equal(upperSvelteSealed.bundle.source, svelteSource)
  assert.equal(upperVueSealed.bundle.source, vueSource)
  // Negative sealing checks via readViteServedModule and normalizeServedMap
  await assert.rejects(
    readViteServedModule(
      root,
      origin,
      {
        path: 'Page.astro',
        hash: sha256('---\nconst x = 1\n---\n<p>{x}</p>\n'),
        line: 2,
        column: 1,
      },
      new AbortController().signal,
      'Page.astro',
      2,
    ),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'VITE_SEAL_FAILED',
  )
  await assert.rejects(
    readViteServedModule(
      root,
      origin,
      {
        path: 'Shifted.svelte',
        hash: sha256(shiftedSvelteSource),
        line: 1,
        column: 41,
      },
      new AbortController().signal,
      'Shifted.svelte',
      1,
    ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'VITE_SEAL_FAILED' &&
      /Svelte dev <style> HMR shift/.test(error.message),
  )
  await assert.rejects(
    readViteServedModule(
      root,
      origin,
      {
        path: 'HmrVue.vue',
        hash: sha256(vueWithHmrSource),
        line: 2,
        column: 1,
      },
      new AbortController().signal,
      'HmrVue.vue',
      5,
    ),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'VITE_SEAL_FAILED',
  )
  await assert.rejects(
    normalizeServedMap(
      inlineSfcModule('export default {}', '/Badge.vue', vueSource),
      {
        realPath: vueAbs,
        url: `${origin}/Badge.vue?vue&type=script&lang.tsx`,
      },
      vueSource,
      root,
      (reason) => {
        throw new StudyError('VITE_SEAL_FAILED', reason)
      },
      { citationRange: { startLine: 2, endLine: 4 }, allowSvelteHmr: true },
    ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'VITE_SEAL_FAILED' &&
      /split single-file component sub-module/.test(error.message),
  )
  // URL parser resilience: malformed URLs, percent-encoded extensions, uppercase, and duplicate type params
  assert.equal(
    isUnsupportedSplitSfcModuleUrl('/Badge.vue?vue&type=script&lang.tsx'),
    true,
  )
  assert.equal(
    isUnsupportedSplitSfcModuleUrl('/Badge.vue?vue&type=template&lang.pug'),
    true,
  )
  assert.equal(
    isUnsupportedSplitSfcModuleUrl('/Badge%2Evue?vue&type=script&lang.tsx'),
    true,
  )
  assert.equal(
    isUnsupportedSplitSfcModuleUrl(
      '/dir%ZZ/Badge%2Evue?vue&type=script&lang.tsx',
    ),
    true,
  )
  assert.equal(
    isVirtualSfcStyleRequest('/dir%ZZ/Card%2Evue?vue&type=style&index=0'),
    true,
  )
  assert.equal(
    isUnsupportedSplitSfcModuleUrl('/Badge.VUE?vue&type=script'),
    true,
  )
  assert.equal(isUnsupportedSplitSfcModuleUrl('/Badge.vue?t=99&v=abc'), false)
  assert.equal(isUnsupportedSplitSfcModuleUrl('http://[invalid'), false)
  assert.equal(
    isVirtualSfcStyleRequest(
      '/Card.vue?t=123&type=style&index=0&scoped=1&vue&lang.css',
    ),
    true,
  )
  assert.equal(
    isVirtualSfcStyleRequest('/Card.svelte?svelte&type=style&lang.css'),
    true,
  )
  assert.equal(
    isVirtualSfcStyleRequest('/Card.SVELTE?svelte&type=style&lang.css'),
    true,
  )
  assert.equal(
    isVirtualSfcStyleRequest('/Card.vue?vue&type=script&lang.tsx'),
    false,
  )
  assert.equal(
    isVirtualSfcStyleRequest('/Card.vue?vue&type=style&type=script'),
    false,
  )
  assert.equal(
    isVirtualSfcStyleRequest('/Card.vue?vue&type=script&type=style'),
    true,
  )
  assert.equal(isVirtualSfcStyleRequest('http://[invalid'), false)
})

test('workspace library sealing accepts direct unpacked .svelte HMR, rejects split ?vue&type=script sub-modules before exact shortcut, keeps packed libraries strict, and skips virtual style modules before walk budget', async (context) => {
  // Arrange
  const repoRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-sfc-lib-')),
  )
  context.after(() => removeTestFolder(repoRoot))
  const appRoot = join(repoRoot, 'apps', 'demo')
  const libRoot = join(repoRoot, 'packages', 'ui')
  const sveltePath = join(libRoot, 'src', 'Counter.svelte')
  const vuePath = join(libRoot, 'src', 'Split.vue')
  await mkdir(join(appRoot, 'src'), { recursive: true })
  await mkdir(join(libRoot, 'src'), { recursive: true })

  const svelteSource = [
    '<script>',
    '  let n = 0',
    '</script>',
    '<p>{n}</p>',
    '<style>p { color: red; }</style>',
  ].join('\n')
  const vueSource = [
    '<script lang="tsx">',
    'export const x = 1',
    '</script>',
    '<template><div /></template>',
  ].join('\n')
  await writeFile(sveltePath, svelteSource, 'utf8')
  await writeFile(vuePath, vueSource, 'utf8')

  const fsPrefix = sveltePath.startsWith('/') ? '/@fs' : '/@fs/'
  const svelteUrl = `${fsPrefix}${sveltePath.replaceAll('\\', '/')}`
  const vueSplitUrl = `${fsPrefix}${vuePath.replaceAll('\\', '/')}?vue&type=script&lang.tsx`

  const svelteServed = inlineSfcModule(
    'export default function Counter() {}',
    svelteUrl,
    svelteSource.replace('</style>', ' *{}</style>'),
    'AACA',
  )
  const vueSplitServed = inlineSfcModule(
    'export const x = 1',
    `${fsPrefix}${vuePath.replaceAll('\\', '/')}`,
    vueSource,
    'AACA',
  )

  const origin = await startFixture(context, {
    [svelteUrl]: svelteServed,
    [vueSplitUrl]: vueSplitServed,
  })
  const library = {
    name: '@demo/ui',
    folder: libRoot,
    realFolder: libRoot,
  }
  const servedMap: Record<string, string> = {
    [svelteUrl]: svelteServed,
    [vueSplitUrl]: vueSplitServed,
  }
  const makeSource = (modules: string[]) => ({
    list: async () => ({ modules, optimizedLibrary: false }),
    read: async (modulePath: string) => {
      const text = servedMap[modulePath]
      if (text === undefined) throw new Error(`missing ${modulePath}`)
      return text
    },
  })

  // Act 1: direct unpacked .svelte library seals end-to-end through select + sealViteLibraryStop
  const directSealed = await sealViteLibraryStop({
    appRoot,
    packageRootRelative: 'apps/demo',
    library,
    repositoryRoot: repoRoot,
    source: {
      path: 'packages/ui/src/Counter.svelte',
      hash: sha256(svelteSource),
      line: 2,
      column: 3,
    },
    citationEndLine: 5,
    ownedOrigin: origin,
    moduleSource: makeSource([svelteUrl]),
    signal: new AbortController().signal,
  })

  // Act 2: packed library MUST keep strict exact equality and reject ' *{}' end-to-end through sealViteLibraryStop
  const packedSelection = await selectViteLibraryCandidate({
    source: makeSource([svelteUrl]),
    stop: {
      realPath: sveltePath,
      text: svelteSource,
      line: 2,
      citationEndLine: 5,
    },
    ownedOrigin: origin,
    appRoot,
    allowDirectSvelteHmr: false,
  })
  await assert.rejects(
    sealViteLibraryStop({
      appRoot,
      packageRootRelative: 'apps/demo',
      library,
      repositoryRoot: repoRoot,
      source: {
        path: 'packages/ui/src/Counter.svelte',
        hash: sha256(svelteSource),
        line: 2,
        column: 3,
      },
      citationEndLine: 5,
      ownedOrigin: origin,
      moduleSource: makeSource([svelteUrl]),
      signal: new AbortController().signal,
      packed: { revision: 'abc1234' },
    }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'VITE_SEAL_FAILED' &&
      error.details?.reason === 'library-build-stale' &&
      error.details?.sideEffects === 'partial',
  )
  // Act 2b: unpacked direct .svelte library whose citation intersects a same-line `</style><script>` shift is refused as `unverified-transform` through sealViteLibraryStop
  const shiftedLibPath = join(libRoot, 'src', 'ShiftedLib.svelte')
  const shiftedLibSource =
    '<style>p { color: red; }</style><script>let m = 1</script>\n'
  await writeFile(shiftedLibPath, shiftedLibSource, 'utf8')
  const shiftedLibUrl = `${fsPrefix}${shiftedLibPath.replaceAll('\\', '/')}`
  const shiftedLibServed = inlineSfcModule(
    'export default function ShiftedLib() {}',
    shiftedLibUrl,
    shiftedLibSource.replace('</style>', ' *{}</style>'),
    'AAAA',
  )
  servedMap[shiftedLibUrl] = shiftedLibServed
  await assert.rejects(
    sealViteLibraryStop({
      appRoot,
      packageRootRelative: 'apps/demo',
      library,
      repositoryRoot: repoRoot,
      source: {
        path: 'packages/ui/src/ShiftedLib.svelte',
        hash: sha256(shiftedLibSource),
        line: 1,
        column: 41,
      },
      citationEndLine: 1,
      ownedOrigin: origin,
      moduleSource: makeSource([shiftedLibUrl]),
      signal: new AbortController().signal,
    }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'VITE_SEAL_FAILED' &&
      error.details?.reason === 'library-build-unmapped' &&
      error.details?.cause === 'unverified-transform',
  )

  // Act 3: split ?vue&type=script&lang.tsx MUST be rejected BEFORE exact-content shortcut
  const splitVueSelection = await selectViteLibraryCandidate({
    source: makeSource([vueSplitUrl]),
    stop: {
      realPath: vuePath,
      text: vueSource,
      line: 2,
      citationEndLine: 4,
    },
    ownedOrigin: origin,
    appRoot,
    allowDirectSvelteHmr: false,
  })

  // Act 4: virtual SFC style chunks skipped BEFORE walk budget accounting (moduleLimitCount: 2 fits entry + real Counter.svelte despite 3 virtual style chunks)
  const transformedUrls: string[] = []
  const walked = await walkViteLibraryModules(
    {
      transformRequest: async (url) => {
        transformedUrls.push(url)
        return { code: 'export {}' }
      },
      moduleGraph: {
        getModuleByUrl: (url) =>
          url === '/src/main.ts'
            ? {
                file: join(appRoot, 'src', 'main.ts'),
                staticImportedUrls: new Set([
                  `${svelteUrl}?svelte&type=style&lang.css`,
                  `${svelteUrl}?type=style&svelte&lang.scss`,
                  `${fsPrefix}${vuePath.replaceAll('\\', '/')}?vue&type=style&index=0&scoped=1&lang.css`,
                  svelteUrl,
                ]),
              }
            : { file: sveltePath, staticImportedUrls: new Set() },
      },
    },
    { entries: ['/src/main.ts'], libraryFolder: libRoot },
    { moduleLimitCount: 2, codeLimitBytes: 64_000, deadlineMs: 5_000 },
  )

  // Assert
  assert.equal(directSealed.bundle.source, svelteSource)
  assert.deepEqual(packedSelection, {
    kind: 'refused',
    facts: { reason: 'library-build-stale' },
  })
  assert.deepEqual(splitVueSelection, {
    kind: 'refused',
    facts: { reason: 'library-build-unmapped', cause: 'unverified-transform' },
  })
  assert.deepEqual(walked, {
    modules: [svelteUrl],
    optimizedLibrary: false,
  })
  assert.deepEqual(transformedUrls, ['/src/main.ts', svelteUrl])
})

test('SFC stop region containment enforces <script> vs <template> boundaries, refuses <style>/external-src, pre-filters sourceMapMappedPositions on shared lines, scopes declarations/hints, and prevents incomplete-map fallback from sliding into markup', () => {
  // Arrange
  const sfcSource = [
    '<script>',
    '  const total = 1',
    '  // trailing comment inside script',
    '</script>',
    '<template>',
    '  const fake = 2',
    '  <!-- a --> <button>{total}</button> <!-- b -->',
    '  <!-- a -->   <!-- b -->',
    '</template>',
    '<style>',
    '  button { color: red; }',
    '</style>',
  ].join('\n')
  const rawScan = {
    complete: true,
    positions: [
      { line: 2, column: 3 },
      { line: 6, column: 3 },
      { line: 7, column: 14 },
    ],
  }

  // Act & Assert 1: <style> and external <script src> stops refused with VITE_SEAL_FAILED
  assert.throws(
    () =>
      resolveSealedSfcStopRegion({
        sourcePath: 'src/Card.vue',
        sourceText: sfcSource,
        declared: { line: 11, column: 3 },
        citationEndLine: 12,
        hasLibraryState: false,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'VITE_SEAL_FAILED' &&
      /inside a <style> block/.test(error.message),
  )
  assert.throws(
    () =>
      resolveSealedSfcStopRegion({
        sourcePath: 'src/Ext.vue',
        sourceText: '<script src="./logic.ts"></script>\n<p>hi</p>\n',
        declared: { line: 1, column: 10 },
        citationEndLine: 1,
        hasLibraryState: false,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'VITE_SEAL_FAILED' &&
      /external <script src="\.\.\.">/.test(error.message),
  )

  // Act & Assert 2: <script> stop filters out <template> positions, clamps binding rule to line 3 (excluding empty </script> on line 4)
  const scriptState = resolveSealedSfcStopRegion({
    sourcePath: 'src/Card.vue',
    sourceText: sfcSource,
    declared: { line: 2, column: 3 },
    citationEndLine: 8,
    hasLibraryState: false,
  })
  assert.equal(scriptState.sfcRegion?.kind, 'script')
  assert.equal(scriptState.effectiveCitationEndLine, 3)
  assert.equal(isLineAllowedBySfcRegion(scriptState.sfcRegion, 4), false)
  const filteredScriptScan = {
    complete: rawScan.complete,
    positions: rawScan.positions.filter((pos) =>
      scriptState.positionFilter!(pos.line, pos.column),
    ),
  }
  assert.deepEqual(filteredScriptScan.positions, [{ line: 2, column: 3 }])
  const scriptRule = createSfcScopedBindingRule(
    2,
    { endLine: 8 },
    filteredScriptScan,
    2,
    scriptState.sfcRegion,
  )
  assert.equal(scriptRule.accepts(2), true)
  assert.equal(scriptRule.accepts(4), false)
  assert.equal(scriptRule.accepts(6), false)
  assert.match(
    scriptRule.refusal(6) ?? '',
    /outside the declared SFC script block/,
  )

  // Act & Assert 3: oversized-map incomplete fallback does not treat <template> lines as script code, and non-greedy comment strip preserves template code between two HTML comments
  const scriptStopStub = {
    bundle: { source: sfcSource } as never,
    sfcRegion: scriptState.sfcRegion,
    sourceLines: scriptState.sourceLines,
  }
  assert.equal(isStopLineBlankOrComment(scriptStopStub, 2), false)
  assert.equal(isStopLineBlankOrComment(scriptStopStub, 3), true)
  assert.equal(isStopLineBlankOrComment(scriptStopStub, 4), true)
  assert.equal(isStopLineBlankOrComment(scriptStopStub, 7), true)
  assert.equal(isPositionAllowedForStop(scriptStopStub, 2, 3), true)
  assert.equal(isPositionAllowedForStop(scriptStopStub, 7, 14), false)

  // Act & Assert 4: <template> stop rejects single-line/empty-boundary <script> lines, preserves non-greedy HTML comment check, and never triggers JS declaration scans
  const templateState = resolveSealedSfcStopRegion({
    sourcePath: 'src/Card.vue',
    sourceText: sfcSource,
    declared: { line: 6, column: 3 },
    citationEndLine: 8,
    hasLibraryState: false,
  })
  assert.equal(templateState.sfcRegion?.kind, 'template')
  assert.equal(isLineAllowedBySfcRegion(templateState.sfcRegion, 1), false)
  assert.equal(isLineAllowedBySfcRegion(templateState.sfcRegion, 4), false)
  assert.equal(isLineAllowedBySfcRegion(templateState.sfcRegion, 6), true)
  const templateStopStub = {
    bundle: { source: sfcSource } as never,
    sfcRegion: templateState.sfcRegion,
    sourceLines: templateState.sourceLines,
  }
  assert.equal(isStopLineBlankOrComment(templateStopStub, 7), false)
  assert.equal(isStopLineBlankOrComment(templateStopStub, 8), true)
  assert.equal(
    declarationScopeForStop(
      templateState.sourceLines,
      8,
      templateState.sfcRegion,
    ),
    undefined,
  )
  assert.deepEqual(
    requiredBindingsDeclaredOn(
      {
        source: { path: 'src/Card.vue', line: 6, column: 3, hash: 'h' },
        inspections: [{ path: 'fake', mode: 'value', required: true }],
      } as never,
      templateState.sourceLines,
      templateState.sfcRegion,
    ),
    [],
  )
  const templateHint = selfDeclaredInspectionHint(
    sfcSource,
    6,
    'fake',
    8,
    6,
    templateState.sfcRegion,
  )
  assert.equal(templateHint, '')
  const scriptHint = selfDeclaredInspectionHint(
    sfcSource,
    2,
    'total',
    8,
    2,
    scriptState.sfcRegion,
  )
  assert.ok(scriptHint?.includes('declares total'))

  // Act & Assert 5: sourceMapMappedPositions runs positionFilter BEFORE earliest-column tracking on a shared `<script>...</script><button>` line
  const sharedLineSource =
    '<script>const a = 1</script><button>{a}</button>\n<script>const b = 2</script>\n'
  const sharedTemplate = resolveSealedSfcStopRegion({
    sourcePath: 'src/Shared.svelte',
    sourceText: sharedLineSource,
    declared: { line: 1, column: 29 },
    citationEndLine: 2,
    hasLibraryState: false,
  })
  const sharedScript = resolveSealedSfcStopRegion({
    sourcePath: 'src/Shared.svelte',
    sourceText: sharedLineSource,
    declared: { line: 1, column: 9 },
    citationEndLine: 1,
    hasLibraryState: false,
  })
  // VLQ `AAAQ,IAAoB` maps (gen 0,0) -> (line 1, col 9) inside `<script>` and (gen 0,4) -> (line 1, col 29) inside `<button>`.
  const templateScan = sourceMapMappedPositions(
    'AAAQ,IAAoB',
    0,
    1,
    2,
    () => true,
    undefined,
    sharedTemplate.positionFilter,
  )
  const scriptScan = sourceMapMappedPositions(
    'AAAQ,IAAoB',
    0,
    1,
    1,
    () => true,
    undefined,
    sharedScript.positionFilter,
  )
  assert.deepEqual(templateScan.positions, [{ line: 1, column: 29 }])
  assert.deepEqual(scriptScan.positions, [{ line: 1, column: 9 }])
  assert.equal(isLineAllowedBySfcRegion(sharedTemplate.sfcRegion!, 1), true)
  assert.equal(isLineAllowedBySfcRegion(sharedTemplate.sfcRegion!, 2), false)
})

test('Issue #479 follow-ups: debugger regex is not a comment, custom HTML readiness tracks transmission/deadline side effects, Content-Type cap uses shared constant, and configuredBrowserRun.ts stays below 1 MiB', async (context) => {
  // Arrange & Act 1: createCommentPositionChecker handles `debugger /regex/` with blockComments true and false
  const regexLine = 'debugger /foo/g'
  const commentLine = 'debugger // real comment'
  const checkRegexBlockOn = createCommentPositionChecker(regexLine, {
    blockComments: true,
  })
  const checkRegexBlockOff = createCommentPositionChecker(regexLine, {
    blockComments: false,
  })
  const checkCommentBlockOn = createCommentPositionChecker(commentLine, {
    blockComments: true,
  })
  const checkCommentBlockOff = createCommentPositionChecker(commentLine, {
    blockComments: false,
  })
  assert.equal(checkRegexBlockOn(0, 9), false)
  assert.equal(checkRegexBlockOff(0, 9), false)
  assert.equal(checkCommentBlockOn(0, 9), true)
  assert.equal(checkCommentBlockOff(0, 9), true)

  // Arrange & Act 2: real launchDevelopmentServer.ready() observes custom HTML readiness GET, respects pre-send abort, and suppresses automatic retry on VITE_SETUP_DEADLINE
  const readinessEvents: Record<string, unknown>[] = []
  const record = new ReadinessEntryRecord(
    (detail) => readinessEvents.push(detail),
    () => 42,
  )
  const abortedRecord = new ReadinessEntryRecord(
    () => undefined,
    () => 43,
  )
  const probeServer = createServer()
  await new Promise<void>((done) => probeServer.listen(0, '127.0.0.1', done))
  const probeAddress = probeServer.address()
  assert.ok(probeAddress && typeof probeAddress !== 'string')
  const childPort = probeAddress.port
  await new Promise<void>((done) => probeServer.close(() => done()))

  const customChildScript = [
    `const http = require('node:http');`,
    `const s = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('not html'); });`,
    `s.listen(${childPort}, '127.0.0.1', () => console.log('listening http://127.0.0.1:${childPort} '));`,
  ].join(' ')
  const app = launchDevelopmentServer(
    tmpdir(),
    process.execPath,
    () => undefined,
    false,
    childPort,
    {
      name: 'Vite',
      arguments: ['-e', customChildScript],
      environment: { PATH: process.env.PATH },
      requireHtmlEntry: () => true,
    },
  )
  context.after(async () => {
    await app.close()
  })
  const customError = await app
    .ready(new AbortController().signal, '/app', record.observer)
    .then(
      () => undefined,
      (error: unknown) => error,
    )
  // Pre-aborted signal MUST reject before recording a fabricated readiness send
  const preAborted = new AbortController()
  preAborted.abort(new Error('pre-aborted'))
  await assert.rejects(
    app.ready(preAborted.signal, '/app', abortedRecord.observer),
  )
  // Also verify verifyCustomHtmlEntry directly on a non-HTML response
  const directOrigin = await startFixture(context, { '/app': 'not html' })
  await assert.rejects(
    verifyCustomHtmlEntry(directOrigin, '/app', new AbortController().signal),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'VITE_UNSUPPORTED' &&
      error.details?.reason === 'custom-app-not-html',
  )
  const deadlineError = withSetupDeadlineSideEffects(
    new StudyError(
      'VITE_SETUP_DEADLINE',
      viteSetupDeadlineSentence(
        VITE_SETUP_STEPS.waitingForServer,
        90_000,
        true,
      ),
    ),
    { readinessRequest: record.view() },
  )

  // Assert 2
  assert.ok(customError instanceof StudyError)
  assert.equal(customError.code, 'VITE_UNSUPPORTED')
  assert.equal(customError.details?.reason, 'custom-app-not-html')
  assert.equal(record.wasSent, true)
  assert.equal(abortedRecord.wasSent, false)
  assert.equal(readinessEvents.length, 1)
  assert.equal(readinessEvents[0]!.status, 200)
  assert.equal(deadlineError.details?.sideEffects, 'unknown')
  const afterSentence = viteSetupDeadlineSentence(
    VITE_SETUP_STEPS.waitingForServer,
    90_000,
    true,
  )
  const beforeSentence = viteSetupDeadlineSentence(
    VITE_SETUP_STEPS.waitingForServer,
    90_000,
    false,
  )
  const afterText = viteSetupDeadlineText(
    VITE_SETUP_STEPS.waitingForServer,
    90_000,
    true,
  )
  assert.equal(afterSentence.includes('start again once'), false)
  assert.equal(
    afterSentence.includes('ask the learner before starting again'),
    true,
  )
  assert.equal(afterSentence.includes('(details.sideEffects is unknown)'), true)
  assert.equal(afterText.includes('start again once'), false)
  assert.equal(
    afterText.includes('ask the learner before starting again'),
    true,
  )
  assert.equal(beforeSentence.includes('start again once'), true)
  assert.match(
    deadlineError.describe().recovery,
    /Ask the learner before any new start/i,
  )
  assert.match(
    deadlineError.describe().recovery,
    /may have reached custom server middleware/i,
  )
  assert.match(
    ERROR_RECOVERY.VITE_SETUP_DEADLINE,
    /details\.sideEffects is "unknown"/,
  )

  // Assert 3: formatReportedContentType caps oversized headers at the approved 80-character limit plus ellipsis
  const longType = 'application/' + 'x'.repeat(120)
  const cappedType = formatReportedContentType(longType)
  assert.equal(cappedType.length, 81)
  assert.equal(cappedType, 'application/' + 'x'.repeat(68) + '…')

  // Assert 4: configuredBrowserRun.ts stays strictly under gstack-pregate's 1 MiB diff-guard cap
  const fileStat = await stat(CONFIGURED_BROWSER_RUN_PATH)
  assert.ok(
    fileStat.size < 1_048_576,
    `expected configuredBrowserRun.ts (${fileStat.size} bytes) to stay below 1,048,576 bytes`,
  )
})

// pregate-literal: API_VERSION=1.60 VITE_SFC_STOP_MINIMUM_API stays 1.60
test('API 1.64, bundled skill 1.1.12, help, protocol, configuredProfile, and README stay aligned on .svelte and .vue SFC support (since API 1.60)', async () => {
  // Arrange
  const help = viteHelp()
  const protocolSource = await readFile(PROTOCOL_PATH, 'utf8')
  const readme = await readFile(README_PATH, 'utf8')
  const skillEntry = await readBundledSkillFile('SKILL.md')
  const browserRef = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )

  // Act & Assert
  assert.equal(API_VERSION, '1.64')
  // pregate-literal: API_VERSION=1.60 VITE_SFC_STOP_MINIMUM_API stays 1.60
  assert.equal(VITE_SFC_STOP_MINIMUM_API, '1.60')
  assert.ok(VITE_STOP_EXTENSIONS.includes('.svelte'))
  assert.ok(VITE_STOP_EXTENSIONS.includes('.vue'))
  assert.deepEqual([...VITE_RAW_JS_EXTENSIONS], ['.js', '.mjs', '.cjs'])
  assert.ok(
    CONFIGURED_PROFILE.scope.includes(
      // pregate-literal: API_VERSION=1.60 SFC minimum API stays 1.60
      '.svelte and .vue Single-File Component browser stops since API 1.60',
    ),
  )
  // pregate-literal: API_VERSION=1.60 SFC minimum API stays 1.60
  assert.ok(protocolSource.includes('since API 1.60 vite-dev also seals'))
  assert.ok(
    help.viteSupport.supported.some(
      (line) => line.includes('.svelte') && line.includes('.vue'),
    ),
  )
  assert.ok(
    help.viteSupport.unsupported.some((line) => line.includes('.astro')),
  )
  assert.ok(readme.includes('with **MCP API 1.64**'))
  // pregate-literal: API_VERSION=1.60 README retains historical API 1.60 additive entry
  assert.ok(readme.includes('API 1.60 is additive:'))
  assert.ok(readme.includes('updates to **1.1.12**'))
  assert.ok(skillEntry.includes('metadata:\n  version: "1.1.12"\n'))
  assert.ok(browserRef.includes('`.svelte` and `.vue` Single-File Component'))
  assert.ok(
    browserRef.includes(
      'For `NEXT_SETUP_DEADLINE` (and `VITE_SETUP_DEADLINE` when `details.sideEffects` is `"unknown"`), relay the `recovery`',
    ),
  )
  assert.ok(
    browserRef.includes(
      'and read the help section of `details.reason` for the others.',
    ),
  )
})

test('Vue v-pre ignores unclosed mustache syntax while normal interpolations outside v-pre still parse', () => {
  // Arrange
  const source = [
    '<template>',
    '  <pre v-pre>{{ unclosed literal mustache</pre>',
    '  <p>{{ count }}</p>',
    '</template>',
    '<script setup lang="ts">',
    'const count = 1',
    '</script>',
  ].join('\n')

  // Act
  const scanned = scanRuntimeComponentBlocks(source, 'src/Docs.vue')

  // Assert
  assert.equal(scanned.ambiguous, false)
  assert.equal(scanned.blocks.length, 1)
  assert.equal(scanned.blocks[0]?.kind, 'script')
  assert.equal(scanned.blocks[0]?.startLine, 5)
  assert.equal(scanned.blocks[0]?.endLine, 7)
})

test('Svelte capitalized components like <Title> and <Input> never trigger HTML RCDATA or void-element rules', () => {
  // Arrange
  const source = [
    '<script lang="ts">',
    'const active = true',
    '</script>',
    '<Title>',
    '  <style>',
    '    p { color: red }',
    '  </style>',
    '</Title>',
    '<Input>',
    '  <style>',
    '    .inner { color: blue }',
    '  </style>',
    '</Input>',
    '<style>.root { color: green }</style>',
  ].join('\n')

  // Act
  const scanned = scanRuntimeComponentBlocks(source, 'src/Card.svelte')
  const titleStyleRegion = resolveSfcStopRegion(source, 'src/Card.svelte', 6)
  const inputStyleRegion = resolveSfcStopRegion(source, 'src/Card.svelte', 11)

  // Assert
  assert.equal(scanned.ambiguous, false)
  // Only the root-level line 14 <style> qualifies as a root style; nested styles inside <Title> and <Input> stay in nestedStyleBlocks.
  const rootStyles = scanned.blocks.filter((b) => b.kind === 'style')
  assert.equal(rootStyles.length, 1)
  assert.equal(rootStyles[0]?.tagStartLine, 14)
  assert.equal(scanned.nestedStyleBlocks.length, 2)
  assert.equal(titleStyleRegion.kind, 'style')
  assert.equal(inputStyleRegion.kind, 'style')
})
