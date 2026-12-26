import { cutCauseForDisplay } from './cutCauseForDisplay'
import { NODE_LEARNING_SAVE_ACTION } from './describeNodeLearningSave'
import {
  describeNodeServerSealFailure,
  NODE_SERVER_SEAL_FAILURE_PREFIX,
} from './describeNodeServerSealFailure'
import { describeReplayOutcome } from './describeReplayOutcome'
import { stripTerminalControls } from './stripTerminalControls'

/** What a server run's Save asks or tells the learner. */
export type NodeServerSaveMessage =
  | { kind: 'nothing-yet' }
  | { kind: 'unavailable'; cause: string }
  | {
      kind: 'question'
      /** The distinct declared stops with at least one recorded hit. */
      reached: number
      declared: number
      responseRecorded: boolean
      /** How many declared requests a run with several has not sent yet; nothing is lost when it is 0. */
      requestsLeft?: number
      /** How many requests of such a run are out without the beginning of an answer; one whose headers arrived is saved as still open. */
      requestsUnanswered?: number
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
type NodeServerSaveText = { text: string; actions?: readonly string[] }

/** Words what a save of a run with several requests leaves out beside the stops; nothing for a run with one. @example describeRequestsLeft({ requestsLeft: 2 }) // => '; 2 declared requests not sent yet' */
function describeRequestsLeft({
  requestsLeft = 0,
  requestsUnanswered = 0,
  responseRecorded,
}: Extract<NodeServerSaveMessage, { kind: 'question' }>): string {
  const requests = (count: number): string =>
    count === 1 ? 'request' : 'requests'
  // Without any response the sentence says already that none will be saved.
  const unanswered =
    responseRecorded && requestsUnanswered > 0
      ? `; ${requestsUnanswered} sent ${requests(requestsUnanswered)} not answered yet`
      : ''
  const left =
    requestsLeft > 0
      ? `; ${requestsLeft} declared ${requests(requestsLeft)} not sent yet`
      : ''
  return `${unanswered}${left}`
}

/**
 * Words what a server run's Save says: the refusals before there is anything to save, the question that precedes stopping the run, and the one notice after the seal.
 * Called by {@link NodeServerLearningSave}; the cause of an unavailable history is shown as it was worded when it was assigned, cut for display.
 * @param message - The question or notice.
 * @returns Its text and the actions it offers.
 * @example
 * describeNodeServerLearningSave({ kind: 'question', reached: 1, declared: 2, responseRecorded: false }).text
 * // => 'Saving stops the server run (1 of 2 stops recorded; no response recorded yet, so the response will not be saved). Save now?'
 */
export function describeNodeServerLearningSave(
  message: NodeServerSaveMessage,
): NodeServerSaveText {
  switch (message.kind) {
    case 'nothing-yet':
      return {
        text: 'Nothing to save yet: the server run has not sent its request.',
      }
    case 'unavailable':
      return {
        text: `Learning replay unavailable: ${cutCauseForDisplay(message.cause)}`,
      }
    case 'question': {
      const recorded = `${message.reached} of ${message.declared} stops recorded`
      const left = describeRequestsLeft(message)
      return {
        text: message.responseRecorded
          ? `Saving stops the server run (${recorded}, response recorded${left}). Save now?`
          : `Saving stops the server run (${recorded}; no response recorded yet, so the response will not be saved${left}). Save now?`,
        actions: [NODE_LEARNING_SAVE_ACTION.saveAndStop],
      }
    }
    case 'saved':
    case 'partial':
    case 'explanation-missing':
      return describeReplayOutcome('Server', message)
    case 'failed': {
      const cause = cutCauseForDisplay(stripTerminalControls(message.cause))
      // A failure already worded by the seal ('Learning replay could not be saved: …') is shown as it is, not prefixed twice.
      return {
        text: cause.startsWith(NODE_SERVER_SEAL_FAILURE_PREFIX)
          ? cause
          : describeNodeServerSealFailure(cause),
      }
    }
  }
}
