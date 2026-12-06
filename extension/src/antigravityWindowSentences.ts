import { SET_UP_AI_CHAT_COMMAND } from './utils/startOverBy'

/** What Set Up AI Chat answers in an Antigravity window whose workspace folders changed while the setup ran: the setup started no agent server and saved no setup for the folder now open, and the learner runs it again in the window of the repository they want. */
export const ANTIGRAVITY_SETUP_FOLDER_CHANGED_SENTENCE = `The workspace folder of this window changed while Antigravity setup was running, so Codebook started no agent server and saved no setup for the folder now open. Run ${SET_UP_AI_CHAT_COMMAND} again in the window of the repository you want to set up.`

/** What Set Up AI Chat answers in an Antigravity window whose agent server was asked to stop while the setup ran (Stop Agent Server, or the closing window): Codebook keeps the stop: the agent server stays stopped (one the setup had already started is stopped by that stop) and no setup is saved, which would start the server again at the next window load. */
export const ANTIGRAVITY_SETUP_STOPPED_SENTENCE = `Codebook honored a stop of the agent server that was asked for while Antigravity setup was running (Codebook: Stop Agent Server, or the window closing): the agent server stays stopped and no setup is saved. Run ${SET_UP_AI_CHAT_COMMAND} again to set up Antigravity again.`

/** What Set Up AI Chat answers in an Antigravity window when another window removed Codebook's Antigravity setup (the skill every window shares) between the moment this setup placed it and the moment this window saved its own setup: nothing is ready, so this window saved no setup and offers no reload, and the learner runs the setup again. */
export const ANTIGRAVITY_SETUP_REMOVED_ELSEWHERE_SENTENCE = `Another window removed Codebook's Antigravity setup while this window was setting it up, so nothing is ready and this window saved no setup. Run ${SET_UP_AI_CHAT_COMMAND} again to set up Antigravity again.`

/** What Set Up AI Chat adds after the sentence of its refusal when the window's storage could not clear the saved setup the setup had written: that setup stands, so the next window load may start the agent server, and the removal command clears it. */
export const ANTIGRAVITY_SAVED_SETUP_NOT_CLEARED_SENTENCE =
  "Codebook could not clear this window's saved Antigravity setup, so the next window load may start the agent server; run Codebook: Remove Antigravity Setup to clear it."

/** What an Antigravity window with chat setup says after its agent server started again once it was stopped: the bridge the Agent panel started at the window load connected to the stopped server. */
export const ANTIGRAVITY_SERVER_RESTARTED_SENTENCE =
  'Codebook restarted its agent server. Reload this window so the Agent panel connects to the new server.'
