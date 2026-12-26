import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import {
  operationsRepositoryConfigSchema,
  type RepositoryOperation,
} from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../utils/captureStudy'
import { describeRunGaps } from '../utils/describeRunGaps'
import { moduleNotLoadedReason } from '../utils/moduleNotLoadedReason'
import { unmetNoteOf } from '../utils/unmetNoteOf'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './utils/configuredRuntimeHarness'
import { recordedRunInService } from './utils/recordedRunInService'

const OPERATION_ACTION = 'repository-operation'
const addTodo: RepositoryOperation = {
  kind: 'click',
  title: 'Add the todo',
  selector: 'button[type=submit]',
}
const showCompleted: RepositoryOperation = {
  ...addTodo,
  title: 'Show completed',
}

/** Opens a Vite run whose first stop lies in the page's own file and whose second one in `src/app.tsx`, which the page has not loaded; `stopOperations` are the operations they follow. */
function unloadedStopHarness(
  context: TestContext,
  stopOperations: [number, number],
): Promise<ConfiguredRuntimeHarness> {
  return configuredRuntimeHarness(
    context,
    undefined,
    [
      {
        line: 1,
        column: 1,
        inspections: [{ path: 'enabled', mode: 'value', required: true }],
      },
    ],
    {
      adapter: 'vite-dev',
      additionalStopFile: 'src/app.tsx',
      isStopFileUnloaded: true,
      operations: { operations: [addTodo, showCompleted], stopOperations },
    },
  )
}

/** Waits until the run stands at its page stop. */
const untilPaused = ({ run }: ConfiguredRuntimeHarness): Promise<unknown> =>
  waitUntil(() => run.view().status === 'paused-browser', 'the page stop')

// Protects from: the learner's question about a click (Solid's todos-server, 2026-12-26) ending with "Stopped at operation 2" before anything was sent, because the chat put a page stop into a component that only the server renders.
test('a page stop in a file the page has not loaded is named as not reached, the operation is sent, and the replay keeps the rest', async (context) => {
  // Arrange
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, () =>
      unloadedStopHarness(context, [1, 2]),
    )
  const act = (key: string) =>
    service.performAction({ ...receipt, action: OPERATION_ACTION, key })
  const { run } = harness
  await act('add')
  await untilPaused(harness)
  await service.continue(
    service.state(record).participants.browser.continueArguments!,
  )
  await waitUntil(() => run.view().status === 'ready', 'operation 1')
  harness.suppressInputPause()

  // Act: the file loads after the input all the same, and once more with a new document.
  await act('show')
  await waitUntil(() => harness.inputsSeen() === 2, 'the second input')
  harness.loadStopFile('late')
  harness.loadStopFile('later')
  await waitUntil(
    () => ['completed', 'failed'].includes(run.view().status),
    'the end of the run',
  )
  await service.stop(receipt)
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  await library.saveStudy(archive)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(archive.id)

  // Assert
  const reason =
    'The debugger could not place this stop, so the run went on without it. The page had not loaded the file of declared stop src/app.tsx:1 when operation 2 was sent, so no breakpoint could stand there: the file may run on the server only, or the page may load it later. For a line that runs on the server, declare participant "server" in configuration.additionalStops[0].participant.'
  const view = run.view()
  assert.deepEqual([...view.failures], [])
  assert.equal(view.operation?.afterVerified, true)
  assert.equal(view.finalOutcome, 'partial')
  assert.deepEqual(
    view.stopsNotReached
      ?.map(({ declaredIndex, reason: told }) =>
        [declaredIndex, told].join(' '),
      )
      .join(),
    `1 ${reason}`,
  )
  // The page was running, so its file had the whole time to load.
  assert.equal(harness.moduleWaitBudgetsMs.at(-1), 20_000)
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.version, 31)
  assert.equal(reopened.finalOutcome, 'partial')
  assert.equal(
    unmetNoteOf(reopened.observations.at(-1)!, reopened).unmetSentence,
    reason,
  )
  assert.equal(describeRunGaps(reopened), 'Went on without 1 declared stop')
})

// Protects from: a learner who presses Continue and waits 20 s for nothing: a page that stands paused loads no file.
test('a next stop in a file the paused page has not loaded is given up at once', async (context) => {
  // Arrange
  const harness = await unloadedStopHarness(context, [1, 1])
  const { run } = harness
  harness.suppressNextPause()
  await run.prepare()
  run.action('add', OPERATION_ACTION)
  await untilPaused(harness)

  // Act
  await run.continue('browser', run.view().snapshots.at(-1)!.pause)
  await waitUntil(() => run.view().status === 'ready', 'the next operation')

  // Assert
  assert.equal(harness.moduleWaitBudgetsMs.at(-1), 0)
  assert.match(
    run.view().stopsNotReached?.[0]?.reason ?? '',
    /The page had not loaded the file of declared stop src\/app\.tsx:1 when the stop before it was continued, so no breakpoint could stand there/,
  )
  assert.equal(run.view().snapshots.length, 1)
  await run.stop()
})

// Protects from: a run that opens for its first operation although nothing it was asked to show can pause: before the first input the chat corrects the declaration instead.
test('a page stop of the first operation in a file the page has not loaded still ends the start, before anything is sent', async (context) => {
  // Arrange
  const harness = await unloadedStopHarness(context, [1, 2])
  harness.withholdStopModules()

  // Act
  const preparation = harness.run.prepare()

  // Assert
  await assert.rejects(preparation, {
    message:
      'Timed out waiting for the loaded module of declared stop src/theme.ts:1 (before input)',
  })
  assert.equal(harness.run.view().stopsNotReached, undefined)
  assert.equal(harness.inputsSeen(), 0)
})

// Protects from: a chat that is sent to a declaration the next start refuses.
test('the reason names the server side only where the same run may stop there', async (context) => {
  // Arrange
  const { definition } = await unloadedStopHarness(context, [1, 2])
  const configuration = operationsRepositoryConfigSchema.parse(
    definition.configuration,
  )
  const [stop] = configuration.additionalStops!
  const inFile = (path: string): typeof configuration => ({
    ...configuration,
    additionalStops: [{ ...stop!, source: { ...stop!.source, path } }],
  })
  const runs = {
    'a component of a Vite app': inFile('src/app.tsx'),
    'a component of a Next app': {
      ...inFile('app/page.tsx'),
      adapter: 'next-dev-webpack' as const,
    },
    'a Svelte component': inFile('src/App.svelte'),
    'a run with a library': {
      ...inFile('src/app.tsx'),
      packageRoot: 'examples/app',
      library: { packageRoot: 'packages/core' },
    },
    'a react-scripts app': {
      ...inFile('src/App.tsx'),
      adapter: 'react-scripts-dev' as const,
    },
  }

  // Act
  const advised = Object.entries(runs)
    .filter(([, run]) =>
      moduleNotLoadedReason(
        { place: 'src/app.tsx:1', declaredIndex: 1 },
        run,
        'when operation 2 was sent',
      ).endsWith(
        'declare participant "server" in configuration.additionalStops[0].participant.',
      ),
    )
    .map(([name]) => name)

  // Assert
  assert.deepEqual(advised, [
    'a component of a Vite app',
    'a component of a Next app',
  ])
})
