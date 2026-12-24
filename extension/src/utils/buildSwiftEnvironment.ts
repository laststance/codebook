import { INHERITED_VARIABLES } from './buildNodeTestEnvironment'

/** The developer-tool settings of the learner's shell that decide which Xcode or Command Line Tools answer; arbitrary editor variables stay out. */
const SWIFT_TOOLCHAIN_VARIABLES = ['DEVELOPER_DIR', 'SDKROOT'] as const

/**
 * Builds the restricted environment of every program a `swift-test` run starts: the tool probes, the project's command, `swiftc` and `lldb-dap`.
 * Why it exists: the editor's environment can hold tokens the project's command must not see, as for a `rust-test` or `node-script` run.
 * Called by {@link probeSwiftToolchain}, {@link compileSwiftCommandRecorder}, {@link recordSwiftCommand} and {@link OwnedSwiftTestRun}.
 * @param inherited - The editor host's environment.
 * @returns Only the allowlisted variables that `inherited` sets.
 * @example buildSwiftEnvironment({ PATH: '/usr/bin', GITHUB_TOKEN: 'x' }) // => { PATH: '/usr/bin' }
 */
export function buildSwiftEnvironment(
  inherited: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const environment: Record<string, string> = {}
  for (const name of [...INHERITED_VARIABLES, ...SWIFT_TOOLCHAIN_VARIABLES]) {
    const value = inherited[name]
    if (value) environment[name] = value
  }
  return environment
}
