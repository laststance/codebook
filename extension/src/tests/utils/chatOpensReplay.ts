import type { recordedReaderHarness } from '../studyWorkspaceHarness'

type RecordedHarness = Awaited<ReturnType<typeof recordedReaderHarness>>

/**
 * Sends the open of a page's replay as codebook_playback does, without its wait for the replay; used by the tests of what a chat's open asks of the learner.
 * @param harness - The window, whose own recording opens unless another study is named.
 * @param studyId - The study to open.
 * @example openByChat(harness)
 */
export function openByChat(
  harness: RecordedHarness,
  studyId = harness.studyId,
): void {
  harness.service.playback({
    instanceId: harness.service.instanceId,
    studyId,
    action: 'open',
    expectedRevision: harness.controller.state().revision,
  })
}

/**
 * Lets a test press the chat's Open Replay notice later; the harness's learner presses it at once otherwise.
 * @param harness - The window.
 * @returns When the learner is asked, and their press.
 * @example const notice = waitingNotice(harness); openByChat(harness); await notice.isAsked; notice.press()
 */
export function waitingNotice(harness: RecordedHarness) {
  harness.keepChatsReplayWaiting()
  let press = (): void => {}
  const isAsked = new Promise<void>((resolve) =>
    harness.answerInformationMessages((items) => {
      if (!items.includes('Open Replay')) return Promise.resolve(undefined)
      resolve()
      return new Promise((answer) => {
        press = (): void => answer('Open Replay')
      })
    }),
  )
  return { isAsked, press: (): void => press() }
}

/** The learner works in the second of two files side by side, without a pane of Codebook. @example await windowWithTwoFiles(harness) */
export async function windowWithTwoFiles(
  harness: RecordedHarness,
): Promise<void> {
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  harness.focusMutableDraft('page.tsx', 1)
  harness.focusMutableDraft('actions.ts', 2)
}
