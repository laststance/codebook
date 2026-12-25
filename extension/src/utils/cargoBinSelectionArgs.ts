import { cargoDebugInfoArgs } from './cargoDebugInfoArgs'
import { cargoFeatureArgs } from './cargoFeatureArgs'
import type { RustBinExecutionPlan } from './planRustBinExecution'

/**
 * Builds the `cargo build` / `cargo run` selection arguments for one planned Rust program: `--package`, `--bin` or `--example`, the declared features, and full unstripped `profile.dev` debug-information overrides for every workspace package holding the binary or a declared stop.
 *
 * Why it exists: keeps `cargo build` and `cargo run` environment capture using the exact same Cargo target selection and profile overrides so the capture step finds the freshly compiled binary without triggering a second compile.
 * Called by {@link buildAndVerifyRustBinBinary}.
 *
 * @param plan - The sealed {@link RustBinExecutionPlan}; all package and binary names passed `CARGO_NAME_PATTERN`.
 * @param platform - The system Cargo builds on (`process.platform` of the extension host).
 * @returns The arguments after `cargo build` or `cargo run`.
 * @example
 * cargoBinSelectionArgs(plan, 'linux')
 * // => ['--package', 'fallow-cli', '--bin', 'fallow', '--config', 'profile.dev.package.fallow-cli.debug=true', '--config', 'profile.dev.package.fallow-cli.strip="none"']
 */
export function cargoBinSelectionArgs(
  plan: Pick<
    RustBinExecutionPlan,
    | 'packageName'
    | 'bin'
    | 'manifestPath'
    | 'cargoFeatures'
    | 'debugInfoPackages'
    | 'stopDependencies'
  >,
  platform: NodeJS.Platform,
): string[] {
  return [
    '--package',
    plan.packageName,
    `--${plan.bin.kind}`,
    plan.bin.name,
    ...cargoFeatureArgs(plan),
    ...cargoDebugInfoArgs('dev', plan, platform),
  ]
}
