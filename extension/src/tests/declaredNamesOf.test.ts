import assert from 'node:assert/strict'
import { test } from 'node:test'

import { declaredNamesOf } from '../utils/declaredNamesOf'

/** One row of Issue #320's table: a trimmed source line and the names it declares. */
const DECLARATION_ROWS: { line: string; names: string[]; behavior: string }[] =
  [
    {
      line: 'export async function pasteItem(paneNum) {',
      names: ['pasteItem'],
      behavior: 'an exported async function declaration names the function',
    },
    {
      line: 'function save(',
      names: ['save'],
      behavior:
        'a function whose parameters start on the next line still names the function',
    },
    {
      line: 'export default class Store {',
      names: ['Store'],
      behavior: 'an exported default class names the class',
    },
    {
      line: 'const load = async () => {',
      names: ['load'],
      behavior: 'a constant holding an async arrow function names the constant',
    },
    {
      line: 'const f = <T,>(x: T) => {',
      names: ['f'],
      behavior:
        'a constant holding a generic arrow function names the constant',
    },
    {
      line: 'const f: Handler = (x) => {',
      names: ['f'],
      behavior:
        'a constant with a type annotation holding an arrow function names the constant',
    },
    {
      line: 'const handle = item => item.id',
      names: ['handle'],
      behavior:
        'a constant holding a single-parameter arrow function names the constant',
    },
    {
      line: 'const g = function () {',
      names: ['g'],
      behavior: 'a constant holding a function expression names the constant',
    },
    {
      line: 'static async refresh(id) {',
      names: ['refresh'],
      behavior: 'a static async method head names the method',
    },
    {
      line: 'get size() {',
      names: ['size'],
      behavior: 'a getter head names the accessor',
    },
    {
      line: 'pasteItem(source) {',
      names: ['pasteItem'],
      behavior: 'a bare method head names the method',
    },
    {
      line: 'const pasteItem =',
      names: [],
      behavior:
        'a constant whose value starts on the next line declares no name',
    },
    {
      line: 'save(item: Item)',
      names: [],
      behavior:
        'a method head whose brace is on the next line declares no name',
    },
    {
      line: 'const state = {',
      names: [],
      behavior: 'a constant holding an object declares no name',
    },
    {
      line: 'if (ready) {',
      names: [],
      behavior: 'a control statement declares no name',
    },
    {
      line: 'pasteItem(() => {',
      names: [],
      behavior: 'a call that opens a callback declares no name',
    },
    {
      line: 'function* gen() {',
      names: ['gen'],
      behavior:
        'a generator declaration with the star beside the keyword names the generator',
    },
    {
      line: 'function *gen() {',
      names: ['gen'],
      behavior:
        'a generator declaration with the star beside the name names the generator',
    },
    {
      line: 'function*gen() {',
      names: ['gen'],
      behavior:
        'a generator declaration with no space around the star names the generator',
    },
    {
      line: 'function foo(a) {',
      names: ['foo'],
      behavior: 'a function declaration names the function',
    },
    {
      line: 'functionName(a) {',
      names: ['functionName'],
      behavior:
        'a method whose name starts with the word function names the method',
    },
    {
      line: 'functions.push(x)',
      names: [],
      behavior: 'a call on a variable named functions declares no name',
    },
    {
      line: 'functionCall()',
      names: [],
      behavior:
        'a call to a function whose name starts with function declares no name',
    },
    {
      line: 'functionExists(value)',
      names: [],
      behavior: 'a call to functionExists declares no name',
    },
    {
      line: 'functionality = 1',
      names: [],
      behavior:
        'an assignment to a variable starting with function declares no name',
    },
    {
      line: 'transform(fn: (value: string) => string) {',
      names: ['transform'],
      behavior: 'a method with a function-typed parameter names the method',
    },
    {
      line: 'run(callback = () => {}) {',
      names: ['run'],
      behavior: 'a method with an arrow default value names the method',
    },
    {
      line: 'save(item: Item): Promise<void> {',
      names: ['save'],
      behavior: 'a method with a return type annotation names the method',
    },
    {
      line: 'setState({',
      names: [],
      behavior: 'a call that opens an object argument declares no name',
    },
    {
      line: 'fetch(url, {',
      names: [],
      behavior: 'a call with an options object declares no name',
    },
    {
      line: 'dispatch({',
      names: [],
      behavior: 'a dispatch call that opens an object declares no name',
    },
    {
      line: 'onClick(e => {',
      names: [],
      behavior:
        'a call that opens a single-parameter callback declares no name',
    },
    {
      line: 'pasteItem(function () {',
      names: [],
      behavior: 'a call that opens a function expression declares no name',
    },
    {
      line: 'const result = (items.map(item => item))',
      names: [],
      behavior:
        'a constant holding a parenthesized call with an arrow inside declares no name',
    },
    {
      line: 'const f = (a, b) => {',
      names: ['f'],
      behavior:
        'a constant holding an arrow with two parameters names the constant',
    },
    {
      line: 'const g = async (x: T): Promise<void> => {',
      names: ['g'],
      behavior:
        'a constant holding an async arrow with a return type names the constant',
    },
    {
      line: 'const h = (cb: (v: string) => void) => {',
      names: ['h'],
      behavior:
        'a constant holding an arrow with a function-typed parameter names the constant',
    },
    {
      line: 'set size(value) {',
      names: ['size'],
      behavior: 'a setter head names the accessor',
    },
    {
      line: 'class extends Base {',
      names: [],
      behavior: 'a class expression without a name declares no name',
    },
    {
      line: 'let handler = (event) => {',
      names: ['handler'],
      behavior: 'a let holding an arrow function names the variable',
    },
    {
      line: 'var legacy = function () {',
      names: ['legacy'],
      behavior: 'a var holding a function expression names the variable',
    },
    {
      line: '/* function old() {',
      names: [],
      behavior: 'a block comment opening declares no name',
    },
    {
      line: '* function old() {',
      names: [],
      behavior: 'a block comment continuation declares no name',
    },
    {
      line: 'for (const item of items) {',
      names: [],
      behavior: 'a for statement declares no name',
    },
    {
      line: 'while (running) {',
      names: [],
      behavior: 'a while statement declares no name',
    },
    {
      line: 'switch (kind) {',
      names: [],
      behavior: 'a switch statement declares no name',
    },
    {
      line: 'catch (error) {',
      names: [],
      behavior: 'a catch clause declares no name',
    },
    {
      line: 'with (scope) {',
      names: [],
      behavior: 'a with statement declares no name',
    },
    {
      line: 'return (value) {',
      names: [],
      behavior: 'a return of a parenthesis and brace declares no name',
    },
    {
      line: 'function (value) {',
      names: [],
      behavior: 'an anonymous function expression declares no name',
    },
    {
      line: 'run(options, async function () {',
      names: [],
      behavior:
        'a call that passes an async function expression after another argument declares no name',
    },
    {
      line: '// function old() {',
      names: [],
      behavior: 'a commented-out declaration declares no name',
    },
    {
      line: 'pub fn analyze(config: &Config) -> Report {',
      names: ['analyze'],
      behavior: 'a public Rust function declaration names the function',
    },
    {
      line: 'pub(crate) async fn resolve_imports<T>(input: T) -> Result<()> {',
      names: ['resolve_imports'],
      behavior:
        'a crate-visible async generic Rust function declaration names the function',
    },
    {
      line: 'pub(in crate::graph) unsafe extern "C" fn raw_scan() {',
      names: ['raw_scan'],
      behavior:
        'a path-visible unsafe extern Rust function declaration names the function',
    },
    {
      line: 'const fn max_depth() -> usize {',
      names: ['max_depth'],
      behavior: 'a Rust const fn declaration names the function',
    },
    {
      line: 'fn helper(',
      names: ['helper'],
      behavior:
        'a Rust function whose parameters start on the next line still names the function',
    },
    {
      line: 'pub struct ModuleGraph<T> {',
      names: ['ModuleGraph'],
      behavior: 'a Rust struct declaration names the struct',
    },
    {
      line: 'pub(crate) enum ResolutionError {',
      names: ['ResolutionError'],
      behavior: 'a Rust enum declaration names the enum',
    },
    {
      line: 'pub trait Resolver {',
      names: ['Resolver'],
      behavior: 'a Rust trait declaration names the trait',
    },
    {
      line: 'pub mod semver_range;',
      names: ['semver_range'],
      behavior: 'a Rust module declaration names the module',
    },
    {
      line: 'macro_rules! define_rule {',
      names: ['define_rule'],
      behavior: 'a Rust macro_rules! declaration names the macro',
    },
    {
      line: 'pub type FileId = u32;',
      names: ['FileId'],
      behavior: 'a public Rust type alias names the type',
    },
    {
      line: 'pub fn r#match(text: &str) -> bool {',
      names: ['match'],
      behavior: 'a Rust raw-identifier function declaration strips r#',
    },
    {
      line: 'match kind {',
      names: [],
      behavior: 'a Rust match expression declares no name',
    },
    {
      line: 'loop {',
      names: [],
      behavior: 'a Rust loop expression declares no name',
    },
    {
      line: '/// pub fn documented_only() {',
      names: [],
      behavior: 'a Rust doc comment quoting a declaration declares no name',
    },
  ]

for (const row of DECLARATION_ROWS) {
  // Value: protects=the names a long source offers a Wiki route request (the row of Issue #320's table for this line): the line's declared name is listed, or nothing when the line declares none; fails_when=a function, class or method name is dropped (the model cannot route to a function no page names, Cycle 0124 6F) or a value, call, statement or comment adds a name the source does not declare; why_new=Cycle 0125 F3b (Issue #320); seam=none; no_claim=that the model picks the listed name
  test(`${row.behavior}: ${row.line}`, () => {
    // Arrange
    const lines = [row.line]

    // Act
    const names = declaredNamesOf(lines)

    // Assert
    assert.deepEqual(names, row.names)
  })
}

// Value: protects=the order and spelling of a source's declared names: source order, one entry per name, case kept; fails_when=names are sorted, lowercased or repeated, so a 9-name budget is spent on repeats or the model sees `pasteitem` for `pasteItem`; why_new=Cycle 0125 F3b (Issue #320); seam=none; no_claim=that a name is unique in the repository
test('a source lists its declared names in source order, once each, with their case kept', () => {
  // Arrange
  const lines = [
    'function zeta() {',
    'class Alpha {',
    '  pasteItem(source) {',
    '  }',
    '}',
    'function zeta() {',
    'const Beta = () => {',
  ]

  // Act
  const names = declaredNamesOf(lines)

  // Assert
  assert.deepEqual(names, ['zeta', 'Alpha', 'pasteItem', 'Beta'])
})

// Value: protects=a Wiki question's route request reads a long source line in linear time; fails_when=two quantifiers compete for one run of spaces after a parameter list again, so a 120 KB source stalls the extension host for seconds before the request (Cycle 0125 /ship review: 5.2 s here, 7.5 s in Codex's reproduction); why_new=no test fed a long run of spaces; seam=none; no_claim=the time of other regular expressions on other shapes (the review timed them separately)
test('a line with a long run of spaces after a parameter list is read without stalling the Wiki question', () => {
  // Arrange
  const lines = ['const x = 1;', `const f = (x)${' '.repeat(100_000)};`]
  const fastestOf = (run: () => string[]) => {
    let names = run(),
      fastestMs = Number.POSITIVE_INFINITY
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = performance.now()
      names = run()
      fastestMs = Math.min(fastestMs, performance.now() - started)
    }
    return { names, fastestMs }
  }

  // Act
  const { names, fastestMs } = fastestOf(() => declaredNamesOf(lines))

  // Assert
  assert.deepEqual(names, [])
  // gstack-timing-ok: the quadratic pattern took 5.2 s for this line on the Mac (Cycle 0125 /ship review); the linear one takes under 1 ms, so the 1 s bound leaves a wide margin under load
  assert.ok(fastestMs < 1_000, `the line took ${fastestMs.toFixed(0)} ms`)
})

// Value: protects=negative template-only control and positive multi-`<script>` + `<script setup>` + Astro frontmatter declaration extraction for `.svelte`, `.vue`, and `.astro` components; fails_when=`declaredNamesOf` scans standalone fake declarations inside `<template>`/`<style>`/bare markup as JS declarations or drops symbols in `<script module>`, `<script setup>`, second `<script>`, or Astro `--- ... ---` frontmatter; why_new=Cycle 0183 Part 2 (Codex plan review item 9 + OCR review); seam=none; no_claim=route prompt assembly (tested in answerDeepWikiQuestionDeclaredNames.test.ts)
test('declaredNamesOf ignores fake declarations in SFC templates/styles and extracts real names from Svelte, Vue, and Astro scripts and frontmatter', () => {
  // Arrange
  const templateOnly = [
    '<template>',
    '  function fakeInTemplate() {}',
    '  class FakeClass {}',
    '</template>',
    '<style>',
    '  function fakeInStyle() {}',
    '</style>',
  ]
  const svelteDualScript = [
    '<script module lang="ts">',
    '  export function formatInvoice(id: string) {',
    '    return id',
    '  }',
    '</script>',
    '<script lang="ts">',
    '  const submitInvoice = async () => {',
    '    return formatInvoice("1")',
    '  }',
    '</script>',
    '<div>',
    '  function fakeInSvelteMarkup() {}',
    '</div>',
  ]
  const vueScriptSetup = [
    '<script setup lang="ts">',
    '  function loadSummary() {',
    '    return 1',
    '  }',
    '  const saveSummary = () => loadSummary()',
    '</script>',
    '<template>',
    '  function fakeInVueTemplate() {}',
    '</template>',
  ]
  const astroWithFrontmatterAndScript = [
    '---',
    'export async function loadSidebar() {',
    '  return []',
    '}',
    '---',
    '<aside>',
    '  function fakeInAstroTemplate() {}',
    '</aside>',
    '<script>',
    '  function toggleSidebar() {',
    '    return true',
    '  }',
    '</script>',
  ]

  // Act
  const templateOnlyNames = declaredNamesOf(
    templateOnly,
    'src/TemplateOnly.vue',
  )
  const svelteNames = declaredNamesOf(svelteDualScript, 'src/Invoice.svelte')
  const vueNames = declaredNamesOf(vueScriptSetup, 'src/Summary.vue')
  const astroNames = declaredNamesOf(
    astroWithFrontmatterAndScript,
    'src/Sidebar.astro',
  )

  // Assert
  assert.deepEqual(templateOnlyNames, [])
  assert.deepEqual(svelteNames, ['formatInvoice', 'submitInvoice'])
  assert.deepEqual(vueNames, ['loadSummary', 'saveSummary'])
  assert.deepEqual(astroNames, ['loadSidebar', 'toggleSidebar'])
})

// Value: protects=`declaredNamesOf` against bracket-division comments, regexes inside template `${...}`, `<name ` comparisons followed by apostrophes, and CRLF Astro frontmatter; fails_when=any of verifier findings 1, 2, 3, or 5 drops real declarations or leaks `<template>` declarations after CRLF `---`; why_new=Cycle 0183 Part 2 verifier audit findings 1-3 & 5 + OCR review; seam=none; no_claim=non-SFC JS parsing
test('declaredNamesOf handles bracket division, template-expression regexes, markup apostrophes, and CRLF Astro frontmatter', () => {
  // Arrange
  const svelteDivisionAndApostrophe = [
    "<p>{a<b && ok} It's working</p>",
    '<script lang="ts">',
    '  const r = a[0] / 2 // </script>',
    '  const x = `${s.replace(/`/, "")}`',
    '  export function afterEdgeCases() { return r + x }',
    '</script>',
    '<template>',
    '  function leakedFakeInTemplate() {}',
    '</template>',
  ]
  const crlfAstro = [
    '---\r',
    'const r = a[0] / 2 // backtick ` in comment\r',
    'export function astroCrlfFn() { return r }\r',
    '---\r',
    '<main>\r',
    '  function fakeAfterCrlfFrontmatter() {}\r',
    '</main>\r',
  ]

  // Act
  const svelteNames = declaredNamesOf(
    svelteDivisionAndApostrophe,
    'src/Edge.svelte',
  )
  const astroNames = declaredNamesOf(crlfAstro, 'src/Edge.astro')

  // Assert
  assert.deepEqual(svelteNames, ['afterEdgeCases'])
  assert.deepEqual(astroNames, ['astroCrlfFn'])
})
