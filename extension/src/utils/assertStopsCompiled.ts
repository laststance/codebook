import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'

import { StudyError } from '../errors'

import { isInsideFolder } from './isInsideFolder'
import { lldbRunWordsOf } from './lldbRunWords'
import type { CheckedRustStop } from './planRustTestExecution'
import { repositoryPosixPath } from './repositoryPosixPath'
import type { RustStopDependency } from './rustFileOwners'

/** The stops of a plan, as far as the question goes who compiled them. */
type PlannedStops = {
  /** The canonical repository root. */
  workspace: string
  stops: readonly CheckedRustStop[]
  stopDependencies: readonly RustStopDependency[]
}

/** The folder of a package in the build: as Cargo names it, which is how the compiled code names it too, and the one it leads to. */
type CompiledFolder = { named: string; real: string }

/** Why one stop can never be reached: the sentence part after its place, and what the details say. */
type UnplacedStop = {
  stop: CheckedRustStop
  why: string
  details: { package?: string; reachedAs?: string }
}

/** Reads the folder of each package in the build; one that is gone meanwhile holds no stop. */
async function compiledFoldersOf(
  compiledManifests: ReadonlySet<string>,
): Promise<CompiledFolder[]> {
  const folders = await Promise.all(
    [...compiledManifests].map(async (manifest) => {
      const named = dirname(manifest)
      const real = await realpath(named).catch(() => undefined)
      return real === undefined ? [] : [{ named, real }]
    }),
  )
  return folders.flat()
}

/** Finds the stops in a package of their own that no package in the build can hold. A package whose folder lies around theirs can: it may take the file in (`#[path]`), so the debugger decides. */
function uncompiledStops(
  { stopDependencies }: PlannedStops,
  folders: readonly CompiledFolder[],
): UnplacedStop[] {
  return stopDependencies.flatMap(({ name, stops }) =>
    stops
      .filter(
        ({ realPath }) =>
          !folders.some(({ real }) => isInsideFolder(real, realPath)),
      )
      .map((stop) => ({
        stop,
        why: `stands in package "${name}", which Cargo did not compile for this target with these features on this machine`,
        details: { package: name },
      })),
  )
}

/** Finds the stops in a package that Cargo reaches by another path than its folder's own, through a link: the compiled code holds that other path, and the debugger places a stop by the file's own. */
function linkedStops(
  { workspace, stops }: PlannedStops,
  folders: readonly CompiledFolder[],
): UnplacedStop[] {
  return stops.flatMap((stop) => {
    const around = folders
      .filter(({ real }) => isInsideFolder(real, stop.realPath))
      .toSorted((first, second) => second.real.length - first.real.length)
    const [nearest] = around
    const isReachedByItsOwnPath = around.some(
      ({ named, real }) => real === nearest?.real && named === real,
    )
    if (!nearest || isReachedByItsOwnPath) return []
    const reachedAs = repositoryPosixPath(workspace, nearest.named)
    return [
      {
        stop,
        why: `stands in a package that Cargo reaches as "${reachedAs}", another path to its folder, so the debugger finds no code of this file`,
        details: { reachedAs },
      },
    ]
  })
}

/**
 * Refuses a run with a stop the debugger can never place, right after the build and before the program starts: in a package that Cargo did not compile for the chosen target, or in one that Cargo reaches through a link.
 *
 * Why it exists: which packages a target compiles depends on its features, on the machine and on `[patch]`, and only Cargo knows all of it. Its own build messages name every package it compiled or found compiled, and the path it reached each by, so no other question is asked.
 * A library that only a build script or a macro uses is compiled too and passes here; the debugger then refuses its stop, before the program starts as well.
 * Called by {@link buildAndVerifyRustTestBinary} and {@link buildAndVerifyRustBinBinary} right after the build.
 *
 * @param plan - The plan's stops, and which of them stand in packages outside the workspace.
 * @param compiledManifests - The `Cargo.toml` of every package in the build ({@link runCargoArtifactBuild}).
 * @param profile - The run's profile, which gives the error its code and words.
 * @throws `RUST_TEST_FAILED` or `RUST_BIN_FAILED` with `breakpoint-unbound`, as the debugger refuses a stop it could not place; `details.stops` names each stop, and its package or the path Cargo reached it by.
 * @example await assertStopsCompiled(plan, compiledManifests, 'rust-test') // throws 'A declared stop was not placed: stop 1 (vendor/aube/crates/lock/src/lib.rs:12) stands in package "aube-lock", which …'
 */
export async function assertStopsCompiled(
  plan: PlannedStops,
  compiledManifests: ReadonlySet<string>,
  profile: 'rust-test' | 'rust-bin',
): Promise<void> {
  const folders = await compiledFoldersOf(compiledManifests)
  const unplaced = [
    ...uncompiledStops(plan, folders),
    ...linkedStops(plan, folders),
  ]
  if (unplaced.length === 0) return
  const { failureCode, subject } = lldbRunWordsOf(profile)
  const described = unplaced
    .map(
      ({ stop, why }) =>
        `stop ${stop.index} (${stop.citedPath}:${stop.line}) ${why}`,
    )
    .join('; ')
  throw new StudyError(
    failureCode,
    `A declared stop was not placed: ${described}. The ${subject} did not run. Declare a stop in a package the target compiles; code of another Cargo workspace runs with the folder of that workspace as cargoFolder.`,
    undefined,
    undefined,
    undefined,
    {
      reason: 'breakpoint-unbound',
      // Cargo has built: build scripts and macros of the project may have run.
      sideEffects: 'partial',
      stops: unplaced.map(({ stop, details }) => ({
        index: stop.index,
        path: stop.citedPath,
        line: stop.line,
        ...details,
      })),
    },
  )
}
