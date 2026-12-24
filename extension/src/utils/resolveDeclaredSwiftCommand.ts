import { realpath } from 'node:fs/promises'
import { join } from 'node:path'

import type { SwiftTestPlan } from './planSwiftTestExecution'
import { swiftBuildError } from './swiftBuildError'

/**
 * Gives the command's path under the name the project uses, after checking once more that it leads to the file the learner agreed to.
 *
 * Why it exists: a script reads its own folder from `$0`, so a name that is a link must stay that name; and the dialog and the recorder's build lie between the plan and the start, in which a link can be turned to another file.
 * Called by {@link OwnedSwiftTestRun} right before the command starts.
 *
 * @param plan - The checked declaration: its repository and its command.
 * @returns The absolute path to start.
 * @throws `SWIFT_TEST_BUILD_FAILED` with `source-changed` when the name leads elsewhere, or nowhere, by now.
 * @example await resolveDeclaredSwiftCommand(plan) // => '/repo/scripts/unit-tests'
 */
export async function resolveDeclaredSwiftCommand({
  workspace,
  command: { declaredPath, realPath },
}: Pick<SwiftTestPlan, 'workspace' | 'command'>): Promise<string> {
  const command = join(workspace, declaredPath)
  const currentPath = await realpath(command).catch(() => undefined)
  if (currentPath !== realPath)
    throw swiftBuildError(
      'source-changed',
      `"${declaredPath}" is no longer the file that was checked before the learner agreed. It was not started, and nothing was built.`,
      { path: declaredPath, sideEffects: 'none' },
    )
  return command
}
