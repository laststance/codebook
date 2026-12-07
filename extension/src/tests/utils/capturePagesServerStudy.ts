import type { TestContext } from 'node:test'

import type { RetainedStudy } from '../../retainedStudySchemas'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../../utils/captureStudy'
import { snapshotSourceHashes } from '../../utils/snapshotSourceHashes'

import { armedEntry } from './entryRenderHarness'
import {
  hitOnLine,
  PAGES_SERVER_RETURN_LINE,
  pagesServerService,
  type PagesServerRunOptions,
} from './pagesServerRunHarness'

/** The workspace key of a study captured here. */
export const PAGES_SERVER_STUDY_WORKSPACE_KEY = '0'.repeat(64)

/**
 * Runs a Pages server run in a service to its completion and captures its study, keeping the run so a test can read its folder and its resource.
 * Used by {@link capturePagesServerStudy} and by the nested-app tests, which pass harness options (`packageRoot`, `packageApp`, a `getStaticProps` page) and the data function's name.
 * @param context - The running test, which owns the harness cleanup.
 * @param extra - Harness options handed to {@link pagesServerService}.
 * @param frameName - The name of the paused frame (`getServerSideProps` by default).
 * @param options - `terminalSummary: true` publishes an explanation whose learning summary holds one observed step citing the run's terminal reference before the study is captured, as an agent does at the end of a run. `withoutPageRequests: true` removes the `pageRequests` fact from the run's pauses before the capture, as a pause that carried none (one before the entry load was requested), so the study keeps its base format.
 * @returns The study the writer produced and the run it came from.
 * @example const { study, run } = await capturePagesServerRun(context, { packageRoot: 'examples/web' }, 'getStaticProps')
 */
export async function capturePagesServerRun(
  context: TestContext,
  extra: PagesServerRunOptions = {},
  frameName = 'getServerSideProps',
  options: { terminalSummary?: boolean; withoutPageRequests?: boolean } = {},
): Promise<{
  study: RetainedStudy
  run: Awaited<ReturnType<typeof pagesServerService>>
}> {
  const run = await pagesServerService(context, extra)
  const { harness, state, service, receipt } = run
  harness.server!.setFrameName(frameName)
  harness.server!.setScope({ count: 3 })
  run.holdMaintenance()
  // A run that failed in preparation never arms; say why instead of only timing out.
  await armedEntry(harness).catch((timeout: unknown) => {
    throw new Error(
      `${String(timeout)}; the run's error: ${JSON.stringify(state().error)}`,
    )
  })
  harness.server!.hit(
    hitOnLine(PAGES_SERVER_RETURN_LINE, {
      fixture: 'get-server-side-props-before-await',
    }),
  )
  await waitUntil(() => state().state === 'paused-server', 'the entry pause')
  harness.setDocumentReadyState('complete')
  await service.continue(state().participants.server!.continueArguments!)
  await waitUntil(() => state().state === 'completed', 'the completed run')
  if (options.terminalSummary) {
    // The terminal reference exists once the run is released.
    await service.stop(receipt)
    const terminal = state().terminalReference
    const observation = state().observations[0]
    const snapshot = service.record(receipt).runtime?.view().snapshots[0]
    if (!terminal || !observation || !snapshot)
      throw new Error('The completed run offers no terminal reference.')
    await service.explain({
      instanceId: receipt.instanceId,
      runId: receipt.runId,
      key: 'summary',
      snapshotUri: observation.snapshotUri,
      sourceHash: snapshotSourceHashes(snapshot).typescript,
      valuePaths: ['value:count'],
      interpretation: 'The page ends with count 3.',
      learningSummary: {
        question: 'What does the page end with?',
        title: 'Final result',
        summary: 'The page finished its data function.',
        participants: [{ id: 'page', label: 'Page' }],
        steps: [
          {
            id: 'finish',
            from: 'page',
            to: 'page',
            label: 'Finished',
            explanation: 'The run completed with the recorded result.',
            evidence: 'observed',
            reference: terminal,
          },
        ],
      },
    })
  }
  // A pause without the fact, as before the entry load was requested: the study keeps its base format.
  if (options.withoutPageRequests)
    for (const snapshot of harness.run.view().snapshots)
      delete snapshot.pageRequests
  const study = await captureStudy(
    service,
    service.record(receipt),
    PAGES_SERVER_STUDY_WORKSPACE_KEY,
  )
  if (!study) throw new Error('The completed run produced no study.')
  return { study, run }
}

/**
 * Runs the study writer ({@link captureStudy}) on a Pages run that paused its `getServerSideProps` stop at the entry load (the debugger shows `count` 3 in a frame named `getServerSideProps`), was continued and completed, as the service saves it.
 * Used by the replay test of a saved Pages server run, and once at this change to produce `fixtures/pages-server-study-v0.2.74.0/pages-server-entry-load.study.v8.json`, the study file the rollback test reopens.
 * @param context - The running test, which owns the harness cleanup.
 * @param options - `withoutPageRequests: true` captures the pause without its `pageRequests` fact (see {@link capturePagesServerRun}).
 * @returns The study the writer produced, before it is saved: one server-render pause with attribution entry-load, format 26 over the format 8 rules with the pause's fact, format 8 without it.
 * @example const study = await capturePagesServerStudy(context) // study.version === 26
 */
export async function capturePagesServerStudy(
  context: TestContext,
  options: { withoutPageRequests?: boolean } = {},
): Promise<RetainedStudy> {
  return (
    await capturePagesServerRun(context, {}, 'getServerSideProps', options)
  ).study
}
