import {
  ChromeExtensionLearningSave,
  type ChromeExtensionLearningSaveHost,
  type StructuredSaveKind,
} from './chromeExtensionLearningSave'
import { SWIFT_TEST_PROFILE } from './constants'
import type { StudyRecord } from './service'
import { SWIFT_TEST_ENDED_STATES } from './swiftTestRuntimeTypes'

/** What the Save of a `swift-test` run says and counts. */
const SWIFT_TEST_SAVE_KIND: StructuredSaveKind = {
  profile: SWIFT_TEST_PROFILE,
  noticeStudy: 'swift-test-run',
  words: {
    noun: 'Swift test',
    label: 'Swift test',
    recorded: 'output, executed source, debugger stops and result',
    outcomeName: 'result',
    finishedTooltip:
      "Save learning replay saves the sealed Swift test history with the chat's learning material. If the run is still open, Save stops it. Its output stays in the left column until a replay or the next run opens there; the replay keeps it too.",
  },
  stateOf: (record) => record.swiftTest,
  stopCounts(record) {
    const { stopsReached = [], stops = [] } =
      record.swiftTest?.run?.view() ?? {}
    return { reached: new Set(stopsReached).size, declared: stops.length }
  },
  outcomeRecorded: (record) => Boolean(record.swiftTest?.run?.view().result),
}

/**
 * Owns **Save learning replay** for a `swift-test` run: its status item, the question before a run that still goes on is stopped, and the notice after the save.
 * Created by `StudyWorkspace`.
 */
export class SwiftTestLearningSave extends ChromeExtensionLearningSave {
  constructor(host: ChromeExtensionLearningSaveHost) {
    super(host, SWIFT_TEST_SAVE_KIND)
  }

  protected override hasEnded(record: StudyRecord): boolean {
    const state = record.swiftTest?.run?.view().state ?? 'preparing'
    return super.hasEnded(record) || SWIFT_TEST_ENDED_STATES.has(state)
  }
}
