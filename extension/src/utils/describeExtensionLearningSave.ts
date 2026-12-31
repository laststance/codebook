import { cutCauseForDisplay } from './cutCauseForDisplay'
import { NODE_LEARNING_SAVE_ACTION } from './describeNodeLearningSave'
import {
  describeNodeServerSealFailure,
  NODE_SERVER_SEAL_FAILURE_PREFIX,
} from './describeNodeServerSealFailure'
import {
  describeReplayOutcome,
  type ReplayLabel,
} from './describeReplayOutcome'
import { stripTerminalControls } from './stripTerminalControls'

/** What the words of a structured-history run's Save name: an extension run (pauses, frames, result), a script run (stops, output, end) or a Rust test run (stops, output, result). */
export type StructuredSaveWords = {
  noun:
    | 'extension'
    | 'script'
    | 'Rust test'
    | 'Rust binary'
    | 'Swift test'
    | 'Bash script'
    | 'PHP test'
  label: ReplayLabel
  /** What the replay keeps, for the recording tooltip. */
  recorded: string
  /** What an ended run without a replay did not record, after `recorded`; `no pause or <outcome>` when left out. */
  nothing?: string
  /** What the question counts beside the stops, as `result recorded` or `no result recorded yet, so the result will not be saved`. */
  outcomeName: 'result' | 'end' | 'exit result'
  /** What Save does once the history is sealed, for the finished item's tooltip: an extension or script run has ended by then, a Rust test run may still hold its output terminal. */
  finishedTooltip: string
}

/** The words of an extension run's Save. */
export const EXTENSION_SAVE_WORDS: StructuredSaveWords = {
  noun: 'extension',
  label: 'Extension',
  recorded:
    'operations, pauses, executed source, debugger values, frames and result',
  nothing: 'no pause and no operation',
  outcomeName: 'result',
  finishedTooltip:
    "Save learning replay saves the sealed extension history with the chat's learning material.",
}

/** Names what a run without a replay did not record. @example nothingOf(EXTENSION_SAVE_WORDS) // => 'no pause and no operation' */
function nothingOf({ nothing, outcomeName }: StructuredSaveWords): string {
  return nothing ?? `no pause or ${outcomeName}`
}

/** What an extension or script run's Save asks or tells the learner. */
export type ExtensionSaveMessage =
  | { kind: 'nothing-recorded' }
  | { kind: 'unavailable'; cause: string }
  | {
      kind: 'question'
      /** The distinct declared stops with at least one recorded pause. */
      reached: number
      declared: number
      resultRecorded: boolean
    }
  | { kind: 'saved' }
  | {
      kind: 'partial'
      /** The first reason the capture is partial, and how many more there are. */
      firstReason: string
      moreCount: number
    }
  | { kind: 'explanation-missing' }
  | {
      /** The history failed or its sealed summary could not be read or verified; `cause` is the reason, without private paths. */
      kind: 'failed'
      cause: string
    }

/** The words of one message and the actions it offers; the question's Cancel is the modal dialog's own. */
type ExtensionSaveText = { text: string; actions?: readonly string[] }

/** Where an extension run's learning replay stands, beside the run's own state. */
export type ExtensionLearningStatus =
  /** The run waits for the learner's confirmation or is being prepared: its recording starts with it. */
  | { kind: 'not-started' }
  | { kind: 'recording'; reached: number; declared: number }
  | { kind: 'finished' }
  /** The run ended with nothing a replay could show: an extension run without a pause and an operation, any other without a pause and its outcome. */
  | { kind: 'nothing-recorded' }
  /** A write failed while the run lives: nothing more is recorded, so the replay will be partial; `cause` is the raw reason. */
  | { kind: 'append-failed'; cause: string }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'partial' }
  /** No history started: storage unavailable, full or refused. */
  | { kind: 'unavailable'; cause: string }
  /** The history could not be written or sealed: the cause is the whole sentence. */
  | { kind: 'failed'; cause: string }

/**
 * Words what an extension run's Save says: the refusal before there is anything to save, the question that precedes stopping the run, and the one notice after the seal.
 * Called by {@link ChromeExtensionLearningSave}; the cause of an unavailable history is shown as it was worded when it was assigned, cut for display.
 * @param message - The question or notice.
 * @param words - What the run is called and what it records; an extension run's unless a script run's are given.
 * @returns Its text and the actions it offers.
 * @example describeExtensionLearningSave({ kind: 'saved' }).text // => 'Extension replay saved.'
 */
export function describeExtensionLearningSave(
  message: ExtensionSaveMessage,
  words: StructuredSaveWords = EXTENSION_SAVE_WORDS,
): ExtensionSaveText {
  switch (message.kind) {
    case 'nothing-recorded':
      return {
        text: `Nothing to save: the ${words.noun} run recorded ${nothingOf(words)}.`,
      }
    case 'unavailable':
      return {
        text: `Learning replay unavailable: ${cutCauseForDisplay(message.cause)}`,
      }
    case 'question': {
      const recorded = `${message.reached} of ${message.declared} stops recorded`
      return {
        text: message.resultRecorded
          ? `Saving stops the ${words.noun} run (${recorded}, ${words.outcomeName} recorded). Save now?`
          : `Saving stops the ${words.noun} run (${recorded}; no ${words.outcomeName} recorded yet, so the ${words.outcomeName} will not be saved). Save now?`,
        actions: [NODE_LEARNING_SAVE_ACTION.saveAndStop],
      }
    }
    case 'saved':
    case 'partial':
    case 'explanation-missing':
      return describeReplayOutcome(words.label, message)
    case 'failed': {
      const cause = cutCauseForDisplay(stripTerminalControls(message.cause))
      // A failure already worded by the seal is shown as it is, not prefixed twice.
      return {
        text: cause.startsWith(NODE_SERVER_SEAL_FAILURE_PREFIX)
          ? cause
          : describeNodeServerSealFailure(cause),
      }
    }
  }
}

/**
 * Words the status bar item of an extension run: the learning replay's state beside where the run stands.
 * Called by {@link ChromeExtensionLearningSave.item} for the current extension run.
 * @param runText - The run's own status text (its phase).
 * @param learning - Where the run's learning replay stands.
 * @param words - What the run is called and what it records.
 * @returns The item's `text` and `tooltip`.
 * @example describeExtensionStatus('Paused at stop 1 of 2', { kind: 'recording', reached: 1, declared: 2 }).text // => '$(record) Recording explanation · Paused at stop 1 of 2 · Save learning replay'
 */
export function describeExtensionStatus(
  runText: string,
  learning: ExtensionLearningStatus,
  words: StructuredSaveWords = EXTENSION_SAVE_WORDS,
): { text: string; tooltip: string } {
  switch (learning.kind) {
    case 'not-started':
      return {
        text: runText,
        tooltip: `Codebook records this ${words.noun} run for a learning replay from its start.`,
      }
    case 'recording':
      return {
        text: `$(record) Recording explanation · ${runText} · Save learning replay`,
        tooltip: `Save learning replay stops this ${words.noun} run and saves its ${words.recorded} (${learning.reached} of ${learning.declared} stops recorded).`,
      }
    case 'append-failed':
      return {
        text: `$(warning) ${runText} · Learning replay will be partial: ${cutCauseForDisplay(stripTerminalControls(learning.cause))}`,
        tooltip:
          'Recording stopped after a write failed. Save still stops the run and saves what was recorded before the failure.',
      }
    case 'finished':
      return {
        text: '$(save) Recording finished · Save learning replay',
        tooltip: words.finishedTooltip,
      }
    case 'nothing-recorded':
      return {
        text: `${runText} · Nothing recorded for a replay`,
        tooltip: `The ${words.noun} run recorded ${nothingOf(words)}, so there is no replay to save. Ask the chat for a stop that the run reaches.`,
      }
    case 'saving':
      return {
        text: '$(sync~spin) Saving learning…',
        tooltip: `Codebook is sealing the ${words.noun} history.`,
      }
    case 'saved':
      return {
        text: '$(check) Learning saved · Open replay',
        tooltip: `Saved: the ${words.noun} history is complete. Opens the ${words.noun} replay.`,
      }
    case 'partial':
      return {
        text: '$(warning) Learning partially saved · Open replay',
        tooltip:
          'Saved what was recorded. Open replay to inspect it and what is missing.',
      }
    case 'unavailable':
      return {
        text: `${runText} · Learning replay unavailable: ${cutCauseForDisplay(learning.cause)}`,
        tooltip: `This ${words.noun} run is not recorded for a learning replay: ${cutCauseForDisplay(learning.cause)}`,
      }
    case 'failed':
      return {
        text: `${runText} · ${cutCauseForDisplay(learning.cause)}`,
        tooltip: `${cutCauseForDisplay(learning.cause)} The run is unaffected; what was recorded opens read-only if it can be read.`,
      }
  }
}
