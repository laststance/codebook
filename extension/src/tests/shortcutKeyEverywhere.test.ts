import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'

import { viewportHtml } from '../runtimeSupport/utils/viewportHtml'
import { repositoryHtml } from '../ui/repositoryHtml'
import { studyHtml, type StudyViewMessage } from '../ui/studyHtml'
import {
  summaryElsewhereHtml,
  summaryWithoutReplayHtml,
} from '../ui/summaryPart'
import { capturedAppHtml } from '../utils/capturedAppHtml'
import { testOutputHtml } from '../utils/testOutputHtml'

import { openHelpPage } from './utils/helpPage'
import { closeRealChrome } from './utils/realChromePage'
import { shownPageReplay } from './utils/shownPageReplay'
import { shownTestReplay } from './utils/shownTestReplay'

/** What the extension tells the panes while a saved test replay of two stops is open. */
let testReplay: StudyViewMessage

before(async () => {
  testReplay = await shownTestReplay()
})
after(closeRealChrome)

/** The recorded output of a test replay in the Application pane. */
const recordedOutput = testOutputHtml(
  {
    generation: 1,
    time: 'Recorded test output · 0.20 s',
    test: 'src/theme.test.ts › switches the theme',
    name: 'Recorded test output · src/theme.test.ts › switches the theme · 0.20 s',
    region: 'Recorded test output up to 0.20 s',
    lines: [{ channel: 'stdout', text: 'RUN src/theme.test.ts', number: 0 }],
  },
  'fixed-nonce',
  'study_1',
)

// Value: protects=the learner who presses ? in the Application pane, the Repository Wiki pane or the strip, which have no room for a list of their own: the editor's list is asked for, once; fails_when=a pane has no ? key, as each of these but the strip until 0.2.200, or shows a dialog beside the editor's list; why_new=Issue 512, criterion 7; seam=a stand-in for the webview's channel; no_claim=the editor's list itself (keyboardShortcutsCommand.test.ts) and the focus of a real editor
test('? asks for the editor’s list, once and without a dialog in the pane, in a running page, an extension’s popup, a recorded page, recorded output, a captured picture, the Repository Wiki, the strip and the summary’s own view while it shows no summary', async (context) => {
  // Arrange
  const panes: Record<string, string> = {
    'a running page': viewportHtml(),
    'an extension’s popup': viewportHtml('live', 'popup'),
    'a recorded page': viewportHtml('recording'),
    'recorded output': recordedOutput,
    'a captured picture': capturedAppHtml({
      ...testReplay,
      nodeHistoryApplication: undefined,
    }),
    'the Repository Wiki': repositoryHtml(),
    'the strip': studyHtml('moments'),
    'the summary’s own view in Cursor during a replay':
      summaryElsewhereHtml('fixed-nonce'),
    'the summary’s own view without a replay':
      summaryWithoutReplayHtml('fixed-nonce'),
  }

  // Act
  const answers: Record<string, unknown> = {}
  for (const [pane, html] of Object.entries(panes)) {
    const page = await openHelpPage(context, html)
    if (!page) return
    await page.press('?')
    answers[pane] = [
      await page.requests(),
      await page.read(`document.querySelectorAll('dialog').length`),
    ]
  }

  // Assert
  assert.deepEqual(answers, {
    'a running page': [1, 0],
    'an extension’s popup': [1, 0],
    'a recorded page': [1, 0],
    'recorded output': [1, 0],
    'a captured picture': [1, 0],
    'the Repository Wiki': [1, 0],
    'the strip': [1, 0],
    'the summary’s own view in Cursor during a replay': [1, 0],
    'the summary’s own view without a replay': [1, 0],
  })
})

// Value: protects=a ? the learner types: in a text field, in a list box and in the middle of a word of an input method it stays theirs; fails_when=the key is taken by the pane, so the character is missing or a list opens over the word; why_new=Issue 512, criterion 7, and the contract that typing stays untouched; seam=a text field put into the document, since these panes have none of their own; no_claim=an input method of the system: Chrome's own composition stands in for it
test('? is typed in a text field, also while an input method composes, and left to a list box', async (context) => {
  // Arrange
  const page = await openHelpPage(context, repositoryHtml())
  if (!page) return
  await page.read(
    `document.body.prepend(Object.assign(document.createElement('textarea'), { id: 'field' }))`,
  )

  // Act
  await page.focus('#field')
  await page.press('?')
  const typed = await page.read(`document.querySelector('#field').value`)
  await page.compose('かな')
  await page.press('?')
  const composed = await page.read(
    `document.querySelector('#field').value.startsWith('?かな')`,
  )
  await page.focus('#books')
  await page.press('?')
  const requestsWhileTyping = await page.requests()
  await page.focus('#refresh')
  await page.press('?')

  // Assert
  assert.equal(typed, '?')
  assert.equal(composed, true)
  assert.equal(requestsWhileTyping, 0)
  assert.equal(await page.requests(), 1, 'on a button the same key asks')
})

// Value: protects=the learner whose keyboard stands on the playback slider, where it stands while they step through a replay: ? opens the list and the replay stays where it is; fails_when=the slider, an input element, counts as a text field, as until 0.2.200, or ? moves the playhead; why_new=Issue 512, criterion 7, seen on Ubuntu in Issue 350; seam=the message of a real open replay, posted into the page; no_claim=the browser recording's slider, which is the same element with the same key handler
test('? on the playback slider opens the list in the strip and in the Learning summary, and the replay does not move', async (context) => {
  // Arrange
  const strip = await openHelpPage(context, studyHtml('moments'))
  const summary = await openHelpPage(context, studyHtml('context'))
  if (!strip || !summary) return
  await strip.receive({ ...testReplay, playbackPanelVisible: true })
  await summary.receive({ ...testReplay, playbackPanelVisible: false })

  // Act
  const seen: unknown[] = []
  for (const page of [strip, summary]) {
    await page.focus('#playhead')
    await page.press('?')
    const { isOpen, value } = await page.readSlider()
    // A second ? is typed into the search of the one list.
    await page.press('?')
    const dialogs = await page.read(
      `document.querySelectorAll('dialog[open]').length`,
    )
    await page.press('Escape')
    seen.push({
      requests: (await page.requests()) > 0,
      isOpen,
      dialogs,
      value,
      moves: await page.moves(),
      after: await page.focused(),
    })
  }

  // Assert
  assert.deepEqual(seen, [
    // The strip asks the editor for its list and stays as it is.
    {
      requests: true,
      isOpen: false,
      dialogs: 0,
      value: '200',
      moves: 0,
      after: 'playhead',
    },
    {
      requests: false,
      isOpen: true,
      dialogs: 1,
      value: '200',
      moves: 0,
      after: 'playhead',
    },
  ])
})

// Value: protects=the learner's place: when the editor's list closes, the editor gives the keyboard to the pane alone, and the pane gives it on to the control that asked; fails_when=the keyboard ends on the page's body, so the next key does nothing; why_new=Issue 512, criterion 7: closing gives the keyboard back; seam=the pane's loss and return of the focus, as the editor causes them (installPaneFocusMemory), are played by hand; no_claim=that the editor gives the pane its focus (a native check)
test('after the editor’s list closed the keyboard stands on the control that asked for it, and on none the learner chose meanwhile', async (context) => {
  // Arrange
  const output = await openHelpPage(context, recordedOutput)
  const wiki = await openHelpPage(context, repositoryHtml())
  if (!output || !wiki) return

  // Act
  const back: unknown[] = []
  for (const [page, control] of [
    [output, 'test-output'],
    [wiki, 'refresh'],
  ] as const) {
    await page.focus(`#${control}`)
    await page.press('?')
    await page.leave()
    const whileListIsOpen = await page.focused()
    await page.comeBack()
    back.push([whileListIsOpen, await page.focused()])
  }
  // The learner comes back by a press on another control of the pane.
  await output.read(
    `document.querySelector('#test-output-jump').hidden = false`,
  )
  await output.press('?')
  await output.leave()
  await output.focus('#test-output-jump')
  await output.comeBack()

  // Assert
  assert.deepEqual(back, [
    ['', 'test-output'],
    ['', 'refresh'],
  ])
  assert.equal(await output.focused(), 'test-output-jump')
})

// Value: protects=the learner who does not know the key: the Repository Wiki pane has a visible control for the list, with its key and its name in the tooltip; fails_when=the control is missing, unnamed or does nothing; why_new=the contract asks for a visible control beside the key, and the pane had neither; seam=a stand-in for the webview's channel; no_claim=the article below it
test('the Repository Wiki pane has a Keyboard shortcuts control that asks for the editor’s list', async (context) => {
  // Arrange
  const page = await openHelpPage(context, repositoryHtml())
  if (!page) return

  // Act
  const words = await page.read(
    `(({ textContent, ariaLabel }) => [textContent, ariaLabel])(document.querySelector('header [data-shortcut-help]'))`,
  )
  await page.hover('header [data-shortcut-help]')
  const tooltip = await page.read(
    `document.querySelector('[role=tooltip]:not([hidden])')?.textContent`,
  )
  await page.click('header [data-shortcut-help]')

  // Assert
  assert.deepEqual(words, ['?', 'Keyboard shortcuts'])
  assert.deepEqual(tooltip, 'Keyboard shortcuts ?')
  assert.equal(await page.requests(), 1)
})

// Value: protects=the learner who presses ? in the Learning summary of a page's replay: its list names the keys of the content tabs while they can be seen, behind More, and not before; fails_when=the list names keys of controls in a closed disclosure, which have a box but cannot be reached; why_new=the review of 0.2.201: the two lists of one replay did not agree about these keys; seam=the message of a real open recording, posted into the page; no_claim=the editor's own list (keyboardShortcutItems.test.ts)
test('the Learning summary’s own list names the content tabs’ keys only while More is open', async (context) => {
  // Arrange
  const page = await openHelpPage(context, studyHtml('context'))
  if (!page) return
  await page.resize(460, 900)
  await page.receive({
    ...(await shownPageReplay()),
    playbackPanelVisible: true,
  })
  /** Opens the list with ?, reads the actions it names and closes it. */
  const listed = async (): Promise<unknown> => {
    await page.press('?')
    const actions = await page.read(
      `[...document.querySelectorAll('dialog[open] .shortcut-row > span')].map((action) => action.textContent)`,
    )
    await page.press('Escape')
    return actions
  }

  // Act
  const whileClosed = await listed()
  await page.click('#replay-more > summary')
  const whileOpen = await listed()

  // Assert
  assert.deepEqual(whileClosed, [
    'Keyboard shortcuts',
    'Close keyboard shortcuts',
  ])
  assert.deepEqual(whileOpen, [
    'Keyboard shortcuts',
    'Close keyboard shortcuts',
    'Previous / next content tab',
    'First / last content tab',
  ])
})
