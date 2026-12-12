/**
 * The libtest arguments that run exactly one test with its output shown as it is written and on one thread, so a debugger pause holds the whole test.
 * Called by {@link VscodeRustLldbDebugger} for the launch and by {@link captureRustTestEnvironment} for the run Cargo records, so Cargo is asked about the very command the debugger starts.
 * @param testName - The exact test path libtest lists (`module::tests::name`).
 * @returns The arguments after the test binary.
 * @example rustTestHarnessArguments('tests::adds') // => ['--exact', 'tests::adds', '--nocapture', '--test-threads=1']
 */
export function rustTestHarnessArguments(testName: string): string[] {
  return ['--exact', testName, '--nocapture', '--test-threads=1']
}
