import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { ReplayBottomPanel } from '../studyWorkspace/replayBottomPanel'

/**
 * Makes a panel under a pane of 800 px whose heights a test sets, with the replay's view hidden.
 * @param kept - What the workspace keeps for the window after a reload; pass one window's to the next.
 */
function panelUnderPane(kept = { claim: false }) {
  const pane: { height: number | undefined; silentAnswers: number } = {
    height: 800,
    silentAnswers: 0,
  }
  let isShown = false
  const panel = new ReplayBottomPanel({
    isShown: () => isShown,
    hasPane: () => pane.height !== undefined,
    readPaneHeight: async () => {
      if (pane.silentAnswers > 0) {
        pane.silentAnswers -= 1
        await delay(5)
        return undefined
      }
      return pane.height
    },
    hasKeptClaim: () => kept.claim,
    keepClaim: (isReplays) => {
      kept.claim = isReplays
    },
    heightSettled: async () => undefined,
    claimed: () => undefined,
  })
  return {
    kept,
    pane,
    panel,
    /** Shows the replay's view, which leaves the pane at `height`. */
    show: (height: number) => async (): Promise<void> => {
      isShown = true
      pane.height = height
    },
    hide: (): void => {
      isShown = false
    },
  }
}

// protects=the panel a replay opened stays open under every later run.
test('a panel whose opening made the pane above lower is the replay’s', async () => {
  // Arrange
  const { panel, show } = panelUnderPane()

  // Act
  await panel.reveal(show(540))
  await waitUntil(() => panel.isStillReplays(), 'the proof')

  // Assert
  assert.equal(await panel.isStillReplays(), true)
})

// protects=the panel stays after the replay, because the pane's document was still loading, or was replaced, when it was asked for its height (the first native check kept the panel).
test('a pane whose document answers only later still proves the replay’s panel', async () => {
  // Arrange
  const { panel, pane, show } = panelUnderPane()
  pane.silentAnswers = 3

  // Act
  await panel.reveal(show(540))
  await waitUntil(() => panel.isStillReplays(), 'the proof')

  // Assert
  assert.equal(await panel.isStillReplays(), true)
})

// protects=a replay whose Application the learner closed waits for a pane that cannot answer.
test('without a pane above, the controls are shown at once and the panel is not claimed', async () => {
  // Arrange
  const { panel, pane, show } = panelUnderPane()
  pane.height = undefined
  const askedAtMs = performance.now()

  // Act
  await panel.reveal(async () => {
    await show(540)()
    pane.height = undefined
  })

  // Assert
  assert.equal(performance.now() - askedAtMs < 200, true)
  assert.equal(await panel.isStillReplays(), false)
})

// protects=the panel the learner opened for a terminal closes at a run, because a replay once showed its controls there.
test('a panel that stood open before the replay is never the replay’s', async () => {
  // Arrange
  const { panel, show } = panelUnderPane()

  // Act
  await panel.reveal(show(800))
  await delay(1_000)

  // Assert
  assert.equal(await panel.isStillReplays(), false)
})

for (const touch of [
  'dragged its border',
  'put another view in front',
  'closed it and opened it again',
] as const)
  // protects=a panel the learner arranged for themselves closes at the next run.
  test(`a replay’s panel becomes the learner’s once they ${touch}`, async () => {
    // Arrange
    const { panel, pane, show, hide } = panelUnderPane()
    await panel.reveal(show(540))
    await waitUntil(() => panel.isStillReplays(), 'the proof')

    // Act
    if (touch === 'dragged its border') pane.height = 480
    else {
      hide()
      panel.forget()
      if (touch === 'closed it and opened it again') await show(540)()
    }

    // Assert
    assert.equal(await panel.isStillReplays(), false)
  })

// protects=a proof that comes after the learner hid the panel claims the panel they opened next.
test('a proof that comes late claims nothing after the view was hidden', async () => {
  // Arrange
  const { panel, pane, show, hide } = panelUnderPane()
  await panel.reveal(async () => {
    await show(540)()
    pane.height = 800
  })

  // Act
  hide()
  panel.forget()
  await show(540)()
  await delay(300)

  // Assert
  assert.equal(await panel.isStillReplays(), false)
})

/** Makes a window whose replay opened the panel, and says what the workspace keeps of it for a reload. */
async function windowWithReplaysPanel() {
  const window = panelUnderPane()
  await window.panel.reveal(window.show(540))
  await waitUntil(() => window.panel.isStillReplays(), 'the proof')
  return window
}

// protects=the panel of a replay takes a third of the window from the next run after a window reload, because no replay of this window opened it (seen natively).
test('a replay’s panel that a window reload brings back is still the replay’s', async () => {
  // Arrange
  const { kept } = await windowWithReplaysPanel()
  const { panel, show } = panelUnderPane(kept)

  // Act
  await show(540)()
  panel.noteFirstShown()

  // Assert
  assert.equal(await panel.isStillReplays(), true)
})

for (const [learner, arrange] of [
  [
    'had opened themselves before the reload',
    async () => {
      const { panel, show } = panelUnderPane()
      await show(540)()
      panel.noteFirstShown()
      return panel
    },
  ],
  [
    'had resized before the reload',
    async () => {
      const before = await windowWithReplaysPanel()
      before.pane.height = 480
      await before.panel.isStillReplays()
      const { panel, show } = panelUnderPane(before.kept)
      await show(480)()
      panel.noteFirstShown()
      return panel
    },
  ],
  [
    'opens after a run found it hidden',
    async () => {
      const { kept } = await windowWithReplaysPanel()
      const { panel, show } = panelUnderPane(kept)
      await panel.isStillReplays()
      await show(540)()
      panel.noteFirstShown()
      return panel
    },
  ],
  [
    'works in after the reload',
    async () => {
      const { kept } = await windowWithReplaysPanel()
      const { panel, show } = panelUnderPane(kept)
      await show(540)()
      panel.noteFirstShown()
      panel.yieldRestored()
      return panel
    },
  ],
] as const)
  // protects=a bottom panel the learner opened closes at a run because the window was reloaded (goal version 16 leaves it open).
  test(`a panel the learner ${learner} is not the replay’s`, async () => {
    // Arrange, Act
    const panel = await arrange()

    // Assert
    assert.equal(await panel.isStillReplays(), false)
  })
