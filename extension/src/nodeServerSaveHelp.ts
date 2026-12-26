import {
  NODE_SERVER_HISTORY_REASON_CODES as CODES,
  NODE_SERVER_MISSING_LIST_LIMIT,
  NODE_SERVER_REQUEST_CAPTURE_LIMIT,
  OPEN_SAVED_REPLAY_HELP,
} from './constants'
import { citableEventsHelp } from './utils/citableEventsHelp'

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
 * Builds the `save` section of `codebook://help/node-server`: the one canonical text for saving a server run as a Server replay (the stop budget, the three verdicts, the codes and one worked example that the doc test validates against the tool's input schema).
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
      'codebook_continue until the run reads responded or request-failed, then explain the stops in chat as before.',
      'codebook_stop (or the learner presses Save learning replay): the history is sealed. Read nodeServer.history and nodeServer.historyIssue; a history that is unavailable or failed saves nothing.',
      `${citableEventsHelp('nodeServer.historyUri', 'the request, every stop hit, and the response or request failure')} codebook://node-history/<studyId>/events/<sequence> gives one entry, a stop with its debuggerSnapshotUri (the study id is runId-bound).`,
      'codebook_explain_node_history with expectedRevision 0 (or the current revision) and content whose steps cite the request, every stop you explained, the response or request failure, and optionally output.',
      'Read the run resource again: claim a saved replay only when nodeServer.learningCoverage is complete and nodeServer.captureMissing is an empty list.',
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
      learningComplete:
        'learningCoverage is complete: the material cites the request, at least one hit of every declared stop that was reached, and the recorded response or request failure; for a run with several requests it cites each one at its response, its failure or its request entry (requestNumber names it). Output and source are optional. learningMissing lists {type, sequence} (a stop also declaredStopIndex and hit).',
    },
    codes: NODE_SERVER_SAVE_CODE_HELP,
    example: {
      tool: 'codebook_explain_node_history',
      arguments: {
        studyId: '<nodeServer.historyUri without codebook://node-history/>',
        expectedRevision: 0,
        content: {
          question: 'How does the server answer the declared request?',
          title: 'The request through the handler',
          summary:
            'Codebook sends the request, the handler stops once, and the server answers.',
          participants: [{ id: 'server', label: 'Server' }],
          steps: [
            {
              id: 'request',
              from: 'server',
              to: 'server',
              label: 'Request',
              explanation: 'Codebook sends the declared request.',
              evidence: 'observed',
              reference: { type: 'request', sequence: 1 },
            },
            {
              id: 'stop-1',
              from: 'server',
              to: 'server',
              label: 'Handler stop',
              explanation:
                'The handler is paused with the values recorded here.',
              evidence: 'observed',
              reference: {
                type: 'stop',
                sequence: 4,
                sourceHash: '<sourceHash of that stop entry>',
              },
            },
            {
              id: 'response',
              from: 'server',
              to: 'server',
              label: 'Response',
              explanation: 'The server answers with the recorded status.',
              evidence: 'observed',
              reference: { type: 'response', sequence: 6 },
            },
          ],
        },
      },
      successCheck:
        'The answer carries the new revision. Read the run resource: nodeServer.learningCoverage complete and nodeServer.captureMissing empty means saved and complete.',
      conflictFix:
        'IDEMPOTENCY_CONFLICT names the current revision: re-read the learning material, retry once with that revision. INVALID_REFERENCE names the citation and the nearest valid sequences: re-read the history events, correct the citation, retry once.',
    },
  }
}
