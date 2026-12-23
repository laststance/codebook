import {
  access,
  constants as fsConstants,
  readFile,
  realpath,
} from 'node:fs/promises'

import { SWIFT_TEST_NAME_SEARCH_LINES } from '../constants'
import { StudyError } from '../errors'
import type { SwiftTestConfiguration } from '../swiftTestConfigSchemas'

import {
  assertOneStopPerLine,
  checkDeclaredSourceFile,
} from './checkDeclaredSourceFile'
import type { CheckedRustStop } from './planRustTestExecution'
import { resolveRustDeclaredStops } from './rustCargoShared'

/** A checked `swift-test` declaration: files that exist in the repository with the declared bytes. */
export type SwiftTestPlan = {
  workspace: string
  /** The project's command. */
  command: { declaredPath: string; realPath: string; hash: string }
  /** The test's own place: the first statement of its body. */
  test: {
    name: string
    declaredPath: string
    realPath: string
    hash: string
    line: number
  }
  stops: CheckedRustStop[]
}

/** Builds a `SWIFT_TEST_SOURCE_REFUSED`; the learner was not asked and nothing ran. */
function sourceRefusal(
  reason: 'command-file' | 'test-file' | 'test-name' | 'stop-file',
  message: string,
  details: Record<string, unknown>,
): StudyError {
  return new StudyError(
    'SWIFT_TEST_SOURCE_REFUSED',
    message,
    undefined,
    undefined,
    undefined,
    { reason, sideEffects: 'none', ...details },
  )
}

/**
 * Checks that the declared name stands where the test is: on `testLine` or at most {@link SWIFT_TEST_NAME_SEARCH_LINES} lines above it. A name taken from another test would label this run's stops falsely.
 * Called by {@link planSwiftTestExecution}.
 * @param text - The test file's text.
 * @param configuration - The declared test.
 * @throws `SWIFT_TEST_SOURCE_REFUSED` with `test-name` for a line past the file's end or a name that is not there.
 * @example assertNamedTest('run("P7") {\n  let price = 1', { testName: 'P7', testLine: 2, testFile: 'T.swift' }) // returns
 */
function assertNamedTest(
  text: string,
  {
    testName,
    testLine,
    testFile,
  }: Pick<SwiftTestConfiguration, 'testName' | 'testLine' | 'testFile'>,
): void {
  const lines = text.split(/\r?\n/)
  const above = lines.slice(
    Math.max(0, testLine - 1 - SWIFT_TEST_NAME_SEARCH_LINES),
    testLine,
  )
  if (testLine <= lines.length && above.some((line) => line.includes(testName)))
    return
  throw sourceRefusal(
    'test-name',
    `"${testName}" stands neither on line ${testLine} of "${testFile}" nor in the ${SWIFT_TEST_NAME_SEARCH_LINES} lines above it, so that line is not in the test you name. Nothing was built or run.`,
    { path: testFile, line: testLine },
  )
}

/**
 * Checks a `swift-test` declaration against the repository before the learner is asked: the command is an executable file, the test and every stop are cited bytes, and the test's name stands at the test.
 *
 * Why it exists: everything the chat can have wrong is refused here, before a dialog opens or a script of the project starts.
 * Called by {@link OwnedSwiftTestRun}.
 *
 * @param workspace - The opened repository's root.
 * @param configuration - The parsed declaration.
 * @param signal - Ends the checks when the run is stopped.
 * @returns The checked plan.
 * @throws `SWIFT_TEST_SOURCE_REFUSED` or `SOURCE_CHANGED`.
 * @example const plan = await planSwiftTestExecution('/repo', configuration, signal)
 */
export async function planSwiftTestExecution(
  workspace: string,
  configuration: SwiftTestConfiguration,
  signal: AbortSignal,
): Promise<SwiftTestPlan> {
  signal.throwIfAborted()
  const root = await realpath(workspace)
  const command = await checkDeclaredSourceFile(
    root,
    { path: configuration.command, hash: configuration.commandHash },
    'Command',
    (message, details) => sourceRefusal('command-file', message, details),
  )
  const isExecutable = await access(command.realPath, fsConstants.X_OK).then(
    () => true,
    () => false,
  )
  if (!isExecutable)
    throw sourceRefusal(
      'command-file',
      `Command "${configuration.command}" is not executable (\`chmod +x\`). Nothing was built or run.`,
      { path: configuration.command },
    )
  const testFile = await checkDeclaredSourceFile(
    root,
    { path: configuration.testFile, hash: configuration.testHash },
    'Test file',
    (message, details) => sourceRefusal('test-file', message, details),
  )
  assertNamedTest(await readFile(testFile.realPath, 'utf8'), configuration)
  const refuseStop = (message: string, details: Record<string, unknown>) =>
    sourceRefusal('stop-file', message, details)
  const stops = await resolveRustDeclaredStops(
    root,
    [
      { ...configuration.source, inspections: configuration.inspections },
      ...(configuration.additionalStops ?? []),
    ],
    signal,
    (stopRoot, path, hash, index) =>
      checkDeclaredSourceFile(
        stopRoot,
        { path, hash },
        `Stop ${index} source`,
        refuseStop,
      ),
  )
  assertOneStopPerLine(stops, refuseStop)
  return {
    workspace: root,
    command,
    test: {
      ...testFile,
      name: configuration.testName,
      line: configuration.testLine,
    },
    stops,
  }
}
