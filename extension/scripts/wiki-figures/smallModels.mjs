import { MODELS_PAGE } from '../utils/wikiFigureSample.mjs'

/** Operates the small models in real Chrome: by pointer, by keyboard, without their script, beside a broken one, and laid out at three widths in both themes. It runs in the browser CLI as text ({@link figureFlowText}), so it uses only its arguments and what it defines itself. @example await checkSmallModels(page, options, tools) */
async function checkSmallModels(page, options, { record, openWiki, motionOf }) {
  /** Opens the page with the small models and gives what the steps below read of it. @example await openModels(1280) */
  const openModels = (width) => openWiki(width, 800, options.page)
  /** Reads a small model as it stands: its label, its sentence, its note, its inputs, its cases, its bars and which control has the focus. @example (await modelState('live-figure')).said */
  const modelState = (kind) =>
    page.evaluate((name) => {
      const figure = document.querySelector(`figure[data-explainer=${name}]`)
      const wordsOf = (selector) =>
        [...figure.querySelectorAll(selector)].map(
          (element) => element.textContent,
        )
      const focused = document.activeElement
      return {
        isLive: 'live' in figure.dataset,
        label: wordsOf('.xp-tag > span').join(),
        said: wordsOf('.xp-say').join(),
        note: wordsOf('.xp-note').join(),
        inputs: Object.fromEntries(
          [...figure.querySelectorAll('input')].map((input) => [
            input.dataset.input,
            Number(input.value),
          ]),
        ),
        run: wordsOf('[data-run]').join(),
        cases: wordsOf('.xp-case-name'),
        amounts: wordsOf('.xp-amount'),
        focused:
          focused === document.body
            ? null
            : (focused.dataset.input ?? focused.textContent),
      }
    }, kind)
  /** The letters of the Live Figure on the pinned Explainer Pattern page, by the moment they are typed at. */
  const TYPED_AT = [0, 130, 250, 430, 900, 1010, 1160]
  /** What each small model has to say for its inputs, calculated here as the pinned page's examples calculate it, and for the others by hand-written rules, so nothing of Codebook's own calculation is compared with itself. */
  const MODEL_RULES = {
    'live-figure': ({ wait }) => {
      const calls = TYPED_AT.filter(
        (time, index) =>
          index === TYPED_AT.length - 1 || TYPED_AT[index + 1] >= time + wait,
      ).length
      return `Seven letters make ${calls} ${calls === 1 ? 'call' : 'calls'} of replace(). The URL changes ${wait} ms after the last letter.`
    },
    'reactive-document': ({ base, factor, tries }) => {
      let total = 0
      for (let wait = 0; wait < tries - 1; wait += 1)
        total += base * factor ** wait
      const lead = 'When every try fails, a user waits'
      const seconds = `${lead} ${Number((total / 1000).toFixed(2))} s`
      if (total > 10_000) return `${seconds}: too long in front of a screen.`
      return total > 1000
        ? `${seconds}, so the page says that it tries again.`
        : `${lead} ${total} ms: no message needed.`
    },
    simulation: ({ now, arrive }) => {
      let waiting = 0
      let dropped = 0
      for (let second = 0; second <= now; second += 1) {
        waiting = Math.max(0, waiting - 2) + arrive
        dropped += Math.max(0, waiting - 10)
        waiting = Math.min(10, waiting)
      }
      return `After ${now} s, ${waiting} jobs wait and ${dropped} were dropped.`
    },
    'small-multiples': ({ pause }) =>
      `With ${pause} ms between two letters, every wait up to ${pause} ms sends all seven.`,
    'side-by-side-mechanism': ({ time }) =>
      `Both have the same time, ${time} ms, and the same seven letters.`,
  }
  /** Whether a small model says what its rule gives for the inputs it shows, below its label and without a note. @example isRight('live-figure', await modelState('live-figure')) // => true */
  const isRight = (kind, state) =>
    state.said === MODEL_RULES[kind](state.inputs) &&
    state.label === 'Small model, not real execution' &&
    state.note === ''
  /** Presses a slider of a small model with the pointer, at a share of its width. @example await pressSlider('live-figure', 'wait', 1) */
  const pressSlider = async (kind, id, share) => {
    const slider = `figure[data-explainer=${kind}] input[data-input=${id}]`
    await page.evaluate(
      (selector) =>
        document.querySelector(selector).scrollIntoView({ block: 'center' }),
      slider,
    )
    const box = await page.locator(slider).boundingBox()
    // The thumb's middle, 8 px inside each end, stands at the pressed place.
    await page.mouse.click(
      box.x + 8 + (box.width - 16) * share,
      box.y + box.height / 2,
    )
  }
  const operateModelsWithThePointer = async () => {
    // Arrange
    await openModels(1280)
    const kinds = Object.keys(MODEL_RULES)
    const statesNow = async () => {
      const states = {}
      for (const kind of kinds) states[kind] = await modelState(kind)
      return states
    }
    const atRest = await statesNow()
    await page.waitForTimeout(options.figureRestMs)
    const later = await statesNow()
    // Act: every slider at its right end, its left end and between them.
    const moved = {}
    for (const [kind, id] of [
      ['live-figure', 'wait'],
      ['simulation', 'arrive'],
      ['small-multiples', 'pause'],
      ['side-by-side-mechanism', 'time'],
    ]) {
      moved[kind] = []
      for (const share of [1, 0, 0.6]) {
        await pressSlider(kind, id, share)
        moved[kind].push(await modelState(kind))
      }
    }
    // The buttons in the sentence: the factor twice up, then the tries down to their end and once more.
    const inSentence = 'figure[data-explainer=reactive-document] button'
    const stepped = []
    for (const [id, by, times] of [
      ['factor', 1, 2],
      ['tries', -1, 4],
    ])
      for (let press = 0; press < times; press += 1) {
        await page.click(`${inSentence}[data-input=${id}][data-by="${by}"]`)
        stepped.push(await modelState('reactive-document'))
      }
    await page.click(`${inSentence}[data-reset]`)
    const reset = await modelState('reactive-document')
    // The clock: Run, then Pause, then Run from near the end until it stops by itself.
    const run = 'figure[data-explainer=simulation] button[data-run]'
    const timeIs = (least) =>
      page.waitForFunction(
        (time) =>
          Number(document.querySelector('input[data-input=now]').value) >= time,
        least,
      )
    await page.click(run)
    const started = await modelState('simulation')
    await timeIs(2)
    const running = await modelState('simulation')
    await page.click(run)
    const paused = await modelState('simulation')
    await page.waitForTimeout(options.figureRestMs)
    const stillPaused = await modelState('simulation')
    await pressSlider('simulation', 'now', 0.93)
    await page.click(run)
    await timeIs(30)
    await page.waitForTimeout(options.figureRestMs)
    const ended = await modelState('simulation')
    const motion = await motionOf()
    // Assert
    record(
      'the pointer operates the five small models: each slider, each button in a sentence and Reset give the sentence that the rule gives for the shown inputs, the figures of the cases follow, the clock of a Simulation runs only after Run and stops at Pause and at its end, and every model says all the time that it is not real execution',
      { atRest, moved, stepped, reset, running, paused, ended, motion },
      {
        isEveryFirstStateRight: kinds.every((kind) =>
          isRight(kind, atRest[kind]),
        ),
        isTheExampleOfThePinnedPage:
          atRest['live-figure'].said.includes(' 2 calls ') &&
          atRest['reactive-document'].said.includes(' 1.5 s,'),
        doesNothingStartByItself:
          JSON.stringify(later) === JSON.stringify(atRest),
        doesEachSliderGiveItsResult: Object.entries(moved).every(
          ([kind, states]) => states.every((state) => isRight(kind, state)),
        ),
        doesASliderReachItsEnds:
          moved['live-figure'][0].inputs.wait === 600 &&
          moved['live-figure'][1].inputs.wait === 0,
        doTheCasesFollow:
          JSON.stringify(moved['small-multiples'][0].cases) ===
            '["100 ms: 7 calls","150 ms: 7 calls","200 ms: 7 calls","300 ms: 1 call"]' &&
          JSON.stringify(moved['side-by-side-mechanism'][1].cases) ===
            '["Waits for a pause: 7 calls","Fixed pace: 7 calls"]',
        doesEachButtonGiveItsResult: stepped.every((state) =>
          isRight('reactive-document', state),
        ),
        doTheButtonsStep:
          stepped[1].inputs.factor === 4 && stepped.at(-1).inputs.tries === 2,
        doTheBarsFollow:
          JSON.stringify(stepped[1].amounts) ===
          '["100 ms","400 ms","1.6 s","6.4 s"]',
        doesResetGoBack:
          JSON.stringify(reset.inputs) ===
          JSON.stringify(atRest['reactive-document'].inputs),
        doesTheClockRun:
          started.run === 'Pause' &&
          running.run === 'Pause' &&
          running.inputs.now >= 2 &&
          isRight('simulation', running),
        doesPauseStopTheClock:
          paused.run === 'Run' &&
          stillPaused.inputs.now === paused.inputs.now &&
          isRight('simulation', stillPaused),
        doesTheClockStopAtItsEnd:
          ended.run === 'Run' &&
          ended.inputs.now === 30 &&
          isRight('simulation', ended),
        doesNothingMove: motion.running === 0 && motion.transitions === 0,
      },
    )
  }
  const operateModelsWithTheKeyboard = async () => {
    // Arrange: motion is reduced, as a learner may have set it.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openModels(1280)
    // Act: the order of the tab stops.
    await page.focus('.source-files summary')
    const stops = []
    for (let stop = 0; stop < 40; stop += 1) {
      await page.keyboard.press('Tab')
      const reached = await page.evaluate(() => {
        const element = document.activeElement
        const figure = element.closest('figure[data-explainer]')
        const style = getComputedStyle(element)
        return figure
          ? {
              kind: figure.dataset.explainer,
              name:
                element.ariaLabel ??
                element.labels?.[0]?.textContent ??
                element.textContent,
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
    const field = (kind, id) =>
      `figure[data-explainer=${kind}] input[data-input=${id}]`
    // A slider: one step, its end and its beginning.
    await page.focus(field('live-figure', 'wait'))
    const slid = []
    for (const key of ['ArrowRight', 'End', 'Home', 'ArrowUp']) {
      await page.keyboard.press(key)
      slid.push(await modelState('live-figure'))
    }
    // A number in the sentence: one step, a typed one, and one that it does not take.
    const typed = []
    await page.focus(field('reactive-document', 'base'))
    await page.keyboard.press('ArrowUp')
    typed.push(await modelState('reactive-document'))
    await page.focus(field('reactive-document', 'tries'))
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('7')
    typed.push(await modelState('reactive-document'))
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('70')
    const halfTyped = await modelState('reactive-document')
    await page.keyboard.press('Enter')
    const refused = await modelState('reactive-document')
    await page.keyboard.press('ArrowDown')
    const afterRefusal = await modelState('reactive-document')
    // With reduced motion Run shows the end at once.
    await page.focus('figure[data-explainer=simulation] [data-run]')
    await page.keyboard.press('Enter')
    const ran = await modelState('simulation')
    await page.focus('figure[data-explainer=simulation] [data-reset]')
    await page.keyboard.press('Space')
    const reset = await modelState('simulation')
    await page.emulateMedia({ reducedMotion: null })
    // Assert
    record(
      'the keyboard operates the small models with reduced motion as the pointer does: every control is reached in reading order with a visible focus ring, the arrow keys, Home, End and typed numbers give the sentence of the rule, a number an input does not take changes nothing and is answered with the ones it takes, Run shows the end at once, and the focus stays on its control',
      { stops, slid, typed, halfTyped, refused, afterRefusal, ran, reset },
      {
        isTheLiveFigureInOrder:
          namesOf('live-figure') ===
          'Reset | Wait | app/ui/search.tsx:10 | app/ui/search.tsx:19',
        isTheSentenceInOrder:
          namesOf('reactive-document') ===
          'Reset | First wait, ms | Factor | Tries | app/lib/retry.ts:4 | app/lib/retry.ts:7',
        isTheSimulationInOrder:
          namesOf('simulation') ===
          'Reset | Time | Run | New jobs a second | app/lib/queue.ts:5 | app/lib/queue.ts:9',
        hasEveryStopARing: stops.every((stop) => stop.hasRing),
        doTheKeysMoveASlider:
          slid.map((state) => state.inputs.wait).join() === '310,600,0,10' &&
          slid.every((state) => isRight('live-figure', state)),
        doesTheFocusStayOnTheSlider: slid.every(
          (state) => state.focused === 'wait',
        ),
        doTheKeysChangeANumber:
          typed[0].inputs.base === 150 &&
          typed[1].inputs.tries === 7 &&
          typed.every((state) => isRight('reactive-document', state)),
        doesHalfANumberChangeNothing:
          halfTyped.said === typed[1].said && halfTyped.note === '',
        isTheRefusedNumberAnswered:
          refused.note === 'Tries takes 2 to 7.' &&
          refused.inputs.tries === 7 &&
          refused.said === typed[1].said &&
          refused.focused === 'tries',
        doesTheNoteGoAway:
          afterRefusal.inputs.tries === 6 &&
          isRight('reactive-document', afterRefusal),
        doesRunShowTheEndAtOnce:
          ran.inputs.now === 30 &&
          ran.run === 'Run' &&
          ran.focused === 'Run' &&
          isRight('simulation', ran),
        doesResetGoBack:
          reset.inputs.now === 0 &&
          reset.focused === 'Reset' &&
          isRight('simulation', reset),
      },
    )
  }
  const readModelsWithoutTheirScript = async () => {
    // Arrange: a reader that does not know the models' script, as an older Codebook: its policy lacks that hash and keeps the others.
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
    await openModels(1280)
    const shown = await page.evaluate(() => {
      const isShown = (element) =>
        element.checkVisibility({ visibilityProperty: true })
      const wordsOf = (selector) =>
        [...document.querySelectorAll(`figure[data-explainer] ${selector}`)]
          .filter(isShown)
          .map((element) => element.textContent)
      return {
        controls: wordsOf(':is(button, input, output, label)'),
        labels: wordsOf('.xp-tag'),
        given: wordsOf('.xp-given'),
        prose: wordsOf('.xp-prose'),
        said: wordsOf('.xp-say'),
        bases: wordsOf('.xp-basis').length,
        still: wordsOf('.xp-still'),
        cases: wordsOf('.xp-case-name').length,
        lanes: wordsOf('.xp-lane').length,
      }
    })
    await page.screenshot({ path: `${options.output}/models-no-script.png` })
    await page.unroute(address)
    page.off('console', note)
    // Assert
    record(
      'a reader that does not know the script of the small models refuses it and still shows the first state of each: its label, its inputs as text, its sentence, its drawing, what it is built from and a sentence that says how to operate it, with no control that does nothing',
      { shown, refusals },
      {
        isTheScriptRefused: refusals.length === 1,
        isNoDeadControl: shown.controls.length === 0,
        isEveryModelLabelled:
          shown.labels.length === 5 &&
          shown.labels.every(
            (label) => label === 'Small model, not real execution',
          ),
        areTheInputsShown:
          JSON.stringify(shown.given) ===
            '["Wait: 300 ms","Time: 0 s, New jobs a second: 3","Pause between letters: 150 ms","Time: 300 ms"]' &&
          shown.prose.join() ===
            'When a request fails, wait 100 ms and try again. Each wait is 2 times the one before. There are at most 5 tries.',
        isEverySentenceShown:
          shown.said.length === 5 &&
          shown.said[0] === MODEL_RULES['live-figure']({ wait: 300 }),
        isEveryDrawingShown: shown.cases === 6 && shown.lanes === 19,
        isEveryBasisShown: shown.bases === 5,
        doesEachModelSayHow:
          shown.still.length === 5 &&
          shown.still.every(
            (sentence) =>
              sentence ===
              'To operate this figure, open this Wiki with the newest Codebook.',
          ),
      },
    )
  }
  const startModelsBesideABrokenOne = async () => {
    // Arrange: the served page with another number printed than the record of the first model gives, then with a formula in it that divides by zero at one step.
    const address = `${options.url}${options.page}`
    const servedWith = async (whole, part) =>
      page.route(address, async (route) => {
        const response = await route.fetch()
        const body = await response.text()
        await route.fulfill({ response, body: body.replace(whole, part) })
      })
    // Act
    await servedWith('make <b>2</b>', 'make <b>3</b>')
    await openModels(1280)
    const edited = {
      first: await modelState('live-figure'),
      second: await modelState('reactive-document'),
    }
    await page.unroute(address)
    await servedWith(
      'count(keys.isSent)&quot;',
      'count(keys.isSent) + 0 / (wait - 310)&quot;',
    )
    await openModels(1280)
    const before = await modelState('live-figure')
    await page.focus('figure[data-explainer=live-figure] input')
    await page.keyboard.press('ArrowRight')
    const stopped = await modelState('live-figure')
    await page.keyboard.press('ArrowLeft')
    const goesOn = await modelState('live-figure')
    await page.unroute(address)
    // Assert
    record(
      'a small model whose printed words are not what its record gives, as a hand-edited page may hold it, stays as printed without controls while the others start, and one that cannot be calculated for an input keeps its last state and says why',
      { edited, before, stopped, goesOn },
      {
        isTheEditedOneStill:
          !edited.first.isLive &&
          Object.keys(edited.first.inputs).length === 0 &&
          edited.first.said.includes(' 3 calls '),
        doTheOthersStart:
          edited.second.isLive && isRight('reactive-document', edited.second),
        isTheStateKept:
          before.isLive &&
          stopped.said === before.said &&
          stopped.inputs.wait === 300,
        isTheReasonSaid: stopped.note === 'A formula divides by zero.',
        doesItGoOn:
          goesOn.inputs.wait === 290 && isRight('live-figure', goesOn),
      },
    )
  }
  const layOutModels = async () => {
    const measured = {}
    // Act: the widths of the product's desktop baseline and the narrowest reader with three columns, in both themes, each model in a later state than its first.
    for (const width of [1600, 1280, 720])
      for (const theme of ['light', 'dark']) {
        await openModels(width)
        if (theme === 'dark') await page.click('button#theme-toggle')
        await page.focus('input[data-input=wait]')
        await page.keyboard.press('Home')
        await page.fill('input[data-input=base]', '1000')
        await page.fill('input[data-input=tries]', '99')
        await page.keyboard.press('Enter')
        await page.focus('input[data-input=now]')
        await page.keyboard.press('End')
        measured[`${width} ${theme}`] = await page.evaluate(() => {
          const article = document.querySelector('.wiki-article')
          const right =
            article.getBoundingClientRect().left + article.clientWidth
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
              luminanceOf([under, over]),
              luminanceOf([under]),
            ]
            return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
          }
          const ground = getComputedStyle(document.body).backgroundColor
          const contrasts = {}
          for (const selector of [
            '.xp-tag > span',
            '.xp-say',
            '.xp-say.xp-bad b',
            '.xp-note:not(:empty)',
            '.xp-basis',
            '.xp-name',
            '.xp-amount',
            '.xp-stepper input',
          ])
            contrasts[selector] = contrastOf(
              getComputedStyle(document.querySelector(selector)).color,
              ground,
            )
          for (const selector of ['text.xp-scale', 'text.xp-out'])
            contrasts[selector] = contrastOf(
              getComputedStyle(document.querySelector(selector)).fill,
              ground,
            )
          // Words that stand on a filled mark.
          const word = document.querySelector('text.xp-in.xp-hot')
          contrasts['text.xp-in.xp-hot'] = contrastOf(
            getComputedStyle(word).fill,
            getComputedStyle(word.previousElementSibling).fill,
          )
          return {
            articleOverflowPx: article.scrollWidth - article.clientWidth,
            partsPastTheArticle: [
              ...document.querySelectorAll('figure[data-explainer] *'),
            ].filter(
              (element) =>
                element.checkVisibility({ visibilityProperty: true }) &&
                element.getBoundingClientRect().right > right + 1,
            ).length,
            // A field shows its whole number.
            cutFields: [
              ...document.querySelectorAll('.xp-stepper input'),
            ].filter((input) => input.scrollWidth > input.clientWidth + 1)
              .length,
            contrasts,
          }
        })
        // The label of a model stays in view while its figure does.
        measured[`${width} ${theme}`].labelTopPx = await page.evaluate(() => {
          const article = document.querySelector('.wiki-article')
          const figure = document.querySelector(
            'figure[data-explainer=reactive-document]',
          )
          const top = article.getBoundingClientRect().top
          article.scrollTop +=
            figure.querySelector('.xp-prose').getBoundingClientRect().bottom -
            top
          return (
            figure.querySelector('.xp-tag').getBoundingClientRect().top - top
          )
        })
        await page.screenshot({
          path: `${options.output}/models-${width}-${theme}.png`,
        })
      }
    const layouts = Object.values(measured)
    // Assert
    record(
      'the five small models keep inside the article at 1600, 1280 and 720 px in the light and the dark theme, their fields show whole numbers, their words keep a contrast of at least 4.5, also on a filled mark, and the label of a model stays in view while the reader scrolls through its figure',
      measured,
      {
        doesNothingOverflow: layouts.every(
          (layout) =>
            layout.articleOverflowPx <= 0 && layout.partsPastTheArticle === 0,
        ),
        isNoNumberCut: layouts.every((layout) => layout.cutFields === 0),
        isEveryWordReadable: layouts.every(
          (layout) => Math.min(...Object.values(layout.contrasts)) >= 4.5,
        ),
        doesTheLabelStay: layouts.every(
          (layout) => Math.abs(layout.labelTopPx) <= 1,
        ),
      },
    )
  }
  for (const step of [
    operateModelsWithThePointer,
    operateModelsWithTheKeyboard,
    readModelsWithoutTheirScript,
    startModelsBesideABrokenOne,
    layOutModels,
  ])
    await step()
}

/** What the Wiki's Reader DOM check needs of this family. */
export const smallModels = { page: MODELS_PAGE, check: checkSmallModels }
