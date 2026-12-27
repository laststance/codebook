import {
  ChromeExtensionLearningSave,
  type ChromeExtensionLearningSaveHost,
  type StructuredSaveKind,
} from './chromeExtensionLearningSave'
import { PHP_TEST_PROFILE } from './constants'
import { PHP_TEST_ENDED_STATES } from './phpTestRuntimeTypes'
import type { StudyRecord } from './service'

/** What the Save of a `php-test` run says and counts. */
const PHP_TEST_SAVE_KIND: StructuredSaveKind = {
  profile: PHP_TEST_PROFILE,
  noticeStudy: 'php-test-run',
  words: {
    noun: 'PHP test',
    label: 'PHP test',
    recorded: 'output, executed source, debugger stops and result',
    outcomeName: 'result',
    finishedTooltip:
      "Save learning replay saves the sealed PHP test history with the chat's learning material. If the run is still open, Save stops it. Its output stays in the left column until a replay or the next run opens there; the replay keeps it too.",
  },
  stateOf: (record) => record.phpTest,
  stopCounts(record) {
    const { stopsReached = [], stops = [] } = record.phpTest?.run?.view() ?? {}
    return { reached: new Set(stopsReached).size, declared: stops.length }
  },
  outcomeRecorded: (record) => Boolean(record.phpTest?.run?.view().result),
}

/**
 * Owns **Save learning replay** for a `php-test` run: its status item, the question before a run that still goes on is stopped, and the notice after the save.
 * Created by `StudyWorkspace`.
 */
export class PhpTestLearningSave extends ChromeExtensionLearningSave {
  constructor(host: ChromeExtensionLearningSaveHost) {
    super(host, PHP_TEST_SAVE_KIND)
  }

  protected override hasEnded(record: StudyRecord): boolean {
    const state = record.phpTest?.run?.view().state ?? 'preparing'
    return super.hasEnded(record) || PHP_TEST_ENDED_STATES.has(state)
  }
}
