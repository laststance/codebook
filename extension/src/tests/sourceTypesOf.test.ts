import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { SourceTypes, TypeField, TypeShape } from '../utils/writtenType'
import { readFigureSource } from '../wikiFigureSource'

/** The types of a source, as a figure reads them. */
const sourceTypesOf = (lines: string[], path: string): SourceTypes =>
  readFigureSource(lines, path).types()

/** A field as one text: its line, its name and its type. */
const fieldText = ({ name, isOptional, type, line }: TypeField): string =>
  `${line} ${name}${isOptional ? '?' : ''}: ${type.text}`
/** The fields of a shape that has fields of its own. */
const fieldsOf = (shape: TypeShape | undefined): string[] =>
  shape?.form === 'fields' || shape?.form === 'cases'
    ? shape.fields.map(fieldText)
    : [`no fields: ${shape?.form}`]

// Protects: the reader who takes the rows of a figure for the fields of a type. Fails when a type over several lines, a comment, a method, a quoted name or a member without a sign behind it is cut at the wrong place.
test('the fields of an interface keep their types whole, over lines and past comments', () => {
  // Act
  const type = sourceTypesOf(
    [
      '/** interface Old { a: string } */',
      'export interface Row<S, T extends object = {}> {',
      '  readonly id: string // the key',
      '  name?: string;',
      "  'max-size': number, state:",
      "    | 'open'",
      "    | 'shut'",
      '  type: { a: number; b: Map<string, T> }',
      '  load(id: string): Promise<S>',
      '  <A>(action: A): A',
      '  [key: string]: unknown',
      '}',
    ],
    'src/row.ts',
  ).named('Row', 1)

  // Assert
  assert.equal(type?.line, 2)
  assert.deepEqual(
    type.parameters.map(({ name }) => name),
    ['S', 'T'],
  )
  assert.deepEqual(fieldsOf(type.shape), [
    '3 id: string',
    '4 name?: string',
    '5 max-size: number',
    "5 state: 'open' | 'shut'",
    '8 type: { a: number; b: Map<string, T> }',
    '9 load: (id: string): Promise<S>',
    '10 : <A>(action: A): A',
    '11 [key: string]: unknown',
  ])
})

// Protects: the calculation of a type through others. Fails when the parts of an alias are cut inside a list of types or a bracket, or a function's result is taken for a part.
test('an alias is read as its parts, its choices, a name with its types, or the text it is written with', () => {
  // Arrange
  const types = sourceTypesOf(
    [
      "type Open = Omit<Row, 'id' | 'at'> & {",
      '  id: number',
      '} & Partial<Pick<Row, "at">>',
      'type State =',
      "  | 'open'",
      '  | Shut',
      'type Run = (state: State) => State | undefined',
      'type Last<T> = T extends [infer A] ? A : never',
      'type Keyed = { [K in State]: string }',
      'interface Page extends Row, Base<Row> { size: number }',
      "import type { Row } from './row'",
      'const type = 3',
    ],
    'src/open.ts',
  )
  const formOf = (name: string): unknown => {
    const shape = types.named(name, 1)?.shape
    if (shape?.form === 'all' || shape?.form === 'one')
      return [shape.form, ...shape.parts.map(({ text }) => text)]
    return [shape?.form, shape?.text]
  }

  // Act / Assert
  assert.deepEqual(types.lines, [1, 4, 7, 8, 9, 10])
  assert.deepEqual(formOf('Open'), [
    'all',
    "Omit<Row, 'id' | 'at'>",
    '{ id: number }',
    'Partial<Pick<Row, "at">>',
  ])
  assert.deepEqual(formOf('State'), ['one', "'open'", 'Shut'])
  assert.deepEqual(formOf('Run'), [
    'text',
    '(state: State) => State | undefined',
  ])
  assert.deepEqual(formOf('Last'), ['text', 'T extends [infer A] ? A : never'])
  assert.deepEqual(formOf('Keyed'), ['text', '{ [K in State]: string }'])
  // The last part of an interface that extends others is its own fields.
  assert.deepEqual(formOf('Page'), ['all', 'Row', 'Base<Row>', ''])
})

// Protects: the reader of a Rust, Swift or Go project. Fails when an attribute, a visibility, a tag, a value or a function is taken for a part of a field.
test('a struct and an enum of Rust, Swift and Go give their fields and cases', () => {
  // Act
  const rust = sourceTypesOf(
    [
      "pub struct Door<'a> {",
      '    #[serde(default)]',
      '    pub(crate) keys: HashMap<String, Key>,',
      "    name: &'a str,",
      '}',
      'enum Ring {',
      '    Once,',
      '    Often { times: u8 },',
      '}',
    ],
    'door.rs',
  )
  const swift = sourceTypesOf(
    [
      'struct Door {',
      '  @State private var isOpen: Bool = false',
      '  let keys: [Key]',
      '  func open() { isOpen = true }',
      '}',
      'enum Ring {',
      '  case once, often(Int)',
      '}',
    ],
    'Door.swift',
  )
  const go = sourceTypesOf(
    [
      'type Id int',
      'type Door struct {',
      '\tsync.Mutex',
      '\tKeys []Key `json:"keys"`',
      '}',
    ],
    'door.go',
  )

  // Assert
  assert.deepEqual(fieldsOf(rust.named('Door', 1)?.shape), [
    '3 keys: HashMap<String, Key>',
    "4 name: &'a str",
  ])
  assert.deepEqual(fieldsOf(rust.named('Ring', 1)?.shape), [
    '7 Once: ',
    '8 Often: { times: u8 }',
  ])
  assert.deepEqual(fieldsOf(swift.named('Door', 1)?.shape), [
    '2 isOpen: Bool',
    '3 keys: [Key]',
    '4 open: ()',
  ])
  assert.deepEqual(fieldsOf(swift.named('Ring', 1)?.shape), [
    '7 once: ',
    '7 often: (Int)',
  ])
  assert.deepEqual(fieldsOf(go.named('Door', 1)?.shape), [
    // A type that stands in another one whole has no name of its own.
    '3 : sync.Mutex',
    '4 Keys: []Key',
  ])
  assert.equal(go.named('Id', 1), undefined)
})

// Protects: the reader who opens a name: it stands for one type, or stays a name. Fails when one of two types of a name is chosen, or a language nobody reads here is guessed at.
test('a name two types share, and a file of another language, stand for nothing', () => {
  // Act
  const twice = sourceTypesOf(
    ['type Row = { id: string }', 'type Row = { at: number }'],
    'src/row.ts',
  )
  const other = sourceTypesOf(['class Row { String id; }'], 'Row.java')

  // Assert
  assert.equal(twice.named('Row', 1), undefined)
  assert.deepEqual(twice.lines, [1, 2])
  assert.deepEqual(other.lines, [])
})

// Protects: the reader who opens a name inside a function or a module of its own. Fails when a type of one block is taken for that of another.
test('a name stands for the type of the nearest block, and two interfaces of one block are one', () => {
  // Act
  const types = sourceTypesOf(
    [
      'interface Row { id: string }',
      'function draw() {',
      '  type Row = { drawn: true }',
      '  return 1',
      '}',
      "declare module 'rows' {",
      '  interface Row { theirs: true }',
      '}',
      'interface Row { at: number }',
    ],
    'src/row.ts',
  )

  // Assert
  assert.deepEqual(fieldsOf(types.named('Row', 9)?.shape), [
    '1 id: string',
    '9 at: number',
  ])
  assert.deepEqual(fieldsOf(types.named('Row', 4)?.shape), ['3 drawn: true'])
  assert.deepEqual(fieldsOf(types.at(7)?.shape), ['7 theirs: true'])
})

// Protects: the reader of an `enum` of flags or of a class with a calculated value. Fails when a `<` that compares or shifts is taken for the start of a list of types, and the members behind it are swallowed.
test('a sign of calculation opens no list of types', () => {
  // Act
  const script = sourceTypesOf(
    ['enum Flag {', '  Read = 1 << 0,', '  Write = 1 << 1,', '}'],
    'src/flag.ts',
  )
  const rust = sourceTypesOf(
    ['enum Flag {', '    Read = 1 << 0,', '    Write = 1 << 1,', '}'],
    'flag.rs',
  )
  const swift = sourceTypesOf(
    [
      'struct Room {',
      '  let isSmall = 1 < 2',
      '  let doors: [String: Set<Door>]',
      '}',
    ],
    'Room.swift',
  )

  // Assert
  assert.deepEqual(fieldsOf(script.named('Flag', 1)?.shape), [
    '2 Read: = 1 << 0',
    '3 Write: = 1 << 1',
  ])
  assert.deepEqual(fieldsOf(rust.named('Flag', 1)?.shape), [
    '2 Read: = 1 << 0',
    '3 Write: = 1 << 1',
  ])
  assert.deepEqual(fieldsOf(swift.named('Room', 1)?.shape), [
    '2 isSmall: ',
    '3 doors: [String: Set<Door>]',
  ])
})

// Protects: the reader of a Go project with types that are given others, and of one that declares several at once. Fails when such a type is not found, or its fields are cut wrongly.
test('Go types with parameters, in a list, and with members of every kind are read', () => {
  // Act
  const types = sourceTypesOf(
    [
      'type (',
      '\tPage[T any, K comparable] struct {',
      '\t\tRows []T',
      '\t\tCache[K, T]',
      '\t\tarr [4]T',
      '\t\tnext, last *Page[T, K]',
      '\t}',
      '\tStore interface {',
      '\t\tio.Reader',
      '\t\tGet(id string) (Row, error)',
      '\t}',
      ')',
      'type Row = struct { ID int }',
    ],
    'page.go',
  )

  // Assert
  assert.deepEqual(types.lines, [2, 8, 13])
  assert.deepEqual(
    types.named('Page', 2)?.parameters.map(({ name }) => name),
    ['T', 'K'],
  )
  assert.deepEqual(fieldsOf(types.named('Page', 2)?.shape), [
    '3 Rows: []T',
    '4 : Cache[K, T]',
    '5 arr: [4]T',
    '6 next: *Page[T, K]',
    '6 last: *Page[T, K]',
  ])
  assert.deepEqual(fieldsOf(types.named('Store', 8)?.shape), [
    '9 : io.Reader',
    '10 Get: (id string) (Row, error)',
  ])
  assert.deepEqual(fieldsOf(types.named('Row', 13)?.shape), ['13 ID: int'])
})

// Protects: the reader who opens a name of another file. Fails when a name of a library, or one a source takes from elsewhere, is said to lead into the project.
test('a name leads where its imports say, and nowhere without one', () => {
  // Act
  const script = sourceTypesOf(
    [
      "import type { Ship as Boat } from './ship'",
      "import * as types from './types'",
      'type Row = { boat: Boat; at: Date }',
      "export * from './more'",
      'export { type Row as Line }',
    ],
    'src/row.ts',
  )
  const rust = sourceTypesOf(
    ['use crate::ship::{Ship, Berth as Place};', 'use serde::Value;'],
    'src/row.rs',
  )

  // Assert
  assert.deepEqual(script.wayOf('Boat', 3), {
    kind: 'module',
    specifier: './ship',
    exported: 'Ship',
  })
  assert.deepEqual(script.wayOf('types.Ship', 3), {
    kind: 'module',
    specifier: './types',
    exported: 'Ship',
  })
  assert.equal(script.wayOf('Date', 3), undefined)
  assert.deepEqual(script.given('Line'), [script.named('Row', 3)])
  assert.deepEqual(script.given('Other'), [
    { kind: 'module', specifier: './more', exported: 'Other' },
  ])
  assert.deepEqual(rust.wayOf('Place', 1), {
    kind: 'module',
    specifier: 'crate::ship',
    exported: 'Berth',
  })
  assert.equal(rust.wayOf('Value', 1), undefined)
  assert.deepEqual(
    sourceTypesOf(['use super::*;'], 'src/tests.rs').wayOf('Ship', 1),
    { kind: 'module', specifier: 'super', exported: 'Ship' },
  )
})

// Protects: the reader of a component file, whose types stand below its markup. Fails when a line or a text is counted from the start of the script and not of the file.
test('the types of a component file stand on the lines of the file', () => {
  // Act
  const types = sourceTypesOf(
    [
      '<template><p>type Row = 3</p></template>',
      '<script setup lang="ts">interface Row { id: string }',
      'interface Page { rows: Row[] }',
      '</script>',
    ],
    'src/Page.vue',
  )

  // Assert
  assert.deepEqual(types.lines, [2, 3])
  assert.deepEqual(fieldsOf(types.named('Row', 2)?.shape), ['2 id: string'])
  assert.deepEqual(fieldsOf(types.named('Page', 3)?.shape), ['3 rows: Row[]'])
})
