/**
 * Finds the way through two Wikis in real Chrome: the theme from page to page, the chapters, the path, the search by files, the declared languages, what the Wiki leaves out and cut lines, served by the reader and opened from disk.
 *
 * Every case opens browser contexts of its own, because the theme a reader chose is kept there.
 * It runs in the browser CLI as text (`figureFlowText`), so it uses only its arguments and what it defines itself.
 * @param page - The page of the check, which only leads to its browser.
 * @param options - `japanese` and `english`, each with `served` and `fromDisk`, the addresses of its folder; `withoutLanguage`, a page of a Wiki that names none; `longLinePage`; `output`, the folder for the pictures.
 * @param tools - `record`, which adds a case.
 * @example await checkWay(page, options, tools)
 */
export async function checkWay(page, options, { record }) {
  const browser = page.context().browser()
  const errors = []
  /** Runs steps in a browser context of its own and closes it. @param settings - The context's settings. @param beforeEach - Runs in each page before its own scripts. @example await inOwnBrowser({ colorScheme: 'dark' }, async (own) => own.goto(address)) */
  const inOwnBrowser = async (settings, steps, beforeEach) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ...settings,
    })
    try {
      if (beforeEach) await context.addInitScript(beforeEach)
      const own = await context.newPage()
      own.setDefaultTimeout(5_000)
      own.on('pageerror', (error) => errors.push(String(error)))
      return await steps(own)
    } finally {
      await context.close()
    }
  }
  /** Notes the background of every frame the browser draws of a page, from its first one. Runs in each page before its own scripts. */
  const noteFrames = () => {
    window.drawnGrounds = []
    const note = () => {
      if (document.body)
        window.drawnGrounds.push(
          getComputedStyle(document.body).backgroundColor,
        )
      if (window.drawnGrounds.length < 20) requestAnimationFrame(note)
    }
    requestAnimationFrame(note)
  }
  const LIGHT = 'rgb(248, 247, 246)'
  const DARK = 'rgb(23, 25, 28)'
  /** The grounds a page was drawn on, each once, and the name of its theme button. @example (await themeOf(own)).grounds // => ['rgb(23, 25, 28)'] */
  const themeOf = async (own) => {
    await own.waitForFunction(() => window.drawnGrounds.length >= 3)
    return {
      grounds: await own.evaluate(() => [...new Set(window.drawnGrounds)]),
      button: await own
        .getByRole('button', { name: /^Switch to/ })
        .evaluate((button) => button.innerText.replace(/\s+/g, ' ').trim()),
    }
  }
  const pressTheme = (own) =>
    own.getByRole('button', { name: /^Switch to/ }).click()

  const keepTheTheme = async () => {
    const seen = {}
    for (const [place, address] of [
      ['served', options.japanese.served],
      ['fromDisk', options.japanese.fromDisk],
    ])
      seen[place] = await inOwnBrowser(
        { colorScheme: 'dark' },
        async (own) => {
          // Act: the first page as the system asks, a choice against the system, the next page, the page before it, and a second tab.
          await own.goto(`${address}index.html`)
          const first = await themeOf(own)
          await pressTheme(own)
          const chosen = await own.evaluate(
            () => getComputedStyle(document.body).backgroundColor,
          )
          await own.click('.chapter-list a[href="first-steps.html"]')
          await own.waitForURL(/first-steps\.html$/)
          const next = await themeOf(own)
          const other = await own.context().newPage()
          await other.goto(`${address}booking/pay.html`)
          const inAnotherTab = await themeOf(other)
          await pressTheme(other)
          await own.waitForFunction(
            () => document.documentElement.dataset.theme === 'dark',
          )
          await own.goBack()
          await own.waitForURL(/index\.html$/)
          const back = await own.evaluate(
            () => getComputedStyle(document.body).backgroundColor,
          )
          return { first, chosen, next, inAnotherTab, back }
        },
        noteFrames,
      )
    // Assert
    record(
      'the first page of a Wiki has the theme of the system, a chosen theme holds on the next page, in another tab and on the way back, served and opened from disk, and no page draws a frame in the other theme',
      seen,
      Object.fromEntries(
        Object.entries(seen).flatMap(([place, way]) => [
          [
            `${place}: isTheFirstPageTheSystems`,
            way.first.grounds.join() === DARK &&
              way.first.button === 'Switch to Light theme',
          ],
          [
            `${place}: doesTheChoiceHoldFromTheFirstFrame`,
            way.chosen === LIGHT &&
              way.next.grounds.join() === LIGHT &&
              way.next.button === 'Switch to Dark theme' &&
              way.inAnotherTab.grounds.join() === LIGHT,
          ],
          [`${place}: doesALaterChoiceHoldEverywhere`, way.back === DARK],
        ]),
      ),
    )
  }
  const showTheThemeWithoutAStore = async () => {
    const before = errors.length
    // Act: a browser that refuses to keep anything for a page, as some do for files.
    const seen = await inOwnBrowser(
      { colorScheme: 'dark' },
      async (own) => {
        await own.goto(`${options.english.fromDisk}index.html`)
        const groundOf = () =>
          own.evaluate(() => getComputedStyle(document.body).backgroundColor)
        const first = await groundOf()
        await pressTheme(own)
        const chosen = await groundOf()
        await own.click('.chapter-list a[href="hold.html"]')
        await own.waitForURL(/hold\.html$/)
        const next = await groundOf()
        await own.emulateMedia({ colorScheme: 'light' })
        await own
          .waitForFunction(
            () => document.documentElement.dataset.theme === 'light',
          )
          .catch(() => null)
        return { first, chosen, next, afterTheSystem: await groundOf() }
      },
      () =>
        Object.defineProperty(window, 'localStorage', {
          get() {
            throw new DOMException('refused by the check', 'SecurityError')
          },
        }),
    )
    // Assert
    record(
      'in a browser that keeps nothing for a page each page has the theme of the system and follows it, the theme button works on the page that is open, and nothing fails',
      { ...seen, errors: errors.slice(before) },
      {
        isEachPageTheSystems: seen.first === DARK && seen.next === DARK,
        doesTheButtonWork: seen.chosen === LIGHT,
        doesThePageFollowTheSystem: seen.afterTheSystem === LIGHT,
        doesNothingFail: errors.length === before,
      },
    )
  }
  /** The chapters as a reader sees them: each name with the pages in view, and whether the open page stands inside the column. @example (await chaptersOf(own)).chapters // => [{ name: '予約', shownPages: 4 }] */
  const chaptersOf = (own) =>
    own.evaluate(() => {
      const isShown = (element) => element.checkVisibility()
      const column = document.querySelector('.chapters').getBoundingClientRect()
      const field = document.querySelector('.heading-search')
      const current = document.querySelector(
        '.chapter-list [aria-current=page]',
      )
      const box = current.getBoundingClientRect()
      return {
        chapters: [...document.querySelectorAll('.chapter-list > *')].map(
          (chapter) => ({
            name: chapter.firstElementChild.textContent,
            shownPages: [...chapter.querySelectorAll('a')].filter(isShown)
              .length,
          }),
        ),
        isTheOpenPageInView:
          isShown(current) &&
          box.top >=
            (field.checkVisibility()
              ? field.getBoundingClientRect().bottom
              : column.top) -
              1 &&
          box.bottom <= column.bottom + 1,
        focus: document.activeElement.textContent.trim(),
      }
    })
  /** The number of pages in view of each chapter, as one text. @example shownPagesOf(seen) // => '0 4 0 0 0' */
  const shownPagesOf = ({ chapters }) =>
    chapters.map(({ shownPages }) => shownPages).join(' ')

  const openChapters = async () => {
    const seen = await inOwnBrowser({}, async (own) => {
      await own.goto(`${options.japanese.served}care/release.html`)
      const first = await chaptersOf(own)
      // Act: the pointer opens a chapter and closes it, then the keyboard does.
      await own.click('.group-label:text-is("予約")')
      const byPointer = await chaptersOf(own)
      await own.click('.group-label:text-is("予約")')
      const closed = await chaptersOf(own)
      await own.focus('#codebook-heading-query')
      await own.keyboard.press('Tab')
      const ring = await own.evaluate(() => {
        const style = getComputedStyle(document.activeElement)
        return `${style.outlineStyle} ${style.outlineWidth} ${style.outlineOffset}`
      })
      await own.keyboard.press('Enter')
      const byEnter = await chaptersOf(own)
      await own.keyboard.press('Space')
      const bySpace = await chaptersOf(own)
      await own.keyboard.press('Enter')
      await own.keyboard.press('Tab')
      await own.keyboard.press('Enter')
      await own.waitForURL(/index\.html$/)
      return {
        first,
        byPointer,
        closed,
        ring,
        byEnter,
        bySpace,
        opened: await chaptersOf(own),
      }
    })
    const small = await inOwnBrowser({}, async (own) => {
      await own.goto(`${options.english.served}view.html`)
      return chaptersOf(own)
    })
    const lowWindows = {}
    for (const [width, height] of [
      [640, 700],
      [960, 420],
      [1280, 300],
    ])
      lowWindows[width] = await inOwnBrowser(
        { viewport: { width, height } },
        async (own) => {
          await own.goto(`${options.japanese.served}care/release.html`)
          return chaptersOf(own)
        },
      )
    // Assert
    record(
      'a Wiki of sixteen pages opens the chapter of the open page alone, the pointer and the keyboard open and close the others with a visible focus ring, a page of an opened chapter is reached by the keyboard, a Wiki of six pages shows all its chapters open, and the open page stands in view in the list, also in a low window at 640, 960 and 1280 px',
      { ...seen, small, lowWindows },
      {
        isOnlyTheOwnChapterOpen: shownPagesOf(seen.first) === '0 0 0 0 4',
        doesThePointerOpenAndClose:
          shownPagesOf(seen.byPointer) === '0 4 0 0 4' &&
          shownPagesOf(seen.closed) === '0 0 0 0 4',
        doesTheKeyboardOpenAndClose:
          shownPagesOf(seen.byEnter) === '2 0 0 0 4' &&
          shownPagesOf(seen.bySpace) === '0 0 0 0 4' &&
          seen.byEnter.focus === 'はじめに',
        isTheRingWhole: seen.ring === 'solid 2px -2px',
        doesTheKeyboardReachAPage: shownPagesOf(seen.opened) === '2 0 0 0 0',
        areAllOpenInASmallWiki: shownPagesOf(small) === '3 3',
        isTheOpenPageInView: [
          seen.first,
          small,
          ...Object.values(lowWindows),
        ].every(({ isTheOpenPageInView }) => isTheOpenPageInView),
      },
    )
  }
  const readWithoutAScript = async () => {
    const seen = await inOwnBrowser(
      { colorScheme: 'dark', javaScriptEnabled: false },
      async (own) => {
        await own.goto(`${options.japanese.fromDisk}care/release.html`)
        const shownPages = () => own.locator('.chapter-list a:visible').count()
        const first = await shownPages()
        await own.locator('.group-label', { hasText: '予約' }).click()
        const byPointer = await shownPages()
        await own
          .locator('.group-label', { hasText: 'はじめに' })
          .press('Enter')
        const byKeyboard = await shownPages()
        await own.screenshot({ path: `${options.output}/no-script.png` })
        return {
          first,
          byPointer,
          byKeyboard,
          visibleButtons: await own
            .locator('.site-header button:visible')
            .count(),
          visibleFields: await own.locator('.heading-search:visible').count(),
          ground: await own
            .locator('body')
            .evaluate((body) => getComputedStyle(body).backgroundColor),
        }
      },
    )
    // Assert
    record(
      'without a script the chapters open and close by the pointer and the keyboard, the page has the theme of the system, and no button or field stands there that does nothing',
      seen,
      {
        doChaptersOpen:
          seen.first === 4 && seen.byPointer === 8 && seen.byKeyboard === 10,
        isTheThemeTheSystems: seen.ground === DARK,
        isNoDeadControl: seen.visibleButtons === 0 && seen.visibleFields === 0,
      },
    )
  }
  const followThePath = async () => {
    const seen = await inOwnBrowser({}, async (own) => {
      const readPath = () =>
        own.evaluate(() => {
          const path = document.querySelector('.page-path')
          const title = document.querySelector('#article-title')
          return {
            parts: [...path.querySelectorAll('li')].map(
              (part) => part.innerText,
            ),
            links: [...path.querySelectorAll('a')].map(
              (link) => link.innerText,
            ),
            current: path.querySelector('[aria-current=page]').innerText,
            isAboveTheTitle:
              path.getBoundingClientRect().bottom <=
              title.getBoundingClientRect().top,
          }
        })
      await own.goto(`${options.japanese.served}booking/hold.html`)
      const below = await readPath()
      await own.goto(`${options.japanese.served}booking/cancel.html`)
      const top = await readPath()
      await own.goto(`${options.japanese.served}booking/hold.html`)
      await own.click('.page-path a')
      await own.waitForURL(/booking\/index\.html$/)
      return { below, top, title: await own.innerText('#article-title') }
    })
    // Assert
    record(
      'a path stands above the title: the chapter, the page above this one as a link that opens it, and this page; a page below no other one shows its chapter and itself',
      seen,
      {
        isTheWayToldBelowAPage:
          seen.below.parts.join(' / ') ===
          '予約 / 予約が席になるまで / 席を十分だけ押さえる',
        isOnlyTheParentALink:
          seen.below.links.join() === '予約が席になるまで' &&
          seen.top.links.length === 0,
        isTheWayToldInAChapter:
          seen.top.parts.join(' / ') === '予約 / 取り消しと返金',
        isThePageMarked: seen.below.current === '席を十分だけ押さえる',
        isItAboveTheTitle: seen.below.isAboveTheTitle,
        doesTheLinkOpenTheParent: seen.title === '予約が席になるまで',
      },
    )
  }
  /** Looks for words in the field above the chapters. @returns The status, and each hit with the page it stands under and the reason it gives. @example (await find(own, 'stormy')).hits[0].reason // => 'Cites isStormy in packages/fleet/src/weather.ts' */
  const find = async (own, words) => {
    await own.fill('#codebook-heading-query', words)
    return own.evaluate(() => {
      const isShown = (element) => element?.checkVisibility()
      const reasonOf = (row) =>
        [...row.querySelectorAll(':scope > .hit-sentence, :scope > .hit-file')]
          .filter(isShown)
          .map((line) => line.innerText)
          .join(' | ')
      return {
        status: document.querySelector('.heading-status').textContent,
        pages: [...document.querySelectorAll('#codebook-heading-hits > li')]
          .filter(isShown)
          .map((item) => item.querySelector('.hit-page').innerText),
        hits: [...document.querySelectorAll('#codebook-heading-hits li')]
          .filter(
            (row) =>
              isShown(row) && row.querySelector('a').dataset.isHit !== 'false',
          )
          .map((row) => ({
            words: row.querySelector('a').innerText,
            href: row.querySelector('a').getAttribute('href'),
            reason: reasonOf(row),
          })),
      }
    })
  }
  const searchByFiles = async () => {
    const seen = await inOwnBrowser({}, async (own) => {
      await own.goto(`${options.japanese.served}index.html`)
      const found = {}
      for (const [name, words] of [
        ['file', 'weather.ts'],
        ['folder', 'packages/fleet'],
        ['name', 'stormy'],
        ['nameAndTitle', '欠航 stormy'],
        ['insideAName', 'tormy'],
        ['call', 'isStormy(wind)'],
        ['member', 'card.hold'],
        ['placeInAFile', 'weather.ts:1'],
        ['anotherCall', 'isStormy(card)'],
        ['signsAlone', '=>'],
        ['words', '満席'],
      ])
        found[name] = await find(own, words)
      await own.fill('#codebook-heading-query', 'holdSeat')
      await own.screenshot({ path: `${options.output}/found-by-file.png` })
      await own.press('#codebook-heading-query', 'Enter')
      await own.waitForURL(/#what$/)
      return { ...found, address: await own.evaluate(() => location.hash) }
    })
    const fromDisk = await inOwnBrowser({}, async (own) => {
      await own.goto(`${options.english.fromDisk}index.html`)
      return {
        file: await find(own, 'weather.ts'),
        name: await find(own, 'isStormy'),
      }
    })
    // Assert
    record(
      'the field above the chapters finds a section by the file, the folder and the name it cites and says by which file, also by a call, a member and a line number as code and tools write them, where every piece has to be cited together; a word inside a name and signs alone find nothing, a hit by its own words names no file, and a page opened from disk finds the same',
      { ...seen, fromDisk },
      {
        isASectionFoundByItsFile:
          seen.file.status === '2 matches' &&
          seen.file.pages.join() === '風が強い日の欠航' &&
          seen.file.hits.every(
            ({ reason }) => reason === 'Cites packages/fleet/src/weather.ts',
          ),
        isASectionFoundByItsFolder:
          seen.folder.pages.join() ===
          '時刻表の読み込み,船と定員,風が強い日の欠航',
        isASectionFoundByAName:
          seen.name.pages.join() === '風が強い日の欠航' &&
          seen.name.hits[0].reason ===
            'Cites isStormy in packages/fleet/src/weather.ts',
        doWordsAndNamesFindTogether:
          seen.nameAndTitle.pages.join() === '風が強い日の欠航' &&
          seen.nameAndTitle.hits.length === 2,
        doesNothingInsideANameMatch:
          seen.insideAName.status === 'No heading matches.',
        isASectionFoundByACallAndByAMember:
          seen.call.pages.join() === '風が強い日の欠航' &&
          seen.call.hits[0].reason ===
            'Cites isStormy in packages/fleet/src/weather.ts' &&
          seen.member.pages.join() ===
            '支払いで確定する,取り消しと返金,記録の読み方' &&
          seen.member.hits[0].reason ===
            'Cites card in packages/desk/src/confirmPayment.ts',
        isASectionFoundByAPlaceInItsFile:
          seen.placeInAFile.pages.join() === '風が強い日の欠航' &&
          seen.placeInAFile.hits[0].reason ===
            'Cites packages/fleet/src/weather.ts',
        doesACallOfTwoFilesFindNothing:
          seen.anotherCall.status === 'No heading matches.',
        doSignsAloneFindNothing:
          seen.signsAlone.status === 'No heading matches.',
        doesAHitByWordsNameNoFile:
          seen.words.hits.length === 16 &&
          seen.words.hits.every(
            ({ reason }) => reason === '満席の便は選べない。',
          ),
        doesEnterOpenTheSection: seen.address === '#what',
        doesAPageFromDiskFindTheSame:
          fromDisk.file.status === '1 match' &&
          fromDisk.file.hits[0].href === 'weather.html#what' &&
          fromDisk.file.hits[0].reason ===
            'Cites packages/fleet/src/weather.ts' &&
          fromDisk.name.status === '1 match' &&
          fromDisk.name.hits[0].reason ===
            'Cites isStormy in packages/fleet/src/weather.ts',
      },
    )
  }
  const readTheLanguages = async () => {
    /** The language each part of a page declares, by what a reader sees there. */
    const languagesOf = (own) =>
      own.evaluate(() => {
        const languageOf = (selector) => {
          const element = document.querySelector(selector)
          return element && (element.closest('[lang]').lang ?? null)
        }
        const [reasoning] = [
          ...document.querySelectorAll('figure[data-explainer] b'),
        ].filter((mark) => mark.textContent === 'Reasoning')
        return {
          document: document.documentElement.lang,
          title: languageOf('#article-title'),
          article: languageOf('.wiki-article h2'),
          path: languageOf('.page-path li'),
          chapter: languageOf('.group-label'),
          pageInTheList: languageOf('.chapter-list a'),
          outline: languageOf('.outline a'),
          hit: languageOf('.heading-hits li li a'),
          figure: languageOf('figure[data-explainer] figcaption p'),
          sources: languageOf('.source-files summary'),
          rail: languageOf('.rail-title'),
          diagramSources: languageOf('.codebook-diagram summary'),
          reasoning: reasoning ? reasoning.closest('[lang]').lang : null,
          declared: document.querySelectorAll('[lang]').length,
        }
      })
    const seen = {
      japanese: await inOwnBrowser({}, async (own) => {
        await own.goto(`${options.japanese.served}${options.longLinePage}`)
        return languagesOf(own)
      }),
      withoutLanguage: await inOwnBrowser({}, async (own) => {
        await own.goto(options.withoutLanguage)
        return languagesOf(own)
      }),
    }
    const {
      sources,
      rail,
      diagramSources,
      reasoning,
      declared,
      document: whole,
      ...authored
    } = seen.japanese
    // Assert
    record(
      'the title, the article, the path, the chapters, the pages of the list, the outline, the hits and the words of a figure declare the language the Wiki is written in, Codebook’s own words among them stay declared as English, and a Wiki that names no language declares none',
      seen,
      {
        areTheAuthorsWordsDeclared: Object.values(authored).every(
          (language) => language === 'ja',
        ),
        areCodebooksWordsEnglish: [
          whole,
          sources,
          rail,
          diagramSources,
          reasoning,
        ].every((language) => language === 'en'),
        doesAWikiWithoutLanguageDeclareNone:
          declared > 1 && seen.withoutLanguage.declared === 1,
      },
    )
  }
  const readWhatIsLeftOut = async () => {
    const seen = await inOwnBrowser({}, async (own) => {
      await own.goto(`${options.japanese.served}index.html`)
      await own.click('.index-details summary')
      await own.screenshot({ path: `${options.output}/index-details.png` })
      return own.evaluate(() =>
        [...document.querySelectorAll('.index-details p')].map(
          (line) => line.innerText,
        ),
      )
    })
    // Assert
    record(
      'Index details names the folders with indexed files of which no page cites one',
      { lines: seen },
      {
        areTheFoldersNamed: seen.includes(
          'No page cites a file of these folders: tools (2 files), legacy (1 file).',
        ),
      },
    )
  }
  const keepIndexDetailsWhole = async () => {
    const seen = {}
    // Act: the windows in which the header stands on one line and on two, with a project folder whose name takes much of it.
    for (const width of [640, 700, 760, 800, 860, 960, 1280, 1600])
      seen[width] = await inOwnBrowser(
        { viewport: { width, height: 700 } },
        async (own) => {
          await own.goto(`${options.english.served}index.html`)
          // The reader's own button for the shortcuts moves what stands beside it.
          await own.waitForSelector('[data-shortcut-help]')
          await own.focus('.index-details summary')
          await own.keyboard.press('Enter')
          await own.screenshot({
            path: `${options.output}/index-details-${width}.png`,
          })
          return own.evaluate(() => {
            const panel = document.querySelector('.index-details > div')
            const { left, right, top, bottom } = panel.getBoundingClientRect()
            const isOnTopAt = (x, y) =>
              panel.contains(document.elementFromPoint(x, y))
            return {
              left,
              right,
              bottom,
              isUncovered: [left + 2, right - 2].every((x) =>
                [top + 2, bottom - 2].every((y) => isOnTopAt(x, y)),
              ),
              isBelowItsButton:
                top >=
                document
                  .querySelector('.index-details summary')
                  .getBoundingClientRect().bottom,
              hiddenWordsPx: panel.scrollWidth - panel.clientWidth,
              pageOverflowPx: document.documentElement.scrollWidth - innerWidth,
            }
          })
        },
      )
    // Assert
    record(
      'the panel of Index details, opened by the keyboard, stands whole in the window below its button at 640 to 1600 px, with a project folder of thirty characters, and nothing covers it',
      seen,
      Object.fromEntries(
        Object.entries(seen).map(([width, panel]) => [
          `${width}: isThePanelWhole`,
          panel.left >= 0 &&
            panel.right <= Number(width) &&
            panel.bottom <= 700 &&
            panel.isUncovered &&
            panel.isBelowItsButton &&
            panel.hiddenWordsPx <= 0 &&
            panel.pageOverflowPx <= 0,
        ]),
      ),
    )
  }
  const readACutLine = async () => {
    const seen = await inOwnBrowser({}, async (own) => {
      await own.goto(`${options.japanese.served}${options.longLinePage}`)
      await own.click('.codebook-diagram summary')
      return own.evaluate(() => {
        const read = (selector) => {
          const code = document.querySelector(selector)
          getSelection().selectAllChildren(code)
          return {
            shown: code.textContent.trim(),
            copied: String(getSelection()).trim(),
            note: code.querySelector('.line-cut')?.innerText.trim() ?? null,
            // How far the note lies outside its box, behind a sideways scroll.
            noteOutsidePx:
              (code.querySelector('.line-cut')?.getBoundingClientRect().right ??
                Infinity) - code.closest('pre').getBoundingClientRect().right,
          }
        }
        return {
          figure: read('figure[data-explainer] .xp-code code'),
          quotation: read('.codebook-diagram pre code'),
          line: new URL(
            document.querySelector('.codebook-diagram li a').href,
          ).searchParams.get('line'),
        }
      })
    })
    const NOTE = '[cut: this line has 2,585 characters]'
    // Assert
    record(
      'a line of cited code longer than 400 characters is cut in a figure and in the quotation of a diagram, says there how many characters it has, and whoever copies it copies that too',
      seen,
      Object.fromEntries(
        ['figure', 'quotation'].flatMap((place) => [
          [
            `${place}: isTheLineCut`,
            seen[place].shown.endsWith(`… ${NOTE}`) &&
              seen[place].shown.length <= 400 + 1 + NOTE.length + 1,
          ],
          [`${place}: doesItSayItsLength`, seen[place].note === NOTE],
          [`${place}: isThatInView`, seen[place].noteOutsidePx <= 0],
          [
            `${place}: doesACopySayItToo`,
            seen[place].copied.replace(/\s+/g, ' ').endsWith(NOTE),
          ],
        ]),
      ),
    )
  }
  const layOut = async () => {
    const measured = {}
    // Act: the widths of a narrow window, a half screen and the desktop baseline, in both themes, with an opened Index details in the pictures of its own case.
    for (const theme of ['light', 'dark'])
      for (const width of [640, 960, 1280, 1600])
        await inOwnBrowser(
          { colorScheme: theme, viewport: { width, height: 800 } },
          async (own) => {
            for (const [name, address, words] of [
              [
                'japanese',
                `${options.japanese.served}booking/hold.html`,
                'holdSeat',
              ],
              [
                'japanese-figures',
                `${options.japanese.served}${options.longLinePage}`,
                'stormy',
              ],
              ['english', `${options.english.served}pay.html`, 'weather.ts'],
            ]) {
              await own.goto(address)
              const picture = `${options.output}/${name}-${width}-${theme}`
              await own.screenshot({ path: `${picture}.png` })
              const read = () =>
                own.evaluate(() => {
                  const luminanceOf = (colour) => {
                    const context = document
                      .createElement('canvas')
                      .getContext('2d')
                    context.fillStyle = colour
                    context.fillRect(0, 0, 1, 1)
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
                  const groundOf = (element) => {
                    for (let at = element; at; at = at.parentElement) {
                      const { backgroundColor } = getComputedStyle(at)
                      if (!/, 0\)$/.test(backgroundColor))
                        return backgroundColor
                    }
                    return 'white'
                  }
                  const contrastOf = (element) => {
                    const [one, other] = [
                      luminanceOf(getComputedStyle(element).color),
                      luminanceOf(groundOf(element)),
                    ]
                    return (
                      (Math.max(one, other) + 0.05) /
                      (Math.min(one, other) + 0.05)
                    )
                  }
                  const column = document.querySelector('.chapters')
                  const parts = Object.fromEntries(
                    [
                      '.group-label',
                      '.chapter-list a',
                      '.page-path li',
                      '.page-path a',
                      '.hit-file',
                      '.hit-file code',
                      '.line-cut',
                    ].map((selector) => [
                      selector,
                      [...document.querySelectorAll(selector)].filter(
                        (element) => element.checkVisibility(),
                      ),
                    ]),
                  )
                  const words = Object.values(parts).flat()
                  return {
                    partsShown: Object.keys(parts).filter(
                      (selector) => parts[selector].length > 0,
                    ),
                    lowestContrast: Math.min(...words.map(contrastOf)),
                    pageOverflowPx:
                      document.documentElement.scrollWidth - innerWidth,
                    chaptersOverflowPx: column.scrollWidth - column.clientWidth,
                    motions: document.getAnimations().length,
                  }
                })
              const asOpened = await read()
              await own.fill('#codebook-heading-query', words)
              measured[`${name} ${width} ${theme}`] = {
                asOpened,
                whileSearching: await read(),
              }
              await own.screenshot({ path: `${picture}-search.png` })
            }
          },
        )
    const states = Object.values(measured).flatMap(Object.values)
    // Assert
    record(
      'the chapters, the path, the hits and a cut line keep inside their column at 640, 960, 1280 and 1600 px in the light and the dark theme with a contrast of at least 4.5, and nothing moves',
      { measured, errors },
      {
        isEveryStateRead: states.length === 48,
        isEveryPartMeasured:
          new Set(states.flatMap(({ partsShown }) => partsShown)).size === 7,
        doesNothingOverflow: states.every(
          ({ pageOverflowPx, chaptersOverflowPx }) =>
            pageOverflowPx <= 0 && chaptersOverflowPx <= 0,
        ),
        areWordsReadable: states.every(
          ({ lowestContrast }) => lowestContrast >= 4.5,
        ),
        doesNothingMove: states.every(({ motions }) => motions === 0),
        didNoPageFail: errors.length === 0,
      },
    )
  }
  for (const step of [
    keepTheTheme,
    showTheThemeWithoutAStore,
    openChapters,
    readWithoutAScript,
    followThePath,
    searchByFiles,
    readTheLanguages,
    readWhatIsLeftOut,
    keepIndexDetailsWhole,
    readACutLine,
    layOut,
  ])
    await step()
}
