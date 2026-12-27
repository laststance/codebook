import {
  COMPARING_EARLIER,
  COMPARING_PAGE,
  COMPARING_SOURCES,
} from './comparingSample.mjs'

/** Operates the four figures that compare and measure in real Chrome: by pointer, by keyboard, without their script, beside a broken one, and laid out at three widths and at 300 px in both themes. It runs in the browser CLI as text ({@link figureFlowText}), so it uses only its arguments and what it defines itself. @example await checkComparing(page, options, tools) */
async function checkComparing(page, options, { record, openWiki, motionOf }) {
  const versions = 'figure[data-explainer=before-after-toggle]'
  const diff = 'figure[data-explainer=literate-diff]'
  const matrix = 'figure[data-explainer=comparison-matrix]'
  const map = 'figure[data-explainer=treemap]'
  /** Opens the page with the four figures. @example await openPage(1280) */
  const openPage = (width) => openWiki(width, 800, options.page)
  /** Presses a control with the pointer, or focuses it and presses a key. @example await press(`${map} [data-back]`, 'Enter') */
  const press = async (selector, key) => {
    // Back at the first folder is marked as off and still takes a press, which changes nothing.
    if (!key) return page.click(selector, { force: true })
    await page.focus(selector)
    await page.keyboard.press(key)
  }
  /** Reads what the figures show now: only what a reader sees counts. @example (await stateNow()).matrix.columns */
  const stateNow = () =>
    page.evaluate(() => {
      const isShown = (element) =>
        element.checkVisibility({ visibilityProperty: true })
      const wordsOf = (selector) =>
        [...document.querySelectorAll(selector)]
          .filter(isShown)
          .map((element) => element.textContent.replace(/\s+/g, ' ').trim())
      const saidIn = (kind) =>
        document.querySelector(`figure[data-explainer=${kind}] [data-said]`)
          .textContent
      const focused = document.activeElement
      const toggle = 'figure[data-explainer=before-after-toggle]'
      const table = 'figure[data-explainer=comparison-matrix]'
      const sizes = 'figure[data-explainer=treemap]'
      return {
        focused:
          focused === document.body
            ? null
            : (focused.ariaLabel ?? focused.textContent),
        versions: {
          isLive: 'live' in document.querySelector(toggle).dataset,
          lines: wordsOf(`${toggle} .xp-line`),
          gaps: wordsOf(`${toggle} .xc-gap`),
          claims: wordsOf(`${toggle} .xc-claim`),
          numbers: [...document.querySelectorAll(`${toggle} .xp-line`)]
            .filter(isShown)
            .map((line) =>
              getComputedStyle(line, '::before').content.replaceAll('"', ''),
            ),
          // Where each line that did not change stands.
          kept: [...document.querySelectorAll(`${toggle} span.xp-line`)].map(
            (line) =>
              Math.round(
                line.getBoundingClientRect().top -
                  document.querySelector(toggle).getBoundingClientRect().top,
              ),
          ),
          said: saidIn('before-after-toggle'),
        },
        diff: {
          lines: [...document.querySelectorAll('.xc-parts > li')].map(
            (part) =>
              [...part.querySelectorAll('.xp-line')].filter(isShown).length,
          ),
          said: saidIn('literate-diff'),
        },
        matrix: {
          columns: wordsOf(`${table} [data-pick]`).length
            ? wordsOf(`${table} [data-pick]`)
            : wordsOf(`${table} thead button`),
          first: wordsOf(`${table} tbody tr:first-child td`),
          differing: wordsOf(`${table} .xc-differs th`),
          count: wordsOf(`${table} [data-count]`).join(),
          said: saidIn('comparison-matrix'),
        },
        map: {
          folder: wordsOf(`${sizes} .xc-folder`).join(),
          sizes: wordsOf(`${sizes} .xc-sizes li`),
          isBackOff: document
            .querySelector(`${sizes} [data-back]`)
            .getAttribute('aria-disabled'),
          said: saidIn('treemap'),
        },
      }
    })
  /** Presses each control of the four figures and keeps what they show after it. @example await operate('Enter') */
  const operate = async (key) => {
    const seen = { first: await stateNow() }
    await press(`${versions} [data-flip]`, key)
    seen.before = await stateNow()
    await press(`${versions} [data-flip]`, key)
    seen.after = await stateNow()
    await press(`${diff} li:nth-child(2) .xc-unfold`, key)
    seen.unfolded = await stateNow()
    await press(`${diff} li:nth-child(2) .xc-unfold`, key)
    seen.folded = await stateNow()
    // A value two things share, then the same again.
    const value = (row, column) =>
      `${matrix} tbody tr:nth-child(${row}) td:nth-of-type(${column}) button`
    await press(value(1, 2), key)
    seen.kept = await stateNow()
    await press(value(1, 2), key)
    seen.unkept = await stateNow()
    // Two names, then all.
    await press(`${matrix} thead th:nth-child(2) button`, key)
    seen.onePicked = await stateNow()
    await press(`${matrix} thead th:nth-child(4) button`, key)
    seen.twoPicked = await stateNow()
    await press(`${matrix} [data-all]`, key)
    seen.all = await stateNow()
    // A name whose column a value takes out of sight, then another name: the first one does not count until it is back.
    await press(`${matrix} thead th:nth-child(2) button`, key)
    await press(value(1, 2), key)
    await press(`${matrix} thead th:nth-child(3) button`, key)
    seen.oneInSight = await stateNow()
    await press(value(1, 2), key)
    seen.bothInSight = await stateNow()
    await press(`${matrix} [data-all]`, key)
    // A folder of the list, back, and the described part that stands in a folder.
    await press(
      `${map} .xc-panel:not([hidden]) .xc-sizes li:nth-child(1) button`,
      key,
    )
    seen.opened = await stateNow()
    await press(`${map} [data-back]`, key)
    seen.closed = await stateNow()
    await press(`${map} [data-back]`, key)
    seen.stillClosed = await stateNow()
    await press(`${map} .xc-named button`, key)
    seen.partOpened = await stateNow()
    await press(`${map} [data-back]`, key)
    return seen
  }
  const NOW = [
    '/** The page shows ten orders with their names. */',
    'export async function listOrders(db, page) {',
    'return db',
    ".select('orders')",
    ".join('customers')",
    '.limit(10)',
    '.offset(page * 10)',
    '}',
  ]
  const BEFORE = [
    '/** The page shows ten orders with their names. */',
    'export async function listOrders(db, page) {',
    "const orders = await db.select('orders').limit(10).offset(page * 10)",
    'for (const order of orders)',
    'order.customer = await db.find(order.customerId)',
    'return orders',
    '}',
  ]
  const ROOT = [
    '1 checkout/ 90 lines, 65%',
    '2 counts.ts 21 lines, 15%',
    '3 stores/ 20 lines, 14%',
    '4 orders.ts 8 lines, 6%',
  ]
  /** What operating the figures has to show, whatever pressed them. @example operationChecks(await operate()).isTheEarlierTextShown // => true */
  const operationChecks = (seen) => ({
    doesTheCodeOfTodayComeFirst:
      JSON.stringify(seen.first.versions.lines) === JSON.stringify(NOW) &&
      seen.first.versions.numbers.join() === '1,2,3,4,5,6,7,8' &&
      seen.first.versions.claims.join() === 'The database joins both tables.',
    isTheEarlierTextShown:
      JSON.stringify(seen.before.versions.lines) === JSON.stringify(BEFORE) &&
      seen.before.versions.numbers.join() === '1,2,3,4,5,6,7' &&
      seen.before.versions.said ===
        'Before: Every order asks for its customer.',
    doesNoOtherLineMove:
      JSON.stringify(seen.before.versions.kept) ===
      JSON.stringify(seen.first.versions.kept),
    doesASecondPressGoBack:
      JSON.stringify(seen.after.versions.lines) === JSON.stringify(NOW),
    doesAPartUnfoldAndFold:
      seen.unfolded.diff.lines[1] > seen.first.diff.lines[1] &&
      seen.unfolded.diff.lines[0] === seen.first.diff.lines[0] &&
      /^Part 2: \d+ unchanged lines around shown\.$/.test(
        seen.unfolded.diff.said,
      ) &&
      seen.folded.diff.lines[1] === seen.first.diff.lines[1],
    doesAValueKeepWhatSharesIt:
      seen.kept.matrix.columns.join() === 'FileStore,TableStore' &&
      seen.kept.matrix.count === '2 of 3' &&
      seen.kept.matrix.said ===
        '2 of 3 shown: FileStore, TableStore. They differ in 1 of 3 rows.' &&
      seen.unkept.matrix.columns.length === 3,
    doTwoNamesStandAlone:
      seen.onePicked.matrix.columns.length === 3 &&
      seen.twoPicked.matrix.columns.join() === 'MemoryStore,TableStore' &&
      seen.twoPicked.matrix.differing.join() ===
        'After a restart,Several servers' &&
      seen.twoPicked.matrix.first.length === 2,
    doesShowAllGoBack:
      seen.all.matrix.columns.length === 3 &&
      seen.all.matrix.differing.length === 0,
    doesANameOutOfSightNotCount:
      seen.oneInSight.matrix.columns.join() === 'FileStore,TableStore' &&
      seen.bothInSight.matrix.columns.join() === 'MemoryStore,FileStore',
    doesAFolderOpen:
      seen.opened.map.folder === 'shelf/checkout/ 90 lines in 2 files' &&
      seen.opened.map.sizes.join(' | ') ===
        '1 steps.ts 60 lines, 67% | 2 price.ts 30 lines, 33%' &&
      seen.opened.map.said === 'Shown: shelf/checkout/ 90 lines in 2 files' &&
      seen.opened.map.isBackOff === 'false',
    doesBackCloseIt:
      JSON.stringify(seen.closed.map.sizes) === JSON.stringify(ROOT) &&
      seen.closed.map.isBackOff === 'true' &&
      JSON.stringify(seen.stillClosed.map.sizes) === JSON.stringify(ROOT),
    doesADescribedPartOpenItsFolder:
      seen.partOpened.map.folder === 'shelf/stores/ 20 lines in 3 files',
  })
  const operateWithThePointer = async () => {
    // Arrange
    await openPage(1280)
    const atRest = await stateNow()
    await page.waitForTimeout(options.figureRestMs)
    const later = await stateNow()
    // Act
    const seen = await operate()
    // The map itself: a press on a folder's cell, where its largest file stands, opens the folder.
    const largest = page
      .locator(`${map} .xc-panel:not([hidden]) rect.xc-opens`)
      .first()
    await largest.evaluate((cell) => cell.scrollIntoView({ block: 'center' }))
    const cell = await largest.boundingBox()
    await page.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2)
    const onTheMap = await stateNow()
    const motion = await motionOf()
    // Assert
    record(
      'the pointer switches a Before / After Toggle between both versions while no unchanged line moves, unfolds the lines around a part of a Literate Diff, narrows a Comparison Matrix by a shared value and to two names, and opens and leaves the folders of a Treemap in its list and on its map, while nothing starts by itself',
      { atRest, seen, onTheMap: onTheMap.map, motion },
      {
        ...operationChecks(seen),
        isNothingSaidBeforeAPress:
          atRest.versions.said === '' && atRest.map.said === '',
        doesNothingStartByItself:
          JSON.stringify(later) === JSON.stringify(atRest),
        doesTheMapOpenAFolder:
          onTheMap.map.folder === 'shelf/checkout/ 90 lines in 2 files',
        doesNothingMove: motion.running === 0 && motion.transitions === 0,
      },
    )
  }
  const operateWithTheKeyboard = async () => {
    // Arrange: motion is reduced, as a learner may have set it.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openPage(1280)
    // Act: the order of the tab stops, then the same operations by Enter and by Space.
    await page.focus('.source-files summary')
    const stops = []
    for (let stop = 0; stop < 50; stop += 1) {
      await page.keyboard.press('Tab')
      const reached = await page.evaluate(() => {
        const element = document.activeElement
        const figure = element.closest('figure[data-explainer]')
        const style = getComputedStyle(element)
        return figure
          ? {
              kind: figure.dataset.explainer,
              name: (element.ariaLabel ?? element.textContent)
                .replace(/\s+/g, ' ')
                .trim(),
              hasRing:
                style.outlineStyle === 'solid' && style.outlineWidth === '2px',
            }
          : null
      })
      if (reached) stops.push(reached)
    }
    const namesOf = (kind) =>
      stops
        .filter((stop) => stop.kind === kind)
        .map((stop) => stop.name)
        .join(' | ')
    const byEnter = await operate('Enter')
    await openPage(1280)
    const bySpace = await operate('Space')
    const motion = await motionOf()
    await page.emulateMedia({ reducedMotion: null })
    // Assert
    record(
      'the keyboard operates the four figures that compare and measure by Enter and by Space with reduced motion as the pointer does, reaches their controls and links in reading order with a visible focus ring, and keeps the focus on the pressed control, or on Back when a folder opens and its name goes away',
      { stops, byEnter, bySpace, motion },
      {
        ...operationChecks(byEnter),
        doesSpaceDoTheSame: Object.values(operationChecks(bySpace)).every(
          Boolean,
        ),
        isTheToggleInOrder:
          namesOf('before-after-toggle') ===
          'Before or After: After is shown | shelf/orders.ts:1–8',
        isTheMatrixInOrder:
          namesOf('comparison-matrix') ===
          'Show all | MemoryStore | shelf/stores/memory.ts:1 | FileStore | shelf/stores/file.ts:3 | TableStore | shelf/stores/table.ts:3 | line 2 | kept | line 5 | kept | line 5 | no | no | line 5',
        isTheMapInOrder:
          namesOf('treemap') ===
          'Back | checkout/ | stores/ | shelf/checkout/steps.ts:1 | shelf/stores/table.ts | shelf/stores/table.ts:3',
        hasEveryStopARing: stops.every((stop) => stop.hasRing),
        doesTheFocusStay:
          byEnter.before.focused === 'Before or After: Before is shown' &&
          byEnter.kept.focused === 'kept' &&
          byEnter.twoPicked.focused === 'TableStore' &&
          byEnter.all.focused === 'Show all',
        doesTheFocusGoToBack:
          byEnter.opened.focused === 'Back' &&
          byEnter.stillClosed.focused === 'Back' &&
          byEnter.partOpened.focused === 'shelf/stores/table.ts',
        doesNothingMove: motion.running === 0 && motion.transitions === 0,
      },
    )
  }
  const readWithoutTheirScript = async () => {
    // Arrange: a reader that does not know this script, as an older Codebook: its policy lacks that hash and keeps the others.
    const refusals = []
    const note = (message) => {
      if (/Content Security Policy/.test(message.text()))
        refusals.push(message.text())
    }
    page.on('console', note)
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
    await openPage(1280)
    const shown = await page.evaluate(() => {
      const isShown = (element) =>
        element.checkVisibility({ visibilityProperty: true })
      const wordsOf = (selector) =>
        [...document.querySelectorAll(`figure[data-explainer] ${selector}`)]
          .filter(isShown)
          .map((element) => element.textContent.replace(/\s+/g, ' ').trim())
      return {
        controls: wordsOf(':is(button, input, output)'),
        gone: wordsOf('.xc-swap del').length,
        came: wordsOf('.xc-swap ins').length,
        claims: wordsOf('.xc-claim'),
        parts: wordsOf('.xc-title'),
        folds: wordsOf('.xc-unfold'),
        cells: wordsOf('.xc-matrix td').length,
        folders: wordsOf('.xc-folder'),
        sizes: wordsOf('.xc-sizes li').length,
        named: wordsOf('.xc-named li').length,
        still: wordsOf('.xp-still'),
      }
    })
    await page.screenshot({ path: `${options.output}/comparing-no-script.png` })
    await page.unroute(address)
    page.off('console', note)
    // Assert
    record(
      'a reader that does not know the script of the figures that compare and measure refuses it and still shows the first state of each: both versions with their sentences, every part of the change, the whole table, the map with its list and the described parts, with no control that does nothing',
      { shown, refusals },
      {
        isTheScriptRefused: refusals.length === 1,
        isNoDeadControl: shown.controls.length === 0,
        areBothVersionsShown:
          shown.gone === 4 &&
          shown.came === 5 &&
          shown.claims.join(' ') ===
            'Every order asks for its customer. The database joins both tables.',
        isEveryPartShown: shown.parts.length === 3 && shown.folds.length === 3,
        isTheWholeTableShown: shown.cells === 9,
        isTheMapShown:
          shown.folders.join() === 'shelf/ 139 lines in 7 files' &&
          shown.sizes === 4 &&
          shown.named === 2,
        doesEachSayHow:
          shown.still.length === 4 &&
          shown.still.every(
            (sentence) =>
              sentence ===
              'To operate this figure, open this Wiki with the newest Codebook.',
          ),
      },
    )
  }
  const startBesideABrokenOne = async () => {
    // Arrange: the served page without the first cell of the matrix, and with a folder of the map that leads back to one that is not there.
    const address = `${options.url}${options.page}`
    await page.route(address, async (route) => {
      const response = await route.fetch()
      const body = await response.text()
      await route.fulfill({
        response,
        body: body
          .replace(/<td role="cell" data-value="0">[^]*?<\/td>/, '')
          .replace(/data-holder="0"/, 'data-holder="9"'),
      })
    })
    // Act
    await openPage(1280)
    const live = await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('figure[data-explainer]')].map(
          (figure) => [
            figure.dataset.explainer,
            {
              isLive: 'live' in figure.dataset,
              controls: [...figure.querySelectorAll('button')].filter(
                (button) => button.checkVisibility(),
              ).length,
            },
          ],
        ),
      ),
    )
    await page.unroute(address)
    // Assert
    record(
      'a Comparison Matrix without one of its cells and a Treemap whose folder leads nowhere, as a hand-edited page may hold them, stay as printed without their controls, and the two figures beside them still start',
      live,
      {
        areTheBrokenOnesStill:
          !live['comparison-matrix'].isLive &&
          live['comparison-matrix'].controls === 0 &&
          !live.treemap.isLive &&
          live.treemap.controls === 0,
        doTheOthersStart:
          live['before-after-toggle'].isLive && live['literate-diff'].isLive,
      },
    )
  }
  const layThemOut = async () => {
    const measured = {}
    // Act: the widths of the product's desktop baseline, the narrowest reader with three columns, and figures of 300 px, in both themes.
    for (const width of [1600, 1280, 720, 300])
      for (const theme of ['light', 'dark']) {
        await openPage(width === 300 ? 720 : width)
        if (theme === 'dark') await page.click('button#theme-toggle')
        if (width === 300)
          await page.evaluate(() => {
            for (const figure of document.querySelectorAll(
              'figure[data-explainer]',
            ))
              figure.style.width = '300px'
          })
        measured[`${width} ${theme}`] = await page.evaluate(() => {
          const article = document.querySelector('.wiki-article')
          const isShown = (element) =>
            element.checkVisibility({ visibilityProperty: true })
          const channelsOf = (colours) => {
            const context = document.createElement('canvas').getContext('2d')
            for (const colour of colours) {
              context.fillStyle = colour
              context.fillRect(0, 0, 1, 1)
            }
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
          }
          const luminanceOf = (colours) =>
            channelsOf(colours)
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
          const contrastOf = (over, under) => {
            const [one, other] = [
              luminanceOf([...under, over]),
              luminanceOf(under),
            ]
            return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
          }
          const colourOf = (selector, name) =>
            getComputedStyle(document.querySelector(selector))[name]
          const ground = colourOf('body', 'backgroundColor')
          const code = colourOf('.xc-diff', 'backgroundColor')
          const on = (selector, ...under) =>
            contrastOf(colourOf(selector, 'color'), [ground, ...under])
          const cells = [...document.querySelectorAll('.xc-map rect')]
            .filter(isShown)
            .map((cell) => cell.getBoundingClientRect())
          const holds = (cell, label) =>
            label.left >= cell.left - 1 &&
            label.right <= cell.right + 1 &&
            label.top >= cell.top - 1 &&
            label.bottom <= cell.bottom + 1
          return {
            articleOverflowPx: article.scrollWidth - article.clientWidth,
            partsPastTheirFigure: [
              ...document.querySelectorAll('figure[data-explainer] *'),
            ].filter(
              (element) =>
                isShown(element) &&
                !element.closest('.xp-scroll') &&
                element.getBoundingClientRect().right >
                  element
                    .closest('figure[data-explainer]')
                    .getBoundingClientRect().right +
                    1,
            ).length,
            // The code of a part never needs to be moved sideways.
            tableOverflowPx: Math.max(
              ...[...document.querySelectorAll('figure .xp-scroll')].map(
                (box) => box.scrollWidth - box.clientWidth,
              ),
            ),
            labels: [...document.querySelectorAll('.xc-map text')].filter(
              isShown,
            ).length,
            labelsOutsideTheirCell: [
              ...document.querySelectorAll('.xc-map text'),
            ]
              .filter(isShown)
              .filter(
                (label) =>
                  !cells.some((cell) =>
                    holds(cell, label.getBoundingClientRect()),
                  ),
              )
              .map((label) => label.textContent),
            contrasts: {
              removed: on(
                '.xc-parts del',
                code,
                colourOf('.xc-parts del', 'backgroundColor'),
              ),
              added: on(
                '.xc-parts ins',
                code,
                colourOf('.xc-parts ins', 'backgroundColor'),
              ),
              hint: on('.xc-hint'),
              amount: on('.xc-amount'),
              fold: on('.xc-unfold'),
              label: contrastOf(colourOf('.xc-map text', 'fill'), [
                ground,
                colourOf('.xc-inner', 'fill'),
              ]),
            },
          }
        })
        await page.screenshot({
          path: `${options.output}/comparing-${width}-${theme}.png`,
        })
      }
    // On paper the switch cannot be pressed, so both versions stand there.
    await openPage(1280)
    await page.emulateMedia({ media: 'print' })
    const onPaper = (await stateNow()).versions
    await page.emulateMedia({ media: null })
    const layouts = Object.values(measured)
    // Assert
    record(
      'the four figures that compare and measure keep inside the article at 1600, 1280 and 720 px and inside 300 px in the light and the dark theme, every label of the map stands inside its cell, the words of a removed and an added line keep a contrast of at least 4.5, and a printed page holds both versions',
      { measured, onPaper },
      {
        doesNothingOverflow: layouts.every(
          (layout) =>
            layout.articleOverflowPx <= 0 && layout.partsPastTheirFigure === 0,
        ),
        doesTheTableFit: layouts.every((layout) => layout.tableOverflowPx <= 0),
        isEveryLabelInItsCell: layouts.every(
          (layout) =>
            layout.labels > 5 && layout.labelsOutsideTheirCell.length === 0,
        ),
        isEveryWordReadable: layouts.every(
          (layout) => Math.min(...Object.values(layout.contrasts)) >= 4.5,
        ),
        areBothVersionsOnPaper:
          onPaper.lines.length === 12 && onPaper.claims.length === 2,
      },
    )
  }
  for (const step of [
    operateWithThePointer,
    operateWithTheKeyboard,
    readWithoutTheirScript,
    startBesideABrokenOne,
    layThemOut,
  ])
    await step()
}

/** What the Wiki's Reader DOM check needs of this family; `earlier` are the files of the commit its figures compare with. */
export const comparing = {
  page: COMPARING_PAGE,
  sources: COMPARING_SOURCES,
  earlier: COMPARING_EARLIER,
  check: checkComparing,
}
