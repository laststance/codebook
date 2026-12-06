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
 * @param options - `presses` the button the learner presses on each notice (none is a dismissed notice); `entryToCopy` what Copy Entry decides; `openFailure` what the editor's open throws.
 * @returns What was shown, warned, copied, opened and checked again, in order.
 * @example const offered = await runOffer({ presses: ['Check Again'], entryToCopy: { text: 'T', notice: undefined } })
 */
async function runOffer(options: {
  presses: Press[]
  entryToCopy?: EntryToCopy
  openFailure?: Error
}) {
  const presses = [...options.presses]
  const shown: Array<{ text: string; actions: string[] }> = []
  const warnings: string[] = []
  const copied: string[] = []
  const opened: string[] = []
  let checks = 0
  await offerAntigravityEntry({
    message: 'THE ENTRY TO PASTE',
    entryToCopy: async () =>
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
