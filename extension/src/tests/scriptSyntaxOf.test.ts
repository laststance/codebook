import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  declarationAt,
  scriptSyntaxOf,
  type ScriptBinding,
  type ScriptDeclaration,
  type ScriptSyntax,
} from '../utils/scriptSyntaxOf'

/** Reads a source that has to be readable. */
function syntaxOf(source: string, path = 'src/a.tsx'): ScriptSyntax {
  const syntax = scriptSyntaxOf(source.split('\n'), path)
  assert.ok(syntax, 'the source is read')
  return syntax
}

/** What a name means, in a few words. */
function meaningOf(binding: ScriptBinding | undefined): string {
  if (!binding) return 'of no one here'
  if (binding.kind === 'import')
    return `${binding.imported} of ${binding.specifier}`
  if (binding.kind === 'local')
    return `line ${binding.declaration.names[0]?.line}`
  return binding.kind === 'self'
    ? `self ${binding.declaration?.name}`
    : `parameter ${binding.origin?.name ?? ''}`.trim()
}

/** The name of the declaration something stands in. */
const nameOf = (declaration: ScriptDeclaration | undefined): string =>
  declaration?.name ?? '-'

/** Each call as `name line how < declaration | meaning`. */
const callsOf = ({ calls }: ScriptSyntax): string[] =>
  calls.map(
    ({ name, line, how, within, binding }) =>
      `${name} ${line} ${how} < ${nameOf(within)} | ${meaningOf(binding)}`,
  )

// Value: protects=the reader of a Call Tree, who trusts that a line calls the function that is named; fails_when=a call is missed, stands in another function, or its name is said to mean the thing of another file; why_new=Cycle 0211 (the reader by words took prose and a parameter of the same name for a call); seam=none
test('a call is read with its whole name, its function, and what its first word means there', () => {
  // Arrange
  const source = [
    "import { load } from './books'",
    "import * as films from './films'",
    "import type { Store } from './store'",
    'export function open(store: Store) {',
    '  load()',
    '  films.load(1)',
    '  store.load()',
    '  const later = (load) => load()',
    '  return db',
    '    .select()',
    '    .from(later)',
    '}',
    'const load2 = () => open()',
  ].join('\n')

  // Act / Assert
  assert.deepEqual(callsOf(syntaxOf(source)), [
    'load 5 call < open | load of ./books',
    'films.load 6 call < open | * of ./films',
    'store.load 7 call < open | parameter Store',
    'load 8 call < later | parameter',
    'db.select().from 11 call < open | of no one here',
    'db.select 10 call < open | of no one here',
    'open 13 call < load2 | line 4',
  ])
})

// Value: protects=the same reader; fails_when=a call that is written without brackets of its own is told as something else; why_new=Cycle 0211 (a query of nextjs-dashboard was said to be handed on); seam=none
test('a tagged template, an optional call, new, and a borrowed function are calls, also inside a template text', () => {
  // Arrange
  const source = [
    'function run() {',
    '  sql`select ${encode(1)}`',
    '  load?.()',
    '  load.call(null)',
    '  new Store<Row>()',
    '}',
  ].join('\n')

  // Act / Assert
  assert.deepEqual(
    syntaxOf(source).calls.map(({ name, how }) => `${name} ${how}`),
    [
      'sql template',
      'encode call',
      'load optional',
      'load.call call',
      'load apply',
      'Store new',
    ],
  )
})

// Value: protects=the same reader; fails_when=a word of a page, a type, a text or a comment is taken for a use; why_new=Cycle 0211 (the reader by words took "Cover letters" for the component Cover); seam=none
test('prose of a page, texts, comments and types use nothing', () => {
  // Arrange
  const source = [
    'export function Page() {',
    "  // load() 'and' Cover",
    "  const text: Cover = 'load()'",
    '  return <p>Don\'t load (it) — Cover letters, 5" wide, http://a.b/load()</p>',
    '}',
  ].join('\n')

  // Act
  const { calls, uses, elements } = syntaxOf(source)

  // Assert
  assert.deepEqual([calls, uses], [[], []])
  assert.deepEqual(
    elements.map(({ name }) => name),
    ['p'],
  )
})

// Value: protects=the same reader, who is told that a function is handed on; fails_when=a value that is only compared or read from is told so, or one that is handed on is not; why_new=Cycle 0211; seam=none
test('a name goes on as an argument, an attribute, a member or a result, and not when it is compared or read from', () => {
  // Arrange
  const source = [
    'function open(rows) {',
    '  on(1, save)',
    '  const view = <Row onPick={save} />',
    '  const all = { save, other: isOpen ? save : undefined }',
    '  if (rows < save || save.length) stop(typeof save)',
    '  button.on(save.bind(this))',
    '  return save',
    '}',
  ].join('\n')

  // Act
  const uses = syntaxOf(source).uses.filter(({ name }) => /^save/.test(name))

  // Assert
  assert.deepEqual(
    uses.map(
      ({ name, line, isHandedOn }) =>
        `${name} ${line} ${isHandedOn ? 'goes on' : 'is read'}`,
    ),
    [
      'save 2 goes on',
      'save 3 goes on',
      'save 4 goes on',
      'save 4 goes on',
      'save 5 is read',
      'save.length 5 is read',
      'save 5 is read',
      'save 6 goes on',
      'save 7 goes on',
    ],
  )
})

// Value: protects=the reader of a Component Tree; fails_when=a tag behind an apostrophe is lost, one with a dot loses its name, or a prop is missed; why_new=Cycle 0211 (the first page of laststance.io lost every component behind "I'm"); seam=none
test('an element is read with its whole name, its props, what stands around it, and behind an apostrophe', () => {
  // Arrange
  const source = [
    'export function Home() {',
    '  return (',
    "    <p>I'm{' '}",
    '      <Theme.Provider value={1}>',
    '        <Cover',
    '          book={2}',
    '          {...rest}',
    '          icon={<Icon size={3} />}',
    '        />',
    '      </Theme.Provider>',
    '    </p>',
    '  )',
    '}',
  ].join('\n')

  // Act
  const { elements, declarations } = syntaxOf(source)

  // Assert
  assert.deepEqual(
    elements.map(
      ({ name, line, endLine, around, given, hasSpread }) =>
        `${name} ${line}-${endLine} < ${around?.name ?? '-'} | ${given.map((prop) => `${prop.name}:${prop.line}`).join(' ')}${hasSpread ? ' …' : ''}`,
    ),
    [
      'p 3-11 < - | ',
      'Theme.Provider 4-10 < p | value:4',
      'Cover 5-9 < Theme.Provider | book:6 icon:8 …',
      'Icon 8-8 < Cover | size:8',
    ],
  )
  assert.equal(declarations[0]?.endLine, 13)
})

// Value: protects=the chat that cites the line of a declaration; fails_when=a declaration ends in its own types, or a line that only uses a name is taken for it; why_new=Cycle 0211 (seven functions of eight projects ended at the brace of a type); seam=none
test('a line declares a function, a class, a member or a value under its name, to its last line', () => {
  // Arrange
  const syntax = syntaxOf(
    [
      'export function pick<T extends { id: string }>(rows: T[]): rows is { a: 1 } {',
      '  return rows',
      '}',
      'function open(name: string): Store',
      'function open(name: string, size = 1) {',
      '  return name',
      '}',
      'export const Row = memo(({ name }) => {',
      '  return name',
      '})',
      'class Store {',
      '  #size = 1',
      '  load = async () => {',
      '    open(1)',
      '  }',
      '}',
      'export const { auth, signIn } = NextAuth({',
      '  session: read(),',
      '})',
    ].join('\n'),
  )
  const endOf = (line: number, name: string): string => {
    const found = declarationAt(syntax, line, name)
    return found ? `${found.kind} ${found.firstLine}-${found.endLine}` : 'none'
  }

  // Act / Assert
  assert.equal(endOf(1, 'pick'), 'function 1-3')
  assert.equal(endOf(4, 'open'), 'function 5-7')
  assert.equal(endOf(8, 'Row'), 'value 8-10')
  assert.equal(endOf(11, 'Store'), 'class 11-16')
  assert.equal(endOf(12, '#size'), 'property 12-12')
  assert.equal(endOf(13, 'load'), 'method 13-15')
  assert.equal(endOf(17, 'signIn'), 'value 17-19')
  assert.equal(endOf(14, 'open'), 'none')
  assert.equal(endOf(1, 'rows'), 'none')
})

// Value: protects=the reader of a figure that follows an import to its file; fails_when=a form of import or export is missed, or its names are mixed up; why_new=Cycle 0211; seam=none
test('imports and exports are read in every form, with their names', () => {
  // Arrange
  const { imports, exports } = syntaxOf(
    [
      "import React, { useState as use, type Row } from 'react'",
      "const { a: b } = require('./a')",
      "const page = lazy(() => import('./page'))",
      "let row: import('./types').Row",
      "export { load as fetchIt } from './load'",
      "export * from './all'",
      'export { b as other }',
      'export default memo(page)',
    ].join('\n'),
  )

  // Act / Assert
  assert.deepEqual(
    imports.map(
      ({ how, specifier, line, names }) =>
        `${line} ${how} ${specifier} ${names.map(({ imported, local }) => `${imported}>${local ?? ''}`).join(' ')}`,
    ),
    [
      '1 import react default>React useState>use Row>Row',
      '2 require ./a ',
      '3 dynamic ./page ',
      '4 type ./types ',
      '5 export ./load load>',
      '6 export ./all *>',
    ],
  )
  assert.deepEqual(
    exports.map(
      ({ exported, from, local }) =>
        `${exported} | ${from ? `${from.imported} of ${from.specifier}` : meaningOf(local?.binding)}`,
    ),
    [
      'fetchIt | load of ./load',
      '* | * of ./all',
      'other | a of ./a',
      'default | of no one here',
    ],
  )
})

// Value: protects=the reader of an older project; fails_when=what a file hands out with module.exports is not known, so a call of it is refused; why_new=Cycle 0211; seam=none
test('module.exports and exports hand out what they name', () => {
  // Arrange
  const { exports } = syntaxOf(
    [
      'function load() {}',
      'module.exports = { load, save() {} }',
      'exports.other = () => load()',
    ].join('\n'),
    'src/a.js',
  )

  // Act / Assert
  assert.deepEqual(
    exports.map(
      ({ exported, declaration }) =>
        `${exported} ${declaration?.names[0]?.line ?? '-'}`,
    ),
    ['= -', 'load 1', 'save 2', 'other 3'],
  )
})

// Value: protects=the learner whose project is written with Vue, Svelte or Astro; fails_when=a script's lines are counted from its own start, or the template cannot ask what a name means; why_new=Cycle 0211; seam=none
test('the scripts of a component are read at the lines of the file, and its template can ask what a name means', () => {
  // Arrange
  const syntax = syntaxOf(
    [
      '<template>',
      '  <Cover @click="save" />',
      '</template>',
      '<script setup lang="ts">',
      "import Cover from './Cover.vue'",
      'function save() {',
      '  store()',
      '}',
      '</script>',
    ].join('\n'),
    'src/Shelf.vue',
  )

  // Act / Assert
  assert.deepEqual(callsOf(syntax), ['store 7 call < save | of no one here'])
  assert.equal(meaningOf(syntax.topBinding('Cover')), 'default of ./Cover.vue')
  assert.equal(meaningOf(syntax.topBinding('save')), 'line 6')
})

// Value: protects=the reader of a figure drawn from a file the parser cannot read; fails_when=the facts of a file with a broken line are guessed; why_new=Cycle 0211; seam=none
test('a file that cannot be read without a guess, and one of another language, give no facts', () => {
  // Act / Assert
  assert.equal(
    scriptSyntaxOf(['function open() {', '  load('], 'a.ts'),
    undefined,
  )
  assert.equal(scriptSyntaxOf(['load save()'], 'a.ts'), undefined)
  assert.equal(scriptSyntaxOf(['def load():'], 'a.py'), undefined)
  // A name that is declared twice leaves no doubt about the rest, and neither do the mark of Windows and the types of Flow.
  assert.equal(
    syntaxOf('\uFEFFlet a = 1\nlet a = load()', 'a.ts').calls.length,
    1,
  )
  assert.equal(
    syntaxOf('type A = {| x: ?string |}\nload((1: any))', 'a.js').calls.length,
    1,
  )
})
