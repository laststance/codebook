import {
  access,
  constants as fsConstants,
  readFile,
  realpath,
} from 'node:fs/promises'

import { StudyError } from '../errors'
import type { SwiftTestConfiguration } from '../swiftTestConfigSchemas'

import {
  assertOneStopPerLine,
  checkDeclaredSourceFile,
} from './checkDeclaredSourceFile'
import { lastLineBeforeNextSwiftBlock } from './lastLineBeforeNextSwiftBlock'
import type { CheckedRustStop } from './planRustTestExecution'
import { resolveRustDeclaredStops } from './rustCargoShared'
import { swiftTestNameProblem } from './swiftTestNameProblem'

/** A checked `swift-test` declaration: files that exist in the repository with the declared bytes. */
export type SwiftTestPlan = {
  workspace: string
  /** The project's command. */
  command: { declaredPath: string; realPath: string }
  /** The test's own place: the first statement of its body. */
  test: {
    name: string
    declaredPath: string
    realPath: string
    hash: string
    line: number
    /** The last line that is the same moment of the test, for a first statement the compiler left no code for ({@link lastLineBeforeNextSwiftBlock}). */
    lastLine: number | undefined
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
 * Checks a `swift-test` declaration against the repository before the learner is asked: the command is an executable file, the test file and every stop hold the declared bytes, and the name is that of the test which holds the line.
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
    { path: configuration.command },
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
  const testText = await readFile(testFile.realPath, 'utf8')
  const nameProblem = swiftTestNameProblem(testText, configuration)
  if (nameProblem)
    throw sourceRefusal(
      'test-name',
      `Test file "${configuration.testFile}": ${nameProblem} Nothing was built or run.`,
      { path: configuration.testFile, line: configuration.testLine },
    )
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
      lastLine: lastLineBeforeNextSwiftBlock(testText, configuration.testLine),
    },
    stops,
  }
}
