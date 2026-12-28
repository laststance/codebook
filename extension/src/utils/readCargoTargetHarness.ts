import { realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { z } from 'zod'

import type { CargoTargetKind } from '../rustTestRuntimeTypes'

import {
  type CargoManifestFailure,
  readCargoManifest,
} from './readCargoManifest'

/** One target table of a manifest, as far as the harness question reads it. Cargo refuses a manifest whose fields have other types, so another shape means the file is not the one `cargo metadata` read. */
const manifestTargetSchema = z.object({
  name: z.string().optional(),
  path: z.string().optional(),
  harness: z.boolean().optional(),
})

/** The target tables of a manifest for the target kinds a `rust-test` plan selects: `[lib]`, `[[bin]]` and `[[test]]`. */
const manifestTargetsSchema = z.object({
  lib: manifestTargetSchema.optional(),
  bin: z.array(manifestTargetSchema).optional(),
  test: z.array(manifestTargetSchema).optional(),
})

type ManifestTarget = z.infer<typeof manifestTargetSchema>
type ManifestTargets = z.infer<typeof manifestTargetsSchema>

/** The target whose harness is asked, as the planner selected it from `cargo metadata`: its kind, its name and its canonical root file (`src_path`). */
type CargoTargetIdentity = {
  kind: CargoTargetKind
  name: string
  srcRealPath: string
}

/** What a package's manifest says about the test harness of one target. */
type CargoTargetHarness =
  | { outcome: 'libtest' }
  | { outcome: 'harness-false' }
  | { outcome: 'manifest-unreadable'; cause: CargoManifestFailure }

/**
 * Says whether one `[[bin]]` or `[[test]]` entry configures the target: by its `name` when it has one, else by its `path` resolved against the manifest's folder and compared canonically with the target's root file.
 * Called by {@link findTargetEntry}.
 * @param entry - One entry of the target kind's array.
 * @param packageFolder - The folder of the manifest.
 * @param target - The selected target.
 * @returns Whether the entry is the target's.
 * @example await entryConfigures({ path: './tests/api.rs' }, '/repo/crates/core', { kind: 'test', name: 'api', srcRealPath: '/repo/crates/core/tests/api.rs' }) // => true
 */
async function entryConfigures(
  entry: ManifestTarget,
  packageFolder: string,
  target: CargoTargetIdentity,
): Promise<boolean> {
  if (entry.name !== undefined) return entry.name === target.name
  if (entry.path === undefined) return false
  const entryRealPath = await realpath(
    resolve(packageFolder, entry.path),
  ).catch(() => undefined)
  return entryRealPath === target.srcRealPath
}

/**
 * Finds the manifest entry that configures the target: the `[lib]` table for the library, else the first `[[bin]]` or `[[test]]` entry {@link entryConfigures} matches.
 * Called by {@link readCargoTargetHarness}.
 * @param targets - The manifest's target tables.
 * @param packageFolder - The folder of the manifest.
 * @param target - The selected target.
 * @returns The entry, or `undefined` for a target Cargo discovered by itself.
 * @example await findTargetEntry({ lib: { harness: false } }, '/repo/crates/types', { kind: 'lib', name: 'pantry_types', srcRealPath }) // => { harness: false }
 */
async function findTargetEntry(
  targets: ManifestTargets,
  packageFolder: string,
  target: CargoTargetIdentity,
): Promise<ManifestTarget | undefined> {
  // A package has one library, so its one table configures it whatever the library's name.
  if (target.kind === 'lib') return targets.lib
  const entries = (target.kind === 'bin' ? targets.bin : targets.test) ?? []
  for (const entry of entries)
    if (await entryConfigures(entry, packageFolder, target)) return entry
  return undefined
}

/**
 * Answers whether a package's own `Cargo.toml` sets `harness = false` for one target, read with a TOML parser.
 *
 * Why it exists: such a target has no libtest harness, so its test binary is the target's own `main`; Cargo's build messages and the binary's `--list` cannot tell (running it runs that `main`), and `cargo metadata` has no harness field. The manifest is the only place that says it.
 * Called by {@link assertTargetRunsLibtest}: once the target is selected, before any build, after the build, and again before the built binary's `--list`.
 *
 * Covered, as Cargo's book ("Cargo Targets") defines them: the `[lib]` table for the library target; a `[[bin]]` or `[[test]]` entry whose `name` is the target's name; an entry without `name` whose `path`, resolved against the manifest's folder, is the target's root file (Cargo requires `name` for every target but `[lib]` and refuses such an entry, so this match only fails toward a refusal); a target with no entry, which Cargo discovered by itself, has Cargo's default `harness = true`. `[[bench]]` and `[[example]]` entries are not read: the planner selects no bench or example target.
 *
 * @param manifestPath - The package's `Cargo.toml` as Cargo names it; a link is followed.
 * @param target - The selected target: its kind and name as `cargo metadata` names them, and its canonical root file.
 * @returns
 * - `libtest` when no entry configures the target or its entry keeps the harness
 * - `harness-false` when its entry sets `harness = false`
 * - `manifest-unreadable` with its {@link CargoManifestFailure} when the manifest gave no answer
 * @example
 * ```ts
 * await readCargoTargetHarness('/repo/crates/core/Cargo.toml', { kind: 'test', name: 'api', srcRealPath: '/repo/crates/core/tests/api.rs' }) // => { outcome: 'harness-false' }
 * ```
 */
export async function readCargoTargetHarness(
  manifestPath: string,
  target: CargoTargetIdentity,
): Promise<CargoTargetHarness> {
  const read = await readCargoManifest(manifestPath, manifestTargetsSchema)
  if ('cause' in read)
    return { outcome: 'manifest-unreadable', cause: read.cause }
  const entry = await findTargetEntry(
    read.manifest,
    dirname(manifestPath),
    target,
  )
  return entry?.harness === false
    ? { outcome: 'harness-false' }
    : { outcome: 'libtest' }
}
