import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { z } from 'zod'

import { CARGO_NAME_PATTERN } from '../rustTestConfigSchemas'

import { isInsideFolder } from './isInsideFolder'
import type { CheckedRustStop } from './planRustTestExecution'
import { readCargoManifest } from './readCargoManifest'
import { repositoryPosixPath } from './repositoryPosixPath'
import type { RustCommandEnd } from './runRustCommand'
import {
  type CargoCommandDependencies,
  runCargoMetadataCommand,
  type RustRefusal,
} from './rustCargoShared'

/** A package of the run's workspace, as far as its place goes. */
export type RustPackageFolder = {
  name: string
  /** The canonical folder of its `Cargo.toml`. */
  root: string
}

/** The Cargo workspace a run builds in, and how to ask Cargo about another one. */
export type RustCargoWorkspace = {
  /** The canonical repository root: no package outside it is ever read or named. */
  workspaceRoot: string
  /** The canonical folder Cargo runs in. */
  cargoRoot: string
  members: readonly RustPackageFolder[]
  cargoExecutable: string
  signal: AbortSignal
  deps: CargoCommandDependencies
  /** Words the planner's refusal. */
  refuse: RustRefusal
}

/** A package outside the run's workspace that holds declared stops. Whether the chosen target compiles it is known once Cargo has built ({@link assertStopsCompiled}). */
export type RustStopDependency = RustPackageFolder & {
  stops: CheckedRustStop[]
}

/** Who owns the declared stops, as a plan keeps it. */
type RustStopOwners = {
  /** The packages compiled with full debug information: the target's own, and each that holds a stop. */
  debugInfoPackages: string[]
  /** Those that are no workspace members, with their stops. */
  stopDependencies: RustStopDependency[]
}

const namedTableSchema = z.object({ name: z.string() }).optional()

/** The name in a manifest, whose `[package]` Cargo also reads under its old name `[project]`; a virtual one, which only names a workspace, has neither. */
const packageNameSchema = z.object({
  package: namedTableSchema,
  project: namedTableSchema,
})

/** What {@link suggestCargoFolder} reads of a `cargo metadata` answer. */
const workspaceRootSchema = z.object({ workspace_root: z.string().min(1) })

/** Finds the nearest folder above a file, up to the repository root, that holds a `Cargo.toml`. */
async function nearestCargoFolder(
  workspaceRoot: string,
  file: string,
): Promise<string | undefined> {
  let folder = dirname(file)
  while (folder === workspaceRoot || isInsideFolder(workspaceRoot, folder)) {
    // Whatever stands under that name marks a package, as for Cargo: one that cannot be read is refused by its own reason later, never passed over for the package around it.
    const isMarked = await stat(join(folder, 'Cargo.toml')).then(
      () => true,
      () => false,
    )
    if (isMarked) return folder
    folder = dirname(folder)
  }
  return undefined
}

/**
 * Decides which package of the run's workspace a file belongs to: the one whose `Cargo.toml` is the nearest above the file, and no other.
 *
 * Why never an ancestor that merely contains the file: a package can hold an independent one (`project/other` in `project`), and a test named alike in both would run in the wrong one.
 * Called by both planners for the test file and the first stop; {@link findRustStopOwners} decides every stop by the same folder.
 *
 * @param workspaceRoot - The canonical repository root.
 * @param members - The packages of the run's workspace.
 * @param file - The canonical path of the file.
 * @returns The member, or `undefined` for a file of another package, of another workspace, or of none.
 * @example (await ownerOfRustFile('/repo', members, '/repo/crates/types/src/lib.rs'))?.name // => 'pantry-types'
 */
export async function ownerOfRustFile<Package extends RustPackageFolder>(
  workspaceRoot: string,
  members: readonly Package[],
  file: string,
): Promise<Package | undefined> {
  const nearest = await nearestCargoFolder(workspaceRoot, file)
  return members.find(({ root }) => root === nearest)
}

/** Finds the deepest member whose folder holds a file of another package: its code can take that file in (`#[path]`, `include!`), and Cargo then compiles the file as the member's. */
function memberAround(
  members: readonly RustPackageFolder[],
  file: string,
): RustPackageFolder | undefined {
  return members
    .filter(({ root }) => isInsideFolder(root, file))
    .toSorted((first, second) => second.root.length - first.root.length)[0]
}

/** Reads the name of the package in a folder from its manifest; `undefined` for a manifest that names none, cannot be read, or is a link out of the repository. */
async function readPackageName(
  workspaceRoot: string,
  folder: string,
): Promise<string | undefined> {
  const manifestPath = await realpath(join(folder, 'Cargo.toml')).catch(
    () => undefined,
  )
  if (!manifestPath || !isInsideFolder(workspaceRoot, manifestPath))
    return undefined
  const read = await readCargoManifest(manifestPath, packageNameSchema)
  if ('cause' in read) return undefined
  const name = (read.manifest.package ?? read.manifest.project)?.name
  return name && CARGO_NAME_PATTERN.test(name) ? name : undefined
}

/** Reads the workspace root out of the answer of a `cargo metadata` that succeeded. */
function parseWorkspaceRoot(
  end: RustCommandEnd,
  stdoutLines: readonly string[],
): string | undefined {
  if (end.ending !== 'exited' || end.exit?.code !== 0) return undefined
  try {
    return workspaceRootSchema.parse(JSON.parse(stdoutLines.join('\n')))
      .workspace_root
  } catch {
    return undefined
  }
}

/**
 * Names the `cargoFolder` that would reach a file no package of the run's workspace holds.
 * Called for the refusal of a test file, a package or a program outside the workspace, so the chat learns what to declare instead. It runs `cargo metadata --no-deps`, which executes nothing of the project.
 *
 * @param workspace - The run's workspace.
 * @param file - The canonical path of the file.
 * @returns The folder of the file's own Cargo workspace relative to the repository root (`.` for the root), or `undefined` when no package holds the file.
 * @throws The refusal `metadata-failed` with `cleanupConfirmed: false` while a process of that command may still run.
 * @example await suggestCargoFolder(workspace, '/repo/vendor/clay/crates/clay-util/src/lib.rs') // => 'vendor/clay'
 */
export async function suggestCargoFolder(
  workspace: RustCargoWorkspace,
  file: string,
): Promise<string | undefined> {
  const { workspaceRoot, cargoRoot, signal } = workspace
  const nearest = await nearestCargoFolder(workspaceRoot, file)
  if (!nearest || !(await readPackageName(workspaceRoot, nearest)))
    return undefined
  const { end, stdoutLines } = await runCargoMetadataCommand(
    cargoRoot,
    workspace.cargoExecutable,
    signal,
    workspace.deps,
    join(nearest, 'Cargo.toml'),
  )
  signal.throwIfAborted()
  if (!end.treeEnded)
    throw workspace.refuse(
      'metadata-failed',
      '`cargo metadata` ended, but a process it started may still run, so nothing was built or run. End it, then start the run again.',
      { cleanupConfirmed: false },
    )
  const found = parseWorkspaceRoot(end, stdoutLines)
  const folder = found && (await realpath(found).catch(() => undefined))
  if (!folder || folder === cargoRoot) return undefined
  return folder === workspaceRoot || isInsideFolder(workspaceRoot, folder)
    ? repositoryPosixPath(workspaceRoot, folder)
    : undefined
}

/** Words what to declare instead, after a refusal's own sentence. @example cargoFolderAdvice('vendor/clay') // => ' It belongs to the Cargo workspace in "vendor/clay": declare cargoFolder "vendor/clay" for a run of that workspace.' */
export function cargoFolderAdvice(cargoFolder: string | undefined): string {
  if (cargoFolder === undefined) return ''
  return cargoFolder === '.'
    ? ' It belongs to the Cargo workspace at the repository root: leave cargoFolder out for a run of that workspace.'
    : ` It belongs to the Cargo workspace in "${cargoFolder}": declare cargoFolder "${cargoFolder}" for a run of that workspace.`
}

/**
 * Finds the package that holds each declared stop: a workspace member, or another package inside the repository, named by the nearest `Cargo.toml`.
 *
 * Why it exists: a run can bind a line of a dependency only when its debug information is asked for by name. It reads manifests and runs nothing, because a `rust-bin` plan is made before the learner agrees; whether the target really compiles such a package is read from the build itself ({@link assertStopsCompiled}).
 * Called by {@link planRustTestExecution} and {@link planRustBinExecution} once the target is selected.
 *
 * @param workspace - The run's workspace.
 * @param builtPackage - The name of the package whose target is built.
 * @param stops - The checked stops.
 * @returns The packages that need debug information, the built package first, with the member around a package of its own, and those outside the workspace.
 * @throws The refusal `outside-package` for a stop in no package.
 * @example (await findRustStopOwners(workspace, 'kiln-cli', stops)).stopDependencies[0]?.name // => 'clay-lockfile'
 */
export async function findRustStopOwners(
  {
    workspaceRoot,
    members,
    refuse,
  }: Pick<RustCargoWorkspace, 'workspaceRoot' | 'members' | 'refuse'>,
  builtPackage: string,
  stops: readonly CheckedRustStop[],
): Promise<RustStopOwners> {
  const debugInfoPackages = new Set([builtPackage])
  const dependencies = new Map<string, RustStopDependency>()
  for (const stop of stops) {
    const root = await nearestCargoFolder(workspaceRoot, stop.realPath)
    const member = members.find((candidate) => candidate.root === root)
    const name =
      member?.name ?? (root && (await readPackageName(workspaceRoot, root)))
    if (!root || !name)
      throw refuse(
        'outside-package',
        `Stop ${stop.index} source "${stop.declaredPath}" does not belong to any Cargo package of the opened repository${root ? `: the nearest manifest, "${repositoryPosixPath(workspaceRoot, join(root, 'Cargo.toml'))}", names no package that Codebook can read` : ''}.`,
        { path: stop.declaredPath },
      )
    debugInfoPackages.add(name)
    if (member) continue
    const around = memberAround(members, stop.realPath)
    if (around) debugInfoPackages.add(around.name)
    const dependency = dependencies.get(root) ?? { name, root, stops: [] }
    dependency.stops.push(stop)
    dependencies.set(root, dependency)
  }
  return {
    debugInfoPackages: [...debugInfoPackages],
    stopDependencies: [...dependencies.values()],
  }
}
