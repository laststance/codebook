import type { RustBinExecutionPlan } from './planRustBinExecution'

/**
 * The profile settings, as TOML `key=value`, that keep full unstripped debug information in a package's part of a `dev`-profile Rust binary.
 * Matches `cargoTestSelectionArgs` for `profile.dev`: `debug=true`, `strip="none"`, and on macOS `split-debuginfo="unpacked"` so object files holding DWARF remain where `lldb-dap` reads them.
 *
 * @param platform - The system Cargo builds on.
 * @returns The settings in the order they are passed.
 * @example devDebugInfoSettings('darwin') // => ['debug=true', 'strip="none"', 'split-debuginfo="unpacked"']
 */
function devDebugInfoSettings(platform: NodeJS.Platform): string[] {
  const settings = ['debug=true', 'strip="none"']
  return platform === 'darwin'
    ? [...settings, 'split-debuginfo="unpacked"']
    : settings
}

/**
 * Builds the `cargo build` / `cargo run` selection arguments for one planned Rust binary: `--package`, `--bin`, and full unstripped `profile.dev` debug-information overrides for every workspace package holding the binary or a declared stop.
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
  plan: Pick<RustBinExecutionPlan, 'packageName' | 'bin' | 'debugInfoPackages'>,
  platform: NodeJS.Platform,
): string[] {
  const settings = devDebugInfoSettings(platform)
  return [
    '--package',
    plan.packageName,
    '--bin',
    plan.bin.name,
    ...plan.debugInfoPackages.flatMap((packageName) =>
      settings.flatMap((setting) => [
        '--config',
        `profile.dev.package.${packageName}.${setting}`,
      ]),
    ),
  ]
}
