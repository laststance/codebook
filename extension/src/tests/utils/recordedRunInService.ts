import { join } from 'node:path'
import type { TestContext } from 'node:test'

import { LearningLibrary } from '../../learningLibrary'
import { RecordingStore } from '../../recordingStore'
import { RepositoryBookStore } from '../../repositoryBook'
import type { RuntimeControl } from '../../runtime'
import { StudyService } from '../../service'
import { createRecordingObserver } from '../../utils/createRecordingObserver'

import type { ConfiguredRuntimeHarness } from './configuredRuntimeHarness'

/**
 * Hosts a harness's run in a service that records and saves it, with its article published, and prepares it.
 * @param context - The test, which shuts the service down before the harness removes its folder.
 * @param harnessOf - Opens the harness, after the service's cleanup was registered.
 * @param onControl - Gets what the service hands to the run it makes; the harness made its run with a control of its own.
 * @returns The harness, the service with the run's receipt and record, and the library its studies go to.
 * @example const { service, record } = await recordedRunInService(context, () => configuredRuntimeHarness(context))
 */
export async function recordedRunInService(
  context: TestContext,
  harnessOf: () => Promise<ConfiguredRuntimeHarness>,
  onControl: (control: RuntimeControl | undefined) => void = () => undefined,
) {
  let service: StudyService | undefined, books: RepositoryBookStore | undefined
  context.after(async () => {
    await service?.shutdown()
    books?.dispose()
  })
  const harness = await harnessOf(),
    directory = join(harness.directory, '.learning')
  const library = new LearningLibrary(directory, '0'.repeat(64)),
    store = new RecordingStore(directory, library.workspaceKey)
  books = new RepositoryBookStore(harness.sources, library)
  await books.publish({
    bookId: 'interface',
    expectedRevision: 0,
    key: 'article',
    document: {
      title: 'Interface',
      summary: 'Two citations.',
      nodes: [
        {
          id: 'theme',
          title: 'Theme',
          sections: [{ title: 'Theme', text: 'Source-derived explanation.' }],
          anchors: harness.definition.descriptor.anchors,
          observations: [],
        },
      ],
      edges: [],
    },
  })
  service = new StudyService(
    {
      workspace: harness.directory,
      host: {
        id: 'vscode',
        productVersion: 'test',
        apiVersion: 'test',
        commit: 'test',
      },
      build: {
        revision: 'controlled-runtime',
        dirty: false,
        sourceHash: '0'.repeat(64),
      },
      prerequisites: async () => ({ ready: true, missing: [] }),
      createRuntime: async (_directory, _definition, control) => {
        onControl(control)
        return harness.run
      },
    },
    join(harness.directory, '.service'),
  )
  service.repository = books
  service.recordings = store
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'unmet',
    configuration: harness.definition.configuration,
  })
  const record = service.record(receipt)
  harness.observeRecording(() => createRecordingObserver(record))
  await record.preparation
  return { harness, service, receipt, record, library, directory }
}
