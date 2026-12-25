import assert from 'node:assert/strict'
import { test } from 'node:test'

import { declarationSourceOf } from '../utils/definitionLinesOf'
import { lexicalPlaceOf } from '../utils/lexicalPlaceOf'

/** Finds what `rows` means on the line that ends with `// use`. */
function placeOfRows(path: string, lines: string[]): number | string {
  const useLine = lines.findIndex((line) => /(?:\/\/|#) use$/.test(line))
  return lexicalPlaceOf(declarationSourceOf({ path, lines }), 'rows', useLine)
}

// Bug: a name was explained with the value it has in the function above the one that was asked about.
test('a name means the declaration of its own block or one around it, and none of a function beside it', () => {
  // Arrange
  const besideAnother = [
    'const first = () => {',
    '  const rows = 91',
    '  return rows',
    '}',
    'const second = () => {',
    '  return show(rows) // use',
    '}',
  ]
  const inItsBlock = [
    'const rows = 91',
    'const second = () => {',
    '  const rows = 5',
    '  if (isWide) {',
    '    show(rows) // use',
    '  }',
    '}',
  ]
  const aroundIt = [
    'const rows = 5',
    'const first = () => {',
    '  const rows = 91',
    '}',
    'const second = () => show(rows) // use',
  ]

  // Act / Assert
  assert.equal(placeOfRows('a.ts', besideAnother), 'none')
  assert.equal(placeOfRows('a.ts', inItsBlock), 2)
  assert.equal(placeOfRows('a.ts', aroundIt), 0)
})

// Bug: a parameter was explained with a constant of the same name outside its function.
test('a parameter hides a declaration outside its function, in every way a function is written', () => {
  // Arrange
  const functions: [path: string, lines: string[]][] = [
    ['a.ts', ['function show(rows) {', '  return rows // use', '}']],
    ['a.ts', ['const show = (rows: number) => {', '  rows() // use', '}']],
    [
      'a.ts',
      [
        'export function show({',
        '  rows,',
        '  label,',
        '}: Props) {',
        '  return rows // use',
        '}',
      ],
    ],
    ['a.ts', ['list.map((rows) => rows + 1) // use']],
    ['a.py', ['def show(rows):', '    return rows # use']],
    ['a.swift', ['func show(rows: Int) {', '  print(rows) // use', '}']],
    ['a.rs', ['fn show(rows: usize) {', '    print(rows) // use', '}']],
  ]

  // Act
  const places = functions.map(([path, lines]) =>
    placeOfRows(path, ['const rows = 91', ...lines]),
  )

  // Assert
  assert.deepEqual(
    places,
    functions.map(() => 'parameter'),
  )
})

// Bug: the list a loop goes through, and a value a parameter takes when it is left out, counted as parameters, and the constant they read was not explained.
test('a name that a loop or a default only reads means the declaration outside', () => {
  // Arrange
  const readers: [path: string, lines: string[]][] = [
    ['a.ts', ['for (const row of rows) {', '  show(rows) // use', '}']],
    ['a.py', ['for row in rows:', '    show(rows) # use']],
    ['a.ts', ['const show = (other = rows) => {', '  return rows // use', '}']],
  ]

  // Act
  const places = readers.map(([path, lines]) =>
    placeOfRows(path, ['const rows = 5', ...lines]),
  )

  // Assert
  assert.deepEqual(places, [0, 0, 0])
})
