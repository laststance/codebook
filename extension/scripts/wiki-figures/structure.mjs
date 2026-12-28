import { createRequire } from 'node:module'

const { READING_ROOM, STRUCTURE_RECORDS } = createRequire(import.meta.url)(
  '../../dist/tests/utils/structureRecords.js',
)

/** The folder of the sample project the invented reading room stands in, so its files meet no other of the sample. */
const ROOM_FOLDER = 'reading-room'
/** The records of the unit tests, with every path below {@link ROOM_FOLDER}. */
const RECORDS = JSON.parse(
  JSON.stringify(STRUCTURE_RECORDS)
    .replaceAll('"path":"', `"path":"${ROOM_FOLDER}/`)
    .replace(/"paths":\["/g, `"paths":["${ROOM_FOLDER}/`),
)

/** The sample page that holds one figure of each kind of the family. */
const STRUCTURE_PAGE = {
  path: 'pages/structure.html',
  title: 'How the reading room is built',
  section: 'Guide',
  contentHtml: `<h2 id="structure">Structure</h2>${RECORDS.map(({ id }) => `<figure data-codebook-explainer="${id}"></figure>`).join('')}`,
  sources: [{ path: `${ROOM_FOLDER}/lib/books.ts`, line: 6 }],
  outline: [{ id: 'structure', label: 'Structure' }],
  explainers: { version: 3, records: RECORDS },
}

/** Operates the figures of a project's structure in real Chrome: by pointer, by keyboard, without their script, and laid out at four widths in both themes. It runs in the browser CLI as text ({@link figureFlowText}), so it uses only its arguments and what it defines itself. @example await checkStructure(page, options, tools) */
async function checkStructure(page, options, { record, openWiki, motionOf }) {
  /** Opens the page with the figures. @example await open(1280) */
  const open = (width) => openWiki(width, 900, options.page)
  /** Reads a figure as it stands: the shown panel, what is pressed and lit, the rows in view, what the script said and which control has the focus. @example (await stateOf('call-tree')).rows.length */
  const stateOf = (kind) =>
    page.evaluate((name) => {
      const figure = document.querySelector(`figure[data-explainer=${name}]`)
      const isShown = (element) =>
        element.checkVisibility({ visibilityProperty: true })
      const wordsOf = (selector) =>
        [...figure.querySelectorAll(selector)]
          .filter(isShown)
          .map((element) => element.textContent.replace(/\s+/g, ' ').trim())
      return {
        isLive: 'live' in figure.dataset,
        panel: wordsOf('.xp-panel > p:first-child').join(' / '),
        pressed: wordsOf('[aria-pressed=true]'),
        lit: wordsOf('.xp-lit:not(.xp-line)'),
        rows: wordsOf('.xp-label'),
        said: figure.querySelector('[data-said]').textContent,
        focused: figure.contains(document.activeElement)
          ? document.activeElement.textContent
          : null,
      }
    }, kind)
  const figureOf = (kind) => page.locator(`figure[data-explainer=${kind}]`)

  const operateWithThePointer = async () => {
    await open(1280)
    const first = {
      tree: await stateOf('component-tree'),
      matrix: await stateOf('dependency-structure-matrix'),
    }
    // Act: a row folds and opens again.
    const fold = figureOf('call-tree').locator('button[data-fold]').nth(1)
    await fold.click()
    const folded = await stateOf('call-tree')
    await fold.click()
    const opened = await stateOf('call-tree')
    // Act: one press in each figure that has something to choose.
    await figureOf('component-tree')
      .getByRole('button', { name: 'book', exact: true })
      .click()
    const followed = await stateOf('component-tree')
    await figureOf('stack-diagram')
      .getByRole('button', { name: /^PostgreSQL/ })
      .click()
    const stack = await stateOf('stack-diagram')
    await figureOf('dependency-structure-matrix')
      .getByRole('button', { name: '2 from interface to data' })
      .click()
    const matrix = await stateOf('dependency-structure-matrix')
    await figureOf('ui-to-code-map')
      .getByRole('button', { name: 'Lent or not' })
      .click()
    const map = await stateOf('ui-to-code-map')
    await figureOf('semantic-zoom')
      .getByRole('button', { name: 'Reading room look inside' })
      .click()
    const zoomed = await stateOf('semantic-zoom')
    const motion = await motionOf()
    // Assert
    record(
      'in the Wiki reader a row of a tree folds and opens, a chosen prop, part, number, area or level shows its own words and code, lights what belongs to it, and nothing moves',
      { first, folded, opened, followed, stack, matrix, map, zoomed, motion },
      {
        isEveryFigureStarted:
          first.tree.isLive &&
          first.matrix.isLive &&
          [opened, followed, stack, matrix, map, zoomed].every(
            (state) => state.isLive,
          ),
        doesTheRowFold:
          folded.rows.join() === 'Shelf,findBooks' &&
          opened.rows.join() === 'Shelf,findBooks,query,pool.query,toBook',
        doesTheTreeBeginWithItsFirstProp:
          first.tree.panel ===
            'topic: Page gives it to Filter on line 9, to Shelf on line 11.' &&
          first.tree.lit.length === 3,
        isThePropFollowed:
          followed.panel === 'book: Shelf gives it to Cover on line 9.' &&
          followed.said === followed.panel &&
          followed.pressed.join() === 'book' &&
          followed.lit.length === 2 &&
          followed.lit[0].includes('Shelf') &&
          followed.lit[1].includes('Cover'),
        doesThePartShowItsLine:
          stack.panel === 'PostgreSQL stands on reading-room/compose.yaml:3' &&
          stack.lit.some((words) => words.startsWith('Next.js → PostgreSQL')) &&
          !stack.lit.some((words) => words.startsWith('React')),
        doesTheNumberShowItsImports:
          first.matrix.panel === 'pages → interface: 2 imports' &&
          matrix.panel === 'interface → data: 2 imports' &&
          matrix.lit.join() === '3 data,2 interface,2 from interface to data',
        doesTheAreaShowItsCode:
          map.panel ===
            'Lent or not is drawn by Cover: reading-room/ui/cover.tsx:7' &&
          map.lit.join() === 'Lent or not',
        doesTheBoxLeadInside:
          zoomed.panel === 'Running parts: inside Reading room' &&
          zoomed.pressed.join() === '2 Running parts',
        // The pressed box is gone; the keyboard goes on from the level it led to.
        isTheFocusKept: zoomed.focused === '2 Running parts',
        doesNothingMove: motion.running === 0 && motion.transitions === 0,
      },
    )
  }
  const operateWithTheKeyboard = async () => {
    await open(1280)
    // Act: every stop of the Tab key in the figures.
    const stops = []
    await page.focus('figure[data-explainer] a, figure[data-explainer] button')
    for (let count = 0; count < 260; count += 1) {
      const stop = await page.evaluate(() => {
        const element = document.activeElement
        const figure = element.closest('figure[data-explainer]')
        const style = getComputedStyle(element)
        return figure
          ? {
              kind: figure.dataset.explainer,
              tag: element.tagName,
              isShown: element.checkVisibility({ visibilityProperty: true }),
              hasRing:
                style.outlineStyle === 'solid' && style.outlineWidth === '2px',
            }
          : null
      })
      if (!stop) break
      stops.push(stop)
      await page.keyboard.press('Tab')
    }
    const buttonsIn = (kind) =>
      stops.filter((stop) => stop.kind === kind && stop.tag === 'BUTTON').length
    // Act: Enter folds, Space chooses.
    await figureOf('annotated-file-tree')
      .locator('button[data-fold]')
      .first()
      .focus()
    await page.keyboard.press('Enter')
    const folded = await stateOf('annotated-file-tree')
    await figureOf('ui-to-code-map')
      .getByRole('button', { name: 'List of topics' })
      .focus()
    await page.keyboard.press('Space')
    const chosen = await stateOf('ui-to-code-map')
    // Assert
    record(
      'every button and link of the structure figures is reached with the Tab key and shows its ring, Enter folds a row and Space chooses an area, and the key keeps its place',
      { stops: stops.length, folded, chosen },
      {
        isEveryStopShown: stops.every((stop) => stop.isShown && stop.hasRing),
        isEveryButtonReached:
          buttonsIn('annotated-file-tree') === 5 &&
          buttonsIn('component-tree') === 6 &&
          buttonsIn('call-tree') === 3 &&
          buttonsIn('stack-diagram') === 3 &&
          buttonsIn('dependency-structure-matrix') === 2 &&
          buttonsIn('ui-to-code-map') === 4 &&
          buttonsIn('semantic-zoom') === 4,
        doesEnterFold: folded.rows.join() === 'reading-room/',
        doesSpaceChoose: chosen.panel.startsWith(
          'List of topics is drawn by Filter',
        ),
        isTheFocusKept: chosen.focused === 'List of topics',
      },
    )
  }
  const readWithoutTheScript = async () => {
    // Arrange: a reader that does not know this script, as an older Codebook: its policy lacks that hash and keeps the others.
    const address = `${options.url}${options.page}`
    await page.route(address, async (route) => {
      const response = await route.fetch()
      const headers = response.headers()
      await route.fulfill({
        response,
        headers: {
          ...headers,
          'content-security-policy': headers['content-security-policy'].replace(
            ` 'sha256-${options.scriptHash}'`,
            '',
          ),
        },
      })
    })
    // Act
    await open(1280)
    const shown = await page.evaluate(() => {
      const isShown = (element) =>
        element.checkVisibility({ visibilityProperty: true })
      const countOf = (selector) =>
        [
          ...document.querySelectorAll(`figure[data-explainer] ${selector}`),
        ].filter(isShown).length
      return {
        controls: countOf(':is(button, input, select)'),
        rows: countOf('.xp-label'),
        numbers: countOf('.xp-matrix [data-press]'),
        areas: countOf('.xp-area'),
        boxes: countOf('.xp-box'),
        panels: countOf('.xp-panel'),
        still: countOf('.xp-still'),
      }
    })
    await page.screenshot({
      path: `${options.output}/structure-no-script.png`,
      fullPage: true,
    })
    await page.unroute(address)
    // Assert
    record(
      'a reader that does not know the script of the structure figures still shows every row of the trees, the whole matrix, the sketch and the first level, with no control that does nothing and a sentence that says how to operate each',
      shown,
      {
        isNoDeadControl: shown.controls === 0,
        isEveryRowShown: shown.rows >= 18,
        isTheMatrixShown: shown.numbers === 2,
        isTheSketchShown: shown.areas === 4,
        isTheFirstLevelShown: shown.boxes === 2,
        isOnePanelShownForEach: shown.panels === 5,
        doesEachFigureSayHow: shown.still === 7,
      },
    )
  }
  const layOut = async () => {
    const measured = {}
    // Act: the widths of the desktop baseline, the narrowest reader with three columns, and a window whose article is 300 px wide, in both themes.
    for (const width of [1600, 1280, 720, 340])
      for (const theme of ['light', 'dark']) {
        await open(width)
        if (theme === 'dark') await page.click('button#theme-toggle')
        measured[`${width} ${theme}`] = await page.evaluate(() => {
          const article = document.querySelector('.wiki-article')
          const right =
            article.getBoundingClientRect().left + article.clientWidth
          const luminanceOf = (colours) => {
            const context = document.createElement('canvas').getContext('2d')
            for (const colour of colours) {
              context.fillStyle = colour
              context.fillRect(0, 0, 1, 1)
            }
            return [...context.getImageData(0, 0, 1, 1).data]
              .slice(0, 3)
              .map((value) => value / 255)
              .map((value) =>
                value <= 0.04045
                  ? value / 12.92
                  : ((value + 0.055) / 1.055) ** 2.4,
              )
              .reduce(
                (sum, value, index) =>
                  sum + value * [0.2126, 0.7152, 0.0722][index],
                0,
              )
          }
          /** The colours that lie under an element, the lowest first. */
          const groundOf = (element) => {
            const colours = []
            for (let at = element; at; at = at.parentElement)
              colours.unshift(getComputedStyle(at).backgroundColor)
            return colours
          }
          const contrastOf = (element) => {
            const ground = groundOf(element)
            const [one, other] = [
              luminanceOf([...ground, getComputedStyle(element).color]),
              luminanceOf(ground),
            ]
            return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
          }
          const parts = [
            ...document.querySelectorAll('figure[data-explainer] *'),
          ].filter((element) =>
            element.checkVisibility({ visibilityProperty: true }),
          )
          return {
            figurePx: document.querySelector('figure[data-explainer]')
              .clientWidth,
            articleOverflowPx: article.scrollWidth - article.clientWidth,
            // A wide table scrolls in its own frame.
            partsPastTheArticle: parts.filter(
              (element) =>
                !element.closest('.xp-scroll') &&
                element.getBoundingClientRect().right > right + 1,
            ).length,
            lowestContrast: Math.min(
              ...parts
                .filter((element) =>
                  [...element.childNodes].some(
                    (node) => node.nodeType === 3 && node.textContent.trim(),
                  ),
                )
                .map(contrastOf),
            ),
          }
        })
        for (const kind of [
          'component-tree',
          'dependency-structure-matrix',
          'semantic-zoom',
        ])
          await figureOf(kind).screenshot({
            path: `${options.output}/${kind}-${width}-${theme}.png`,
          })
      }
    const layouts = Object.values(measured)
    // Assert
    record(
      'the seven structure figures keep inside the article at 1600, 1280, 720 and 340 px in the light and the dark theme, and every word of them keeps a contrast of at least 4.5',
      measured,
      {
        doesNothingOverflow: layouts.every(
          (layout) =>
            layout.articleOverflowPx <= 0 && layout.partsPastTheArticle === 0,
        ),
        isTheNarrowestAbout300Px:
          measured['340 light'].figurePx >= 260 &&
          measured['340 light'].figurePx <= 320,
        isEveryWordReadable: layouts.every(
          (layout) => layout.lowestContrast >= 4.5,
        ),
      },
    )
  }
  for (const step of [
    operateWithThePointer,
    operateWithTheKeyboard,
    readWithoutTheScript,
    layOut,
  ])
    await step()
}

/** What the Wiki's Reader DOM check needs of this family. */
export const structure = {
  page: STRUCTURE_PAGE,
  // Its test is left out: no page explains it, and the sample Wiki has to explain every file.
  sources: Object.fromEntries(
    Object.entries(READING_ROOM)
      .filter(([path]) => !path.endsWith('.test.ts'))
      .map(([path, lines]) => [
        `${ROOM_FOLDER}/${path}`,
        `${lines.join('\n')}\n`,
      ]),
  ),
  check: checkStructure,
}
