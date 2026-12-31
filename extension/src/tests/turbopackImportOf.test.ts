import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { BundleSource } from '../repositoryBundle'
import { turbopackImportOf } from '../utils/turbopackImportOf'

import { mappingsOf } from './utils/libraryBuildHarness'
import { placeOf } from './utils/madeTurbopackChunk'

/** How Turbopack writes the object of an imported module. */
const RATES = '__TURBOPACK__imported__module__$5b$project$5d2f$rates$2e$ts__'
const DATES = '__TURBOPACK__imported__module__$5b$project$5d2f$dates$2e$ts__'

/**
 * What a proven pause seals of a made-up module.
 * @param source - The file.
 * @param uses - The lines of the code that ran, one for each use of an import, and the words of the file that its map leads each to.
 */
function bundleOf(
  source: string,
  uses: readonly { ran: string; read: string }[],
): BundleSource {
  const mappings = mappingsOf(
    uses.map(({ read }) => {
      const { line, column } = placeOf(source, read)
      return [{ genCol: 0, srcLine: line, srcCol: column }]
    }),
  )
  return {
    sourcePath: '/shop/a.ts',
    mapSource: '/shop/a.ts',
    scriptUrl: 'file:///shop/.next/dev/server/chunks/a._.js',
    source,
    javascript: uses.map(({ ran }) => ran).join('\n'),
    sourceMap: JSON.stringify({
      version: 3,
      sources: ['/shop/a.ts'],
      sourcesContent: [source],
      names: [],
      mappings,
    }),
    chunkPath: '',
    chunkHash: '0'.repeat(64),
  }
}

// Value: protects=an import is read through the expression that Turbopack compiled its use to, under the name the module exports, with the rest of the path; fails_when=the source's name is evaluated, which is unknown at the pause or, for `status`, the browser's own; no_claim=whether the pause can reach the expression
test('an import is read as the code that ran reads it', () => {
  // Arrange
  const bundle = bundleOf(
    [
      "import { status } from './rates'",
      "import { rate as factor } from './rates'",
      "import format from './dates'",
      '',
      'use(status); use(factor); use(format)',
    ].join('\n'),
    [
      { ran: `${RATES}["status"]);`, read: 'status); use(factor)' },
      { ran: `${RATES}["rate"]);`, read: 'factor); use(format)' },
      { ran: `${DATES}["default"]);`, read: 'format)' },
    ],
  )
  // Act
  const read = ['status', 'factor.high', 'format.short.name'].map((path) =>
    turbopackImportOf(path, bundle),
  )
  // Assert
  assert.deepEqual(read, [
    { name: 'status', expression: `${RATES}["status"]` },
    { name: 'factor', expression: `${RATES}["rate"].high` },
    { name: 'format', expression: `${DATES}["default"].short.name` },
  ])
})

// Value: protects=an import of a whole module is read as its object where the code uses that, else as the one member the code reads; fails_when=a member is read from the object of another module, to which Turbopack led a re-export; no_claim=members that the code never reads
test('an import of a whole module is read as the code that ran reads it', () => {
  // Arrange
  const source = [
    "import * as dates from './dates'",
    "import * as rates from './rates'",
    '',
    'use(dates); use(rates.high)',
  ].join('\n')
  const bundle = bundleOf(source, [
    { ran: `${DATES});`, read: 'dates); use(rates' },
    { ran: `${RATES}["high"])`, read: 'rates.high' },
  ])
  // Act
  const read = [
    'dates',
    'dates.short',
    'rates.high.sum',
    'rates.low',
    'rates',
  ].map((path) => turbopackImportOf(path, bundle))
  // Assert
  assert.deepEqual(read, [
    { name: 'dates', expression: DATES },
    { name: 'dates', expression: `${DATES}.short` },
    { name: 'rates', expression: `${RATES}["high"].sum` },
    { name: 'rates', expression: undefined },
    { name: 'rates', expression: undefined },
  ])
})

// Value: protects=an import whose compiled name is not known is named as one, so its value is left out; fails_when=it reads as a plain name, and the browser's `status` or a longer name beside it is shown as the learner's import; no_claim=how the learner is told
test('an import that the code never reads, or reads in two ways, has no expression', () => {
  // Arrange
  const bundle = bundleOf(
    [
      "import { status, statusText, rate } from './rates'",
      '',
      'use(statusText); use(rate); use(rate + 1)',
    ].join('\n'),
    [
      { ran: `${RATES}["statusText"]);`, read: 'statusText);' },
      { ran: `${RATES}["rate"]);`, read: 'rate);' },
      { ran: `${DATES}["rate"] + 1);`, read: 'rate + 1' },
    ],
  )
  // Act
  const read = ['status', 'rate'].map((path) => turbopackImportOf(path, bundle))
  // Assert
  assert.deepEqual(read, [
    { name: 'status', expression: undefined },
    { name: 'rate', expression: undefined },
  ])
})

// Value: protects=a variable of the module's own is read as it is written; fails_when=a local name or a type is taken for an import, so its value is left out; no_claim=a local variable that hides an import
test('a path that begins with no import is left as it is', () => {
  // Arrange
  const bundle = bundleOf(
    "import type { Order } from './rates'\nconst order = 1",
    [{ ran: 'const order = 1;', read: 'const order' }],
  )
  // Act
  const read = ['order.id', 'Order', '[0]'].map((path) =>
    turbopackImportOf(path, bundle),
  )
  // Assert
  assert.deepEqual(read, [undefined, undefined, undefined])
})
