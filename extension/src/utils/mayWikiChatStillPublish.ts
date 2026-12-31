import type { WikiUpdateEnd, WikiUpdateHost } from './wikiUpdateRun'

/** The states a VS Code watch ends in while its chat goes on: the learner's Cancel, the bound, and a file of the learner's in the way of the candidate the chat staged. */
const STOPPED_WATCH_STATES: ReadonlyArray<WikiUpdateEnd['state']> = [
  'cancelled',
  'timed-out',
  'conflict',
]

/**
 * Says whether a VS Code watch ended while its chat was still at work; called by {@link mayWikiChatStillPublish} for a window that stays open.
 * @param endState - The state the run ended in.
 * @param wasChatLeftAtWork - Whether the run's own end says its chat was not stopped: a watch that threw while the chat worked, or a request Codebook left in the chat at the 30 seconds.
 * @returns For such a run: `true` only when it ended as `failed`, not when its end found the chat's publish. Otherwise `true` for a watch that was cancelled, timed out or ended on a learner's file ({@link STOPPED_WATCH_STATES}).
 * @example
 * didWatchStopBeforeChat('failed', true)     // => true
 * didWatchStopBeforeChat('failed', false)    // => false
 * didWatchStopBeforeChat('timed-out', false) // => true
 * didWatchStopBeforeChat('conflict', false)  // => true
 */
function didWatchStopBeforeChat(
  endState: WikiUpdateEnd['state'],
  wasChatLeftAtWork: boolean,
): boolean {
  return wasChatLeftAtWork
    ? endState === 'failed'
    : STOPPED_WATCH_STATES.includes(endState)
}

/**
 * Says whether the chat of an ended Wiki update may still publish; called by the extension when it records a run's end, to decide whether the next press is held back and whether the run's marker stays as a reservation for other windows.
 *
 * Why: stopping a VS Code, Antigravity or Devin Desktop watch does not stop the chat, Agent panel or Devin Local session it watched, so a cancelled or timed-out watch leaves an agent that can still publish, and so do a watch that ended because a file of the learner's is in the way (the agent publishes once the file is moved), a watch that broke off with an error while the agent worked, and a start whose request Codebook left in the chat or dispatched/prefilled with an uncertain outcome. A second run beside it is what the reservation prevents. A Cursor agent is stopped with its run. A closing VS Code window ends its active watch without reserving it, whereas Antigravity's Agent panel and Devin Local's `devin acp` run out-of-process and can survive a window reload or close, so an Antigravity or Devin run whose request was sent/prefilled keeps its bounded reservation across shutdown as well; an earlier stopped watch's reservation is settled separately by {@link dropWikiReservation}.
 *
 * @param host - Editor host that ran the update.
 * @param endState - The state the run ended in.
 * @param isWindowClosing - Whether the editor window is closing or reloading.
 * @param wasChatLeftAtWork - Whether the run's own end says its chat, Agent panel or Devin Local session was not stopped: the watch itself threw while the agent worked, Codebook left its request in the chat at 30 seconds, or an Antigravity/Devin dispatch outcome was unknown after invoke; such a run ends as `failed`.
 * @returns `true` for a VS Code update in an open window (or an Antigravity or Devin Desktop update whether the window stays open or closes) whose watch was cancelled, timed out, ended as a conflict over a learner's file, or ended as failed with `wasChatLeftAtWork`; `false` otherwise.
 * @example
 * mayWikiChatStillPublish('vscode', 'cancelled', false, false)      // => true
 * mayWikiChatStillPublish('vscode', 'failed', false, true)          // => true
 * mayWikiChatStillPublish('vscode', 'failed', false, false)         // => false
 * mayWikiChatStillPublish('vscode', 'cancelled', true, false)       // => false
 * mayWikiChatStillPublish('antigravity', 'cancelled', true, false)  // => true
 * mayWikiChatStillPublish('devin', 'cancelled', true, false)        // => true
 * mayWikiChatStillPublish('claude', 'cancelled', true, false)       // => true
 * mayWikiChatStillPublish('codex', 'cancelled', true, false)        // => true
 * mayWikiChatStillPublish('cursor', 'timed-out', false, false)      // => false
 */
export function mayWikiChatStillPublish(
  host: WikiUpdateHost,
  endState: WikiUpdateEnd['state'],
  isWindowClosing: boolean,
  wasChatLeftAtWork: boolean,
): boolean {
  if (host === 'cursor') return false
  // Closing a VS Code window closes Copilot Chat with it; Antigravity's Agent panel and Devin Local (`devin acp`) run out-of-process and can still publish after reload/close, and Claude Code goes on with an interrupted step after a reload (its `claudeCode.continueAfterReload` setting, on by default). A request for Codex is on the clipboard, so the learner can still send it after a reload.
  if (host === 'vscode' && isWindowClosing) return false
  return didWatchStopBeforeChat(endState, wasChatLeftAtWork)
}
