import {
  ChromeExtensionLearningSave,
  type ChromeExtensionLearningSaveHost,
  type StructuredSaveKind,
} from './chromeExtensionLearningSave'
import { RUST_TEST_PROFILE } from './constants'
import { RUST_TEST_ENDED_STATES } from './rustTestRuntimeTypes'
import type { StudyRecord } from './service'
import type { StructuredSaveWords } from './utils/describeExtensionLearningSave'

/** The words of a rust-test run's Save, which its question, notices and status item read; exported so their tests read the same words. */
export const RUST_TEST_SAVE_WORDS: StructuredSaveWords = {
  noun: 'Rust test',
  label: 'Rust test',
  recorded: 'output, executed source, debugger stops and result',
  outcomeName: 'result',
  // The test's own exit seals the history but keeps the run, so Save may still have a run and its output terminal to release.
  finishedTooltip:
    "Save learning replay saves the sealed Rust test history with the chat's learning material. If the run is still open, Save stops it. Its output stays in the left column until a replay or the next run opens there; the replay keeps it too.",
}

/** The Save of a rust-test run: its history state, its words and its counts of the stops and the result. */
const RUST_TEST_SAVE_KIND: StructuredSaveKind = {
  profile: RUST_TEST_PROFILE,
  noticeStudy: 'rust-test-run',
  words: RUST_TEST_SAVE_WORDS,
  stateOf: (record) => record.rustTest,
  stopCounts(record) {
    const view = record.rustTest?.run?.view()
    return {
      reached: new Set(view?.stopsReached ?? []).size,
      declared: view?.stops.length ?? 0,
    }
  },
  outcomeRecorded: (record) =>
    record.rustTest?.run?.view().verdict !== undefined,
}

/**
 * Owns the Save of a Rust test run's learning replay from the status item: the question before the run is stopped, the one seal Save joins, the single notice after it, and the status item's words.
 * It is the structured-history Save ({@link ChromeExtensionLearningSave}) with the Rust test's state, words and counts. A run that already ended (the test exited with its verdict, failed or was stopped) counts as ended although its seal may still run: Save asks no stop question and joins that seal.
 * Created by {@link StudyWorkspace}; the item and the Save command call it for a rust-test run.
 * @example
 * const save = new RustTestLearningSave(host)
 * statusItem.text = save.item(record, 'Paused at stop 1 of 2')?.text
 * await save.save(record)
 */
export class RustTestLearningSave extends ChromeExtensionLearningSave {
  constructor(host: ChromeExtensionLearningSaveHost) {
    super(host, RUST_TEST_SAVE_KIND)
  }

  /**
   * Whether the run already ended or is ending, so a Save joins its seal without a question: the base's stopped, stopping or no longer recording, or a run whose own view reached an ended state while the service still seals its history.
   * @param record - The Rust test run.
   * @returns `true` when no stop question is due.
   */
  protected override hasEnded(record: StudyRecord): boolean {
    const state = record.rustTest?.run?.view().state
    return (
      super.hasEnded(record) ||
      (state !== undefined && RUST_TEST_ENDED_STATES.has(state))
    )
  }
}
