import type { TestContext } from 'node:test'

import {
  recordedReaderHarness,
  workspaceHarness,
} from '../studyWorkspaceHarness'

import { createSealedRustBinReplay } from './createSealedRustBinReplay'
import { writeExtensionHistoryFor } from './extensionWorkspaceHarness'
import { runScriptHistory } from './nodeScriptHistoryFixture'
import {
  RUST_PASSED_VERDICT,
  runRustTestHistory,
} from './rustTestHistoryFixture'
import { saveBashScriptReplay } from './saveBashScriptReplay'
import { savePhpTestReplay } from './savePhpTestReplay'
import { saveSwiftTestReplay } from './saveSwiftTestReplay'
import { writeServerHistory } from './sealedServerHistory'
import { repositoryOf, workspaceKeyOf } from './serverWorkspaceHarness'
import { saveTwoStopNodeHistory } from './twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** The ten kinds of replay a learner can save, by the name each has in the README, with the prefix of its row's key in the Learning Library. */
export const REPLAY_KINDS = {
  'page run': 'browser',
  'test run': 'node-test',
  'server run': 'node-server',
  'script run': 'node-script',
  'Rust test run': 'rust-test',
  'Rust binary run': 'rust-bin',
  'Swift test run': 'swift-test',
  'Bash script run': 'bash-script',
  'PHP test run': 'php-test',
  'Chrome extension run': 'chrome-extension',
} as const

export type ReplayKind = keyof typeof REPLAY_KINDS

/** Records one run of each kind but the page's, which its harness records itself; gives the study's id. */
const RECORDERS: Record<
  Exclude<ReplayKind, 'page run'>,
  (harness: Harness, context: TestContext) => Promise<string>
> = {
  'test run': async (harness) =>
    (await saveTwoStopNodeHistory(harness.service.nodeHistoryStore!)).studyId,
  'server run': async (harness) =>
    (
      await writeServerHistory(repositoryOf(harness), {
        workspaceKey: workspaceKeyOf(harness),
        declaredStops: 2,
        hits: [
          [0, 1],
          [1, 1],
        ],
      })
    ).header.studyId,
  'script run': async (harness, context) =>
    (
      await runScriptHistory(
        context,
        {
          declaredStops: 2,
          hits: [0, 1],
          end: {
            kind: 'exited',
            exitCode: 0,
            stopsReached: [0, 1],
            stopsNeverReached: [],
          },
        },
        repositoryOf(harness),
      )
    ).studyId,
  'Rust test run': async (harness, context) =>
    (
      await runRustTestHistory(
        context,
        {
          stops: [{ index: 0 }, { index: 1 }],
          end: {
            kind: 'exited',
            verdict: RUST_PASSED_VERDICT,
            stopsReached: [0, 1],
            stopsNotReached: [],
          },
        },
        repositoryOf(harness),
      )
    ).studyId,
  'Rust binary run': async (harness) =>
    (await createSealedRustBinReplay(repositoryOf(harness), harness.directory))
      .studyId,
  'Swift test run': async (harness) =>
    (await saveSwiftTestReplay(repositoryOf(harness), harness.directory))
      .studyId,
  'Bash script run': async (harness) =>
    (await saveBashScriptReplay(repositoryOf(harness), harness.directory))
      .studyId,
  'PHP test run': async (harness) =>
    (await savePhpTestReplay(repositoryOf(harness), harness.directory)).studyId,
  'Chrome extension run': async (harness) =>
    (
      await writeExtensionHistoryFor(harness, [
        { at: 10, type: 'frame', kind: 'stream', salt: 'a' },
        { at: 100, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
        {
          at: 101,
          type: 'capture',
          pauseId: 'p1',
          stopIndex: 1,
          context: 'page',
        },
        { at: 200, type: 'close', pauseId: 'p1' },
        {
          at: 300,
          type: 'open',
          pauseId: 'p2',
          stopIndex: 2,
          context: 'service-worker',
        },
        {
          at: 301,
          type: 'capture',
          pauseId: 'p2',
          stopIndex: 2,
          context: 'service-worker',
        },
        { at: 400, type: 'close', pauseId: 'p2' },
        { at: 500, type: 'result' },
      ])
    ).studyId,
}

/**
 * Saves a replay of any kind but the page's in a window that stands already, as beside a page's recording.
 * @param kind - The kind of run.
 * @param harness - The window.
 * @param context - The test, whose end removes what a recorder wrote elsewhere.
 * @returns The key of its row in the Learning Library.
 * @example await harness.reader.savedReplays.open(await saveReplayOfKind('PHP test run', harness, context))
 */
export async function saveReplayOfKind(
  kind: Exclude<ReplayKind, 'page run'>,
  harness: Harness,
  context: TestContext,
): Promise<string> {
  const studyId = await RECORDERS[kind](harness, context)
  await harness.reader.action('retry')
  return `${REPLAY_KINDS[kind]}:${studyId}`
}

/**
 * Makes a window over a workspace that holds one saved replay of a kind, whose recorded stops have values; called by the tests that hold for every kind of replay alike.
 * @param kind - The kind of run that was saved.
 * @param context - The test, whose end removes what a recorder wrote elsewhere.
 * @returns The window, the study's id and the key of its row in the Learning Library.
 * @example const { harness, studyId, key } = await windowWithSavedReplay('Swift test run', context)
 */
export async function windowWithSavedReplay(
  kind: ReplayKind,
  context: TestContext,
): Promise<{ harness: Harness; studyId: string; key: string }> {
  if (kind === 'page run') {
    const harness = await recordedReaderHarness(true, true)
    const { studyId } = harness
    return { harness, studyId, key: `browser:${studyId}` }
  }
  const harness = await workspaceHarness()
  const studyId = await RECORDERS[kind](harness, context)
  await harness.reader.action('retry')
  return { harness, studyId, key: `${REPLAY_KINDS[kind]}:${studyId}` }
}
