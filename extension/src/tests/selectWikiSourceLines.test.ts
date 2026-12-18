import assert from 'node:assert/strict'
import { test } from 'node:test'

import { longFunctionWindowsOf } from '../utils/anchorClusters'
import {
  enclosingLongDeclarationOf,
  longDeclarationHeadOfLine,
} from '../utils/codeUnitOfLine'
import { declaresPriorityTerm } from '../utils/declaresPriorityTerm'
import { matchesRouteIdentifier } from '../utils/matchesRouteIdentifier'
import { selectWikiSourceLines } from '../utils/selectWikiSourceLines'

// Value: protects=the excerpt of a long file whose question words match 80 or more lines: a doc comment inside an object literal brings the method it documents, closed by `},`, whole into the excerpt; fails_when=the excerpt keeps only the matching lines, so the comment arrives without the method body (Cycle 0121 F3, P03 createStore.ts:347-374), or the method's block is ended at the object's closing brace instead of its own; why_new=Cycle 0122 F3 (hypothesis A); seam=none; no_claim=that an editor model answers from the body
test('a doc comment matching the question brings the object method it documents into a long file excerpt', () => {
  // Arrange
  const lines = [
    'export function createSource(getState) {',
    '  return {',
    '    /**',
    "     * Sends the observable's current store value.",
    '     */',
    '    watch(observer) {',
    '      observer.next(getState())',
    '      return () => undefined',
    '    },',
    '    close() {',
    '      return undefined',
    '    },',
    '  }',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  for (const unitLine of [2, 3, 4, 5, 6, 7, 8])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
  assert.equal(selected.includes(9), false, 'close() stays out')
  assert.equal(selected.length, 80)
})

// Value: protects=a matching comment too long to travel with its function: the anchor line still comes with the declaration it documents, without the rest of the comment, so the unit stays within 40 lines; fails_when=the comment's length drops the declaration too (the anchor arrives alone, as before Cycle 0122), or the whole 41-line unit is taken past its 40-line limit; why_new=Cycle 0122 F3 (hypothesis A, the 40-line unit cap of D3); seam=none; no_claim=that 40 lines is the best cap for every repository
test('a comment that would take its function past 40 lines stays behind while the matching line brings the function', () => {
  // Arrange
  const lines = [
    '/**',
    " * Explains the store's observable bridge.",
    ...Array.from({ length: 35 }, (_, index) => ` * Detail ${index + 1}.`),
    ' */',
    'function bridge(getState) {',
    '  return getState()',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  assert.ok(selected.includes(1), 'the matching comment line is selected')
  for (const declarationLine of [38, 39, 40])
    assert.ok(
      selected.includes(declarationLine),
      `line ${declarationLine + 1} of bridge() is selected`,
    )
  assert.equal(selected.includes(0), false, 'the comment opener stays out')
  assert.equal(selected.includes(37), false, 'the comment closer stays out')
})

// Value: protects=an anchor in the doc comment of a function longer than the 40-line unit cap: it stays one line, so one long function cannot take half an excerpt; fails_when=the unit limit is not enforced and the 43-line function fills the excerpt in place of other matching lines; why_new=Cycle 0122 F3 (hypothesis A, D3); seam=none; no_claim=which lines of a long function would have answered
test('a matching doc comment of a function longer than 40 lines stays one line of the excerpt', () => {
  // Arrange
  const lines = [
    '/**',
    ' * Runs the observable store loop.',
    ' */',
    'function longLoop() {',
    ...Array.from({ length: 41 }, (_, index) => `  step(${index + 1})`),
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  assert.ok(selected.includes(1), 'the matching comment line is selected')
  assert.equal(selected.includes(3), false, 'longLoop() stays out')
  assert.equal(selected.includes(4), false, 'its first step stays out')
})

// Value: protects=a block whose closing brace is not at its declaration's indentation: the unit rule gives no unit rather than guessing an end; fails_when=the block end is taken from a brace at another indentation or from the first `}` anywhere, so a wrong span enters the excerpt; why_new=Cycle 0122 F3 (hypothesis A, the block-end rule); seam=none; no_claim=support for unformatted source
test('a block whose closing brace is not at its declaration indentation brings no unit', () => {
  // Arrange
  const lines = [
    '/**',
    ' * Reads the observable store.',
    ' */',
    'function misaligned() {',
    '    return 1',
    '  }',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  assert.ok(selected.includes(1), 'the matching comment line is selected')
  assert.equal(selected.includes(3), false, 'misaligned() stays out')
  assert.equal(selected.includes(4), false, 'its body stays out')
})

// Value: protects=a comment separated from the next code by a blank line: it documents nothing, so it brings no code; fails_when=the code after a blank line is taken as the comment's subject and enters the excerpt; why_new=Cycle 0122 F3 (hypothesis A, the comment rule); seam=none; no_claim=what the comment itself describes
test('a matching comment followed by a blank line brings no code into the excerpt', () => {
  // Arrange
  const lines = [
    '// The observable store keeps no history.',
    '',
    'function unrelated() {',
    '  return 1',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  assert.ok(selected.includes(0), 'the matching comment is selected')
  assert.equal(selected.includes(2), false, 'unrelated() stays out')
  assert.equal(selected.includes(3), false, 'its body stays out')
})

// Value: protects=an anchor on a declaration whose signature runs over several lines (generic parameters, a destructured parameter closed by `}: Props) {`): the whole signature, its block and the comment above come into the excerpt; fails_when=the signature's continued lines end the unit early, the `}` that closes the parameter object is read as the block's end, or the comment above is dropped; why_new=Cycle 0122 F3 (hypothesis A, multi-line signatures, as P03's createStore overloads have); seam=none; no_claim=every signature style a formatter can produce
test('a matching declaration with a signature over several lines comes whole with the comment above it', () => {
  // Arrange
  const lines = [
    '/** Builds the panel. */',
    'export function ObservableStorePanel<',
    '  State,',
    '>({',
    '  title,',
    '}: Props<State>) {',
    '  return render(title)',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4, 5, 6, 7])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
})

// Value: protects=a run of `//` lines that documents a function: a matching line in the run brings the function and the whole run; fails_when=only block comments are recognized, so a `//` comment's function stays out of the excerpt; why_new=Cycle 0122 F3 (hypothesis A, the comment rule for `//` runs); seam=none; no_claim=that every `//` run documents the code below it
test('a matching line comment run brings the function it documents into the excerpt', () => {
  // Arrange
  const lines = [
    '// Hands the observable to the store.',
    '// Values arrive after each dispatch.',
    'function connect(source) {',
    '  source.listen(update)',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
})

// Value: protects=the lines of every route identifier in a long file whose identifiers each begin a 40-line function: the first function comes whole, and the other identifiers' lines keep their places in the 80-line excerpt; fails_when=units are admitted greedily, so the first two whole functions fill the budget and the later identifiers' lines are left out (Cycle 0122 review round, OCR P1: Cycle 0119's priority rule partly undone); why_new=Cycle 0122 review round; seam=none; no_claim=which function a real route reply names first
test('route identifiers that each begin a long function all keep their lines in the excerpt', () => {
  // Arrange
  const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']
  const lines = names.flatMap((name) => [
    `export function ${name}Target() {`,
    ...Array.from({ length: 38 }, (_, index) => `  step(${index + 1})`),
    '}',
  ])

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    names.map((name) => `${name}target`),
  )

  // Assert
  for (const declarationLine of [0, 40, 80, 120, 160, 200])
    assert.ok(
      selected.includes(declarationLine),
      `line ${declarationLine + 1} is selected`,
    )
  assert.ok(selected.includes(39), 'the first function comes whole')
  assert.equal(selected.length, 80)
})

// Value: protects=a matching control-flow line: `if (…) {` stays one line instead of bringing its block, so blocks of common words do not take the excerpt from other matching lines; fails_when=every line ending with `{` brings its block, so an `if` body fills the budget (Cycle 0122 review round, OCR P2); why_new=Cycle 0122 review round; seam=none; no_claim=that the block's lines never matter
test('a matching if line brings no block of its own into the excerpt', () => {
  // Arrange
  const lines = [
    'if (storeReady) {',
    ...Array.from({ length: 10 }, (_, index) => `  prepare(${index + 1})`),
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store'])

  // Assert
  assert.ok(selected.includes(0), 'the if line is selected')
  assert.equal(selected.includes(1), false, 'its body stays out')
  assert.equal(selected.includes(11), false, 'its closer stays out')
})

// Value: protects=a comment that documents an if-else chain: the unit runs past `} else {` to the chain's last `}`; fails_when=the first `}` at the statement's indentation ends the unit, so the else branch is cut off (Cycle 0122 review round, OCR P2 and CodeRabbit major); why_new=Cycle 0122 review round; seam=none; no_claim=a chain longer than the 40-line cap
test('a comment documenting an if-else chain brings the whole chain', () => {
  // Arrange
  const lines = [
    '// Picks the observable store source.',
    'if (useCache) {',
    '  source = cache',
    '} else {',
    '  source = fetchSource()',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4, 5])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
})

// Value: protects=a documented function whose return type is an object literal: the unit runs past the type's `} {` into the body; fails_when=the `{` of `): {` is taken as the body's opener and `} {` as its closer, so the body is cut off (Cycle 0122 review round, OCR P2); why_new=Cycle 0122 review round; seam=none; no_claim=every return type a formatter can produce
test('a documented function with an object return type comes whole', () => {
  // Arrange
  const lines = [
    '/** Builds the observable store view. */',
    'export function buildView(',
    '  options: Options,',
    '): {',
    '  title: string',
    '} {',
    '  return render(options)',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4, 5, 6, 7])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
})

// Value: protects=a documented function whose parameter has an object type opened on the declaration line: the unit runs past `}) {` into the body; fails_when=the parameter type's `{` is taken as the body's opener and `}) {` as its closer, so the body is cut off (Cycle 0122 review round, OCR P2 and CodeRabbit major); why_new=Cycle 0122 review round; seam=none; no_claim=parameter types spread over other shapes
test('a documented function with an object parameter type comes whole', () => {
  // Arrange
  const lines = [
    '/** Reads the observable store options. */',
    'export function readOptions(options: {',
    '  path: string',
    '}) {',
    '  return load(options.path)',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4, 5])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
})

// Value: protects=a documented call whose callback opens on a deeper line: the unit ends at the callback's own closer, never at a later declaration's; fails_when=the closer is searched at the declaration's indentation, so the scan runs past the call into the next function and the unit holds unrelated code (Cycle 0122 review round, OCR P2); why_new=Cycle 0122 review round; seam=none; no_claim=that the call's last `)` line is included
test('a documented call with a callback stops at the callback closer, not at the next function', () => {
  // Arrange
  const lines = [
    '// Wraps the observable store handler.',
    'export const handler = withAuth(',
    '  async (request) => {',
    '    return respond(request)',
    '  },',
    ')',
    'export function unrelated() {',
    '  return 1',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
  assert.equal(selected.includes(6), false, 'unrelated() stays out')
  assert.equal(selected.includes(8), false, 'its closer stays out')
})

// Value: protects=a doc comment above a decorated class: the unit passes the decorator and brings the class; fails_when=the decorator line is taken as the documented code, so the unit is the comment and the decorator without the class (Cycle 0122 review round, OCR P2); why_new=Cycle 0122 review round; seam=none; no_claim=decorators written over several lines
test('a doc comment above a decorated class brings the class into the excerpt', () => {
  // Arrange
  const lines = [
    '/** Serves the observable store. */',
    '@Injectable()',
    'export class CacheService {',
    '  read() {',
    '    return 1',
    '  }',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4, 5, 6])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
})

// Value: protects=a documented member signature without a body, last in its interface: the unit ends at the signature and leaves the interface's closing brace out; fails_when=a `}` that closes the scope around the declaration is taken as a continued signature line (Cycle 0122 review round, OCR P3); why_new=Cycle 0122 review round; seam=none; no_claim=members declared over several lines
test('a documented interface member keeps the interface closing brace out of its unit', () => {
  // Arrange
  const lines = [
    'export interface ReaderApi {',
    '  /** Reads the observable store. */',
    '  read(): State',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  assert.ok(selected.includes(1), 'the matching comment is selected')
  assert.ok(selected.includes(2), 'read() is selected')
  assert.equal(selected.includes(3), false, 'the closing brace stays out')
})

// Value: protects=the unit that answers when a route identifier matches nearly every line of a long file: each identifier keeps one place, not one per matching line, so the documented function still comes whole; fails_when=the reservation counts every line the identifier matches (78 here), leaving no room for the 6-line unit, which is F3 again under a route that names a common identifier such as `dispatch`; why_new=Cycle 0122 review round (the identifier reservation's own regression, found by rerunning the P03 reproduction); seam=none; no_claim=how a real route reply words its identifiers
test('a route identifier matching nearly every line keeps one place and leaves room for the unit that answers', () => {
  // Arrange
  const lines = [
    '/**',
    ' * Sends each dispatch to the observable store.',
    ' */',
    'function forward(observer) {',
    '  observer.next(state)',
    '}',
    ...Array.from({ length: 78 }, (_, index) => `dispatch(step${index + 1})`),
  ]

  // Act
  const selected = selectWikiSourceLines(
    lines,
    ['store', 'observable'],
    ['dispatch'],
  )

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4, 5])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
  assert.equal(selected.length, 80)
})

// Value: protects=a doc comment on the first overload of a function: the unit runs through the other overloads to the implementation's body; fails_when=the first overload's signature ends the unit, so the implementation the comment describes stays out of the excerpt (Cycle 0122 review round, CodeRabbit major); why_new=Cycle 0122 review round; seam=none; no_claim=overloads and an implementation longer than the 40-line cap together
test('a doc comment on the first overload brings the overloads and the implementation', () => {
  // Arrange
  const lines = [
    '/** Reads the observable store. */',
    'export function readCache(): Cache',
    'export function readCache(name: string): Cache',
    'export function readCache(name?: string): Cache {',
    '  return caches.get(name)',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4, 5])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
})

// Value: protects=the third-best matching line of a long file whose two best matches each begin a 40-line function: the first function comes whole and the third match keeps its place; fails_when=units are admitted until the budget is full, so the two whole functions take all 80 lines and the third-best match, which may hold the answer, is dropped (Cycle 0122 review round, CodeRabbit minor); why_new=Cycle 0122 review round; seam=none; no_claim=that three kept lines suit every question
test('the three best matching lines keep their places when the two best bring 40-line functions', () => {
  // Arrange
  const lines = [
    'export function storeObservableOne() {',
    ...Array.from({ length: 38 }, (_, index) => `  step(${index + 1})`),
    '}',
    'export function storeObservableTwo() {',
    ...Array.from({ length: 38 }, (_, index) => `  step(${index + 1})`),
    '}',
    'export const storeOnly = 1',
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  assert.ok(selected.includes(39), 'the first function comes whole')
  assert.ok(selected.includes(40), 'the second function line is selected')
  assert.ok(selected.includes(80), 'the third-best match is selected')
  assert.equal(selected.length, 80)
})

// Value: protects=a matching `type` alias whose declaration opens no brace: its continued union lines come with it into the excerpt; fails_when=a declaration without `{` is read as one line, so the union members that answer the question are dropped; why_new=Cycle 0122 F3 audit: no test reaches DECLARATION_START or a signature with no block; seam=none; no_claim=that every brace-less declaration is complete
test('a matching type alias brings the union members on its continued lines into a long file excerpt', () => {
  // Arrange
  const lines = [
    'export type StoreObservable =',
    "  | 'idle'",
    "  | 'busy'",
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store'])

  // Assert
  assert.ok(selected.includes(0), 'the alias line is selected')
  assert.ok(selected.includes(1), 'the first union member is selected')
  assert.ok(selected.includes(2), 'the last union member is selected')
  assert.equal(selected.length, 80)
})

// Value: protects=a matching block comment followed by a `//` note: the comment documents no code, so the function after the note stays out; fails_when=the code after another comment is taken as the block comment's subject and enters the excerpt; why_new=Cycle 0122 F3 audit: no test covers a comment followed by another comment; seam=none; no_claim=what the note refers to
test('a matching block comment followed by a line comment brings no code into the excerpt', () => {
  // Arrange
  const lines = [
    '/** The observable store keeps no history. */',
    '// Kept for later.',
    'function unrelated() {',
    '  return 1',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  assert.ok(selected.includes(0), 'the matching comment is selected')
  assert.equal(
    selected.includes(1),
    false,
    'the line comment after it stays out',
  )
  assert.equal(selected.includes(2), false, 'unrelated() stays out')
  assert.equal(selected.includes(3), false, 'its body stays out')
})

// Value: protects=a 40-line function whose matching line ranks after 60 better lines: the budget left cannot hold it, so only its anchor line comes and the excerpt stays at 80 lines; fails_when=the budget check is dropped and the unit overfills the excerpt, or the anchor is lost with the unit; why_new=Cycle 0122 F3 audit: no test makes a unit give way to its anchor line for the budget left; seam=none; no_claim=which lines the dropped function would have shown
test('a function that does not fit the budget left gives way to its matching line', () => {
  // Arrange
  const lines = [
    ...Array.from(
      { length: 60 },
      (_, index) => `export const storeObservable${index} = ${index}`,
    ),
    'export function storeBridge() {',
    ...Array.from({ length: 38 }, (_, index) => `  step(${index + 1})`),
    '}',
    ...Array.from(
      { length: 40 },
      (_, index) => `export const storeSetting${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['store', 'observable'])

  // Assert
  assert.ok(selected.includes(60), 'the matching line is selected')
  assert.equal(selected.includes(70), false, 'the function body stays out')
  assert.equal(selected.length, 80)
})

// Value: protects=a route identifier's only line after many lines of another identifier: ordinary anchors leave the places reserved for kept lines, so `beta()` stays in the excerpt; fails_when=the single-line fallback takes a reserved place anyway, so 50 `alpha()` calls fill the budget and the identifier the route reply named is dropped (Cycle 0122 /ship pass 1, Codex P2 and outside voice, Blocks: yes); why_new=Cycle 0122 /ship pass 1; seam=none; no_claim=which identifiers a real route reply names
test('ordinary matches leave the reserved place of a route identifier whose only line comes last', () => {
  // Arrange
  const lines = [
    'function alpha() {',
    ...Array.from({ length: 38 }, () => '  step()'),
    '}',
    ...Array.from({ length: 50 }, (_, index) => `alpha(${index})`),
    'beta()',
  ]

  // Act
  const selected = selectWikiSourceLines(lines, [], ['alpha', 'beta'])

  // Assert
  assert.ok(selected.includes(90), "beta()'s line is selected")
  assert.ok(selected.includes(39), 'the alpha function comes whole')
  assert.equal(selected.length, 80)
})

// Value: protects=a documented function whose parameter object type opens on an indented line of its multi-line signature: the unit runs past the type's closer to the body; fails_when=the type's `{` is taken as the body's opener and its `},` as the closer, so the body is cut off (Cycle 0122 /ship pass 1, Codex P2 and outside voice, Blocks: yes); why_new=Cycle 0122 /ship pass 1; seam=none; no_claim=type literals nested several levels deep
test('a documented function whose parameter type opens on an indented signature line comes whole', () => {
  // Arrange
  const lines = [
    '/** observable store */',
    'export function read(',
    '  options: {',
    '    path: string',
    '  },',
    ') {',
    '  return load(options.path)',
    '}',
    ...Array.from(
      { length: 100 },
      (_, index) => `const store${index} = ${index}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['observable', 'store'])

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4, 5, 6, 7])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
})

// Value: protects=a matching method whose signature goes on over the next lines: the anchor on `observableStore(` brings the method and its body; fails_when=only a keyword declaration or a line ending with `{` begins a unit, so a split method signature stays one line (Cycle 0122 /ship pass 1, Codex P2); why_new=Cycle 0122 /ship pass 1; seam=none; no_claim=method signatures split before the name
test('a matching method signature split over lines brings the method into the excerpt', () => {
  // Arrange
  const lines = [
    'class Reader {',
    '  observableStore(',
    '    options: Options,',
    '  ) {',
    '    return load(options.path)',
    '  }',
    '}',
    ...Array.from({ length: 100 }, () => 'store()'),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['observable', 'store'])

  // Assert
  for (const unitLine of [1, 2, 3, 4, 5])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
})

// Value: protects=the 40-line unit cap when a matching comment sits above a 40-line function: the comment cannot travel with it, and the anchor line plus the function would make 41 lines, so the anchor stays one line; fails_when=the detached anchor line is added back after the size check, giving a 41-line unit past WIKI_CONTEXT_UNIT_LINE_LIMIT and the README's 40 lines (Cycle 0122 /ship pass 1, Codex P3); why_new=Cycle 0122 /ship pass 1; seam=none; no_claim=which lines of that function would answer
test('a matching comment above a 40-line function stays one line, keeping units within 40 lines', () => {
  // Arrange
  const lines = [
    '/** observable store */',
    'function read() {',
    ...Array.from({ length: 38 }, () => '  step()'),
    '}',
    ...Array.from({ length: 100 }, () => 'store()'),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['observable', 'store'])

  // Assert
  assert.ok(selected.includes(0), 'the matching comment is selected')
  assert.equal(selected.includes(1), false, 'read() stays out')
  assert.equal(selected.length, 80)
})

/**
 * Builds a function of `lineCount` lines, closing brace included, that begins at its first line.
 * @param name - The function's name, printed on the declaration line.
 * @param lineCount - The function's total line count, at least 3.
 * @param indentation - The text before every line.
 * @returns The function's source lines.
 * @example
 * functionOf('pasteItem', 3, '') // => ['function pasteItem() {', '  step(1)', '}']
 */
function functionOf(
  name: string,
  lineCount: number,
  indentation = '',
): string[] {
  return [
    `${indentation}function ${name}() {`,
    ...Array.from(
      { length: lineCount - 2 },
      (_, index) => `${indentation}  step(${index + 1})`,
    ),
    `${indentation}}`,
  ]
}

/**
 * Builds lines that each match the ordinary term `filler`, so each is a ranked anchor of its own.
 * @param count - How many lines to build.
 * @returns The lines `export const filler0 = 0`, `export const filler1 = 1`, and so on.
 * @example
 * fillerLines(2) // => ['export const filler0 = 0', 'export const filler1 = 1']
 */
function fillerLines(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `export const filler${index} = ${index}`,
  )
}

/**
 * Builds lines that match no test term.
 * @param count - How many lines to build.
 * @returns The lines `export const other0 = 0`, and so on.
 * @example
 * otherLines(1) // => ['export const other0 = 0']
 */
function otherLines(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `export const other${index} = ${index}`,
  )
}

// Value: protects=the head of a function just over the 40-line unit cap (P06's 44-line pasteItem): the excerpt takes its first 40 lines, so the branches that create the pasted bookmark and folder reach the editor model; fails_when=a function past the cap falls back to scattered lines again (Cycle 0123 F3, Issue 316), or the head is taken from the comment or past line 40; why_new=Cycle 0123 F3; seam=none; no_claim=that every long function answers from its first 40 lines
test('a 44-line function matching a route identifier brings its first 40 lines into a long file excerpt', () => {
  // Arrange
  const lines = [
    ...functionOf('pasteItem', 44),
    ...otherLines(60),
    ...fillerLines(20),
    ...otherLines(100),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['filler'], ['pasteitem'])

  // Assert
  for (let line = 0; line < 40; line++)
    assert.ok(
      selected.includes(line),
      `line ${line + 1} of pasteItem is selected`,
    )
  assert.equal(selected.includes(43), false, 'the closing brace stays out')
  assert.equal(selected.length, 80)
})

// Value: protects=whole units over heads: a whole function ranked after a long function's anchor is placed whole before the long function's head takes what is left; fails_when=heads are placed with the anchors in rank order, so the 40-line head takes the places a whole unit needed and the unit arrives cut; why_new=Cycle 0123 F3 design (second pass after the whole units); seam=none; no_claim=which of the two the model needs more
test('a whole function ranked after a long function is never displaced by the long function head', () => {
  // Arrange
  const lines = [
    ...functionOf('longPaste', 44),
    ...functionOf('shortUnit', 30),
    ...fillerLines(25),
    ...otherLines(100),
  ]

  // Act
  const selected = selectWikiSourceLines(
    lines,
    ['filler', 'shortunit'],
    ['longpaste'],
  )

  // Assert
  for (let line = 44; line < 74; line++)
    assert.ok(
      selected.includes(line),
      `line ${line + 1} of shortUnit is selected`,
    )
  assert.ok(selected.includes(0), 'the long function declaration is selected')
  assert.ok(
    selected.includes(20),
    'the long function head is cut to the places left',
  )
  assert.equal(selected.length, 80)
})

// Value: protects=the 10-line minimum of a head: with fewer places left only the anchor line comes, so a sliver of a function does not displace matches; fails_when=a head is cut to any length, taking the last places for 4 lines that explain nothing; why_new=Cycle 0123 F3 design (minimum head); seam=none; no_claim=that 10 lines is the best minimum
test('a long function whose head cannot get 10 lines in the places left brings only its anchor line', () => {
  // Arrange
  const lines = [
    ...functionOf('longPaste', 44),
    ...fillerLines(75),
    ...otherLines(50),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['filler', 'longpaste'], [])

  // Assert
  assert.ok(selected.includes(0), 'the anchor line is selected')
  assert.equal(selected.includes(20), false, 'the function body stays out')
  assert.equal(selected.length, 80)
})

// Value: protects=a long block left by a dedent: a line less indented than the declaration before the block closes brings no head, as it brought no unit; fails_when=the head is taken for a malformed block, so lines of the next scope enter the excerpt; why_new=Cycle 0123 F3 design (too long versus malformed); seam=none; no_claim=support for unformatted source
test('a long block left by a dedent before it closes brings no head', () => {
  // Arrange
  const body = functionOf('longPaste', 44, '  ')
  body[10] = 'misplaced()'
  const lines = [
    ...body,
    ...otherLines(60),
    ...fillerLines(20),
    ...otherLines(100),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['filler'], ['longpaste'])

  // Assert
  assert.ok(selected.includes(0), 'the anchor line is selected')
  assert.equal(selected.includes(30), false, 'the function body stays out')
})

// Value: protects=the answer to a question about a paste in P06's fullpage.js: with the route identifiers pasteItem and clipboard, the 44-line pasteItem brings the lines that create the bookmark and the folder; fails_when=the create branches fall out of the excerpt as in H1 run 2, so the answer says what is duplicated cannot be determined; why_new=Cycle 0123 F3 end-to-end; seam=none; no_claim=the real file's exact line numbers
test('a question routed to a 44-line paste function brings the lines that create the bookmark and the folder', () => {
  // Arrange
  const pasteItem = [
    'async function pasteItem() {',
    '  const folderId = pane.currentFolderId',
    '  const source = clipboard.item',
    ...Array.from({ length: 18 }, (_, index) => `  guard(${index})`),
    '  if (source.url) {',
    '    await chrome.bookmarks.create({ parentId: folderId, url: source.url })',
    '  } else {',
    '    // Copy folder (shallow - just the folder itself)',
    '    await chrome.bookmarks.create({ parentId: folderId, title: source.title })',
    '  }',
    ...Array.from({ length: 17 }, (_, index) => `  refresh(${index})`),
    '}',
  ]
  const lines = [
    ...Array.from({ length: 30 }, (_, index) => [
      `clipboardNoise${index}()`,
      ...otherLines(9),
    ]).flat(),
    ...pasteItem,
    ...Array.from(
      { length: 200 },
      (_, index) => `function unrelated${index}() {}`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(
    lines,
    ['paste'],
    ['pasteitem', 'clipboard', 'currentfolderid'],
  )

  // Assert
  for (let line = 321; line <= 326; line++)
    assert.ok(selected.includes(line), `line ${line + 1} is selected`)
  assert.equal(selected.length, 80)
})

// Value: protects=the boundary between a whole unit and a head: a function of exactly 40 lines is a whole unit with no head, and one of 41 lines has the head of its first 40; fails_when=the boundary moves by one line, so a unit also gets a head or a long function gets none; why_new=Cycle 0123 F3; seam=none; no_claim=lines outside the declaration
test('a function has a head only when it is longer than 40 lines', () => {
  // Arrange
  const exactlyFortyLines = functionOf('fits', 40)
  const fortyOneLines = functionOf('exceeds', 41)

  // Act
  const fitsHead = longDeclarationHeadOfLine(exactlyFortyLines, 0)
  const exceedsHead = longDeclarationHeadOfLine(fortyOneLines, 0)

  // Assert
  assert.equal(fitsHead, undefined)
  assert.equal(exceedsHead?.length, 40)
  assert.equal(exceedsHead?.[39], 39)
})

// Value: protects=the head of the function a route names when other route identifiers are common members that match many lines (chrome.bookmarks.create and its member create across the file): the declaration of the named function ranks first, so its head is placed before single lines of the members; fails_when=the declaration ranks with the call sites and 60 create lines take every place before pasteItem's head, so its create branches are missing (Cycle 0123 F3, realistic route reply: 2 of 13 lines); why_new=Cycle 0123 F3 design v3; seam=none; no_claim=which identifiers a real route reply names
test('a route naming a function, a dotted member and its common last part still brings the head of the function', () => {
  // Arrange
  const pasteItem = [
    'async function pasteItem() {',
    '  const folderId = pane.currentFolderId',
    ...Array.from({ length: 20 }, (_, index) => `  guard(${index})`),
    '  if (source.url) {',
    '    await chrome.bookmarks.create({ parentId: folderId, url: source.url })',
    '  } else {',
    '    await chrome.bookmarks.create({ parentId: folderId, title: source.title })',
    '  }',
    ...Array.from({ length: 17 }, (_, index) => `  refresh(${index})`),
    '}',
  ]
  const lines = [
    ...otherLines(10),
    ...Array.from({ length: 60 }, (_, index) => [
      `await chrome.bookmarks.create({ title: "other${index}" })`,
      ...otherLines(5),
    ]).flat(),
    ...pasteItem,
  ]

  // Act
  const selected = selectWikiSourceLines(
    lines,
    ['paste'],
    ['pasteitem', 'chrome.bookmarks.create', 'create', 'currentfolderid'],
  )

  // Assert
  const declarationLine = lines.length - pasteItem.length
  for (let offset = 0; offset < 40; offset++)
    assert.ok(
      selected.includes(declarationLine + offset),
      `line ${offset + 1} of pasteItem is selected`,
    )
  assert.equal(selected.length, 80)
})

// Value: protects=a dotted route identifier and its last part counting once on a line: a line holding chrome.bookmarks.create does not score two matches and outrank a line holding two different identifiers; fails_when=the member is counted again, so the call line ties with and beats a line of two identifiers and takes the 80th place; why_new=Cycle 0123 F3 design v3; seam=none; no_claim=which identifiers a real route reply names
test('a line holding a dotted route identifier counts one match, not one for the identifier and one for its last part', () => {
  // Arrange
  const lines = [
    'await clipboard.read(); const folder = currentFolderId',
    ...Array.from({ length: 80 }, () => 'clipboard.write()'),
    ...otherLines(100),
    'await chrome.bookmarks.create(details)',
    ...otherLines(100),
  ]
  const callLine = lines.length - 101

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['clipboard', 'currentfolderid', 'chrome.bookmarks.create', 'create'],
  )

  // Assert
  assert.ok(selected.includes(0), 'the line of two identifiers is selected')
  assert.equal(
    selected.includes(callLine),
    false,
    'the dotted call line ranks last',
  )
})

// Value: protects=the declaration of a route identifier ranking above call sites of two other identifiers: 85 lines that each hold two other identifiers cannot push the named function out of the 80 anchors; fails_when=lines are ranked by the number of identifiers they hold, so the declaration (one identifier) ranks 86th and its whole unit never enters the excerpt; why_new=Cycle 0123 F3 design v3; seam=none; no_claim=which identifiers a real route reply names
test('the declaration of a route identifier outranks call sites of two other route identifiers', () => {
  // Arrange
  const lines = [
    ...Array.from({ length: 85 }, (_, index) => [
      `alpha(beta, ${index})`,
      ...otherLines(2),
    ]).flat(),
    ...otherLines(100),
    ...functionOf('pasteItem', 6),
  ]
  const declarationLine = lines.length - 6

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['alpha', 'beta', 'pasteitem'],
  )

  // Assert
  for (let offset = 0; offset < 6; offset++)
    assert.ok(
      selected.includes(declarationLine + offset),
      `line ${offset + 1} of pasteItem is selected`,
    )
})

// Value: protects=only a real declaration of a route identifier earns the declaration bonus; fails_when=a callback or call line, or an empty or path-like term, is scored as a declaration, or a function, const or method head is not; why_new=only keyword and dotted cases are hit indirectly; seam=none; no_claim=route ranking quality (pure function)
test('declaresPriorityTerm accepts function, const and method heads and rejects callbacks and non-identifier terms', () => {
  // Arrange
  const cases: [string, string, boolean][] = [
    ['function f(a) {', 'f', true],
    ['const f = async () => {', 'f', true],
    ['  f(a) {', 'f', true],
    ['  f(() => {', 'f', false],
    ['function a() {', 'a.', false],
    ['function a() {', 'a/b', false],
  ]

  // Act
  const results = cases.map(([line, term]) =>
    declaresPriorityTerm(line, [term]),
  )

  // Assert
  assert.deepEqual(
    results,
    cases.map(([, , expected]) => expected),
  )
})

/**
 * Builds P06's 44-line `pasteItem` (fullpage.js:1299-1342 at 5788fd3c30cd): it reads the clipboard, then creates a bookmark with its title and URL, or an empty folder named with " (copy)".
 * @returns The function's source lines; the create branches are lines 10 to 22 of it, counted from 0.
 * @example
 * pasteItemLines()[0] // => 'async function pasteItem(paneNum) {'
 */
function pasteItemLines(): string[] {
  return [
    'async function pasteItem(paneNum) {',
    '  if (!state.clipboard) return',
    '',
    '  const targetFolderId = state.panes[paneNum].currentFolderId',
    '',
    '  try {',
    '    // Copy - get bookmark and create copy',
    '    const [original] = await chrome.bookmarks.get(state.clipboard.id)',
    '    let created',
    '',
    '    if (original.url) {',
    '      created = await chrome.bookmarks.create({',
    '        parentId: targetFolderId,',
    '        title: original.title,',
    '        url: original.url,',
    '      })',
    '    } else {',
    '      // Copy folder (shallow - just the folder itself)',
    '      created = await chrome.bookmarks.create({',
    '        parentId: targetFolderId,',
    "        title: original.title + ' (copy)',",
    '      })',
    '    }',
    '',
    '    // Push undo action',
    '    pushUndoAction({',
    "      type: 'paste',",
    '      createdId: created.id,',
    '    })',
    '',
    "    showToast('Item copied', 'success')",
    '',
    '    state.clipboard = null',
    '',
    '    await loadPaneContent(1)',
    "    if (state.viewMode === 'split') {",
    '      await loadPaneContent(2)',
    '    }',
    '    await loadFolderTree()',
    '  } catch (error) {',
    "    showToast('Paste failed', 'error')",
    "    console.error('Paste failed:', error)",
    '  }',
    '}',
  ]
}

/** The lines of {@link pasteItemLines} that create the pasted bookmark and folder, counted from the function's first line. */
const PASTE_CREATE_BRANCH_OFFSETS = Array.from(
  { length: 13 },
  (_, index) => 10 + index,
)

// Value (extra row `x`, empty term): protects=an empty route identifier matches no line; fails_when=the boundary rule treats the empty term as found at every position; why_new=new row in the whole-identifier table below; seam=none; no_claim=none beyond protects
// Value: protects=a route identifier marks a line only as a whole identifier, so `get` (the last part of `chrome.bookmarks.get`) no longer marks every getElementById or targetId line; fails_when=route identifiers match inside longer names again (Cycle 0124 F3: `get` matched 178 lines of P06's fullpage.js, 14 as an identifier), also names written with letters outside ASCII (review round); why_new=Cycle 0124 F3, new util; seam=none; no_claim=lines the reader has not lowercased
test('a route identifier matches a line only as a whole identifier', () => {
  // Arrange
  const cases: [string, string, boolean][] = [
    ['const [node] = await chrome.bookmarks.get(id)', 'get', true],
    ['const el = document.getelementbyid(x)', 'get', false],
    ['const targetid = 1', 'get', false],
    ['const πget = 1', 'get', false],
    ['x', '', false],
  ]

  // Act
  const results = cases.map(([line, term]) =>
    matchesRouteIdentifier(line, term),
  )

  // Assert
  assert.deepEqual(results, [true, false, false, false, false])
})

// Value: protects=a dotted route identifier read through `this.` still marks its line after the boundary rule; fails_when=the boundary rule treats the `.` before a dotted identifier as part of a longer name and drops the line; why_new=Cycle 0124 F3 compatibility guard (passes before and after); seam=none; no_claim=identifiers that the route reply never names
test('a dotted route identifier after this. still marks its line in a long file excerpt', () => {
  // Arrange
  const lines = [
    ...fillerLines(90),
    '  if (this.state.clipboard.id) {',
    ...otherLines(20),
  ]

  // Act
  const selected = selectWikiSourceLines(
    lines,
    ['filler'],
    ['state.clipboard', 'clipboard'],
  )

  // Assert
  assert.ok(selected.includes(90), 'the this.state.clipboard line is selected')
})

// Value: protects=a route reply that names identifiers inside a long function but not the function (P06 pasteItem): the function's window comes, so both create branches reach the editor model; fails_when=the anchors stay scattered single lines among 60 other create calls (Cycle 0123 6F: 2 to 6 of 13 create lines on the real file); why_new=Cycle 0124 F3; seam=none; no_claim=the real file's line numbers
test('a route naming only identifiers inside a long function brings the window of that function', () => {
  // Arrange
  const pasteItem = [
    'async function pasteItem() {',
    '  const folderId = pane.currentFolderId',
    ...Array.from({ length: 20 }, (_, index) => `  guard(${index})`),
    '  if (source.url) {',
    '    await chrome.bookmarks.create({ parentId: folderId, url: source.url })',
    '  } else {',
    '    await chrome.bookmarks.create({ parentId: folderId, title: source.title })',
    '  }',
    ...Array.from({ length: 17 }, (_, index) => `  refresh(${index})`),
    '}',
  ]
  const lines = [
    ...otherLines(10),
    ...Array.from({ length: 60 }, (_, index) => [
      `await chrome.bookmarks.create({ title: "other${index}" })`,
      ...otherLines(5),
    ]).flat(),
    ...pasteItem,
  ]

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['chrome.bookmarks.create', 'create', 'currentfolderid'],
  )

  // Assert
  const declarationLine = lines.length - pasteItem.length
  for (let offset = 0; offset < 40; offset++)
    assert.ok(
      selected.includes(declarationLine + offset),
      `line ${offset + 1} of pasteItem is selected`,
    )
})

// Value: protects=a route-named long function whose anchors lie past its first 40 lines (P06 handleContextAction's copy and paste cases): it brings its declaration and the window around those anchors, which ends four lines after the last of them (window rule version 3, Cycle 0124 /ship); fails_when=it brings its first 40 lines, which hold none of the anchors (Cycle 0123's head rule); why_new=Cycle 0124 F3; seam=none; no_claim=where the model looks inside the window
test('a route-named long function whose anchors lie past its head brings the window around them', () => {
  // Arrange
  const handler = [
    'function handleAction(action) {',
    ...Array.from({ length: 48 }, (_, index) => `  step(${index})`),
    '  state.clipboard = item',
    ...Array.from({ length: 4 }, (_, index) => `  copy(${index})`),
    '  if (state.clipboard) {',
    '    paste()',
    '  }',
    ...Array.from({ length: 12 }, (_, index) => `  done(${index})`),
    '}',
  ]
  const lines = [...handler, ...fillerLines(70), ...otherLines(20)]

  // Act
  const selected = selectWikiSourceLines(
    lines,
    ['filler'],
    ['handleaction', 'state.clipboard', 'clipboard'],
  )

  // Assert
  for (const line of [0, 47, 52, 58])
    assert.ok(selected.includes(line), `line ${line + 1} is selected`)
  assert.equal(
    selected.includes(20),
    false,
    'the head past the declaration stays out',
  )
})

// Value: protects=a route-named long function whose window is in brings no head as well, so the places left go to the fill around every anchor instead of the head's lines outside the window; fails_when=the head pass adds the function's first 40 lines after its window (Cycle 0124 review round, CodeRabbit); why_new=Cycle 0124 review round; seam=none; no_claim=which lines the fill picks
test('a route-named long function whose window is in brings no head as well', () => {
  // Arrange
  const handler = [
    'function handleAction(action) {',
    ...Array.from({ length: 48 }, (_, index) => `  step(${index})`),
    '  state.clipboard = item',
    ...Array.from({ length: 4 }, (_, index) => `  copy(${index})`),
    '  if (state.clipboard) {',
    '    paste()',
    '  }',
    ...Array.from({ length: 12 }, (_, index) => `  done(${index})`),
    '}',
  ]
  const lines = [
    ...handler,
    ...Array.from({ length: 10 }, (_, index) => [
      ...otherLines(20),
      `export const filler${index} = ${index}`,
    ]).flat(),
  ]

  // Act
  const selected = selectWikiSourceLines(
    lines,
    ['filler'],
    ['handleaction', 'state.clipboard', 'clipboard'],
  )

  // Assert
  assert.ok(selected.includes(52), 'the window around the anchors is selected')
  assert.equal(selected.includes(30), false, "the head's line 31 stays out")
})

// Value: protects=a long function's window ends at the function's closing line, so it never spends places on the next function (Cycle 0123's prototype window of P06 setupKeyboardShortcuts ran 21 lines past its end); fails_when=the window runs on past the closing line, here the four lines after the last anchor that would reach into the next function (the window itself is checked, so no budget or fill can hide it), or no window comes; why_new=Cycle 0124 F3; seam=none; no_claim=the lines the fill adds when places remain
test('a long function window stops at the function closing line', () => {
  // Arrange
  const routine = [
    'function longRoutine() {',
    ...Array.from({ length: 45 }, (_, index) => `  step(${index})`),
    '  save(record)',
    ...Array.from({ length: 10 }, (_, index) => `  check(${index})`),
    '  publish(record)',
    '  log(record)',
    '}',
  ]
  const lines = [
    ...routine,
    ...functionOf('nextRoutine', 30),
    ...fillerLines(80),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['filler'], ['save', 'publish'])
  const [routineWindow] = longFunctionWindowsOf(
    lines,
    [46, 57],
    ['save', 'publish'],
  )

  // Assert
  for (let line = 44; line <= 59; line++)
    assert.ok(
      selected.includes(line),
      `line ${line + 1} of the window is selected`,
    )
  assert.deepEqual(routineWindow?.window, [
    0,
    ...Array.from({ length: 16 }, (_, offset) => 44 + offset),
  ])
})

// Value: protects=two route-identifier anchors 38 lines apart inside a long function share one window, so the code between them comes whole; fails_when=a window may start only two lines before an anchor, which leaves one of the two outside (Cycle 0124 review round, window rule version 2); why_new=Cycle 0124 review round; seam=none; no_claim=the lead lines before an anchor that has no partner
test('two anchors a span apart inside a long function share one window', () => {
  // Arrange
  const routine = functionOf('longRoutine', 121)
  routine[41] = '  save(record)'
  routine[79] = '  publish(record)'

  // Act
  const [routineWindow] = longFunctionWindowsOf(
    routine,
    [41, 79],
    ['save', 'publish'],
  )

  // Assert
  assert.deepEqual(routineWindow?.window, [
    0,
    ...Array.from({ length: 39 }, (_, offset) => 41 + offset),
  ])
})

// Value: protects=P06's set 4 shape: three long functions compete for 80 lines (a route-named dispatcher whose copy and paste cases hold anchors, a keyboard handler that calls it and checks the clipboard, and pasteItem), and pasteItem's create branches still come; fails_when=the dispatcher's first 40 lines and other windows take the places (Cycle 0123: 0 of 13 create lines for state.clipboard with handleContextAction); why_new=Cycle 0124 F3; seam=none; no_claim=the real file's exact budget split
test('three competing long functions still leave the paste function its create branches', () => {
  // Arrange
  const dispatcher = [
    'async function handleContextAction(action, targetId, paneNum) {',
    '  switch (action) {',
    ...Array.from({ length: 37 }, (_, index) => `    step(${index})`),
    "    case 'copy':",
    "      state.clipboard = { action: 'copy', id: targetId }",
    "      showToast('Item copied to clipboard', 'info')",
    '      break',
    "    case 'paste':",
    '      if (state.clipboard) {',
    '        await pasteItem(paneNum)',
    '      }',
    '      break',
    ...Array.from({ length: 18 }, (_, index) => `    later(${index})`),
    '  }',
    '}',
  ]
  const keyboard = [
    'function setupKeyboardShortcuts() {',
    "  document.addEventListener('keydown', (e) => {",
    ...Array.from({ length: 43 }, (_, index) => `    check(${index})`),
    "    if (e.key === 'c') {",
    "      handleContextAction('copy', firstSelected, paneNum)",
    '    }',
    '',
    '    // Ctrl+V: Paste',
    "    if (e.key === 'v' && state.clipboard) {",
    '      pasteItem(paneNum)',
    '    }',
    ...Array.from({ length: 6 }, (_, index) => `    tail(${index})`),
    '  })',
    '}',
  ]
  const lines = [
    ...otherLines(10),
    'const state = {',
    '  clipboard: null,',
    '}',
    ...otherLines(20),
    ...dispatcher,
    '',
    ...pasteItemLines(),
    '',
    ...keyboard,
    ...otherLines(30),
  ]
  const pasteStart = lines.indexOf('async function pasteItem(paneNum) {')

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['state.clipboard', 'clipboard', 'handlecontextaction'],
  )

  // Assert
  for (const offset of PASTE_CREATE_BRANCH_OFFSETS)
    assert.ok(
      selected.includes(pasteStart + offset),
      `pasteItem line ${offset + 1} is selected`,
    )
})

// Value: protects=P06's set 7 shape: a short route member (`get`) that occurs inside many longer names leaves the function naming both route identifiers its window; fails_when=getElementById lines and get-named functions match as substrings and fill the excerpt (Cycle 0123: 0 of 13 create lines for chrome.bookmarks.get with clipboard); why_new=Cycle 0124 F3; seam=none; no_claim=names that hold the member as a whole identifier
test('a short route member inside many longer names leaves the answering function its window', () => {
  // Arrange
  const lines = [
    ...Array.from(
      { length: 120 },
      (_, index) => `const el${index} = document.getElementById('x${index}')`,
    ),
    ...functionOf('getFolderIcon', 39),
    ...functionOf('getFaviconUrl', 36),
    ...pasteItemLines(),
    ...otherLines(20),
  ]
  const pasteStart = lines.indexOf('async function pasteItem(paneNum) {')

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['chrome.bookmarks.get', 'get', 'clipboard'],
  )

  // Assert
  for (const offset of PASTE_CREATE_BRANCH_OFFSETS)
    assert.ok(
      selected.includes(pasteStart + offset),
      `pasteItem line ${offset + 1} is selected`,
    )
})

// Value: protects=the order of long functions: the one whose anchors name more different route identifiers ranks first, not the one with more lines of one identifier; fails_when=functions rank by anchor count alone; why_new=Cycle 0124 F3, new util; seam=none; no_claim=which function a real model needs
test('the long function naming more different route identifiers ranks before one with more lines of a single identifier', () => {
  // Arrange
  const noisy = [
    'function noisyHandler() {',
    ...Array.from({ length: 45 }, () => '  update()'),
    '}',
  ]
  const answering = [
    'function answeringHandler() {',
    ...Array.from({ length: 40 }, (_, index) => `  guard(${index})`),
    '  save(record)',
    '  publish(record)',
    '}',
  ]
  const lines = [...noisy, ...answering]
  const anchors = lines
    .map((_, index) => index)
    .filter((index) => /update|save|publish/.test(lines[index]!))

  // Act
  const windows = longFunctionWindowsOf(lines, anchors, [
    'update',
    'save',
    'publish',
  ])

  // Assert
  assert.deepEqual(
    windows.map((window) => window.declarationLine),
    [47, 0],
  )
})

// Value: protects=a call that passes a function expression (`pasteItem(function () {`) earns no declaration bonus, so it cannot outrank the function's real declaration; fails_when=the method pattern accepts the call (PR #317 hosted review); why_new=Cycle 0124 (D5); seam=none; no_claim=method declarations with a function-valued default parameter
test('declaresPriorityTerm treats a call with a function expression argument as a call', () => {
  // Arrange
  const lines = [
    '  pasteItem(function () {',
    '  pasteItem(options, async function () {',
  ]

  // Act
  const results = lines.map((line) => declaresPriorityTerm(line, ['pasteitem']))

  // Assert
  assert.deepEqual(results, [false, false])
})

// Value: protects=an object or class method head still earns the declaration bonus after the function-expression rule, also when a string holds the word function; fails_when=the rule rejects every method whose line opens a body, or one whose default value is the string 'function' (Cycle 0124 review round); why_new=Cycle 0124 compatibility guard (passes before and after); seam=none; no_claim=keyword declarations, covered by the table test above
test('declaresPriorityTerm still accepts a method head', () => {
  // Arrange
  const lines = ['  pasteItem(source) {', "  pasteItem(kind = 'function') {"]

  // Act
  const results = lines.map((line) => declaresPriorityTerm(line, ['pasteitem']))

  // Assert
  assert.deepEqual(results, [true, true])
})

// Value: protects=a long function holding one route-identifier anchor brings no window: its anchor stays a single line, as before Cycle 0124 (a route that names the function keeps Cycle 0123's head, tested above); fails_when=one anchor is enough for a 40-line window; why_new=Cycle 0124 compatibility guard (passes before and after); seam=none; no_claim=functions holding two or more anchors
test('a long function holding one route identifier anchor brings no window', () => {
  // Arrange
  const routine = functionOf('longRoutine', 50)
  routine[30] = '  save(record)'
  const lines = [...routine, ...fillerLines(85)]

  // Act
  const selected = selectWikiSourceLines(lines, ['filler'], ['save'])

  // Assert
  assert.ok(selected.includes(30), 'the anchor line is selected')
  assert.equal(selected.includes(10), false, 'the function body stays out')
})

// Value: protects=the long function that holds an anchor is found with its first and closing lines, and no function is claimed when the anchor is at indentation 0 or the block never closes; fails_when=the walk-up claims a function it should not, or loses the closing line (Cycle 0124 F3); why_new=new-code edge cases of enclosingLongDeclarationOf, only reached through whole-selection tests before; seam=none; no_claim=anchors in an indented block after a closed long function (that branch cannot be reached: passing the closer lowers the bound below the declaration)
test('enclosingLongDeclarationOf names the long function holding an anchor and nothing else', () => {
  // Arrange
  const inside = functionOf('load', 50)
  const dedented = [...functionOf('load', 50, '  ').slice(0, 49), 'tail()']
  const cases: [
    string[],
    number,
    { first: number; last: number } | undefined,
  ][] = [
    // An anchor in the body of a 50-line function.
    [inside, 20, { first: 0, last: 49 }],
    // A body left by a dedent before any closing line.
    [dedented, 20, undefined],
    // The closing line sits at indentation 0, so no block can hold it.
    [inside, 49, undefined],
  ]

  // Act
  const results = cases.map(([lines, anchor]) =>
    enclosingLongDeclarationOf(lines, anchor),
  )

  // Assert
  assert.deepEqual(results, [{ first: 0, last: 49 }, undefined, undefined])
})

// Value: protects=only the anchors inside one long function form its group, a top-level anchor joins none; fails_when=an outside anchor is grouped into the function or makes its own group; why_new=new-code edge of longFunctionWindowsOf grouping; seam=none; no_claim=the window lines of the group
test('a top-level anchor beside anchors inside a long function forms no group of its own', () => {
  // Arrange
  const lines = [...functionOf('load', 50), 'const outside = step(0)']

  // Act
  const windows = longFunctionWindowsOf(lines, [10, 20, 50], ['step'])

  // Assert
  assert.deepEqual(
    windows.map(({ declarationLine, anchors }) => ({
      declarationLine,
      anchors,
    })),
    [{ declarationLine: 0, anchors: [10, 20] }],
  )
})

// Value: protects=two long functions with equal identifier and anchor counts rank by their anchors' order, the better-ranked anchor's function first; fails_when=the last tie-break is dropped for declaration order; why_new=new-code tie-break of longFunctionWindowsOf; seam=none; no_claim=ranking when counts differ
test('long functions with equal counts rank by the better-ranked anchor', () => {
  // Arrange
  const lines = [...functionOf('first', 50), ...functionOf('second', 50)]

  // Act
  const windows = longFunctionWindowsOf(lines, [60, 10], ['step'])

  // Assert
  assert.deepEqual(
    windows.map((window) => window.declarationLine),
    [50, 0],
  )
})

// Value: protects=on a span tie in one long function the earliest start (longest lead) is the window, which ends four lines after the anchor it holds; fails_when=the tie goes to a later start or the lead is lost; why_new=new-code tie rule of windowOfLongFunction, asserted on window; seam=none; no_claim=windows when one span holds both anchors
test('two anchors a span too far apart inside a long function give the window starting at the earlier anchor lead', () => {
  // Arrange
  const lines = functionOf('longRoutine', 121)

  // Act
  const [routineWindow] = longFunctionWindowsOf(lines, [60, 100], ['step'])

  // Assert
  assert.deepEqual(routineWindow?.window, [
    0,
    ...Array.from({ length: 7 }, (_, offset) => 58 + offset),
  ])
})

// Value: protects=P06's native 6F route reply (state.clipboard, handleContextAction, state.panes): the named dispatcher's window ends four lines after its paste case, so pasteItem's head fits whole beside it and the keyboard handler's window; fails_when=the dispatcher's window runs on to its closing line and pasteItem's head is cut inside its create branch (Cycle 0124 /ship native check, VS Code: the answer called what a paste creates unknown, citing lines 1302-1310); why_new=Cycle 0124 /ship QA finding; seam=none; no_claim=the routes a real model sends
test('a route naming the dispatcher, the clipboard and the panes still leaves the paste function its create branch', () => {
  // Arrange
  const paneStateLines = (pane: number): string[] => [
    `    ${pane}: {`,
    `      currentFolderId: '${pane}',`,
    `      history: ['${pane}'],`,
    '      historyIndex: 0,',
    '      selectedItems: new Set(),',
    '    },',
  ]
  const stateObject = [
    'const state = {',
    '  panes: {',
    ...paneStateLines(1),
    ...paneStateLines(2),
    '  },',
    '  activePane: 1,',
    "  viewMode: 'single',",
    '  clipboard: null,',
    '  undoStack: [],',
    '}',
  ]
  const dispatcher = [
    'async function handleContextAction(action, targetId, paneNum) {',
    '  switch (action) {',
    ...Array.from({ length: 37 }, (_, index) => `    step(${index})`),
    "    case 'copy':",
    "      state.clipboard = { action: 'copy', id: targetId }",
    "      showToast('Item copied to clipboard', 'info')",
    '      break',
    "    case 'paste':",
    '      if (state.clipboard) {',
    '        await pasteItem(paneNum)',
    '      }',
    '      break',
    ...Array.from({ length: 18 }, (_, index) => `    later(${index})`),
    '  }',
    '}',
  ]
  const keyboard = [
    'function setupKeyboardShortcuts() {',
    "  document.addEventListener('keydown', (e) => {",
    "    if (e.target.matches('input')) return",
    '',
    '    const paneNum = state.activePane',
    '    const paneState = state.panes[paneNum]',
    ...Array.from({ length: 38 }, (_, index) => `    check(${index})`),
    "    if (e.key === 'c') {",
    "      handleContextAction('copy', firstSelected, paneNum)",
    '    }',
    '',
    "    if (e.key === 'v' && state.clipboard) {",
    '      pasteItem(paneNum)',
    '    }',
    ...Array.from({ length: 8 }, (_, index) => `    tail(${index})`),
    '  })',
    '}',
  ]
  const lines = [
    ...otherLines(10),
    ...stateObject,
    'const firstPane = state.panes[1]',
    ...otherLines(20),
    'const secondPane = state.panes[2]',
    ...dispatcher,
    '',
    ...pasteItemLines(),
    '',
    ...keyboard,
    ...otherLines(20),
  ]
  const pasteStart = lines.indexOf('async function pasteItem(paneNum) {')

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    [
      'state.clipboard',
      'clipboard',
      'handlecontextaction',
      'state.panes',
      'panes',
    ],
  )

  // Assert
  for (const offset of PASTE_CREATE_BRANCH_OFFSETS)
    assert.ok(
      selected.includes(pasteStart + offset),
      `pasteItem line ${offset + 1} is selected`,
    )
})

// Value: protects=a route-named long function holding another named identifier still brings its window when single-line declarations of that identifier tie with it and come first by line order; fails_when=the first of those single lines lets the clusters in, they fill the excerpt and the named function keeps only its declaration line (P06 route pasteItem with currentFolderId: 0 of 13 create lines); why_new=Cycle 0124 /ship review (brute force over route replies); seam=none; no_claim=named functions that hold no other route identifier
test('a named long function tied with earlier single-line declarations of another route identifier still brings its window', () => {
  // Arrange
  const paneOpener = (name: string): string[] => [
    `function ${name}(paneNum) {`,
    '  const currentFolderId = state.panes[paneNum].currentFolderId',
    ...Array.from({ length: 20 }, (_, index) => `  render(${index})`),
    '  load(currentFolderId)',
    ...Array.from({ length: 26 }, (_, index) => `  draw(${index})`),
    '}',
  ]
  const lines = [
    ...otherLines(5),
    ...paneOpener('openLeftPane'),
    ...paneOpener('openRightPane'),
    ...pasteItemLines(),
    ...otherLines(20),
  ]
  const pasteStart = lines.indexOf('async function pasteItem(paneNum) {')

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['pasteitem', 'currentfolderid'],
  )

  // Assert
  for (const offset of PASTE_CREATE_BRANCH_OFFSETS)
    assert.ok(
      selected.includes(pasteStart + offset),
      `pasteItem line ${offset + 1} is selected`,
    )
})

// Value: protects=a route-named long function with one anchor inside its first 40 lines and one just past them brings its head, the create branch included; fails_when=the window moves to the span over both anchors and leaves the code between the declaration and them out (P06 route pasteItem with showToast: 0 of 13 create lines); why_new=Cycle 0124 /ship review (brute force over route replies); seam=none; no_claim=named functions whose anchors lie mostly past the head (tested above)
test('a route-named function with one anchor in its head and one just past it brings its head', () => {
  // Arrange
  const lines = [
    ...Array.from(
      { length: 70 },
      (_, index) => `showToast('Message ${index}', 'info')`,
    ),
    ...pasteItemLines(),
    ...otherLines(10),
  ]
  const pasteStart = lines.indexOf('async function pasteItem(paneNum) {')

  // Act
  const selected = selectWikiSourceLines(lines, [], ['pasteitem', 'showtoast'])

  // Assert
  for (const offset of PASTE_CREATE_BRANCH_OFFSETS)
    assert.ok(
      selected.includes(pasteStart + offset),
      `pasteItem line ${offset + 1} is selected`,
    )
})

// Value: protects=a route-named long function that holds none of the other identifiers the reply named brings its head after the long functions holding two of them, so their windows come first; fails_when=the named function's first 40 lines take places at its rank and a function holding two named identifiers gets none (P06 routes naming handleContextAction for a paste question); why_new=Cycle 0124 /ship review (brute force over route replies); seam=none; no_claim=functions holding one named identifier (the next tests)
test('a named long function holding no other route identifier brings its head after the functions holding two of them', () => {
  // Arrange
  const worker = (name: string): string[] => [
    `function ${name}() {`,
    '  const token = read()',
    ...Array.from({ length: 19 }, (_, index) => `  prepare(${index})`),
    '  send(token, nonce)',
    ...Array.from({ length: 27 }, (_, index) => `  finish(${index})`),
    '}',
  ]
  const lines = [
    ...functionOf('dispatch', 60),
    ...worker('firstWorker'),
    ...worker('secondWorker'),
    ...otherLines(10),
  ]
  const secondSend = lines.lastIndexOf('  send(token, nonce)')

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['dispatch', 'token', 'nonce'],
  )

  // Assert
  assert.ok(
    selected.includes(secondSend),
    "the second worker's send line is selected",
  )
  assert.ok(
    selected.includes(secondSend - 10),
    "the second worker's window is selected",
  )
  assert.equal(selected.includes(20), false, "dispatch's body stays out")
})

// Value: protects=a route naming only a long function keeps that function's head when its two callers each hold its name twice; fails_when=the named head waits until after every caller's window and keeps only its declaration line (Cycle 0124 /ship pass 2, Codex outside voice: 1 of transfer's 60 lines); why_new=Cycle 0124 /ship pass 2; seam=none; no_claim=routes naming more identifiers
test('a route naming only a long function keeps its head ahead of its callers windows', () => {
  // Arrange
  const transfer = [
    'function transfer(from, to) {',
    ...Array.from({ length: 19 }, (_, index) => `  validate(${index})`),
    '  persistTransaction(from, to)',
    ...Array.from({ length: 38 }, (_, index) => `  audit(${index})`),
    '}',
  ]
  const caller = (name: string): string[] => [
    `function ${name}() {`,
    '  transfer(first, second)',
    ...Array.from({ length: 20 }, (_, index) => `  prepare(${index})`),
    '  transfer(third, fourth)',
    ...Array.from({ length: 26 }, (_, index) => `  finish(${index})`),
    '}',
  ]
  const lines = [
    ...transfer,
    ...caller('payRent'),
    ...caller('payBills'),
    ...otherLines(20),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, [], ['transfer'])

  // Assert
  assert.ok(selected.includes(20), "transfer's line 21 is selected")
  assert.ok(selected.includes(39), "transfer's line 40 is selected")
})

// Value: protects=a route naming only a long function keeps that function's head when its call sites alone could fill the excerpt; fails_when=the named head waits behind the single lines of 80 call sites and the excerpt keeps no line of its body (Cycle 0124 /ship pass 2, Codex structured review: 0 of 42 body lines); why_new=Cycle 0124 /ship pass 2; seam=none; no_claim=which call sites stay
test('a route naming only a long function keeps its body when its call sites could fill the excerpt', () => {
  // Arrange
  const lines = [
    'async function pasteItem(paneNum) {',
    ...Array.from({ length: 42 }, (_, index) => `  work(${index})`),
    '}',
    ...Array.from({ length: 80 }, (_, index) => `pasteItem(${index})`),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, [], ['pasteitem'])

  // Assert
  for (let line = 1; line <= 39; line++)
    assert.ok(selected.includes(line), `pasteItem line ${line + 1} is selected`)
})

// Value: protects=when the route names several long functions that hold no other route identifier, the one the reply names first brings its head first, so an earlier declaration of a name the reply gives later never takes its room; fails_when=the named heads come in line order, and the function declared first in the file fills the excerpt (Cycle 0125 /ship native check, Cursor 6F: the reply named pasteItem first and handlePaneAction last, handlePaneAction's head came first and pasteItem kept only its declaration line); why_new=Cycle 0125 /ship native check; seam=none; no_claim=named functions holding other route identifiers, which keep their rank order
test('the long function the route reply names first brings its head before an earlier-declared one it names later', () => {
  // Arrange
  const lines = [
    ...functionOf('handlePaneAction', 50),
    ...functionOf('loadSettings', 50),
    ...functionOf('pasteItem', 50),
  ]
  const pasteItemLine21 = 120

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['pasteitem', 'loadsettings', 'handlepaneaction'],
  )

  // Assert
  assert.ok(
    selected.includes(pasteItemLine21),
    "pasteItem's line 21 is selected",
  )
  assert.ok(selected.includes(70), "loadSettings's line 21 is selected")
  assert.equal(
    selected.includes(20),
    false,
    "handlePaneAction's line 21 stays out",
  )
})

// Value: protects=a declaration the route reply names first outranks equally matching declarations of identifiers it names later, so whole units of earlier-declared small functions never take the room of the named function that answers; fails_when=equal declarations rank by line order, two earlier small named functions fill 73 of the 80 places as whole units, and the first-named long function keeps only its declaration line (Cycle 0125 /ship native check, Cursor 6F on 6ce3779c: loadPaneContent and setupContextMenu came before pasteItem); why_new=Cycle 0125 /ship native check; seam=none; no_claim=declarations that match more identifiers, which still rank higher
test('the declaration the route reply names first outranks equally matching declarations of identifiers it names later', () => {
  // Arrange
  const lines = [
    ...functionOf('loadPane', 35),
    ...functionOf('setupMenu', 38),
    'function pasteItem() {',
    ...Array.from({ length: 10 }, (_, index) => `  prepare(${index})`),
    '  loadPane()',
    ...Array.from({ length: 37 }, (_, index) => `  create(${index})`),
    '}',
  ]
  const pasteItemLine31 = 103
  const setupMenuLine21 = 55

  // Act
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['pasteitem', 'loadpane', 'setupmenu'],
  )

  // Assert
  assert.ok(
    selected.includes(pasteItemLine31),
    "pasteItem's line 31 is selected",
  )
  assert.equal(
    selected.includes(setupMenuLine21),
    false,
    "setupMenu's line 21 stays out",
  )
})

// Value: protects=two named dotted identifiers sharing a last part (`left.save`, `right.save`) count each function holding one of them once, whatever their order in the reply; fails_when=the shared member is bound to the first dotted identifier only, so the other function counts 1.5 and the route's term order decides the rank (Cycle 0124 /ship pass 2, Codex outside voice and structured review); why_new=Cycle 0124 /ship pass 2; seam=none; no_claim=members of an unnamed object
test('dotted identifiers sharing a last part count each holding function once in either order', () => {
  // Arrange
  const caller = (name: string, receiver: string): string[] => [
    `function ${name}() {`,
    `  ${receiver}.save(first)`,
    `  ${receiver}.save(second)`,
    ...Array.from({ length: 45 }, (_, index) => `  step(${index})`),
    '}',
  ]
  const lines = [...caller('saveLeft', 'left'), ...caller('saveRight', 'right')]
  const anchors = [1, 2, 50, 51]

  // Act
  const counts = [
    ['left.save', 'save', 'right.save'],
    ['right.save', 'save', 'left.save'],
  ].map((terms) =>
    longFunctionWindowsOf(lines, anchors, terms).map((window) => [
      window.declarationLine,
      window.distinctIdentifiers,
    ]),
  )

  // Assert
  assert.deepEqual(counts, [
    [
      [0, 1],
      [49, 1],
    ],
    [
      [0, 1],
      [49, 1],
    ],
  ])
})

// Value: protects=a long function's window past its head ends four lines after the last anchor in its span, so a window does not spend its 39 lines on code that holds no named identifier; fails_when=the window runs on to the end of its 39-line span (window rule version 2); why_new=Cycle 0124 /ship native check (window rule version 3); seam=none; no_claim=heads, which keep their 40 lines
test('a window past the head ends four lines after its last anchor', () => {
  // Arrange
  const lines = functionOf('longRoutine', 150)

  // Act
  const [routineWindow] = longFunctionWindowsOf(lines, [100, 104], ['step'])

  // Assert
  assert.deepEqual(routineWindow?.window, [
    0,
    ...Array.from({ length: 11 }, (_, offset) => 98 + offset),
  ])
})

// Value: protects=a long function whose signature spans several lines groups its anchors under the line where the signature begins, so a route that names it brings one window and the line between its anchors; fails_when=the walk up stops at the signature's `) {`, the named head and the window keyed there both take places, and line 81 is cut (Cycle 0124 /ship review, Codex P1); why_new=Cycle 0124 /ship review; seam=none; no_claim=arrow functions assigned to a const
test('a long function with a multi-line signature brings one window under its first signature line', () => {
  // Arrange
  const routine = [
    'function longRoutine(',
    '  input,',
    ') {',
    ...Array.from({ length: 120 }, (_, index) => `  step(${index})`),
    '}',
  ]
  routine[65] = '  save(input)'
  routine[80] = '  const answer = compute(input)'
  routine[95] = '  publish(input)'
  const lines = [...routine, ...functionOf('helper', 30), ...otherLines(20)]

  // Act
  const declaration = enclosingLongDeclarationOf(lines, 65)
  const selected = selectWikiSourceLines(
    lines,
    [],
    ['longroutine', 'save', 'publish', 'helper'],
  )

  // Assert
  assert.deepEqual(declaration, { first: 0, last: 123 })
  assert.ok(selected.includes(80), 'line 81 between the anchors is selected')
})

// Value: protects=a function whose lines hold the members of two named dotted identifiers (`save(item)` for `api.save`) counts them, half each, so it is not ranked as holding no named identifier; fails_when=members are dropped from the count, and a function holding one other identifier ranks first (Cycle 0124 /ship review, Codex P2); why_new=Cycle 0124 /ship review; seam=none; no_claim=which of two equally counted functions answers
test('members of named dotted identifiers count half toward a long function rank', () => {
  // Arrange
  const caller = [
    'function syncAll() {',
    '  save(item)',
    '  load(item)',
    ...Array.from({ length: 45 }, (_, index) => `  step(${index})`),
    '}',
  ]
  const logger = [
    'function report() {',
    '  log(item)',
    '  log(other)',
    ...Array.from({ length: 45 }, (_, index) => `  step(${index})`),
    '}',
  ]
  const lines = [...caller, ...logger]

  // Act
  const windows = longFunctionWindowsOf(
    lines,
    [1, 2, 50, 51],
    ['api.save', 'save', 'api.load', 'load', 'log'],
  )

  // Assert
  assert.deepEqual(
    windows.map((window) => [
      window.declarationLine,
      window.distinctIdentifiers,
    ]),
    [
      [0, 1],
      [49, 1],
    ],
  )
})

// Value: protects=another object's member (`chrome.tabs.create` for the named `chrome.bookmarks.create`) never ranks a function level with the one holding the dotted identifier itself; fails_when=a member alone counts as the whole identifier, as the review's alternative proposed (on P06 it moved functions calling chrome.tabs.create above pasteItem for 25 of 984 route replies); why_new=Cycle 0124 /ship review (guard, passes before and after); seam=none; no_claim=members reached through an import
test('another object member ranks a long function after the one holding the dotted identifier', () => {
  // Arrange
  const tabs = [
    'function openTabs() {',
    '  chrome.tabs.create(first)',
    '  chrome.tabs.create(second)',
    ...Array.from({ length: 45 }, (_, index) => `  step(${index})`),
    '}',
  ]
  const bookmarks = [
    'function addBookmarks() {',
    '  chrome.bookmarks.create(first)',
    '  chrome.bookmarks.create(second)',
    ...Array.from({ length: 45 }, (_, index) => `  step(${index})`),
    '}',
  ]
  const lines = [...tabs, ...bookmarks]

  // Act
  const windows = longFunctionWindowsOf(
    lines,
    [1, 2, 50, 51],
    ['chrome.bookmarks.create', 'create'],
  )

  // Assert
  assert.deepEqual(
    windows.map((window) => window.declarationLine),
    [49, 0],
  )
})

// Value: protects=a character outside the Basic Multilingual Plane next to a route identifier is read whole, so `get` does not match inside `𐐨get` or `get𐐨`; fails_when=the boundary test reads one UTF-16 half, which is no identifier character (Cycle 0124 /ship review, Codex); why_new=Cycle 0124 /ship review; seam=none; no_claim=scripts the lowercasing changes
test('a route identifier beside a character outside the Basic Multilingual Plane is part of a longer name', () => {
  // Arrange
  const cases: [string, boolean][] = [
    ['const 𐐨get = 1', false],
    ['const get𐐨 = 1', false],
    ['const [node] = await 𐐨.get(id)', true],
  ]

  // Act
  const results = cases.map(([line]) => matchesRouteIdentifier(line, 'get'))

  // Assert
  assert.deepEqual(
    results,
    cases.map(([, expected]) => expected),
  )
})

// Value: protects=Rust doc comments above `#[...]` outer attributes and multi-line `where`-clause Rust functions in Wiki Q&A excerpts: a matching `///` doc comment brings the Rust function through its attributes, `match`/`loop` control flow never pulls a fake unit, and an anchor inside a long Rust function with a `where` clause walks back up to the `pub fn` signature line; fails_when=codeUnitOfLine recognizes only `@` decorators and JS/TS declarations/control-flow keywords; why_new=Cycle 0178 (Rust LLM Wiki); seam=none; no_claim=unformatted Rust files
test('Rust doc comments above attributes bring the Rust unit, match/loop stay control flow, and a where-clause signature resolves to its fn line', () => {
  // Arrange: 90 lines match `semver` so only `codeUnitOfLine` walking past `#[inline]` / `#[must_use]` brings `check_spec`'s body into the excerpt.
  const lines = [
    '/// Checks whether a version satisfies a semver specification.',
    '#[inline]',
    '#[must_use]',
    'pub fn check_spec(spec: &str, version: &str) -> bool {',
    '    match spec {',
    '        "*" => true,',
    '        _ => spec == version,',
    '    }',
    '}',
    'pub fn long_scan<T>(',
    '    input: T,',
    ') -> usize',
    'where',
    '    T: Clone,',
    '{',
    '    let mut count = 0;',
    ...Array.from(
      { length: 42 },
      (_, index) => `    count += step_${index}(&input);`,
    ),
    '    count',
    '}',
    ...Array.from(
      { length: 90 },
      (_, index) => `pub const SEMVER_PAD_${index}: usize = ${index};`,
    ),
  ]

  // Act
  const selected = selectWikiSourceLines(lines, ['semver', 'specification'])
  const enclosing = enclosingLongDeclarationOf(lines, 25)
  const matchHead = longDeclarationHeadOfLine(
    [
      '    match kind {',
      ...Array.from({ length: 42 }, (_, index) => `        ${index} => {},`),
      '    }',
    ],
    0,
  )
  const loopHead = longDeclarationHeadOfLine(
    [
      '    loop {',
      ...Array.from({ length: 42 }, (_, index) => `        step(${index});`),
      '    }',
    ],
    0,
  )

  // Assert
  for (const unitLine of [0, 1, 2, 3, 4, 5, 6, 7, 8])
    assert.ok(selected.includes(unitLine), `line ${unitLine + 1} is selected`)
  assert.deepEqual(enclosing, { first: 9, last: 59 })
  assert.equal(matchHead, undefined)
  assert.equal(loopHead, undefined)
})

// Value: protects=multi-line Rust outer attributes (including strings containing `]` like `doc = "Use ] as delimiter"`) between a doc comment and a declaration, plus JS/TS `loop() {` methods not being misclassified as Rust `loop {` control flow; fails_when=skipDecorators only skips single-line `#[` lines, counts `]` inside attribute strings, or `loop\b` matches JS/TS `loop() {`; why_new=Cycle 0178 review round + final-range fix; seam=none; no_claim=unbalanced attributes past the 40-line unit cap
test('multi-line Rust attributes keep doc comments attached to their declaration and JS loop() methods still form a code unit', () => {
  // Arrange: 90 filler lines also match `serializes`, `report` and `workspacereport` so the 8-line unit only stays whole when `codeUnitOfLine` skips the multi-line attribute (including the `]` inside `doc = "..."`).
  const rustWithMultiLineAttr = [
    '/// Serializes the workspace report.',
    '#[cfg_attr(',
    '    feature = "serde",',
    '    doc = "Use ] as delimiter",',
    '    derive(Serialize)',
    ')]',
    'pub struct WorkspaceReport {',
    '    pub unused: usize,',
    '}',
    ...Array.from(
      { length: 90 },
      (_, index) =>
        `pub const SERIALIZES_REPORT_WORKSPACEREPORT_${index}: usize = ${index};`,
    ),
  ]
  const jsWithLoopMethod = [
    'class Scheduler {',
    '  /** Runs one scheduler tick. */',
    '  loop() {',
    '    this.tick()',
    '  }',
    '}',
    ...Array.from(
      { length: 90 },
      (_, index) => `export const schedulerPad${index} = ${index}`,
    ),
  ]

  // Act
  const selectedRust = selectWikiSourceLines(rustWithMultiLineAttr, [
    'serializes',
    'report',
  ])
  const selectedRustFromDecl = selectWikiSourceLines(rustWithMultiLineAttr, [
    'workspacereport',
  ])
  const selectedJs = selectWikiSourceLines(jsWithLoopMethod, ['scheduler'])

  // Assert
  for (const line of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
    assert.ok(selectedRust.includes(line), `rust doc line ${line + 1}`)
    assert.ok(selectedRustFromDecl.includes(line), `rust decl line ${line + 1}`)
  }
  for (const line of [1, 2, 3, 4])
    assert.ok(selectedJs.includes(line), `js loop() line ${line + 1}`)
})

// Value: protects=Rust declaration priority (including `static mut`) and `::`-qualified route identifiers (`ModuleGraph::build`) in excerpt scoring and long-function window ranking; fails_when=declaresPriorityTerm ignores Rust keywords/static mut or splits only on `.`, or anchorClusters ignores `::` parent identifiers; why_new=Cycle 0178 (Rust LLM Wiki + review round); seam=none; no_claim=macro-generated declarations
test('declaresPriorityTerm and longFunctionWindowsOf recognize Rust declarations and ::-qualified route identifiers', () => {
  // Arrange
  const rustLines = [
    'pub(crate) async fn matches_range(range: &str) -> bool {',
    'pub struct ModuleGraph {',
    'pub trait Resolver {',
    'macro_rules! define_rule {',
    'static mut CACHE: u32 = 0;',
    '    let ok = matches_range(spec);',
  ]
  const otherFn = [
    'pub fn run_other() {',
    '    other_mod::build(first);',
    '    other_mod::build(second);',
    ...Array.from({ length: 45 }, (_, index) => `    step(${index});`),
    '}',
  ]
  const graphFn = [
    'pub fn run_graph() {',
    '    modulegraph::build(first);',
    '    modulegraph::build(second);',
    ...Array.from({ length: 45 }, (_, index) => `    step(${index});`),
    '}',
  ]

  // Act
  const declared = rustLines.map((line) =>
    declaresPriorityTerm(line, [
      'semver_range::matches_range',
      'modulegraph',
      'resolver',
      'define_rule',
      'cache',
    ]),
  )
  const windows = longFunctionWindowsOf(
    [...otherFn, ...graphFn],
    [1, 2, 50, 51],
    ['modulegraph::build', 'build'],
  )

  // Assert
  assert.deepEqual(declared, [true, true, true, true, true, false])
  assert.deepEqual(
    windows.map((window) => [
      window.declarationLine,
      window.distinctIdentifiers,
    ]),
    [
      [49, 1],
      [0, 0.5],
    ],
  )
})

// Value: protects=SFC excerpt selection for `.svelte`, `.vue`, and `.astro` components: fake declarations placed after 85+ equal-scoring lines in `<template>` never win declaration bonus or form fake code units, while real declarations (both short units and >40-line long functions) in `<script setup>`, second `<script>`, or Astro frontmatter keep exact physical line indices; fails_when=selectWikiSourceLines treats template text as declarations (promoting the late fake declaration into the 80-line budget) or shifts line indices across script blocks; why_new=Cycle 0183 Part 2 (Codex plan review item 9 + OCR review); seam=none; no_claim=HTML/template AST parsing
test('selectWikiSourceLines ignores fake declarations in SFC templates and preserves physical lines in second script blocks, Vue, and Astro', () => {
  // Arrange: 109-line Svelte component where the fake `<template>` declaration sits past 85 equal-scoring lines so it only enters the 80-line budget if mistakenly awarded declaration priority.
  const svelteLines = [
    '<script module lang="ts">',
    '  export const VERSION = 1',
    '</script>',
    '',
    '<script lang="ts">',
    '  /** Computes the final discount total. */',
    '  export function computeDiscount(price: number) {',
    '    const reduced = price * 0.9',
    '    return Math.round(reduced)',
    '  }',
    '</script>',
    '',
    ...Array.from(
      { length: 90 },
      (_, index) => `<p>discount note ${index} computeDiscount</p>`,
    ),
    '<template>',
    '  function computeDiscount(fake: number) {',
    '    return fake',
    '  }',
    '</template>',
  ]
  const fakeDeclIndex = 103

  // Arrange: >40-line Svelte function in a second `<script>` block alongside a fake >40-line declaration in `<template>`.
  const longSvelteLines = [
    '<script module lang="ts">',
    '  export const SCALE = 100',
    '</script>',
    '<script lang="ts">',
    '  export function reconcileLedger(entries: number[]) {',
    ...Array.from(
      { length: 42 },
      (_, index) => `    const r${index} = entries[${index}] ?? 0`,
    ),
    '    return r0',
    '  }',
    '</script>',
    ...Array.from(
      { length: 85 },
      (_, index) => `<p>ledger filler ${index} reconcileLedger</p>`,
    ),
    '<template>',
    '  function reconcileLedger(fake: number[]) {',
    ...Array.from({ length: 42 }, (_, index) => `    fakeStep(${index})`),
    '    return fake',
    '  }',
    '</template>',
  ]
  const fakeLongDeclIndex = 136

  // Arrange: Vue `<script setup lang="ts">` and Astro frontmatter + client `<script>` components over 80 lines.
  const vueLines = [
    '<script setup lang="ts">',
    '/** Formats invoice labels. */',
    'function formatInvoiceLabel(code: string) {',
    '  return code.toUpperCase()',
    '}',
    '</script>',
    ...Array.from(
      { length: 85 },
      (_, index) => `<p>invoice row ${index} formatInvoiceLabel</p>`,
    ),
    '<template>',
    '  function formatInvoiceLabel(fake: string) {',
    '    return fake',
    '  }',
    '</template>',
  ]
  const astroLines = [
    '---',
    '/** Loads docs navigation. */',
    'export function loadDocsNav() {',
    '  return []',
    '}',
    '---',
    ...Array.from(
      { length: 85 },
      (_, index) => `<p>docs nav ${index} loadDocsNav</p>`,
    ),
    '<main>',
    '  function loadDocsNav() {',
    '    return null',
    '  }',
    '</main>',
    '<script>',
    '  export function bindNavToggle() {',
    '    return true',
    '  }',
    '</script>',
  ]

  // Act
  const selectedSvelte = selectWikiSourceLines(
    svelteLines,
    ['discount'],
    ['computediscount'],
    'src/Pricing.svelte',
  )
  const selectedLongSvelte = selectWikiSourceLines(
    longSvelteLines,
    ['ledger'],
    ['reconcileledger'],
    'src/Ledger.svelte',
  )
  const selectedVue = selectWikiSourceLines(
    vueLines,
    ['invoice'],
    ['formatinvoicelabel'],
    'src/Invoice.vue',
  )
  const selectedAstro = selectWikiSourceLines(
    astroLines,
    ['docs'],
    ['loaddocsnav', 'bindnavtoggle'],
    'src/pages/Docs.astro',
  )

  // Assert: Svelte short unit selected whole at 0-based 5..9; late fake template declaration stays completely out of the 80-line budget.
  for (const physicalIndex of [5, 6, 7, 8, 9])
    assert.ok(
      selectedSvelte.includes(physicalIndex),
      `expected second-<script> physical line ${physicalIndex + 1} to be selected`,
    )
  assert.equal(selectedSvelte.includes(fakeDeclIndex), false)
  assert.equal(selectedSvelte.includes(fakeDeclIndex + 1), false)
  assert.equal(selectedSvelte.includes(fakeDeclIndex + 2), false)

  // Assert: Svelte long function head (0-based 4..43) selected from second `<script>`; fake template long declaration excluded.
  for (let physicalIndex = 4; physicalIndex < 44; physicalIndex++)
    assert.ok(
      selectedLongSvelte.includes(physicalIndex),
      `expected long second-<script> physical line ${physicalIndex + 1} to be selected`,
    )
  assert.equal(selectedLongSvelte.includes(fakeLongDeclIndex), false)

  // Assert: Vue `<script setup>` real unit (0-based 1..4) selected; late fake template declaration (0-based 92) excluded.
  for (const physicalIndex of [1, 2, 3, 4])
    assert.ok(selectedVue.includes(physicalIndex))
  assert.equal(selectedVue.includes(92), false)

  // Assert: Astro frontmatter unit (0-based 1..4) and client `<script>` unit (0-based 97..99) selected; fake `<main>` declaration (0-based 92) excluded.
  for (const physicalIndex of [1, 2, 3, 4, 97, 98, 99])
    assert.ok(selectedAstro.includes(physicalIndex))
  assert.equal(selectedAstro.includes(92), false)
})
