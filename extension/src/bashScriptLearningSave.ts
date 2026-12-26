import { BASH_SCRIPT_ENDED_STATES } from './bashScriptRuntimeTypes'
import {
  ChromeExtensionLearningSave,
  type ChromeExtensionLearningSaveHost,
  type StructuredSaveKind,
} from './chromeExtensionLearningSave'
import { BASH_SCRIPT_PROFILE } from './constants'
import type { StudyRecord } from './service'

/** What the Save of a `bash-script` run says and counts. */
const BASH_SCRIPT_SAVE_KIND: StructuredSaveKind = {
  profile: BASH_SCRIPT_PROFILE,
  noticeStudy: 'bash-script-run',
  words: {
    noun: 'Bash script',
    label: 'Bash script',
    recorded: 'output, executed source, debugger stops and result',
    outcomeName: 'result',
    finishedTooltip:
      "Save learning replay saves the sealed Bash script history with the chat's learning material. If the run is still open, Save stops it. Its output stays in the left column until a replay or the next run opens there; the replay keeps it too.",
  },
  stateOf: (record) => record.bashScript,
  stopCounts(record) {
    const { stopsReached = [], stops = [] } =
      record.bashScript?.run?.view() ?? {}
    return { reached: new Set(stopsReached).size, declared: stops.length }
  },
  outcomeRecorded: (record) => Boolean(record.bashScript?.run?.view().result),
}

/**
 * Owns **Save learning replay** for a `bash-script` run: its status item, the question before a run that still goes on is stopped, and the notice after the save.
 * Created by `StudyWorkspace`.
 */
export class BashScriptLearningSave extends ChromeExtensionLearningSave {
  constructor(host: ChromeExtensionLearningSaveHost) {
    super(host, BASH_SCRIPT_SAVE_KIND)
  }

  protected override hasEnded(record: StudyRecord): boolean {
    const state = record.bashScript?.run?.view().state ?? 'preparing'
    return super.hasEnded(record) || BASH_SCRIPT_ENDED_STATES.has(state)
  }
}
