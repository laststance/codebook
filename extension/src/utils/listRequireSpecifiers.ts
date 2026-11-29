import { blankCommentsAndTemplates } from './blankCommentsAndTemplates'

/** A quoted string, or a `require('<specifier>')` call outside one: the scan consumes each string whole, so a call written inside a string literal is never read. */
const STRING_OR_REQUIRE_CALL =
  /(['"])(?:\\.|(?!\1)[^\\\n])*\1|(?<![\w$.])require\s*\(\s*(['"])([^'"\\\n]+)\2\s*\)/g

/**
 * Lists the literal specifiers a module's source loads with `require('<specifier>')`, in source order.
 *
 * Why it exists: a CommonJS test file loads its test runner with `require`, which {@link sourceImportBindings} (static `import` and `export … from` declarations only) does not read; node-test refuses a test file written for the other test runner by both.
 * Only code counts: a call written in a comment, a template literal or a quoted string loads nothing ({@link blankCommentsAndTemplates} blanks the first two, and the scan consumes each string whole). A member call such as `module.require(…)` and a computed specifier are not read.
 * Called by {@link assertTestFileFitsAdapter}.
 * @param sourceText - A module's source.
 * @returns The specifiers in source order.
 * @example
 * listRequireSpecifiers("const { test } = require('bun:test')\n// require('vitest')\nconst text = \"require('vitest')\"")
 * // => ['bun:test']
 */
export function listRequireSpecifiers(sourceText: string): string[] {
  const code = blankCommentsAndTemplates(sourceText)
  // A string match carries no specifier; only a require call outside a string fills the third group.
  return [...code.matchAll(STRING_OR_REQUIRE_CALL)].flatMap((match) =>
    match[3] === undefined ? [] : [match[3]],
  )
}
