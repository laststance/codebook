import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE,
  ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE,
  antigravityLateEndLine,
  antigravitySetupRemovedSentence,
} from '../antigravityWindowSentences'

/** The start of the Output line of a setup's late end, as the two sentences that ask the learner to wait for that line quote it. */
const QUOTED_LINE_START = "Codebook's Antigravity setup ended"

// Value: protects=the learner who is told to wait for the Output line "Codebook's Antigravity setup ended": a setup's late end line begins with exactly that text, whether the run ended well or failed, so the line the learner waits for is the line that appears; fails_when=either form of the line is reworded (a different verb or subject in one branch) while the refusal still quotes the old start, which sends the learner waiting for a line that never comes; no_claim=the rest of either line, the Output channel itself (the window tests read what the window writes there)
test("a setup's late end line begins with the text the refusals ask the learner to wait for, whether the setup ended well or failed", () => {
  // Act
  const endedLine = antigravityLateEndLine('setup')
  const failedLine = antigravityLateEndLine('setup', 'THE FAILURE')

  // Assert
  assert.equal(endedLine.startsWith(QUOTED_LINE_START), true)
  assert.equal(failedLine.startsWith(QUOTED_LINE_START), true)
  assert.equal(
    ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE.includes(
      `"${QUOTED_LINE_START}"`,
    ),
    true,
  )
})

// Value: protects=the learner who reads either refusal of a pending Antigravity setup: both sentences name the same Output line to wait for, in quotation marks, and both name the window reload as the way out when the editor's storage never answers; fails_when=a sentence stops quoting the line, quotes another start, or leaves the learner no way out of a storage that never answers; no_claim=that the line is written (the window tests read the Output stand-in)
test('the save-pending and the earlier-setup sentences both quote the Output line to wait for and both offer a window reload', () => {
  // Assert
  assert.equal(
    ANTIGRAVITY_SETUP_SAVE_PENDING_SENTENCE,
    "The editor's storage has not answered Codebook's write of this window's saved Antigravity setup for 10 seconds and the write goes on, so wait until Codebook's Output shows the line \"Codebook's Antigravity setup ended\" (until then Codebook: Set Up AI Chat refuses in this window), then run Codebook: Set Up AI Chat again, or reload the window.",
  )
  assert.equal(
    ANTIGRAVITY_EARLIER_SETUP_PENDING_SENTENCE,
    "An earlier Antigravity setup of this window is still waiting on the editor's storage, so Codebook started no new setup. Wait until Codebook's Output shows the line \"Codebook's Antigravity setup ended\", then run Codebook: Set Up AI Chat again, or reload the window.",
  )
})

// Value: protects=the Output lines of a late end that the learner reads for a setup and for a removal's clear, in both of their forms: each names its subject, says it ended, and says what the run found or where to look next; fails_when=a branch of the line loses its verb or subject, or the removal's line takes the setup's subject; no_claim=who writes the line or when (the window tests)
test('the late end lines of a setup and of a removal clear each name their subject and say they ended', () => {
  // Assert
  assert.equal(
    antigravityLateEndLine('setup'),
    "Codebook's Antigravity setup ended now that the editor's storage answered; run Codebook: Set Up AI Chat again to see where it stands.",
  )
  assert.equal(
    antigravityLateEndLine('setup', 'THE FAILURE'),
    "Codebook's Antigravity setup ended after the editor's storage answered: THE FAILURE",
  )
  assert.equal(
    antigravityLateEndLine('removal'),
    "Codebook's clear of the saved Antigravity setup ended now that the editor's storage answered; run Codebook: Remove Antigravity Setup again to see where it stands.",
  )
  assert.equal(
    antigravityLateEndLine('removal', 'THE FAILURE'),
    "Codebook's clear of the saved Antigravity setup ended after the editor's storage answered: THE FAILURE",
  )
})

// Value: protects=the learner whose Antigravity setup found its skill gone: a removal this window confirmed is named as this window's own, with no word of another window and no invitation to run the setup again, while another window's removal still asks for the setup to run again; fails_when=the learner's own removal is blamed on another window or invites a setup the learner just removed, or another window's removal loses its way back; no_claim=which removal the window decides it was (the window tests)
test("a skill that is gone names this window's own removal or another window's, and only another window's asks to set up again", () => {
  // Act
  const removedHere = antigravitySetupRemovedSentence(true)
  const removedElsewhere = antigravitySetupRemovedSentence(false)

  // Assert
  assert.equal(
    removedHere,
    "Codebook: Remove Antigravity Setup, which you ran in this window, removed Codebook's Antigravity setup while this window was setting it up, so the setup ended: nothing is ready and this window saved no setup.",
  )
  assert.equal(
    removedElsewhere,
    "Another window removed Codebook's Antigravity setup while this window was setting it up, so nothing is ready and this window saved no setup. Run Codebook: Set Up AI Chat again to set up Antigravity again.",
  )
})
