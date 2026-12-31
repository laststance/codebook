import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Protocol } from 'devtools-protocol'

import { compiledNameReader } from '../utils/compiledNameReader'

import { madeMap, placeOf } from './utils/madeTurbopackChunk'

/** How Turbopack writes the object of the imported module. */
const RATES = '__TURBOPACK__imported__module__rates__'

/**
 * Reads the import `status` at a pause in a made-up module on Turbopack.
 * @param module.source - The file.
 * @param module.code - The code that ran; its words are mapped to those of the file in turn.
 * @param module.renamed - A variable of the module that the file calls `status`.
 * @param at - The words of the code at which it paused.
 * @param variables - What V8 lists in the scopes, innermost first: every variable of the paused function, and of an outer one those that an inner one uses.
 */
async function statusAt(
  {
    source: written,
    code,
    renamed = 'status',
  }: { source: string; code: string; renamed?: string },
  at: string,
  variables: readonly (readonly string[])[],
) {
  const { line, column } = placeOf(code, at)
  const own = code.lastIndexOf('{', code.indexOf(at))
  const placeIn = (offset: number): Protocol.Debugger.Location => {
    const before = code.slice(0, offset).split('\n')
    return {
      scriptId: '7',
      lineNumber: before.length - 1,
      columnNumber: before.at(-1)!.length,
    }
  }
  // Of one length, so that every place stays where it is.
  const source = written.replaceAll(renamed, 'status'.padEnd(renamed.length))
  const map = madeMap({
    code,
    source: { address: '/shop/lib/total.ts', text: written },
  })
  const names = (map.names as string[]).map((name) =>
    name === renamed ? 'status' : name,
  )
  const nameOf = await compiledNameReader({
    bundle: {
      sourcePath: '/shop/lib/total.ts',
      mapSource: '/shop/lib/total.ts',
      scriptUrl: 'file:///shop/.next/dev/server/chunks/a._.js',
      source,
      javascript: code,
      sourceMap: JSON.stringify({ ...map, sourcesContent: [source], names }),
      chunkPath: '/shop/.next/dev/server/chunks/a._.js',
      chunkHash: '0'.repeat(64),
      ownPart: { start: 0, end: code.length },
    },
    frame: {
      location: { scriptId: '7', lineNumber: line, columnNumber: column },
      scopeChain: variables.map((_, index) => ({
        type: index === 0 ? 'local' : 'closure',
        object: { type: 'object', objectId: String(index) },
        ...(index === 0 && {
          startLocation: placeIn(own),
          endLocation: placeIn(code.indexOf('}', own)),
        }),
      })),
    },
    paths: ['status'],
    propertiesOf: async (objectId) => ({
      result: variables[Number(objectId)]!.map((name) => ({
        name,
        configurable: true,
        enumerable: true,
      })),
    }),
  })
  return nameOf('status')
}

const IMPORT = "import { status } from './rates'"

// Value: protects=an import is read as the module that ran reads it, beside the learner's own variables; fails_when=its plain name is asked for, which is unknown at the pause or the page's own `status`
test('an import that nothing hides is read through its compiled name', async () => {
  // Act
  const read = await statusAt(
    {
      source: [
        IMPORT,
        'export function total() {',
        '  const sum = 1',
        '  return use(status, sum)',
        '}',
      ].join('\n'),
      code: [
        'function total() {',
        '  const sum = 1',
        `  return use(${RATES}["status"], sum)`,
        '}',
      ].join('\n'),
    },
    'const sum',
    [['sum']],
  )
  // Assert
  assert.deepEqual(read, {
    kind: 'renamed',
    compiledPath: `${RATES}["status"]`,
  })
})

// Value: protects=the learner is never shown the import's value for a variable of their own that has its name; fails_when=a variable of an outer function that V8 does not list, because the paused one does not use it, is taken for none
test('an import is not read where a variable of the same name may hide it', async () => {
  // Arrange
  const lines = [
    'export function total(price) {',
    '  const status = price',
    '  return each(() => {',
    '    const sum = 1',
    '    return sum',
    '  })',
    '}',
    'export function shown() {',
    '  return use(status)',
    '}',
  ]
  // Act
  const read = await statusAt(
    {
      source: [IMPORT, ...lines].join('\n'),
      code: lines
        .join('\n')
        .replaceAll('export ', '')
        .replace('use(status)', `use(${RATES}["status"])`),
    },
    'const sum',
    [['sum'], []],
  )
  // Assert
  assert.deepEqual(read, { kind: 'unknown-import' })
})

// Value: protects=a variable of the learner's that the compiler gave a number is read, and not the import whose name it has in the file; fails_when=the import comes first wherever a path begins with its name
test('a renamed variable of the module comes before an import of its name', async () => {
  // Arrange
  const lines = [
    'export function total(price) {',
    '  const status1 = price',
    '  return keep(status1)',
    '}',
    'export function shown() {',
    '  return use(status)',
    '}',
  ]
  // Act
  const read = await statusAt(
    {
      source: [IMPORT, ...lines].join('\n'),
      code: lines
        .join('\n')
        .replaceAll('export ', '')
        .replace('use(status)', `use(${RATES}["status"])`),
      renamed: 'status1',
    },
    'keep(',
    [['price', 'status1']],
  )
  // Assert
  assert.deepEqual(read, { kind: 'renamed', compiledPath: 'status1' })
})
