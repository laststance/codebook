/**
 * The profile settings, as TOML `key=value`, that let the debugger read a package's part of a binary: debug information on, nothing of it stripped at link time, no optimization, and on macOS the object files that hold it kept where the binary points to them.
 * A package override may set every profile key except `panic`, `lto` and `rpath` (the Cargo book, "Overrides"). An optimized function has lost most of its variables, and its lines run in another order; projects optimize their tests (`[profile.test] opt-level = 3`) as well as what they depend on (`[profile.dev.package."*"]`). `split-debuginfo="unpacked"` is what Cargo itself uses on macOS for a profile with debug information; a workspace's `split-debuginfo = "off"` would let rustc delete those object files there. Elsewhere the debug information sits in the binary or in files the debugger finds, so the workspace's own setting stays.
 * @param platform - The system Cargo builds on.
 * @returns The settings in the order they are passed.
 * @example debuggerSettings('darwin') // => ['debug=true', 'strip="none"', 'opt-level=0', 'split-debuginfo="unpacked"']
 */
function debuggerSettings(platform: NodeJS.Platform): string[] {
  const settings = ['debug=true', 'strip="none"', 'opt-level=0']
  return platform === 'darwin'
    ? [...settings, 'split-debuginfo="unpacked"']
    : settings
}

/**
 * The `--config` arguments that make Cargo compile each package that holds the target or a stop so that the debugger can read it; every other package stays as the project builds it.
 * Called by {@link cargoTestSelectionArgs} (`test`) and {@link cargoBinSelectionArgs} (`dev`).
 *
 * @param profile - The Cargo profile of the build.
 * @param packageNames - The packages of the plan; the names passed `CARGO_NAME_PATTERN`, so each is a bare TOML key.
 * @param platform - The system Cargo builds on.
 * @returns The arguments, package by package.
 * @example cargoDebugInfoArgs('test', ['pantry-types'], 'linux').filter((argument) => argument !== '--config') // => ['profile.test.package.pantry-types.debug=true', 'profile.test.package.pantry-types.strip="none"', 'profile.test.package.pantry-types.opt-level=0']
 */
export function cargoDebugInfoArgs(
  profile: 'test' | 'dev',
  packageNames: readonly string[],
  platform: NodeJS.Platform,
): string[] {
  const settings = debuggerSettings(platform)
  return packageNames.flatMap((packageName) =>
    settings.flatMap((setting) => [
      '--config',
      `profile.${profile}.package.${packageName}.${setting}`,
    ]),
  )
}
