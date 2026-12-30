import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { repositoryHtml } from '../dist/ui/repositoryHtml.js'

import { readerDomCommandOptions } from './utils/readerDomCommandOptions.mjs'
import { readerDomFlowText } from './utils/readerDomFlowText.mjs'
import { readerDomSessionName } from './utils/readerDomSessionName.mjs'

// Exercise the compiled renderer of the Repository Wiki pane in Chromium; host messages and cached webview state are controlled inputs.
const [mode = 'verify', outputPath = 'artifacts/repository-pane-dom'] =
  process.argv.slice(2)
assert.ok(['red', 'verify'].includes(mode))
const output = resolve(outputPath),
  session = readerDomSessionName('repository-pane', mode, output),
  html = repositoryHtml()
await mkdir(output, { recursive: true })
const anchor = {
  path: 'src/order.ts',
  hash: '1'.repeat(64),
  startLine: 1,
  endLine: 2,
}
const message = {
  type: 'repository',
  revision: 7,
  loading: false,
  saving: false,
  catalog: [
    {
      bookId: 'checkout',
      title: 'Checkout',
      revision: 1,
      revisions: [1],
      firstNodeId: 'order',
      status: 'available',
    },
  ],
  selection: {
    bookId: 'checkout',
    revision: 1,
    nodeId: 'order',
    anchorIndex: 0,
  },
  sources: [{ ...anchor, currentHash: anchor.hash, status: 'current' }],
  understanding: {
    known: true,
    understood: false,
    reviewNeeded: false,
    history: [],
  },
  book: {
    bookId: 'checkout',
    latestRevision: 1,
    links: [
      {
        nodeId: 'order',
        linkIndex: 0,
        status: 'available',
        outcome: 'demonstrated',
        studyId: 'saved-checkout',
        elapsedMs: 75000,
        recording: { status: 'available' },
      },
    ],
    revision: {
      revision: 1,
      publishedAt: '2026-09-21T00:00:00.000Z',
      document: {
        title: 'Checkout',
        summary: 'Retain the exact article while reading captured evidence.',
        edges: [],
        nodes: [
          {
            id: 'order',
            title: 'Create the selected order',
            anchors: [anchor],
            observations: [],
            sections: [
              {
                title: 'Retained operation',
                text: 'Read the captured operation state before it completes.\n\nThe article explains the cited source. Runtime evidence retains its separate identity.',
              },
              {
                title: 'Order creation',
                text: 'The paused observation identifies the selected order operation. Returning from its recording must preserve the original reading location.\n\nMoving native panes may save a different temporary viewport. That cached viewport must not replace the explicit return location.',
              },
            ],
          },
        ],
      },
    },
  },
}

/** Runs one CLI step for this renderer regression and preserves transport failures; {@link readerDomCommandOptions} gives the call labelled `flow` the flow's own limit. @example await command(['open', 'about:blank'], 'open') */
async function command(arguments_, label) {
  const result = await new Promise((resolve) =>
    execFile(
      'playwright-cli',
      [`-s=${session}`, ...arguments_],
      readerDomCommandOptions(label),
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    ),
  )
  await writeFile(
    `${output}/${label}.log`,
    result.stdout +
      result.stderr +
      (result.error ? `\n${String(result.error)}\n` : ''),
  )
  assert.equal(result.error, null, String(result.error))
  assert.equal(result.stdout.includes('### Error'), false, result.stdout)
  return result.stdout
}

/** Recreates the actual reader with competing saved/explicit locations to expose native Return precedence, then leaves it and returns to it the way the editor does, to expose where the keyboard stands afterwards. It adds its cases and the page's errors to the lists of `collected`, which {@link runFlowKeepingCases} answers. @example await check(page, { html, message, output }, { cases: [], errors: [] }) */
async function check(page, options, collected) {
  const { cases } = collected
  page.on('pageerror', (error) => collected.errors.push(String(error)))
  page.setDefaultTimeout(5_000)
  /** Loads the pane's document anew over the state the webview kept for it; the host's message follows with {@link publish}. */
  const openPane = async (savedState) => {
    await page.goto('about:blank')
    await page.setViewportSize({ width: 326, height: 442 })
    await page.evaluate((state) => {
      window.sent = []
      window.acquireVsCodeApi = () => ({
        getState: () => state,
        setState() {},
        postMessage: (value) => window.sent.push(value),
      })
    }, savedState)
    await page.setContent(options.html)
  }
  /** Hands the pane one message of the host and waits until the frame in which the pane restores its place has passed. */
  const publish = async (message) => {
    await page.evaluate(
      (value) =>
        window.dispatchEvent(new MessageEvent('message', { data: value })),
      message,
    )
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    )
  }
  /** Names the element that has the focus: its id, or `body` while no control has it. */
  const focusedId = () =>
    page.evaluate(() =>
      document.activeElement === document.body
        ? 'body'
        : document.activeElement.id,
    )
  /**
   * Takes the focus from the pane the way the editor does when the learner goes to another part of it, as seen in VS Code 1.140.0 (Cycle 0046 row 326): the webview first takes the focus from the control (a focusout without a related target, after which the active element is the page body), then the window gets its blur event, and the document reports that it has no focus.
   * With an id the learner first reaches that control and leaves at once, within the same task, so no timer of the pane runs in between.
   */
  const leavePane = (idReachedFirst) =>
    page.evaluate((id) => {
      if (id) document.getElementById(id).focus()
      const focused = document.activeElement
      if (focused instanceof HTMLElement && focused !== document.body)
        focused.blur()
      document.hasFocus = () => false
      window.dispatchEvent(new Event('blur'))
    }, idReachedFirst)
  /** Gives the pane the focus back the way the editor's Focus into Panel command does: the window's focus event, at which the active element is still the page body. */
  const returnToPane = () =>
    page.evaluate(() => {
      delete document.hasFocus
      window.dispatchEvent(new Event('focus'))
    })
  /**
   * Returns to the pane with a real pointer press at a point, in one of the two orders in which the window's focus event and the press can reach the page; the pane must handle both, because the editor's order is not fixed by anything the pane can rely on.
   * `focus-first`: the focus event fires before the pane sees the press (a capturing listener on the window runs ahead of the pane's on the document). `press-first`: it fires after the pane saw the pointerdown and before the browser's own handling of the press, which takes the focus off a control when the press is on the background (a bubbling listener on the document).
   */
  const returnToPaneByPressAt = async (point, order) => {
    await page.evaluate((order) => {
      const giveFocusBack = () => {
        delete document.hasFocus
        window.dispatchEvent(new Event('focus'))
      }
      if (order === 'focus-first')
        window.addEventListener('pointerdown', giveFocusBack, {
          capture: true,
          once: true,
        })
      else
        document.addEventListener('pointerdown', giveFocusBack, { once: true })
    }, order)
    await page.mouse.click(point.x, point.y)
  }
  /** The middle of one control of the pane, for a press on it; the control is brought into the viewport first. */
  const middleOf = async (selector) => {
    await page.locator(selector).scrollIntoViewIfNeeded()
    const box = await page.locator(selector).boundingBox()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  /** Finds a point of the pane's background in the viewport: a place whose element, and everything around it, takes no focus when it is pressed. */
  const backgroundPoint = () =>
    page.evaluate(() => {
      for (let y = 4; y < innerHeight; y += 8)
        for (let x = innerWidth - 4; x > 0; x -= 8)
          if (
            !document
              .elementFromPoint(x, y)
              ?.closest(
                'button,a[href],input,select,textarea,summary,label,[tabindex],[contenteditable]',
              )
          )
            return { x, y }
      throw new Error('The pane shows no background to press.')
    })
  /** Adds one case whose values are compared whole with the values it expects. */
  const addCase = (name, expected, actual) =>
    cases.push({
      name,
      expected,
      actual,
      passed: JSON.stringify(actual) === JSON.stringify(expected),
    })
  /** Checks exact default-title placement or the retained-pose pixel tolerance for the location cases in {@link check}; kept inside the serialized browser flow. @param actual - Measured scroll and control position. @param scenario - The frozen position expectation for this case. @returns Whether the reading offset matches. @example matchesExpectedReadingOffset({ scrollY: 16, top: 412 }, { foreign: true, expectedScroll: 16, expectedTop: 412 }) */
  const matchesExpectedReadingOffset = (actual, scenario) =>
    scenario.foreign
      ? actual.scrollY === scenario.expectedScroll &&
        actual.top === scenario.expectedTop
      : Math.abs(actual.top - scenario.expectedTop) <= 1
  /** Checks focus, visibility and unchanged learner state for the reading cases in {@link check}. @param actual - Measured focused control and learner state. @param scenario - The frozen focus destination. @returns Whether reading returns without granting understanding. @example matchesExpectedReadingState({ focusedId: 'article-title', visible: true, understood: false }, { focusId: 'article-title' }) */
  const matchesExpectedReadingState = (actual, scenario) =>
    actual.focusedId === scenario.focusId &&
    actual.visible === true &&
    actual.understood === false
  for (const scenario of [
    {
      name: 'observation Return overrides a cached temporary pane position',
      focusId: 'evidence-0-observation',
      explicit: true,
      expectedTop: 221,
    },
    {
      name: 'recording Return overrides a cached temporary pane position',
      focusId: 'evidence-0-recording',
      explicit: true,
      expectedTop: 221,
    },
    {
      name: 'same-article reopen without an explicit location retains cached reading',
      focusId: 'evidence-0-recording',
      explicit: false,
      expectedTop: 110.5,
    },
    {
      name: 'a different article ignores cached reading and keeps its default title visible',
      focusId: 'article-title',
      explicit: false,
      foreign: true,
      expectedTop: 412,
      expectedScroll: 16,
    },
  ]) {
    // Arrange: the host's original control was halfway down; hidden-pane persistence saved one quarter instead.
    const location = {
      sectionIndex: 4,
      fraction: 0,
      focusId: scenario.focusId,
      focusViewportFraction: 0.5,
    }
    await openPane({
      key: scenario.foreign ? 'different/1/article' : 'checkout/1/order',
      location: { ...location, focusViewportFraction: 0.25 },
    })
    // Act: an explicit Study Return or ordinary reopen reconstructs the webview after native pane movement.
    await publish({
      ...options.message,
      selection: {
        ...options.message.selection,
        ...(scenario.explicit ? { location } : {}),
      },
    })
    const actual = await page.evaluate((id) => {
      const control = document.getElementById(id),
        bounds = control.getBoundingClientRect()
      return {
        focusedId: document.activeElement.id,
        top: bounds.top,
        scrollY,
        visible: bounds.top >= 0 && bounds.bottom <= innerHeight,
        understood: document.getElementById('understand').checked,
      }
    }, scenario.focusId)
    // Assert: exact control and reading offset survive; this action never grants understanding.
    const passed =
      matchesExpectedReadingState(actual, scenario) &&
      matchesExpectedReadingOffset(actual, scenario)
    await page.screenshot({
      path: `${options.output}/case-${cases.length + 1}.png`,
    })
    cases.push({
      name: scenario.name,
      expectedTop: scenario.expectedTop,
      expectedFocus: scenario.focusId,
      actual,
      passed,
    })
  }

  /** Checks real wheel reading while Return is still pending; called by {@link verifyCitationStatusReturn} after its first-focus case. @example await verifyPendingCitationWheel(checkingMessage, verifiedMessage) */
  async function verifyPendingCitationWheel(checkingMessage, verifiedMessage) {
    // Arrange: this new document still owes its first Return focus when real wheel input changes reading.
    await openPane(undefined)
    await page.setViewportSize({ width: 339, height: 654 })
    await leavePane()
    await publish(checkingMessage)
    await page.mouse.move(180, 320)
    await page.mouse.wheel(0, 48)
    await page.waitForFunction(
      () =>
        document
          .getElementById('evidence-0-observation')
          .getBoundingClientRect().top < 300,
    )
    // Act: the pending control anchors current geometry, without replaying its earlier saved offset or taking focus.
    await publish(verifiedMessage)
    const focusBeforeFirstReturn = await focusedId()
    await returnToPane()
    // Assert
    addCase(
      'citation verification preserves recent wheel reading before the document first gains focus',
      { whileAway: 'body', focus: 'evidence-0-observation', top: 278.5 },
      {
        whileAway: focusBeforeFirstReturn,
        ...(await page.evaluate(() => ({
          focus: document.activeElement.id,
          top: document
            .getElementById('evidence-0-observation')
            .getBoundingClientRect().top,
        }))),
      },
    )
  }
  /** Checks recent wheel reading after a remembered Return; called by {@link verifyCitationStatusReturn}. @example await verifyRememberedCitationWheel(checkingMessage, verifiedMessage) */
  async function verifyRememberedCitationWheel(
    checkingMessage,
    verifiedMessage,
  ) {
    // Arrange: real wheel input moves reading before the debounced saved location catches up.
    await page.evaluate(() => {
      window.sent.length = 0
    })
    await page.mouse.move(180, 320)
    await page.mouse.wheel(0, 48)
    await page.waitForFunction(
      () =>
        document
          .getElementById('evidence-0-observation')
          .getBoundingClientRect().top < 300,
    )
    // Act: a status refresh must preserve the current viewport, not replay the older Return location.
    await publish(checkingMessage)
    await publish(verifiedMessage)
    // The host must receive the wheel position after the Return frame has completed.
    const savedTop = await page.waitForFunction(() => {
      const lastSave = window.sent.findLast(
        (message) => message.type === 'location',
      )
      const top =
        lastSave?.selection.location.focusViewportFraction * innerHeight
      const control = document.getElementById('evidence-0-observation')
      return Math.abs(top - control.getBoundingClientRect().top) <= 1
        ? top
        : false
    })
    // Assert: neither keyboard nor the learner's new reading position is replaced.
    addCase(
      'citation status refresh preserves recent wheel scrolling and the focused observation',
      { focus: 'evidence-0-observation', top: 278.5, savedTop: 278.5 },
      await page.evaluate(
        (savedTop) => ({
          focus: document.activeElement.id,
          top: document
            .getElementById('evidence-0-observation')
            .getBoundingClientRect().top,
          savedTop,
        }),
        await savedTop.jsonValue(),
      ),
    )
  }
  /** Runs the wheel check only for the after-frame case, selecting its appropriate starting document. @example await verifyCitationWheelAfterReturn('after restoration', false, checkingMessage, verifiedMessage) */
  async function verifyCitationWheelAfterReturn(
    statusTiming,
    hasRememberedControl,
    checkingMessage,
    verifiedMessage,
  ) {
    // The before-frame case owns no wheel transition.
    if (statusTiming !== 'after restoration') return
    const verifyWheel = hasRememberedControl
      ? verifyRememberedCitationWheel
      : verifyPendingCitationWheel
    await verifyWheel(checkingMessage, verifiedMessage)
  }
  /** Places a real focus-save timeout on either side of the next navigation frame to verify both the viewport and what the host saves. @example await verifyPendingLocationSave(checkingMessage, verifiedMessage, true) */
  async function verifyPendingLocationSave(checking, verified, saveFirst) {
    // Arrange: a verified article owns focus before a new explicit Return arrives.
    await openPane(undefined)
    await page.setViewportSize({ width: 339, height: 654 })
    await publish({ ...verified, revision: 7 })
    const actual = await page.evaluate(
      async ({ checking, verified, saveFirst }) => {
        const observation = document.getElementById('evidence-0-observation')
        const top = () => observation.getBoundingClientRect().top
        const nextFrame = window.requestAnimationFrame.bind(window)
        const nextTask = window.setTimeout.bind(window)
        const post = (data) =>
          window.dispatchEvent(new MessageEvent('message', { data }))
        const afterPaint = () =>
          new Promise((resolve) => nextFrame(() => nextFrame(resolve)))
        const settledTop = top()
        let saveFinished = Promise.resolve(),
          resumeFrame
        const frameFinished = new Promise((resolve) => {
          resumeFrame = resolve
        })
        // Preserve native cancellation and wait for the debounce deadline even if the renderer cancels the old save.
        const setTimeout = window.setTimeout
        window.setTimeout = (callback, delay, ...args) => {
          const timeout = nextTask(async () => {
            if (!saveFirst) await frameFinished
            callback(...args)
          }, delay)
          saveFinished = new Promise((resolve) => nextTask(resolve, delay))
          return timeout
        }
        document
          .getElementById('evidence-0-recording')
          .focus({ preventScroll: true })
        observation.focus({ preventScroll: true })
        window.setTimeout = setTimeout
        observation.blur()
        document.hasFocus = () => false
        window.dispatchEvent(new Event('blur'))
        window.sent.length = 0
        const requestFrame = window.requestAnimationFrame
        window.requestAnimationFrame = (callback) => {
          window.requestAnimationFrame = requestFrame
          const restore = (time) => {
            callback(time)
            resumeFrame()
          }
          if (saveFirst) {
            void saveFinished.then(() => nextFrame(restore))
            return 0
          }
          return nextFrame(restore)
        }
        // Act: the checking label loses one line before the explicit destination is restored.
        post(checking)
        await Promise.all([saveFinished, frameFinished])
        await afterPaint()
        const checkingTop = top()
        post(verified)
        await afterPaint()
        delete document.hasFocus
        window.dispatchEvent(new Event('focus'))
        // Assert against posted positions too: the host can persist a transient offset even if the frame repairs the screen.
        const savedTops = window.sent
          .filter((message) => message.type === 'location')
          .map(
            (message) =>
              message.selection.location.focusViewportFraction * innerHeight,
          )
        return {
          settledTop,
          checkingTop,
          verifiedTop: top(),
          focus: document.activeElement.id,
          wrongSavedTops: savedTops.filter(
            (savedTop) => Math.abs(savedTop - settledTop) > 1,
          ),
        }
      },
      { checking, verified, saveFirst },
    )
    addCase(
      `an explicit Return preserves its position in the pane and in host saves when the focus timeout runs ${saveFirst ? 'before' : 'after'} its frame`,
      {
        settledTop: 326.5,
        checkingTop: 326.5,
        verifiedTop: 326.5,
        focus: 'evidence-0-observation',
        wrongSavedTops: [],
      },
      actual,
    )
  }
  /** Delivers a Return just before a real click takes the learner to another place in the article. @example await verifyNewerReadingMove(verifiedMessage) */
  async function verifyNewerReadingMove(verified) {
    for (const [buttonId, destination] of [
      ['contents-wide-1', 'section-1'],
      ['back-top', 'article-title'],
    ]) {
      // Arrange: the host schedules the Return in the capture phase of the learner's click, before the control acts.
      await openPane(undefined)
      await page.setViewportSize({ width: 960, height: 654 })
      await publish({ ...verified, revision: 7 })
      await page.evaluate((message) => {
        window.addEventListener(
          'click',
          () => {
            window.sent.length = 0
            window.dispatchEvent(new MessageEvent('message', { data: message }))
          },
          { capture: true, once: true },
        )
        document.addEventListener(
          'click',
          () => {
            window.scrollAfterReadingMove = scrollY
            window.savedReadingMove =
              window.sent.findLast((item) => item.type === 'location')
                ?.selection.location.focusId ?? null
          },
          { once: true },
        )
      }, verified)
      // Act: let the real control move the viewport and focus, then allow the older frame to run.
      await page.locator(`#${buttonId}`).click()
      const actual = await page.evaluate(async () => {
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        )
        return {
          focus: document.activeElement.id,
          savedFocus: window.savedReadingMove,
          keptScroll: scrollY === window.scrollAfterReadingMove,
        }
      })
      // Assert: the host receives the new reading place and neither keyboard nor viewport jumps back.
      addCase(
        `a newer reading move with ${buttonId} supersedes a pending Wiki Return`,
        { focus: destination, savedFocus: destination, keptScroll: true },
        actual,
      )
    }
  }
  /** Leaves the reused title with an earlier article's actual keyboard memory; {@link verifyCitationStatusReturn} calls it before opening a different explicit Return. @example await leavePreviousArticle() */
  async function leavePreviousArticle() {
    const previousArticle = structuredClone(options.message)
    previousArticle.selection.bookId = 'previous-checkout'
    previousArticle.catalog[0].bookId = 'previous-checkout'
    previousArticle.book.bookId = 'previous-checkout'
    await publish(previousArticle)
    await leavePane('article-title')
  }
  /** Prepares actual current, prior-article or absent keyboard memory before {@link verifyCitationStatusReturn} opens its Return target. @example await leaveCitationReading(statusMessage, returnLocation, false, true) */
  async function leaveCitationReading(
    statusMessage,
    returnLocation,
    hasRememberedControl,
    hasPreviousArticle,
  ) {
    // Prior title memory belongs to a different article even though its DOM element is reused.
    if (hasPreviousArticle) {
      await leavePreviousArticle()
      return
    }
    // Existing same-article Return retains its actual observation control.
    if (hasRememberedControl) {
      await publish({
        ...statusMessage,
        selection: { ...statusMessage.selection, location: returnLocation },
      })
      await leavePane('evidence-0-observation')
      return
    }
    // A recreated Wiki can receive Return and citation verification before any control ever gets keyboard focus.
    await leavePane()
  }
  /** Verifies citation reflow before and after Return plus recent wheel input; called by {@link check} against the same renderer. @param hasPreviousArticle - Whether the reused title belongs to an earlier article instead of the current Return. @example await verifyCitationStatusReturn(true, ' after leaving another article', true) */
  async function verifyCitationStatusReturn(
    hasRememberedControl,
    focusCaption,
    hasPreviousArticle = false,
  ) {
    // Citation checks can settle before or after the frame that restores an explicit native Return.
    for (const statusTiming of ['before restoration', 'after restoration']) {
      // Arrange: the real side-pane width wraps the verified status onto two lines.
      const statusMessage = structuredClone(options.message)
      const paths = ['src/ui/order-form.tsx', 'desk.ts', 'src/lib/reserve.ts']
      statusMessage.book.revision.document.nodes[0].anchors = paths.map(
        (path) => ({
          ...statusMessage.book.revision.document.nodes[0].anchors[0],
          path,
        }),
      )
      statusMessage.sources = paths.map((path) => ({
        ...statusMessage.sources[0],
        path,
      }))
      statusMessage.book.links.push({
        ...statusMessage.book.links[0],
        linkIndex: 1,
        studyId: 'another-retained-study',
        elapsedMs: 100000,
      })
      const returnLocation = {
        sectionIndex: 4,
        fraction: 0,
        focusId: 'evidence-0-observation',
        focusViewportFraction: 0.5,
      }
      await openPane(undefined)
      await page.setViewportSize({ width: 339, height: 654 })
      await leaveCitationReading(
        statusMessage,
        returnLocation,
        hasRememberedControl,
        hasPreviousArticle,
      )

      // Act: the usable article arrives before its asynchronous source verification.
      const checkingMessage = {
        ...statusMessage,
        revision: 8,
        selection: { ...statusMessage.selection, location: returnLocation },
        sources: [],
      }
      const verifiedMessage = {
        ...checkingMessage,
        sources: statusMessage.sources,
      }
      if (statusTiming === 'after restoration') {
        await publish(checkingMessage)
        await publish(verifiedMessage)
      } else {
        await page.evaluate(
          (messages) => {
            for (const message of messages)
              window.dispatchEvent(
                new MessageEvent('message', { data: message }),
              )
          },
          [checkingMessage, verifiedMessage],
        )
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
      }
      const focusDuringVerification = await focusedId()
      await returnToPane()

      // Assert: two-line verification keeps the exact Return offset and takes no keyboard while away.
      addCase(
        `citation verification ${statusTiming} preserves the explicit Return reading position${focusCaption}`,
        {
          whileAway: 'body',
          focus: 'evidence-0-observation',
          top: 326.5,
          statusHeight: 48,
        },
        {
          whileAway: focusDuringVerification,
          ...(await page.evaluate(() => ({
            focus: document.activeElement.id,
            top: document
              .getElementById('evidence-0-observation')
              .getBoundingClientRect().top,
            statusHeight: document
              .getElementById('source-status')
              .getBoundingClientRect().height,
          }))),
        },
      )
      if (
        hasRememberedControl &&
        !hasPreviousArticle &&
        statusTiming === 'before restoration'
      ) {
        await verifyPendingLocationSave(checkingMessage, verifiedMessage, true)
        await verifyPendingLocationSave(checkingMessage, verifiedMessage, false)
        await verifyNewerReadingMove(verifiedMessage)
      }
      // The old-article variants own only the new memory boundary; existing cases already exercise wheel input after Return.
      if (!hasPreviousArticle)
        await verifyCitationWheelAfterReturn(
          statusTiming,
          hasRememberedControl,
          checkingMessage,
          verifiedMessage,
        )
    }
  }
  await verifyCitationStatusReturn(true, '')
  await verifyCitationStatusReturn(
    false,
    ' before the document first gains focus',
  )
  await verifyCitationStatusReturn(
    true,
    ' after leaving another article title',
    true,
  )

  // Cycle 0046 row 331. Arrange: the learner works in another part of the editor (the chat, a file), and the pane's document has no focus.
  await openPane(undefined)
  await leavePane()
  // Act: an agent opens an article in the pane, and later the learner comes to the pane.
  await publish(options.message)
  const focusWhileArticleOpens = await focusedId()
  await returnToPane()
  // Assert: a focus by script in a webview takes the window's keyboard, so the title waits for the pane's own focus.
  addCase(
    'an article that opens while the pane’s document has no focus takes no focus, and its title has the focus at the pane’s next focus event',
    { whileAway: 'body', atReturn: 'article-title' },
    { whileAway: focusWhileArticleOpens, atReturn: await focusedId() },
  )

  // Cycle 0046 row 331. Arrange: the learner read the article and left the pane.
  await openPane(undefined)
  await publish(options.message)
  await leavePane()
  // Act: the host shows a new revision of its message with a place to return to (a Return from a study), and later the learner comes to the pane.
  await publish({
    ...options.message,
    revision: options.message.revision + 1,
    selection: {
      ...options.message.selection,
      location: {
        sectionIndex: 4,
        fraction: 0,
        focusId: 'evidence-0-observation',
        focusViewportFraction: 0.5,
      },
    },
  })
  const focusWhileRevisionArrives = await focusedId()
  await returnToPane()
  // Assert
  addCase(
    'a revision with a place to return to that arrives while the pane’s document has no focus takes no focus, and the control it names has the focus at the pane’s next focus event',
    { whileAway: 'body', atReturn: 'evidence-0-observation' },
    { whileAway: focusWhileRevisionArrives, atReturn: await focusedId() },
  )

  // A newly selected article owns its initial focus; only a list update within the same article inherits the old control.
  for (const scenario of [
    {
      name: 'revision in the side pane',
      nodeId: 'order',
      revision: 2,
      width: 339,
      height: 654,
    },
    {
      name: 'article in the side pane',
      nodeId: 'review-order',
      revision: 1,
      width: 339,
      height: 654,
    },
    {
      name: 'revision in the bottom pane',
      nodeId: 'order',
      revision: 2,
      width: 821,
      height: 293,
    },
    {
      name: 'article in the bottom pane',
      nodeId: 'review-order',
      revision: 1,
      width: 821,
      height: 293,
    },
    {
      name: 'revision below a wrapped toolbar in the bottom pane',
      nodeId: 'order',
      revision: 2,
      width: 821,
      height: 293,
      bookTitle: 'Recorded repository order history (native focus QA)',
    },
  ]) {
    // Arrange: the learner leaves a recording control in the original article.
    await openPane(undefined)
    // The two names have the same letter widths on a Mac and on the runner, whose own font is wider than those of the editors and wraps the toolbar of the short title too.
    await page.evaluate(() =>
      document.documentElement.style.setProperty(
        '--vscode-font-family',
        'Arial, "Liberation Sans"',
      ),
    )
    // These are the actual C21 native Wiki viewport sizes, not a reduced whole-editor acceptance target.
    await page.setViewportSize({
      width: scenario.width,
      height: scenario.height,
    })
    const initialMessage = {
      ...options.message,
      catalog: options.message.catalog.map((entry) => ({
        ...entry,
        title: scenario.bookTitle ?? entry.title,
      })),
    }
    await publish(initialMessage)
    await leavePane('evidence-0-recording')
    // Act: the agent selects a new article or revision without an explicit reading location.
    await publish({
      ...options.message,
      revision: options.message.revision + 1,
      catalog: initialMessage.catalog.map((entry) => ({
        ...entry,
        revision: scenario.revision,
        revisions: scenario.revision === 2 ? [1, 2] : [1],
        firstNodeId: scenario.nodeId,
      })),
      selection: {
        ...options.message.selection,
        revision: scenario.revision,
        nodeId: scenario.nodeId,
      },
      book: {
        ...options.message.book,
        latestRevision: scenario.revision,
        links: options.message.book.links.map((link) => ({
          ...link,
          nodeId: scenario.nodeId,
        })),
        revision: {
          ...options.message.book.revision,
          revision: scenario.revision,
          document: {
            ...options.message.book.revision.document,
            nodes: options.message.book.revision.document.nodes.map((node) => ({
              ...node,
              id: scenario.nodeId,
            })),
          },
        },
      },
    })
    const whileAway = await focusedId()
    const scrollWhileAway = await page.evaluate(() => window.scrollY)
    await returnToPane()
    const actual = await page.evaluate(() => {
      const bounds = document
        .getElementById('article-title')
        .getBoundingClientRect()
      return {
        atReturn: document.activeElement.id,
        titleVisible: bounds.top >= 0 && bounds.bottom <= innerHeight,
        scrollY,
      }
    })
    // Assert: an old observation cannot replace the new article's visible title as the return destination.
    addCase(
      `opening a new ${scenario.name} while away restores its visible title instead of the previous recording control`,
      {
        whileAway: 'body',
        atReturn: 'article-title',
        titleVisible: true,
        // A wrapped toolbar may require scrolling to reveal the title; the short-title cases keep their exact top position.
        ...(scenario.bookTitle ? { scrollWhileAway: 0 } : { scrollY: 0 }),
      },
      {
        whileAway,
        atReturn: actual.atReturn,
        titleVisible: actual.titleVisible,
        ...(scenario.bookTitle
          ? { scrollWhileAway }
          : { scrollY: actual.scrollY }),
      },
    )
  }

  // Cycle 0046 row445: a pending old reading restore must not replace newer input during loading.
  await openPane(undefined)
  await page.evaluate(() => {
    window.heldRestoreFrames = []
    window.nativeAnimationFrame = window.requestAnimationFrame
    window.requestAnimationFrame = (callback) => {
      window.heldRestoreFrames.push(callback)
      return window.heldRestoreFrames.length
    }
  })
  const pendingRestore = {
    ...options.message,
    selection: {
      ...options.message.selection,
      location: { sectionIndex: 0, fraction: 0, focusId: 'article-title' },
    },
  }
  await page.evaluate(
    (data) => window.dispatchEvent(new MessageEvent('message', { data })),
    pendingRestore,
  )
  await page.locator('#connect').focus()
  await page.evaluate(
    (data) => window.dispatchEvent(new MessageEvent('message', { data })),
    { ...pendingRestore, loading: true },
  )
  const beforeOldRestore = await focusedId()
  await page.evaluate(() => {
    window.requestAnimationFrame = window.nativeAnimationFrame
    for (const callback of window.heldRestoreFrames.splice(0))
      callback(performance.now())
  })
  addCase(
    'a pending previous reading restore preserves newer control input while the host loads',
    { before: 'connect', after: 'connect' },
    { before: beforeOldRestore, after: await focusedId() },
  )

  // Issue 558. Arrange: the library keeps more books than the list holds, and the learner reads one of them.
  /** Reads what Chrome's accessibility tree holds as the description of the Book list, which a screen reader speaks with it. */
  const spokenWithBookList = async () => {
    const accessibility = await page.context().newCDPSession(page)
    const { root } = await accessibility.send('DOM.getDocument')
    const { nodeId } = await accessibility.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '#books',
    })
    const { nodes } = await accessibility.send(
      'Accessibility.getPartialAXTree',
      { nodeId, fetchRelatives: false },
    )
    await accessibility.detach()
    return nodes[0]?.description?.value ?? ''
  }
  const olderBooks = async () => ({
    ...(await page.evaluate(() => {
      const note = document.getElementById('older'),
        list = document.getElementById('books')
      return {
        note: note.checkVisibility() ? note.innerText : '',
        chosen: list.selectedOptions[0]?.textContent,
        revision: document.getElementById('versions').value,
      }
    })),
    spoken: await spokenWithBookList(),
  })
  await openPane(undefined)
  // Act
  await publish(options.message)
  const withEveryBook = await olderBooks()
  await publish({ ...options.message, unlistedBooks: 7 })
  const withOlderBooks = await olderBooks()
  await page.screenshot({ path: `${options.output}/older-books.png` })
  await publish({ ...options.message, unlistedBooks: 1 })
  const withOneOlderBook = await olderBooks()
  await publish(options.message)
  const withEveryBookAgain = await olderBooks()
  // Assert
  const olderRoute =
    'Every book is kept. To open an older one, press Open article in a browser replay that used it, or ask your agent for it.'
  addCase(
    'the book list says how many older books it leaves out and how one opens, to a screen reader too, and nothing while it holds every book',
    [
      { note: '', chosen: 'Checkout', revision: '1', spoken: '' },
      {
        note: `The Book list leaves out 7 older books. ${olderRoute}`,
        chosen: 'Checkout',
        revision: '1',
        spoken: `The Book list leaves out 7 older books. ${olderRoute}`,
      },
      {
        note: `The Book list leaves out 1 older book. ${olderRoute}`,
        chosen: 'Checkout',
        revision: '1',
        spoken: `The Book list leaves out 1 older book. ${olderRoute}`,
      },
      { note: '', chosen: 'Checkout', revision: '1', spoken: '' },
    ],
    [withEveryBook, withOlderBooks, withOneOlderBook, withEveryBookAgain],
  )

  // Cycle 0046 row 332. Arrange: the keyboard stands on View recording.
  await openPane(undefined)
  await publish(options.message)
  // Act: the learner goes to the editor, which takes the focus from the control, and returns.
  await leavePane('evidence-0-recording')
  const focusWhileAway = await focusedId()
  await returnToPane()
  // Assert
  addCase(
    'the control the learner left the pane at has the focus again when the learner returns, and none is taken while the learner is away',
    { whileAway: 'body', atReturn: 'evidence-0-recording' },
    { whileAway: focusWhileAway, atReturn: await focusedId() },
  )

  // Cycle 0046 row 332. Arrange: the learner left the pane at View recording.
  await openPane(undefined)
  await publish(options.message)
  await page.evaluate(() => {
    window.controlLeft = document.getElementById('evidence-0-recording')
  })
  await leavePane('evidence-0-recording')
  // Act: the observations are rendered again under the same revision (the linked study's time changed), and the learner returns.
  await publish({
    ...options.message,
    book: {
      ...options.message.book,
      links: [{ ...options.message.book.links[0], elapsedMs: 76000 }],
    },
  })
  const focusWhileListChanges = await focusedId()
  await returnToPane()
  // Assert: the part puts the focus on the same control of its new list.
  addCase(
    'when the observations are rendered again while the learner is away, the same control of the new list has the focus at the return, and none is taken before',
    {
      whileAway: 'body',
      atReturn: 'evidence-0-recording',
      isLeftControlStillShown: false,
      isFocusOnNewControl: true,
    },
    {
      whileAway: focusWhileListChanges,
      atReturn: await focusedId(),
      ...(await page.evaluate(() => ({
        isLeftControlStillShown: window.controlLeft.isConnected,
        isFocusOnNewControl:
          document.activeElement !== window.controlLeft &&
          document.activeElement.isConnected,
      }))),
    },
  )

  // Cycle 0046 row 332: the return is itself a pointer press, in each of the two orders in which the window's focus event and the press can reach the page.
  const focusAfterPress = { onAnotherControl: {}, onTheBackground: {} }
  for (const order of ['focus-first', 'press-first']) {
    // Arrange: the learner left the pane at View recording.
    await openPane(undefined)
    await publish(options.message)
    await leavePane('evidence-0-recording')
    // Act: the learner returns with a press on View observation.
    await returnToPaneByPressAt(
      await middleOf('#evidence-0-observation'),
      order,
    )
    focusAfterPress.onAnotherControl[order] = await focusedId()
    // Arrange again, and Act: the learner returns with a press on the pane's background.
    await openPane(undefined)
    await publish(options.message)
    await leavePane('evidence-0-recording')
    await returnToPaneByPressAt(await backgroundPoint(), order)
    focusAfterPress.onTheBackground[order] = await focusedId()
  }
  // Assert
  addCase(
    'a return by a press on another control leaves the focus on that control, and a return by a press on the pane’s background gives the control the learner left the focus back, in both orders of the focus event and the press',
    {
      onAnotherControl: {
        'focus-first': 'evidence-0-observation',
        'press-first': 'evidence-0-observation',
      },
      onTheBackground: {
        'focus-first': 'evidence-0-recording',
        'press-first': 'evidence-0-recording',
      },
    },
    focusAfterPress,
  )

  // Cycle 0046 row 332. Arrange: an open article whose title has the focus.
  await openPane(undefined)
  await publish(options.message)
  const sentBeforeLeaving = await page.evaluate(() => window.sent.length)
  // Act: the learner reaches View recording and leaves at once, before the pane has saved its reading place; the pane saves it while the learner is away.
  await leavePane('evidence-0-recording')
  await page.waitForFunction(
    (start) =>
      window.sent.slice(start).some((message) => message.type === 'location'),
    sentBeforeLeaving,
  )
  // Assert: the saved place, which a later Return and a reopened pane restore, names the control the learner left and not the one before it.
  addCase(
    'the reading place the pane saves while the learner is away names the control the learner left the pane at',
    { focusId: 'evidence-0-recording' },
    await page.evaluate(() => ({
      focusId: window.sent.findLast((message) => message.type === 'location')
        .selection.location.focusId,
    })),
  )

  // Cycle 0046 D1. Arrange: an open article that has had no error yet.
  await openPane(undefined)
  await publish(options.message)
  /** Reads the pane's error status region: its role, its text and whether it is rendered. `checkVisibility` is false when the region or an ancestor is `display:none`; a region that is rendered exists for assistive technology before its first text. */
  const errorRegion = () =>
    page.evaluate(() => {
      const region = document.getElementById('errors')
      return {
        role: `${region.getAttribute('role')}/${region.getAttribute('aria-live')}`,
        text: region.textContent,
        isRendered: region.checkVisibility(),
      }
    })
  const beforeTheError = await errorRegion()
  // Act: the host reports an error with the article on screen.
  await publish({
    ...options.message,
    error: 'Learning storage unavailable: disk full',
  })
  // Assert: the error changes a region that was in the page, rendered and empty, before it, so a screen reader announces it.
  addCase(
    'the error status region of the Repository Wiki pane is in the page, rendered and empty, before its first error, and that error is written into it',
    {
      beforeTheError: { role: 'status/polite', text: '', isRendered: true },
      afterTheError: {
        role: 'status/polite',
        text: 'Learning storage unavailable: disk full',
        isRendered: true,
      },
    },
    { beforeTheError, afterTheError: await errorRegion() },
  )

  // CR5-6. Arrange: an open article whose document said it was ready at load.
  await openPane(undefined)
  await publish(options.message)
  const sentBeforeTheRequest = await page.evaluate(() => window.sent.length)
  // Act: the reader asks again for a ready that reached it while the pane still counted as hidden.
  await publish({ type: 'announce-ready' })
  // Assert: the document answers with one ready; a reading place it saves meanwhile is no answer and is left out.
  addCase(
    'the Repository Wiki pane answers the reader’s request for its ready with one ready',
    [{ type: 'ready' }],
    await page.evaluate(
      (start) =>
        window.sent.slice(start).filter((message) => message.type === 'ready'),
      sentBeforeTheRequest,
    ),
  )
}

const report = {
  mode,
  htmlSha256: createHash('sha256').update(html).digest('hex'),
  qualification:
    'Real compiled renderer and Chromium; controlled host/cached-state inputs, separate from native installed validation.',
  cases: [],
}
// The check and its fixtures reach `run-code` as one function in a file it loads itself (`--filename`), as in the other Reader DOM checks: a flow handed over as one command argument stops starting once it outgrows the size the system allows for one argument (E2BIG).
const flowPath = `${output}/flow.js`
const failures = []
let recording = false
try {
  await writeFile(flowPath, readerDomFlowText(check, { html, message, output }))
  await command(['open', 'about:blank'], 'open')
  await command(['video-start', `${output}/flow.webm`], 'video-start')
  recording = true
  const result = await command(['run-code', `--filename=${flowPath}`], 'flow')
  Object.assign(
    report,
    JSON.parse(result.split('### Result\n')[1].split('\n###')[0]),
  )
  assert.deepEqual(report.errors, [])
  assert.equal(
    report.cases.every((entry) => entry.passed),
    mode !== 'red',
    JSON.stringify(report.cases),
  )
} catch (error) {
  failures.push(error)
} finally {
  // Attempt every cleanup step and retain earlier verification/transport failures if a later step also fails.
  try {
    if (recording) await command(['video-stop'], 'video-stop')
  } catch (error) {
    failures.push(error)
  }
  try {
    await writeFile(
      `${output}/result.json`,
      `${JSON.stringify(report, null, 2)}\n`,
    )
  } catch (error) {
    failures.push(error)
  }
  try {
    await command(['close'], 'close')
  } catch (error) {
    failures.push(error)
  }
}
if (failures.length)
  throw new AggregateError(
    failures,
    'Repository renderer QA failed; see command logs.',
    { cause: failures[0] },
  )
console.log(
  JSON.stringify(
    report.cases.map((entry) => ({ name: entry.name, passed: entry.passed })),
  ),
)
