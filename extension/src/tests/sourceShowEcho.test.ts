/**
 * {@link SourceShowEcho}: how a placement tells the editor's echo of its source show from the learner's focus change (Cycle 0159, Cycle 0158 Task 26).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SourceShowEcho,
  type SourceShowEchoHost,
} from '../studyWorkspace/sourceShowEcho'

/** What a test sets of the window the echo reads. */
interface EchoWindow {
  /** When the editor last named another group active, in ms after the show was issued. */
  activationAfterShowMs: number | undefined
  /** Whether the active group shows one of the Study's own panes in front. */
  ownPaneInFront: boolean
  /** Whether the source holds the keyboard. */
  sourceFocused: boolean
  /** Whether showing the source again gives it the keyboard. */
  showGivesKeyboard: boolean
}

/**
 * Makes an echo over a window a test sets, with the show issued at 1,000 ms.
 * @param window - The window's state; the test changes it between calls.
 * @returns The echo and the record of the source shows it asked for.
 * @example const { echo, shows } = echoOver({ activationAfterShowMs: 8, ownPaneInFront: true, sourceFocused: false, showGivesKeyboard: true })
 */
function echoOver(window: EchoWindow) {
  const shows: string[] = []
  const host: SourceShowEchoHost = {
    issuedAtMs: 1_000,
    activeGroupChangedAtMs: () =>
      window.activationAfterShowMs === undefined
        ? undefined
        : 1_000 + window.activationAfterShowMs,
    isOwnPaneInFront: () => window.ownPaneInFront,
    isSourceFocused: () => window.sourceFocused,
    showSource: async () => {
      shows.push('source shown with the keyboard')
      window.sourceFocused = window.showGivesKeyboard
    },
    refuse: () => {
      throw new Error(
        'Native focus changed while presentation panes moved; the learner focus was preserved.',
      )
    },
  }
  return { echo: new SourceShowEcho(host), shows }
}

// Value: protects=the editor's activation of a Study pane's group 8 ms after the placement's source show (VS Code 1.145.2) is taken for its echo, and the source gets the keyboard back with one show; fails_when=the echo is refused, or the keyboard is not given back; no_claim=the placement's own guards, which studyWorkspaceFirstPresentation.test.ts drives
test('an own pane group the editor activates 8 ms after the source show is its echo, and the source gets the keyboard back once', async () => {
  // Arrange
  const window: EchoWindow = {
    activationAfterShowMs: 8,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: true,
  }
  const { echo, shows } = echoOver(window)

  // Act
  const accepted = echo.accepts()
  await echo.giveKeyboardBack()

  // Assert
  assert.equal(accepted, true)
  assert.deepEqual(shows, ['source shown with the keyboard'])
  assert.equal(window.sourceFocused, true)
})

// Value: protects=an activation that arrived 300 ms after the show stays the learner's; fails_when=the window is wider than SOURCE_SHOW_ECHO_WINDOW_MS, or measured to when the guard asks; no_claim=how soon a real learner clicks
test('an own pane group activated 300 ms after the source show is the learner’s', () => {
  // Arrange
  const { echo } = echoOver({
    activationAfterShowMs: 300,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: true,
  })

  // Act
  const accepted = echo.accepts()

  // Assert
  assert.equal(accepted, false)
})

// Value: protects=an activation the editor reported before the show was issued, or not yet at all, is no echo of it; fails_when=a group change of the open, or one no event reported, passes for the show's echo; no_claim=the editor's event order
test('an activation before the source show, or one no group event reported, is no echo of it', () => {
  // Arrange
  const before = echoOver({
    activationAfterShowMs: -5,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: true,
  })
  const unreported = echoOver({
    activationAfterShowMs: undefined,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: true,
  })

  // Act
  const acceptedBefore = before.echo.accepts()
  const acceptedUnreported = unreported.echo.accepts()

  // Assert
  assert.equal(acceptedBefore, false)
  assert.equal(acceptedUnreported, false)
})

// Value: protects=a group whose front tab is not one of the Study's own panes (the learner's file) is never the echo, however soon; fails_when=the echo is taken by its time alone; no_claim=which tabs count as own panes (the placement decides)
test('a group without an own pane in front is the learner’s, however soon after the source show', () => {
  // Arrange
  const { echo } = echoOver({
    activationAfterShowMs: 2,
    ownPaneInFront: false,
    sourceFocused: false,
    showGivesKeyboard: true,
  })

  // Act
  const accepted = echo.accepts()

  // Assert
  assert.equal(accepted, false)
})

// Value: protects=after the keyboard went back once, no later activation is the editor's echo; fails_when=a second activation is taken for the echo again and the keyboard moved back over it; no_claim=whether a real editor sends two
test('after the source got its keyboard back, a second activation is the learner’s', async () => {
  // Arrange
  const window: EchoWindow = {
    activationAfterShowMs: 8,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: true,
  }
  const { echo } = echoOver(window)
  echo.accepts()
  await echo.giveKeyboardBack()

  // Act
  window.sourceFocused = false
  window.activationAfterShowMs = 20
  const acceptedAgain = echo.accepts()

  // Assert
  assert.equal(acceptedAgain, false)
})

// Value: protects=the keyboard's return refuses when the source still lacks the keyboard after it was shown again; fails_when=the placement certifies a layout with the Study pane holding the keyboard; no_claim=the placement's refusal text beyond the host's sentence
test('the keyboard’s return refuses when the source still lacks the keyboard after it was shown again', async () => {
  // Arrange
  const { echo, shows } = echoOver({
    activationAfterShowMs: 8,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: false,
  })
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

// Value: protects=an echo that arrived after the last guard asked is taken by the keyboard's return itself, and one that holds no keyboard needs no show; fails_when=the presentation confirms with the Study pane holding the keyboard because no guard asked, or shows the source although it holds the keyboard; no_claim=when the presentation calls it
test('the keyboard’s return takes an echo no guard asked about, and shows nothing when the source holds the keyboard', async () => {
  // Arrange
  const late = echoOver({
    activationAfterShowMs: 8,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: true,
  })
  const focused = echoOver({
    activationAfterShowMs: 8,
    ownPaneInFront: true,
    sourceFocused: true,
    showGivesKeyboard: true,
  })

  // Act
  await late.echo.giveKeyboardBack()
  await focused.echo.giveKeyboardBack()

  // Assert
  assert.deepEqual(late.shows, ['source shown with the keyboard'])
  assert.deepEqual(focused.shows, [])
})

// Value: protects=once the presentation hands the keyboard elsewhere, the echo accepts nothing and gives nothing back; fails_when=a retired echo moves the keyboard back to the source over the chat it was returned to; no_claim=where the presentation returns the keyboard
test('a retired echo accepts no activation and gives the keyboard back to nothing', async () => {
  // Arrange
  const { echo, shows } = echoOver({
    activationAfterShowMs: 8,
    ownPaneInFront: true,
    sourceFocused: false,
    showGivesKeyboard: true,
  })
  echo.accepts()

  // Act
  echo.retire()
  const accepted = echo.accepts()
  await echo.giveKeyboardBack()

  // Assert
  assert.equal(accepted, false)
  assert.deepEqual(shows, [])
})
