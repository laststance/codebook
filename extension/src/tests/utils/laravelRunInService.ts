import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'

import { LearningLibrary } from '../../learningLibrary'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../../utils/captureStudy'

import { laravelRunHarness, type LaravelRunHarness } from './laravelRunHarness'
import { recordedRunInService } from './recordedRunInService'

/**
 * Hosts a run of a Laravel page in a service that records and saves it, and prepares it.
 * Why it exists: a pause that the run shows is worth little when the study that holds it is refused, and only the service's own way of saving tells.
 * @param context - The test.
 * @param options - What the test changes of the run ({@link laravelRunHarness}).
 * @param writeProject - Writes the application's files into the run's folder before the start.
 * @returns The harness, prepared, with the service that hosts it; `completed` waits for the result, and `reopenedStudy` stops and saves the run and opens its study as a new window does.
 * @example const { harness, reopenedStudy } = await laravelRunInService(context, { stops })
 */
export async function laravelRunInService(
  context: TestContext,
  options: Parameters<typeof laravelRunHarness>[1],
  writeProject: (directory: string) => Promise<void> = async () => undefined,
) {
  let made: LaravelRunHarness | undefined
  const { service, record, receipt, library, directory } =
    await recordedRunInService(
      context,
      async () => {
        made = await laravelRunHarness(context, options)
        await writeProject(made.directory)
        return made
      },
      // The run's secrets and its files go through the service, as in the editor.
      (control) =>
        Object.assign(made!.control, {
          learnerSecretsOfRuns: control?.learnerSecretsOfRuns,
          registerLearnerSecrets: control?.registerLearnerSecrets,
          saveExplanationsAgain: control?.saveExplanationsAgain,
          snapshotLearnerSecrets: control?.snapshotLearnerSecrets,
          withSecretWritePermit: control?.withSecretWritePermit,
        }),
    )
  const harness = made!
  assert.equal(record.error?.message, undefined)
  return {
    harness,
    service,
    record,
    receipt,
    library,
    completed: () =>
      waitUntil(
        () => harness.run.view().status === 'completed',
        'the result of the run',
      ),
    reopenedStudy: async () => {
      await service.stop(receipt)
      const study = await captureStudy(service, record, library.workspaceKey)
      await library.saveStudy(study!)
      const reopened = await new LearningLibrary(
        directory,
        library.workspaceKey,
      ).readStudy(study!.id)
      assert.ok(reopened.profile === 'repository-browser')
      return reopened
    },
  }
}
