import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { StudyError } from '../errors'

import { hashFileSha256 } from './hashFileSha256'
import { isInsideFolder } from './isInsideFolder'
import { repositoryPosixPath } from './repositoryPosixPath'
import type { RustRefusal } from './rustCargoShared'
import {
  type DeclaredFolder,
  isDeclaredFolderUnchanged,
  readDirectoryIdentity,
} from './verifyRustBinCwd'

/** One `Cargo.toml` as it was: the file it stands for, which a link can change, and its bytes. Both are `undefined` for one that could not be read. */
type SealedManifest = {
  path: string
  realPath: string | undefined
  sha256: string | undefined
}

/** The Cargo folder and the manifests the learner's confirmation was asked about. */
export type SealedCargoFolder = {
  /** The folder as it was declared, and the one it led to. */
  folder: DeclaredFolder
  /** The `Cargo.toml` of the folder Cargo runs in, of the Cargo workspace, of the built package, and of each package outside the workspace that holds a stop. */
  manifests: readonly SealedManifest[]
}

/** What a changed folder is refused at: before Cargo builds, or right before `cargo run` reads the manifests again. */
type SealCheckMoment = 'pre-build' | 'post-build'

/** The file a path stands for, `undefined` for a path that leads nowhere. */
function realPathOf(path: string): Promise<string | undefined> {
  return realpath(path).catch(() => undefined)
}

/** The SHA-256 of a file, `undefined` for one that cannot be read. */
function hashOf(realPath: string): Promise<string | undefined> {
  return hashFileSha256(realPath).catch(() => undefined)
}

/**
 * Reads what one manifest stands for and holds.
 * @throws The refusal `cargo-folder-invalid` for a link that leads out of the repository. A workspace whose root folder lies above the opened one is no such link.
 */
async function sealManifest(
  path: string,
  repositoryRoot: string,
  refuse: RustRefusal,
): Promise<SealedManifest> {
  const realPath = await realPathOf(path)
  const folder = await realPathOf(dirname(path))
  if (!realPath || !folder) return { path, realPath, sha256: undefined }
  const isLink = realPath !== join(folder, basename(path))
  if (isLink && !isInsideFolder(repositoryRoot, realPath))
    throw refuse(
      'cargo-folder-invalid',
      `"${repositoryPosixPath(repositoryRoot, path)}" is a link out of the opened repository, so Codebook does not build with it. Nothing was built or run.`,
      { path: repositoryPosixPath(repositoryRoot, path) },
    )
  return { path, realPath, sha256: await hashOf(realPath) }
}

/**
 * Records which folder Cargo is about to run in and what its manifests say, before the learner is asked.
 *
 * Why it exists: the learner approves one package and program that were read from these files. Were the folder replaced or its `Cargo.toml` removed while the dialog is open, Cargo would build another project, or climb to a manifest above, and build scripts run before any check of the result.
 * Called by {@link planRustBinExecution} once the package is selected.
 *
 * @param input.repositoryRoot - The canonical repository root.
 * @param input.refuse - Words the planner's refusal.
 * @param input.declaredFolder - The declared `cargoFolder`, which can be a link; `.` without one.
 * @param input.cargoRoot - The canonical folder it led to.
 * @param input.cargoWorkspaceRoot - The root of the Cargo workspace as `cargo metadata` names it: its manifest gives members their versions, dependencies and patches, and can stand above `cargoRoot`.
 * @param input.packageManifests - The `Cargo.toml` of the built package, and of each package outside the workspace that holds a stop.
 * @returns The seal {@link assertCargoFolderUnchanged} compares with.
 * @throws The refusal `cargo-folder-invalid` for a manifest that is a link out of the repository.
 * @example await sealCargoFolder({ repositoryRoot: '/repo', refuse, declaredFolder: 'vendor/aube', cargoRoot: '/repo/vendor/aube', cargoWorkspaceRoot: '/repo/vendor/aube', packageManifests: ['/repo/vendor/aube/crates/aube/Cargo.toml'] })
 */
export async function sealCargoFolder(input: {
  repositoryRoot: string
  refuse: RustRefusal
  declaredFolder: string
  cargoRoot: string
  cargoWorkspaceRoot: string
  packageManifests: readonly string[]
}): Promise<SealedCargoFolder> {
  const paths = new Set([
    join(input.cargoRoot, 'Cargo.toml'),
    join(input.cargoWorkspaceRoot, 'Cargo.toml'),
    ...input.packageManifests,
  ])
  return {
    folder: {
      declaredPath: input.declaredFolder,
      realPath: input.cargoRoot,
      identity: readDirectoryIdentity(input.cargoRoot),
    },
    manifests: await Promise.all(
      [...paths].map((path) =>
        sealManifest(path, input.repositoryRoot, input.refuse),
      ),
    ),
  }
}

/**
 * Refuses a run whose Cargo folder or manifests are no longer the ones that were approved.
 * Called by {@link buildAndVerifyRustBinBinary} right before the build, and by {@link captureRustBinEnvironment} right before `cargo run`.
 *
 * @param workspace - The canonical repository root.
 * @param seal - What {@link sealCargoFolder} recorded.
 * @param moment - Whether Cargo has built meanwhile.
 * @throws `RUST_BIN_FAILED` with `cargo-folder-changed`, naming the folder or the manifest.
 * @example await assertCargoFolderUnchanged('/repo', plan.cargoFolderSeal, 'pre-build')
 */
export async function assertCargoFolderUnchanged(
  workspace: string,
  seal: SealedCargoFolder,
  moment: SealCheckMoment,
): Promise<void> {
  const path = (await isDeclaredFolderUnchanged(workspace, seal.folder))
    ? await changedManifest(workspace, seal)
    : seal.folder.declaredPath
  if (path === undefined) return
  const isBuilt = moment === 'post-build'
  throw new StudyError(
    'RUST_BIN_FAILED',
    `"${path}" changed after the run was approved; ${isBuilt ? 'Cargo already compiled the binary, so Codebook did not start it' : 'nothing was built or started'}. Start a new run.`,
    undefined,
    undefined,
    undefined,
    {
      reason: 'cargo-folder-changed',
      path,
      sideEffects: isBuilt ? 'partial' : 'none',
    },
  )
}

/** Names the first manifest that is not the approved one, relative to the repository. */
async function changedManifest(
  workspace: string,
  { manifests }: SealedCargoFolder,
): Promise<string | undefined> {
  for (const { path, realPath, sha256 } of manifests) {
    // The place is compared first: a link that was turned is not read.
    const isSameFile =
      realPath !== undefined && (await realPathOf(path)) === realPath
    if (
      !isSameFile ||
      sha256 === undefined ||
      (await hashOf(realPath)) !== sha256
    )
      return repositoryPosixPath(workspace, path)
  }
  return undefined
}
