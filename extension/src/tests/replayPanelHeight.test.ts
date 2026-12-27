import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { windowWithStrip, type KeptRecord } from './utils/lowPanelWindow'

for (const [marks, startPx, needPx, hasMarks, expectedPx] of [
  ['without operations', 258, 76, false, 138],
  ['in an editor whose panel is lower', 231, 76, false, 111],
  ['with one line of operation marks', 258, 106, true, 138],
  ['with two lines of operation marks', 258, 134, true, 198],
  ['with marks above a timeline of its own', 231, 166, true, 171],
  ['in a narrow panel', 258, 128, false, 138],
  ['whose controls need more than one step leaves', 258, 199, true, 258],
  // 150 px is also the height of a page nobody laid out yet.
  ['in a panel that passes 150 px on its way', 270, 76, false, 90],
] as const)
  // protects=the recorded application and its source get the third of the window the controls do not need; fails_when=the panel keeps the height it had last, or gets lower than its controls; no_claim=that the editor moves the border by 60 px (measured in the experiment of Cycle 0213).
  test(`the panel a replay ${marks} opened is as low as its controls allow, and as high as before once the replay is closed`, async () => {
    // Arrange
    const { height, ran, showReplay, window } = windowWithStrip(startPx)

    // Act
    showReplay('first', needPx, hasMarks)
    await height.settled()
    const duringPx = window.stripPx
    await height.giveBack(['workbench.action.closePanel'])

    // Assert
    assert.equal(duringPx, expectedPx)
    assert.equal(window.stripPx, startPx)
    assert.equal(window.view, undefined)
    assert.equal(ran.at(-1), 'closePanel')
    assert.equal(height.isOwed(), false)
  })

for (const [layout, arrange] of [
  [
    'editor groups stand one above the other',
    (window: { hasOneRow: boolean }): void => {
      window.hasOneRow = false
    },
  ],
  [
    'the learner opened the panel themselves',
    (window: { isReplaysPanel: boolean }): void => {
      window.isReplaysPanel = false
    },
  ],
] as const)
  // protects=a learner's split or panel changes its size because a replay opened; fails_when=a command goes out without a check of the layout and of who opened the panel; no_claim=what the editor's layout answers.
  test(`nothing changes its height while ${layout}`, async () => {
    // Arrange
    const { height, ran, showReplay, window } = windowWithStrip()
    arrange(window)

    // Act
    showReplay('first', 76)
    await height.settled()
    await height.giveBack()

    // Assert
    assert.deepEqual(ran, [])
    assert.equal(window.stripPx, 258)
  })

for (const [followed, expected] of [
  ['group', ['increaseViewHeight', 'decreaseViewHeight']],
  ['nothing', ['increaseViewHeight']],
] as const)
  // protects=an editor group the learner arranged stays resized, because the editor moved it instead of the panel; fails_when=the step is not taken back, taken back although nothing moved, or followed by another; no_claim=which editors do that.
  test(`a step that moves ${followed === 'group' ? 'an editor group' : 'nothing'} instead of the panel is ${followed === 'group' ? 'taken back once' : 'left alone'}, and no other follows`, async () => {
    // Arrange
    const { height, ran, showReplay, window } = windowWithStrip()
    window.resizes = followed

    // Act
    showReplay('first', 76)
    await height.settled()

    // Assert
    assert.deepEqual(ran, expected)
    assert.equal(window.groupPx, 0)
    assert.equal(height.isOwed(), false)
  })

// protects=the panel jumps at every step, or falls again after the learner made it higher; fails_when=the panel is fitted at each report instead of once for each open, or a second open takes the learner's height for the replay's; no_claim=how often the page reports.
test('a panel the learner made higher during a replay stays as they made it, at later moments, under the next replay and after it', async () => {
  // Arrange
  const { drag, height, showReplay, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()

  // Act
  drag(320)
  showReplay('first', 76)
  await height.settled()
  const laterPx = window.stripPx
  showReplay('second', 76)
  await height.settled()
  const secondPx = window.stripPx
  await height.giveBack()

  // Assert
  assert.equal(laterPx, 320)
  assert.equal(secondPx, 320)
  assert.equal(window.stripPx, 320)
  assert.equal(height.isOwed(), false)
})

for (const [when, neededPx] of [
  ['is lowered for its controls', 76],
  ['gets higher for controls that need more room', 160],
] as const)
  // protects=a learner who drags the panel's border in the moment in which Codebook is about to move it: the panel stays as they made it, also after the replay; fails_when=a step that was chosen before the drag goes out after it, from the learner's height; no_claim=how long an editor needs to answer
  test(`a panel the learner drags while it ${when} stays as they made it`, async () => {
    // Arrange
    const { drag, height, showReplay, window } = windowWithStrip()
    showReplay('first', 76)
    await height.settled()
    const lowPx = window.stripPx
    if (neededPx === 76) {
      await height.giveBack()
      window.onceMoved = (): void => {
        window.oncePaneRead = (): void => drag(320)
      }
    } else window.oncePaneRead = (): void => drag(320)

    // Act
    showReplay(neededPx === 76 ? 'second' : 'first', neededPx)
    await height.settled()
    const duringPx = window.stripPx
    await height.giveBack()

    // Assert
    assert.equal(lowPx, 138)
    assert.equal(duringPx, 320)
    assert.equal(window.stripPx, 320)
    assert.equal(height.isOwed(), false)
  })

for (const [asked, once] of [
  ['the pane above for its height', 'oncePaneRead'],
  ['the editor for its layout', 'onceLayoutRead'],
] as const)
  // Value: protects=a learner who drags the panel's border while the controls of a replay just opened, before Codebook moved anything: the panel stays as they made it, during the replay and after it; fails_when=the height they chose is taken for the one the first step begins at, so the panel goes down from there; no_claim=how long an editor needs to answer
  test(`a panel the learner drags while the first fit asks ${asked} stays as they made it`, async () => {
    // Arrange
    const { drag, height, ran, showReplay, window } = windowWithStrip()
    window[once] = (): void => drag(320)

    // Act
    showReplay('first', 76)
    await height.settled()
    const duringPx = window.stripPx
    await height.giveBack()

    // Assert
    assert.equal(duringPx, 320)
    assert.equal(window.stripPx, 320)
    assert.deepEqual(ran, [])
    assert.equal(window.isReplaysPanel, false)
    assert.equal(height.isOwed(), false)
  })

// protects=a learner who drags the panel's border in the moment after Codebook moved it: the panel stays as they made it; fails_when=their drag reads as another part of the editor that the step had moved, and a step back goes out from their height; no_claim=how soon an editor draws a step
test('a panel the learner drags right after Codebook moved it stays as they made it', async () => {
  // Arrange
  const { drag, height, ran, showReplay, window } = windowWithStrip()
  window.onceMoved = (): void => drag(320)

  // Act
  showReplay('first', 76)
  await height.settled()
  const duringPx = window.stripPx
  await height.giveBack()

  // Assert
  assert.equal(duringPx, 320)
  assert.equal(window.stripPx, 320)
  assert.deepEqual(ran, ['increaseViewHeight'])
  assert.equal(window.isReplaysPanel, false)
})

for (const [end, closing] of [
  ['is left open', []],
  ['closes', ['workbench.action.closePanel']],
] as const)
  // protects=a learner who drags the panel's border while the replay ends: the panel stays open, as high as they made it; fails_when=the height from before the replay is given back, or the panel closed, on what was known before the editor told its layout; no_claim=how long an editor needs to answer
  test(`a panel that ${end} with its replay stays as the learner made it when they drag it while the editor is asked for its layout`, async () => {
    // Arrange
    const { drag, height, ran, showReplay, window } = windowWithStrip()
    showReplay('first', 76)
    await height.settled()
    const ranBefore = ran.length
    window.onceLayoutRead = (): void => drag(320)

    // Act
    await height.giveBack(closing)

    // Assert
    assert.equal(window.stripPx, 320)
    assert.equal(window.view, 'strip')
    assert.equal(ran.length, ranBefore)
    assert.equal(height.isOwed(), false)
  })

// protects=the terminal a learner opens in the moment in which the replay ends; fails_when=the panel closes because the controls stood in front when its end began; no_claim=how long an editor needs to answer
test('a terminal the learner opens while the editor is asked for its layout stays open when the replay ends, as high as before', async () => {
  // Arrange
  const { height, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  window.onceLayoutRead = (): void => show('terminal')

  // Act
  await height.giveBack(['workbench.action.closePanel'])
  await height.settled()

  // Assert
  assert.equal(window.view, 'terminal')
  assert.equal(window.stripPx, 258)
  assert.equal(height.isOwed(), false)
})

// protects=the learner's terminal gets back only half of its height after two replays, or the second replay hides a control; fails_when=the second open takes the height the first one set for the learner's; no_claim=how the second replay is opened.
test('a second replay in the same panel gets the height its own controls need, and closing it gives back the height from before the first', async () => {
  // Arrange
  const { height, showReplay, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()

  // Act
  showReplay('second', 166)
  await height.settled()
  const secondPx = window.stripPx
  await height.giveBack()

  // Assert
  assert.equal(secondPx, 198)
  assert.equal(window.stripPx, 258)
})

// protects=the learner's terminal is lower than it was as soon as they look at it during a replay; fails_when=the height goes back only when the replay's own view is in front; no_claim=what the editor reports when a view is hidden.
test('the terminal the learner puts in front of the controls has the height it had before the replay', async () => {
  // Arrange
  const { height, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()

  // Act
  show('terminal')
  await height.settled()

  // Assert
  assert.equal(window.stripPx, 258)
  assert.equal(window.view, 'terminal')
  assert.equal(height.isOwed(), false)
})

// protects=the learner's terminal opens at the low height of the controls after a replay whose panel they hid, or a letter typed for the chat lands in the panel; fails_when=the replay ends without the way back, the panel stays open, or the keyboard is left anywhere between two batches; no_claim=that nobody sees the panel in between.
test('a panel the learner hid during a replay is hidden after it too, opens at its earlier height, and the chat keeps the keyboard', async () => {
  // Arrange
  const { batches, height, keyboards, showReplay, show, window } =
    windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()
  const whileHiddenPx = window.stripPx,
    [batchesBefore, keyboardsBefore] = [batches.length, keyboards.length]

  // Act
  await height.giveBackAtEnd(['workbench.action.focusAuxiliaryBar'])
  await height.settled()

  // Assert
  assert.equal(whileHiddenPx, 138)
  assert.equal(window.stripPx, 258)
  assert.equal(window.view, undefined)
  assert.deepEqual(batches.slice(batchesBefore), [
    [
      'codebook.observedMoments.focus',
      'workbench.action.decreaseViewHeight',
      'workbench.action.decreaseViewHeight',
      'workbench.action.closePanel',
      'workbench.action.focusAuxiliaryBar',
    ],
  ])
  assert.deepEqual(keyboards.slice(keyboardsBefore), ['chat'])
  assert.equal(height.isOwed(), false)
})

// protects=a terminal grows by the same steps at every end that follows; fails_when=the steps are sent again before a height proved them; no_claim=how often an end is announced.
test('a height that was given back to a hidden panel is not given back twice', async () => {
  // Arrange: as the panel is shown for the steps, its page still answers with the low height.
  const { height, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  window.isPageSlow = true

  // Act
  await height.giveBackAtEnd([])
  await height.giveBackAtEnd([])
  show('terminal')
  await height.settled()

  // Assert
  assert.equal(window.stripPx, 258)
})

// protects=the learner's own panel closes at the end of a replay, because Codebook took it for hidden; fails_when=a panel that shows the controls at the side still counts as the low one; no_claim=how the editor moves a panel.
test('a panel the learner moved to the side during a replay is not closed at its end', async () => {
  // Arrange
  const { height, ran, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()

  // Act: Move Panel Right opens the panel with the view that was in it last.
  window.isAtSide = true
  window.resizes = 'nothing'
  window.stripPx = 900
  show('strip')
  await height.settled()
  await height.giveBackAtEnd([])

  // Assert
  assert.equal(ran.includes('closePanel'), false)
  assert.equal(window.view, 'strip')
  assert.equal(window.stripPx, 900)
})

// protects=the terminal is low as long as the replay is open; fails_when=nothing looks at the pane above when the panel opens again; no_claim=how soon an editor draws it.
test('a terminal the learner opens after they hid the controls is at once as high as before the replay', async () => {
  // Arrange
  const { height, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()

  // Act
  show('terminal')
  await height.settled()

  // Assert
  assert.equal(window.stripPx, 258)
  assert.equal(height.isOwed(), false)
})

for (const [when, arrange] of [
  [
    'after they hid the controls',
    async ({
      height,
      show,
    }: ReturnType<typeof windowWithStrip>): Promise<void> => {
      show(undefined)
      await height.settled()
      show('terminal')
      await height.settled()
    },
  ],
  [
    'while another tab covered the replay’s application',
    async ({
      coverPane,
      height,
      show,
    }: ReturnType<typeof windowWithStrip>): Promise<void> => {
      coverPane(true)
      show('terminal')
      await height.settled()
    },
  ],
] as const)
  // protects=the way back is added to a height the learner chose; fails_when=steps go back without a look at the height the panel has now; no_claim=who dragged the border.
  test(`a terminal the learner made 300 px high ${when} is 300 px high after the replay`, async () => {
    // Arrange
    const window = windowWithStrip()
    window.showReplay('first', 76)
    await window.height.settled()
    await arrange(window)

    // Act
    window.drag(300)
    window.coverPane(false)
    await window.height.settled()
    await window.height.giveBackAtEnd([])

    // Assert
    assert.equal(window.window.stripPx, 300)
    assert.equal(window.height.isOwed(), false)
  })

// protects=a terminal the learner made higher grows by a step more, because the pane above answered with the height it had before; fails_when=a pane that just came back is asked at once; no_claim=how long an editor needs to lay a pane out (not measured).
test('a terminal the learner made 300 px high behind a covered application stays so while that application is still drawn at its old height', async () => {
  // Arrange
  const { coverPane, drag, height, ran, showReplay, show, window } =
    windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  coverPane(true)
  show('terminal')
  drag(300)
  await height.settled()
  const ranBefore = ran.length

  // Act
  window.isPaneSlow = true
  coverPane(false)
  await waitUntil(() => !height.isOwed(), 'the height to be the learner’s')

  // Assert
  assert.equal(window.stripPx, 300)
  assert.equal(ran.length, ranBefore)
})

// protects=a terminal opened under a covered application stays low; fails_when=the pane is asked only at the moment the strip is hidden; no_claim=which tab covers it.
test('a terminal opened while another tab covers the replay’s application gets its height once that tab is gone', async () => {
  // Arrange
  const { coverPane, height, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  coverPane(true)
  show('terminal')
  await height.settled()
  const whileCoveredPx = window.stripPx

  // Act
  coverPane(false)
  await height.settled()

  // Assert
  assert.equal(whileCoveredPx, 138)
  assert.equal(window.stripPx, 258)
})

// protects=the way back is spent on a panel that is not drawn, and the terminal stays low for good; fails_when=the old size a hidden page answers with counts as the panel's; no_claim=that a page answers while it is hidden (seen in Chrome).
test('controls that answer while they are hidden change nothing, and the terminal still gets its height', async () => {
  // Arrange
  const { endReplay, height, kept, ran, showReplay, show, window } =
    windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()
  const ranBefore = ran.length

  // Act: the chat's keyboard has no known way back, and the replay is left.
  endReplay()
  await height.giveBackAtEnd('unknown')
  await height.giveBack()
  const recordAtEnd = kept.record,
    ranAtEnd = ran.length
  show('terminal')
  await height.settled()

  // Assert
  assert.deepEqual(recordAtEnd, { beforePx: 258, setPx: 138, steps: 2 })
  assert.equal(ranAtEnd, ranBefore)
  assert.equal(window.stripPx, 258)
})

// protects=a terminal of the learner's gets higher because an old replay still waited; fails_when=the record of an earlier window is used without a look at the panel; no_claim=what the learner did in between.
test('the record of an earlier window adds nothing to the terminal the learner has now', async () => {
  // Arrange: a window ended with its low panel hidden, and the learner's terminal is 300 px high now.
  const earlier = windowWithStrip()
  earlier.showReplay('first', 76)
  await earlier.height.settled()
  const { height, showReplay, show, window } = windowWithStrip(
    300,
    earlier.kept,
  )
  window.isReplaysPanel = false

  // Act
  showReplay('second', 76)
  await height.settled()
  show('terminal')
  await height.settled()

  // Assert
  assert.equal(window.stripPx, 300)
  assert.equal(height.isOwed(), false)
})

// protects=the terminal stays low for good after a replay that was closed from a floating window; fails_when=the record goes although no height proved the steps; no_claim=in which windows an editor refuses to resize.
test('a close whose steps moved nothing keeps the way back, and the controls give it when they are shown again', async () => {
  // Arrange
  const { endReplay, height, kept, showReplay, show, window } =
    windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  window.resizes = 'nothing'

  // Act
  await height.giveBack(['workbench.action.closePanel'])
  endReplay()
  const [closedPx, recordAfterClose] = [window.stripPx, kept.record]
  window.resizes = 'panel'
  show('strip')
  await height.settled()

  // Assert
  assert.equal(closedPx, 138)
  assert.deepEqual(recordAfterClose, {
    beforePx: 258,
    setPx: 138,
    steps: 2,
    isSentBack: true,
  })
  assert.equal(window.stripPx, 258)
  assert.equal(kept.record, undefined)
})

// protects=the terminal stays low for good when a replay ends in a panel that stays open beside a floating window; fails_when=the record goes with steps that moved nothing; no_claim=when the page of the controls reports next.
test('a panel that stays open and did not follow the way back gets its earlier height at the next look at the controls', async () => {
  // Arrange
  const { endReplay, height, showReplay, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  window.resizes = 'nothing'

  // Act
  await height.giveBackAtEnd('unknown')
  const atEndPx = window.stripPx
  window.resizes = 'panel'
  endReplay()
  await height.settled()

  // Assert
  assert.equal(atEndPx, 138)
  assert.equal(window.stripPx, 258)
  assert.equal(height.isOwed(), false)
})

// protects=the next run leaves a replay's panel open in the learner's way, because the editor had no room for its earlier height; fails_when=a height the steps back led to counts as the learner's; no_claim=how high an editor lets its panel get.
test('a panel the editor cannot raise as far as before stays the replay’s', async () => {
  // Arrange
  const { endReplay, height, kept, showReplay, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  window.mostPx = 218

  // Act
  await height.giveBackAtEnd('unknown')
  endReplay()
  await height.settled()

  // Assert
  assert.equal(window.stripPx, 218)
  assert.equal(window.isReplaysPanel, true)
  assert.equal(kept.record, undefined)
})

// protects=a second replay gives back a height that went back already; fails_when=the record stays after the panel was seen at its earlier height; no_claim=when the panel is shown next.
test('the way back ends once the controls are seen at the earlier height again', async () => {
  // Arrange
  const { endReplay, height, kept, showReplay, show, window } =
    windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  await height.giveBack(['workbench.action.closePanel'])
  endReplay()
  await height.settled()

  // Act
  show('strip')
  await height.settled()

  // Assert
  assert.equal(window.stripPx, 258)
  assert.equal(kept.record, undefined)
})

// protects=the learner's terminal closes at the end of a replay, or gets a height nobody proved; fails_when=a pane of a window with another height still counts; no_claim=how a window is resized.
test('a window that got higher while the panel was hidden leaves the height to the controls', async () => {
  // Arrange
  const { endReplay, height, ran, resizeWindow, showReplay, show, window } =
    windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()
  resizeWindow(200)
  await height.settled()
  const ranBefore = ran.length

  // Act
  await height.giveBackAtEnd([])
  const [atEndPx, ranAtEnd] = [window.stripPx, ran.length]
  endReplay()
  show('strip')
  await height.settled()

  // Assert
  assert.equal(atEndPx, 138)
  assert.equal(ranAtEnd, ranBefore)
  assert.equal(window.stripPx, 258)
})

for (const [when, openTerminal] of [
  [
    'while another tab covers the replay’s application',
    async ({
      coverPane,
      height,
      resizeWindow,
      show,
    }: ReturnType<typeof windowWithStrip>): Promise<void> => {
      coverPane(true)
      show('terminal')
      await height.settled()
      resizeWindow(171)
      coverPane(false)
    },
  ],
  [
    'after they hid the controls and another tab covered the replay’s application',
    async ({
      coverPane,
      height,
      resizeWindow,
      show,
    }: ReturnType<typeof windowWithStrip>): Promise<void> => {
      show(undefined)
      await height.settled()
      coverPane(true)
      show('terminal')
      await height.settled()
      resizeWindow(171)
      coverPane(false)
    },
  ],
  [
    'where the editor resizes nothing for Codebook',
    async ({
      height,
      resizeWindow,
      show,
      window,
    }: ReturnType<typeof windowWithStrip>): Promise<void> => {
      window.resizes = 'nothing'
      show('terminal')
      await height.settled()
      window.resizes = 'panel'
      resizeWindow(171)
    },
  ],
  [
    'right before the window gets higher',
    async ({
      resizeWindow,
      show,
    }: ReturnType<typeof windowWithStrip>): Promise<void> => {
      show('terminal')
      resizeWindow(171)
    },
  ],
] as const)
  // protects=the terminal a learner works in is replaced by the controls and closed when the replay ends; fails_when=a window that got higher by as much as the low panel takes reads as a hidden panel, also before anybody looked at the pane since the terminal came; no_claim=how a window is resized
  test(`a terminal the learner opens ${when} stays open at the end of the replay after the window got higher by the height of the panel`, async () => {
    // Arrange
    const opened = windowWithStrip(),
      { endReplay, height, kept, show, window } = opened
    opened.showReplay('first', 76)
    await height.settled()

    // Act
    await openTerminal(opened)
    await height.settled()
    await height.giveBackAtEnd([])
    const atEnd = { view: window.view, stripPx: window.stripPx },
      owed = kept.record
    endReplay()
    show('strip')
    await height.settled()

    // Assert: the height stays owed, and the controls give it when they are shown again.
    assert.deepEqual(atEnd, { view: 'terminal', stripPx: 138 })
    assert.deepEqual(owed, { beforePx: 258, setPx: 138, steps: 2 })
    assert.equal(window.view, 'strip')
    assert.equal(window.stripPx, 258)
  })

// protects=the same terminal where a page cannot tell how high its window is, once the pane above was covered; fails_when=only the window's own height keeps a covered pane from proving a hidden panel; no_claim=in which editor a page does not know its window
test('a terminal opened under a covered application stays open at the end of the replay also when nobody can tell that the window got higher', async () => {
  // Arrange
  const { coverPane, height, resizeWindow, showReplay, show, window } =
    windowWithStrip()
  window.isWindowTold = false
  showReplay('first', 76)
  await height.settled()

  // Act
  coverPane(true)
  show('terminal')
  await height.settled()
  resizeWindow(171)
  coverPane(false)
  await height.settled()
  await height.giveBackAtEnd([])

  // Assert
  assert.equal(window.view, 'terminal')
  assert.equal(window.stripPx, 138)
})

// Value: protects=a learner's terminal after a replay in a window they made lower while the panel was hidden: the controls give it its earlier height when they are shown again; fails_when=a lower window reads as a height the learner gave the panel, so the way back is dropped and the terminal stays low for good; no_claim=how a window is resized
test('a window that got lower while the panel was hidden leaves the height to the controls', async () => {
  // Arrange
  const { endReplay, height, resizeWindow, showReplay, show, window } =
    windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()

  // Act
  resizeWindow(-90)
  await height.settled()
  await height.giveBackAtEnd([])
  const atEndPx = window.stripPx
  endReplay()
  show('strip')
  await height.settled()

  // Assert
  assert.equal(atEndPx, 138)
  assert.equal(window.stripPx, 258)
})

// protects=a learner who hides the controls while the application is busy with its new height: the terminal opens as high as before; fails_when=one question the page missed counts as a covered application, and the height stays owed; no_claim=how long a page is busy
test('a panel the learner hides while the replay’s application is too busy to answer once still opens at its earlier height', async () => {
  // Arrange
  const { height, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  window.isPaneCovered = true
  window.oncePaneRead = (): void => {
    window.isPaneCovered = false
  }

  // Act
  show(undefined)
  await height.settled()
  await height.giveBackAtEnd([])

  // Assert
  assert.equal(window.view, undefined)
  assert.equal(window.stripPx, 258)
  assert.equal(height.isOwed(), false)
})

// protects=a learner who hides the controls after the application was silent for a moment finds a low terminal after the replay; fails_when=a pane that did not answer once is never watched again although the controls stand below it; no_claim=why a page is silent
test('a panel the learner hides after the replay’s application did not answer once still opens at its earlier height', async () => {
  // Arrange
  const { height, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  window.isPaneCovered = true
  height.notePaneHeight()
  await height.settled()
  window.isPaneCovered = false

  // Act: the controls draw the next moment, and the learner hides them.
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()
  await height.giveBackAtEnd([])

  // Assert
  assert.equal(window.view, undefined)
  assert.equal(window.stripPx, 258)
  assert.equal(height.isOwed(), false)
})

// protects=the terminal is low for good, and the panel stays open, after the learner maximized the panel for a look; fails_when=each height on the way counts as the learner's choice; no_claim=how an editor maximizes a panel.
test('a panel that was maximized for a moment during a replay still gets its earlier height at the end', async () => {
  // Arrange
  const { drag, height, showReplay, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()

  // Act
  drag(900)
  drag(138)
  await height.settled()
  await height.giveBack(['workbench.action.closePanel'])

  // Assert
  assert.equal(window.stripPx, 258)
  assert.equal(window.view, undefined)
})

// protects=the way back is dropped, or the learner's panel closes, because a new pane is drawn at another height; fails_when=the height of an earlier pane still counts; no_claim=when the replay's application gets a new pane.
test('another pane above the panel says nothing until it stood beside the low controls', async () => {
  // Arrange
  const { height, kept, ran, resizeWindow, showReplay, show, window } =
    windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()
  const ranBefore = ran.length

  // Act
  height.forgetPane()
  resizeWindow(-90)
  await height.settled()
  await height.giveBackAtEnd([])

  // Assert
  assert.equal(ran.length, ranBefore)
  assert.equal(window.stripPx, 138)
  assert.deepEqual(kept.record, { beforePx: 258, setPx: 138, steps: 2 })
})

// protects=a height the learner chose is changed because the panel was hidden before; fails_when=a pane that got lower by another amount than the low panel is followed by a step; no_claim=that a window which got lower is told apart from it.
test('a panel that comes back at another height than the low one is left as it is', async () => {
  // Arrange
  const { height, ran, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()
  const ranBefore = ran.length

  // Act
  window.stripPx = 200
  show('terminal')
  await height.settled()
  await height.giveBackAtEnd([])

  // Assert
  assert.equal(window.stripPx, 200)
  assert.equal(ran.length, ranBefore)
  assert.equal(height.isOwed(), false)
})

// protects=the terminal is one step too low for good when the learner hides the panel as it is getting lower; fails_when=the way back of the step under way is dropped with the hidden controls; no_claim=how fast a learner is.
test('a panel hidden in the middle of a step opens as high as before', async () => {
  // Arrange: the learner's key comes before the page told of the step.
  const { height, kept, showReplay, show, window } = windowWithStrip()
  window.onceMoved = (): void => show(undefined)

  // Act
  showReplay('first', 76)
  await height.settled()
  await height.settled()
  const recordWhileHidden = kept.record
  show('terminal')
  await height.settled()

  // Assert
  assert.deepEqual(recordWhileHidden, { beforePx: 258, setPx: 198, steps: 1 })
  assert.equal(window.stripPx, 258)
})

// protects=a control is cut at the panel's lower edge after the learner made the panel narrower; fails_when=the panel is fitted once for each open whatever its controls need later; no_claim=what the controls need at a width (measured in Chrome).
test('a low panel gets one step higher when its controls need more room later, and the terminal still opens as high as before', async () => {
  // Arrange
  const { height, showReplay, window } = windowWithStrip(231)
  showReplay('first', 76)
  await height.settled()
  const widePx = window.stripPx

  // Act
  showReplay('first', 128)
  await height.settled()
  const narrowPx = window.stripPx
  showReplay('first', 76)
  await height.settled()
  const wideAgainPx = window.stripPx
  await height.giveBack(['workbench.action.closePanel'])

  // Assert
  assert.equal(widePx, 111)
  assert.equal(narrowPx, 171)
  assert.equal(wideAgainPx, 171)
  assert.equal(window.stripPx, 231)
})

// protects=the next replay is not fitted and the next run leaves its panel open, because Codebook took its own steps for the learner's; fails_when=the way back counts as over before the page told of the last step; no_claim=how many reports an editor sends.
test('reports of the steps back that arrive one by one do not make the panel the learner’s', async () => {
  // Arrange
  const { endReplay, height, kept, showReplay, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  window.isPageSlow = true

  // Act
  endReplay()
  await waitUntil(
    () => window.stripPx === 258 && kept.record === undefined,
    'the earlier height',
  )
  await height.settled()

  // Assert
  assert.equal(window.isReplaysPanel, true)
})

// protects=the next run closes a panel the learner arranged for themselves; fails_when=a panel that a reload brought back stays the replay's whatever its height; no_claim=what an editor restores.
test('a panel a reload brought back is the learner’s once it stands at another height than the replay left it at', async () => {
  // Arrange
  const before = windowWithStrip()
  before.showReplay('first', 76)
  await before.height.settled()

  // Act
  const after = windowWithStrip(340, before.kept)
  after.showReplay('first', 76)
  await after.height.settled()

  // Assert
  assert.equal(after.window.isReplaysPanel, false)
  assert.equal(after.window.stripPx, 340)
})

// protects=the replay's panel keeps a third of the window after a reload, and no run closes it; fails_when=a way back that was kept for a step the ended window never took makes the panel the learner's; no_claim=when a window ends.
test('a panel whose window ended before the first step is fitted again after the reload', async () => {
  // Arrange
  const { height, showReplay, window } = windowWithStrip(258, {
    record: { beforePx: 258, setPx: 198, steps: 1 },
  })

  // Act
  showReplay('first', 76)
  await height.settled()

  // Assert
  assert.equal(window.isReplaysPanel, true)
  assert.equal(window.stripPx, 138)
})

for (const [stands, setPx, expectedPx] of [
  ['the height the controls had', 138, 258],
  ['another height', 200, 200],
] as const)
  // protects=the learner's terminal stays low after a window that ended in the middle of a replay, or a panel they arranged since changes; fails_when=the record is not kept, or used without a look at the panel; no_claim=how a window ends.
  test(`after a reload, a panel that stands at ${stands} ${expectedPx === 258 ? 'gets its earlier height back' : 'stays as it is'}`, async () => {
    // Arrange
    const before = windowWithStrip()
    before.showReplay('first', 76)
    await before.height.settled()
    const after = windowWithStrip(setPx, before.kept)
    after.window.replay = 'over'

    // Act
    after.drag(setPx)
    await after.height.settled()

    // Assert
    assert.equal(after.window.stripPx, expectedPx)
  })

// protects=a run that starts closes the panel in the middle of a step, and the next panel opens lower than the learner left it; fails_when=the end of a replay does not wait for the step under way; no_claim=who ends the replay.
test('a replay that ends while the panel is still getting lower gives back every step that was taken', async () => {
  // Arrange
  const { height, showReplay, window } = windowWithStrip()

  // Act
  showReplay('first', 76)
  window.replay = 'leaving'
  await height.giveBack(['workbench.action.closePanel'])

  // Assert
  assert.equal(window.stripPx, 258)
  assert.equal(window.view, undefined)
  assert.equal(height.isOwed(), false)
})

// protects=the controls of a replay hidden behind the terminal push the terminal down; fails_when=steps go on after another view came in front; no_claim=how fast the learner is.
test('a panel stops getting lower once another view is in front of it', async () => {
  // Arrange
  const { height, showReplay, show, window } = windowWithStrip(498)

  // Act
  showReplay('first', 76)
  await waitUntil(() => window.stripPx < 498, 'the first step')
  show('terminal')
  await height.settled()

  // Assert
  assert.equal(window.stripPx, 498)
  assert.equal(window.view, 'terminal')
})

// protects=the way back goes to a height an unfinished page reported; fails_when=the 300 × 150 px of an iframe nobody laid out count as the learner's height; no_claim=how long an editor needs to lay a view out.
test('a page that reports before the editor laid it out changes nothing', async () => {
  // Arrange
  const { drag, height, kept, showReplay, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()

  // Act: the editor makes the page anew.
  height.forgetStrip()
  height.noteStrip({
    heightPx: 150,
    widthPx: 300,
    replay: { open: 'second', neededPx: 76, roomyPx: 98, limitPx: 145 },
  })
  await height.settled()
  height.noteStrip({ heightPx: 0, widthPx: 0 })
  await height.settled()
  drag(window.stripPx)

  // Assert
  assert.equal(window.stripPx, 138)
  assert.deepEqual(kept.record, { beforePx: 258, setPx: 138, steps: 2 })
})

// protects=a terminal stays low after a reload because its height is that of an unfinished page; fails_when=every page of 150 px counts as one nobody laid out; no_claim=how often a panel has that height.
test('a low panel of 150 px gets its earlier height back after a reload', async () => {
  // Arrange: with marks of operations, a panel of 270 px is fitted to 150 px.
  const before = windowWithStrip(270)
  before.showReplay('first', 106, true)
  await before.height.settled()
  const lowPx = before.window.stripPx

  // Act
  const after = windowWithStrip(lowPx, before.kept)
  after.endReplay()
  await after.height.settled()

  // Assert
  assert.equal(lowPx, 150)
  assert.equal(after.window.stripPx, 270)
})

// protects=the next replay's panel keeps a third of the window, because an earlier one still waited to give a height back; fails_when=a panel a replay just opened counts as the learner's; no_claim=how the learner hid the panel.
test('a replay that opens the panel at a height the learner chose meanwhile fits it again, and gives that height back', async () => {
  // Arrange: the learner hid the panel, and dragged it to 300 px with their terminal in it.
  const { drag, height, showReplay, show, window } = windowWithStrip()
  showReplay('first', 76)
  await height.settled()
  show(undefined)
  await height.settled()

  // Act
  window.view = 'strip'
  window.isReplaysPanel = true
  height.noteClaimed()
  drag(300)
  await height.settled()
  const duringPx = window.stripPx
  await height.giveBack()

  // Assert
  assert.equal(duringPx, 120)
  assert.equal(window.stripPx, 300)
})

// protects=a window that ends between a step and its proof leaves the learner's terminal low; fails_when=the way back is kept only once the step is proven; no_claim=how an editor ends.
test('the way back is known before the first step moves the panel', async () => {
  // Arrange
  const { height, kept, showReplay, window } = windowWithStrip()
  const seen: KeptRecord[] = []
  let atStart = window.stripPx
  Object.defineProperty(window, 'stripPx', {
    get: () => atStart,
    set: (value: number) => {
      seen.push(kept.record)
      atStart = value
    },
  })

  // Act
  showReplay('first', 76)
  await height.settled()

  // Assert
  assert.deepEqual(seen, [
    { beforePx: 258, setPx: 198, steps: 1 },
    { beforePx: 258, setPx: 138, steps: 2 },
  ])
})

// protects=a panel the learner made higher after a reload, while its controls had no replay to show, gets low again under the next replay; fails_when=the claim that outlives a reload is trusted whatever happened to the panel since; no_claim=what an editor restores.
test('a panel the learner resized while no replay was shown stays as they made it under the next replay', async () => {
  // Arrange: the editor brought the panel back after a reload.
  const { drag, height, showReplay, window } = windowWithStrip()
  window.replay = 'over'
  drag(258)
  drag(320)

  // Act
  window.replay = 'shown'
  showReplay('first', 76)
  await height.settled()

  // Assert
  assert.equal(window.stripPx, 320)
  assert.equal(height.isOwed(), false)
})
