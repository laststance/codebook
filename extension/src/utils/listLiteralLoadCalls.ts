import { blankCommentsAndTemplates } from './blankCommentsAndTemplates'

/** One place where a module's source loads another module at run time with a literal specifier, and how: `declaration` for a static import or re-export declaration, which the module's loader resolves before any of the module's code runs; `import` for a dynamic `import('…')` call and `require` for a `require('…')` call, which load their module only when the code reaches them, so a condition around them can skip the load. */
export type LiteralLoadCall = {
  call: 'declaration' | 'import' | 'require'
  specifier: string
}

/** The characters that may continue a JavaScript identifier, as ECMAScript reads them: a Unicode ID_Continue character (letters, digits and `_` of any script), `$`, and the zero-width non-joiner and joiner. A character class's content, for a pattern read with the `u` flag. */
const IDENTIFIER_PART_CHARACTERS = String.raw`\p{ID_Continue}$\u200C\u200D`

/** A JavaScript identifier, as ECMAScript reads it: a Unicode ID_Start letter of any script, `$` or `_`, then {@link IDENTIFIER_PART_CHARACTERS} (`test`, `$spy`, `試験`), for a pattern read with the `u` flag. A Unicode escape sequence in a name (`\u0074est`) is not read. */
const IDENTIFIER = String.raw`[\p{ID_Start}$_][${IDENTIFIER_PART_CHARACTERS}]*`

/** A quoted string: the scan consumes it whole, so a declaration or a call written inside it is never read. */
const QUOTED_STRING = String.raw`(?<quote>['"])(?:\\.|(?!\k<quote>)[^\\\n])*\k<quote>`

/** A reserved word after which an expression starts, so a `/` after it starts a regular-expression literal (`return /re/.test(text)`); a property of that name (`cache.delete / 2`) is none. */
const WORD_BEFORE_EXPRESSION = String.raw`(?<![${IDENTIFIER_PART_CHARACTERS}.])(?:await|case|delete|do|else|in|instanceof|new|return|throw|typeof|void|yield)`

/**
 * A regular-expression literal where the language starts one: a `/` after a punctuator other than `)`, `]` and `}`, which can end an operand (`(a + b) / 2` divides), and other than `<`, which starts a JSX closing tag (`</div>`), or after a reserved word before an expression ({@link WORD_BEFORE_EXPRESSION}). The scan consumes it whole, so a call its text spells (`/require("vitest")/`) is never read.
 * It ends at its closing `/` outside a class (`/[/]…/`) or, left open, at its line's end, so each attempt consumes the text it walked and the scan stays linear (Cycle 0156 /gstack-ship pass 3: a literal that must reach its closing `/` walked the rest of its line again for each `/` there).
 */
const REGULAR_EXPRESSION_LITERAL = String.raw`\/(?<=(?:[(,=:[!&|?{;+\-*%~^>]|${WORD_BEFORE_EXPRESSION})\s*\/)(?:\\.|\[(?:\\.|[^\]\\\n])*\\?(?:\]|$)|[^/\\\n[])*\\?(?:\/|$)`

/** A TypeScript type-only import-equals declaration, `import type X = require('…')`, which the compiler erases: the scan consumes it whole, so its `require` is never read. `import type = require('…')` binds a value named `type` and is no such declaration. */
const TYPE_ONLY_IMPORT_EQUALS = String.raw`(?<![${IDENTIFIER_PART_CHARACTERS}.])import\s+type\s+${IDENTIFIER}\s*=\s*require\s*\(\s*(?<typeOnlyQuote>['"])[^'"\\\n]+\k<typeOnlyQuote>\s*\)`

/** The text between an import or re-export clause's braces: quoted export names (which may hold a brace), each on one line, and any other character but a brace or a quote, so a brace or a quote left open stops at the next brace or at its line's end instead of running on through the file. */
const BRACED_TEXT = String.raw`(?:'[^'\n]*'|"[^"\n]*"|[^{}'"])*`

/** A namespace import's binding, `* as <name>`. */
const NAMESPACE_IMPORT = String.raw`\*\s*as\s+${IDENTIFIER}`

/**
 * An import declaration's bindings, as the language writes them: a default name, alone or with a namespace import or braces after a comma, a namespace import, or braces, with a `type`, `defer` or `source` before them (`import type{Mock}from'vitest'`, `import defer * as setup from './setup'`).
 * Each part begins with a character the part before it cannot end with, so no two parts can match the same white space, and the bindings end where the language ends them, never running on into the text below: the scan stays linear. Cycle 0156 /gstack-ship pass 2 (security specialist): bindings read as any text took cubic time on a side-effect import after a long comment, which the scan reads as spaces, and walked the whole text after each of many bare `import` keywords.
 */
const IMPORT_CLAUSE = String.raw`(?:(?:type|defer|source)(?:\s+|(?=[{*])))?(?:${IDENTIFIER}(?:\s*,\s*(?:${NAMESPACE_IMPORT}|\{${BRACED_TEXT}\}))?|${NAMESPACE_IMPORT}|\{${BRACED_TEXT}\})`

/** A static import declaration where a statement starts (a line's start, or after `;`, `{` or `}`), however it is spaced: `import <bindings> from '…'` ({@link IMPORT_CLAUSE}), with no space needed before braces or `*`, before `from` or around the quote (`import{test}from'bun:test'`), or `import '…'`. The bindings never run on into an import-equals declaration, an `import(…)` call or `import.meta`. */
const IMPORT_DECLARATION = String.raw`import(?<=(?:^|[;{}])\s*import)(?:(?:\s+|(?=[{*]))(?<importClause>${IMPORT_CLAUSE})\s*(?<![${IDENTIFIER_PART_CHARACTERS}])from)?\s*(?<importQuote>['"])(?<imported>[^'"\\\n]*)\k<importQuote>`

/** A re-export declaration where a statement starts, however it is spaced: `export *`, `export * as <name>` or `export { … }`, a `type` before it included, then `from '…'` (`export*from'bun:test'`); a quoted name stays on its line, as in {@link BRACED_TEXT}. */
const REEXPORT_DECLARATION = String.raw`export(?<=(?:^|[;{}])\s*export)\s*(?<reexportClause>(?:type(?![${IDENTIFIER_PART_CHARACTERS}])\s*)?(?:\*(?:\s*as(?:\s+${IDENTIFIER}|\s*'[^'\n]*'|\s*"[^"\n]*"))?|\{${BRACED_TEXT}\}))\s*from\s*(?<reexportQuote>['"])(?<reexported>[^'"\\\n]*)\k<reexportQuote>`

/** A `require('<specifier>')` or `import('<specifier>')` call outside a string and not the end of a longer name, with a `typeof` before it and the member read after its closing parenthesis. */
const LOAD_CALL = String.raw`(?<![${IDENTIFIER_PART_CHARACTERS}.])(?<typeofPrefix>typeof\s+)?(?<call>require|import)\s*\(\s*(?<callQuote>['"])(?<called>[^'"\\\n]+)\k<callQuote>\s*(?:\)(?:\s*\.\s*(?<member>${IDENTIFIER}))?|,)`

/** The scan of a blanked source: each quoted string, each regular-expression literal and each type-only import-equals declaration is consumed whole and loads nothing; every other match is a declaration or a call that may load a module. */
const STRING_OR_MODULE_LOAD = new RegExp(
  [
    QUOTED_STRING,
    REGULAR_EXPRESSION_LITERAL,
    TYPE_ONLY_IMPORT_EQUALS,
    IMPORT_DECLARATION,
    REEXPORT_DECLARATION,
    LOAD_CALL,
  ].join('|'),
  'gmu',
)

/** A clause that makes its whole declaration type-only: `type` before the braces, the `*` or the default name; `import type from '…'` imports a default named `type`, so it does not match. */
const TYPE_ONLY_CLAUSE = new RegExp(
  String.raw`^type(?:\s*[{*]|\s+${IDENTIFIER})`,
  'u',
)

/** A clause's braces, with the text inside them. */
const CLAUSE_BRACES = new RegExp(String.raw`\{(${BRACED_TEXT})\}`)

/** One specifier between a clause's braces: the text up to a comma outside quotes. */
const BRACED_SPECIFIER = /(?:'[^']*'|"[^"]*"|[^,'"])+/g

/** A specifier that binds a value, as TypeScript reads it: a name ({@link IDENTIFIER}, any script) or a quoted export name, with or without an alias. An inline `type …` specifier does not match (`type as alias` imports the export named `type`, and matches). */
const VALUE_SPECIFIER = new RegExp(
  String.raw`^(?:${IDENTIFIER}|'[^']*'|"[^"]*")(?:\s+as\s+${IDENTIFIER})?$`,
  'u',
)

/** The members of the promise a dynamic `import('…')` returns; any other member read from `import('…')` names a type the module exports, as an import type does. */
const PROMISE_MEMBERS: ReadonlySet<string> = new Set([
  'then',
  'catch',
  'finally',
])

/**
 * Tells whether a static import or re-export declaration loads its module at run time, from its clause: the TypeScript compiler erases a declaration that binds only types, and every other one loads its module.
 * Empty braces load it too: JavaScript loads `import {} from '…'` (a `.test.mjs` file), and Bun 1.4.5 compiles it to `import '…'` in TypeScript as well, although `tsc` and esbuild drop it from a TypeScript file without `verbatimModuleSyntax`.
 * Called by {@link listLiteralLoadCalls} for each declaration its scan finds.
 * @param clause - The text between `import` or `export` and `from`; `undefined` for `import '…'`.
 * @returns
 * - `true` for `import '…'`, a default or namespace import, `export *`, braces that hold a value specifier (its names in any script) and empty braces;
 * - `false` for `import type …` and `export type …`, and for braces that hold only `type …` specifiers.
 * @example
 * declarationLoadsModule('{ test }')          // => true
 * declarationLoadsModule('{ test as 試験 }')  // => true
 * declarationLoadsModule('{}')                // => true
 * declarationLoadsModule('* as bun')          // => true
 * declarationLoadsModule('type{Mock}')        // => false
 * declarationLoadsModule('{ type Spy }')      // => false
 * declarationLoadsModule(undefined)           // => true
 */
function declarationLoadsModule(clause: string | undefined): boolean {
  // `import '…'` loads its module for its effects.
  if (clause === undefined) return true
  if (TYPE_ONLY_CLAUSE.test(clause)) return false
  const braces = CLAUSE_BRACES.exec(clause)
  const outsideBraces = braces ? clause.replace(braces[0], '') : clause
  // A default name or a `*` outside the braces binds a value.
  if (outsideBraces.trim() !== '') return true
  // A trailing comma leaves a blank piece, which names no specifier.
  const specifiers = (braces?.[1]?.match(BRACED_SPECIFIER) ?? [])
    .map((specifier) => specifier.trim())
    .filter((specifier) => specifier !== '')
  // Empty braces load the module as `import '…'` does; braces of `type …` specifiers only are erased.
  return (
    specifiers.length === 0 ||
    specifiers.some((specifier) => VALUE_SPECIFIER.test(specifier))
  )
}

/**
 * Reads the load that a scan match other than a declaration stands for: a `require('…')` call, a dynamic `import('…')` that is no import type, or nothing for a quoted string, a regular-expression literal and a type-only import-equals declaration.
 * Called by {@link listLiteralLoadCalls} for each such match, with the match's named groups.
 * @param groups - The match's named groups: `call` (`require` or `import`), `called` (the specifier), `typeofPrefix` and `member`, each `undefined` when the match did not fill it.
 * @returns The call's load, or none.
 * @example
 * callLoad({ call: 'require', called: 'vitest' })                       // => [{ call: 'require', specifier: 'vitest' }]
 * callLoad({ call: 'import', called: 'bun:test', member: 'catch' })    // => [{ call: 'import', specifier: 'bun:test' }]
 * callLoad({ call: 'import', called: 'vitest', member: 'Mock' })       // => []: an import type
 * callLoad({})                                                          // => []: a string or a regular expression
 */
function callLoad({
  call,
  called,
  typeofPrefix,
  member,
}: Record<string, string | undefined>): LiteralLoadCall[] {
  // A string, a regular expression or a type-only import-equals declaration fills no call; only a call outside them has one and its specifier.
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
 * A declaration counts wherever a statement starts (a line's start, or after `;`, `{` or `}`), however it is spaced (`import{test}from'bun:test'`), with empty braces (`import {} from 'bun:test'`, which JavaScript and Bun load) included, unless the compiler erases it: `import type …`, `export type …`, braces of `type …` specifiers only. Its names and aliases read as JavaScript identifiers ({@link IDENTIFIER}), in any script: `import { test as 試験 } from 'vitest'` loads `vitest`.
 * Only code counts: a declaration or call written in a comment, a template literal's text, a quoted string or a regular-expression literal loads nothing ({@link blankCommentsAndTemplates} blanks comments, a template's text and every quoted string continued onto another line, and keeps the code of a template's `${…}` parts, whose calls run; the scan consumes each other string and each regular-expression literal whole, {@link REGULAR_EXPRESSION_LITERAL}). Neither does a TypeScript import type, which the compiler erases: `typeof import('…')`, `import('…')` followed by a member other than the promise's `then`, `catch` and `finally`, and a type-only import-equals declaration (`import type X = require('…')`). A member call such as `module.require(…)`, a call of a longer name that ends in `require` (`読みrequire(…)`), a computed specifier (a variable, a template) and a name written with a Unicode escape sequence are not read. A regular expression right after `)`, `]` or `}` reads as a division, so its text is read as code, and one whose text holds a backtick, `//` or `/*` is read by the blanking as a template or a comment: telling those apart needs a full tokenizer.
 * Each load names its kind ({@link LiteralLoadCall}): a declaration apart from an `import('…')` call, since only a call can be skipped at run time.
 * The scan takes time linear in the source's length, so a repository file cannot stall the extension host that reads it synchronously: no two parts of a declaration's pattern match the same text ({@link IMPORT_CLAUSE}), and braces and quoted names left open stop at the next brace or at their line's end ({@link BRACED_TEXT}).
 * Called by {@link assertTestFileFitsAdapter}.
 * @param sourceText - A module's source.
 * @returns The loads in source order, each with its kind and its specifier.
 * @example
 * listLiteralLoadCalls("import{test}from'bun:test'\nconst { vi } = require('vitest')\nconst m = await import('vitest')\ntype Mock = import('vitest').Mock\nimport type Vitest = require('vitest')\n// require('jest')")
 * // => [{ call: 'declaration', specifier: 'bun:test' }, { call: 'require', specifier: 'vitest' }, { call: 'import', specifier: 'vitest' }]
 * listLiteralLoadCalls('const v = `${require("vitest").version}`\nconst pattern = /require("ava")/')
 * // => [{ call: 'require', specifier: 'vitest' }]
 */
export function listLiteralLoadCalls(sourceText: string): LiteralLoadCall[] {
  // A template's `${…}` parts run, so their calls stay code.
  const code = blankCommentsAndTemplates(sourceText, 'keep')
  return [...code.matchAll(STRING_OR_MODULE_LOAD)].flatMap(
    ({ groups = {} }): LiteralLoadCall[] => {
      const declared = groups.imported ?? groups.reexported
      // Any other match is a quoted string, a regular-expression literal, a type-only import-equals declaration or a call.
      if (declared === undefined) return callLoad(groups)
      // A declaration loads its module unless the compiler erases it.
      return declarationLoadsModule(
        groups.importClause ?? groups.reexportClause,
      )
        ? [{ call: 'declaration', specifier: declared }]
        : []
    },
  )
}
