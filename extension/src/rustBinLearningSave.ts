import {
  ChromeExtensionLearningSave,
  type ChromeExtensionLearningSaveHost,
  type StructuredSaveKind,
} from './chromeExtensionLearningSave'
import { RUST_BIN_PROFILE } from './constants'
import { RUST_BIN_ENDED_STATES } from './rustBinRuntimeTypes'
import type { StudyRecord } from './service'
import type { StructuredSaveWords } from './utils/describeExtensionLearningSave'

/** Words used by the 2A bottom status item, stop question, and save notifications for a `rust-bin` run. */
const RUST_BIN_SAVE_WORDS: StructuredSaveWords = {
  noun: 'Rust binary',
  label: 'Rust binary',
  recorded: 'output, executed source, debugger stops and exit result',
  outcomeName: 'exit result',
  finishedTooltip:
    "Save learning replay saves the sealed Rust binary history with the chat's learning material. If the run is still open, Save stops it. Its output stays in the left column until a replay or the next run opens there; the replay keeps it too.",
}

const RUST_BIN_SAVE_KIND: StructuredSaveKind = {
  profile: RUST_BIN_PROFILE,
  noticeStudy: 'rust-bin-run',
  words: RUST_BIN_SAVE_WORDS,
  stateOf: (record) => record.rustBin,
  stopCounts(record) {
    const view = record.rustBin?.run?.view()
    return {
      reached: new Set(view?.stopsReached ?? []).size,
      declared: view?.stops.length ?? 0,
    }
  },
  outcomeRecorded: (record) =>
    record.rustBin?.run?.view().outcome !== undefined,
}

/**
 * Owns **Save learning replay** (2A) for a `rust-bin` run: status bar item text/tooltip, stop-before-save question while running or paused, joining the one seal once ended, and save result notifications.
 * Created by `StudyWorkspace` and driven by the status bar Save command.
 */
export class RustBinLearningSave extends ChromeExtensionLearningSave {
  constructor(host: ChromeExtensionLearningSaveHost) {
    super(host, RUST_BIN_SAVE_KIND)
  }

  protected override hasEnded(record: StudyRecord): boolean {
    const state = record.rustBin?.run?.view().state
    return (
      super.hasEnded(record) ||
      (state !== undefined && RUST_BIN_ENDED_STATES.has(state))
    )
  }
}
