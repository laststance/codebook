import assert from 'node:assert/strict'
import { after, test, type TestContext } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { studyHtml } from '../ui/studyHtml'

import {
  EDITOR_THEMES,
  wearTheme,
  type EditorThemeName,
} from './utils/editorThemes'
import { guardedVisitStudy } from './utils/guardedVisitStudy'
import { openHelpPage, type HelpPage } from './utils/helpPage'
import { readPageContrast, type PageContrast } from './utils/readPageContrast'
import { closeRealChrome } from './utils/realChromePage'
import { severalPagesStudy } from './utils/severalPagesStudy'
import { shownPagesReplay } from './utils/shownPagesReplay'
import { typedTextStudy } from './utils/typedTextStudy'

after(closeRealChrome)

/** Shows the replay of a study at one of its pauses in the pane of the Learning summary, as wide as beside an application. */
async function openSummary(
  context: TestContext,
  study: ConfiguredStudy,
  pause: number,
): Promise<HelpPage | undefined> {
  const message = await shownPagesReplay(study, pause)
  const page = await openHelpPage(context, studyHtml('context'))
  if (!page) return undefined
  await page.resize(420, 900)
  await page.receive(message)
  return page
}

/** Reads the text of each element, as a screen reader gets it: its label where it has one. Where a label of the drawing breaks into lines depends on the machine's font, so its lines are read as one. */
const wordsOf = (page: HelpPage, selector: string): Promise<unknown> =>
  page.read(
    `Array.from(document.querySelectorAll(${JSON.stringify(selector)}), (element) => element.getAttribute('aria-label') ?? (element.querySelector('tspan') ? Array.from(element.querySelectorAll('tspan'), (line) => line.textContent.trim()).join(' ') : element.textContent))`,
  )

// Value: protects=a learner who follows a path over several pages reads at the selected stop on which page they are, also where the stop before lay on the same one, and how Codebook knows it; fails_when=the selected step or the line of the moment leaves the page out, or shows one that was only asked for as if the browser had shown it
test('the selected moment names its page beside its file, and its line says how Codebook knows the page', async (context) => {
  // Arrange: the third stop lies on the page of the second one.
  const page = await openSummary(context, severalPagesStudy(), 2)
  if (!page) return

  // Act
  const beside = await page.read(
    `document.querySelector('#learning-step .step-links').innerText.split('\\n').filter(Boolean)`,
  )
  const line = await page.read(
    `document.querySelector('#observation').innerText`,
  )

  // Assert
  assert.deepEqual(beside, ['src/theme.ts', 'on /reception/bookings'])
  assert.equal(
    line,
    'Recorded observation · 6.00 s\nPage: /reception/bookings · The page was on its way there; the browser did not show it yet.',
  )
})

// Value: protects=a learner who asked what happens at a page they may not see reads the answer at the selected stop; fails_when=where the application sent the visitor stands in a tooltip alone, or the stop reads as if the visitor had stood on the page
test('a stop in the proxy says where the visit was sent', async (context) => {
  // Arrange: the second stop stands in the proxy.
  const page = await openSummary(context, guardedVisitStudy(), 1)
  if (!page) return

  // Act
  const words = {
    place: await page.read(
      `document.querySelector('#learning-step-page').innerText`,
    ),
    request: await page.read(
      `document.querySelector('#learning-step-request').innerText`,
    ),
  }

  // Assert
  assert.equal(words.place, 'asked for /reception/bookings')
  assert.equal(
    words.request,
    "This request went to the page's address; nothing was answered yet at this moment. The visit of operation 4 as a whole: /reception/bookings answered with status 307 and sent the browser to /sign-in.",
  )
})

for (const { says, resultPage, shown } of [
  {
    says: 'names the page of the result, not that of the last stop',
    resultPage: '/reception/bookings/sent',
    shown: 'on /reception/bookings/sent',
  },
  {
    says: 'names no page when nobody could tell which one the result shows',
    resultPage: undefined,
    shown: '',
  },
])
  // Value: protects=a learner who reads the last step sees where the path ended; fails_when=the page of the stop before it, which the replay still holds, is shown in its place
  test(`the step of the result ${says}`, async (context) => {
    // Arrange: the replay holds the last stop, on /reception/bookings.
    const { recording, ...message } = await shownPagesReplay(
      severalPagesStudy(),
      2,
    )
    const page = await openHelpPage(context, studyHtml('context'))
    if (!page) return

    // Act
    await page.receive({
      ...message,
      recording: {
        ...recording!,
        learningSummary: {
          ...recording!.learningSummary!,
          resultSteps: [
            { stepId: 'show', ...(resultPage && { page: resultPage }) },
          ],
        },
      },
    })

    // Assert
    assert.equal(
      await page.read(
        `document.querySelector('#learning-step-page').innerText`,
      ),
      shown,
    )
  })

// Value: protects=the learner sees in the sequence, in the list of its steps, in the Trace Table and in the list of moments where the path comes to another page, and a screen reader says the same words; fails_when=a list leaves the page out, repeats it at each stop, or hides it from the accessible name
test('the sequence, its steps, the Trace Table and the observed moments name a page where the path comes to it', async (context) => {
  // Arrange
  const page = await openSummary(context, severalPagesStudy(), 1)
  if (!page) return

  // Act
  const words = {
    sequence: await wordsOf(page, '#learning-sequence svg > text'),
    steps: await wordsOf(page, '#learning-steps .step-title'),
    rows: await wordsOf(page, '#learning-figures tbody th'),
    moments: await wordsOf(page, '#moments button'),
  }

  // Assert
  assert.deepEqual(words, {
    sequence: [
      '1. Send the booking',
      'on /reception/bookings/create',
      '2. Store the booking',
      '3. Draw the list',
      'on /reception/bookings',
      '4. Show the list',
    ],
    steps: [
      '1. Send the booking observed on /reception/bookings/create',
      '2. Store the booking source-derived',
      '3. Draw the list observed on /reception/bookings',
      '4. Show the list observed',
    ],
    rows: [
      'Before the press 2.00 s · theme.ts:1 · on /reception/bookings/create',
      'On the server 4.00 s · mode.ts:1 · on /reception/bookings',
      '6.00 s · theme.ts:1',
    ],
    moments: [
      'Theme · 2.00 s · on /reception/bookings/create',
      'Server action · src/mode.ts:1 · 4.00 s · on /reception/bookings',
      'Theme · 6.00 s',
    ],
  })
})

// Value: protects=a learner who uses a screen reader hears of a server stop on which page it lies as they step to it; fails_when=the announcement names the stop alone
test('the announcement of a server stop says its page', async (context) => {
  // Arrange
  const message = await shownPagesReplay(severalPagesStudy(), 1)
  const page = await openHelpPage(context, studyHtml('moments'))
  if (!page) return

  // Act
  await page.receive({ ...message, playbackPanelVisible: true })

  // Assert
  assert.equal(
    await page.read(
      `document.querySelector('#pause-announcement').textContent`,
    ),
    'Selected stop: Server action · src/mode.ts:1 · on /reception/bookings',
  )
})

// Value: protects=the label of a step and its page stay two texts over their arrow, each inside the drawing; fails_when=the page is drawn over the label, over the arrow or past the edge of a narrow pane
test('the page of a step stands between its label and its arrow, inside a narrow drawing', async (context) => {
  // Arrange: the last step, which stays on the lifeline at the left edge, comes to a page with a long name.
  const study = severalPagesStudy()
  const [form, list, shown] = study.observations
  const page = await openSummary(
    context,
    {
      ...study,
      observations: [
        form!,
        list!,
        {
          ...shown!,
          page: { path: '/reception/bookings/of-today', basis: 'address' },
        },
      ],
    },
    1,
  )
  if (!page) return
  await page.resize(260, 900)

  // Act
  const places = await page.read(`(() => {
    const drawing = document.querySelector('#learning-sequence svg')
    const edges = drawing.getBoundingClientRect()
    return Array.from(drawing.querySelectorAll('.sequence-page'), (page) => {
      const [label, own, arrow] = [page.previousElementSibling, page, page.previousElementSibling.previousElementSibling].map((part) => part.getBoundingClientRect())
      return [label.bottom <= own.top + 3, own.bottom <= arrow.bottom, own.left >= edges.left, own.right <= edges.right]
    })
  })()`)

  // Assert
  assert.deepEqual(places, [
    [true, true, true, true],
    [true, true, true, true],
    [true, true, true, true],
  ])
})

for (const theme of Object.keys(EDITOR_THEMES) as EditorThemeName[])
  // Value: protects=the quieter words can be read in every supported theme, on a button too; fails_when=the page's name falls below 4.5:1
  test(`the name of a page can be read in ${theme}`, async (context) => {
    // Arrange
    const page = await openSummary(context, severalPagesStudy(), 1)
    if (!page) return
    await page.read(wearTheme(theme))
    // The observed moments stand behind More.
    await page.read(`document.querySelector('#replay-more').open = true`)

    // Act
    const { faintTexts, textCount } = (await page.read(
      `(${readPageContrast.toString()})()`,
    )) as PageContrast

    // Assert
    assert.ok(textCount > 40)
    assert.deepEqual(
      faintTexts.filter((text) => text.includes('/reception')),
      [],
    )
  })

// Value: protects=the replays a learner saved before look as they did; fails_when=a study without pages is drawn with a word, an empty line or an empty mark of a page
test('the replay of a study that names no pages is drawn without a trace of a page', async (context) => {
  // Arrange
  const page = await openSummary(context, typedTextStudy(), 1)
  if (!page) return

  // Act
  const drawn = {
    line: await page.read(`document.querySelector('#observation').innerText`),
    beside: await page.read(
      `document.querySelector('#learning-step .step-links').innerText.split('\\n').filter(Boolean)`,
    ),
    label: await page.read(
      // Where it stands depends on the width of the machine's font.
      `document.querySelector('#learning-sequence svg > text').outerHTML.replace(/ [xy]="[^"]*"/g, '')`,
    ),
    step: await page.read(
      `document.querySelector('#learning-steps .step-title').innerHTML`,
    ),
    moment: await page.read(
      `document.querySelector('#moments button').innerHTML`,
    ),
    marks: await page.read(
      `document.querySelectorAll('.sequence-page, .step-page, .moment-page').length`,
    ),
  }

  // Assert
  assert.deepEqual(drawn, {
    line: 'Server action · src/mode.ts:1 · Recorded observation · 4.00 s',
    beside: ['src/mode.ts'],
    label:
      '<text text-anchor="middle" data-step="send">1. Send the booking</text>',
    step: '<span>1. Send the booking</span> <small class="step-evidence" data-evidence="observed">observed</small>',
    moment: 'Theme · 2.00 s',
    marks: 0,
  })
})
