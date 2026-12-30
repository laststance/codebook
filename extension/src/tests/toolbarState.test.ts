import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readToolbarStateInExtension } from '../runtimeSupport/utils/toolbarState'

/** The tab in front of window 1, over which the button is asked for. */
const FRONT_TAB = 7

/** The functions of a made-up extension, whose button is on and opens nothing; `more` stands in their place. */
const extensionWith = (more: Record<string, unknown> = {}) => ({
  tabs: {
    query: async ({ active, windowId }: Record<string, unknown>) =>
      active === true && windowId === 1 ? [{ id: FRONT_TAB }] : [],
  },
  action: {
    isEnabled: async () => true,
    getPopup: async () => '',
  },
  ...more,
})

/** Asks for the button's state as the extension's own page does. @param windowId - The window of the run's page. */
async function stateOf(
  extension: Record<string, unknown>,
  windowId = 1,
): ReturnType<typeof readToolbarStateInExtension> {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  Reflect.set(globalThis, 'chrome', extension)
  try {
    return await readToolbarStateInExtension(windowId)
  } finally {
    if (original) Object.defineProperty(globalThis, 'chrome', original)
    else Reflect.deleteProperty(globalThis, 'chrome')
  }
}

// Value: protects=a button that is on and opens nothing is pressed: neither a missing permission for side panels nor one for rules is read as something in the way; fails_when=an extension without `sidePanel` cannot be asked, or a plain button is told as one that rules switch on; no_claim=the press (extensionToolbarRealChrome)
test('a plain button reads as on, without a popup, a side panel or rules', async () => {
  // Act
  const state = await stateOf(extensionWith())

  // Assert
  assert.deepEqual(state, {
    isEnabled: true,
    mayBeOnByRules: false,
    popup: '',
    opensPanel: false,
  })
})

// Value: protects=a run never answers for the button of another window: without a tab in front of its own the state is not known; fails_when=another window's tab is asked for, or the button reads as on; no_claim=how a window comes to have no tab in front
test('a window without a tab in front has no state of the button', async () => {
  // Act
  const state = await stateOf(extensionWith(), 2)

  // Assert
  assert.equal(state, undefined)
})

// Value: protects=an extension that switches its button off, or gives it a popup, for the page in front alone is found out before the press; fails_when=the button is asked for in general, or for another tab, and reads as one that can be pressed; no_claim=the refusals (extensionToolbarRealChrome)
test('a button that is off, or that has a popup, for the tab in front alone is told as such', async () => {
  // Arrange
  const offHere = extensionWith({
    action: {
      isEnabled: async (tabId: number) => tabId !== FRONT_TAB,
      getPopup: async () => '',
    },
  })
  const popupHere = extensionWith({
    action: {
      isEnabled: async () => true,
      getPopup: async ({ tabId }: { tabId: number }) =>
        tabId === FRONT_TAB ? 'notes.html' : '',
    },
  })

  // Act
  const states = [await stateOf(offHere), await stateOf(popupHere)]

  // Assert
  assert.deepEqual(
    states.map((state) => [state?.isEnabled, state?.popup]),
    [
      [false, ''],
      [true, 'notes.html'],
    ],
  )
})

// Value: protects=a button that opens the side panel is not pressed as if the extension heard of it, and one beside a side panel that opens otherwise is; fails_when=the behavior is not asked for, or every extension with a side panel is refused; no_claim=what the panel shows
test('a side panel is told only where the button opens it', async () => {
  // Arrange
  const withPanel = (openPanelOnActionClick: boolean) =>
    extensionWith({
      sidePanel: { getPanelBehavior: async () => ({ openPanelOnActionClick }) },
    })

  // Act
  const states = [
    await stateOf(withPanel(true)),
    await stateOf(withPanel(false)),
  ]

  // Assert
  assert.deepEqual(
    states.map((state) => state?.opensPanel),
    [true, false],
  )
})

// Value: protects=a button that is off by the extension's word and may be on by its rules is told as unsure, so that the run presses it and says so; fails_when=it reads as switched off for good; no_claim=which pages the rules name
test('a button of an extension with rules may be on although it reads as off', async () => {
  // Act
  const state = await stateOf(
    extensionWith({
      declarativeContent: {},
      action: { isEnabled: async () => false, getPopup: async () => '' },
    }),
  )

  // Assert
  assert.deepEqual([state?.isEnabled, state?.mayBeOnByRules], [false, true])
})
