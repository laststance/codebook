/**
 * The profile settings, as TOML `key=value`, that keep full debug information in a package's part of a binary: debug information on, nothing of it stripped at link time, and on macOS the object files that hold it kept where the binary points to them.
 * A package override may set every profile key except `panic`, `lto` and `rpath` (the Cargo book, "Overrides"). `split-debuginfo="unpacked"` is what Cargo itself uses on macOS for a profile with debug information; a workspace's `split-debuginfo = "off"` would let rustc delete those object files there. Elsewhere the debug information sits in the binary or in files the debugger finds, so the workspace's own setting stays.
 * @param platform - The system Cargo builds on.
 * @returns The settings in the order they are passed.
 * @example debugInformationSettings('darwin') // => ['debug=true', 'strip="none"', 'split-debuginfo="unpacked"']
 */
function debugInformationSettings(platform: NodeJS.Platform): string[] {
  const settings = ['debug=true', 'strip="none"']
  return platform === 'darwin'
    ? [...settings, 'split-debuginfo="unpacked"']
    : settings
}

/**
 * The `--config` arguments that make Cargo compile each package that holds the target or a stop so that the debugger can read it.
 *
 * Why a path dependency gets `opt-level=0` too: `[profile.dev.package."*"]`, with which many projects optimize what they depend on, means every package that is no workspace member, a vendored one included, and an optimized function has lost most of its variables. A member never falls under it, so its setting stays the project's.
 * Called by {@link cargoTestSelectionArgs} (`test`) and {@link cargoBinSelectionArgs} (`dev`).
 *
 * @param profile - The Cargo profile of the build.
 * @param plan - The packages of the plan; their names passed `CARGO_NAME_PATTERN`, so each is a bare TOML key.
 * @param platform - The system Cargo builds on.
 * @returns The arguments, package by package.
 * @example cargoDebugInfoArgs('test', { debugInfoPackages: ['fallow-types'], stopDependencies: [] }, 'linux') // => ['--config', 'profile.test.package.fallow-types.debug=true', '--config', 'profile.test.package.fallow-types.strip="none"']
 */
export function cargoDebugInfoArgs(
  profile: 'test' | 'dev',
  plan: {
    debugInfoPackages: readonly string[]
    stopDependencies: ReadonlyArray<{ name: string }>
  },
  platform: NodeJS.Platform,
): string[] {
  const settings = debugInformationSettings(platform)
  return plan.debugInfoPackages.flatMap((packageName) =>
    [
      ...settings,
      ...(plan.stopDependencies.some(({ name }) => name === packageName)
        ? ['opt-level=0']
        : []),
    ].flatMap((setting) => [
      '--config',
      `profile.${profile}.package.${packageName}.${setting}`,
    ]),
  )
}
