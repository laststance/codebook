import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Protocol } from 'devtools-protocol'
import { transform } from 'esbuild'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { inlineSourceMapOf } from '../utils/extractDevelopmentModule'
import { renamedVariableReader } from '../utils/renamedVariableReader'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { pausedInNode } from './utils/pausedInNode'

/** What Vite 7.3.6 (esbuild) made of `drafts.ts`, whose functions hide an outer `title` and one of which has a `title2` of its own. */
const FIXTURE = join(__dirname, '../../src/tests/fixtures/vite-server-module/')

/** Why a value is missing whose name another variable may bear. */
const UNCERTAIN =
  'The compiler renamed a variable of this name, and nothing proves which variable stands for it at this exact frame, so none was read.'

/** Base64 digits a source map's VLQ fields are written in. */
const BASE64 =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Writes one signed number as a VLQ field. */
function vlq(value: number): string {
  let rest = value < 0 ? -value * 2 + 1 : value * 2
  let field = ''
  do {
    let digit = rest % 32
    rest = Math.floor(rest / 32)
    if (rest > 0) digit += 32
    field += BASE64[digit]
  } while (rest > 0)
  return field
}

/**
 * Builds a one-line map whose segments all point at original line 0, column 0 and carry a name.
 * @param names - The map's `names`.
 * @param mapped - Each mapping: the text `at` found inside the text `inside` (or in the script when absent), and the name it carries.
 * @param script - The generated script.
 */
function mapOf(
  names: string[],
  mapped: { at: string; inside?: string; name: string }[],
  script: string,
): string {
  const columns = mapped
    .map(({ at, inside, name }) => ({
      column:
        inside === undefined
          ? script.indexOf(at)
          : script.indexOf(inside) + inside.indexOf(at),
      nameIndex: names.indexOf(name),
    }))
    .sort((left, right) => left.column - right.column)
  let previousColumn = 0,
    previousName = 0
  const segments = columns.map(({ column, nameIndex }) => {
    const segment = `${vlq(column - previousColumn)}${vlq(0)}${vlq(0)}${vlq(0)}${vlq(nameIndex - previousName)}`
    previousColumn = column
    previousName = nameIndex
    return segment
  })
  return JSON.stringify({
    version: 3,
    sources: ['src/lib.ts'],
    names,
    mappings: segments.join(','),
  })
}

/** One scope of a paused frame: the text of the script it covers and the variables V8 lists in it. */
type ScopeAt = { text: string; variables: string[] }

/**
 * Asks what stands for a name at a pause in a one-line script.
 * @param path - The inspected path.
 * @param script - The script that ran.
 * @param sourceMap - Its map.
 * @param pausedAt - The text the frame is paused at.
 * @param scopes - Its scopes, the paused function's own first.
 * @returns The path that is read: the compiled one, the declared one, or `uncertain`.
 * @example await readAt('v.length', script, map, 'return q', scopes) // => 'q.length'
 */
async function readAt(
  path: string,
  script: string,
  sourceMap: string,
  pausedAt: string,
  scopes: ScopeAt[],
): Promise<string> {
  const place = (columnNumber: number): Protocol.Debugger.Location => ({
    scriptId: '1',
    lineNumber: 0,
    columnNumber,
  })
  const read = await renamedVariableReader({
    script,
    sourceMap,
    paths: [path],
    frame: {
      location: place(script.indexOf(pausedAt)),
      scopeChain: [
        ...scopes.map(({ text }, index) => ({
          type: index === 0 ? ('local' as const) : ('closure' as const),
          object: { type: 'object' as const, objectId: `${index}` },
          startLocation: place(script.indexOf(text)),
          endLocation: place(script.indexOf(text) + text.length),
        })),
        { type: 'global', object: { type: 'object', objectId: 'global' } },
      ],
    },
    propertiesOf: async (objectId) => ({
      result: scopes[Number(objectId)]!.variables.map((name) => ({
        name,
        configurable: true,
        enumerable: true,
      })),
    }),
  })
  const variable = read(path)
  if (variable === undefined) return path
  return variable.kind === 'renamed' ? variable.compiledPath : variable.kind
}

const OUTER =
  'function o(){var l=0;function h(){return l}function d(t){return t.type}function k(){return 1}}'
const SCRIPT = `${OUTER};`

// Value: protects=the values of a stop on Vite 6 and 7, in the page and in Vite's server: a `title` that hides an outer one is compiled to `title2`, and the outer one was shown as its value; fails_when=the name is evaluated as the source writes it, or a variable V8 does not list is replaced by the outer one; no_claim=another version of Vite than the recorded one
for (const recorded of [
  { side: 'page', file: 'drafts-served-by-vite-7.js.txt', extension: 'mjs' },
  { side: 'server', file: 'drafts-ran-in-vite-7.js.txt', extension: 'cjs' },
] as const)
  test(`a name that hides an outer one is read as the source means it at every place of a ${recorded.side} module compiled by Vite 7`, async (context) => {
    // Arrange
    const text = await readFile(join(FIXTURE, recorded.file), 'utf8')
    const { valuesAt } = await pausedInNode(context, {
      // Vite's module runner calls the function with its helpers; the names it exports are what a test calls.
      text:
        recorded.extension === 'mjs'
          ? text
          : `${text}({}, {}, null, null, null, (name, get) => Object.defineProperty(globalThis.ran, name, { get, enumerable: true }))`,
      sourceMap: inlineSourceMapOf(text),
      extension: recorded.extension,
    })
    // Act
    const read = {
      hidesTheOuter: await valuesAt("ran.send(1, ' Tea ')", 'const sent =', [
        'title',
        'draft.id',
      ]),
      inItsCallback: await valuesAt("ran.send(1, ' Tea ')", 'title3.title', [
        'title.title',
      ]),
      whereNoCallbackUsesIt: await valuesAt(
        "ran.send(1, ' Tea ')",
        'seen.add(',
        ['title'],
      ),
      whereTheOuterIsMeant: await valuesAt(
        "ran.rename(1, ' Oat ')",
        'found.title = ',
        ['title', 'title2'],
      ),
    }
    // Assert
    assert.deepEqual(read, {
      hidesTheOuter: { title: 'Tea', 'draft.id': 1 },
      inItsCallback: { 'title.title': 'Milk' },
      whereNoCallbackUsesIt: { title: UNCERTAIN },
      whereTheOuterIsMeant: { title: 'Untitled', title2: 'Oat' },
    })
  })

/** Functions whose `title` is declared in a block, a loop, a pattern or another function, beside an outer `title` that a callback uses. */
const DECLARED_IN_BLOCKS = `
const title: string = 'the outer title'
export const outer = () => title
export function inIf(show: boolean) {
  if (show) { var title = 'in the if' }
  console.log('after the if', title)
}
export function inFor() {
  for (var title of ['first', 'last']) console.log(title)
  console.log('after the for', title)
}
export function inTry() {
  try { throw new Error('no') } catch { var title = 'in the catch' }
  console.log('after the try', title)
}
export function inSwitch(kind: number) {
  switch (kind) { case 1: var { title } = { title: 'in the case' } }
  console.log('after the switch', title)
}
export function usedByNoCallback(show: boolean) {
  if (show) { var title = 'used by no callback' }
  ;[1].forEach(() => { console.log('in the callback') })
}
export function ofOthers() {
  if (outer()) { const title = 'a const'; console.log(title) }
  { class title {} console.log(title.name) }
  for (let title = 0; title < 1; title++) console.log(title)
  function ended() { if (outer()) { var title = 'of an ended function' } return title }
  ended()
  ;[1].forEach(() => { console.log('the outer is meant') })
}
`

// Value: protects=[P1] of the final Codex check of 0.2.197: a renamed variable that lives longer than the block it is declared in, whose place was dropped with the block, so the outer variable of the same name was shown; fails_when=a `var` of an ended `if`, loop, `catch`, `switch` or pattern is not found, or a `const`, `class`, `let` or a `var` of another function hides the outer one; no_claim=code that no compiler renames
test('a var is read behind the block that declares it, and what ends with its block or function never hides the outer name', async (context) => {
  // Arrange
  const { code, map } = await transform(DECLARED_IN_BLOCKS, {
    loader: 'ts',
    sourcemap: 'both',
    sourcesContent: true,
  })
  const { valuesAt } = await pausedInNode(context, {
    text: code,
    sourceMap: map,
    extension: 'mjs',
  })
  const titleAt = async (call: string, place: string): Promise<unknown> =>
    (await valuesAt(call, `console.log("${place}"`, ['title'])).title
  // Act
  const read = [
    await titleAt('ran.inIf(true)', 'after the if'),
    await titleAt('ran.inFor()', 'after the for'),
    await titleAt('ran.inTry()', 'after the try'),
    await titleAt('ran.inSwitch(1)', 'after the switch'),
    await titleAt('ran.usedByNoCallback(true)', 'in the callback'),
    await titleAt('ran.ofOthers()', 'the outer is meant'),
  ]
  // Assert
  assert.deepEqual(read, [
    'in the if',
    'last',
    'in the catch',
    'in the case',
    UNCERTAIN,
    'the outer title',
  ])
})

// Value: protects=the same fault at a page stop of a run, end to end through its inspection; fails_when=the run reads the outer `nextTheme` or asks nothing of the frame's scopes; no_claim=a real browser
test('a page stop shows the value of the variable the compiler numbered, not of the outer one with the same name', async (context) => {
  // Arrange
  const { run } = await configuredRuntimeHarness(context, undefined, [], {
    adapter: 'vite-dev',
    moduleJavascript: 'const nextTheme2 = "dark";',
    sourceMapNames: ['nextTheme'],
    mappings: 'AAAA,MAAMA',
    pausedScopes: [['nextTheme2'], ['nextTheme']],
    capturedValue: 'the outer theme',
    inspectionScope: { nextTheme2: 'dark' },
  })
  await run.prepare()
  // Act
  run.action('press', 'repository-click')
  const snapshot = await waitUntil(
    () => run.view().participants.browser?.snapshot,
    'the page stop',
  )
  // Assert
  assert.equal(snapshot.values['value:nextTheme'], 'dark')
})

// Value: protects=native finding (VS Code, 52c4934e): a library stop in a minified build reads a source name through the map names; fails_when=the closure binding `currentState` is not found under its generated name `l`; no_claim=which scope V8 reports for other build tools
test('a closure binding the minifier renamed is read under its own name, with the rest of the path', async () => {
  // Arrange
  const map = mapOf(
    ['currentState'],
    [
      { at: 'l=0', inside: OUTER, name: 'currentState' },
      { at: 'l}', inside: 'return l}', name: 'currentState' },
    ],
    SCRIPT,
  )
  // Act
  const read = await readAt('currentState.length', SCRIPT, map, 'return 1', [
    { text: '(){return 1}', variables: [] },
    { text: OUTER, variables: ['l'] },
  ])
  // Assert
  assert.equal(read, 'l.length')
})

// Value: protects=never guess: two variables of the deciding scope for one source name; fails_when=the first of two candidates is read, which could be another variable; no_claim=how a minifier chooses names
test('a source name that two variables of one scope stand for is not read', async () => {
  // Arrange
  const script = 'function o(){var a=0,b=1;return a+b}'
  const map = mapOf(
    ['value'],
    [
      { at: 'a=0', name: 'value' },
      { at: 'b=1', name: 'value' },
    ],
    script,
  )
  // Act
  const read = await readAt('value', script, map, 'return', [
    { text: '(){var a=0,b=1;return a+b}', variables: ['a', 'b'] },
  ])
  // Assert
  assert.equal(read, 'uncertain')
})

// Value: protects=a name the map does not carry keeps the plain read; fails_when=a name is invented for an unmapped source name, or the debugger is asked for scopes nobody needs; no_claim=maps without names
test('a source name without any mapping is read as written, and the debugger is asked nothing', async () => {
  // Arrange
  const map = mapOf(['other'], [{ at: 'l=0', name: 'other' }], SCRIPT)
  let asked = 0
  // Act
  const read = await renamedVariableReader({
    script: SCRIPT,
    sourceMap: map,
    paths: ['currentState'],
    frame: {
      location: { scriptId: '1', lineNumber: 0, columnNumber: 0 },
      scopeChain: [],
    },
    propertiesOf: async () => {
      asked++
      return { result: [] }
    },
  })
  // Assert
  assert.equal(read('currentState'), undefined)
  assert.equal(asked, 0)
})

// Value: protects=the innermost scope that holds the name decides, so a hiding inner variable beats an outer one, and the outer one is meant again outside; fails_when=the outer scope is read first, or a variable of an ended function counts; no_claim=block scopes
test('an inner variable of the name wins inside its function, and the outer one is read outside of it', async () => {
  // Arrange
  const script = 'function o(i){var p=1;function n(){var q=2;return q}return i}'
  const map = mapOf(
    ['v'],
    [
      { at: 'q=2', name: 'v' },
      { at: 'i)', name: 'v' },
    ],
    script,
  )
  const outer = {
    text: '(i){var p=1;function n(){var q=2;return q}return i}',
    variables: ['i', 'p', 'n'],
  }
  // Act
  const inside = await readAt('v', script, map, 'return q', [
    { text: '(){var q=2;return q}', variables: ['q'] },
    outer,
  ])
  const outside = await readAt('v', script, map, 'return i', [outer])
  // Assert
  assert.deepEqual([inside, outside], ['q', 'i'])
})

// Value: protects=a property access that shares the source name is not a variable; fails_when=`s.currentState` counts as a second candidate and blocks a clear binding; no_claim=computed keys
test('a mapped property access is not counted as a variable of the frame', async () => {
  // Arrange
  const script = 'function o(){var l=0;return s.currentState+l}'
  const map = mapOf(
    ['currentState'],
    [
      { at: 'l=0', name: 'currentState' },
      { at: 'currentState+', name: 'currentState' },
    ],
    script,
  )
  // Act
  const read = await readAt('currentState', script, map, 'return', [
    { text: '(){var l=0;return s.currentState+l}', variables: ['l'] },
  ])
  // Assert
  assert.equal(read, 'l')
})

// Value: protects=a wrong value is never saved as observed: an inner function that uses the generated identifier for another name makes the evaluation read the inner variable; fails_when=the outer `a` is chosen although the paused function binds `a` as `other`; no_claim=block scopes
test('a variable the paused function uses for another source name is not read', async () => {
  // Arrange
  const script = 'function o(){var a=0;function i(a){return a}return a}'
  const map = mapOf(
    ['currentState', 'other'],
    [
      { at: 'a=0', name: 'currentState' },
      { at: 'a)', name: 'other' },
    ],
    script,
  )
  const scopes = [
    { text: '(a){return a}', variables: ['a'] },
    { text: script, variables: ['a'] },
  ]
  // Act
  const reads = [
    await readAt('currentState', script, map, 'return a}r', scopes),
    await readAt('other', script, map, 'return a}r', scopes),
  ]
  // Assert
  assert.deepEqual(reads, ['uncertain', 'a'])
})

// Value: protects=the plain name being another source variable's, as when esbuild gives `note` the name `note2` and the source has a `note2` too; fails_when=`note2` is evaluated as written and shows the value of `note`; no_claim=which number esbuild takes
test('a name that the compiler gave to another variable is never read as written', async () => {
  // Arrange
  const script = 'function o(){var note2=0,note22=1;return note2}'
  const map = mapOf(
    ['note', 'note2'],
    [
      { at: 'note2=0', name: 'note' },
      { at: 'note22=1', name: 'note2' },
    ],
    script,
  )
  // Act
  const read = await readAt('note2', script, map, 'return', [
    {
      text: '(){var note2=0,note22=1;return note2}',
      variables: ['note2', 'note22'],
    },
  ])
  // Assert
  assert.equal(read, 'note22')
})

// Value: protects=a debugger that does not answer for the scopes: without them no variable is proven; fails_when=the failure is taken for a frame without variables and the outer name is read; no_claim=why the debugger did not answer
test('a renamed name is not read when the debugger does not answer for the scopes of the frame', async () => {
  // Arrange
  const script = 'function o(){var title2=0;return title2}'
  const map = mapOf(['title'], [{ at: 'title2=0', name: 'title' }], script)
  // Act
  const read = await renamedVariableReader({
    script,
    sourceMap: map,
    paths: ['title'],
    frame: {
      location: { scriptId: '1', lineNumber: 0, columnNumber: 26 },
      scopeChain: [
        { type: 'local', object: { type: 'object', objectId: 'gone' } },
      ],
    },
    propertiesOf: async () => {
      throw new Error('Cannot find context with specified id')
    },
  })
  // Assert
  assert.deepEqual(read('title'), { kind: 'uncertain' })
})

// Value: protects=a map whose walk a size limit cuts short never resolves a name from the partial list read so far; fails_when=`currentState` is rewritten to `l` although the unread rest of the map may bind the name to another variable; why_new=Cycle 0105 hosted review (partial scan ignored); seam=a map with more generated lines than DEFAULT_SOURCE_MAP_LIMITS allows; no_claim=which limit stops the walk
test('a source map larger than the scan limits leaves the name as written instead of using the part read', async () => {
  // Arrange
  const readable = mapOf(
    ['currentState'],
    [{ at: 'l=0', name: 'currentState' }],
    SCRIPT,
  )
  // 1,000,001 empty generated lines exceed the scan's line limit after the one mapping that resolves.
  const oversized = JSON.stringify({
    ...JSON.parse(readable),
    mappings: `${JSON.parse(readable).mappings}${';'.repeat(1_000_001)}`,
  })
  const scopes = [
    { text: '(){return 1}', variables: [] },
    { text: OUTER, variables: ['l'] },
  ]
  // Act
  const reads = [
    await readAt('currentState', SCRIPT, readable, 'return 1', scopes),
    await readAt('currentState', SCRIPT, oversized, 'return 1', scopes),
  ]
  // Assert
  assert.deepEqual(reads, ['l', 'currentState'])
})
