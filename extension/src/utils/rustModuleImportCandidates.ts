import { posix } from 'node:path'

/** Next Rust comment, raw string (`r"…"`, `r#"…"#`, `br#"…"#`, `cr#"…"#`), double-quoted string or character literal (distinct from lifetimes `'a`). */
const RUST_LITERAL_OR_COMMENT =
  /\/\/[^\n]*|\/\*|(?<![\w$])[bc]?r(#{0,255})"|"(?:\\.|[^"\\])*"?|'(?:\\(?:u\{[0-9a-fA-F_]{1,6}\}|x[0-9a-fA-F]{2}|.)|[^'\\\r\n])'/gu
/** Depth delta and cursor width for two-character Rust block-comment delimiters. */
const BLOCK_COMMENT_STEPS: Readonly<
  Record<string, readonly [delta: number, width: number]>
> = {
  '/*': [1, 2],
  '*/': [-1, 2],
}
/** One Rust identifier segment, allowing an optional `r#` raw-identifier prefix. */
const RUST_IDENT = '(?:r#)?[A-Za-z_]\\w*'
/** External or inline Rust module header (`mod semver_range;`, `pub(crate) mod parser {`). */
const RUST_MOD_ITEM = new RegExp(
  `\\bmod\\s+(?:r#)?([A-Za-z_]\\w*)\\s*([;{])`,
  'g',
)
/** Local Rust `use` statement rooted at `crate::`, `self::` or `super::` (supporting globs `*`, braced groups, `r#` segments and `as` aliases). */
const RUST_LOCAL_USE = new RegExp(
  `\\buse\\s+((?:crate|self|super)(?:::${RUST_IDENT})*(?:::(?:\\*|\\{[^;{}]{1,500}\\}))?)\\s*(?:as\\s+${RUST_IDENT})?\\s*;`,
  'g',
)
/** Module files whose own folder already holds their child modules. */
const RUST_DIRECTORY_MODULE_FILES = new Set(['mod.rs', 'lib.rs', 'main.rs'])

/**
 * Advances past a nested Rust `/* … *\/` block comment in one linear forward pass.
 * Called by {@link nextCodeCursorAfterMatch}.
 */
function advanceNestedBlockComment(text: string, start: number): number {
  let depth = 1
  let offset = start
  while (depth > 0 && offset < text.length) {
    const [delta, width] = BLOCK_COMMENT_STEPS[
      text.slice(offset, offset + 2)
    ] ?? [0, 1]
    depth += delta
    offset += width
  }
  return offset
}

/**
 * Computes the code offset immediately after one matched Rust comment or literal token.
 * Called by {@link stripRustCommentsAndLiterals}.
 */
function nextCodeCursorAfterMatch(
  text: string,
  match: RegExpExecArray,
  matchEnd: number,
): number {
  if (match[0] === '/*') return advanceNestedBlockComment(text, matchEnd)
  if (match[1] !== undefined) {
    const closer = `"${match[1]}`
    const closedAt = text.indexOf(closer, matchEnd)
    return closedAt < 0 ? text.length : closedAt + closer.length
  }
  return matchEnd
}

/**
 * Replaces Rust comments (including nested block comments), strings, raw strings and char literals with spaces in linear time.
 * Called by {@link rustModuleImportCandidates}.
 *
 * @param text - Raw Rust source text.
 * @returns Stripped Rust code safe to scan for `mod` and `use` items.
 *
 * @example
 * stripRustCommentsAndLiterals('/* mod fake; *\/ mod real;') // => '  mod real;'
 */
function stripRustCommentsAndLiterals(text: string): string {
  const parts: string[] = []
  const scanner = new RegExp(RUST_LITERAL_OR_COMMENT)
  let cursor = 0
  for (let match = scanner.exec(text); match; match = scanner.exec(text)) {
    parts.push(text.slice(cursor, match.index), ' ')
    cursor = nextCodeCursorAfterMatch(text, match, scanner.lastIndex)
    scanner.lastIndex = cursor
  }
  parts.push(text.slice(cursor))
  return parts.join('')
}

/**
 * Resolves the repository-relative folder holding child modules of a Rust source file.
 * Called by {@link childModuleBaseForScope}.
 *
 * @param sourcePath - Repository-relative POSIX path to a `.rs` file.
 * @returns The directory path where top-level `mod child;` resolves.
 *
 * @example
 * childModuleBaseOf('crates/graph/src/resolve/mod.rs') // => 'crates/graph/src/resolve'
 * childModuleBaseOf('crates/graph/src/resolve.rs') // => 'crates/graph/src/resolve'
 */
function childModuleBaseOf(sourcePath: string): string {
  const fileName = posix.basename(sourcePath)
  if (RUST_DIRECTORY_MODULE_FILES.has(fileName))
    return posix.dirname(sourcePath)
  return sourcePath.slice(0, -'.rs'.length)
}

/**
 * Resolves the folder holding child modules for a declaration nested inside zero or more inline `mod <name> { … }` blocks.
 * Called by {@link rustModuleImportCandidates}, {@link superBaseForScope} and {@link resolveLocalRustUsePath}.
 */
function childModuleBaseForScope(
  sourcePath: string,
  inlineModules: readonly string[],
): string {
  const base = childModuleBaseOf(sourcePath)
  return inlineModules.length ? posix.join(base, ...inlineModules) : base
}

/**
 * Resolves the repository-relative `src` root for `use crate::…` imports inside a Rust file.
 * Called by {@link resolveLocalRustUsePath}.
 */
function crateSrcBaseOf(sourcePath: string): string {
  const nestedSrc = sourcePath.lastIndexOf('/src/')
  if (nestedSrc >= 0) return sourcePath.slice(0, nestedSrc + '/src'.length)
  if (sourcePath.startsWith('src/')) return 'src'
  return posix.dirname(sourcePath)
}

/**
 * Steps upward from a Rust source file (accounting for enclosing inline `mod` scopes first) for one or more leading `super::` segments.
 * Called by {@link resolveLocalRustUsePath}.
 */
function superBaseForScope(
  sourcePath: string,
  inlineModules: readonly string[],
  superCount: number,
): string | undefined {
  if (superCount <= inlineModules.length) {
    const remaining = inlineModules.slice(0, inlineModules.length - superCount)
    return childModuleBaseForScope(sourcePath, remaining)
  }
  const fileSteps = superCount - inlineModules.length
  let directory = RUST_DIRECTORY_MODULE_FILES.has(posix.basename(sourcePath))
    ? posix.dirname(sourcePath)
    : sourcePath
  for (let step = 0; step < fileSteps; step++) {
    const parent = posix.dirname(directory)
    if (parent === directory || parent === '.') return undefined
    directory = parent
  }
  return directory
}

/**
 * Generates candidate `.rs` paths for a sequence of module segments relative to `baseDir`, longest module prefix first.
 * Called by {@link rustModuleImportCandidates} and {@link resolveLocalRustUsePath}.
 */
function candidateFilesUnder(
  baseDir: string,
  segments: readonly string[],
): string[] {
  const candidates: string[] = []
  for (let length = segments.length; length >= 1; length--) {
    const prefix = posix.join(baseDir, ...segments.slice(0, length))
    candidates.push(`${prefix}.rs`, `${prefix}/mod.rs`)
  }
  return candidates
}

/** Cleans one `::`-delimited Rust path fragment, stripping `r#` raw-identifier prefixes and empty parts. Called by {@link expandLocalRustUse} and {@link expandBracedUseEntry}. */
const cleanRustSegments = (fragment: string): string[] =>
  fragment
    .split('::')
    .map((part) => part.replace(/^r#/, '').trim())
    .filter(Boolean)

/**
 * Expands one item inside a braced local Rust `use` (`self`, `*`, `foo as bar`, `a::b::*`) relative to `prefix`.
 * Called by {@link expandLocalRustUse}.
 */
function expandBracedUseEntry(
  prefix: readonly string[],
  rawEntry: string,
): string[] {
  const entry = rawEntry
    .replace(new RegExp(`\\s+as\\s+${RUST_IDENT}$`), '')
    .trim()
  if (!entry || entry === 'self' || entry === '*') return [...prefix]
  const tail = cleanRustSegments(entry).filter(
    (part) => part !== '*' && part !== 'self',
  )
  return [...prefix, ...tail]
}

/**
 * Expands a local Rust `use` expression (plain, glob `*`, or single-level `{ … }`) into flat segment arrays, retaining parent prefixes for `self` and `*`.
 * Called by {@link rustModuleImportCandidates}.
 *
 * @param expression - Captured path expression after `use`.
 * @returns Segment arrays for each imported path.
 *
 * @example
 * expandLocalRustUse('crate::config::{self}') // => [['crate', 'config']]
 * expandLocalRustUse('crate::prelude::*') // => [['crate', 'prelude']]
 */
function expandLocalRustUse(expression: string): string[][] {
  const open = expression.indexOf('{')
  if (open < 0)
    return [cleanRustSegments(expression).filter((part) => part !== '*')]
  const prefix = cleanRustSegments(
    expression.slice(0, open).replace(/::\s*$/, ''),
  )
  return expression
    .slice(open + 1, expression.lastIndexOf('}'))
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => expandBracedUseEntry(prefix, entry))
}

/**
 * Maps one flattened local Rust `use` path to candidate `.rs` paths using the enclosing inline module stack.
 * Called by {@link rustModuleImportCandidates}.
 */
function resolveLocalRustUsePath(
  sourcePath: string,
  inlineModules: readonly string[],
  segments: readonly string[],
): string[] {
  const root = segments[0]
  if (root === 'crate')
    return candidateFilesUnder(crateSrcBaseOf(sourcePath), segments.slice(1))
  if (root === 'self')
    return candidateFilesUnder(
      childModuleBaseForScope(sourcePath, inlineModules),
      segments.slice(1),
    )
  let superCount = 0
  while (segments[superCount] === 'super') superCount++
  const base = superBaseForScope(sourcePath, inlineModules, superCount)
  return base ? candidateFilesUnder(base, segments.slice(superCount)) : []
}

/**
 * Builds an index of enclosing inline `mod <name> { … }` ranges `(start, end)` in stripped Rust code so `mod` and `use` items resolve relative to their enclosing inline module hierarchy.
 * Called by {@link rustModuleImportCandidates}.
 */
function inlineModuleRangesOf(
  code: string,
): { name: string; start: number; end: number }[] {
  const ranges: { name: string; start: number; end: number }[] = []
  for (const match of code.matchAll(RUST_MOD_ITEM)) {
    if (match[2] !== '{') continue
    const openAt = match.index + match[0].length - 1
    ranges.push({
      name: match[1]!,
      start: openAt,
      end: closingBraceOffsetOf(code, openAt),
    })
  }
  return ranges
}

/** Finds the matching `}` index for an opening `{` in comment-stripped Rust code. Called by {@link inlineModuleRangesOf}. */
function closingBraceOffsetOf(code: string, openAt: number): number {
  const deltas: Record<string, number> = { '{': 1, '}': -1 }
  let depth = 0
  for (let index = openAt; index < code.length; index++) {
    depth += deltas[code[index]!] ?? 0
    if (depth === 0) return index
  }
  return code.length
}

/** Lists the enclosing inline module names (outermost first) at character offset `offset`. Called by {@link rustModuleImportCandidates}. */
const inlineModulesAt = (
  ranges: readonly { name: string; start: number; end: number }[],
  offset: number,
): string[] =>
  ranges
    .filter((range) => offset > range.start && offset < range.end)
    .map((range) => range.name)

/**
 * Lists candidate repository-relative `.rs` module files referenced by `mod`, `use crate::`, `use self::` and `use super::` items in a named Rust file.
 *
 * Why it exists: `importTargetsForNamedSources` pulls local imports of a directly named file into the Wiki Q&A answer prompt; this scanner ignores comments/literals, tracks enclosing inline `mod` scopes, accepts `r#` raw identifiers, and preserves parent prefixes for `self` and `*` globs.
 * Called by `rustImportTargetsOf` in `answerDeepWikiQuestion.ts` when a directly named source ends with `.rs`.
 *
 * @param sourcePath - Repository-relative POSIX path to the named `.rs` file.
 * @param sourceText - Full source text of that `.rs` file.
 * @returns Ordered groups of candidate paths (one group per module declaration or local `use` target so the caller picks the first indexed file for each import).
 *
 * @example
 * ```ts
 * rustModuleImportCandidates('crates/graph/src/resolve/mod.rs', 'pub mod semver_range;\n')
 * // => [['crates/graph/src/resolve/semver_range.rs', 'crates/graph/src/resolve/semver_range/mod.rs']]
 * ```
 */
export function rustModuleImportCandidates(
  sourcePath: string,
  sourceText: string,
): string[][] {
  const code = stripRustCommentsAndLiterals(sourceText)
  const inlineRanges = inlineModuleRangesOf(code)
  const modGroups = [...code.matchAll(RUST_MOD_ITEM)]
    .filter((match) => match[2] === ';')
    .map((match) =>
      candidateFilesUnder(
        childModuleBaseForScope(
          sourcePath,
          inlineModulesAt(inlineRanges, match.index),
        ),
        [match[1]!],
      ),
    )
  const useGroups = [...code.matchAll(RUST_LOCAL_USE)].flatMap((match) => {
    const scope = inlineModulesAt(inlineRanges, match.index)
    return expandLocalRustUse(match[1]!).map((segments) =>
      resolveLocalRustUsePath(sourcePath, scope, segments),
    )
  })
  return [...modGroups, ...useGroups]
}
