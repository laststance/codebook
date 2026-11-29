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
