import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import {
  NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES,
  VITEST_CONFIG_FILE_NAMES,
  VITEST_WORKSPACE_FILE_NAMES,
} from '../constants'
import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { isAtOrInsideFolder } from './isAtOrInsideFolder'
import { isInsideFolder } from './isInsideFolder'
import { isMissingEntryError } from './isMissingEntryError'
import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireOwnedVitest, type OwnedVitest } from './requireOwnedVitest'
import { unreadableFolderRefusal } from './unreadableFolderRefusal'

/** Frozen identity of an explicit Vitest config file resolved inside the repository root and re-verified before every Vitest listing and run. */
export type ExplicitVitestConfig = {
  /** Declared repository-relative config path from the configuration. */
  declaredPath: string
  /** Canonical real path inside the repository root. */
  realPath: string
  /** Frozen file identity combining device, inode, and SHA-256 content digest. */
  identity: string
}

/** Frozen identity of an explicit Vitest `packageRoot` directory resolved inside the repository root and re-verified before every Vitest listing and run. */
export type ExplicitVitestPackageRoot = {
  /** Declared explicit `packageRoot` (`"."` or repository-relative directory). */
  declaredPath: string
  /** Canonical real directory path inside or equal to the repository root. */
  realPath: string
  /** Frozen directory identity combining device and inode (`dev:ino`). */
  identity: string
}

/** Outcome of hashing an explicit Vitest config file under the 1 MiB verification cap. */
type ExplicitConfigIdentityRead =
  | { status: 'ok'; identity: string }
  | { status: 'too-large' }
  | { status: 'unreadable' }

/** Frozen identity of one Vitest 3 workspace file (`vitest.workspace.*` or `vitest.projects.*`) discovered beside an explicit `--config` or `--project` plan. */
export type FrozenVitestWorkspaceFile = {
  /** Entry filename inside the watched directory. */
  name: string
  /** Canonical real path inside the repository root. */
  realPath: string
  /** Frozen file identity combining device, inode, and SHA-256 content digest. */
  identity: string
}

/** Target directory watched for Vitest 3 workspace files (`vitest.workspace.*`, `vitest.projects.*`). */
export type VitestWorkspaceWatchTarget = {
  /** Canonical watched directory inside the repository root. */
  directory: string
  /** Whether workspace-named directories or outside symlinks refuse startup (`true` for Vitest 3's auto-discovery directory; `false` for a distinct `packageRoot` watched only for explicit `test.workspace` file drift). */
  refuseInvalidEntries: boolean
}

/** Frozen Vitest 3 workspace file snapshot for one watched directory (`dirname(explicitConfig)` or `vitestRoot`). */
export type VitestWorkspaceDirectoryBasis = {
  /** Canonical watched directory inside the repository root. */
  directory: string
  /** Whether workspace-named folders or outside symlinks are refused in `directory`. */
  refuseInvalidEntries: boolean
  /** Workspace files present in `directory` in Vitest 3's lookup order. */
  files: FrozenVitestWorkspaceFile[]
}

/** Frozen Vitest 3 workspace state across every directory Vitest 3 may consult for `vitest.workspace.*` / `vitest.projects.*` alongside an explicit plan. */
export type VitestWorkspaceBasis = VitestWorkspaceDirectoryBasis[]

/** The entries of one directory named like a Vitest or Vite config, sorted by what node-test does with them; each list keeps Vitest's own name order. */
export type VitestConfigEntries = {
  /** Regular files, or links to regular files inside the repository: Vitest may load one of them as its config. */
  configFiles: string[]
  /** Folders and links that leave the repository or lead to a folder: a Vitest started in this directory could take one for its config, so it does not start there. */
  refusedEntries: string[]
  /** Links that cannot be resolved (a dangling link, a loop) and other kinds of entry: neither Vitest nor node-test can load them. */
  skippedEntries: string[]
}

/**
 * Sorts one entry named like a config by what it is, following a link only to judge where it leads.
 * @param root - The repository's real root.
 * @param path - The entry's path, inside a real directory of the repository.
 * @param testFile - The cited test's real path, which an unreadable folder's refusal names.
 * @returns `absent`, `config`, `refused` or `skipped`.
 * @throws The {@link unreadableFolderRefusal} when `lstat` fails with anything but a missing entry.
 * @example await classifyEntry('/repo', '/repo/packages/a/vite.config.ts', testFile) // => 'config'
 */
async function classifyEntry(
  root: string,
  path: string,
  testFile: string,
): Promise<'absent' | 'config' | 'refused' | 'skipped'> {
  const entry = await lstat(path).catch((error: unknown) => {
    if (isMissingEntryError(error)) return undefined
    throw unreadableFolderRefusal(root, path, testFile, error)
  })
  if (!entry) return 'absent'
  if (entry.isFile()) return 'config'
  if (entry.isDirectory()) return 'refused'
  if (!entry.isSymbolicLink()) return 'skipped'
  const target = await realpath(path).catch(() => undefined)
  // A link nothing can load is passed over, as Vitest's own config search passes it over.
  if (target === undefined) return 'skipped'
  if (target !== root && !isInsideFolder(root, target)) return 'refused'
  const resolved = await stat(target).catch(() => undefined)
  if (resolved?.isFile()) return 'config'
  return resolved?.isDirectory() ? 'refused' : 'skipped'
}

/**
 * Reads which entries of one directory match `names` (default {@link VITEST_CONFIG_FILE_NAMES}) and classifies each as config, refused, or skipped.
 * Called by {@link readEffectiveVitestConfigEntries}, {@link readRootClaimBasis}, and {@link readVitestWorkspaceBasis}.
 * @param root - The repository's real root.
 * @param directory - A real directory inside the root, or the root itself.
 * @param testFile - The cited test's real path, which an unreadable folder's refusal names.
 * @param names - Ordered file names to classify (defaults to {@link VITEST_CONFIG_FILE_NAMES}).
 * @returns The config files, the entries that refuse a Vitest started there, and the entries nothing can load, by name.
 * @throws The {@link unreadableFolderRefusal} of an entry whose `lstat` fails with anything but a missing entry.
 * @example
 * await readVitestConfigEntries('/repo', '/repo/packages/widgets', testFile)
 * // => { configFiles: ['vitest.config.mts'], refusedEntries: [], skippedEntries: [] }
 */
export async function readVitestConfigEntries(
  root: string,
  directory: string,
  testFile: string,
  names: readonly string[] = VITEST_CONFIG_FILE_NAMES,
): Promise<VitestConfigEntries> {
  const results = await Promise.allSettled(
    names.map((name) => classifyEntry(root, join(directory, name), testFile)),
  )
  // The first refusal in Vitest's name order, whichever read failed first, so the sentence names the same entry every time.
  const kinds = results.map((result) => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
  const named = (kind: (typeof kinds)[number]) =>
    names.filter((_name, index) => kinds[index] === kind)
  return {
    configFiles: named('config'),
    refusedEntries: named('refused'),
    skippedEntries: named('skipped'),
  }
}

/**
 * Merges two classified {@link VitestConfigEntries} snapshots while preserving name order.
 * Called by {@link readEffectiveVitestConfigEntries} and {@link readRootClaimBasis} when Vitest 3 workspace files apply.
 *
 * @param primary - Standard Vitest/Vite config entries (`VITEST_CONFIG_FILE_NAMES`).
 * @param extra - Additional Vitest 3 workspace entries (`VITEST_WORKSPACE_FILE_NAMES`).
 * @returns Combined {@link VitestConfigEntries}.
 * @example mergeVitestConfigEntries(standard, workspace)
 */
export function mergeVitestConfigEntries(
  primary: VitestConfigEntries,
  extra: VitestConfigEntries,
): VitestConfigEntries {
  return {
    configFiles: [...primary.configFiles, ...extra.configFiles],
    refusedEntries: [...primary.refusedEntries, ...extra.refusedEntries],
    skippedEntries: [...primary.skippedEntries, ...extra.skippedEntries],
  }
}

/** Reports whether a classified entry set contains any config, refused, or skipped entry. */
function hasAnyConfigEntry(entries: VitestConfigEntries): boolean {
  return (
    entries.configFiles.length > 0 ||
    entries.refusedEntries.length > 0 ||
    entries.skippedEntries.length > 0
  )
}

/**
 * Reads the config entries Vitest actually honors in `directory`: always {@link VITEST_CONFIG_FILE_NAMES}, plus {@link VITEST_WORKSPACE_FILE_NAMES} only when the owned Vitest resolving for `directory` is major 3 (Vitest 4+ ignores `vitest.workspace.*` and `vitest.projects.*`).
 * Called by {@link resolveNodeTestVitestRoot}, {@link planNodeTestExecution}, and {@link prepareNodeTestLaunch}.
 *
 * @param root - Canonical repository root.
 * @param directory - Candidate Vitest directory inside or equal to `root`.
 * @param testFile - Canonical cited test file path.
 * @param vitest - Optional already-resolved {@link OwnedVitest} for `directory`.
 * @returns Effective {@link VitestConfigEntries} for `directory`.
 * @example await readEffectiveVitestConfigEntries('/repo', '/repo', testFile)
 */
export async function readEffectiveVitestConfigEntries(
  root: string,
  directory: string,
  testFile: string,
  vitest?: OwnedVitest,
): Promise<VitestConfigEntries> {
  // One after the other, so a folder that cannot be read is refused by the same file name every time.
  const standard = await readVitestConfigEntries(root, directory, testFile)
  const workspace = await readVitestConfigEntries(
    root,
    directory,
    testFile,
    VITEST_WORKSPACE_FILE_NAMES,
  )
  if (!hasAnyConfigEntry(workspace)) return standard
  const resolved =
    vitest ??
    (await requireOwnedVitest(root, directory, testFile).catch(() => undefined))
  return resolved?.major === 3
    ? mergeVitestConfigEntries(standard, workspace)
    : standard
}

/**
 * Resolves and hashes one Vitest 3 workspace file inside `directory`, enforcing containment inside `root` and the 1 MiB verification cap.
 * Called by {@link readVitestWorkspaceDirectoryBasis}.
 */
async function readFrozenWorkspaceFile(
  root: string,
  directory: string,
  name: string,
): Promise<FrozenVitestWorkspaceFile> {
  const candidate = join(directory, name)
  const displayPath = repositoryPosixPath(root, candidate)
  const realPath = await realpath(candidate).catch(() => undefined)
  if (!realPath || !isInsideFolder(root, realPath))
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: Vitest 3 workspace file ${displayPath} does not resolve to a readable regular file inside the opened repository.`,
    )
  const identityRead = await readExplicitConfigIdentity(realPath)
  if (identityRead.status === 'too-large')
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: Vitest 3 workspace file ${displayPath} exceeds the ${NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES}-byte (1 MiB) verification limit.`,
    )
  if (identityRead.status !== 'ok')
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: Vitest 3 workspace file ${displayPath} is not a readable regular file inside the opened repository.`,
    )
  return { name, realPath, identity: identityRead.identity }
}

/**
 * Freezes Vitest 3 workspace entries (`vitest.workspace.*` / `vitest.projects.*`) in one watched directory, refusing workspace-named folders or outside symlinks when `target.refuseInvalidEntries` is `true`.
 * Called by {@link readVitestWorkspaceBasis}.
 */
async function readVitestWorkspaceDirectoryBasis(
  root: string,
  target: VitestWorkspaceWatchTarget,
  testFile: string,
): Promise<VitestWorkspaceDirectoryBasis> {
  const { directory, refuseInvalidEntries } = target
  const entries = await readVitestConfigEntries(
    root,
    directory,
    testFile,
    VITEST_WORKSPACE_FILE_NAMES,
  )
  const refusedEntry = refuseInvalidEntries
    ? entries.refusedEntries[0]
    : undefined
  if (refusedEntry !== undefined) {
    const testPath = repositoryPosixPath(root, testFile)
    const dirPath = repositoryPosixPath(root, directory)
    throw new StudyError(
      'PREREQUISITE_MISSING',
      `node-test does not start Vitest in ${dirPath} for ${testPath}: ${refusedEntry} there is a folder or a link that leaves the repository, and Vitest could load it as its workspace config. Ask the learner to remove or replace it, then start the test again.`,
    )
  }
  const files = await Promise.all(
    entries.configFiles.map((name) =>
      readFrozenWorkspaceFile(root, directory, name),
    ),
  )
  return { directory, refuseInvalidEntries, files }
}

/**
 * Captures the frozen Vitest 3 workspace file basis (`vitest.workspace.*`, `vitest.projects.*`) across every deduplicated watch target Vitest 3 may consult beside an explicit `--config` or `--project` plan.
 * Called by {@link planNodeTestExecution} (for Vitest 3 explicit plans) and {@link verifyVitestWorkspaceBasis} before every listing and spawn.
 *
 * @param root - Canonical repository root.
 * @param testFile - Canonical cited test file path.
 * @param targets - Watch targets (`dirname(explicitConfig.realPath)` with `refuseInvalidEntries: true`, plus a distinct `vitestRoot` with `refuseInvalidEntries: false` to catch explicit `test.workspace` edits without falsely refusing unrelated directories).
 * @returns Frozen {@link VitestWorkspaceBasis}.
 * @throws A `PREREQUISITE_MISSING` {@link StudyError} for a refused workspace-named directory or outside symlink when `refuseInvalidEntries` is `true`, or `INVALID_CONFIGURATION` when a workspace file is unreadable or exceeds the 1 MiB verification cap.
 * @example await readVitestWorkspaceBasis('/repo', '/repo/a.test.ts', [{ directory: '/repo', refuseInvalidEntries: true }])
 */
export async function readVitestWorkspaceBasis(
  root: string,
  testFile: string,
  targets: readonly VitestWorkspaceWatchTarget[],
): Promise<VitestWorkspaceBasis> {
  const deduped = new Map<string, VitestWorkspaceWatchTarget>()
  for (const target of targets) {
    const existing = deduped.get(target.directory)
    deduped.set(target.directory, {
      directory: target.directory,
      refuseInvalidEntries:
        (existing?.refuseInvalidEntries ?? false) ||
        target.refuseInvalidEntries,
    })
  }
  return Promise.all(
    [...deduped.values()].map((target) =>
      readVitestWorkspaceDirectoryBasis(root, target, testFile),
    ),
  )
}

/**
 * Computes a bounded content + file-system identity (`dev:ino:<sha256>`) directly from an open `O_NOFOLLOW` regular config file handle so path swaps between stat and read cannot bypass identity checks.
 * Refuses configs exceeding {@link NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES} (1 MiB) — both at stat time and when growing past the cap during read — instead of falling back to mutable size/mtime metadata.
 * Called by {@link resolveExplicitVitestConfig} and {@link readFrozenWorkspaceFile}.
 *
 * @param realPath - Canonical real path of the config file inside the repository root.
 * @returns `{ status: 'ok', identity }`, `{ status: 'too-large' }`, or `{ status: 'unreadable' }`.
 * @example await readExplicitConfigIdentity('/repo/packages/core/vitest.unit.config.ts')
 */
async function readExplicitConfigIdentity(
  realPath: string,
): Promise<ExplicitConfigIdentityRead> {
  const handle = await openWithoutFollowing(realPath).catch(() => undefined)
  if (!handle) return { status: 'unreadable' }
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isFile()) return { status: 'unreadable' }
    if (info.size > BigInt(NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES))
      return { status: 'too-large' }
    const bytes = await readUpToLimit(
      handle,
      Number(info.size),
      NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES,
    )
    if (!bytes) return { status: 'too-large' }
    return {
      status: 'ok',
      identity: `${info.dev}:${info.ino}:${sha256(bytes)}`,
    }
  } catch {
    return { status: 'unreadable' }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * Joins a declared repository-relative path onto `root` and rejects empty, absolute, or lexically outside-repository paths before any filesystem syscall.
 * Called by {@link resolveExplicitVitestConfig} and {@link resolveExplicitVitestPackageRoot}.
 *
 * @param root - Canonical repository root.
 * @param declaredPath - Declared repository-relative path.
 * @param optionName - Option name (`config` or `packageRoot`) used in refusal text.
 * @param allowRoot - Whether `root` itself is permitted (`true` for `packageRoot`, `false` for `config`).
 * @returns Lexically contained candidate path under `root`.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when `declaredPath` is empty, absolute, or escapes `root`.
 * @example resolveContainedCandidatePath('/repo', 'packages/core/vitest.unit.config.ts', 'config', false)
 */
function resolveContainedCandidatePath(
  root: string,
  declaredPath: string,
  optionName: 'config' | 'packageRoot',
  allowRoot: boolean,
): string {
  const candidate = join(root, declaredPath)
  const contained = allowRoot
    ? isAtOrInsideFolder(root, candidate)
    : isInsideFolder(root, candidate)
  if (!declaredPath || isAbsolute(declaredPath) || !contained)
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: ${optionName} ${declaredPath} resolves outside the opened repository.`,
    )
  return candidate
}

/**
 * Resolves and freezes an explicit repository-relative Vitest config file path inside `root`, refusing absolute/traversal paths before filesystem probes, as well as missing entries, dangling links, directories, non-regular files, and symlinks resolving outside `root`.
 *
 * Why it exists: explicit `--config=<path>` bypasses directory scanning, so Codebook must verify containment inside the repository and freeze both canonical realpath and file identity before the first listing and again before every Vitest invocation.
 * Called by {@link planNodeTestExecution} and {@link prepareNodeTestLaunch}.
 *
 * @param root - Canonical repository root.
 * @param declaredPath - Declared repository-relative config file path.
 * @returns Frozen {@link ExplicitVitestConfig}.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when the path is outside `root`, missing/dangling, a directory, or not a readable regular file.
 * @example await resolveExplicitVitestConfig('/repo', 'packages/core/vitest.unit.config.ts')
 */
export async function resolveExplicitVitestConfig(
  root: string,
  declaredPath: string,
): Promise<ExplicitVitestConfig> {
  const candidate = resolveContainedCandidatePath(
    root,
    declaredPath,
    'config',
    false,
  )
  const entry = await lstat(candidate).catch(() => undefined)
  if (!entry)
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: config ${declaredPath} does not exist in the opened repository.`,
    )
  if (entry.isDirectory())
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: config ${declaredPath} is a directory, not a regular file in the opened repository.`,
    )
  const realPath = await realpath(candidate).catch(() => undefined)
  if (!realPath)
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: config ${declaredPath} does not exist or cannot be resolved in the opened repository.`,
    )
  if (!isInsideFolder(root, realPath))
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: config ${declaredPath} resolves outside the opened repository.`,
    )
  const identityRead = await readExplicitConfigIdentity(realPath)
  if (identityRead.status === 'too-large')
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: config ${declaredPath} exceeds the ${NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES}-byte (1 MiB) verification limit.`,
    )
  if (identityRead.status !== 'ok')
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: config ${declaredPath} is not a readable regular file in the opened repository.`,
    )
  return { declaredPath, realPath, identity: identityRead.identity }
}

/**
 * Resolves and freezes an explicit Vitest `packageRoot` (`"."` or repository-relative directory) inside `root`, recording its canonical real path and `dev:ino` directory identity while refusing absolute/traversal paths before filesystem probes, missing entries, dangling links, files, and symlinks leaving `root`.
 * Called by {@link planNodeTestExecution} and {@link prepareNodeTestLaunch}.
 *
 * @param root - Canonical repository root.
 * @param declaredPackageRoot - Declared `packageRoot` (`"."` or relative path).
 * @returns Frozen {@link ExplicitVitestPackageRoot} with canonical path and directory identity.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} when the path is outside `root`, missing/dangling, or not a directory.
 * @example await resolveExplicitVitestPackageRoot('/repo', 'packages/core') // => { declaredPath: 'packages/core', realPath: '/repo/packages/core', identity: '16777220:12345' }
 */
export async function resolveExplicitVitestPackageRoot(
  root: string,
  declaredPackageRoot: string,
): Promise<ExplicitVitestPackageRoot> {
  let realDir: string
  if (declaredPackageRoot === '.') {
    realDir = root
  } else {
    const candidate = resolveContainedCandidatePath(
      root,
      declaredPackageRoot,
      'packageRoot',
      true,
    )
    const entry = await lstat(candidate).catch(() => undefined)
    if (!entry)
      throw new StudyError(
        'INVALID_CONFIGURATION',
        `node-test preparation refused: packageRoot ${declaredPackageRoot} does not exist in the opened repository.`,
      )
    const resolved = await realpath(candidate).catch(() => undefined)
    if (!resolved)
      throw new StudyError(
        'INVALID_CONFIGURATION',
        `node-test preparation refused: packageRoot ${declaredPackageRoot} does not exist or cannot be resolved in the opened repository.`,
      )
    if (!isAtOrInsideFolder(root, resolved))
      throw new StudyError(
        'INVALID_CONFIGURATION',
        `node-test preparation refused: packageRoot ${declaredPackageRoot} resolves outside the opened repository.`,
      )
    realDir = resolved
  }
  const info = await stat(realDir, { bigint: true }).catch(() => undefined)
  if (!info?.isDirectory())
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: packageRoot ${declaredPackageRoot} is not a directory in the opened repository.`,
    )
  return {
    declaredPath: declaredPackageRoot,
    realPath: realDir,
    identity: `${info.dev}:${info.ino}`,
  }
}
