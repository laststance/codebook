import { extname } from 'node:path'

import {
  LARAVEL_CACHED_CONFIG,
  REPOSITORY_EXCLUDED_DIRECTORIES,
  REPOSITORY_SOURCE_EXTENSIONS,
} from '../constants'
import { repositoryPathSchema } from '../repositorySchemas'

import { COMPONENT_SOURCE_EXTENSIONS } from './componentScriptLines'
import { isNamedForSecrets } from './isNamedForSecrets'
import { shellKindOfPath } from './isShellSource'

/** Optional policy switches for {@link sourceExclusion}. */
interface SourceExclusionOptions {
  /** Whether to admit single-file component extensions (`.svelte`, `.vue`, `.astro`). Defaults to `false` so runtime Next.js Pages server-bundle citation checks stay unchanged. */
  includeComponents?: boolean
  /** Whether to admit `.sh` and `.bash`, which a `bash-script` run pauses; the source catalog alone asks for them. A Bash file without an extension reads `unsupported-extension` here, since its first line decides ({@link isShellSource}). */
  includeShell?: boolean
}

const excludedDirectories: ReadonlySet<string> = new Set(
  REPOSITORY_EXCLUDED_DIRECTORIES,
)
const sourceExtensions: ReadonlySet<string> = new Set(
  REPOSITORY_SOURCE_EXTENSIONS,
)
const componentExtensions: ReadonlySet<string> = new Set(
  COMPONENT_SOURCE_EXTENSIONS,
)
/** Top-level subdirectories Cargo creates directly inside a workspace or crate `target/` directory. */
const CARGO_TARGET_SUBDIRECTORIES: ReadonlySet<string> = new Set([
  'debug',
  'release',
  'doc',
  'package',
  'tmp',
  'cargo-timings',
  'criterion',
  'nextest',
  'llvm-cov',
  'tarpaulin',
  'miri',
  'wheels',
  'rls',
  'rust-analyzer',
])
/** Rust cross-compilation target triple directory directly under `target/` (three-part triples such as `aarch64-apple-darwin` and two-part official targets such as `wasm32-wasip1`, `wasm32-wasip2`, `wasm32-wasi`, `wasm32v1-none` or `avr-none`). */
const CARGO_TARGET_TRIPLE =
  /^(?:[a-z0-9_]+-[a-z0-9_]+-[a-z0-9_-]+|(?:wasm32|wasm32v1|wasm64|avr|msp430|xtensa|bpfel|bpfeb|riscv32[a-z0-9]*|riscv64[a-z0-9]*)-[a-z0-9_]+)$/

/** Internal artifact directories Cargo writes inside every profile directory (`target/<profile>/deps/...`, `target/<triple>/<profile>/incremental/...`). */
const CARGO_PROFILE_ARTIFACT_SUBDIRS: ReadonlySet<string> = new Set([
  'deps',
  'incremental',
  'examples',
  'fingerprint',
  'native',
])

/**
 * Tells whether `profile` is a Cargo profile/tool output directory — either a built-in name (`debug`, `release`, `doc`, ...) or a custom profile containing a Cargo artifact folder (`deps`, `incremental`, ...).
 * Called by {@link isCargoTargetEntry}.
 */
function isCargoProfileDir(
  profile: string | undefined,
  child: string | undefined,
): boolean {
  if (!profile) return false
  return (
    CARGO_TARGET_SUBDIRECTORIES.has(profile) ||
    (child !== undefined && CARGO_PROFILE_ARTIFACT_SUBDIRS.has(child))
  )
}

/**
 * Tells whether the segments immediately after `target/` match Cargo build output: a built-in Cargo profile/tool dir, `flycheck*`, `CACHEDIR.TAG`, `<custom-profile>/<artifact-dir>` or `<triple>/<profile>`.
 * Called by {@link isCargoTargetOutputPath}.
 *
 * @param entry - Lowercased segment directly inside `target/`.
 * @param nested - Lowercased segment directly inside `entry`, if any.
 * @param third - Lowercased segment directly inside `nested`, if any.
 * @returns `true` when the segment layout matches Cargo build artifacts.
 *
 * @example
 * isCargoTargetEntry('debug', 'deps', undefined) // => true
 * isCargoTargetEntry('production', 'deps', undefined) // => true
 * isCargoTargetEntry('aarch64-apple-darwin', 'release', undefined) // => true
 * isCargoTargetEntry('linux.rs', undefined, undefined) // => false
 */
function isCargoTargetEntry(
  entry: string | undefined,
  nested: string | undefined,
  third: string | undefined,
): boolean {
  if (!entry) return false
  if (
    entry === 'cachedir.tag' ||
    entry.startsWith('flycheck') ||
    isCargoProfileDir(entry, nested)
  )
    return true
  return CARGO_TARGET_TRIPLE.test(entry) && isCargoProfileDir(nested, third)
}

/**
 * Tells whether a repository path lies inside a Cargo `target/` build output directory without excluding source folders named `target` directly inside `src/` (such as `src/target/linux.rs` or `crates/compiler/src/target/debug/mod.rs`).
 * Note: crates nested under a top-level `src/` folder (such as `src/native/Cargo.toml`) still have `src/native/target/debug/...` excluded because `target` is not immediately inside `src/`.
 * Called by {@link sourceExclusion}.
 *
 * @param parts - Path segments split on `/`.
 * @returns `true` for Cargo build outputs like `target/debug/deps/gen.rs`, `target/production/deps/gen.rs`, `src/native/target/debug/deps/gen.rs`, or `crates/cli/target/release/bindings.rs`; `false` for `src/target/linux.rs`.
 *
 * @example
 * isCargoTargetOutputPath(['target', 'debug', 'deps', 'generated.rs']) // => true
 * isCargoTargetOutputPath(['src', 'native', 'target', 'debug', 'deps', 'gen.rs']) // => true
 * isCargoTargetOutputPath(['src', 'target', 'linux.rs']) // => false
 */
function isCargoTargetOutputPath(parts: readonly string[]): boolean {
  const lowered = parts.map((part) => part.toLowerCase())
  for (let index = 0; index < lowered.length - 1; index++) {
    // A `target` directory directly inside `src/` (for example `src/target/linux.rs` or `src/target/debug/mod.rs`) is source code, not Cargo output.
    if (lowered[index] !== 'target' || lowered[index - 1] === 'src') continue
    if (
      isCargoTargetEntry(
        lowered[index + 1],
        lowered[index + 2],
        lowered[index + 3],
      )
    )
      return true
  }
  return false
}

/** The code whose extension no lockfile has, and whose names say in more ways than by separators that a file holds secrets ({@link isNamedForSecrets}). */
const CODE_NAMED_IN_WORDS = /\.(?:swift|php|sh|bash)$/i

/** Tells whether a lowercased file name is a lockfile's. `Lock.swift`, `Lock.php` and `gui-lock.sh` are code. Called by {@link sourceExclusion}. @example isLockfileName('pnpm-lock.yaml') // => true */
function isLockfileName(name: string): boolean {
  if (CODE_NAMED_IN_WORDS.test(name)) return false
  return (
    /(?:^|[.-])lock(?:\.|$)/.test(name) ||
    name === 'package-lock.json' ||
    name === 'npm-shrinkwrap.json'
  )
}

/** Tells whether a path is named for a secret: by its separators in every language, and in Swift, PHP and Bash also by its words (`AppSecrets.swift`) and as a file that sets an environment (`env.sh`); {@link LARAVEL_CACHED_CONFIG} by its place, since it holds the keys and passwords of the `.env` file. Called by {@link sourceExclusion}. @example isSensitivePath(['config', 'api-secrets.ts'], 'config/api-secrets.ts') // => true */
function isSensitivePath(parts: readonly string[], path: string): boolean {
  return (
    parts.some((part) =>
      /(?:^|[-_.])(credential|credentials|secret|secrets|private[-_]?key)(?:[-_.]|$)/i.test(
        part,
      ),
    ) ||
    /^(?:id_rsa|id_ed25519)(?:\.|$)/i.test(parts.at(-1) ?? '') ||
    (CODE_NAMED_IN_WORDS.test(path) && isNamedForSecrets(path)) ||
    `/${path}`.toLowerCase().endsWith(`/${LARAVEL_CACHED_CONFIG}`)
  )
}

/**
 * Classifies tracked names before repository source reads, Wiki freshness checks, or server-bundle citation checks; discovery exposes exclusion counts without exposing excluded filenames.
 *
 * All invalid-path, hidden-path, excluded-directory, Cargo `target/`, sensitive-name, and lockfile rules run unconditionally before the extension check, regardless of `options.includeComponents`.
 *
 * @param path - Project-relative path with `/` separators.
 * @param options - Optional switches; set `{ includeComponents: true }` to admit `.svelte`, `.vue`, and `.astro` component sources.
 * @returns Exclusion reason string, or `undefined` when eligible.
 *
 * @example
 * ```ts
 * sourceExclusion('.env') // => 'hidden-path'
 * sourceExclusion('src/App.svelte') // => 'unsupported-extension'
 * sourceExclusion('src/App.svelte', { includeComponents: true }) // => undefined
 * ```
 */
export function sourceExclusion(
  path: string,
  options?: SourceExclusionOptions,
): string | undefined {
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
  if (isSensitivePath(parts, path)) return 'sensitive-name'
  if (isLockfileName(name)) return 'lockfile'
  const extension = extname(name)
  if (
    !sourceExtensions.has(extension) &&
    !(options?.includeComponents && componentExtensions.has(extension)) &&
    !(options?.includeShell && shellKindOfPath(name) === 'yes')
  )
    return 'unsupported-extension'
  return undefined
}
