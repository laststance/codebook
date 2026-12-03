/**
 * {@link SourceShowEcho}: how a placement tells the editor's echo of its source show from the learner's focus change, as each change arrives (Cycle 0159, Cycle 0158 Task 26).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SourceShowEcho,
  type SourceShowEchoHost,
} from '../studyWorkspace/sourceShowEcho'

/** The source's column in every test: the Study layout's second group. */
const SOURCE_COLUMN = 2

/** What a test sets of the window the echo reads. */
interface EchoWindow {
  /** The column of the active group. */
  activeColumn: number
  /** Whether the active group shows one of the Study's own panes in front. */
  ownPaneInFront: boolean
  /** Whether the source holds the keyboard with the placement's selection. */
  sourceFocused: boolean
  /** Whether showing the source again gives it the keyboard. */
  showGivesKeyboard: boolean
  /** What happens in the window while the source is shown again, before the show gives it the keyboard. */
  duringShow?: () => void
}

/**
 * Makes an echo over a window a test changes, as the placement makes it before its source show.
 * @param window - The window's state when the placement arms the echo.
 * @returns The echo, the record of the source shows it asked for, `change`, which sets the window and reports the change to the echo at a time in ms, and the window itself.
 * @example const { echo, change } = echoOver({ activeColumn: 1, ownPaneInFront: true, sourceFocused: false, showGivesKeyboard: true })
 */
function echoOver(window: EchoWindow) {
  const shows: string[] = []
  const host: SourceShowEchoHost = {
    sourceColumn: SOURCE_COLUMN,
    activeColumn: () => window.activeColumn,
    isOwnPaneInFront: () => window.ownPaneInFront,
    isSourceInFront: () =>
      window.sourceFocused && window.activeColumn === SOURCE_COLUMN,
    isSourceFocused: () =>
      window.sourceFocused && window.activeColumn === SOURCE_COLUMN,
    showSource: async () => {
      shows.push('source shown with the keyboard')
      window.duringShow?.()
      if (window.showGivesKeyboard) {
        window.activeColumn = SOURCE_COLUMN
        window.sourceFocused = true
      }
    },
    assertSourceFocus: () => {
      if (!window.sourceFocused || window.activeColumn !== SOURCE_COLUMN)
        throw new Error(
          'Native focus changed while presentation panes moved; the learner focus was preserved.',
        )
    },
    refuse: () => {
      throw new Error(
        'Native focus changed while presentation panes moved; the learner focus was preserved.',
      )
    },
  }
  const echo = new SourceShowEcho(host)
  const change = (atMs: number, next: Partial<EchoWindow>): void => {
    Object.assign(window, next)
    echo.observe(atMs)
  }
  return { echo, shows, change, window }
}

/**
 * Arms an echo from the Application's group, as the open left the window, and lets the source show take the keyboard at 1,000 ms.
 * @param showGivesKeyboard - Whether a later show of the source gives it the keyboard.
 * @returns The echo, its shows and `change`, after the source's activation was reported.
 * @example const { echo, change } = afterTheSourceShow()
 */
function afterTheSourceShow(showGivesKeyboard = true) {
  const armed = echoOver({
    activeColumn: 1,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard,
  })
  armed.change(1_000, {
    activeColumn: SOURCE_COLUMN,
    ownPaneInFront: false,
    sourceFocused: true,
  })
  armed.echo.answered(1_004)
  return armed
}

// Value: protects=the editor's activation of the Study pane's group 8 ms after the placement's source took the keyboard (VS Code 1.145.2) is taken for its echo, and the source gets the keyboard back with one show; fails_when=the echo is refused, or the keyboard is not given back; no_claim=the placement's own guards, which studyWorkspaceFirstPresentation.test.ts drives
test('an own pane group the editor activates 8 ms after the source took the keyboard is its echo, and the source gets the keyboard back once', async () => {
  // Arrange
  const { echo, shows, change } = afterTheSourceShow()
  change(1_008, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })

  // Act
  const accepted = echo.accepts()
  await echo.giveKeyboardBack()

  // Assert
  assert.equal(accepted, true)
  assert.deepEqual(shows, ['source shown with the keyboard'])
})

// Value: protects=the window runs from when the source took the keyboard, so a show the editor answers slowly leaves the echo 8 ms after the source's activation its own; fails_when=the window runs from the show's issue and a 300 ms show uses it up (Cycle 0159 pass 2, outside voice and red team); no_claim=how slow a real editor's show is
test('the echo 8 ms after a source activation that came 300 ms after the show was issued is still the editor’s', () => {
  // Arrange
  const { echo, change } = echoOver({
    activeColumn: 1,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: true,
  })
  change(1_300, {
    activeColumn: SOURCE_COLUMN,
    ownPaneInFront: false,
    sourceFocused: true,
  })

  // Act
  change(1_308, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })
  echo.answered(1_320)

  // Assert
  assert.equal(echo.accepts(), true)
})

// Value: protects=an activation that arrived 300 ms after the source took the keyboard is the learner's, however soon a guard asks; fails_when=the window is wider than SOURCE_SHOW_ECHO_WINDOW_MS, or measured to when a guard asks; no_claim=how soon a real learner clicks
test('an own pane group activated 300 ms after the source took the keyboard is the learner’s, and the keyboard’s return refuses', async () => {
  // Arrange
  const { echo, change } = afterTheSourceShow()

  // Act
  change(1_300, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })

  // Assert
  assert.equal(echo.accepts(), false)
  await assert.rejects(
    echo.giveKeyboardBack(),
    /Native focus changed while presentation panes moved/,
  )
})

// Value: protects=the echo's arrival time decides, not when a guard asks: with no change between, a guard that asks later (behind a slow layout read) still takes the echo; fails_when=the time is read when the guard asks (Cycle 0159 pass 1, outside voice); no_claim=the editor's own read times, which studyWorkspaceFirstPresentation.test.ts moves 1.6 s ahead
test('a guard that asks later, with no change since the echo arrived, still takes the echo', () => {
  // Arrange
  const { echo, change } = afterTheSourceShow()
  change(1_008, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })

  // Act: nothing arrives while the layout read is pending.
  const accepted = echo.accepts()

  // Assert
  assert.equal(accepted, true)
})

// Value: protects=a report that names the same group active again (a whole-model refresh) keeps the echo; fails_when=the refresh moves the echo's time past the window and the echo is refused (Cycle 0159 pass 2, outside voice and red team); no_claim=when the editor refreshes its model
test('a later report that names the echo’s group active again keeps the echo', () => {
  // Arrange
  const { echo, change } = afterTheSourceShow()
  change(1_008, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })

  // Act
  change(1_400, {})

  // Assert
  assert.equal(echo.accepts(), true)
})

// Value: protects=a second activation of another group after the echo, even within the window, is the learner's and the keyboard stays with them; fails_when=one allowance covers both activations and the keyboard is taken from the pane the learner chose (Cycle 0159 pass 2, outside voice and structured review); no_claim=whether a real editor ever sends two
test('a second activation after the echo is the learner’s, also within the window', async () => {
  // Arrange
  const { echo, change } = afterTheSourceShow()
  change(1_008, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })

  // Act
  change(1_100, { activeColumn: 1, ownPaneInFront: true, sourceFocused: false })

  // Assert
  assert.equal(echo.accepts(), false)
  await assert.rejects(
    echo.giveKeyboardBack(),
    /Native focus changed while presentation panes moved/,
  )
})

// Value: protects=a group whose front tab is not one of the Study's own panes is the learner's, however soon, and a later selection of the Application tab there is not taken for the echo; fails_when=the front tab is read when a guard asks instead of with the activation (Cycle 0159 pass 2, structured review); no_claim=which tabs count as own panes (the placement decides)
test('a learner’s file activated soon after the source show stays the learner’s after the Application tab comes in front there', () => {
  // Arrange
  const { echo, change } = afterTheSourceShow()
  change(1_020, {
    activeColumn: 1,
    ownPaneInFront: false,
    sourceFocused: false,
  })

  // Act
  change(1_300, { ownPaneInFront: true })

  // Assert
  assert.equal(echo.accepts(), false)
})

// Value: protects=another tab brought in front of the echo's group is the learner's; fails_when=the echo survives a learner's tab selection in the Study pane's group; no_claim=Codebook's own pane tabs there, which keep the echo
test('another tab than an own pane brought in front of the echo’s group is the learner’s', () => {
  // Arrange
  const { echo, change } = afterTheSourceShow()
  change(1_008, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })

  // Act
  change(1_050, { ownPaneInFront: false })
  change(1_060, { ownPaneInFront: true })

  // Assert
  assert.equal(echo.accepts(), false)
})

// Value: protects=an activation while the source show is pending, before any change reported the source's activation, is the learner's, so a click into a pane during a slow show is never taken for the echo; fails_when=the first such activation is accepted at the show's answer whatever its time (Cycle 0159 pass 3, outside voice, structured review and red team); no_claim=whether an editor echoes a show whose group was already active
test('an activation while the source show is pending, with no report of the source taking the keyboard, is the learner’s', async () => {
  // Arrange: the source's group is already the active one, so the show reports no activation.
  const { echo, change } = echoOver({
    activeColumn: SOURCE_COLUMN,
    ownPaneInFront: false,
    sourceFocused: true,
    showGivesKeyboard: true,
  })
  change(1_800, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })

  // Act
  echo.answered(2_000)

  // Assert
  assert.equal(echo.accepts(), false)
  await assert.rejects(
    echo.giveKeyboardBack(),
    /Native focus changed while presentation panes moved/,
  )
})

// Value: protects=the learner's file brought in front of the source's group after the source took the keyboard spoils the echo, so a later echo never covers that file; fails_when=a tab change that keeps the column is ignored and the keyboard's return shows the source over the learner's file (Cycle 0159 pass 3, structured review); no_claim=how the learner brings the file in front
test('a learner’s file brought in front of the source’s group spoils a later echo', () => {
  // Arrange
  const { echo, change } = afterTheSourceShow()
  change(1_020, { sourceFocused: false })

  // Act
  change(1_030, { activeColumn: 3, ownPaneInFront: true })

  // Assert
  assert.equal(echo.accepts(), false)
})

// Value: protects=after a guard took the echo, the learner's file selected in the source's group refuses the keyboard's return instead of being covered by the source; fails_when=any activation of the source's group counts as the source's return (Cycle 0159 pass 3, outside voice and native adversarial); no_claim=the placement's refusal text beyond the host's sentence
test('a learner’s file selected in the source’s group after the echo refuses the keyboard’s return', async () => {
  // Arrange
  const { echo, shows, change } = afterTheSourceShow()
  change(1_008, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })
  echo.accepts()

  // Act
  change(1_050, { activeColumn: SOURCE_COLUMN, sourceFocused: false })

  // Assert
  await assert.rejects(
    echo.giveKeyboardBack(),
    /Native focus changed while presentation panes moved/,
  )
  assert.deepEqual(shows, [])
})

// Value: protects=the learner's switch to another pane while the keyboard's return shows the source again refuses, though the show then gives the source the keyboard; fails_when=observation stops before the corrective show and the learner's choice is lost (Cycle 0159 pass 3, structured review); no_claim=whether a real show answers before or after such a switch
test('the learner’s switch to another pane while the keyboard’s return shows the source refuses', async () => {
  // Arrange
  const armed = afterTheSourceShow()
  armed.change(1_008, {
    activeColumn: 3,
    ownPaneInFront: true,
    sourceFocused: false,
  })
  armed.echo.accepts()
  const window = armed.window
  window.duringShow = (): void =>
    armed.change(1_100, { activeColumn: 1, ownPaneInFront: true })

  // Act
  const returning = armed.echo.giveKeyboardBack()

  // Assert
  await assert.rejects(
    returning,
    /Native focus changed while presentation panes moved/,
  )
  assert.deepEqual(armed.shows, ['source shown with the keyboard'])
})

// Value: protects=after the keyboard went back once, no later activation is the editor's echo; fails_when=a later activation is taken for the echo again and the keyboard moved back over it; no_claim=whether a real editor sends two
test('after the source got its keyboard back, a later activation is the learner’s', async () => {
  // Arrange
  const { echo, change } = afterTheSourceShow()
  change(1_008, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })
  echo.accepts()
  await echo.giveKeyboardBack()

  // Act
  change(1_020, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })

  // Assert
  assert.equal(echo.accepts(), false)
})

// Value: protects=the keyboard's return refuses when the source lacks the keyboard or the placement's selection after it was shown again; fails_when=the placement certifies a layout with the Study pane focused, or writes its old selection over the learner's caret (Cycle 0159 pass 2); no_claim=the placement's refusal text beyond the host's sentence
test('the keyboard’s return refuses when the source lacks the keyboard after it was shown again', async () => {
  // Arrange
  const { echo, shows, change } = afterTheSourceShow(false)
  change(1_008, { activeColumn: 3, ownPaneInFront: true, sourceFocused: false })
  echo.accepts()

  // Act
  const returning = echo.giveKeyboardBack()

  // Assert
  await assert.rejects(
    returning,
    /Native focus changed while presentation panes moved; the learner focus was preserved\./,
  )
  assert.deepEqual(shows, ['source shown with the keyboard'])
})

// Value: protects=an echo no guard asked about is taken by the keyboard's return itself, and one the source recovered from by itself needs no show and ends the echo; fails_when=the presentation confirms with the Study pane holding the keyboard because no guard asked, shows the source although it holds the keyboard, or keeps the echo open after it; no_claim=when the presentation calls it
test('the keyboard’s return takes an echo no guard asked about, and an echo the source recovered from by itself ends without a show', async () => {
  // Arrange
  const late = afterTheSourceShow()
  late.change(1_008, {
    activeColumn: 3,
    ownPaneInFront: true,
    sourceFocused: false,
  })
  const recovered = afterTheSourceShow()
  recovered.change(1_008, {
    activeColumn: 3,
    ownPaneInFront: true,
    sourceFocused: false,
  })
  recovered.echo.accepts()
  recovered.change(1_020, { activeColumn: SOURCE_COLUMN, sourceFocused: true })

  // Act
  await late.echo.giveKeyboardBack()
  await recovered.echo.giveKeyboardBack()
  recovered.change(1_030, {
    activeColumn: 3,
    ownPaneInFront: true,
    sourceFocused: false,
  })

  // Assert
  assert.deepEqual(late.shows, ['source shown with the keyboard'])
  assert.deepEqual(recovered.shows, [])
  assert.equal(recovered.echo.accepts(), false)
})

// Value: protects=changes before the source took the keyboard (the open's arrangement, the show's own) never count, and a retired echo accepts nothing and gives nothing back; fails_when=the open's own activation of the Application's group passes for the echo, or a retired echo moves the keyboard over the chat it was returned to; no_claim=where the presentation returns the keyboard
test('a change before the source took the keyboard is no echo, and a retired echo accepts nothing', async () => {
  // Arrange
  const early = echoOver({
    activeColumn: 3,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: true,
  })
  early.change(990, { activeColumn: 1, ownPaneInFront: true })
  const retired = afterTheSourceShow()
  retired.change(1_008, {
    activeColumn: 3,
    ownPaneInFront: true,
    sourceFocused: false,
  })

  // Act
  retired.echo.retire()
  await retired.echo.giveKeyboardBack()

  // Assert
  assert.equal(early.echo.accepts(), false)
  assert.equal(retired.echo.accepts(), false)
  assert.deepEqual(retired.shows, [])
})
