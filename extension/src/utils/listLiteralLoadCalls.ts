import { blankCommentsAndTemplates } from './blankCommentsAndTemplates'

/** One place where a module's source loads another module at run time with a literal specifier: `import` for an import or re-export declaration and for a dynamic `import('…')`, `require` for a `require('…')` call. */
export type LiteralLoadCall = {
  call: 'require' | 'import'
  specifier: string
}

/** A quoted string: the scan consumes it whole, so a declaration or a call written inside it is never read. */
const QUOTED_STRING = String.raw`(?<quote>['"])(?:\\.|(?!\k<quote>)[^\\\n])*\k<quote>`

/** A TypeScript type-only import-equals declaration, `import type X = require('…')`, which the compiler erases: the scan consumes it whole, so its `require` is never read. `import type = require('…')` binds a value named `type` and is no such declaration. */
const TYPE_ONLY_IMPORT_EQUALS = String.raw`(?<![\w$.])import\s+type\s+[\w$]+\s*=\s*require\s*\(\s*(?<typeOnlyQuote>['"])[^'"\\\n]+\k<typeOnlyQuote>\s*\)`

/** The text between an import or re-export clause's braces, whose quoted export names may hold a brace. */
const BRACED_TEXT = String.raw`(?:'[^']*'|"[^"]*"|[^}'"])*`

/** A static import declaration where a statement starts (a line's start, or after `;`, `{` or `}`), however it is spaced: `import <clause> from '…'`, with no space needed before braces or `*`, before `from` or around the quote (`import{test}from'bun:test'`), or `import '…'`. Outside its braces the clause holds no quote, `;`, `=` or parenthesis, so it never runs on into an import-equals declaration, an `import(…)` call or `import.meta`. */
const IMPORT_DECLARATION = String.raw`import(?<=(?:^|[;{}])\s*import)(?:(?:\s+|(?=[{*]))(?<importClause>(?:[^'";{}()=]|\{${BRACED_TEXT}\})*?)\s*(?<![\w$])from)?\s*(?<importQuote>['"])(?<imported>[^'"\\\n]*)\k<importQuote>`

/** A re-export declaration where a statement starts, however it is spaced: `export *`, `export * as <name>` or `export { … }`, a `type` before it included, then `from '…'` (`export*from'bun:test'`). */
const REEXPORT_DECLARATION = String.raw`export(?<=(?:^|[;{}])\s*export)\s*(?<reexportClause>(?:type(?![\w$])\s*)?(?:\*(?:\s*as(?:\s+[\w$]+|\s*'[^']*'|\s*"[^"]*"))?|\{${BRACED_TEXT}\}))\s*from\s*(?<reexportQuote>['"])(?<reexported>[^'"\\\n]*)\k<reexportQuote>`

/** A `require('<specifier>')` or `import('<specifier>')` call outside a string, with a `typeof` before it and the member read after its closing parenthesis. */
const LOAD_CALL = String.raw`(?<![\w$.])(?<typeofPrefix>typeof\s+)?(?<call>require|import)\s*\(\s*(?<callQuote>['"])(?<called>[^'"\\\n]+)\k<callQuote>\s*(?:\)(?:\s*\.\s*(?<member>[\w$]+))?|,)`

/** The scan of a blanked source: each quoted string and each type-only import-equals declaration is consumed whole and loads nothing; every other match is a declaration or a call that may load a module. */
const STRING_OR_MODULE_LOAD = new RegExp(
  [
    QUOTED_STRING,
    TYPE_ONLY_IMPORT_EQUALS,
    IMPORT_DECLARATION,
    REEXPORT_DECLARATION,
    LOAD_CALL,
  ].join('|'),
  'gm',
)

/** A clause that makes its whole declaration type-only: `type` before the braces, the `*` or the default name; `import type from '…'` imports a default named `type`, so it does not match. */
const TYPE_ONLY_CLAUSE = /^type(?:\s*[{*]|\s+[\w$])/

/** A clause's braces, with the text inside them. */
const CLAUSE_BRACES = new RegExp(String.raw`\{(${BRACED_TEXT})\}`)

/** One specifier between a clause's braces: the text up to a comma outside quotes. */
const BRACED_SPECIFIER = /(?:'[^']*'|"[^"]*"|[^,'"])+/g

/** A specifier that binds a value, as TypeScript reads it: a name or a quoted export name, with or without an alias. An inline `type …` specifier does not match (`type as alias` imports the export named `type`, and matches). */
const VALUE_SPECIFIER = /^(?:[\w$]+|'[^']*'|"[^"]*")(?:\s+as\s+[\w$]+)?$/

/** The members of the promise a dynamic `import('…')` returns; any other member read from `import('…')` names a type the module exports, as an import type does. */
const PROMISE_MEMBERS: ReadonlySet<string> = new Set([
  'then',
  'catch',
  'finally',
])

/**
 * Tells whether a static import or re-export declaration loads its module at run time, from its clause: the TypeScript compiler drops a declaration that binds no value.
 * Called by {@link listLiteralLoadCalls} for each declaration its scan finds.
 * @param clause - The text between `import` or `export` and `from`; `undefined` for `import '…'`.
 * @returns
 * - `true` for `import '…'`, a default or namespace import, `export *` and braces that hold a value specifier;
 * - `false` for `import type …` and `export type …`, and for braces that hold only `type …` specifiers, or none.
 * @example
 * declarationLoadsModule('{ test }')      // => true
 * declarationLoadsModule('* as bun')      // => true
 * declarationLoadsModule('type{Mock}')    // => false
 * declarationLoadsModule('{ type Spy }')  // => false
 * declarationLoadsModule(undefined)       // => true
 */
function declarationLoadsModule(clause: string | undefined): boolean {
  // `import '…'` loads its module for its effects.
  if (clause === undefined) return true
  if (TYPE_ONLY_CLAUSE.test(clause)) return false
  const braces = CLAUSE_BRACES.exec(clause)
  const outsideBraces = braces ? clause.replace(braces[0], '') : clause
  // A default name or a `*` outside the braces binds a value.
  if (outsideBraces.trim() !== '') return true
  return (braces?.[1]?.match(BRACED_SPECIFIER) ?? []).some((specifier) =>
    VALUE_SPECIFIER.test(specifier.trim()),
  )
}

/**
 * Reads the load that a scan match other than a declaration stands for: a `require('…')` call, a dynamic `import('…')` that is no import type, or nothing for a quoted string and a type-only import-equals declaration.
 * Called by {@link listLiteralLoadCalls} for each such match, with the match's named groups.
 * @param groups - The match's named groups: `call` (`require` or `import`), `called` (the specifier), `typeofPrefix` and `member`, each `undefined` when the match did not fill it.
 * @returns The call's load, or none.
 * @example
 * callLoad({ call: 'require', called: 'vitest' })                       // => [{ call: 'require', specifier: 'vitest' }]
 * callLoad({ call: 'import', called: 'bun:test', member: 'catch' })    // => [{ call: 'import', specifier: 'bun:test' }]
 * callLoad({ call: 'import', called: 'vitest', member: 'Mock' })       // => []: an import type
 * callLoad({})                                                          // => []: a string
 */
function callLoad({
  call,
  called,
  typeofPrefix,
  member,
}: Record<string, string | undefined>): LiteralLoadCall[] {
  // A string or a type-only import-equals declaration fills no call; only a call outside them has one and its specifier.
  if (call === undefined || called === undefined) return []
  if (call === 'require') return [{ call: 'require', specifier: called }]
  // An import type is erased when the file is compiled, so it loads nothing at run time.
  const isImportType =
    typeofPrefix !== undefined ||
    (member !== undefined && !PROMISE_MEMBERS.has(member))
  return isImportType ? [] : [{ call: 'import', specifier: called }]
}

/**
 * Lists the places a module's source loads another module with a literal specifier, in source order: its static import and re-export declarations, and its `require('<specifier>')` and `import('<specifier>')` calls.
 *
 * Why it exists: a test file can load its test runner by a declaration, a `require` or a dynamic `import()`, written however a formatter or a minifier spaced it; node-test refuses a test file written for the other test runner by all of them.
 * A declaration counts wherever a statement starts (a line's start, or after `;`, `{` or `}`), however it is spaced (`import{test}from'bun:test'`), unless the compiler erases it: `import type …`, `export type …`, braces of `type …` specifiers only.
 * Only code counts: a declaration or call written in a comment, a template literal or a quoted string loads nothing ({@link blankCommentsAndTemplates} blanks the first two and every quoted string continued onto another line, and the scan consumes each other string whole). Neither does a TypeScript import type, which the compiler erases: `typeof import('…')`, `import('…')` followed by a member other than the promise's `then`, `catch` and `finally`, and a type-only import-equals declaration (`import type X = require('…')`). A member call such as `module.require(…)`, a computed specifier (a variable, a template) and regular-expression literals are not read.
 * Called by {@link assertTestFileFitsAdapter}.
 * @param sourceText - A module's source.
 * @returns The loads in source order, each with its kind and its specifier.
 * @example
 * listLiteralLoadCalls("import{test}from'bun:test'\nconst { vi } = require('vitest')\nconst m = await import('vitest')\ntype Mock = import('vitest').Mock\nimport type Vitest = require('vitest')\n// require('jest')")
 * // => [{ call: 'import', specifier: 'bun:test' }, { call: 'require', specifier: 'vitest' }, { call: 'import', specifier: 'vitest' }]
 */
export function listLiteralLoadCalls(sourceText: string): LiteralLoadCall[] {
  const code = blankCommentsAndTemplates(sourceText)
  return [...code.matchAll(STRING_OR_MODULE_LOAD)].flatMap(
    ({ groups = {} }): LiteralLoadCall[] => {
      const declared = groups.imported ?? groups.reexported
      // Any other match is a quoted string, a type-only import-equals declaration or a call.
      if (declared === undefined) return callLoad(groups)
      // A declaration loads its module unless the compiler erases it.
      return declarationLoadsModule(
        groups.importClause ?? groups.reexportClause,
      )
        ? [{ call: 'import', specifier: declared }]
        : []
    },
  )
}
