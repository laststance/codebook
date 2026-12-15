import type { RustTestExecutionPlan } from './planRustTestExecution'

/** The Cargo flags that select one target of each kind; `bin` and `test` name the target after their flag, `lib` takes no name. */
const TARGET_FLAGS: Record<
  RustTestExecutionPlan['target']['kind'],
  (name: string) => string[]
> = {
  lib: () => ['--lib'],
  bin: (name) => ['--bin', name],
  test: (name) => ['--test', name],
}

/**
 * The profile settings, as TOML `key=value`, that keep full debug information in a package's part of the test binary: debug information on, nothing of it stripped at link time, and on macOS the object files that hold it kept where the binary points to them.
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
 * The `cargo test` arguments that select the planned test binary: the package, its one target, and full, unstripped debug information for each package that owns the test file or a stop.
 * A repository may turn debug information off for its tests (`[profile.test] debug = false`, as `fallow-rs/fallow` does) or strip it (`strip`, or on macOS `split-debuginfo = "off"`), and a binary without it binds no source breakpoint. The overrides name those packages only, so Cargo keeps every other crate it already compiled; those packages, and the workspace crates of the build that depend on them, compile again once when the settings first apply.
 * Called by {@link buildAndVerifyRustTestBinary}, which passes the same list to the build and to {@link captureRustTestEnvironment}, so both select the same, already fresh, binary.
 * @param plan - The sealed plan; its package names passed {@link CARGO_NAME_PATTERN}, so each is a bare TOML key.
 * @param platform - The system Cargo builds on (`process.platform` of the extension host).
 * @returns The arguments after `cargo test` and its own flags.
 * @example cargoTestSelectionArgs(plan, 'linux') // => ['--package', 'fallow-types', '--lib', '--config', 'profile.test.package.fallow-types.debug=true', '--config', 'profile.test.package.fallow-types.strip="none"']
 */
export function cargoTestSelectionArgs(
  plan: RustTestExecutionPlan,
  platform: NodeJS.Platform,
): string[] {
  const settings = debugInformationSettings(platform)
  return [
    '--package',
    plan.packageName,
    ...TARGET_FLAGS[plan.target.kind](plan.target.name),
    ...plan.debugInfoPackages.flatMap((packageName) =>
      settings.flatMap((setting) => [
        '--config',
        `profile.test.package.${packageName}.${setting}`,
      ]),
    ),
  ]
}
