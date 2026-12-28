import {
  NODE_SERVER_HISTORY_REASON_CODES as CODES,
  NODE_SERVER_MISSING_LIST_LIMIT,
  NODE_SERVER_REQUEST_CAPTURE_LIMIT,
  OPEN_SAVED_REPLAY_HELP,
} from './constants'
import { citableEventsHelp } from './utils/citableEventsHelp'
import { keptReplayHelp } from './utils/keptReplayHelp'

/** What each partial reason of a server history means for an agent, and what to do about it; keyed by the stable code `captureMissing` lists and the README's troubleshooting table repeats. */
const NODE_SERVER_SAVE_CODE_HELP: readonly {
  code: string
  meaning: string
  action: string
}[] = [
  {
    code: CODES.noResponseRequestFailed,
    meaning:
      'The request failed, or the sign-in before it, so there is no response to cite.',
    action:
      'Cite the request-failed entry, or the failed sign-in entry, as the end of the story; start a new run to record a response.',
  },
  {
    code: CODES.noResponseStopped,
    meaning:
      'The run was stopped (by you, the learner or Save) before the server answered.',
    action:
      'Let the run reach its response before saving, or accept a partial replay.',
  },
  {
    code: CODES.noResponseExited,
    meaning:
      'The server exited before it answered, or before one of several requests was sent.',
    action:
      'Read the exit in the run resource; start a new run once the server stays up.',
  },
  {
    code: CODES.noResponseRunFailed,
    meaning:
      'The run failed before the server answered, or before one of several requests was sent.',
    action: 'Read the run resource error; start a new run after the fix.',
  },
  {
    code: CODES.requestNotSent,
    meaning:
      'The run was stopped before one of its declared requests was sent.',
    action:
      'Send every declared request before codebook_stop, or declare fewer in a new run.',
  },
  {
    code: CODES.stopNotReached,
    meaning: 'A declared stop was never hit by the request.',
    action: 'Declare stops on lines the request runs, in a new run.',
  },
  {
    code: CODES.snapshotMissing,
    meaning:
      'A stop has no usable debugger snapshot (no frames, scopes or matching top frame).',
    action: 'Start a new run; the replay cannot show values for that stop.',
  },
  {
    code: CODES.sourceUnavailable,
    meaning:
      'The executed source of a stop was not stored (too large, or not captured).',
    action: 'Declare stops in a smaller file in a new run.',
  },
  {
    code: CODES.valueUnavailable,
    meaning: 'A required inspected value could not be read at a stop.',
    action: 'Declare a path that exists at that line, in a new run.',
  },
  {
    code: CODES.appendFailed,
    meaning: 'Writing the history failed after the entry it names.',
    action: 'Tell the learner; check disk space; start a new run.',
  },
  {
    code: CODES.sizeLimit,
    meaning:
      'The history reached its size limit; later events were not recorded.',
    action: 'Declare fewer stops or a quieter server in a new run.',
  },
  {
    code: CODES.captureBudgetExhausted,
    meaning: `More than ${NODE_SERVER_REQUEST_CAPTURE_LIMIT} stop hits happened; later hits were not recorded.`,
    action: 'Declare stops the request hits less often, in a new run.',
  },
  {
    code: CODES.outputTruncated,
    meaning:
      'The server printed more output than the history keeps; later output was dropped, so the history reads partial.',
    action:
      'The stops and the response are kept. Tell the learner the replay reads partial because of the output; start a new run with a quieter server only if the dropped output matters.',
  },
]

/**
 * Builds the `save` section of `codebook://help/node-server`: the one canonical text for saving a server run as a Server replay (the stop budget, the three verdicts, the codes and one invented example that the doc test validates against the tool's input schema).
 * Called by {@link nodeServerHelp}; the README, the skill and the tool description link here instead of retelling it.
 * @returns The JSON-serializable section.
 * @example nodeServerSaveHelp().example.tool // => 'codebook_explain_node_history'
 */
export function nodeServerSaveHelp() {
  return {
    summary:
      "A node-server run is saved as a Server replay: the learner's Save learning replay, or you through codebook_explain_node_history, keeps the question, summary and sequence beside the recorded request, output, executed source at each stop, debugger values and response. Replaying it never sends the request or starts the server.",
    requires:
      'codebook_status reports API 1.9 or later (compare the number after the dot as a whole number: 1.10 is later than 1.9). On an older API, tell the learner to update Codebook and do not try to save a server explanation.',
    stopBudget: `At most ${NODE_SERVER_REQUEST_CAPTURE_LIMIT} stop hits are recorded per run, however many requests it declares; a hit beyond that is not recorded and the history reads partial (${CODES.captureBudgetExhausted}).`,
    route: [
      'codebook_continue until the run reads responded or request-failed; explain each stop in the chat while the server stands there.',
      'codebook_stop (or the learner presses Save learning replay): the history is sealed. Read nodeServer.history and nodeServer.historyIssue; a history that is unavailable or failed saves nothing.',
      `${citableEventsHelp('nodeServer.historyUri', 'the request, every stop hit, and the response or request failure')} codebook://node-history/<studyId>/events/<sequence> gives one entry, a stop with its debuggerSnapshotUri (the study id is runId-bound).`,
      'codebook_explain_node_history with expectedRevision 0 (or the current revision) and content whose steps answer the question; each observed step cites the recorded entry it rests on.',
      keptReplayHelp('nodeServer'),
      OPEN_SAVED_REPLAY_HELP,
    ],
    references: [
      {
        type: 'sign-in',
        shape:
          '{ type: "sign-in", sequence } (only a run that declared signIn records one; a history whose sign-in failed has no request, so cite the sign-in)',
      },
      { type: 'request', shape: '{ type: "request", sequence }' },
      {
        type: 'stop',
        shape:
          '{ type: "stop", sequence, sourceHash, declaredStopIndex? } (the hash of the executed source and the 0-based declaredStopIndex stand with the stop in citableEvents; when you give declaredStopIndex, the cited sequence must be a hit of that stop)',
      },
      {
        type: 'output',
        shape: '{ type: "output", sequence, channel: "stdout" | "stderr" }',
      },
      { type: 'response', shape: '{ type: "response", sequence }' },
      { type: 'request-failed', shape: '{ type: "request-failed", sequence }' },
    ],
    verdicts: {
      saved:
        'The history is sealed: the Learning Library lists it and opens it as a Server replay.',
      captureComplete: `captureMissing is an empty list: no partial reason holds. A 4xx or 5xx response is a complete capture, and so is one that was still open (stillOpen). captureMissing lists {code, text, params} with the codes below, at most ${NODE_SERVER_MISSING_LIST_LIMIT} plus captureMissingCount.`,
      explained:
        'learningCoverage reads saved: an explanation is saved. learningMissing lists the recorded entries without a step as {type, sequence} (a stop also declaredStopIndex and hit); it is information and makes the replay no worse.',
    },
    codes: NODE_SERVER_SAVE_CODE_HELP,
    example: {
      invented:
        "An invented ticket shop, to show the form and the tone: say why a step is there and what would go wrong without it, not that the program is paused. Use none of its words; write about the learner's code, in their language.",
      tool: 'codebook_explain_node_history',
      arguments: {
        studyId: '<nodeServer.historyUri without codebook://node-history/>',
        expectedRevision: 0,
        content: {
          question: 'Why is the second order for a seat refused?',
          title: 'A seat is sold once',
          summary:
            'The shop must never sell one seat to two people. So the server looks who holds the seat before it does anything else. Here somebody holds it already: the server writes nothing and answers 409, and the page can offer another seat.',
          participants: [
            { id: 'page', label: 'Shop page' },
            { id: 'server', label: 'Order server' },
            { id: 'seats', label: 'Seat list' },
          ],
          steps: [
            {
              id: 'order',
              from: 'page',
              to: 'server',
              label: 'Asks for seat 12',
              explanation:
                'The page names the seat only. It cannot know whether somebody bought it a moment ago.',
              evidence: 'observed',
              reference: { type: 'request', sequence: 1 },
            },
            {
              id: 'look',
              from: 'server',
              to: 'seats',
              label: 'Finds the seat taken',
              explanation:
                'This look comes before the payment: in the other order a buyer could pay for a seat they do not get. holder is set here, so the order goes no further.',
              evidence: 'observed',
              reference: {
                type: 'stop',
                sequence: 4,
                sourceHash: '<sourceHash of that stop entry>',
              },
            },
            {
              id: 'refusal',
              from: 'server',
              to: 'page',
              label: 'Refuses with 409',
              explanation:
                '409 says that the order was fine and only the seat is gone. The page can tell that apart from a broken order and offer another seat.',
              evidence: 'observed',
              reference: { type: 'response', sequence: 6 },
            },
          ],
        },
      },
      successCheck:
        'The answer carries the new revision: the explanation is saved. The run resource then says what the recording lacks (nodeServer.captureMissing) and what no step cites (nodeServer.learningMissing).',
      conflictFix:
        'IDEMPOTENCY_CONFLICT names the current revision: re-read the learning material, retry once with that revision. INVALID_REFERENCE names the citation and the nearest valid sequences: re-read the history events, correct the citation, retry once.',
    },
  }
}
