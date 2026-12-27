/** Operates Quiz, Parsons Problem, Scene Player and Scrollytelling in real Chrome: by pointer, by keyboard, by moving the page, without their script, beside a broken one, on paper, and laid out at four widths in both themes. It runs in the browser CLI as text ({@link figureFlowText}), so it uses only its arguments and what it defines itself. @example await checkPractising(page, options, tools) */
async function checkPractising(page, options, { record, openWiki, motionOf }) {
  /** Opens the page with the four figures. @example await openFigures(1280) */
  const openFigures = (width) => openWiki(width, 800, options.page)
  /** What a reader sees of the four figures now: the words of every part a check below reads, only where they are visible. @example (await stateNow()).scene.count // => 'Scene 1 of 4' */
  const stateNow = () =>
    page.evaluate(() => {
      const isShown = (element) =>
        element.checkVisibility({
          visibilityProperty: true,
          contentVisibilityAuto: true,
        })
      const wordsIn = (kind, selector) =>
        [
          ...document.querySelectorAll(
            `figure[data-explainer=${kind}] ${selector}`,
          ),
        ]
          .filter(isShown)
          .map((element) => element.textContent.replace(/\s+/g, ' ').trim())
      const linesIn = (kind, selector) =>
        [
          ...document.querySelectorAll(
            `figure[data-explainer=${kind}] ${selector}`,
          ),
        ]
          .filter(isShown)
          .map((line) => Number(line.dataset.line))
      const saidBy = (kind) =>
        document.querySelector(`figure[data-explainer=${kind}] [data-said]`)
          .textContent
      const { activeElement } = document
      return {
        quiz: {
          answers: wordsIn('quiz', '.xp-answers li'),
          right: wordsIn('quiz', '.xp-answers .xp-right'),
          wrong: wordsIn('quiz', '.xp-answers .xp-wrong'),
          reasons: wordsIn('quiz', '[data-verdict] > p:first-child'),
          litLines: linesIn('quiz', '.xp-line.xp-lit'),
          said: saidBy('quiz'),
        },
        order: {
          lines: wordsIn('parsons-problem', '.xp-pieces code'),
          places: wordsIn('parsons-problem', '.xp-pieces .xp-mark').join(' '),
          wrong: wordsIn('parsons-problem', '.xp-pieces .xp-wrong code'),
          verdict: wordsIn('parsons-problem', '.xp-judged').join(),
          reasons: wordsIn('parsons-problem', '.xp-reasons [data-why]'),
          said: saidBy('parsons-problem'),
        },
        scene: {
          count: wordsIn('scene-player', '[data-count]').join(),
          things: wordsIn('scene-player', '.xp-thing'),
          passes: wordsIn('scene-player', '.xp-passes'),
          sentence: wordsIn('scene-player', '.xp-tell > span').join(),
          play: wordsIn('scene-player', '[data-act=play]').join(),
          said: saidBy('scene-player'),
        },
        story: {
          part: wordsIn('scrollytelling', '.xp-now .xp-press').join(),
          litLines: linesIn('scrollytelling', '.xp-line.xp-lit'),
          shownLines: linesIn('scrollytelling', '.xp-line').length,
          said: saidBy('scrollytelling'),
        },
        focused:
          activeElement === document.body
            ? null
            : (activeElement.ariaLabel ?? activeElement.textContent.trim()),
      }
    })
  /** The lines of the Parsons Problem in the order of the source. */
  const SOURCE_ORDER = [
    'const doors = await house.doors()',
    'const windows = await house.windows()',
    'const open = [...doors, ...windows].filter(isOpen)',
    'if (open.length > 0) return open',
    'house.isArmed = true',
  ]
  /** What the figures show before anybody pressed anything: nothing of an answer. */
  const isUnanswered = ({ quiz, order }) =>
    quiz.right.length + quiz.wrong.length + quiz.reasons.length === 0 &&
    quiz.litLines.length === 0 &&
    quiz.said === '' &&
    order.verdict === '' &&
    order.reasons.length === 0 &&
    order.lines.length === 5 &&
    order.lines.join() !== SOURCE_ORDER.join()
  const answersOf = 'figure[data-explainer=quiz] .xp-answers button'
  const pieceOf = (words) =>
    page.locator('figure[data-explainer=parsons-problem] .xp-pieces li', {
      hasText: words,
    })
  /** Presses a control of a figure at the top of the window, because in a narrow one the reader's conversation stands over the lower part and would take the press. A control at its end (`aria-disabled`) can be pressed too, which `force` is for. @example await press('scene-player', '[data-act=play]') */
  const press = async (kind, selector) => {
    const control = page.locator(`figure[data-explainer=${kind}] ${selector}`)
    await control.evaluate((element) => {
      element.scrollIntoView()
    })
    await control.click({ force: true })
  }
  /** Moves the pointer from a line of the Parsons Problem over another one, to its far edge, and lets go there. @example await dragOver('house.doors()', 'isArmed') */
  const dragOver = async (words, target) => {
    await pieceOf(words).scrollIntoViewIfNeeded()
    const from = await pieceOf(words).locator('code').boundingBox()
    const to = await pieceOf(target).locator('code').boundingBox()
    await page.mouse.move(from.x + 20, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + 20, to.y + (to.y > from.y ? to.height : 0), {
      steps: 12,
    })
    const held = await page.evaluate(
      () => document.querySelectorAll('.xp-held').length,
    )
    await page.mouse.up()
    return held
  }
  /** Everything the browser keeps for the page, as one text. The reader itself keeps something of its own. @example await keptNow() // => '[{},{},""]' */
  const keptNow = () =>
    page.evaluate(() =>
      JSON.stringify([
        { ...localStorage },
        { ...sessionStorage },
        document.cookie,
      ]),
    )
  const answerWithThePointer = async () => {
    // Arrange
    await openFigures(1280)
    const requests = []
    const note = (request) => requests.push(request.url())
    const atRest = await stateNow()
    await page.waitForTimeout(options.figureRestMs)
    const later = await stateNow()
    const keptBefore = await keptNow()
    page.on('request', note)
    // Act: a wrong answer, then the right one.
    await page.click(`${answersOf}:has-text("2 times")`)
    const mistaken = await stateNow()
    await page.click(`${answersOf}:has-text("3 times")`)
    const right = await stateNow()
    // The lines as they are mixed, then ordered: by dragging, by the buttons, with the two free lines the other way round.
    await press('parsons-problem', '[data-act=check]')
    const checked = await stateNow()
    const held = [
      await dragOver('isArmed', 'house.doors()'),
      await dragOver('house.windows()', '.filter(isOpen)'),
    ]
    const dragged = await stateNow()
    await pieceOf('house.doors()').locator('[data-move="-1"]').click()
    const early = await stateNow()
    await press('parsons-problem', '[data-act=check]')
    const refused = await stateNow()
    await pieceOf('.filter(isOpen)').locator('[data-move="1"]').click()
    const moved = await stateNow()
    await press('parsons-problem', '[data-act=check]')
    const solved = await stateNow()
    await pieceOf('isArmed').locator('[data-move="-1"]').click()
    const undone = await stateNow()
    await press('parsons-problem', '[data-act=show]')
    const told = await stateNow()
    page.off('request', note)
    const keptAfter = await keptNow()
    const motion = await motionOf()
    // Assert
    record(
      'the pointer answers a Quiz and a Parsons Problem: nothing of an answer shows before, a press shows at once why the answer is right or wrong with the right one and its line, lines move by dragging and by their buttons, Check names the first place that is not right with the reason of its line, two free lines are right in both orders, and nothing of an answer is kept or sent',
      {
        ...{ atRest, mistaken, right, checked, held, dragged, early, refused },
        ...{
          moved,
          solved,
          undone,
          told,
          requests,
          keptBefore,
          keptAfter,
          motion,
        },
      },
      {
        doesNoAnswerShowBefore: isUnanswered(atRest),
        doesNothingStartByItself:
          JSON.stringify(later) === JSON.stringify(atRest),
        isAMistakeExplained:
          mistaken.quiz.wrong.join() === 'A 2 times' &&
          mistaken.quiz.right.join() === 'B 3 times' &&
          mistaken.quiz.reasons.join(' ') ===
            'A is not right. It would with a count that begins with 1. B is right. The count begins with 0 and stops before 3.' &&
          mistaken.quiz.said === mistaken.quiz.reasons.join(' ') &&
          mistaken.quiz.litLines.join() === '12',
        isTheRightAnswerExplained:
          right.quiz.wrong.length === 0 &&
          right.quiz.reasons.join(' ') ===
            'B is right. The count begins with 0 and stops before 3.',
        doesCheckNameTheFirstPlace:
          checked.order.wrong.join() === atRest.order.lines[0] &&
          checked.order.verdict ===
            'The line at place 1 comes later in the source. Nothing may be open now.' &&
          checked.order.said === checked.order.verdict,
        doesDraggingMoveALine:
          held.join() === '1,1' &&
          dragged.order.lines[0] === SOURCE_ORDER[1] &&
          dragged.order.lines[4] === SOURCE_ORDER[4] &&
          dragged.order.places === '1 2 3 4 5',
        doTheButtonsMoveALine:
          early.order.lines.join() ===
          [1, 2, 0, 3, 4].map((place) => SOURCE_ORDER[place]).join(),
        isThePlaceBeforeRight:
          refused.order.verdict ===
            'Place 1 is right. The line at place 2 comes later in the source. It joins doors and windows, so both are there.' &&
          refused.order.reasons.length === 0,
        doesTheReasonStay:
          moved.order.verdict ===
            'It joins doors and windows, so both are there.' &&
          moved.order.said === 'The line stands at place 3 of 5 now.',
        areFreeLinesRightInBothOrders:
          solved.order.lines[0] === SOURCE_ORDER[1] &&
          solved.order.lines[1] === SOURCE_ORDER[0] &&
          solved.order.verdict === 'Every line stands right.' &&
          solved.order.wrong.length === 0,
        doTheReasonsFollowTheLines:
          solved.order.reasons[0] === 'It needs the house and nothing else.' &&
          solved.order.reasons[1] === 'It needs only the house.' &&
          solved.order.reasons.length === 5,
        doesAMoveTakeTheAnswerBack:
          undone.order.verdict === '' && undone.order.reasons.length === 0,
        isTheOrderShown:
          told.order.lines.join() === SOURCE_ORDER.join() &&
          told.order.verdict === 'This is the order of the source.' &&
          told.order.reasons[0] === 'It needs only the house.',
        isNothingKeptOrSent: requests.length === 0 && keptAfter === keptBefore,
        doesNothingMove: motion.running === 0 && motion.transitions === 0,
      },
    )
  }
  /** Turns the wheel over the text of the Scrollytelling and gives after each turn how far the article moved, which part is lit and where its lines stand. The text begins so many pixels below the top of the article, or with `null` where it stands. @example await readWithTheWheel(300, 12, 60) */
  const readWithTheWheel = async (startPx, turns, by) => {
    const middle = await page.evaluate((below) => {
      const article = document.querySelector('.wiki-article')
      const story = document.querySelector('.xp-story')
      const box = article.getBoundingClientRect()
      if (below !== null)
        article.scrollTop += story.getBoundingClientRect().top - box.top - below
      // An answered question of the reader can stand over the lower part of the window.
      return { x: box.left + 200, y: box.top + box.height / 2 }
    }, startPx)
    await page.mouse.move(middle.x, middle.y)
    const seen = []
    for (let turn = 0; turn < turns; turn += 1) {
      await page.mouse.wheel(0, by)
      await page.waitForTimeout(80)
      seen.push(
        await page.evaluate(() => {
          const article = document.querySelector('.wiki-article')
          const beside = document.querySelector('.xp-now .xp-beside')
          return {
            movedPx: Math.round(article.scrollTop),
            windowMovedPx: scrollY,
            part: document.querySelector('.xp-now .xp-press').textContent[0],
            besidePx: Math.round(
              beside.getBoundingClientRect().top -
                article.getBoundingClientRect().top,
            ),
          }
        }),
      )
    }
    return seen
  }
  /** The parts that were lit, each once, in the order they were lit in. @example partsOf([{ part: '1' }, { part: '1' }, { part: '2' }]) // => '12' */
  const partsOf = (seen) =>
    seen
      .map(({ part }) => part)
      .filter((part, at, parts) => part !== parts[at - 1])
      .join('')
  const readWithThePointer = async () => {
    // Arrange
    await openFigures(1280)
    const atRest = await stateNow()
    // Act: each scene and back, past both ends.
    const scenes = []
    await press('scene-player', '[data-move="-1"]')
    scenes.push(await stateNow())
    for (let step = 0; step < 4; step += 1) {
      await press('scene-player', '[data-move="1"]')
      scenes.push(await stateNow())
    }
    await press('scene-player', '[data-move="-1"]')
    const back = await stateNow()
    // Play from the third scene to the last one, then once more from the beginning, stopped by Pause and by Next.
    const countIs = (count) =>
      page.waitForFunction(
        (words) =>
          document.querySelector('figure [data-count]').textContent === words,
        count,
      )
    await press('scene-player', '[data-act=play]')
    const played = await stateNow()
    await press('scene-player', '[data-act=play]')
    const again = await stateNow()
    await countIs('Scene 2 of 4')
    const going = await stateNow()
    await press('scene-player', '[data-act=play]')
    const paused = await stateNow()
    await page.waitForTimeout(3_000)
    const stillPaused = await stateNow()
    await press('scene-player', '[data-act=play]')
    const resumed = await stateNow()
    await press('scene-player', '[data-move="-1"]')
    const stopped = await stateNow()
    // The text by the wheel: at the end of the article, where its last part never comes to the top, down and up again; then with more text below it.
    const atTheEnd = await readWithTheWheel(400, 24, 30)
    const up = await readWithTheWheel(-10_000, 24, -30)
    await page.evaluate(() => {
      const more = document.createElement('p')
      more.style.height = '2000px'
      document.querySelector('.wiki-article').append(more)
    })
    const inThePage = await readWithTheWheel(300, 14, 50)
    // A press, for which the page may have moved a moment before, and then the wheel again.
    await page.click('.xp-story button:has-text("The siren is tried")')
    // Two frames, in which the page looks again at what is in view.
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve))
        }),
    )
    const pressed = await stateNow()
    const afterThePress = await readWithTheWheel(null, 14, 30)
    // Assert
    record(
      'the pointer goes through a Scene Player and a Scrollytelling: Back and Next show each scene with what the things hold, Play goes on only after its press and stops at Pause, at another press and at the last scene, and while the page moves under the wheel the lines stay beside the text and light up part by part, to the last part and back, with every turn of the wheel moving the article, and a part the reader pressed stays lit until the reading comes to it',
      {
        ...{ atRest, scenes, back, played, again, going, paused },
        ...{
          stillPaused,
          resumed,
          stopped,
          atTheEnd,
          up,
          inThePage,
          pressed,
          afterThePress,
        },
      },
      {
        isTheFirstSceneShown:
          atRest.scene.count === 'Scene 1 of 4' &&
          atRest.scene.sentence === 'The count begins.' &&
          atRest.scene.play === 'Play' &&
          atRest.scene.things.join() === 'ring call 0,phone,siren silent',
        doesBackStayAtTheStart: scenes[0].scene.count === 'Scene 1 of 4',
        doesNextShowEachScene:
          scenes.map(({ scene }) => scene.sentence).join(' ') ===
          'The count begins. The phone is asked first. Nobody answers, so the siren sounds. The next try is louder. The next try is louder.',
        doesAThingKeepWhatItHolds:
          scenes[2].scene.things.join() === 'ring call 0,phone,siren level 0' &&
          scenes[3].scene.things.join() === 'ring call 1,phone,siren level 0',
        isTheWayNamed:
          scenes[1].scene.passes.join() === 'answers(0)?, ring to phone.',
        isTheSceneSaid:
          scenes[1].scene.said === 'Scene 2 of 4: The phone is asked first.',
        doesBackGoBack: back.scene.count === 'Scene 3 of 4',
        doesPlayStopAtTheEnd:
          played.scene.count === 'Scene 4 of 4' && played.scene.play === 'Play',
        doesPlayBeginAnew:
          again.scene.count === 'Scene 1 of 4' && again.scene.play === 'Pause',
        doesPlayGoOn: going.scene.play === 'Pause',
        doesPauseStop:
          paused.scene.play === 'Play' &&
          stillPaused.scene.count === 'Scene 2 of 4',
        doesAnotherPressStop:
          resumed.scene.count === 'Scene 3 of 4' &&
          resumed.scene.play === 'Pause' &&
          stopped.scene.count === 'Scene 2 of 4' &&
          stopped.scene.play === 'Play',
        doesTheFirstPartStand:
          atRest.story.part === '1 The house is asked first' &&
          atRest.story.litLines.join() === '2,3' &&
          atRest.story.shownLines === 6,
        isEveryPartReached: partsOf(inThePage) === '1234',
        isTheLastPartReachedAtTheEnd: partsOf(atTheEnd) === '1234',
        doesTheWayBackLightThemToo: partsOf(up) === '4321',
        doTheLinesStayInPlace:
          inThePage.filter(({ besidePx }) => besidePx === 13).length >= 3,
        doesEveryTurnMoveTheArticle: inThePage.every(
          ({ movedPx }, at) =>
            at === 0 || movedPx === inThePage[at - 1].movedPx + 50,
        ),
        doesTheReaderStay: [...atTheEnd, ...up, ...inThePage].every(
          ({ windowMovedPx }) => windowMovedPx === 0,
        ),
        doesAHeadingLightItsLines:
          pressed.story.part === '3 The siren is tried' &&
          pressed.story.litLines.join() === '6' &&
          pressed.story.said === 'Part 3 of 4: app/alarm/alarm.ts:6',
        doesAPressedPartStayUntilItIsReached: partsOf(afterThePress) === '34',
      },
    )
  }
  const readInALowWindow = async () => {
    // Arrange: a window in which the article is lower than the whole piece of code beside the text.
    await openFigures(1280)
    await page.setViewportSize({ width: 1280, height: 520 })
    await page.waitForSelector('figure.xp-tall')
    const partNow = () =>
      page.evaluate(() => {
        const article = document
          .querySelector('.wiki-article')
          .getBoundingClientRect()
        const linesOf = (selector) =>
          [...document.querySelectorAll(`.xp-now ${selector}`)].filter((line) =>
            line.checkVisibility(),
          )
        return {
          part: document.querySelector('.xp-now .xp-press').textContent[0],
          lines: linesOf('.xp-line')
            .map(({ dataset }) => dataset.line)
            .join(),
          articlePx: Math.round(article.height),
          areLitLinesInView: linesOf('.xp-lit').every((line) => {
            const { top, bottom } = line.getBoundingClientRect()
            return top >= article.top - 1 && bottom <= article.bottom + 1
          }),
        }
      })
    // Act: each heading is pressed at the top of the article.
    const low = []
    for (const heading of [
      'asked first',
      'is enough',
      'is tried',
      'Only now',
    ]) {
      await page
        .locator('.xp-story button', { hasText: heading })
        .evaluate((element) => {
          element.scrollIntoView()
        })
      await page.click(`.xp-story button:has-text("${heading}")`)
      low.push(await partNow())
    }
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.waitForSelector(
      'figure[data-explainer=scrollytelling]:not(.xp-tall)',
    )
    const high = await partNow()
    // Assert
    record(
      'where the code beside a text is higher than the window, it shows only the lines around those of the part, which stay in view, and in a higher window all of them again',
      { low, high },
      {
        isEachPartReached: low.map(({ part }) => part).join('') === '1234',
        isTheWindowLow: low.every(({ articlePx }) => articlePx < 160),
        areTheLinesAroundShown:
          low.map(({ lines }) => lines).join(' ') ===
          '2,3,4,5 3,4,5,6,7 4,5,6,7 5,6,7',
        areTheLitLinesInView: low.every(
          ({ areLitLinesInView }) => areLitLinesInView,
        ),
        isTheWholePieceBack: high.lines === '2,3,4,5,6,7',
      },
    )
  }
  const holdWithTwoFingers = async () => {
    // Arrange
    await openFigures(1280)
    // The first two lines at the top of the article, so both grips can be touched.
    await pieceOf('isArmed').evaluate((element) => {
      element.scrollIntoView()
    })
    const session = await page.context().newCDPSession(page)
    const gripOf = async (words, id) => {
      const box = await pieceOf(words).locator('.xp-grip').boundingBox()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, id }
    }
    const [first, second] = [
      await gripOf('isArmed', 1),
      await gripOf('.filter(isOpen)', 2),
    ]
    const touch = (type, touchPoints) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints })
    const heldNow = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.xp-held code')].map(
          ({ textContent }) => textContent,
        ),
      )
    const touched = await page.evaluate(
      (points) =>
        points.map(({ x, y }) => document.elementFromPoint(x, y).className),
      [first, second],
    )
    // Act: a second finger takes hold of another line while the first one holds one.
    await touch('touchStart', [first])
    await touch('touchStart', [first, second])
    const both = await heldNow()
    // A point that is no longer named is a finger that is gone.
    await touch('touchMove', [first])
    const one = await heldNow()
    await touch('touchEnd', [])
    const none = await heldNow()
    await session.detach()
    // Assert
    record(
      'a second finger takes no line of a Parsons Problem while the first one holds one, and no line stays held when both are gone',
      { touched, both, one, none },
      {
        areBothGripsTouched: touched.join() === 'xp-grip,xp-grip',
        isTheFirstLineHeld:
          both.join() === 'house.isArmed = true' && one.join() === both.join(),
        isNothingHeldInTheEnd: none.length === 0,
      },
    )
  }
  const operateWithTheKeyboard = async () => {
    // Arrange: motion is reduced, as a learner may have set it.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openFigures(1280)
    const { lines } = (await stateNow()).order
    // Act: the order of the tab stops, and the part of the text that is lit at each.
    await page.focus('.source-files summary')
    const stops = []
    for (let stop = 0; stop < 60; stop += 1) {
      await page.keyboard.press('Tab')
      const reached = await page.evaluate(() => {
        const element = document.activeElement
        const figure = element.closest('figure[data-explainer]')
        const style = getComputedStyle(element)
        return figure
          ? {
              kind: figure.dataset.explainer,
              name: element.ariaLabel ?? element.textContent.trim(),
              part: document.querySelector('.xp-now .xp-press').textContent[0],
              hasRing:
                style.outlineStyle === 'solid' && style.outlineWidth === '2px',
            }
          : null
      })
      if (reached) stops.push(reached)
      else if (stops.length) break
    }
    const namesOf = (kind) =>
      stops
        .filter((stop) => stop.kind === kind)
        .map((stop) => stop.name)
        .join(' | ')
    // An answer by Enter, another one by Space.
    await page.focus(`${answersOf}:has-text("10 times")`)
    await page.keyboard.press('Enter')
    const mistaken = await stateNow()
    await page.focus(`${answersOf}:has-text("3 times")`)
    await page.keyboard.press('Space')
    const right = await stateNow()
    // A line goes to the top and once more; the same button keeps the focus.
    await pieceOf('house.doors()').locator('[data-move="-1"]').focus()
    for (let step = 0; step < 6; step += 1) await page.keyboard.press('Enter')
    const atTheTop = await stateNow()
    await page.focus('[data-act=check]')
    await page.keyboard.press('Space')
    const checked = await stateNow()
    await page.focus('[data-act=show]')
    await page.keyboard.press('Enter')
    const told = await stateNow()
    // A scene, the end, and Play with reduced motion.
    await page.focus('figure[data-explainer=scene-player] [data-move="1"]')
    for (let step = 0; step < 5; step += 1) await page.keyboard.press('Space')
    const atTheEnd = await stateNow()
    await page.focus('[data-act=play]')
    await page.keyboard.press('Enter')
    const playing = await stateNow()
    await page.keyboard.press('Enter')
    const paused = await stateNow()
    // The link beside the first part, in a low window: the page moves on to the last part, and the link still has the focus.
    await page.setViewportSize({ width: 1280, height: 480 })
    // By its heading, as the Tab key comes to it: beside any other part the link is hidden and takes no focus.
    await page.focus('.xp-story [data-part="0"] button')
    await page.waitForSelector('.xp-now[data-part="0"]')
    await page.keyboard.press('Tab')
    await page.waitForFunction(() =>
      document.activeElement.matches('.xp-story [data-part="0"] .xp-beside a'),
    )
    const isTextGone = () =>
      document
        .querySelector('.xp-story [data-part="0"] .xp-told')
        .getBoundingClientRect().bottom <=
      document.querySelector('.wiki-article').getBoundingClientRect().top
    // A page moves on over several frames, so each press waits for the one before.
    for (let step = 0; step < 12; step += 1) {
      if (await page.evaluate(isTextGone)) break
      const before = await page.evaluate(
        () => document.querySelector('.wiki-article').scrollTop,
      )
      await page.keyboard.press('PageDown')
      await page.waitForFunction(
        (top) => document.querySelector('.wiki-article').scrollTop > top,
        before,
      )
    }
    await page.waitForFunction(isTextGone)
    const linked = await stateNow()
    await page.emulateMedia({ reducedMotion: null })
    // Assert
    const story = stops.filter((stop) => stop.kind === 'scrollytelling')
    record(
      'the keyboard operates the four figures by Enter and by Space with reduced motion as the pointer does: every control and link is reached in reading order with a visible focus ring, each part of a Scrollytelling lights its lines when its heading is reached, and the focus stays on the pressed control, also on a line that moves and at both ends',
      {
        ...{ stops, mistaken, right, atTheTop, checked, told },
        ...{ atTheEnd, playing, linked },
      },
      {
        isTheQuizInOrder:
          namesOf('quiz') ===
          'app/alarm/alarm.ts:11–17 | A 2 times | B 3 times | C 10 times',
        isTheProblemInOrder:
          namesOf('parsons-problem') ===
          [
            ...lines.flatMap((line) => [
              `Move up: ${line}`,
              `Move down: ${line}`,
            ]),
            'Check',
            'Show the order',
            'app/alarm/alarm.ts:1–9',
          ].join(' | '),
        isTheSceneInOrder:
          namesOf('scene-player') ===
          'Back | Next | Play | app/alarm/alarm.ts:12 | app/alarm/alarm.ts:11 | app/alarm/alarm.ts:13 | app/alarm/siren.ts:1',
        isTheTextInOrder:
          story.map(({ name }) => name).join(' | ') ===
          '1 The house is asked first | app/alarm/alarm.ts:2–3 | 2 One open thing is enough | app/alarm/alarm.ts:5 | 3 The siren is tried | app/alarm/alarm.ts:6 | 4 Only now the house is armed | app/alarm/alarm.ts:7',
        doesEachHeadingLightItsPart:
          story.map(({ part }) => part).join('') === '11223344',
        hasEveryStopARing: stops.every((stop) => stop.hasRing),
        isAMistakeExplained:
          mistaken.quiz.reasons[0] ===
            'C is not right. Nothing here counts to ten.' &&
          mistaken.focused.endsWith('10 times'),
        isTheRightAnswerExplained:
          right.quiz.reasons.length === 1 && right.focused.endsWith('3 times'),
        doesALineKeepTheFocus:
          atTheTop.order.lines[0] === SOURCE_ORDER[0] &&
          atTheTop.focused === `Move up: ${SOURCE_ORDER[0]}` &&
          atTheTop.order.said === 'The line stands at place 1 of 5 now.',
        doesCheckKeepTheFocus:
          checked.focused === 'Check' &&
          checked.order.verdict.startsWith('Place 1 is right. '),
        doesTheOrderKeepTheFocus:
          told.focused === 'Show the order' &&
          told.order.lines.join() === SOURCE_ORDER.join(),
        doesTheEndKeepTheFocus:
          atTheEnd.scene.count === 'Scene 4 of 4' &&
          atTheEnd.focused === 'Next',
        doesALinkKeepTheFocus:
          linked.focused === 'app/alarm/alarm.ts:2–3' &&
          linked.story.part === '1 The house is asked first',
        doesPlayKeepTheFocus:
          playing.focused === 'Pause' && paused.focused === 'Play',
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
    await openFigures(1280)
    const shownBy = () =>
      page.evaluate(() => {
        const wordsOf = (selector) =>
          [...document.querySelectorAll(`figure[data-explainer] ${selector}`)]
            .filter((element) =>
              element.checkVisibility({
                visibilityProperty: true,
                contentVisibilityAuto: true,
              }),
            )
            .map((element) => element.textContent.replace(/\s+/g, ' ').trim())
        return {
          controls: wordsOf('button'),
          answers: wordsOf('.xp-answers li'),
          pieces: wordsOf('.xp-pieces code').length,
          behind: wordsOf('.xp-behind > :not(summary)').length,
          summaries: wordsOf('.xp-behind summary'),
          scenes: wordsOf('.xp-tell > span'),
          pictures: wordsOf('.xp-stage').length,
          headings: wordsOf('.xp-story .xp-press'),
          ownLines: wordsOf('.xp-story .xp-line').length,
          still: wordsOf('.xp-still'),
        }
      })
    const shown = await shownBy()
    await page.screenshot({
      path: `${options.output}/practising-no-script.png`,
    })
    await page.click('figure[data-explainer=quiz] summary')
    await page.focus('figure[data-explainer=parsons-problem] summary')
    await page.keyboard.press('Enter')
    const opened = await shownBy()
    await page.unroute(address)
    page.off('console', note)
    // Assert
    record(
      'a reader that does not know the script of the four figures refuses it and still shows a Quiz with its answers and a Parsons Problem with its lines, each with its solution behind a line the reader opens, every scene with its picture and every part of a text with its own lines, with no control that does nothing',
      { shown, opened, refusals },
      {
        isTheScriptRefused: refusals.length === 1,
        isNoDeadControl: shown.controls.length === 0,
        isTheQuestionShown:
          shown.answers.join() === 'A 2 times,B 3 times,C 10 times' &&
          shown.pieces === 5,
        doesTheAnswerWait:
          shown.behind === 0 &&
          shown.summaries.join() === 'Show the answer,Show the right order',
        doesTheReaderOpenIt: opened.behind > 5,
        isEverySceneShown: shown.scenes.length === 4 && shown.pictures === 4,
        isEveryPartShown: shown.headings.length === 4 && shown.ownLines === 5,
        doesEachFigureSayHow:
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
    // Arrange: the served page with one part taken out of each figure in turn.
    const address = `${options.url}${options.page}`
    const BROKEN = {
      quiz: ' data-right',
      'parsons-problem': ' data-ground="2"',
      'scene-player': ' data-act="play"',
      scrollytelling: ' data-part="3"',
    }
    const outcomes = {}
    // Act
    for (const [kind, part] of Object.entries(BROKEN)) {
      await page.route(address, async (route) => {
        const response = await route.fetch()
        const body = await response.text()
        await route.fulfill({ response, body: body.replace(part, '') })
      })
      await openFigures(1280)
      outcomes[kind] = await page.evaluate(() =>
        [...document.querySelectorAll('figure[data-explainer]')]
          .filter((figure) => !('live' in figure.dataset))
          .map((figure) => [
            figure.dataset.explainer,
            [...figure.querySelectorAll('button')].filter((button) =>
              button.checkVisibility(),
            ).length,
            figure.querySelector('.xp-still').checkVisibility(),
          ]),
      )
      await page.unroute(address)
    }
    // Assert
    record(
      'a Quiz, a Parsons Problem, a Scene Player or a Scrollytelling whose printed parts are not whole, as a hand-edited page may hold it, stays as printed without its controls while the three others start',
      outcomes,
      Object.fromEntries(
        Object.keys(BROKEN).map((kind) => [
          `doesOnlyThisOneStay: ${kind}`,
          JSON.stringify(outcomes[kind]) === JSON.stringify([[kind, 0, true]]),
        ]),
      ),
    )
  }
  /** Brings each figure into its fullest state: a mistake with its reasons, a wrong place, a scene with two ways, the second part. @example await openEverything() */
  const openEverything = async () => {
    await page.click(`${answersOf}:has-text("2 times")`)
    // The layout is measured here and not the press: in a column of 300 px the open conversation of the question box covers the foot of the window, where a pointer would reach it instead of the control.
    const activate = (selector) =>
      page.locator(selector).evaluate((control) => control.click())
    await activate('figure[data-explainer=parsons-problem] [data-act=check]')
    for (let step = 0; step < 2; step += 1)
      await activate('figure[data-explainer=scene-player] [data-move="1"]')
    await page.click('.xp-story button:has-text("One open thing")')
    await page.waitForSelector('.xp-now[data-part="1"]')
  }
  const layOutPractising = async () => {
    const measured = {}
    // Act: the widths of the product's desktop baseline, the narrowest reader with three columns, and a column of 300 px.
    for (const width of [1600, 1280, 720, 348])
      for (const theme of ['light', 'dark']) {
        await openFigures(width)
        if (theme === 'dark') await page.click('button#theme-toggle')
        await openEverything()
        measured[`${width} ${theme}`] = await page.evaluate(() => {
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
          // Every colour below the words, from the page up.
          const groundsOf = (element) => {
            const grounds = []
            for (let at = element; at; at = at.parentElement)
              grounds.unshift(getComputedStyle(at).backgroundColor)
            return grounds
          }
          const contrastOf = (element) => {
            const under = groundsOf(element)
            const over = getComputedStyle(element).color
            const [one, other] = [
              luminanceOf([...under, over]),
              luminanceOf(under),
            ]
            return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
          }
          const contrasts = {}
          for (const selector of [
            '.xp-ask',
            '.xp-answers .xp-right',
            '.xp-answers .xp-wrong .xp-mark',
            '.xp-answers .xp-right .xp-mark',
            '[data-verdict] .xp-why',
            '.xp-pieces .xp-wrong code',
            '.xp-pieces .xp-wrong .xp-mark',
            '.xp-pieces [aria-disabled=true]',
            '.xp-judged',
            '.xp-checked',
            '.xp-panel:not([hidden]) .xp-thing.xp-on > span',
            '.xp-panel:not([hidden]) .xp-thing:not(.xp-on) > b',
            '.xp-panel:not([hidden]) .xp-passes > span',
            '.xp-now .xp-press',
            '.xp-now p',
            '.xp-now .xp-line',
          ])
            contrasts[selector] = contrastOf(document.querySelector(selector))
          const article = document.querySelector('.wiki-article')
          const right =
            article.getBoundingClientRect().left + article.clientWidth
          const past = [
            ...document.querySelectorAll('figure[data-explainer] *'),
          ].filter(
            (element) =>
              !element.closest('.sr-only') &&
              element.checkVisibility({ visibilityProperty: true }) &&
              element.getBoundingClientRect().right > right + 1,
          )
          const [text, beside] = ['.xp-now .xp-told', '.xp-now .xp-beside'].map(
            (selector) =>
              document.querySelector(selector).getBoundingClientRect(),
          )
          return {
            columnPx: Math.round(article.clientWidth),
            // From 700 px on only the article moves, never the whole reader.
            windowOverflowPx:
              innerWidth > 700
                ? document.documentElement.scrollHeight - innerHeight
                : 0,
            overflowPx: Math.max(
              article.scrollWidth - article.clientWidth,
              document.documentElement.scrollWidth - innerWidth,
            ),
            partsPastTheArticle: past.map((element) => element.className),
            part: document.querySelector('.xp-now .xp-press').textContent[0],
            isBeside: beside.left >= text.right,
            isBelow: beside.top >= text.bottom - 1,
            contrasts,
          }
        })
        await page.screenshot({
          path: `${options.output}/practising-${width}-${theme}.png`,
          fullPage: true,
        })
      }
    const layouts = Object.entries(measured)
    // Assert
    record(
      'the four figures keep inside the article at 1600, 1280 and 720 px and in a column of 300 px in the light and the dark theme, the reader itself does not move with its article, their words keep a contrast of at least 4.5, also on a right, a wrong and a lit place, and the lines of a text stand beside it where there is room and else below their own part',
      measured,
      {
        doesNothingOverflow: layouts.every(
          ([, layout]) =>
            layout.overflowPx <= 0 && layout.partsPastTheArticle.length === 0,
        ),
        doesTheReaderStay: layouts.every(
          ([, layout]) => layout.windowOverflowPx <= 0,
        ),
        isThePressedPartLit: layouts.every(([, layout]) => layout.part === '2'),
        isTheNarrowColumnTried: measured['348 light'].columnPx <= 316,
        isEveryWordReadable: layouts.every(
          ([, layout]) => Math.min(...Object.values(layout.contrasts)) >= 4.5,
        ),
        doTheLinesStandBeside: layouts
          .filter(([at]) => at.startsWith('1'))
          .every(([, layout]) => layout.isBeside),
        doTheLinesStandBelow: layouts
          .filter(([at]) => !at.startsWith('1'))
          .every(([, layout]) => layout.isBelow),
      },
    )
  }
  const printThem = async () => {
    // Arrange
    await openFigures(1280)
    // Act: paper, before anybody pressed anything.
    await page.emulateMedia({ media: 'print' })
    const printed = await page.evaluate(() => {
      const shownIn = (selector) =>
        [...document.querySelectorAll(`figure[data-explainer] ${selector}`)]
          .filter(
            (element) =>
              element.checkVisibility({ visibilityProperty: true }) &&
              element.getBoundingClientRect().height > 0,
          )
          .map((element) => element.getBoundingClientRect().top)
      return {
        verdicts: shownIn('[data-verdict] > p:first-child').length,
        reasons: shownIn('.xp-reasons [data-why]').length,
        scenes: shownIn('.xp-scene .xp-tell'),
        parts: shownIn('.xp-story .xp-told').length,
        lines: shownIn('.xp-story .xp-line').length,
      }
    })
    await page.emulateMedia({ media: null })
    // Assert
    record(
      'on paper the four figures show everything: the reasons of a Quiz and of a Parsons Problem, every scene below the one before, and every part of a text with its own lines',
      printed,
      {
        areTheReasonsPrinted: printed.verdicts === 3 && printed.reasons === 5,
        isEverySceneInOrder:
          printed.scenes.length === 4 &&
          printed.scenes.every(
            (top, at) => !at || top > printed.scenes[at - 1],
          ),
        isEveryPartPrinted: printed.parts === 4 && printed.lines === 5,
      },
    )
  }
  for (const step of [
    answerWithThePointer,
    readWithThePointer,
    readInALowWindow,
    holdWithTwoFingers,
    operateWithTheKeyboard,
    readWithoutTheirScript,
    startBesideABrokenOne,
    layOutPractising,
    printThem,
  ])
    await step()
}

/** The files the four figures cite: an invented house with an alarm. */
const ALARM_SOURCES = {
  'app/alarm/alarm.ts': `export async function armAlarm(house) {
  const doors = await house.doors()
  const windows = await house.windows()
  const open = [...doors, ...windows].filter(isOpen)
  if (open.length > 0) return open
  await siren.test()
  house.isArmed = true
  return []
}

export function ring(times) {
  for (let call = 0; call < 3; call += 1) {
    if (phone.answers(call)) return call
    siren.sound(call)
  }
  return -1
}
`,
  'app/alarm/siren.ts': `export const siren = {
  sound: (level) => horn.play(level),
}
`,
}
const ALARM = 'app/alarm/alarm.ts'
/** One record of each kind. */
const PRACTISE_RECORDS = [
  {
    id: 'ring-count',
    kind: 'quiz',
    title: 'When nobody picks up',
    point: 'The count begins with 0 and stops before 3.',
    question: 'How often does the siren sound when nobody answers the phone?',
    code: { path: ALARM, line: 11, endLine: 17 },
    right: {
      text: '3 times',
      path: ALARM,
      line: 12,
      has: 'call < 3',
      inferred: 'phone.answers never says yes',
    },
    wrong: [
      { text: '10 times', why: 'Nothing here counts to ten.' },
      { text: '2 times', why: 'It would with a count that begins with 1.' },
    ],
  },
  {
    id: 'arm-order',
    kind: 'parsons-problem',
    title: 'Arming the alarm',
    point: 'The house is armed only after everything that can stop it.',
    task: 'armAlarm answers what is still open, or arms the house. Put its lines in order.',
    code: { path: ALARM, line: 1, endLine: 9 },
    pieces: [
      {
        id: 'doors',
        line: 2,
        has: 'await house.doors()',
        why: 'It needs only the house.',
      },
      {
        id: 'windows',
        line: 3,
        has: 'await house.windows()',
        why: 'It needs the house and nothing else.',
      },
      {
        line: 4,
        has: '.filter(isOpen)',
        why: 'It joins doors and windows, so both are there.',
      },
      {
        line: 5,
        has: 'if (open.length > 0)',
        why: 'It reads the list of open things.',
      },
      { line: 7, has: 'house.isArmed = true', why: 'Nothing may be open now.' },
    ],
    anyOrder: [
      {
        pieces: ['doors', 'windows'],
        inferred: 'the house only answers what is open',
      },
    ],
  },
  {
    id: 'ring-scenes',
    kind: 'scene-player',
    title: 'How the alarm calls',
    point: 'The siren gets louder until somebody answers.',
    things: [
      { id: 'ring', label: 'ring', path: ALARM, line: 11, has: 'ring(times)' },
      { id: 'phone', label: 'phone', path: ALARM, line: 13, has: 'phone.' },
      {
        id: 'siren',
        label: 'siren',
        path: 'app/alarm/siren.ts',
        line: 1,
        has: 'const siren',
      },
    ],
    scenes: [
      {
        text: 'The count begins.',
        path: ALARM,
        line: 12,
        has: 'let call = 0',
        holds: { ring: 'call 0', siren: 'silent' },
      },
      {
        text: 'The phone is asked first.',
        path: ALARM,
        line: 13,
        has: 'phone.answers(call)',
        arrows: [{ from: 'ring', to: 'phone', label: 'answers(0)?' }],
      },
      {
        text: 'Nobody answers, so the siren sounds.',
        path: ALARM,
        line: 14,
        has: 'siren.sound(call)',
        arrows: [
          { from: 'ring', to: 'siren', label: 'sound(0)' },
          { from: 'siren', to: 'siren', label: 'plays the horn' },
        ],
        holds: { siren: 'level 0' },
      },
      {
        text: 'The next try is louder.',
        path: ALARM,
        line: 12,
        has: 'call += 1',
        holds: { ring: 'call 1' },
      },
    ],
  },
  {
    id: 'arm-story',
    kind: 'scrollytelling',
    title: 'What arming means',
    point: 'An open window stops everything before the siren is tried.',
    parts: [
      {
        heading: 'The house is asked first',
        text: 'Doors and windows are asked one after the other. Neither needs the other one, so they could be asked at once; it would save one round.',
        path: ALARM,
        line: 2,
        endLine: 3,
        has: 'await house.doors()',
      },
      {
        heading: 'One open thing is enough',
        text: 'The caller gets the list of what is open, and nothing was changed. Whoever closes the window calls again.',
        path: ALARM,
        line: 5,
        has: 'return open',
      },
      {
        heading: 'The siren is tried',
        text: 'It can fail, so the house is not armed yet. An alarm that is armed and cannot sound would be worse than none.',
        path: ALARM,
        line: 6,
        has: 'await siren.test()',
        inferred: 'a broken siren throws',
      },
      {
        heading: 'Only now the house is armed',
        text: 'Everything that can stop the function stands above this line, so the flag never has to be taken back.',
        path: ALARM,
        line: 7,
        has: 'house.isArmed = true',
      },
    ],
  },
]

/** What the Wiki's Reader DOM check needs of this family: the page with one figure of each kind, the last one at the end of the article, the files they cite, and the cases. */
export const practising = {
  page: {
    path: 'pages/practising.html',
    title: 'Questions, scenes and long texts',
    section: 'Guide',
    contentHtml: `<h2 id="practising">The alarm</h2>${PRACTISE_RECORDS.map(({ id }) => `<figure data-codebook-explainer="${id}"></figure>`).join('')}`,
    sources: [{ path: ALARM, line: 1 }],
    outline: [{ id: 'practising', label: 'The alarm' }],
    explainers: { version: 3, records: PRACTISE_RECORDS },
  },
  sources: ALARM_SOURCES,
  check: checkPractising,
}
