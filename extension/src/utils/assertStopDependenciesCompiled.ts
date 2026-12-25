import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'

import { StudyError } from '../errors'

import { lldbRunWordsOf } from './lldbRunWords'
import type { RustStopDependency } from './rustFileOwners'

/**
 * Refuses a run with a stop in a package that Cargo did not compile for the chosen target, before the program starts.
 *
 * Why it exists: which packages a target compiles depends on its features, on the machine and on `[patch]`, and only Cargo knows all of it. Its own build messages name every package it compiled or found compiled, so no other question is asked.
 * A library that only a build script or a macro uses is compiled too and passes here; the debugger then refuses its stop, before the program starts as well.
 * Called by {@link buildAndVerifyRustTestBinary} and {@link buildAndVerifyRustBinBinary} right after the build.
 *
 * @param stopDependencies - The packages outside the workspace that hold stops.
 * @param compiledManifests - The `Cargo.toml` of every package in the build ({@link runCargoArtifactBuild}).
 * @param profile - The run's profile, which gives the error its code and words.
 * @throws `RUST_TEST_FAILED` or `RUST_BIN_FAILED` with `breakpoint-unbound`, as the debugger refuses a stop it could not place; `details.stops` names each stop and its package.
 * @example await assertStopDependenciesCompiled(plan.stopDependencies, compiledManifests, 'rust-test') // throws 'A declared stop was not placed: stop 1 (vendor/aube/crates/lock/src/lib.rs:12) stands in package "aube-lock", which …'
 */
export async function assertStopDependenciesCompiled(
  stopDependencies: readonly RustStopDependency[],
  compiledManifests: ReadonlySet<string>,
  profile: 'rust-test' | 'rust-bin',
): Promise<void> {
  if (stopDependencies.length === 0) return
  const compiledFolders = await Promise.all(
    [...compiledManifests].map((manifest) =>
      realpath(dirname(manifest)).catch(() => undefined),
    ),
  )
  const unplaced = stopDependencies
    .filter(({ root }) => !compiledFolders.includes(root))
    .flatMap(({ name, stops }) => stops.map((stop) => ({ name, stop })))
  if (unplaced.length === 0) return
  const { failureCode, subject } = lldbRunWordsOf(profile)
  const described = unplaced
    .map(
      ({ name, stop }) =>
        `stop ${stop.index} (${stop.citedPath}:${stop.line}) stands in package "${name}"`,
    )
    .join('; ')
  throw new StudyError(
    failureCode,
    `A declared stop was not placed: ${described}, which Cargo did not compile for this target with these features on this machine. The ${subject} did not run. Declare a stop in a package the target compiles; code of another Cargo workspace runs with the folder of that workspace as cargoFolder.`,
    undefined,
    undefined,
    undefined,
    {
      reason: 'breakpoint-unbound',
      // Cargo has built: build scripts and macros of the project may have run.
      sideEffects: 'partial',
      stops: unplaced.map(({ name, stop }) => ({
        index: stop.index,
        path: stop.citedPath,
        line: stop.line,
        package: name,
      })),
    },
  )
}
