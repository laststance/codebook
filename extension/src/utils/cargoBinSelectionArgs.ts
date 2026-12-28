import { cargoDebugInfoArgs } from './cargoDebugInfoArgs'
import { cargoFeatureArgs } from './cargoFeatureArgs'
import type { RustBinExecutionPlan } from './planRustBinExecution'

/**
 * Builds the `cargo build` / `cargo run` selection arguments for one planned Rust program: `--package`, `--bin` or `--example`, the declared features, and the `profile.dev` overrides that let the debugger read every package that holds the binary or a declared stop ({@link cargoDebugInfoArgs}).
 *
 * Why it exists: keeps `cargo build` and `cargo run` environment capture using the exact same Cargo target selection and profile overrides so the capture step finds the freshly compiled binary without triggering a second compile.
 * Called by {@link buildAndVerifyRustBinBinary}.
 *
 * @param plan - The sealed {@link RustBinExecutionPlan}; all package and binary names passed `CARGO_NAME_PATTERN`.
 * @param platform - The system Cargo builds on (`process.platform` of the extension host).
 * @returns The arguments after `cargo build` or `cargo run`.
 * @example
 * cargoBinSelectionArgs(plan, 'linux')
 * // => ['--package', 'pantry-cli', '--bin', 'pantry', '--config', 'profile.dev.package.pantry-cli.debug=true', '--config', 'profile.dev.package.pantry-cli.strip="none"', '--config', 'profile.dev.package.pantry-cli.opt-level=0']
 */
export function cargoBinSelectionArgs(
  plan: Pick<
    RustBinExecutionPlan,
    | 'packageName'
    | 'bin'
    | 'manifestPath'
    | 'cargoFeatures'
    | 'debugInfoPackages'
  >,
  platform: NodeJS.Platform,
): string[] {
  return [
    '--package',
    plan.packageName,
    `--${plan.bin.kind}`,
    plan.bin.name,
    ...cargoFeatureArgs(plan),
    ...cargoDebugInfoArgs('dev', plan.debugInfoPackages, platform),
  ]
}
