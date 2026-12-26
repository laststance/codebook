/** The files the figures of this family cite. The schedule, the sign-in, the invoice and the numbers are those of the working examples on the pinned Explainer Pattern page, so a press here can be compared with what it does there; the bell is invented. */
const READING_SOURCES = {
  'reading/schedule.yml': "on:\n  schedule:\n    - cron: '30 9 * * 1-5'\n",
  'reading/actions.ts': [
    'export async function authenticate(state, formData) {',
    '  try {',
    "    await signIn('credentials', Object.fromEntries(formData))",
    '  } catch (error) {',
    "    if (error instanceof AuthError && error.type === 'CredentialsSignin') {",
    "      return 'CredentialsSignin'",
    '    }',
    '    audit(error)',
    '    throw error',
    '  }',
    '}',
    '',
  ].join('\n'),
  'reading/bell.ts': [
    'export function press(name: string) {',
    '  const at = Date.now()',
    '  if (isQuiet(at)) {',
    '    return wait(name)',
    '  }',
    '  ring(name)',
    '}',
    '',
    'function isQuiet(at: number) {',
    '  const { from, to } = QUIET',
    '  return at > from && at < to',
    '}',
    '',
    'function wait(name: string) {',
    '  waiting.push(name)',
    '}',
    '',
    'export const signals = [',
    "  { sign: 'one long', means: () => open() },",
    "  { sign: 'two short', means: () => closeUp() },",
    "  { sign: 'three short', means: () => callHelp() },",
    ']',
    '',
  ].join('\n'),
  'reading/definitions.ts': [
    'export type LatestInvoice = {',
    '  id: string',
    '  name: string',
    '  by: Customer',
    '  amount: string',
    '}',
    "export type LatestInvoiceRaw = Omit<LatestInvoice, 'amount'> & {",
    '  amount: number',
    '}',
    'type Customer = { email: string; city: City }',
    'type City = { code: string }',
    '',
  ].join('\n'),
  'reading/number.ts':
    'export const NUMBER = /^-?(0|[1-9]\\d*)(\\.\\d+)?([eE][+-]?\\d+)?$/\n',
}

/** A cited line of the bell. @example bell(4, 'wait(name)').path // => 'reading/bell.ts' */
const bell = (line, has) => ({ path: 'reading/bell.ts', line, has })
/** One figure of each kind of the family, in the order of the family. */
const READING_RECORDS = [
  {
    id: 'when',
    kind: 'linked-highlighting',
    title: 'When the job runs',
    point: 'On working days, once in the morning.',
    text: 'It runs on Monday to Friday at half past nine. The two stars mean every day of the month and every month.',
    code: { path: 'reading/schedule.yml', line: 2, endLine: 3 },
    links: [
      { words: 'half past', pieces: [{ line: 3, has: '30' }] },
      { words: 'nine', pieces: [{ line: 3, has: '9' }] },
      { words: 'Monday to Friday', pieces: [{ line: 3, has: '1-5' }] },
      {
        words: 'The two stars',
        pieces: [
          { line: 3, has: '*', nth: 1 },
          { line: 3, has: '*', nth: 2 },
        ],
      },
    ],
  },
  {
    id: 'sign-in',
    kind: 'pseudocode',
    title: 'What authenticate does',
    point: 'Only a wrong password comes back as a word.',
    code: { path: 'reading/actions.ts', line: 2, endLine: 10 },
    steps: [
      { line: 2, endLine: 3, has: 'try {', text: 'Try to sign in.' },
      { line: 4, has: 'catch (error)', text: 'When that fails:' },
      {
        line: 5,
        endLine: 6,
        has: "error.type === 'CredentialsSignin'",
        text: 'a wrong password goes back to the page,',
      },
      { line: 9, has: 'throw error', text: 'and everything else goes on up.' },
    ],
  },
  {
    id: 'quiet',
    kind: 'details-on-demand',
    title: 'What the bell does at night',
    point: 'It keeps the name and rings later.',
    text: 'In the quiet hours the bell does not ring. It keeps the name of the visitor instead.',
    details: [
      {
        words: 'the quiet hours',
        ...bell(11, 'at > from && at < to'),
        text: 'Both ends are outside.',
      },
      { words: 'keeps the name', ...bell(15, 'waiting.push(name)') },
    ],
  },
  {
    id: 'bell-levels',
    kind: 'variable-level-of-detail',
    title: 'What the bell offers',
    point: 'One way in, two helpers.',
    code: { path: 'reading/bell.ts', line: 1, endLine: 16 },
    parts: [
      { line: 1, has: 'function press', text: 'Rings, or waits.' },
      { line: 9, has: 'function isQuiet', text: 'Knows the hours.' },
    ],
  },
  {
    id: 'raw',
    kind: 'type-expansion',
    title: 'What the database gives',
    point: 'The amount is a number.',
    declarations: [
      { path: 'reading/definitions.ts', line: 7, has: 'type LatestInvoiceRaw' },
    ],
  },
  {
    id: 'signals',
    kind: 'faded-worked-example',
    title: 'Adding a signal',
    point: 'A signal is a sign and what it means.',
    steps: ['Choose the sign', 'Say what it means'],
    examples: [
      ['Open the door', 19, "sign: 'one long'", 'open()'],
      ['Close up', 20, "sign: 'two short'", 'closeUp()'],
      ['Call for help', 21, "sign: 'three short'", 'callHelp()'],
    ].map(([title, line, sign, means]) => ({
      title,
      lines: [
        { ...bell(line, sign), why: `The sign of “${title}”.` },
        { ...bell(line, means), why: `It does “${title}”.` },
      ],
    })),
  },
  {
    id: 'number',
    kind: 'railroad-diagram',
    title: 'How JSON writes a number',
    point:
      'No plus before it, no zero before other digits, and digits on both sides of the point.',
    rules: [
      {
        name: 'number',
        is: "'-'? ('0' | [1-9] [0-9]*) ('.' digits)? ([eE] [+\\-]? digits)?",
        path: 'reading/number.ts',
        line: 1,
        has: 'export const NUMBER',
      },
      {
        name: 'digits',
        is: '[0-9]+',
        path: 'reading/number.ts',
        line: 1,
        has: '\\d+',
      },
    ],
    samples: [
      { text: '-12.5e3', fits: true },
      { text: '0', fits: true },
      { text: '012', fits: false },
      { text: '.5', fits: false },
    ],
  },
]
/** The page of the sample Wiki with one figure of each kind of this family. */
const READING_PAGE = {
  path: 'pages/reading.html',
  title: 'Figures that help to read code',
  section: 'Guide',
  contentHtml: `<h2 id="reading">Reading code</h2>${READING_RECORDS.map(({ id }) => `<figure data-codebook-explainer="${id}"></figure>`).join('')}`,
  sources: [{ path: 'reading/bell.ts', line: 1 }],
  outline: [{ id: 'reading', label: 'Reading code' }],
  explainers: { version: 3, records: READING_RECORDS },
}

/** Operates the figures that help to read code in real Chrome: by pointer, by keyboard, without their script, beside a broken one, and laid out from a phone to a wide window in both themes. It runs in the browser CLI as text ({@link figureFlowText}), so it uses only its arguments and what it defines itself. @example await checkReading(page, options, tools) */
async function checkReading(page, options, { record, openWiki, motionOf }) {
  /** Opens the page with the figures of this family. @example await openReading(1280) */
  const openReading = (width) => openWiki(width, 800, options.page)
  /** The selector of a part of a figure. @example inFigure('pseudocode', '.xp-lit') */
  const inFigure = (kind, selector) =>
    `figure[data-explainer=${kind}] ${selector}`
  /** Reads what a figure shows: the words of the parts that a selector finds and a reader sees. @example await shownIn('pseudocode', '.xp-lit pre') */
  const shownIn = (kind, selector) =>
    page.evaluate(
      (found) =>
        [...document.querySelectorAll(found)]
          .filter((element) =>
            element.checkVisibility({ visibilityProperty: true }),
          )
          .map((element) => element.textContent.replace(/\s+/g, ' ').trim()),
      inFigure(kind, selector),
    )
  /** Reads what a figure last said, and the words of the element that has the focus. */
  const saidIn = (kind) =>
    page.evaluate(
      (found) => ({
        said: document.querySelector(found).textContent,
        focused: document.activeElement.textContent.trim(),
      }),
      inFigure(kind, '[data-said]'),
    )
  /** The levels of the bell, worked out by hand: which lines each one shows. */
  const BELL_LEVELS = {
    Names: '1 9 14',
    'Main calls': '1 3 4 6 9 11 14',
    'All code': '1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16',
  }
  /** The numbers of the lines the figure with levels shows. */
  const linesShown = () =>
    page.evaluate(
      (found) =>
        [...document.querySelectorAll(found)]
          .filter((line) => line.checkVisibility())
          .map((line) => line.dataset.line)
          .join(' '),
      inFigure('variable-level-of-detail', '[data-from]'),
    )
  /** Whether a text is a number for the browser itself, so the tracks are compared with JSON and not with their own grammar. */
  const isNumberOfJson = (text) =>
    page.evaluate((typed) => {
      try {
        return typed.trim() === typed && typeof JSON.parse(typed) === 'number'
      } catch {
        return false
      }
    }, text)
  /** Texts a reader tries on the tracks, near every edge of the grammar. */
  const TYPED = '0 -0 -12.5e3 012 .5 5. 1E-7 1e+7 1e --1 +1 0.10 -.5 9'.split(
    ' ',
  )

  const operateReadingWithThePointer = async () => {
    // Arrange
    await openReading(1280)
    const atRest = await shownIn('linked-highlighting', '.xp-lit')
    // Act: words, then signs, then only the mouse over other words.
    await page.click(inFigure('linked-highlighting', '[data-go="3"]'))
    const stars = await shownIn('linked-highlighting', '.xp-lit')
    const saidOfStars = await saidIn('linked-highlighting')
    await page.click(inFigure('linked-highlighting', '[data-lit-by="0"]'))
    const weekdays = await shownIn('linked-highlighting', '.xp-lit')
    await page.hover(inFigure('linked-highlighting', '[data-go="1"]'))
    const pointedAt = await shownIn('linked-highlighting', '.xp-lit')
    await page.mouse.move(0, 0)
    const afterPointing = await shownIn('linked-highlighting', '.xp-lit')
    // A step, then the steps alone.
    await page.click(inFigure('pseudocode', '[data-go="2"]'))
    const step = await shownIn('pseudocode', '.xp-lit pre')
    const leftOut = await shownIn('pseudocode', '.xr-left-out')
    await page.click(inFigure('pseudocode', '[data-only]'))
    const onlySteps = {
      steps: await shownIn('pseudocode', '.xp-press'),
      code: await shownIn('pseudocode', 'pre'),
      leftOut: await shownIn('pseudocode', '.xr-left-out'),
    }
    // Words that open.
    const closed = await shownIn('details-on-demand', '.xr-detail')
    await page.click(inFigure('details-on-demand', '[data-go="1"]'))
    const opened = await shownIn('details-on-demand', '.xr-detail')
    await page.click(inFigure('details-on-demand', '[data-go="1"]'))
    const closedAgain = await shownIn('details-on-demand', '.xr-detail')
    const levels = {}
    for (const [index, name] of Object.keys(BELL_LEVELS).entries()) {
      await page.click(
        inFigure('variable-level-of-detail', `[data-level="${index + 1}"]`),
      )
      levels[name] = await linesShown()
    }
    const saidOfLevels = await saidIn('variable-level-of-detail')
    // A type inside a type.
    const typesAtRest = await shownIn('type-expansion', '.xr-opened')
    const nameOf = (name) =>
      page.locator(inFigure('type-expansion', '[data-press]:visible'), {
        hasText: new RegExp(`^${name}$`),
      })
    await nameOf('Customer').click()
    await nameOf('City').click()
    const types = await shownIn('type-expansion', '.xr-type-name')
    // A wrong and a right answer.
    const choice = (text) =>
      page
        .locator(inFigure('faded-worked-example', '[data-option]'), {
          hasText: text,
        })
        .first()
    await choice('open()').click()
    const wrong = {
      ...(await saidIn('faded-worked-example')),
      reasons: await shownIn('faded-worked-example', '[data-reason]'),
      whys: await shownIn('faded-worked-example', '.xr-worked-why'),
    }
    await choice('closeUp()').click()
    const right = {
      ...(await saidIn('faded-worked-example')),
      reasons: await shownIn('faded-worked-example', '[data-reason]'),
      whys: await shownIn('faded-worked-example', '.xr-worked-why'),
    }
    // The samples, then typed texts.
    await page.click(inFigure('railroad-diagram', '[data-go="0"]'))
    const sample = {
      ...(await saidIn('railroad-diagram')),
      stops: await shownIn(
        'railroad-diagram',
        '.xr-tracks .xr-stop.xp-lit text',
      ),
    }
    const answers = []
    for (const text of TYPED) {
      await page.fill(inFigure('railroad-diagram', 'input'), text)
      const [verdict] = await shownIn('railroad-diagram', '[data-verdict]')
      answers.push({
        text,
        verdict,
        isThrough: verdict.endsWith('gets through to the end.'),
        isNumber: await isNumberOfJson(text),
      })
    }
    const motion = await motionOf()
    // Assert
    record(
      'the pointer operates the seven figures that help to read code: words and signs light each other, a step lights its lines and keeps them when only the steps are shown, a word opens and closes its lines, the three levels show the lines worked out by hand, a type opens inside a type, an answer gets its reason at once, and the tracks take exactly the texts the browser reads as a JSON number',
      {
        atRest,
        stars,
        saidOfStars,
        weekdays,
        pointedAt,
        afterPointing,
        step,
        leftOut,
        onlySteps,
        closed,
        opened,
        closedAgain,
        levels,
        saidOfLevels,
        typesAtRest,
        types,
        wrong,
        right,
        sample,
        answers,
        motion,
      },
      {
        isOneLinkLitAtFirst: atRest.join('|') === 'Monday to Friday|1-5',
        doWordsLightEverySign: stars.join('|') === 'The two stars|*|*',
        isTheLinkSaid:
          saidOfStars.said === 'The two stars: * on line 3, * on line 3.',
        doSignsLightTheirWords: weekdays.join('|') === 'Monday to Friday|1-5',
        doesTheMouseShowALink: pointedAt.join('|') === 'half past|30',
        doesThePressedOneComeBack:
          afterPointing.join('|') === 'Monday to Friday|1-5',
        doesAStepLightItsLines:
          step.length === 1 && step[0].includes("return 'CredentialsSignin'"),
        isTheLeftOutLineNamed:
          leftOut.length === 1 && leftOut[0] === 'Left out audit(error)',
        doTheStepsStandAlone:
          onlySteps.steps.length === 4 &&
          onlySteps.code.length === 1 &&
          onlySteps.leftOut.length === 0,
        isEveryDetailClosedAtFirst: closed.length === 0,
        doesAWordOpenItsLines:
          opened.length === 1 && opened[0].includes('waiting.push(name)'),
        doesItCloseAgain: closedAgain.length === 0,
        doTheLevelsShowTheirLines:
          JSON.stringify(levels) === JSON.stringify(BELL_LEVELS),
        isTheLevelSaid: saidOfLevels.said === 'All code: 16 of 16 lines.',
        isEveryTypeClosedAtFirst: typesAtRest.length === 0,
        doTypesOpenInTypes:
          types.length === 3 &&
          types[1].startsWith('Customer') &&
          types[2].startsWith('City'),
        doesAWrongAnswerSayWhy:
          wrong.said ===
            'No, that is “Open the door”: It does “Open the door”.' &&
          wrong.reasons.includes(wrong.said) &&
          !wrong.whys.includes('It does “Close up”.'),
        doesARightAnswerSayWhy:
          right.said === 'Right: It does “Close up”.' &&
          right.whys.includes('It does “Close up”.') &&
          right.focused === 'closeUp()',
        doesASampleTakeItsWay:
          sample.said === '“-12.5e3” gets through to the end.' &&
          sample.stops.join('|') === '-|1-9|0-9|.|digits|e E|digits|0-9',
        doTheTracksAgreeWithJson: answers.every(
          (answer) => answer.isThrough === answer.isNumber,
        ),
        areBothAnswersThere:
          new Set(answers.map(({ isThrough }) => isThrough)).size === 2,
        doesNothingMove: motion.running === 0 && motion.transitions === 0,
      },
    )
  }
  const operateReadingWithTheKeyboard = async () => {
    // Arrange: motion is reduced, as a learner may have set it.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openReading(1280)
    // Act: the order of the tab stops.
    await page.focus('.source-files summary')
    const stops = []
    for (let stop = 0; stop < 80; stop += 1) {
      await page.keyboard.press('Tab')
      const reached = await page.evaluate(() => {
        const element = document.activeElement
        const figure = element.closest('figure[data-explainer]')
        const style = getComputedStyle(element)
        return figure
          ? {
              kind: figure.dataset.explainer,
              name:
                element.labels?.[0]?.textContent ?? element.textContent.trim(),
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
    const press = async (kind, selector, key) => {
      await page.focus(inFigure(kind, selector))
      await page.keyboard.press(key)
      return saidIn(kind)
    }
    const place = () =>
      page.evaluate(() => document.querySelector('.wiki-article').scrollTop)
    // Every press by a key, with what it says and where the focus is afterwards.
    const linked = await press('linked-highlighting', '[data-go="2"]', 'Enter')
    const putOut = await press('linked-highlighting', '[data-go="2"]', 'Enter')
    const step = await press('pseudocode', '[data-go="0"]', 'Space')
    await page.focus(inFigure('details-on-demand', '[data-go="0"]'))
    const before = await place()
    await page.keyboard.press('Space')
    const detail = {
      ...(await saidIn('details-on-demand')),
      didThePageMove: (await place()) !== before,
      isExpanded: await page.getAttribute(
        inFigure('details-on-demand', '[data-go="0"]'),
        'aria-expanded',
      ),
    }
    const level = await press(
      'variable-level-of-detail',
      '[data-level="2"]',
      'Enter',
    )
    const levelLines = await linesShown()
    const type = await press('type-expansion', '[data-go="0"]', 'Enter')
    const answer = await press(
      'faded-worked-example',
      '[data-option][data-right]',
      'Space',
    )
    await page.focus(inFigure('railroad-diagram', 'input'))
    await page.keyboard.type('01')
    const typed = await saidIn('railroad-diagram')
    await page.emulateMedia({ reducedMotion: null })
    // Assert
    record(
      'the keyboard operates the figures that help to read code as the pointer does: every word, step, level, answer and sample is reached in reading order with a visible focus ring, Enter and Space press it, the focus stays where it was, the page does not move under a pressed word, and each press says what changed',
      {
        stops,
        linked,
        putOut,
        step,
        detail,
        level,
        levelLines,
        type,
        answer,
        typed,
      },
      {
        areTheLinksInOrder:
          namesOf('linked-highlighting') ===
          'Monday to Friday | half past | nine | The two stars | reading/schedule.yml:2–3',
        areTheDetailsInOrder:
          namesOf('details-on-demand') === 'the quiet hours | keeps the name',
        areTheLevelsInOrder:
          namesOf('variable-level-of-detail') ===
          'Names | Main calls | All code | reading/bell.ts:1–16',
        areTheTracksInOrder:
          namesOf('railroad-diagram') ===
          'reading/number.ts:1 | reading/number.ts:1 | -12.5e3 | 0 | 012 | .5 | Try a text',
        hasEveryStopARing: stops.every((stop) => stop.hasRing),
        doesAKeyLightALink:
          linked.said === 'nine: 9 on line 3.' && linked.focused === 'nine',
        doesItPutItOut:
          putOut.said === 'Nothing is lit.' && putOut.focused === 'nine',
        doesAKeyPressAStep:
          step.said === 'Step 1: lines 2 to 3.' &&
          step.focused.endsWith('Try to sign in.'),
        doesAKeyOpenADetail:
          detail.said === 'the quiet hours is open.' &&
          detail.isExpanded === 'true' &&
          !detail.didThePageMove,
        doesAKeyChangeTheLevel:
          level.said === 'Main calls: 7 of 16 lines.' &&
          level.focused === 'Main calls' &&
          levelLines === BELL_LEVELS['Main calls'],
        doesAKeyOpenAType: type.said === 'LatestInvoice is open.',
        doesAKeyAnswer:
          answer.said === 'Right: It does “Close up”.' &&
          answer.focused === 'closeUp()',
        doTypedTextsGetAnAnswer:
          typed.said ===
          '“01” stops at its sign 2, “1”. There the tracks go on with “.” or “e E” or the end.',
      },
    )
  }
  const readReadingWithoutItsScript = async () => {
    // Arrange: a reader that does not know this family's script, as an older Codebook: its policy lacks that hash and keeps the others.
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
    await openReading(1280)
    const shown = {
      controls: [],
      still: [],
    }
    for (const kind of [
      'linked-highlighting',
      'pseudocode',
      'details-on-demand',
      'variable-level-of-detail',
      'type-expansion',
      'faded-worked-example',
      'railroad-diagram',
    ]) {
      shown.controls.push(...(await shownIn(kind, ':is(button, input, label)')))
      shown.still.push(...(await shownIn(kind, 'p.xp-still')))
    }
    shown.links = await shownIn('linked-highlighting', 'ol.xp-still li')
    shown.steps = await shownIn('pseudocode', '.xr-beside pre')
    shown.details = await shownIn('details-on-demand', '.xr-detail')
    shown.lines = await linesShown()
    shown.types = await shownIn('type-expansion', '.xr-type-name')
    shown.whys = await shownIn('faded-worked-example', '.xr-worked-why')
    shown.samples = await shownIn('railroad-diagram', '.xr-sample')
    await page.screenshot({ path: `${options.output}/reading-no-script.png` })
    await page.unroute(address)
    page.off('console', note)
    // Assert
    record(
      'a reader that does not know the script of this family refuses it and still shows every figure with its words: the list of what belongs together, each step with its lines, every detail and every type open, the names of the code, every example filled in, the samples with their answers, and a sentence that says how to operate it, with no control that does nothing',
      { shown, refusals },
      {
        isTheScriptRefused: refusals.length === 1,
        isNoDeadControl: shown.controls.length === 0,
        doesEachFigureSayHow: shown.still.length === 7,
        isEveryLinkListed:
          shown.links.length === 4 &&
          shown.links[0] === 'Monday to Friday: 1-5 (line 3)',
        hasEveryStepItsLines: shown.steps.length === 5,
        isEveryDetailOpen: shown.details.length === 2,
        areTheNamesShown: shown.lines === BELL_LEVELS.Names,
        // The type of the customer stands in two fields and is printed once.
        isEveryTypeOpenOnce: shown.types.length === 4,
        isEveryExampleFilledIn: shown.whys.length === 6,
        isEverySampleAnswered:
          shown.samples.join('|') ===
          '-12.5e3 fits|0 fits|012 does not fit|.5 does not fit',
      },
    )
  }
  const startReadingBesideABrokenOne = async () => {
    // Arrange: the served page with parts missing, as a hand-edited page may hold it: a link without its words' number, a word without its panel, a level that is none, an answer without a reason, and a way no grammar has.
    const address = `${options.url}${options.page}`
    const edits = {
      'linked-highlighting': ['data-lit-by="1"', 'data-lit-by="9"'],
      'details-on-demand': ['data-panel="1"', 'data-panel="7"'],
      'variable-level-of-detail': ['data-from="3"', 'data-from="4"'],
      'faded-worked-example': [' data-reason', ''],
      'railroad-diagram': ['data-way="r0"', 'data-way="r9"'],
    }
    await page.route(address, async (route) => {
      const response = await route.fetch()
      let body = await response.text()
      for (const [kind, [whole, part]] of Object.entries(edits)) {
        const start = body.indexOf(`data-explainer="${kind}"`)
        body = body.slice(0, start) + body.slice(start).replace(whole, part)
      }
      await route.fulfill({ response, body })
    })
    // Act
    await openReading(1280)
    const live = await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('figure[data-explainer]')].map(
          (figure) => [
            figure.dataset.explainer,
            {
              isLive: 'live' in figure.dataset,
              controls: [
                ...figure.querySelectorAll('button, input, [role=button]'),
              ].filter((control) => control.checkVisibility()).length,
              hasItsWords: figure.textContent.length > 200,
            },
          ],
        ),
      ),
    )
    await page.unroute(address)
    // Assert
    record(
      'a figure of this family whose printed form is not what its kind needs, as a hand-edited page may hold it, stays as printed without controls, while the others start',
      { live },
      {
        isEveryEditedOneStill: Object.keys(edits).every(
          (kind) =>
            !live[kind].isLive &&
            live[kind].controls === 0 &&
            live[kind].hasItsWords,
        ),
        doTheOthersStart:
          live.pseudocode.isLive &&
          live['type-expansion'].isLive &&
          live['type-expansion'].controls > 0,
      },
    )
  }
  const layOutReading = async () => {
    const measured = {}
    // Act: from a wide window to a phone, in both themes, with everything open that can open.
    for (const width of [1600, 1280, 720, 340])
      for (const theme of ['light', 'dark']) {
        await openReading(width)
        if (theme === 'dark') await page.click('button#theme-toggle')
        await page.evaluate(() => {
          for (const word of document.querySelectorAll(
            'figure [aria-expanded=false]',
          ))
            word.click()
          for (const selector of [
            '[data-explainer=pseudocode] [data-go="1"]',
            '[data-level="3"]',
            '[data-option]',
            '[data-option][data-right]',
            '[data-explainer=railroad-diagram] [data-go="0"]',
          ])
            document.querySelector(selector).click()
        })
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
          /** The colours behind an element, from the page to the closest. */
          const groundsOf = (element) => {
            const grounds = []
            for (let holder = element; holder; holder = holder.parentElement)
              grounds.unshift(getComputedStyle(holder).backgroundColor)
            return grounds
          }
          const contrastOf = (over, unders) => {
            const [one, other] = [
              luminanceOf([...unders, over]),
              luminanceOf(unders),
            ]
            return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
          }
          const contrasts = {}
          for (const selector of [
            '.xr-word.xp-lit',
            '.xr-piece.xp-lit',
            '.xr-left-out p',
            '.xr-left-out .xp-line',
            '.xr-beside.xp-lit .xr-saying',
            '.xr-sentence',
            '.xr-off code',
            '.xr-type i',
            '.xr-wrong code',
            '.xr-right code',
            '.xr-sample',
          ]) {
            const element = document.querySelector(selector)
            contrasts[selector] = contrastOf(
              getComputedStyle(element).color,
              groundsOf(element),
            )
          }
          const stops = [...document.querySelectorAll('.xr-stop')].filter(
            (stop) => stop.checkVisibility(),
          )
          for (const [name, stop] of Object.entries({
            lit: stops.find((stop) => stop.classList.contains('xp-lit')),
            unlit: stops.find((stop) => !stop.classList.contains('xp-lit')),
          }))
            contrasts[`${name} stop`] = contrastOf(
              getComputedStyle(stop.querySelector('text')).fill,
              [getComputedStyle(stop.querySelector('rect')).fill],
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
            // Each rule has one drawing for this width.
            tracks: [...document.querySelectorAll('.xr-tracks')].filter(
              (tracks) => tracks.checkVisibility(),
            ).length,
            // The words of a stop stand in it.
            wordsPastTheirStop: stops.filter(
              (stop) =>
                stop.querySelector('text').getBBox().width >
                stop.querySelector('rect').getBBox().width,
            ).length,
            contrasts,
          }
        })
        await page.screenshot({
          path: `${options.output}/reading-${width}-${theme}.png`,
        })
      }
    const layouts = Object.values(measured)
    // Assert
    record(
      'the seven figures that help to read code keep inside the article at 1600, 1280, 720 and 340 px in the light and the dark theme with everything open, each rule of the tracks has one drawing for each width with its words inside their stops, and every word keeps a contrast of at least 4.5, also where it is lit, left out or struck through',
      measured,
      {
        doesNothingOverflow: layouts.every(
          (layout) =>
            layout.articleOverflowPx <= 0 && layout.partsPastTheArticle === 0,
        ),
        hasEachRuleOneDrawing: layouts.every((layout) => layout.tracks === 2),
        doTheWordsStandInTheirStops: layouts.every(
          (layout) => layout.wordsPastTheirStop === 0,
        ),
        isEveryWordReadable: layouts.every(
          (layout) => Math.min(...Object.values(layout.contrasts)) >= 4.5,
        ),
      },
    )
  }
  for (const step of [
    operateReadingWithThePointer,
    operateReadingWithTheKeyboard,
    readReadingWithoutItsScript,
    startReadingBesideABrokenOne,
    layOutReading,
  ])
    await step()
}

/** What the Wiki's Reader DOM check needs of this family. */
export const reading = {
  page: READING_PAGE,
  sources: READING_SOURCES,
  check: checkReading,
}
