import { posix } from 'node:path'

/** A Rust external module declaration (`mod semver_range;`, `pub(crate) mod detail;`). */
const RUST_MOD_DECLARATION =
  /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(?:r#)?([A-Za-z_]\w*)\s*;/gm
/** A local Rust `use` statement rooted at `crate::`, `self::` or one or more `super::` segments. */
const RUST_LOCAL_USE =
  /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?use\s+((?:crate|self|super)(?:::[A-Za-z_]\w*)*(?:::\{[^;{}]{1,500}\})?)\s*(?:as\s+[A-Za-z_]\w*)?\s*;/gm
/** Module files whose own folder already holds their child modules. */
const RUST_DIRECTORY_MODULE_FILES = new Set(['mod.rs', 'lib.rs', 'main.rs'])

/**
 * Resolves the repository-relative folder holding child modules of a Rust source file.
 * Called by {@link rustModuleImportCandidates}.
 *
 * @param sourcePath - Repository-relative POSIX path to a `.rs` file.
 * @returns The directory path where `mod child;` resolves first.
 *
 * @example
 * ```ts
 * childModuleBaseOf('crates/graph/src/resolve/mod.rs') // => 'crates/graph/src/resolve'
 * childModuleBaseOf('crates/graph/src/resolve.rs') // => 'crates/graph/src/resolve'
 * ```
 */
function childModuleBaseOf(sourcePath: string): string {
  const fileName = posix.basename(sourcePath)
  if (RUST_DIRECTORY_MODULE_FILES.has(fileName))
    return posix.dirname(sourcePath)
  return sourcePath.slice(0, -'.rs'.length)
}

/**
 * Resolves the repository-relative `src` root for `use crate::…` imports inside a Rust file.
 * Called by {@link rustModuleImportCandidates}.
 *
 * @param sourcePath - Repository-relative POSIX path to a `.rs` file.
 * @returns The crate's `src` folder, or the file's directory when no `src/` segment exists.
 *
 * @example
 * ```ts
 * crateSrcBaseOf('crates/graph/src/resolve/mod.rs') // => 'crates/graph/src'
 * crateSrcBaseOf('src/lib.rs') // => 'src'
 * ```
 */
function crateSrcBaseOf(sourcePath: string): string {
  const nestedSrc = sourcePath.lastIndexOf('/src/')
  if (nestedSrc >= 0) return sourcePath.slice(0, nestedSrc + '/src'.length)
  if (sourcePath.startsWith('src/')) return 'src'
  return posix.dirname(sourcePath)
}

/**
 * Steps upward from a Rust source file for one or more leading `super::` path segments.
 * Called by {@link resolveLocalRustUsePath}.
 *
 * @param sourcePath - Repository-relative POSIX path to a `.rs` file.
 * @param superCount - Number of leading `super` segments (at least 1).
 * @returns The resolved parent directory, or `undefined` if stepping climbs outside the repository.
 *
 * @example
 * ```ts
 * superBaseOf('crates/graph/src/resolve/mod.rs', 1) // => 'crates/graph/src'
 * superBaseOf('crates/graph/src/resolve/semver_range.rs', 1) // => 'crates/graph/src/resolve'
 * ```
 */
function superBaseOf(
  sourcePath: string,
  superCount: number,
): string | undefined {
  let directory = RUST_DIRECTORY_MODULE_FILES.has(posix.basename(sourcePath))
    ? posix.dirname(sourcePath)
    : sourcePath
  for (let step = 0; step < superCount; step++) {
    const parent = posix.dirname(directory)
    if (parent === directory || parent === '.') return undefined
    directory = parent
  }
  return directory
}

/**
 * Generates candidate `.rs` paths for a sequence of module segments relative to `baseDir`, longest module prefix first.
 * Called by {@link rustModuleImportCandidates} and {@link resolveLocalRustUsePath}.
 *
 * @param baseDir - Repository-relative base folder.
 * @param segments - Rust path segments (`['config', 'WorkspaceConfig']`).
 * @returns Ordered candidate `.rs` paths (`<base>/config/WorkspaceConfig.rs`, …, `<base>/config.rs`, `<base>/config/mod.rs`).
 *
 * @example
 * ```ts
 * candidateFilesUnder('crates/graph/src', ['config', 'WorkspaceConfig'])
 * // => ['crates/graph/src/config/WorkspaceConfig.rs', 'crates/graph/src/config/WorkspaceConfig/mod.rs', 'crates/graph/src/config.rs', 'crates/graph/src/config/mod.rs']
 * ```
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

/**
 * Expands a single-level braced local `use` path (`crate::a::{b, c::d}`) into flat segment arrays.
 * Called by {@link rustModuleImportCandidates}.
 *
 * @param expression - The captured path expression after `use`.
 * @returns Segment arrays for each imported path.
 *
 * @example
 * ```ts
 * expandLocalRustUse('crate::resolve::{a, b as c}') // => [['crate', 'resolve', 'a'], ['crate', 'resolve', 'b']]
 * ```
 */
function expandLocalRustUse(expression: string): string[][] {
  const open = expression.indexOf('{')
  if (open < 0)
    return [
      expression.split('::').map((part) => part.replace(/^r#/, '').trim()),
    ]
  const prefix = expression
    .slice(0, open)
    .replace(/::\s*$/, '')
    .split('::')
    .map((part) => part.replace(/^r#/, '').trim())
    .filter(Boolean)
  return expression
    .slice(open + 1, expression.lastIndexOf('}'))
    .split(',')
    .map((entry) => entry.replace(/\s+as\s+[A-Za-z_]\w*$/, '').trim())
    .filter((entry) => Boolean(entry) && entry !== 'self' && entry !== '*')
    .map((entry) => [
      ...prefix,
      ...entry.split('::').map((part) => part.replace(/^r#/, '').trim()),
    ])
}

/**
 * Maps one flattened local Rust `use` path (`['crate', 'config', 'WorkspaceConfig']`, `['super', 'graph', 'ModuleGraph']`) to candidate `.rs` paths.
 * Called by {@link rustModuleImportCandidates}.
 *
 * @param sourcePath - Repository-relative POSIX path to the importing `.rs` file.
 * @param segments - Expanded segments starting with `crate`, `self` or `super`.
 * @returns Candidate `.rs` paths in priority order.
 *
 * @example
 * ```ts
 * resolveLocalRustUsePath('crates/graph/src/resolve/mod.rs', ['super', 'graph', 'ModuleGraph'])
 * // => ['crates/graph/src/graph/ModuleGraph.rs', 'crates/graph/src/graph/ModuleGraph/mod.rs', 'crates/graph/src/graph.rs', 'crates/graph/src/graph/mod.rs']
 * ```
 */
function resolveLocalRustUsePath(
  sourcePath: string,
  segments: readonly string[],
): string[] {
  const root = segments[0]
  if (root === 'crate')
    return candidateFilesUnder(crateSrcBaseOf(sourcePath), segments.slice(1))
  if (root === 'self')
    return candidateFilesUnder(childModuleBaseOf(sourcePath), segments.slice(1))
  let superCount = 0
  while (segments[superCount] === 'super') superCount++
  const base = superBaseOf(sourcePath, superCount)
  return base ? candidateFilesUnder(base, segments.slice(superCount)) : []
}

/**
 * Lists candidate repository-relative `.rs` module files referenced by `mod`, `use crate::`, `use self::` and `use super::` items in a named Rust file.
 *
 * Why it exists: `importTargetsForNamedSources` pulls local imports of a directly named file into the Wiki Q&A answer prompt; before Cycle 0178 it parsed only JS/TS `from '...'` imports and missed Rust module dependencies.
 * Called by `importTargetsForNamedSources` in `answerDeepWikiQuestion.ts` when a directly named source ends with `.rs`.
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
  const childBase = childModuleBaseOf(sourcePath)
  const modGroups = [...sourceText.matchAll(RUST_MOD_DECLARATION)].map(
    (match) => candidateFilesUnder(childBase, [match[1]!]),
  )
  const useGroups = [...sourceText.matchAll(RUST_LOCAL_USE)].flatMap((match) =>
    expandLocalRustUse(match[1]!).map((segments) =>
      resolveLocalRustUsePath(sourcePath, segments),
    ),
  )
  return [...modGroups, ...useGroups]
}
