import { DEVIN_SETUP_ROLLBACK_BUDGET_MS } from './constants'
import { SET_UP_AI_CHAT_COMMAND } from './utils/startOverBy'

/** The title of the command that removes Codebook's Antigravity setup, as the sentences that ask to run it again name it. */
const REMOVE_ANTIGRAVITY_SETUP_COMMAND = 'Codebook: Remove Antigravity Setup'

/** How long, in seconds, a setup or removal command of an Antigravity window waits for a write of its saved setup before it answers ({@link DEVIN_SETUP_ROLLBACK_BUDGET_MS}). */
const SAVED_SETUP_WAIT_SECONDS = DEVIN_SETUP_ROLLBACK_BUDGET_MS / 1_000

/** What an Antigravity setup is called by the Output line of its late end ({@link antigravityLateEndLine}). */
const ANTIGRAVITY_SETUP_SUBJECT = "Codebook's Antigravity setup"

/** What a removal's clear of the saved setup is called by the Output line of its late end ({@link antigravityLateEndLine}). */
const ANTIGRAVITY_REMOVAL_CLEAR_SUBJECT =
  "Codebook's clear of the saved Antigravity setup"

/** The word after its subject with which the Output line of a late end says that the run is over, in both of its forms ({@link antigravityLateEndLine}); one constant, so the sentences that quote the line's start never drift from the line. */
const ANTIGRAVITY_LATE_END_VERB = 'ended'

/** How the Output line of a setup's late end begins ({@link antigravityLateEndLine}), which {@link ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE} and {@link ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE} quote to the learner as the line to wait for. */
const ANTIGRAVITY_SETUP_LATE_END_LINE_START = `${ANTIGRAVITY_SETUP_SUBJECT} ${ANTIGRAVITY_LATE_END_VERB}`

/** What Check Again answers when its paste notice no longer belongs to this window's setup (the window changed its folder or the learner removed the setup since the notice was shown): it checked nothing, because a check would save the setup of the folder open now, or bring a removed setup back. */
export const ANTIGRAVITY_NOTICE_OUTDATED_SENTENCE = `This notice belongs to the folder it was shown for, and this window changed its folder or removed that setup since, so Check Again checked nothing; run ${SET_UP_AI_CHAT_COMMAND} in the window of the repository you want to set up.`

/** What Set Up AI Chat answers in an Antigravity window once a write of the window's saved setup (the setup's save, or the clear of a setup that failed) has waited {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS} on the editor's storage: the write goes on in the saved setup's queue, so a later write never lands before it; the learner waits for the line of its end in the Output ({@link antigravityLateEndLine}), until which Set Up AI Chat refuses in this window ({@link ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE}), or reloads the window. */
export const ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE = `The editor's storage has not answered Codebook's write of this window's saved Antigravity setup for ${SAVED_SETUP_WAIT_SECONDS} seconds and the write goes on, so wait until Codebook's Output shows the line "${ANTIGRAVITY_SETUP_LATE_END_LINE_START}" (until then ${SET_UP_AI_CHAT_COMMAND} refuses in this window), then run ${SET_UP_AI_CHAT_COMMAND} again, or reload the window.`

/** What Set Up AI Chat (also a paste notice's Check Again) answers at once in an Antigravity window while the run of an earlier setup, whose command answered with {@link ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE}, still waits on the editor's storage: a new setup's save would queue behind that write, and the earlier run's late take-back clears the saved setup of its folder, which would be the new setup's save; the learner waits for the line of that run's end in the Output ({@link antigravityLateEndLine}), or reloads the window when the storage never answers, which ends that run with the window. */
export const ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE = `An earlier Antigravity setup of this window is still waiting on the editor's storage, so Codebook started no new setup. Wait until Codebook's Output shows the line "${ANTIGRAVITY_SETUP_LATE_END_LINE_START}", then run ${SET_UP_AI_CHAT_COMMAND} again, or reload the window.`

/** What Remove Antigravity Setup adds after its result once its clear of the window's saved setup has waited {@link DEVIN_SETUP_ROLLBACK_BUDGET_MS} on the editor's storage: the clear goes on in the saved setup's queue, and until it lands the next window load may still start the agent server, so the learner runs the removal again rather than reloading. */
export const ANTIGRAVITY_REMOVAL_CLEAR_PENDING_SENTENCE = `The editor's storage has not answered Codebook's clear of this window's saved Antigravity setup for ${SAVED_SETUP_WAIT_SECONDS} seconds and the clear goes on, so wait, then run ${REMOVE_ANTIGRAVITY_SETUP_COMMAND} again.`

/**
 * The Output line once an Antigravity setup or removal whose command answered while a write of the saved setup still waited has ended, since the command can no longer say how.
 * @param work - The run that ended.
 * @param failure - What the run failed with, or `undefined` when it ended without failing.
 * @returns One line; a setup's line begins with {@link ANTIGRAVITY_SETUP_LATE_END_LINE_START} whether or not it failed.
 * @example antigravityLateEndLine('setup') // => "Codebook's Antigravity setup ended now that the editor's storage answered; run Codebook: Set Up AI Chat again to see where it stands."
 */
export const antigravityLateEndLine = (
  work: 'setup' | 'removal',
  failure?: string,
): string => {
  const subject =
    work === 'setup'
      ? ANTIGRAVITY_SETUP_SUBJECT
      : ANTIGRAVITY_REMOVAL_CLEAR_SUBJECT
  const lineStart = `${subject} ${ANTIGRAVITY_LATE_END_VERB}`
  // A failure is named as it was thrown; an end without one only says where to look next.
  return failure === undefined
    ? `${lineStart} now that the editor's storage answered; run ${work === 'setup' ? SET_UP_AI_CHAT_COMMAND : REMOVE_ANTIGRAVITY_SETUP_COMMAND} again to see where it stands.`
    : `${lineStart} after the editor's storage answered: ${failure}`
}

/** What Set Up AI Chat answers in an Antigravity window whose workspace folders changed while the setup ran: the setup started no agent server and saved no setup for the folder now open, and the learner runs it again in the window of the repository they want. */
export const ANTIGRAVITY_SETUP_FOLDER_CHANGED_SENTENCE = `The workspace folder of this window changed while Antigravity setup was running, so Codebook started no agent server and saved no setup for the folder now open. Run ${SET_UP_AI_CHAT_COMMAND} again in the window of the repository you want to set up.`

/** What Set Up AI Chat answers in an Antigravity window whose agent server was asked to stop while the setup ran (Stop Agent Server, or the closing window): Codebook keeps the stop: the agent server stays stopped (one the setup had already started is stopped by that stop) and no setup is saved, which would start the server again at the next window load. */
export const ANTIGRAVITY_SETUP_STOPPED_SENTENCE = `Codebook honored a stop of the agent server that was asked for while Antigravity setup was running (Codebook: Stop Agent Server, or the window closing): the agent server stays stopped and no setup is saved. Run ${SET_UP_AI_CHAT_COMMAND} again to set up Antigravity again.`

/** What Set Up AI Chat answers in an Antigravity window when Codebook's Antigravity setup (the skill every window shares) was removed between the moment this setup placed it and the moment this window saved its own setup, with no removal confirmed in this window meanwhile, so another window's removal took it: nothing is ready, so this window saved no setup and offers no reload, and the learner runs the setup again. */
const ANTIGRAVITY_SETUP_REMOVED_ELSEWHERE_SENTENCE = `Another window removed Codebook's Antigravity setup while this window was setting it up, so nothing is ready and this window saved no setup. Run ${SET_UP_AI_CHAT_COMMAND} again to set up Antigravity again.`

/** What the setup's run ends with in an Antigravity window when the learner confirmed {@link REMOVE_ANTIGRAVITY_SETUP_COMMAND} in this window while that run was still going: whether the removal has run yet (it waits for a setup command that has not answered) or not, the run takes itself back, so nothing is ready and this window saved no setup, which is what the learner asked for; the sentence names only the confirmation, never that the removal already removed anything, and invites no new setup. */
const ANTIGRAVITY_SETUP_REMOVAL_CONFIRMED_HERE_SENTENCE = `You confirmed ${REMOVE_ANTIGRAVITY_SETUP_COMMAND} in this window, so this setup ended: nothing is ready and this window saved no setup.`

/**
 * Words why an Antigravity setup ended for a removal: a removal the learner confirmed in this window while the setup ran names that confirmation and invites no new setup; a skill gone with no removal confirmed here was another window's removal, which asks to run the setup again. Called by the setup's checks of itself ({@link ANTIGRAVITY_SETUP_REMOVAL_CONFIRMED_HERE_SENTENCE}, {@link ANTIGRAVITY_SETUP_REMOVED_ELSEWHERE_SENTENCE}).
 * @param isRemovalConfirmedHere - Whether the learner confirmed a removal in this window since the setup's command ran.
 * @returns The sentence the setup fails with.
 * @example antigravitySetupRemovedSentence(true) // => "You confirmed Codebook: Remove Antigravity Setup in this window, so this setup ended: nothing is ready and this window saved no setup."
 */
export const antigravitySetupRemovedSentence = (
  isRemovalConfirmedHere: boolean,
): string =>
  isRemovalConfirmedHere
    ? ANTIGRAVITY_SETUP_REMOVAL_CONFIRMED_HERE_SENTENCE
    : ANTIGRAVITY_SETUP_REMOVED_ELSEWHERE_SENTENCE

/** The Output line of an Antigravity window that loads with a saved setup whose skill Codebook's receipt no longer names as installed: a removal took it (also one whose clear of the saved setup had not landed before the window reloaded), so the window starts no agent server for that setup and clears it, and the learner runs the setup again to use the Agent panel; written only once that clear landed. */
export const ANTIGRAVITY_SETUP_REMOVED_AT_LOAD_LINE = `Codebook's Antigravity setup was removed (its skill is no longer installed), so this window started no agent server for the setup it had saved and clears that saved setup. Run ${SET_UP_AI_CHAT_COMMAND} to set up Antigravity again.`

/** What Set Up AI Chat adds after the sentence of its refusal when the window's storage could not clear the saved setup the setup had written: that setup stands, so the next window load may start the agent server, and the removal command clears it. */
export const ANTIGRAVITY_SAVED_SETUP_NOT_CLEARED_SENTENCE =
  "Codebook could not clear this window's saved Antigravity setup, so the next window load may start the agent server; run Codebook: Remove Antigravity Setup to clear it."

/** What an Antigravity window with chat setup says after its agent server started again once it was stopped: the bridge the Agent panel started at the window load connected to the stopped server. */
export const ANTIGRAVITY_SERVER_RESTARTED_SENTENCE =
  'Codebook restarted its agent server. Reload this window so the Agent panel connects to the new server.'
