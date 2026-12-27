import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test, type TestContext } from 'node:test'

import { startDeepWikiReader } from '../deepWikiReader'
import { KEYBOARD_SHORTCUTS_SHORTCUT } from '../ui/constants'
import { shortcutTooltipScript } from '../ui/shortcutHelpScript'
import { studyHtml, type StudyViewMessage } from '../ui/studyHtml'

import { openHelpPage, type HelpPage } from './utils/helpPage'
import { publishedWikiFixture } from './utils/publishedWikiFixture'
import { readPageContrast } from './utils/readPageContrast'
import { closeRealChrome } from './utils/realChromePage'
import { shownTestReplay } from './utils/shownTestReplay'

/** What the extension tells the strip while a saved test replay of two stops is open. */
let testReplay: StudyViewMessage

before(async () => {
  testReplay = {
    ...(await shownTestReplay()),
    playbackPanelVisible: true,
  }
})
after(closeRealChrome)

/** What a learner sees of the tooltip at a control. */
type SeenTooltip = {
  /** Its rows: the action's name, then what stands in a frame. */
  rows: string[][]
  /** Whether it lies inside the pane and leaves its control free. */
  isInPane: boolean
  isClear: boolean
  /** How far it stands from its control. */
  distancePx: number
  /** What a screen reader hears with the control. */
  description: string
  /** The words of a tooltip the browser would show beside it. */
  browserTooltip: string
}

/** Reads the tooltip shown at a control, or `none`. @example await tooltipAt(page, '#playhead') // => 'none' */
const tooltipAt = async (
  page: HelpPage,
  control: string,
): Promise<SeenTooltip | 'none'> =>
  (await page.read(`(() => {
    const control = document.querySelector(${JSON.stringify(control)})
    const shown = [...document.querySelectorAll('[role=tooltip], .heading-key')].filter((tooltip) => tooltip.checkVisibility())
    if (shown.length !== 1) return shown.length ? shown.length + ' tooltips' : 'none'
    const box = shown[0].getBoundingClientRect(), at = control.getBoundingClientRect()
    return {
      rows: [...shown[0].children].map((row) => [...(row.children.length ? row.children : [row])].map((part) => part.textContent)),
      isInPane: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
      isClear: box.top >= at.bottom || box.bottom <= at.top,
      distancePx: Math.round(Math.max(box.top - at.bottom, at.top - box.bottom)),
      description: (control.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent).join(' ').replace(/\\s+/g, ' ').trim(),
      browserTooltip: control.title,
    }
  })()`)) as SeenTooltip | 'none'

const EVENT_KEYS = [
  ['Previous event', '←', '↓'],
  ['Next event', '→', '↑'],
  ['Previous stop', 'Page Down'],
  ['Next stop', 'Page Up'],
  ['First event', 'Home'],
  ['Last event', 'End'],
]

/** The first line of the slider's tooltip: the exact time, which the clock beside the slider leaves out. The replay stands at its first stop. */
const EXACT_TIME = ['0.20 s of 0.40 s']

/** Opens the strip with the replay, in a bottom panel as high as the replay opens it. */
async function openStrip(
  context: TestContext,
  widthPx: number,
): Promise<HelpPage | undefined> {
  const page = await openHelpPage(context, studyHtml('moments'))
  if (!page) return undefined
  await page.resize(widthPx, 180)
  await page.receive(testReplay)
  return page
}

// Value: protects=the learner who points at the slider or the ? of the low strip: one tooltip beside the control names each action and frames each key, whole inside the pane at the three widths of Issue 512; fails_when=it is one sentence over the whole width, as until 0.2.200, leaves the pane, covers its control, or the browser shows its own beside it; why_new=Issue 512, criterion 8; seam=the message of a real open replay, posted into the page; no_claim=the panel's real height in an editor (a native check)
test('in the low strip one tooltip at the control names each action and frames each of its keys, inside the pane at 1300, 720 and 420 px', async (context) => {
  for (const widthPx of [1300, 720, 420]) {
    // Arrange
    const page = await openStrip(context, widthPx)
    if (!page) return

    // Act
    await page.hover('#playhead')
    const atSlider = await tooltipAt(page, '#playhead')
    await page.hover('#playback-toggle')
    const besideIt = await tooltipAt(page, '#playhead')
    await page.hover('#recording-transport [data-shortcut-help]')
    const atHelp = await tooltipAt(
      page,
      '#recording-transport [data-shortcut-help]',
    )

    // Assert
    assert.deepEqual(
      atSlider,
      {
        rows: [EXACT_TIME, ...EVENT_KEYS],
        isInPane: true,
        isClear: true,
        distancePx: 8,
        description:
          '0.20 s of 0.40 s Previous event ← ↓ Next event → ↑ Previous stop Page Down Next stop Page Up First event Home Last event End',
        browserTooltip: '',
      },
      `the slider's at ${widthPx} px`,
    )
    assert.equal(besideIt, 'none')
    assert.deepEqual(
      atHelp,
      {
        rows: [['Keyboard shortcuts', '?']],
        isInPane: true,
        isClear: true,
        distancePx: 8,
        description: 'Keyboard shortcuts ?',
        browserTooltip: '',
      },
      `the help control's at ${widthPx} px`,
    )
  }
})

// Value: protects=the learner who reads the slider's keys in a narrow panel: every action's name stands whole, for a page's recording, whose names are the longest, and for an event replay, and from 420 px on in one line each, so that the tooltip leaves the slider free; fails_when=a name is cut with three dots, as "Seek backward 10 …" was at 420 px, or a broken name makes the tooltip higher than the room beside the slider; why_new=the review of 0.2.201: the test above reads the names from the document, which holds them whole when they are cut; seam=the slider's mark is taken away by hand for the recording's keys, and the pane's font is one whose widths are the same on every system; no_claim=the panel's real height and the learner's font in an editor
test('in a narrow strip the slider’s tooltip cuts no action’s name, and breaks none from 420 px on', async (context) => {
  for (const widthPx of [700, 560, 420, 360]) {
    // Arrange
    const page = await openStrip(context, widthPx)
    if (!page) return
    await page.read(
      `document.documentElement.style.setProperty('--vscode-font-family', 'Arial')`,
    )
    /** Names what is cut, and what takes more than one line. */
    const badNames = async (): Promise<{ cut: unknown; broken: unknown }> => {
      const namesWhere = (isBad: string): Promise<unknown> =>
        page.read(
          `[...document.querySelectorAll('[role=tooltip] span')].filter((name) => ${isBad}).map((name) => name.textContent)`,
        )
      return {
        cut: await namesWhere('name.scrollWidth > name.clientWidth'),
        broken: await namesWhere('name.offsetHeight > 20'),
      }
    }

    // Act
    await page.hover('#playhead')
    const ofEvents = await badNames()
    await page.read(
      `delete document.querySelector('#playhead').dataset.replayFamily`,
    )
    const ofRecording = await badNames()
    const tooltip = await tooltipAt(page, '#playhead')

    // Assert
    assert.deepEqual(
      [ofEvents.cut, ofRecording.cut],
      [[], []],
      `cut at ${widthPx} px`,
    )
    assert.ok(tooltip !== 'none')
    assert.equal(tooltip.rows.length, 7)
    assert.equal(tooltip.isInPane, true, `inside at ${widthPx} px`)
    // Below the narrowest width of Issue 512 a name may take a second line, and the tooltip more room than the strip has beside the slider.
    if (widthPx < 420) continue
    assert.deepEqual(
      [ofEvents.broken, ofRecording.broken],
      [[], []],
      `broken at ${widthPx} px`,
    )
    assert.equal(tooltip.isClear, true, `clear at ${widthPx} px`)
  }
})

// Value: protects=the learner who points at a moment's name that is cut while the replay plays: when the next name fits, the tooltip goes with the words it told; fails_when=a framed box without words stays on the strip, also after the pointer left, and the line stays described by it; why_new=the review of 0.2.201: the page takes the words away, after which the tooltip no longer knew its element; seam=the moment's name is written by hand into the message of a real open replay; no_claim=which names an editor's panel cuts
test('the tooltip of a cut name leaves when the next moment’s name fits, and leaves nothing behind', async (context) => {
  // Arrange
  const page = await openStrip(context, 420)
  if (!page) return
  await page.receive({
    ...testReplay,
    replayMoment:
      'Recorded state · The server action validates the form fields and converts the amount to cents before the insert',
  })

  // Act
  await page.hover('#recorded-moment')
  const ofCutName = await tooltipAt(page, '#recorded-moment')
  await page.receive({ ...testReplay, replayMoment: 'Recorded output' })
  const ofShortName = await tooltipAt(page, '#recorded-moment')
  const describedBy = await page.read(
    `document.querySelector('#recorded-moment').getAttribute('aria-describedby')`,
  )

  // Assert
  assert.ok(ofCutName !== 'none')
  assert.deepEqual(ofCutName.rows, [
    [
      'Recorded state · The server action validates the form fields and converts the amount to cents before the insert',
    ],
  ])
  assert.equal(ofShortName, 'none')
  assert.equal(describedBy, null)
})

// Value: protects=the learner who reads on after the keyboard stood on a control: its tooltip moves with it and goes when it is scrolled away; fails_when=it stays at the edge of the pane, over the text, until the next key; why_new=the review of 0.2.201: it was placed again at every scroll, and kept inside the pane; seam=a pane too low for the replay's summary; no_claim=the wheel of a real mouse
test('a tooltip at the keyboard’s focus follows its control as the page scrolls and leaves with it', async (context) => {
  // Arrange
  const page = await openHelpPage(context, studyHtml('context'))
  if (!page) return
  await page.resize(420, 240)
  await page.receive({ ...testReplay, playbackPanelVisible: true })
  const control = '.learning-header [data-shortcut-help]'
  /** Scrolls the page and waits until it has painted what the scroll brought. */
  const scrollTo = (topPx: number): Promise<unknown> =>
    page.read(
      `new Promise((resolve) => { addEventListener('scroll', () => requestAnimationFrame(() => resolve(true)), { once: true }); window.scrollTo(0, ${topPx}) })`,
    )
  await page.press('Tab')

  // Act
  const atFocus = await tooltipAt(page, control)
  await scrollTo(6)
  const afterLittle = await tooltipAt(page, control)
  await scrollTo(150)
  const afterMuch = await tooltipAt(page, control)

  // Assert
  assert.ok(atFocus !== 'none' && afterLittle !== 'none')
  assert.deepEqual(atFocus.rows, [['Keyboard shortcuts', '?']])
  assert.equal(afterLittle.distancePx, 8)
  assert.equal(afterMuch, 'none')
})

// Value: protects=the learner on the keyboard: Tab shows a control's keys, and the next key takes the tooltip away, so it never lies over what the key changes; fails_when=the focus shows nothing, a pointer that passes elsewhere hides it, or it stays over the strip while the learner steps through the replay; why_new=Issue 512, criterion 8; seam=the message of a real open replay; no_claim=a screen reader's own words
test('the tooltip shows at the keyboard’s focus, stays while the pointer passes elsewhere and leaves with the next key', async (context) => {
  // Arrange
  const page = await openStrip(context, 1300)
  if (!page) return

  // Act
  await page.press('Tab')
  const first = await page.focused()
  const atFirst = await tooltipAt(
    page,
    '#recording-transport [data-shortcut-help]',
  )
  await page.hover('#playback-toggle')
  await page.hover('#recording-status')
  const afterPointerPassed = await tooltipAt(
    page,
    '#recording-transport [data-shortcut-help]',
  )
  await page.focus('#playhead')
  const atSlider = await tooltipAt(page, '#playhead')
  await page.press('ArrowRight')
  const afterStep = await tooltipAt(page, '#playhead')

  // Assert
  assert.equal(first, '', 'the help control has no id')
  assert.ok(atFirst !== 'none')
  assert.deepEqual(atFirst.rows, [['Keyboard shortcuts', '?']])
  assert.deepEqual(afterPointerPassed, atFirst)
  assert.ok(atSlider !== 'none')
  assert.deepEqual(atSlider.rows, [EXACT_TIME, ...EVENT_KEYS])
  assert.equal(afterStep, 'none')
  assert.equal(await page.moves(), 1, 'the key still moved the replay')
})

// Value: protects=the keys being those of the replay that is open now, and the page's own words, such as the exact time, standing in the same tooltip; fails_when=the slider keeps the keys of the replay before, or a title written while the tooltip is shown opens the browser's own beside it; why_new=Issue 512: the slider's text was rewritten for each kind of replay; seam=the slider's marks are changed by hand; no_claim=which words a page writes there
test('a shown tooltip follows the slider to another kind of replay and takes in the words the page gives the control', async (context) => {
  // Arrange
  const page = await openStrip(context, 1300)
  if (!page) return
  await page.hover('#playhead')

  // Act
  await page.read(
    `delete document.querySelector('#playhead').dataset.replayFamily`,
  )
  const ofRecording = await tooltipAt(page, '#playhead')
  await page.read(
    `document.querySelector('#playhead').title = '0:18.250 of 3:16.000'`,
  )
  const withTitle = await tooltipAt(page, '#playhead')
  await page.read(
    `document.querySelector('#playhead').dataset.tooltip = '0:19.000 of 3:16.000'`,
  )
  const withWords = await tooltipAt(page, '#playhead')

  // Assert
  assert.ok(
    ofRecording !== 'none' && withTitle !== 'none' && withWords !== 'none',
  )
  assert.deepEqual(ofRecording.rows, [
    EXACT_TIME,
    ['Seek backward one second', '←', '↓'],
    ['Seek forward one second', '→', '↑'],
    ['Seek backward 10 seconds', 'Page Down'],
    ['Seek forward 10 seconds', 'Page Up'],
    ['Seek recording start', 'Home'],
    ['Seek recording end', 'End'],
  ])
  assert.deepEqual(withTitle.rows[0], ['0:18.250 of 3:16.000'])
  assert.equal(withTitle.browserTooltip, '')
  assert.deepEqual(withWords.rows[0], ['0:19.000 of 3:16.000'])
  assert.equal(withWords.rows.length, 7)
  assert.equal(withWords.isInPane, true)
})

// Value: protects=a screen reader hearing the control's keys, and what described the control before, also on a page whose own content carries the tooltip's id; fails_when=the control is described by the page's element, which stands first, or loses its own description; why_new=Cycle 0046 row 101, held until now on a hand-written page (installShortcutHelp.test.ts); seam=a page made for the ids; no_claim=the publisher, which keeps such ids apart
test('on a page whose content carries the tooltip’s id a focused control is described by its own words and the tooltip, and by its own words alone afterwards', async (context) => {
  // Arrange
  const page = await openHelpPage(
    context,
    `<!doctype html><html><head></head><body><p id="shortcut-tooltip">A paragraph of the page</p><p id="own">Opens a list</p><button data-shortcut-help aria-describedby="own">Help</button><script>${shortcutTooltipScript([KEYBOARD_SHORTCUTS_SHORTCUT])}</script></body></html>`,
  )
  if (!page) return
  const describedBy = (): Promise<unknown> =>
    page.read(
      `document.querySelector('button').getAttribute('aria-describedby')`,
    )

  // Act
  await page.press('Tab')
  const shown = await tooltipAt(page, 'button')
  const ids = await describedBy()
  await page.press('Shift+Tab')

  // Assert
  assert.ok(shown !== 'none')
  assert.equal(shown.description, 'Opens a list Keyboard shortcuts ?')
  assert.equal(ids, 'own shortcut-tooltip-2')
  assert.equal(await describedBy(), 'own')
})

// Value: protects=the reader of a generated Wiki, in both of its themes: the same tooltip at the ? control and at the heading search, one and not two, readable, with a frame around the key; fails_when=the served Wiki has styles of its own that leave it a bar in the corner, as until 0.2.200, or the page's own hint stands beside it; why_new=Issue 512, criterion 8, "in the generated Wiki as well"; seam=a Wiki the shipped publisher wrote, served by the real reader; no_claim=a Wiki opened from disk (the next test) and the learner's own browser
test('the served Wiki shows one framed tooltip at its ? control and at the heading search, readable in the light and the dark theme', async (context) => {
  // Arrange
  const wiki = await publishedWikiFixture()
  context.after(() => wiki.cleanup())
  const reader = await startDeepWikiReader(
    wiki.outputDirectory,
    wiki.projectRoot,
    async () => ({ handoff: 'unused' }),
  )
  context.after(() => reader.close())
  const page = await openHelpPage(
    context,
    '<!doctype html><html><head></head><body></body></html>',
  )
  if (!page) return
  await page.resize(1300, 800)
  await page.open(reader.url)

  // Act
  const seen: unknown[] = []
  for (const theme of ['light', 'dark']) {
    await page.read(
      `document.documentElement.dataset.theme = ${JSON.stringify(theme)}`,
    )
    for (const control of ['[data-shortcut-help]', '#codebook-heading-query']) {
      await page.hover(control)
      const tooltip = await tooltipAt(page, control)
      const { faintTexts } = readContrast(
        await page.read(`(${readPageContrast.toString()})()`),
      )
      assert.ok(tooltip !== 'none')
      seen.push([
        tooltip.rows,
        tooltip.isInPane && tooltip.isClear,
        tooltip.browserTooltip,
        faintTexts.filter((text) => text.includes('shortcut')),
      ])
    }
  }
  await page.click('[data-shortcut-help]')
  const list = await page.read(
    `[...document.querySelectorAll('dialog[open] .shortcut-row')].map((row) => row.textContent)`,
  )

  // Assert
  assert.deepEqual(seen, [
    [[['Keyboard shortcuts', '?']], true, '', []],
    [[['Find a heading', '/']], true, '', []],
    [[['Keyboard shortcuts', '?']], true, '', []],
    [[['Find a heading', '/']], true, '', []],
  ])
  assert.deepEqual(list, [
    'Keyboard shortcuts?',
    'Find a heading/',
    'Close keyboard shortcutsEsc',
  ])
})

// Value: protects=the reader of a Wiki opened from disk, where no reader of Codebook adds its script: the heading search shows its key in a frame at the pointer and at the keyboard, and nothing lies over the hits once a letter is typed; fails_when=the hint is the browser's own sentence, stays over the hits, or a script of the page would have to change for it; why_new=Issue 512, criterion 8, "in the generated Wiki as well"; seam=a page the shipped publisher wrote; no_claim=the browser's file pages
test('a Wiki opened from disk frames the key of its heading search until the first letter', async (context) => {
  // Arrange
  const wiki = await publishedWikiFixture()
  context.after(() => wiki.cleanup())
  const page = await openHelpPage(
    context,
    await readFile(join(wiki.outputDirectory, 'index.html'), 'utf8'),
  )
  if (!page) return
  await page.resize(1300, 800)
  const hint = (): Promise<unknown> =>
    page.read(`(() => {
      const hint = document.querySelector('.heading-key')
      return hint.checkVisibility() ? [hint.textContent, hint.querySelector('kbd').textContent, document.querySelector('#codebook-heading-query').title] : 'none'
    })()`)

  // Act
  const atRest = await hint()
  await page.hover('#codebook-heading-query')
  const atPointer = await hint()
  await page.hover('h1')
  await page.press('/')
  const atKeyboard = await hint()
  await page.press('f')
  const whileTyping = await hint()

  // Assert
  assert.deepEqual(
    [atRest, atPointer, atKeyboard, whileTyping],
    [
      'none',
      ['Find a heading /', '/', ''],
      ['Find a heading /', '/', ''],
      'none',
    ],
  )
})

/** Reads what {@link readPageContrast} answered. */
function readContrast(answer: unknown): { faintTexts: string[] } {
  assert.ok(typeof answer === 'object' && answer !== null)
  assert.ok('faintTexts' in answer && Array.isArray(answer.faintTexts))
  return { faintTexts: answer.faintTexts.map(String) }
}
