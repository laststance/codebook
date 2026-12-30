import {
  EXTENSION_HISTORY_JOURNAL_LIMIT_BYTES,
  EXTENSION_HISTORY_REASON_CODES,
  EXTENSION_HISTORY_STILL_RECORDING_TEXT,
  EXTENSION_OPERATION_ENTRIES_API,
  NODE_SERVER_MISSING_LIST_LIMIT,
  OPEN_SAVED_REPLAY_HELP,
} from './constants'
import { citableEventsHelp } from './utils/citableEventsHelp'
import { keptReplayHelp } from './utils/keptReplayHelp'

/** One code of a chrome-extension history, as the `save` section words it for an agent. */
interface ExtensionSaveCodeHelp {
  /** What the code says about the history. */
  meaning: string
  /** What the history keeps despite it. */
  evidenceKept: string
  /** What to do and tell the learner. */
  action: string
  /** Whether saving again can recover the missing part; false wherever a part was never recorded. */
  retryHelps: boolean
  /** Where the code is listed: `captureMissing` of the run resource, or only the Saved studies listing. */
  listedIn: 'captureMissing' | 'saved-studies-listing'
}

/**
 * What each code of {@link EXTENSION_HISTORY_REASON_CODES} means for an agent, keyed by the constant's own key so a code added there fails to compile here until it is worded.
 * Saving again never recovers a part that was not recorded: the saved part stays replayable, and only a new run records it.
 */
const EXTENSION_SAVE_CODE_HELP: Record<
  keyof typeof EXTENSION_HISTORY_REASON_CODES,
  ExtensionSaveCodeHelp
> = {
  filmstripMissing: {
    meaning:
      'Some frames of the surface filmstrip were not recorded (the screenshot failed, was too slow or was dropped when the history ended).',
    evidenceKept:
      'Every stop, pause, click and the result, and the frames that were recorded.',
    action:
      'Tell the learner the replay shows no picture between some moments; start a new run only if the missing frames matter.',
    retryHelps: false,
    listedIn: 'captureMissing',
  },
  pinnedFrameMissing: {
    meaning:
      'The live run captured the surface frame pinned at a pause and the history could not keep it (the frame budget, the history already finalizing, or a failed write), or screenshot capture failed on a post-reload content-script pause before a frame was drawn. The stop still replays with the last recorded same-document frame and its distance from the stop (or No recorded frame at this moment when no same-document stream frame exists); saving again cannot recover it.',
    evidenceKept:
      'The pause, its captured values, the source at the stop and any recorded same-document filmstrip frames.',
    action:
      'Cite the stop and either the last recorded same-document frame with its distance label or note that no recorded frame was available at this moment; start a new run only if the exact pause frame matters.',
    retryHelps: false,
    listedIn: 'captureMissing',
  },
  snapshotMissing: {
    meaning:
      'A stop has no usable debugger snapshot (no frames, scopes or matching top frame).',
    evidenceKept: 'The click and the other stops.',
    action: 'Do not cite values for that stop; start a new run to record them.',
    retryHelps: false,
    listedIn: 'captureMissing',
  },
  sourceUnavailable: {
    meaning: 'The executed source of a stop was not stored.',
    evidenceKept: 'The stop and its values.',
    action: 'Declare stops in a smaller file in a new run.',
    retryHelps: false,
    listedIn: 'captureMissing',
  },
  sizeLimit: {
    meaning: `The history reached its size limit (${EXTENSION_HISTORY_JOURNAL_LIMIT_BYTES} bytes of events, snapshots and sources); later entries were not recorded.`,
    evidenceKept: 'Everything recorded before the limit.',
    action: 'Declare fewer stops or fewer clicks in a new run.',
    retryHelps: false,
    listedIn: 'captureMissing',
  },
  surfaceEnded: {
    meaning: 'The extension surface or the browser ended before the run did.',
    evidenceKept: 'Everything recorded until it ended.',
    action:
      'Read the run resource error; start a new run once the surface stays open.',
    retryHelps: false,
    listedIn: 'captureMissing',
  },
  stopNotReached: {
    meaning: 'A declared stop never paused.',
    evidenceKept: 'The other stops, the operations and the result.',
    action:
      'chromeExtension.stopsMissed says why; where the line ran in another operation, name that one (afterClick, 0 for the opening) in a new run.',
    retryHelps: false,
    listedIn: 'captureMissing',
  },
  resultMissing: {
    meaning: 'The run ended before its observed result was read.',
    evidenceKept: 'The clicks and the stops.',
    action:
      'Do not claim a result; start a new run to record it. The saved part stays replayable.',
    retryHelps: false,
    listedIn: 'captureMissing',
  },
  appendFailed: {
    meaning: 'Writing the history failed after the entry it names.',
    evidenceKept: 'The entries written before the failure.',
    action: 'Tell the learner; check disk space; start a new run.',
    retryHelps: false,
    listedIn: 'captureMissing',
  },
  formatNewer: {
    meaning: 'A newer Codebook recorded the history.',
    evidenceKept: 'All of it, unchanged on disk.',
    action:
      'Tell the learner to update Codebook; the Learning Library opens the replay once this version can read it.',
    retryHelps: true,
    listedIn: 'saved-studies-listing',
  },
  frameDamaged: {
    meaning: 'A frame file of the filmstrip is damaged on disk.',
    evidenceKept: 'The events and the other frames.',
    action:
      'The replay shows that moment without a picture; start a new run to record it again.',
    retryHelps: false,
    listedIn: 'saved-studies-listing',
  },
}

/**
 * Builds the `save` section of `codebook://help/chrome-extension`: the one canonical text for saving a chrome-extension run as an Extension replay (the route, the references, the verdicts, one row per history code and one invented example that a doc test parses with the material schema).
 * Called by {@link chromeExtensionHelp}; the README and the skill link here instead of retelling it.
 * @returns The JSON-serializable section.
 * @example chromeExtensionSaveHelp().example.tool // => 'codebook_explain_node_history'
 */
export function chromeExtensionSaveHelp() {
  return {
    summary:
      "A chrome-extension run is recorded while it runs and saved as an Extension replay: the learner's Save learning replay, or you through codebook_explain_node_history, keeps the question, summary and sequence beside the recorded clicks, stops, captured values, executed source, surface frames and result. Replaying it never clicks anything and never loads the extension.",
    requires:
      'codebook_status reports API 1.13 or later (compare the number after the dot as a whole number: 1.13 is later than 1.9). On an older API, tell the learner to update Codebook and do not try to save an extension explanation.',
    historyByteLimit: `${EXTENSION_HISTORY_JOURNAL_LIMIT_BYTES} bytes of events, snapshots and sources per history (frame files are apart); past it later entries are not recorded and the history reads partial (${EXTENSION_HISTORY_REASON_CODES.sizeLimit}).`,
    route: [
      'Explain each stop in the chat while the extension stands there, then codebook_stop after the last explained click: the history is sealed. Read chromeExtension.history and chromeExtension.historyIssue; a history that is unavailable or failed saves nothing, so say why.',
      `${citableEventsHelp('chromeExtension.historyUri', 'every captured stop (with the context its step has to name), every operation (with its number, kind and title) and the result')} A pause you want to cite stands in /events too; one entry in full is its own resource.`,
      'codebook_explain_node_history with expectedRevision 0 (or the current revision) and content whose steps answer the question; each observed step cites the recorded entry it rests on: a stop (with its sourceHash and context), a pause, an operation or the result.',
      keptReplayHelp('chromeExtension'),
      OPEN_SAVED_REPLAY_HELP,
    ],
    references: [
      {
        type: 'stop',
        shape:
          '{ type: "stop", sequence, sourceHash, context, targetUrl?, workerGeneration? } (sequence of the capture entry; sourceHash of the executed source that entry lists, 64 hex characters; context page, content-script, service-worker or api-server, required because two contexts may share one source location)',
      },
      {
        type: 'pause',
        shape:
          '{ type: "pause", sequence, context, targetUrl?, workerGeneration? }',
      },
      {
        type: 'operation',
        shape:
          '{ type: "operation", sequence } (what was done, and nothing of what it caused: that shows at a stop or in the result)',
      },
      { type: 'result', shape: '{ type: "result", sequence }' },
    ],
    withoutAPause: `Since API ${EXTENSION_OPERATION_ENTRIES_API} a run in which no stop paused is saved as well once it performed an operation. Its replay opens at the first operation and shows what was done, the pictures and what was observed before and after; source and debugger read Not recorded at this moment. A run without a pause and without an operation keeps nothing, and historyIssue says so. Tell the learner that no stop paused and why (stopsMissed), and explain the code as source reasoning.`,
    verdicts: {
      saved:
        'The history is sealed: the Learning Library lists it and opens it as an Extension replay. That holds for a partial one too. Whether the replay is saved, whether its recording is complete and whether claimable is true are three things, and none says another.',
      captureComplete: `captureMissing is an empty list: no partial reason holds. captureMissing lists {code, text, params} with the codes below, at most ${NODE_SERVER_MISSING_LIST_LIMIT} plus captureMissingCount.`,
      explained:
        'learningCoverage reads saved: an explanation is saved. learningMissing lists the recorded entries without a step; it is information and makes the replay no worse.',
    },
    codes: Object.entries(EXTENSION_HISTORY_REASON_CODES).map(
      ([key, code]) => ({
        code,
        ...EXTENSION_SAVE_CODE_HELP[
          key as keyof typeof EXTENSION_HISTORY_REASON_CODES
        ],
      }),
    ),
    refusals: [
      {
        code: 'HISTORY_STILL_RECORDING',
        meaning: EXTENSION_HISTORY_STILL_RECORDING_TEXT,
        action:
          'Stop the run with codebook_stop, then save once. Nothing was saved and the run goes on.',
        retryHelps: true,
      },
      {
        code: 'EVIDENCE_UNAVAILABLE',
        meaning:
          'The run has no history (storage unavailable or a refused or slow history start); the answer names the cause, also in chromeExtension.historyIssue.',
        action:
          'Keep the explanation in the chat and say nothing was saved; start a new run when the cause is fixed.',
        retryHelps: false,
      },
      {
        code: 'PREREQUISITE_MISSING',
        meaning:
          'The study library is full ("Study library is full…"): a new run is refused at codebook_start, and a save into a full library is refused; existing learning is kept.',
        action:
          'Only the learner can raise Codebook: Saved Study Limit or delete a saved study in the Learning Library; an editor agent cannot. Retry after the learner made room.',
        retryHelps: true,
      },
    ],
    example: {
      invented:
        "An invented reading-list extension, to show the form and the tone: say why a step is there and what would go wrong without it, not that a script is paused. Use none of its words; write about the learner's code, in their language.",
      tool: 'codebook_explain_node_history',
      arguments: {
        studyId:
          '<chromeExtension.historyUri without codebook://node-history/>',
        expectedRevision: 0,
        content: {
          question: 'What does the Keep button in the popup do?',
          title: 'Keeping a page survives the popup',
          summary:
            'Keep puts the open page on the reading list. The popup closes as soon as somebody clicks elsewhere, and everything it was doing ends with it. So it only asks, and the service worker, which goes on without the popup, writes the list and answers how many pages are on it.',
          participants: [
            { id: 'popup', label: 'Popup' },
            { id: 'worker', label: 'Service worker' },
          ],
          steps: [
            {
              id: 'ask',
              from: 'popup',
              to: 'worker',
              label: 'Hands the page over',
              explanation:
                'The popup sends the address of the open page and writes nothing itself. A write it had begun could be cut off when the popup closes.',
              evidence: 'observed',
              reference: {
                type: 'stop',
                sequence: 4,
                sourceHash: '0'.repeat(64),
                context: 'page',
              },
            },
            {
              id: 'keep',
              from: 'worker',
              to: 'worker',
              label: 'Adds it once',
              explanation:
                'The worker looks first whether the page is on the list, so a second click changes nothing. known is false here: the page is new and goes on the list.',
              evidence: 'observed',
              reference: {
                type: 'stop',
                sequence: 7,
                sourceHash: '0'.repeat(64),
                context: 'service-worker',
              },
            },
            {
              id: 'count',
              from: 'worker',
              to: 'popup',
              label: 'Tells how many',
              explanation:
                'The popup shows the new number. For the person who clicked, this is the only sign that the page was kept.',
              evidence: 'observed',
              reference: { type: 'result', sequence: 9 },
            },
          ],
        },
      },
      successCheck:
        'The answer carries the new revision: the explanation is saved. The run resource then says what the recording lacks (chromeExtension.captureMissing) and what no step cites (chromeExtension.learningMissing).',
      conflictFix:
        'IDEMPOTENCY_CONFLICT names the current revision: re-read the learning material, retry once with that revision. INVALID_REFERENCE names the citation and the nearest valid sequences: re-read the history events, correct the citation, retry once.',
    },
  }
}
