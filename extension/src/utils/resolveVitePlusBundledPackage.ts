import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { z } from 'zod'

import {
  NODE_MODULES_DIRECTORY_NAME,
  VITE_PLUS_CORE_PACKAGE_NAME,
  VITE_PLUS_PACKAGE_DIRECTORY,
  VITE_PLUS_PACKAGE_NAME,
  VITEST_PACKAGE_JSON_LIMIT_BYTES,
} from '../constants'

import { isMissingEntryError } from './isMissingEntryError'
import { readWikiRegularFile } from './readWikiRegularFile'
import { isFolderOrInside } from './resolveNextPackage'

const packageNameOnlySchema = z.object({ name: z.string() })

/** Outcome of resolving a package (`vite` or `vitest`) bundled through an in-repository `node_modules/vite-plus` entry. */
type VitePlusBundledLookup =
  | { state: 'found'; directory: string }
  | {
      state:
        | 'not-installed'
        | 'outside-repository'
        | 'broken-link'
        | 'invalid-vite-plus'
        | 'unreadable'
        | 'target-missing'
    }

/**
 * Checks whether a package manifest's `name` identifies Vite or Vite+'s core package.
 * Called by {@link resolveViteInstallation} when validating a resolved Vite manifest.
 * @param name - The `name` field read from `package.json`.
 * @returns `true` for `'vite'` or `'@voidzero-dev/vite-plus-core'`; `false` otherwise.
 * @example
 * isAcceptedVitePackageName('vite') // => true
 * isAcceptedVitePackageName('@voidzero-dev/vite-plus-core') // => true
 * isAcceptedVitePackageName('other') // => false
 */
export function isAcceptedVitePackageName(name: string | undefined): boolean {
  return name === 'vite' || name === VITE_PLUS_CORE_PACKAGE_NAME
}

/**
 * Reads a bounded `package.json` inside the canonical repository root and checks its `name` field.
 * Called by {@link verifyVitePlusDirectory} before following `vite-plus`'s bundled dependencies.
 * @param canonicalRoot - Canonical real path of the repository root.
 * @param packageDirectory - Real path of the candidate package directory.
 * @param expectedName - Expected npm package name.
 * @returns
 * - `'match'` when the manifest is a bounded regular file inside `canonicalRoot` with `name === expectedName`.
 * - `'outside-repository'` when `package.json` resolves outside `canonicalRoot`.
 * - `'invalid'` when missing, oversized, unreadable, malformed, or naming another package.
 * @example
 * await verifyPackageNameInside('/repo', '/repo/node_modules/vite-plus', 'vite-plus') // => 'match'
 */
async function verifyPackageNameInside(
  canonicalRoot: string,
  packageDirectory: string,
  expectedName: string,
): Promise<'match' | 'outside-repository' | 'invalid'> {
  const manifestPath = join(packageDirectory, 'package.json')
  const realManifest = await realpath(manifestPath).catch(() => undefined)
  if (realManifest === undefined) return 'invalid'
  if (!isFolderOrInside(canonicalRoot, realManifest))
    return 'outside-repository'
  const regular = await readWikiRegularFile(
    realManifest,
    undefined,
    VITEST_PACKAGE_JSON_LIMIT_BYTES,
  )
  if (!regular) return 'invalid'
  let decoded: unknown
  try {
    decoded = JSON.parse(regular.bytes.toString('utf8'))
  } catch {
    return 'invalid'
  }
  const parsed = packageNameOnlySchema.safeParse(decoded)
  return parsed.success && parsed.data.name === expectedName
    ? 'match'
    : 'invalid'
}

/**
 * Resolves a single candidate target directory (`vite` or `vitest`) relative to `realVitePlus`, requiring containment inside `canonicalRoot`.
 * Called by {@link resolveTargetFromVitePlus}.
 * @param canonicalRoot - Canonical real path of the repository root.
 * @param candidate - Candidate directory path to inspect.
 * @returns
 * - `{ state: 'found', directory }` when present and contained inside `canonicalRoot`.
 * - `{ state: 'missing' }` when the candidate path does not exist (`ENOENT`).
 * - `{ state: 'outside-repository' }` when a link leaves `canonicalRoot` or cannot be followed.
 * - `{ state: 'unreadable' }` on any non-ENOENT filesystem error.
 * @example
 * await inspectTargetCandidate('/repo', '/repo/node_modules/.pnpm/vite-plus@1.11.0/node_modules/vitest') // => { state: 'found', directory: '...' }
 */
async function inspectTargetCandidate(
  canonicalRoot: string,
  candidate: string,
): Promise<
  | { state: 'found'; directory: string }
  | { state: 'missing' }
  | { state: 'outside-repository' | 'broken-link' | 'unreadable' }
> {
  const listed = await lstat(candidate).then(
    () => 'present' as const,
    (error: unknown) =>
      isMissingEntryError(error)
        ? ('missing' as const)
        : ('unreadable' as const),
  )
  if (listed !== 'present') return { state: listed }
  const realTarget = await realpath(candidate).catch(() => undefined)
  if (realTarget === undefined) return { state: 'broken-link' }
  if (!isFolderOrInside(canonicalRoot, realTarget))
    return { state: 'outside-repository' }
  return { state: 'found', directory: realTarget }
}

/** Finds the enclosing `.pnpm` virtual-store folder inside `canonicalRoot`, if `realVitePlus` lives inside pnpm's store, so upward lookup never escapes `.pnpm` into unrelated top-level `node_modules`. */
function pnpmStoreBoundary(
  canonicalRoot: string,
  realVitePlus: string,
): string | undefined {
  for (let current = realVitePlus; ; current = dirname(current)) {
    if (!isFolderOrInside(canonicalRoot, current)) return undefined
    if (basename(current) === '.pnpm') return current
    if (current === canonicalRoot) return undefined
    const parent = dirname(current)
    if (parent === current) return undefined
  }
}

/** Collects candidate `node_modules/<targetPackage>` paths inside `canonicalRoot`, stopping exclusively before the enclosing `.pnpm` store boundary for pnpm installs (so `.pnpm/node_modules/<target>` hoisted from unrelated workspace packages is never read) and inclusively at `canonicalRoot` for npm/yarn installs. */
function candidateBundledPaths(
  canonicalRoot: string,
  realVitePlus: string,
  targetPackage: 'vite' | 'vitest',
): string[] {
  const pnpmBoundary = pnpmStoreBoundary(canonicalRoot, realVitePlus)
  const stopAt = pnpmBoundary ?? canonicalRoot
  const candidates: string[] = []
  const seen = new Set<string>()
  const push = (candidate: string): void => {
    if (!seen.has(candidate)) {
      seen.add(candidate)
      candidates.push(candidate)
    }
  }
  // Check nested node_modules inside vite-plus first, then sibling and ancestor node_modules up to stopAt.
  for (let current = realVitePlus; ; current = dirname(current)) {
    if (!isFolderOrInside(canonicalRoot, current)) break
    // Treat `.pnpm` as an exclusive ceiling so pnpm's shared hoist folder `.pnpm/node_modules/<target>` cannot masquerade as vite-plus's own bundled dependency.
    if (pnpmBoundary !== undefined && current === pnpmBoundary) break
    if (basename(current) === NODE_MODULES_DIRECTORY_NAME)
      push(join(current, targetPackage))
    else push(join(current, NODE_MODULES_DIRECTORY_NAME, targetPackage))
    if (current === stopAt) break
    const parent = dirname(current)
    if (parent === current) break
  }
  return candidates
}

/**
 * Resolves a bundled package (`vite` or `vitest`) from one directory's `node_modules/vite-plus` entry, staying strictly inside the canonical repository root.
 *
 * Why it exists: pnpm strict isolation places `vite-plus`'s bundled `vite` (`@voidzero-dev/vite-plus-core`) and `vitest` as sibling entries beside `vite-plus`'s real path inside `node_modules/.pnpm/vite-plus@.../node_modules/`, while npm/yarn place them under `vite-plus/node_modules/<target>` or hoisted in an ancestor `node_modules/` inside the repository. Both `vite-dev` and `node-test` call this helper so repository-containment, package identity, and unreadable-directory semantics stay identical.
 *
 * @param canonicalRoot - Canonical real path of the opened repository root.
 * @param directory - Directory whose `node_modules/vite-plus` entry is inspected.
 * @param targetPackage - Bundled dependency to resolve (`'vite'` or `'vitest'`).
 * @returns Lookup outcome naming the resolved canonical package directory or the exact refusal state.
 * @example
 * await resolveVitePlusBundledPackage('/repo', '/repo', 'vitest')
 * // => { state: 'found', directory: '/repo/node_modules/.pnpm/vitest@5.1.2/node_modules/vitest' }
 */
export async function resolveVitePlusBundledPackage(
  canonicalRoot: string,
  directory: string,
  targetPackage: 'vite' | 'vitest',
): Promise<VitePlusBundledLookup> {
  const vitePlusEntry = join(directory, VITE_PLUS_PACKAGE_DIRECTORY)
  const present = await lstat(vitePlusEntry).then(
    () => 'present' as const,
    (error: unknown) =>
      isMissingEntryError(error)
        ? ('missing' as const)
        : ('unreadable' as const),
  )
  if (present === 'missing') return { state: 'not-installed' }
  if (present === 'unreadable') return { state: 'unreadable' }

  const realVitePlus = await realpath(vitePlusEntry).catch(() => undefined)
  if (realVitePlus === undefined) return { state: 'broken-link' }
  if (!isFolderOrInside(canonicalRoot, realVitePlus))
    return { state: 'outside-repository' }

  const verified = await verifyPackageNameInside(
    canonicalRoot,
    realVitePlus,
    VITE_PLUS_PACKAGE_NAME,
  )
  if (verified === 'outside-repository') return { state: 'outside-repository' }
  if (verified === 'invalid') return { state: 'invalid-vite-plus' }

  for (const candidate of candidateBundledPaths(
    canonicalRoot,
    realVitePlus,
    targetPackage,
  )) {
    const looked = await inspectTargetCandidate(canonicalRoot, candidate)
    if (looked.state === 'missing') continue
    return looked
  }
  return { state: 'target-missing' }
}
