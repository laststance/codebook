import { posix } from 'node:path'

/** Next Rust comment, raw string (`r"…"`, `r#"…"#`, `br#"…"#`, `cr#"…"#`), double-quoted string (including `\` + newline line continuations) or character literal (distinct from lifetimes `'a`). */
const RUST_LITERAL_OR_COMMENT =
  /\/\/[^\n]*|\/\*|(?<![\w$])[bc]?r(#{0,255})"|"(?:\\[\s\S]|[^"\\])*"?|'(?:\\(?:u\{[0-9a-fA-F_]{1,6}\}|x[0-9a-fA-F]{2}|.)|[^'\\\r\n])'/gu
/** Depth delta and cursor width for two-character Rust block-comment delimiters. */
const BLOCK_COMMENT_STEPS: Readonly<
  Record<string, readonly [delta: number, width: number]>
> = {
  '/*': [1, 2],
  '*/': [-1, 2],
}
/** One Rust identifier segment, allowing an optional `r#` raw-identifier prefix. */
const RUST_IDENT = '(?:r#)?[A-Za-z_]\\w*'
/** External or inline Rust module header (`mod semver_range;`, `pub(crate) mod parser {`), ignoring raw identifier `r#mod`. */
const RUST_MOD_ITEM = new RegExp(
  `(?<!r#)\\bmod\\s+(?:r#)?([A-Za-z_]\\w*)\\s*([;{])`,
  'g',
)
/** Local Rust `use` statement rooted at `crate::`, `self::`, `super::` or a top-level brace group (`use {crate::parser::parse, std::fmt};`), ignoring raw identifier `r#use`. */
const RUST_LOCAL_USE =
  /(?<!r#)\buse\s+((?:(?:::\s*)?\{|(?:crate|self|super)\b)[^;]+);/g
/** Module files whose own folder already holds their child modules. */
const RUST_DIRECTORY_MODULE_FILES = new Set([
  'mod.rs',
  'lib.rs',
  'main.rs',
  'build.rs',
])
/** Cargo directories whose direct `.rs` children are crate roots (`tests/api.rs`, `examples/demo.rs`, `benches/perf.rs`, `src/bin/tool.rs`). */
const RUST_CRATE_ROOT_PARENT_DIRS = new Set(['tests', 'examples', 'benches'])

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
 * Replaces Rust comments (including nested block comments), strings (including line-continuation strings), raw strings and char literals with spaces in linear time.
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
 * Tells whether `sourcePath` is a Cargo crate root or directory-module file whose child `mod foo;` files live directly beside it (`lib.rs`, `main.rs`, `mod.rs`, `build.rs`, `tests/*.rs`, `examples/*.rs`, `benches/*.rs`, `src/bin/*.rs`).
 * Called by {@link childModuleBaseOf} and {@link superBaseForScope}.
 *
 * @example
 * isDirectoryModuleFile('crates/core/src/mod.rs') // => true
 * isDirectoryModuleFile('crates/core/src/parser.rs') // => false
 */
function isDirectoryModuleFile(sourcePath: string): boolean {
  const fileName = posix.basename(sourcePath)
  if (RUST_DIRECTORY_MODULE_FILES.has(fileName)) return true
  const parentDir = posix.dirname(sourcePath)
  const parentName = posix.basename(parentDir)
  return (
    RUST_CRATE_ROOT_PARENT_DIRS.has(parentName) ||
    parentDir === 'src/bin' ||
    parentDir.endsWith('/src/bin')
  )
}

/**
 * Resolves the repository-relative folder holding child modules of a Rust source file.
 * Called by {@link childModuleBaseForScope}.
 *
 * @example
 * childModuleBaseOf('crates/core/src/lib.rs') // => 'crates/core/src'
 * childModuleBaseOf('crates/core/src/parser.rs') // => 'crates/core/src/parser'
 */
function childModuleBaseOf(sourcePath: string): string {
  if (isDirectoryModuleFile(sourcePath)) return posix.dirname(sourcePath)
  return sourcePath.slice(0, -'.rs'.length)
}

/**
 * Resolves the folder holding child modules for a declaration nested inside zero or more inline `mod <name> { … }` blocks.
 * Called by {@link rustModuleImportCandidates}, {@link superBaseForScope} and {@link resolveLocalRustUsePath}.
 *
 * @example
 * childModuleBaseForScope('crates/core/src/lib.rs', ['outer']) // => 'crates/core/src/outer'
 */
function childModuleBaseForScope(
  sourcePath: string,
  inlineModules: readonly string[],
): string {
  const base = childModuleBaseOf(sourcePath)
  return inlineModules.length ? posix.join(base, ...inlineModules) : base
}

/**
 * Resolves the repository-relative crate root folder for `use crate::…` imports inside a Rust file (for `src/bin/<name>/...` that binary's folder, for `src/bin/<name>.rs` its `src/bin` directory, otherwise the crate's `src` folder).
 * Called by {@link resolveLocalRustUsePath}.
 *
 * @example
 * crateSrcBaseOf('crates/cli/src/bin/tool/main.rs') // => 'crates/cli/src/bin/tool'
 * crateSrcBaseOf('crates/cli/src/bin/tool.rs') // => 'crates/cli/src/bin'
 * crateSrcBaseOf('crates/cli/src/resolve/mod.rs') // => 'crates/cli/src'
 */
function crateSrcBaseOf(sourcePath: string): string {
  const binFolder = /^(.*\/)?src\/bin\/([^/]+)\//.exec(sourcePath)
  if (binFolder) return `${binFolder[1] ?? ''}src/bin/${binFolder[2]}`
  const parentDir = posix.dirname(sourcePath)
  if (parentDir === 'src/bin' || parentDir.endsWith('/src/bin'))
    return parentDir
  const nestedSrc = sourcePath.lastIndexOf('/src/')
  if (nestedSrc >= 0) return sourcePath.slice(0, nestedSrc + '/src'.length)
  if (sourcePath.startsWith('src/')) return 'src'
  return parentDir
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
  let directory = isDirectoryModuleFile(sourcePath)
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

/** Cleans one `::`-delimited Rust path fragment, stripping `as alias`, `r#` raw-identifier prefixes, `self`/`*` terminals and empty parts. Called by {@link expandLocalRustUseTree}. */
const cleanRustSegments = (fragment: string): string[] =>
  fragment
    .replace(new RegExp(`\\s+as\\s+${RUST_IDENT}$`), '')
    .split('::')
    .map((part) => part.trim().replace(/^r#/, ''))
    .filter((part) => Boolean(part) && part !== '*' && part !== 'self')

/** Splits a Rust `use` group on top-level commas without splitting nested `{ … }` groups. Called by {@link expandLocalRustUseTree}. */
function splitUseGroupTopLevel(body: string): string[] {
  const commaOffsets: number[] = []
  let depth = 0
  for (const token of body.matchAll(/[{}]|,/g)) {
    if (token[0] === '{') depth += 1
    else if (token[0] === '}') depth -= 1
    else if (depth === 0) commaOffsets.push(token.index)
  }
  const boundaries = [-1, ...commaOffsets, body.length]
  return boundaries
    .slice(0, -1)
    .map((from, i) => body.slice(from + 1, boundaries[i + 1]).trim())
    .filter(Boolean)
}

/**
 * Recursively expands one Rust `use` tree entry (arbitrary brace nesting, `self`, `*` globs, `r#` segments, `as` aliases) relative to `prefix`.
 * Called by {@link expandLocalRustUseTree}.
 */
function expandUseEntry(prefix: readonly string[], entry: string): string[][] {
  const open = entry.indexOf('{')
  if (open < 0 || !entry.endsWith('}'))
    return [[...prefix, ...cleanRustSegments(entry)]]
  const head = cleanRustSegments(entry.slice(0, open).replace(/::\s*$/, ''))
  return expandLocalRustUseTree([...prefix, ...head], entry.slice(open + 1, -1))
}

/**
 * Recursively expands a local Rust `use` tree (`crate::a::{self, b::{c, d::*}}`) into flat segment arrays, preserving parent prefixes for `self` and `*`.
 * Called by {@link rustModuleImportCandidates}.
 *
 * @param prefix - Accumulated path segments from enclosing groups.
 * @param body - The Rust `use` body to expand.
 * @returns Segment arrays for each imported path.
 *
 * @example
 * expandLocalRustUseTree([], 'crate::a::{self, b::{c, d::*}}')
 * // => [['crate', 'a'], ['crate', 'a', 'b', 'c'], ['crate', 'a', 'b', 'd']]
 */
function expandLocalRustUseTree(
  prefix: readonly string[],
  body: string,
): string[][] {
  return splitUseGroupTopLevel(body).flatMap((entry) =>
    expandUseEntry(prefix, entry),
  )
}

/**
 * Maps one flattened local Rust `use` path to candidate `.rs` paths using the enclosing inline module stack, ignoring non-local branches (such as `std::fmt` inside `use {crate::parser::parse, std::fmt};`).
 * Called by {@link rustModuleImportCandidates}.
 *
 * @example
 * resolveLocalRustUsePath('src/lib.rs', [], ['crate', 'parser', 'parse'])
 * // => ['src/parser/parse.rs', 'src/parser/parse/mod.rs', 'src/parser.rs', 'src/parser/mod.rs']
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
  if (root !== 'super') return []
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
 * Why it exists: `importTargetsForNamedSources` pulls local imports of a directly named file into the Wiki Q&A answer prompt; this scanner ignores comments/literals (including line-continuation strings), tracks enclosing inline `mod` scopes and Cargo crate roots, accepts `r#` raw identifiers, recursively expands nested `use` trees, and preserves parent prefixes for `self` and `*` globs.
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
    return expandLocalRustUseTree([], match[1]!).map((segments) =>
      resolveLocalRustUsePath(sourcePath, scope, segments),
    )
  })
  return [...modGroups, ...useGroups]
}
