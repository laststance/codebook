import assert from 'node:assert/strict'
import { test } from 'node:test'

import { declaredNamesOf } from '../utils/declaredNamesOf'

/** A trimmed source line, its file (TypeScript when omitted), the line below it when that matters, and the names it declares. */
const DECLARATION_ROWS: {
  line: string
  path?: string
  next?: string
  names: string[]
  behavior: string
}[] = [
  {
    line: 'export async function addRow(paneNum) {',
    names: ['addRow'],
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
    behavior: 'a constant holding a generic arrow function names the constant',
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
    line: 'addRow(source) {',
    names: ['addRow'],
    behavior: 'a bare method head names the method',
  },
  {
    line: 'const addRow =',
    names: [],
    behavior: 'a constant whose value starts on the next line declares no name',
  },
  {
    line: 'save(item: Item)',
    names: [],
    behavior: 'a method head whose brace is on the next line declares no name',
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
    line: 'addRow(() => {',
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
    behavior: 'a call that opens a single-parameter callback declares no name',
  },
  {
    line: 'addRow(function () {',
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
    path: 'src/graph.rs',
    names: ['analyze'],
    behavior: 'a public Rust function declaration names the function',
  },
  {
    line: 'pub(crate) async fn resolve_imports<T>(input: T) -> Result<()> {',
    path: 'src/graph.rs',
    names: ['resolve_imports'],
    behavior:
      'a crate-visible async generic Rust function declaration names the function',
  },
  {
    line: 'pub(in crate::graph) unsafe extern "C" fn raw_scan() {',
    path: 'src/graph.rs',
    names: ['raw_scan'],
    behavior:
      'a path-visible unsafe extern Rust function declaration names the function',
  },
  {
    line: 'const fn max_depth() -> usize {',
    path: 'src/graph.rs',
    names: ['max_depth'],
    behavior: 'a Rust const fn declaration names the function',
  },
  {
    line: 'fn helper(',
    path: 'src/graph.rs',
    names: ['helper'],
    behavior:
      'a Rust function whose parameters start on the next line still names the function',
  },
  {
    line: 'pub struct ModuleGraph<T> {',
    path: 'src/graph.rs',
    names: ['ModuleGraph'],
    behavior: 'a Rust struct declaration names the struct',
  },
  {
    line: 'pub(crate) enum ResolutionError {',
    path: 'src/graph.rs',
    names: ['ResolutionError'],
    behavior: 'a Rust enum declaration names the enum',
  },
  {
    line: 'pub trait Resolver {',
    path: 'src/graph.rs',
    names: ['Resolver'],
    behavior: 'a Rust trait declaration names the trait',
  },
  {
    line: 'pub mod semver_range;',
    path: 'src/graph.rs',
    names: ['semver_range'],
    behavior: 'a Rust module declaration names the module',
  },
  {
    line: 'macro_rules! define_rule {',
    path: 'src/graph.rs',
    names: ['define_rule'],
    behavior: 'a Rust macro_rules! declaration names the macro',
  },
  {
    line: 'pub type FileId = u32;',
    path: 'src/graph.rs',
    names: ['FileId'],
    behavior: 'a public Rust type alias names the type',
  },
  {
    line: 'pub fn r#match(text: &str) -> bool {',
    path: 'src/graph.rs',
    names: ['match'],
    behavior: 'a Rust raw-identifier function declaration strips r#',
  },
  {
    line: 'match kind {',
    path: 'src/graph.rs',
    names: [],
    behavior: 'a Rust match expression declares no name',
  },
  {
    line: 'loop {',
    path: 'src/graph.rs',
    names: [],
    behavior: 'a Rust loop expression declares no name',
  },
  {
    line: '/// pub fn documented_only() {',
    path: 'src/graph.rs',
    names: [],
    behavior: 'a Rust doc comment quoting a declaration declares no name',
  },
  {
    line: 'def add(self, item):',
    path: 'cart.py',
    names: ['add'],
    behavior: 'a Python method names the method',
  },
  {
    line: 'async def load(id: int) -> Row:',
    path: 'cart.py',
    names: ['load'],
    behavior: 'an async Python function names the function',
  },
  {
    line: 'class Cart(Base):',
    path: 'cart.py',
    names: ['Cart'],
    behavior: 'a Python class names the class',
  },
  {
    line: 'rows = 5',
    path: 'cart.py',
    names: [],
    behavior: 'a Python value is no function',
  },
  {
    line: 'func (s *Server) Handle(w Writer) {',
    path: 'server.go',
    names: ['Handle'],
    behavior: 'a Go method is named behind the type it belongs to',
  },
  {
    line: 'func Map[T any](items []T) []T {',
    path: 'server.go',
    names: ['Map'],
    behavior: 'a generic Go function names the function',
  },
  {
    line: 'type Server struct {',
    path: 'server.go',
    names: ['Server'],
    behavior: 'a Go type names the type',
  },
  {
    line: 'func(w Writer, r *Request) {',
    path: 'server.go',
    names: [],
    behavior: 'a Go function without a name declares no name',
  },
  {
    line: 'private static <T> List<T> copyOf(List<T> items) {',
    path: 'Rows.java',
    names: ['copyOf'],
    behavior: 'a Java method with its type before the name names the method',
  },
  {
    line: '@Override public String toString() {',
    path: 'Rows.java',
    names: ['toString'],
    behavior: 'an annotated Java method names the method',
  },
  {
    line: 'public record Row(int id, String name) {',
    path: 'Rows.java',
    names: ['Row'],
    behavior: 'a Java record names the record',
  },
  {
    line: 'return rows.find(id);',
    path: 'Rows.java',
    names: [],
    behavior: 'a Java return statement declares no name',
  },
  {
    line: '} else if (rows.isEmpty()) {',
    path: 'Rows.java',
    names: [],
    behavior: 'a Java condition declares no name',
  },
  {
    line: 'User find(String id);',
    path: 'Rows.java',
    names: [],
    behavior: 'a Java method without a body is only announced',
  },
  {
    line: 'suspend fun String.toRow(): Row {',
    path: 'Rows.kt',
    names: ['toRow'],
    behavior:
      'a Kotlin extension function names the function, not the type it extends',
  },
  {
    line: 'data class Row(val id: Int)',
    path: 'Rows.kt',
    names: ['Row'],
    behavior: 'a Kotlin data class names the class',
  },
  {
    line: 'launch(Dispatchers.IO) {',
    path: 'Rows.kt',
    names: [],
    behavior: 'a Kotlin call with a block behind it declares no name',
  },
  {
    line: 'def self.load(id)',
    path: 'rows.rb',
    names: ['load'],
    behavior: 'a Ruby class method names the method',
  },
  {
    line: 'class Admin::Row < Base',
    path: 'rows.rb',
    names: ['Row'],
    behavior: 'a Ruby class in a module names the class',
  },
  {
    line: 'static struct row *load_row(int id) {',
    path: 'rows.c',
    names: ['load_row'],
    behavior: 'a C function that returns a struct names the function',
  },
  {
    line: 'struct row {',
    path: 'rows.c',
    names: ['row'],
    behavior: 'a C struct names the struct',
  },
  {
    line: 'struct row;',
    path: 'rows.c',
    names: [],
    behavior: 'a C struct that is only announced declares no name',
  },
  {
    line: 'Row::Row(int id) : id_(id) {',
    path: 'rows.cpp',
    names: ['Row'],
    behavior: 'a C++ constructor with its initializers names the class',
  },
  {
    line: 'private def load[A](id: Int): Option[A] = {',
    path: 'Rows.scala',
    names: ['load'],
    behavior: 'a generic Scala method names the method',
  },
  {
    line: 'case class Row(id: Int)',
    path: 'Rows.scala',
    names: ['Row'],
    behavior: 'a Scala case class names the class',
  },
  {
    line: 'final protected static function load(int $id): Row',
    path: 'Rows.php',
    names: ['load'],
    behavior: 'a PHP method with several modifiers names the method',
  },
  {
    line: '@objc private static func tick(now: Double) {',
    path: 'Bar.swift',
    names: ['tick'],
    behavior: 'a Swift function with an attribute names the function',
  },
  {
    line: 'protocol Host {',
    path: 'Bar.swift',
    names: ['Host'],
    behavior: 'a Swift protocol names the protocol',
  },
  {
    line: 'stop_all() { # ends it',
    path: 'tool.sh',
    names: ['stop_all'],
    behavior: 'a shell function names the function',
  },
  {
    line: 'function hold_lock {',
    path: 'scripts/tool',
    names: ['hold_lock'],
    behavior:
      'a shell function in a script without an extension names the function',
  },
  {
    line: 'type git >/dev/null',
    path: 'tool.sh',
    names: [],
    behavior: 'a shell question about a command declares no name',
  },
  {
    line: 'public User LoadUser(string id)',
    path: 'Users.cs',
    next: '{',
    names: ['LoadUser'],
    behavior:
      'a C# method whose brace stands on the next line names the method',
  },
]

for (const row of DECLARATION_ROWS) {
  test(`${row.behavior}: ${row.line}`, () => {
    // Arrange
    const lines = row.next ? [row.line, row.next] : [row.line]

    // Act
    const names = declaredNamesOf(lines, row.path ?? 'src/table.ts')

    // Assert
    assert.deepEqual(names, row.names)
  })
}

// Value: protects=the order and spelling of a source's declared names: source order, one entry per name, case kept; fails_when=names are sorted, lowercased or repeated, so room is spent on repeats or the model sees `addrow` for `addRow`; seam=none; no_claim=that a name is unique in the repository
test('a source lists its declared names in source order, once each, with their case kept', () => {
  // Arrange
  const lines = [
    'function zeta() {',
    'class Alpha {',
    '  addRow(source) {',
    '  }',
    '}',
    'function zeta() {',
    'const Beta = () => {',
  ]

  // Act
  const names = declaredNamesOf(lines, 'src/table.ts')

  // Assert
  assert.deepEqual(names, ['zeta', 'Alpha', 'addRow', 'Beta'])
})

// Value: protects=a Wiki question's route request reads a long source line in linear time; fails_when=two quantifiers compete for one run of spaces after a parameter list again, so a 120 KB source stalls the extension host for seconds before the request; seam=none; no_claim=the time of other regular expressions on other shapes (the review timed them separately)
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
  const { names, fastestMs } = fastestOf(() =>
    declaredNamesOf(lines, 'src/table.ts'),
  )

  // Assert
  assert.deepEqual(names, [])
  // gstack-timing-ok: the quadratic pattern took 5.2 s for this line; the linear one takes under 1 ms, so the 1 s bound leaves a wide margin under load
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
    '  export function formatBooking(id: string) {',
    '    return id',
    '  }',
    '</script>',
    '<script lang="ts">',
    '  const submitBooking = async () => {',
    '    return formatBooking("1")',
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
  const svelteNames = declaredNamesOf(svelteDualScript, 'src/Booking.svelte')
  const vueNames = declaredNamesOf(vueScriptSetup, 'src/Summary.vue')
  const astroNames = declaredNamesOf(
    astroWithFrontmatterAndScript,
    'src/Sidebar.astro',
  )

  // Assert
  assert.deepEqual(templateOnlyNames, [])
  assert.deepEqual(svelteNames, ['formatBooking', 'submitBooking'])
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
