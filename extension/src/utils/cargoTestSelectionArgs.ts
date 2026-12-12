import type { RustTestExecutionPlan } from './planRustTestExecution'

/**
 * The `cargo test` arguments that select the planned test binary: the package, its one target, and full debug information for each package that owns the test file or a stop.
 * A repository may turn debug information off for its tests (`[profile.test] debug = false`, as `fallow-rs/fallow` does), and a binary without it binds no source breakpoint. The override names those packages only, so Cargo keeps every dependency it already compiled.
 * Called by {@link buildAndVerifyRustTestBinary} for the build and by {@link captureRustTestEnvironment} for the run Cargo records, so both select the same, already fresh, binary.
 * @param plan - The sealed plan; its package names passed {@link CARGO_NAME_PATTERN}, so each is a bare TOML key.
 * @returns The arguments after `cargo test` and its own flags.
 * @example cargoTestSelectionArgs(plan) // => ['--package', 'fallow-types', '--lib', '--config', 'profile.test.package.fallow-types.debug=true']
 */
export function cargoTestSelectionArgs(plan: RustTestExecutionPlan): string[] {
  const targetArgs =
    plan.target.kind === 'lib'
      ? ['--lib']
      : plan.target.kind === 'bin'
        ? ['--bin', plan.target.name]
        : ['--test', plan.target.name]
  return [
    '--package',
    plan.packageName,
    ...targetArgs,
    ...plan.debugInfoPackages.flatMap((packageName) => [
      '--config',
      `profile.test.package.${packageName}.debug=true`,
    ]),
  ]
}
