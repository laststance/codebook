import assert from 'node:assert/strict'
import { test } from 'node:test'

import { listLiteralLoadCalls } from '../utils/listLiteralLoadCalls'

// protects=F24: the scanner behind the adapter check lists every literal require('…') and dynamic import('…') a test file makes at run time, in source order, also with spaces inside the call or an options argument after the specifier, and leaves out what loads nothing: a TypeScript import type (typeof import('…'), import('…').Name), a member call, a computed specifier and a call in a comment or a string; fails_when=a literal import('bun:test') is missed, so a Bun test declared as Vitest starts and fails after its history began, a promise member (then) hides the import, or an import type is listed as a load and refuses a test that loads nothing from the other runner; no_claim=regular-expression literals, which the scanner does not parse
test('the load-call scanner lists literal require and import() calls, and no import type, computed specifier or text', () => {
  // Arrange
  const source = [
    "const { test } = require('bun:test')",
    "const runner = await import ( 'vitest' )",
    "const data = await import('./data.json', { with: { type: 'json' } })",
    "import('./later').then((later) => later.run())",
    "type Module = typeof import('bun:test')",
    "type Mock = import('vitest').Mock<() => void>",
    "const own = module.require('jest')",
    'const name = "vitest"',
    'const computed = await import(name)',
    'const templated = await import(`bun:${name}`)',
    "// require('mocha')",
    'const text = "import(\'ava\')"',
    '',
  ].join('\n')

  // Act
  const calls = listLiteralLoadCalls(source)

  // Assert
  assert.deepEqual(calls, [
    { call: 'require', specifier: 'bun:test' },
    { call: 'import', specifier: 'vitest' },
    { call: 'import', specifier: './data.json' },
    { call: 'import', specifier: './later' },
  ])
})

// protects=F25 (a pin: the scan already skipped these strings whole, because blankCommentsAndTemplates blanks every quoted string continued onto another line before the call pattern runs): a string continued with a backslash before LF or CRLF loads nothing, however its text reads, and a real call after it is still listed; fails_when=a require( written inside such a string is listed (a Vitest test refused as loading bun:test) or the real call after it is missed (a Bun test that requires vitest starts and fails on Bun); no_claim=a string continued with a backslash before U+2028 or U+2029 (blanked the same way, not pinned here)
test('the load-call scanner skips a string continued onto the next line whole and still finds the call after it', () => {
  // Arrange
  const continuedWithLineFeed =
    "const text = \"see \\\nrequire('bun:test')\"\nconst { test } = require('vitest')\n"
  const continuedWithCarriageReturn =
    'const text = \'see \\\r\nimport("bun:test")\'\r\nconst { test } = require("vitest")\r\n'

  // Act
  const lineFeedCalls = listLiteralLoadCalls(continuedWithLineFeed)
  const carriageReturnCalls = listLiteralLoadCalls(continuedWithCarriageReturn)

  // Assert
  assert.deepEqual(lineFeedCalls, [{ call: 'require', specifier: 'vitest' }])
  assert.deepEqual(carriageReturnCalls, [
    { call: 'require', specifier: 'vitest' },
  ])
})

// Value: protects=a TypeScript type-only import-equals declaration (import type X = require('…'), which the compiler and Bun 1.4.5 erase) is no load, also when its alias is named type, while a value import-equals (import X = require('…'), which compiles to a require) still lists its require, also when its alias is named type; fails_when=the require of a type-only import-equals is listed (a Bun test that names Vitest's types this way is refused under bun-test although Bun runs it), or the require of a value one is missed (a Bun test that loads vitest with it starts and fails on Bun with "Cannot find package 'vitest'"); why_new=Cycle 0156 /gstack-ship pass 1 (outside voice): the scanner listed every require( call, the one of a type-only import-equals included; seam=none; no_claim=an import-equals inside a namespace block
test('the load-call scanner lists no require of a type-only import-equals declaration, and still lists that of a value one', () => {
  // Arrange
  const source = [
    'import type Vitest = require("vitest")',
    "import type type = require('bun:test')",
    "import type = require('./named-type')",
    "import runner = require('./runner')",
    '',
  ].join('\n')

  // Act
  const calls = listLiteralLoadCalls(source)

  // Assert
  assert.deepEqual(calls, [
    { call: 'require', specifier: './named-type' },
    { call: 'require', specifier: './runner' },
  ])
})

// Value: protects=the scanner behind the adapter check lists every static declaration that loads a module, in every spacing the language allows and wherever a statement starts (minified code included), each as a declaration apart from an import() call (Cycle 0156 /gstack-ship pass 2, api-contract specialist: the adapter check refuses a declaration of bun:test even beside vitest), and leaves out each declaration the compiler erases; fails_when=a declaration is listed as an import() call (a static import of bun:test beside vitest then starts under vitest-node and fails after its history began),a declaration with no space after import or export, before from or around its quote, one after a semicolon on the same line, or one whose clause is broken across lines, is missed (a minified Bun test declared as Vitest starts and fails after its history began), a type-only declaration (import type, export type, braces of type specifiers only) is listed and refuses a test that loads nothing from the other runner, or a default import named type reads as type-only; why_new=Cycle 0156 /gstack-ship pass 1 (Codex structured review): declarations were read by a reader that needs a space after import and a declaration at a line's start; seam=none; no_claim=regular-expression literals and JSX text, which the scanner does not parse
test('the load-call scanner lists static declarations however they are spaced, and no type-only one', () => {
  // Arrange
  const source = [
    'import{describe}from\'bun:test\';import*as bun from"bun:test"',
    "import Default,{test}from'./default'",
    "import'./effects';export*from'./all';export{named}from'./named'",
    "export * as space from './space'",
    'import {',
    '  multiline,',
    "} from './multiline'",
    'import Broken,',
    '  { piece }',
    "  from './broken'",
    "import type from './default-named-type'",
    "import type{Mock}from'vitest';export type*from'./types'",
    "import{type Spy,type Stub}from'./spies'",
    "export { type Fake } from './fakes'",
    "import type Only from './only'",
    'const text = "import{test}from\'jest\'"',
    'const url = import.meta.url',
    '',
  ].join('\n')

  // Act
  const calls = listLiteralLoadCalls(source)

  // Assert
  assert.deepEqual(calls, [
    { call: 'declaration', specifier: 'bun:test' },
    { call: 'declaration', specifier: 'bun:test' },
    { call: 'declaration', specifier: './default' },
    { call: 'declaration', specifier: './effects' },
    { call: 'declaration', specifier: './all' },
    { call: 'declaration', specifier: './named' },
    { call: 'declaration', specifier: './space' },
    { call: 'declaration', specifier: './multiline' },
    { call: 'declaration', specifier: './broken' },
    { call: 'declaration', specifier: './default-named-type' },
  ])
})

// Value: protects=the scanner behind the adapter check reads every name a declaration or a call holds as a JavaScript identifier (letters of any script, $, _, the zero-width non-joiner and joiner): a declaration whose names or aliases are written that way is listed as a declaration (import { test as 試験 } from 'vitest' lists vitest beside an optional import('bun:test') call, import { test as テスト } from 'bun:test' lists bun:test), while a type-only default import, a type-only import-equals and an import type with such a name still load nothing, and a call of a function whose name ends in require is no require; fails_when=a declaration with a name outside ASCII is missed (a Vitest test that imports test as 試験 and optionally bun:test is refused under adapter "vitest-node" before Vitest starts, or a Bun test that imports test as テスト passes preparation there and fails later under Node), or a type-only form or a longer name with one is listed as a load; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice, Codex structured review): every name pattern of the scanner read only ASCII word characters and $, and no test wrote a name outside ASCII; seam=none; no_claim=a name written with a Unicode escape sequence (\u0074est), which the scanner does not read as a name
test('the load-call scanner reads names in any script as identifiers: a declaration with them loads its module, and a type-only one does not', () => {
  // Arrange
  const source = [
    "import { test as 試験 } from 'vitest'",
    "const bun = typeof Bun === 'undefined' ? undefined : await import('bun:test')",
    "import { test as テスト } from 'bun:test'",
    "import { 名前 } from './named'",
    "import { 'quoted name' as 引用 } from './quoted'",
    "import { $ as dollar, _ as underscore } from './dollar-underscore'",
    "import { test as zero\u200Cwidth } from './joiner'",
    "export * as 再輸出 from './reexported'",
    "export { 名前 as 別名 } from './renamed'",
    "import type 型 from './type-default'",
    "import { type 型 } from './type-named'",
    "import type 型名 = require('./type-equals')",
    "type 型の型 = import('./import-type').型",
    "const read = 読みrequire('./identifier-ending-in-require')",
    '',
  ].join('\n')

  // Act
  const calls = listLiteralLoadCalls(source)

  // Assert
  assert.deepEqual(calls, [
    { call: 'declaration', specifier: 'vitest' },
    { call: 'import', specifier: 'bun:test' },
    { call: 'declaration', specifier: 'bun:test' },
    { call: 'declaration', specifier: './named' },
    { call: 'declaration', specifier: './quoted' },
    { call: 'declaration', specifier: './dollar-underscore' },
    { call: 'declaration', specifier: './joiner' },
    { call: 'declaration', specifier: './reexported' },
    { call: 'declaration', specifier: './renamed' },
  ])
})

// Value: protects=an empty named import or re-export (import {} from 'bun:test', export {} from '…'), which JavaScript loads and Bun 1.4.5 compiles to import 'bun:test', is listed as a declaration however it is spaced, while import type {}, export type {} and braces of type specifiers only (a trailing comma included) still load nothing; fails_when=an empty import of bun:test is missed (a .test.mjs Bun test declared as vitest-node passes preparation and fails later under Node with ERR_UNSUPPORTED_ESM_URL_SCHEME), or braces of type specifiers only are listed and refuse a test that loads nothing from the other runner; why_new=Cycle 0156 /gstack-ship pass 2 (Codex structured review): pass 1 read braces that hold no specifier as erased, as TypeScript's compiler does, although JavaScript and Bun load the module; seam=none; no_claim=that the runner of a .ts file loads the module: tsc and esbuild without verbatimModuleSyntax drop an empty import, which the scanner still lists
test('the load-call scanner lists an empty named import or re-export as a load, and still no braces of type specifiers only', () => {
  // Arrange
  const source = [
    "import {} from 'bun:test'",
    "import{}from'./compact-empty'",
    'import {',
    "} from './multiline-empty'",
    "import { /* nothing yet */ } from './commented-empty'",
    "export {} from './reexported-empty'",
    "import type {} from './type-only-empty'",
    "export type {} from './type-only-reexport'",
    "import { type Mock, type Spy, } from './type-specifiers'",
    "import { test, } from './trailing-comma'",
    '',
  ].join('\n')

  // Act
  const calls = listLiteralLoadCalls(source)

  // Assert
  assert.deepEqual(calls, [
    { call: 'declaration', specifier: 'bun:test' },
    { call: 'declaration', specifier: './compact-empty' },
    { call: 'declaration', specifier: './multiline-empty' },
    { call: 'declaration', specifier: './commented-empty' },
    { call: 'declaration', specifier: './reexported-empty' },
    { call: 'declaration', specifier: './trailing-comma' },
  ])
})
