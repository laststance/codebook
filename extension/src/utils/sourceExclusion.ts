import { extname } from 'node:path'

import {
  REPOSITORY_EXCLUDED_DIRECTORIES,
  REPOSITORY_SOURCE_EXTENSIONS,
} from '../constants'
import { repositoryPathSchema } from '../repositorySchemas'

const excludedDirectories: ReadonlySet<string> = new Set(
  REPOSITORY_EXCLUDED_DIRECTORIES,
)
const sourceExtensions: ReadonlySet<string> = new Set(
  REPOSITORY_SOURCE_EXTENSIONS,
)
/** Top-level subdirectories Cargo creates directly inside a workspace or crate `target/` directory. */
const CARGO_TARGET_SUBDIRECTORIES: ReadonlySet<string> = new Set([
  'debug',
  'release',
  'doc',
  'package',
  'tmp',
  'criterion',
  'nextest',
  'llvm-cov',
  'tarpaulin',
  'miri',
  'wheels',
  'rls',
  'rust-analyzer',
])
/** Rust cross-compilation target triple directory directly under `target/` (for example `aarch64-apple-darwin` or `x86_64-unknown-linux-gnu`). */
const CARGO_TARGET_TRIPLE = /^[a-z0-9_]+-[a-z0-9_]+-[a-z0-9_-]+$/

/**
 * Tells whether a segment immediately under `target/` marks Cargo build output (a Cargo profile/tool subdirectory, a `flycheck*` dir, `CACHEDIR.TAG` or `<triple>/<profile>`).
 * Called by {@link isCargoTargetOutputPath}.
 *
 * @param entry - Lowercased segment directly inside `target/`.
 * @param nested - Lowercased segment directly inside `entry`, if any.
 * @returns `true` when the segment layout matches Cargo build artifacts.
 *
 * @example
 * isCargoTargetEntry('debug', 'deps') // => true
 * isCargoTargetEntry('aarch64-apple-darwin', 'release') // => true
 * isCargoTargetEntry('linux.rs', undefined) // => false
 */
function isCargoTargetEntry(
  entry: string | undefined,
  nested: string | undefined,
): boolean {
  if (!entry) return false
  if (
    entry === 'cachedir.tag' ||
    entry.startsWith('flycheck') ||
    CARGO_TARGET_SUBDIRECTORIES.has(entry)
  )
    return true
  return (
    CARGO_TARGET_TRIPLE.test(entry) &&
    nested !== undefined &&
    CARGO_TARGET_SUBDIRECTORIES.has(nested)
  )
}

/**
 * Tells whether a repository path lies inside a Cargo `target/` build output directory without excluding source folders named `target` (such as `src/target/linux.rs` or `target/linux.rs`).
 * Called by {@link sourceExclusion}.
 *
 * @param parts - Path segments split on `/`.
 * @returns `true` for Cargo build outputs like `target/debug/deps/gen.rs`, `target/aarch64-apple-darwin/release/x.rs` or `crates/cli/target/release/bindings.rs`; `false` for `src/target/linux.rs`.
 *
 * @example
 * isCargoTargetOutputPath(['target', 'debug', 'deps', 'generated.rs']) // => true
 * isCargoTargetOutputPath(['src', 'target', 'linux.rs']) // => false
 */
function isCargoTargetOutputPath(parts: readonly string[]): boolean {
  const lowered = parts.map((part) => part.toLowerCase())
  for (let index = 0; index < lowered.length - 1; index++) {
    // Source trees under `src/` can legitimately own a module directory named `target/`.
    if (lowered[index] === 'src') return false
    if (
      lowered[index] === 'target' &&
      isCargoTargetEntry(lowered[index + 1], lowered[index + 2])
    )
      return true
  }
  return false
}

/** Classifies tracked names before repository source reads; discovery exposes exclusion counts without exposing excluded filenames. @example sourceExclusion('.env') // 'hidden-path' */
export function sourceExclusion(path: string): string | undefined {
  if (!repositoryPathSchema.safeParse(path).success) return 'invalid-path'
  const parts = path.split('/'),
    name = parts.at(-1)!.toLowerCase()
  if (parts.some((part) => part.startsWith('.'))) return 'hidden-path'
  if (
    parts
      .slice(0, -1)
      .some((part) => excludedDirectories.has(part.toLowerCase())) ||
    isCargoTargetOutputPath(parts)
  )
    return 'generated-or-dependency'
  if (
    parts.some((part) =>
      /(?:^|[-_.])(credential|credentials|secret|secrets|private[-_]?key)(?:[-_.]|$)/i.test(
        part,
      ),
    ) ||
    /^(?:id_rsa|id_ed25519)(?:\.|$)/.test(name)
  )
    return 'sensitive-name'
  if (
    /(?:^|[.-])lock(?:\.|$)/.test(name) ||
    name === 'package-lock.json' ||
    name === 'npm-shrinkwrap.json'
  )
    return 'lockfile'
  if (!sourceExtensions.has(extname(name))) return 'unsupported-extension'
  return undefined
}
