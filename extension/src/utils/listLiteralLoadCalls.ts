import { blankCommentsAndTemplates } from './blankCommentsAndTemplates'

/** One call that loads a module at run time with a literal specifier: `require('…')`, or a dynamic `import('…')`. */
type LiteralLoadCall = {
  call: 'require' | 'import'
  specifier: string
}

/** A quoted string, or a `require('<specifier>')` or `import('<specifier>')` call outside one, with a `typeof` before it and the member read after its closing parenthesis: the scan consumes each string whole, so a call written inside a string literal is never read. */
const STRING_OR_LOAD_CALL =
  /(['"])(?:\\.|(?!\1)[^\\\n])*\1|(?<![\w$.])(typeof\s+)?(require|import)\s*\(\s*(['"])([^'"\\\n]+)\4\s*(?:\)(?:\s*\.\s*([\w$]+))?|,)/g

/** The members of the promise a dynamic `import('…')` returns; any other member read from `import('…')` names a type the module exports, as an import type does. */
const PROMISE_MEMBERS: ReadonlySet<string> = new Set([
  'then',
  'catch',
  'finally',
])

/**
 * Lists the calls a module's source makes to load another module with a literal specifier, `require('<specifier>')` and `import('<specifier>')`, in source order.
 *
 * Why it exists: a test file can load its test runner with `require` or a dynamic `import()`, which {@link sourceImportBindings} (static `import` and `export … from` declarations only) does not read; node-test refuses a test file written for the other test runner by all three.
 * Only code counts: a call written in a comment, a template literal or a quoted string loads nothing ({@link blankCommentsAndTemplates} blanks the first two and every quoted string continued onto another line, and the scan consumes each other string whole). Neither does a TypeScript import type, which the compiler erases: `typeof import('…')`, or `import('…')` followed by a member other than the promise's `then`, `catch` and `finally`. A member call such as `module.require(…)`, a computed specifier (a variable, a template) and regular-expression literals are not read.
 * Called by {@link assertTestFileFitsAdapter}.
 * @param sourceText - A module's source.
 * @returns The calls in source order, each with its kind and its specifier.
 * @example
 * listLiteralLoadCalls("const { test } = require('bun:test')\nconst m = await import('vitest')\ntype Mock = import('vitest').Mock\n// require('jest')")
 * // => [{ call: 'require', specifier: 'bun:test' }, { call: 'import', specifier: 'vitest' }]
 */
export function listLiteralLoadCalls(sourceText: string): LiteralLoadCall[] {
  const code = blankCommentsAndTemplates(sourceText)
  return [...code.matchAll(STRING_OR_LOAD_CALL)].flatMap(
    ([, , typeofPrefix, call, , specifier, member]): LiteralLoadCall[] => {
      // A string match fills no call; only a call outside a string has one and its specifier.
      if (call === undefined || specifier === undefined) return []
      if (call === 'require') return [{ call: 'require', specifier }]
      // An import type is erased when the file is compiled, so it loads nothing at run time.
      const isImportType =
        typeofPrefix !== undefined ||
        (member !== undefined && !PROMISE_MEMBERS.has(member))
      return isImportType ? [] : [{ call: 'import', specifier }]
    },
  )
}
