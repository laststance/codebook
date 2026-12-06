import assert from 'node:assert/strict'
import { test } from 'node:test'

import { offerAntigravityEntry } from '../utils/offerAntigravityEntry'
import type { EntryToCopy } from '../utils/readAntigravityEntryToCopy'

/** The button the learner presses on a notice (none is a dismissed notice). */
type Press = 'Copy Entry' | 'Open MCP Config' | 'Check Again' | undefined

/** The three buttons of the paste notice. */
const PASTE_BUTTONS = ['Copy Entry', 'Open MCP Config', 'Check Again']

/**
 * Runs the paste offer with the learner's presses and records what the window was asked to do.
 * @param options - `presses` the button the learner presses on each notice (none is a dismissed notice); `entryToCopy` what Copy Entry decides; `entriesToCopy` what Copy Entry decides on each press, one per press, before `entryToCopy` answers; `openFailure` what the editor's open throws.
 * @returns What was shown, warned, copied, opened and checked again, in order.
 * @example const offered = await runOffer({ presses: ['Check Again'], entryToCopy: { text: 'T', notice: undefined } })
 */
async function runOffer(options: {
  presses: Press[]
  entryToCopy?: EntryToCopy
  entriesToCopy?: EntryToCopy[]
  openFailure?: Error
}) {
  const presses = [...options.presses]
  const entriesToCopy = [...(options.entriesToCopy ?? [])]
  const shown: Array<{ text: string; actions: string[] }> = []
  const warnings: string[] = []
  const copied: string[] = []
  const opened: string[] = []
  let checks = 0
  await offerAntigravityEntry({
    message: 'THE ENTRY TO PASTE',
    entryToCopy: async () =>
      entriesToCopy.shift() ??
      options.entryToCopy ?? { text: 'THE TEXT', notice: undefined },
    configPath: '/work/learner/.gemini/config/mcp_config.json',
    show: async (text, ...actions) => {
      shown.push({ text, actions })
      // A message without a button is not answered by a press.
      return actions.length === 0 ? undefined : presses.shift()
    },
    warn: async (text) => {
      warnings.push(text)
    },
    copy: async (text) => {
      copied.push(text)
    },
    open: async (path) => {
      if (options.openFailure) throw options.openFailure
      opened.push(path)
    },
    checkAgain: async () => {
      checks += 1
    },
  })
  return { shown, warnings, copied, opened, checks }
}

// Value: protects=a Copy Entry that is refused (the config cannot be read): nothing reaches the clipboard, the refusal is one warning, and the paste notice comes back with its three buttons and no claim that an entry was copied; fails_when=the clipboard receives text, the notice loses a button, or it says "Entry copied."; no_claim=why the copy is refused (the entry-to-copy tests)
test('a refused Copy Entry warns once and shows the paste notice again without claiming a copy', async () => {
  // Arrange / Act
  const offered = await runOffer({
    presses: ['Copy Entry', undefined],
    entryToCopy: { text: undefined, notice: 'THE REFUSAL' },
  })
  // Assert
  assert.deepEqual(offered.copied, [])
  assert.deepEqual(offered.warnings, ['THE REFUSAL'])
  assert.deepEqual(offered.shown, [
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
  ])
})

// Value: protects=the learner whose Copy Entry copied another layout than the notice described: the information message comes, and the notice then comes back with its three buttons and the words for the layout that was copied, not its old words ("Copy Entry copies the whole file"); fails_when=the notice keeps the sentence of the first look after a changed copy; no_claim=what the words say (the entry-to-copy tests)
test('Copy Entry that copied a changed layout brings the notice back with the words for that layout', async () => {
  // Arrange / Act
  const offered = await runOffer({
    presses: ['Copy Entry', undefined],
    entryToCopy: {
      text: 'THE MEMBER',
      notice: 'THE FILE CHANGED',
      message: 'THE ENTRY TO PASTE NOW',
    },
  })
  // Assert
  assert.deepEqual(offered.copied, ['THE MEMBER'])
  assert.deepEqual(offered.shown, [
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
    { text: 'THE FILE CHANGED', actions: [] },
    { text: 'Entry copied. THE ENTRY TO PASTE NOW', actions: PASTE_BUTTONS },
  ])
})

// Value: protects=the words the notice keeps after a Copy Entry of a changed layout: the Open MCP Config pressed next brings the notice back with the new words and not the first look's; fails_when=the notice goes back to the first look's sentence after the next button; no_claim=the information message (the test above)
test('the words for a changed layout stay on the notice after a later press', async () => {
  // Arrange / Act
  const offered = await runOffer({
    presses: ['Copy Entry', 'Open MCP Config', undefined],
    entryToCopy: {
      text: 'THE MEMBER',
      notice: 'THE FILE CHANGED',
      message: 'THE ENTRY TO PASTE NOW',
    },
  })
  // Assert
  assert.deepEqual(
    offered.shown.map(({ text }) => text),
    [
      'THE ENTRY TO PASTE',
      'THE FILE CHANGED',
      'Entry copied. THE ENTRY TO PASTE NOW',
      'Entry copied. THE ENTRY TO PASTE NOW',
    ],
  )
})

// Value: protects=the learner who presses Copy Entry twice while the file changes in between and then changes back: the second press copies the text the notice prepared, so the notice comes back with the notice's own words for it, not the words of the first press's layout (following those would replace the whole file with one member); fails_when=the words of an earlier press stay on the notice after a press that copied another text; no_claim=what the words say (the entry-to-copy tests)
test('each Copy Entry brings the notice back with the words for the text that press copied', async () => {
  // Arrange / Act
  const offered = await runOffer({
    presses: ['Copy Entry', 'Copy Entry', undefined],
    entriesToCopy: [
      {
        text: 'THE MEMBER',
        notice: 'THE FILE CHANGED',
        message: 'THE ENTRY TO PASTE NOW',
      },
      { text: 'THE TEXT', notice: undefined },
    ],
  })
  // Assert
  assert.deepEqual(offered.copied, ['THE MEMBER', 'THE TEXT'])
  assert.deepEqual(
    offered.shown.map(({ text }) => text),
    [
      'THE ENTRY TO PASTE',
      'THE FILE CHANGED',
      'Entry copied. THE ENTRY TO PASTE NOW',
      'Entry copied. THE ENTRY TO PASTE',
    ],
  )
})

// Value: protects=an Open MCP Config the editor cannot carry out: the failure is one warning that names the file, the paste notice comes back with its three buttons, and Check Again still runs the setup again; fails_when=the failure ends the offer without its Check Again button; no_claim=the editor's own reasons for failing
test('a failed Open MCP Config warns once and keeps the three buttons, so Check Again still runs', async () => {
  // Arrange / Act
  const offered = await runOffer({
    presses: ['Open MCP Config', 'Check Again'],
    openFailure: new Error('THE EDITOR COULD NOT OPEN IT'),
  })
  // Assert
  assert.deepEqual(offered.warnings, [
    'Codebook could not open ~/.gemini/config/mcp_config.json: THE EDITOR COULD NOT OPEN IT',
  ])
  assert.deepEqual(offered.shown, [
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
  ])
  assert.equal(offered.checks, 1)
})
