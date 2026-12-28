import type { SwiftTestResult } from '../swiftTestRuntimeTypes'

/** What a run of one Swift test saw of it until the program ended. */
type SeenSwiftTest = {
  /** Whether a package's own runner ran the test, and not a program of a declared `swiftc` command. */
  isOfPackage: boolean
  /** Whether that runner said that the test started. */
  hasRunnerStartedIt: boolean
  /** Whether the run paused at one of its stops. */
  hasPaused: boolean
  /** The function that holds the test's body, once the debugger entered it. */
  testFunction?: string
  exitCode: number | null
  testLines: string[]
}

/**
 * Says how a Swift test ended, and above all whether the program came to it.
 *
 * Why it exists: a run whose test never started has to say so instead of passing for one that ran past its stops. A package's runner runs the declared test alone, so its word or any pause counts; in a program of the project's own only the test's first statement does.
 * Called by {@link OwnedSwiftTestRun} when the program ended by itself.
 *
 * @param seen - What the run saw.
 * @returns The result that the learner, the chat and the history get.
 * @example
 * swiftTestResultOf({ isOfPackage: true, hasRunnerStartedIt: false, hasPaused: true, exitCode: 0, testLines: [] }) // => { testReached: true, exitCode: 0, testLines: [] }
 */
export function swiftTestResultOf({
  isOfPackage,
  hasRunnerStartedIt,
  hasPaused,
  testFunction,
  exitCode,
  testLines,
}: SeenSwiftTest): SwiftTestResult {
  return {
    testReached: isOfPackage
      ? hasRunnerStartedIt || hasPaused
      : testFunction !== undefined,
    ...(testFunction ? { testFunction } : {}),
    exitCode,
    testLines,
  }
}
