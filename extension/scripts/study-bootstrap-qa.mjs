import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'

import { AWAITED_REPLAY_SENTENCES } from '../dist/constants.js'
import { projectReplayFigures } from '../dist/replayFigures/projectReplayFigures.js'
import { viewportHtml } from '../dist/runtimeSupport/utils/viewportHtml.js'
import { projectStudy } from '../dist/studyModel.js'
import { createConfiguredStudy } from '../dist/tests/utils/createConfiguredStudy.js'
import { EDITOR_THEMES, wearTheme } from '../dist/tests/utils/editorThemes.js'
import { readPageContrast } from '../dist/tests/utils/readPageContrast.js'
import { studyHtml } from '../dist/ui/studyHtml.js'
import { withSummaryPart } from '../dist/ui/summaryPart.js'
import { capturedAppHtml } from '../dist/utils/capturedAppHtml.js'
import { decodeLearnerProgress } from '../dist/utils/decodeLearnerProgress.js'
import { selectStudy } from '../dist/utils/selectStudy.js'

import { readerDomCommandOptions } from './utils/readerDomCommandOptions.mjs'
import { readerDomFlowText } from './utils/readerDomFlowText.mjs'
import { readerDomSessionName } from './utils/readerDomSessionName.mjs'

const [
  mode = 'verify',
  outputPath = 'artifacts/cycle-0018/bootstrap-renderer',
] = process.argv.slice(2)
assert.ok(['red', 'verify'].includes(mode))
const output = resolve(outputPath),
  session = readerDomSessionName('bootstrap', mode, output)
await mkdir(output, { recursive: true })
const study = createConfiguredStudy(),
  baseline = {
    text: '',
    hash: '0'.repeat(64),
    line: 1,
    path: '/fixture/unused.mts',
  }
const message = {
  type: 'study',
  revision: 1,
  model: projectStudy({
    study,
    selection: { ...selectStudy(study), tab: 'live' },
    progress: decodeLearnerProgress(
      { version: 4, workspaceKey: study.workspaceKey, decisions: [] },
      study.workspaceKey,
    ),
    baselines: { server: baseline, browser: baseline },
    citationSources: study.descriptor.sources.map((source) => ({
      ...source,
      currentHash: source.hash,
      status: 'current',
    })),
  }),
  busy: false,
  saving: false,
  loading: false,
  errors: [],
  canClick: false,
  canRun: false,
  profiles: [],
  moments: [],
  studies: [],
}

/** What the panes get while a replay of the learner's chat waits for their press. */
const awaited = {
  studyId: `${'1'.repeat(8)}-1111-4111-8111-${'1'.repeat(12)}_${'2'.repeat(8)}-2222-4222-8222-${'2'.repeat(12)}`,
  isLoading: true,
  sentence: AWAITED_REPLAY_SENTENCES.loading,
}

/** What the host sends while no study is open: the reader's own selection, with no article behind it. */
const noStudyMessage = {
  ...message,
  model: projectStudy({
    selection: {
      profile: 'repository-browser',
      itemId: 'repository/workspace/overview',
      follow: true,
      tab: 'overview',
    },
    baselines: { server: baseline, browser: baseline },
  }),
}

/** Records each owned CLI operation for delayed-snapshot renderer verification; {@link readerDomCommandOptions} gives the call labelled `flow` the flow's own limit. @example await command(['open', 'about:blank'], 'open') */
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

/** Exercises initial paint and replacement without host state, then releases an actual typed product model. It adds its cases and the page's errors to the lists of `collected`, which {@link runFlowKeepingCases} answers also when a step throws. @example await check(page, options, { cases: [], errors: [] }) */
async function check(page, options, collected) {
  /** Derives a Study message's revision from the first message's by its distance in the flow, so no case carries a bare revision number of its own. @example revisionAt(1) // the second message's revision */
  const revisionAt = (step) => options.message.revision + step
  /** Waits until the pane reports that it rendered the Study message of this revision. The number enters the page as an argument, because a callback evaluated in the page cannot call {@link revisionAt}. @example await waitUntilRendered(revisionAt(2)) */
  const waitUntilRendered = (revision) =>
    page.waitForFunction(
      (awaitedRevision) =>
        window.sent.some(
          (message) =>
            message.type === 'rendered' && message.revision === awaitedRevision,
        ),
      revision,
    )
  /** Builds the presentation an open Study workspace reports, so the cases that publish one state its control revision once, here. @example openPresentation({ layoutConfirmed: false }) // an open workspace whose layout is not confirmed */
  const openPresentation = (overrides) => ({
    presentationId: '11111111-1111-4111-8111-111111111111',
    presentationControlRevision: 1,
    mode: 'study-workspace',
    state: 'open',
    layoutConfirmed: true,
    preference: { status: 'default' },
    panes: {},
    ...overrides,
  })
  const { errors } = collected
  page.on('pageerror', (error) => errors.push(String(error)))
  page.setDefaultTimeout(5_000)
  const { cases } = collected,
    publish = (message) =>
      page.evaluate(
        (message) =>
          window.dispatchEvent(new MessageEvent('message', { data: message })),
        message,
      )
  /** Reads where the replay transport's controls stand in the viewport. */
  const transportTops = () =>
    page.evaluate(() =>
      ['playback-toggle', 'previous-moment', 'next-moment', 'playhead']
        .map((id) =>
          Math.round(document.getElementById(id).getBoundingClientRect().top),
        )
        .join(','),
    )
  /**
   * Presses the summary of a disclosure by keyboard and waits until the disclosure has changed its open state and told so with a toggle event, at which the pane acts on the opened or closed disclosure.
   * A toggle event alone is no sign of the press: the browser tells a change of the open state later, so a render before the press (the pane closes the disclosure for another study) can still owe one. The helper therefore reads the state before the press and waits for the other state together with an event that reports it; its own handler runs after the pane's.
   * The wait is bounded: a disclosure that does not toggle rejects after five seconds with a sentence that names it, which ends the flow as one failed case, instead of holding the flow until the limit of its one browser call.
   */
  const toggleByKeyboard = async (disclosureId, key = 'Enter') => {
    const toggleWaitMs = 5_000
    const wasOpen = await page.evaluate((id) => {
      const disclosure = document.getElementById(id)
      window.disclosureToggledTo = undefined
      disclosure.ontoggle = () => {
        window.disclosureToggledTo = disclosure.open
      }
      return disclosure.open
    }, disclosureId)
    await page.locator(`#${disclosureId} > summary`).focus()
    await page.keyboard.press(key)
    await page
      .waitForFunction(
        ({ id, wasOpen }) =>
          document.getElementById(id).open !== wasOpen &&
          window.disclosureToggledTo === !wasOpen,
        { id: disclosureId, wasOpen },
        { timeout: toggleWaitMs },
      )
      .catch((error) => {
        throw new Error(
          `The disclosure #${disclosureId} did not toggle within ${toggleWaitMs} ms of ${key} on its summary (${error.message})`,
        )
      })
  }
  /** Opens the disclosure at the end of a replay's summary, behind which everything stands that is not about that replay; it stays open until a fresh document. */
  const openMore = () =>
    page.evaluate(() => {
      document.getElementById('replay-more').open = true
    })
  /** Names the element that holds the keyboard focus: `body`, else its id, its action, or its tag with its text. */
  const focusName = () =>
    page.evaluate(() => {
      const focused = document.activeElement
      if (focused === document.body) return 'body'
      return (
        focused.id ||
        focused.dataset.action ||
        `${focused.tagName.toLowerCase()}: ${focused.textContent.trim()}`
      )
    })
  /**
   * Takes the focus from the pane the way the editor does when the learner goes to another part of it, as seen in VS Code 1.140.0 (row 326): the webview first takes the focus from the control (a focusout without a related target, after which the active element is the page body), then the window gets its blur event, and the document reports that it has no focus.
   * Until row 326 this helper left the active element in place, which no editor does: every case that holds the pane out of focus was untrue to the editor in that point.
   */
  const leavePane = () =>
    page.evaluate(() => {
      const focused = document.activeElement
      if (focused instanceof HTMLElement && focused !== document.body)
        focused.blur()
      document.hasFocus = () => false
      window.dispatchEvent(new Event('blur'))
    })
  /** Gives the pane the focus back the way the editor's Focus into Panel command does: the window's focus event, at which the active element is still the page body. */
  const returnToPane = () =>
    page.evaluate(() => {
      delete document.hasFocus
      window.dispatchEvent(new Event('focus'))
    })
  /** Finds a point of the pane's background: a place whose element, and everything around it, takes no focus when it is pressed. */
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
  /** The middle of one control of the pane, for a press on it. */
  const middleOf = async (selector) => {
    const box = await page.locator(selector).first().boundingBox()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  /** Reads one status region of the pane: its role, its text and whether it is rendered. `checkVisibility` is false when the region or an ancestor has the `hidden` attribute or `display:none`, and when a closed disclosure holds it; a region that is rendered exists for assistive technology before its first text. */
  const statusRegion = (id) =>
    page.evaluate((id) => {
      const region = document.getElementById(id)
      return {
        id,
        role: `${region.getAttribute('role')}/${region.getAttribute('aria-live')}`,
        text: region.textContent,
        isRendered: region.checkVisibility(),
      }
    }, id)
  /** What {@link statusRegion} reads for a region that is in the page, rendered and empty. */
  const emptyRegion = (id) => ({
    id,
    role: 'status/polite',
    text: '',
    isRendered: true,
  })
  /**
   * Says whether the pane is laid out and painted the same with one of its parts in place as with that part taken out by the `hidden` attribute: `moved` names the page (its scroll size) and every rendered element outside the part whose box differs, and `samePixels` compares a screenshot of the whole page. Nothing moves and the pixels are equal only for a part that shows nothing and takes no room. Two frames pass before each reading, so the pane's resize observers have answered, and each screenshot is repeated until the picture stands still.
   * Both readings are taken in one settled state (row 730). A full-page screenshot of a page taller than the viewport lays the page out again at the page's height while it is taken (CI's video of the failed run shows those frames), and the pane answers a resize (vh units, its resize handlers and observers) at a time the runner decides, so one reading could catch another layout than the other. The viewport is therefore made as tall as the page once, before the readings, and given back with the scroll position afterwards. The pointer rests where the flow's last press left it, and the browser updates the hover state of what moved under it only with its next pointer event (`button:hover` brightens a button), so a real move to the page's top-left corner sets that state before the readings.
   */
  const looksAsWithout = async (selector) => {
    /** Waits two frames, so the pane's resize observers and handlers have answered. */
    const twoFrames = () =>
      page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
    await page.mouse.move(0, 0)
    const viewport = page.viewportSize(),
      scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }))
    // A page whose height grows with the viewport (vh units) is measured again; five rounds are more than the pane's growth needs.
    for (let round = 0; round < 5; round++) {
      const height = await page.evaluate(
        () => document.documentElement.scrollHeight,
      )
      if (height <= page.viewportSize().height) break
      await page.setViewportSize({ width: viewport.width, height })
      await twoFrames()
    }
    const reading = async () => {
      await twoFrames()
      const boxes = await page.evaluate((selector) => {
        const part = document.querySelector(selector),
          root = document.documentElement
        return [
          ['page', `${root.scrollWidth} x ${root.scrollHeight}`],
          ...[...document.body.querySelectorAll('*')]
            // What a closed disclosure holds is not laid out and keeps the box of an earlier layout: only rendered elements are compared.
            .filter(
              (element) => !part.contains(element) && element.checkVisibility(),
            )
            .map((element) => {
              const box = element.getBoundingClientRect()
              return [
                element.id || `${element.tagName}.${element.className}`,
                [box.x, box.y, box.width, box.height].join(' '),
              ]
            }),
        ]
      }, selector)
      // What the browser still settles after a change (a hover that sets in, a scrollbar that fades) is not the part's doing: the picture is taken until two in a row are equal.
      let pixels = await page.screenshot({ fullPage: true })
      for (let attempt = 0; attempt < 10; attempt++) {
        const again = await page.screenshot({ fullPage: true })
        if (again.equals(pixels)) break
        pixels = again
      }
      return { boxes, pixels }
    }
    const setHidden = (isHidden) =>
      page.locator(selector).evaluate((part, isHidden) => {
        part.hidden = isHidden
      }, isHidden)
    // A text field that has the focus blinks its caret, which two screenshots catch differently; the page's content security policy keeps the browser tool from hiding it, so the check hides it on the focused element for the two readings.
    const setCaretColor = (color) =>
      page.evaluate((color) => {
        document.activeElement.style.caretColor = color
      }, color)
    await setCaretColor('transparent')
    const inPlace = await reading()
    await setHidden(true)
    const takenOut = await reading()
    await setHidden(false)
    await setCaretColor('')
    // The flow goes on in the viewport and at the scroll position it had.
    await page.setViewportSize(viewport)
    await page.evaluate(({ x, y }) => scrollTo(x, y), scroll)
    await twoFrames()
    return {
      moved: inPlace.boxes.flatMap(([name, box], index) =>
        box === takenOut.boxes[index]?.[1]
          ? []
          : [`${name}: ${box} / ${takenOut.boxes[index]?.[1]}`],
      ),
      samePixels: inPlace.pixels.equals(takenOut.pixels),
    }
  }
  const inspect = () =>
    page.evaluate(() => ({
      text: document.body.innerText,
      actionable: [
        ...document.querySelectorAll('button,input,select,summary'),
      ].filter(
        (control) =>
          control.getClientRects().length &&
          !control.closest('[inert]') &&
          !control.disabled,
      ).length,
      writes: (window.sent ?? []).filter((message) =>
        ['action', 'understanding', 'profile', 'history'].includes(
          message.type,
        ),
      ).length,
    }))
  for (const kind of ['context', 'moments']) {
    // Arrange: first paint must be safe even before the inline renderer starts.
    await page.goto(options.url)
    await page.setContent(
      options.html[kind].replace(/<script nonce="[^"]+">[\s\S]*<\/script>/, ''),
    )
    const firstPaint = await inspect()
    await page.waitForTimeout(350)
    cases.push({
      name: `${kind} first paint exposes only neutral loading guidance`,
      actual: firstPaint,
      passed:
        firstPaint.text.trim() === 'Loading study…' &&
        firstPaint.actionable === 0,
    })
    for (const phase of ['initial', 'replacement']) {
      // Act: a real fresh document reports ready while the simulated host deliberately withholds state.
      await page.goto(options.url)
      await page.evaluate(() => {
        window.sent = []
        window.acquireVsCodeApi = () => ({
          getState: () => undefined,
          setState() {},
          postMessage: (message) => window.sent.push(message),
        })
      })
      await page.setContent(options.html[kind])
      await page.waitForFunction(() =>
        window.sent.some((message) => message.type === 'ready'),
      )
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(500)
      const waiting = await inspect()
      await page.screenshot({
        path: `${options.output}/${kind}-${phase}-waiting.png`,
      })
      cases.push({
        name: `${kind} ${phase} awaits host state without actions or fabricated content`,
        actual: waiting,
        passed:
          waiting.text.trim() === 'Loading study…' &&
          waiting.actionable === 0 &&
          waiting.writes === 0,
      })
      await publish(options.message)
      await page.waitForFunction(() =>
        window.sent.some((message) => message.type === 'rendered'),
      )
      const loaded = await inspect(),
        title = await page.locator('#title').textContent()
      await page.screenshot({
        path: `${options.output}/${kind}-${phase}-loaded.png`,
      })
      await page.waitForTimeout(350)
      // Assert: normal content appears after a complete render; viewing never marks understanding.
      cases.push({
        name: `${kind} ${phase} renders the actual article and safe stopped controls`,
        actual: { ...loaded, title },
        passed:
          title === 'Theme' &&
          !loaded.text.includes('Loading study…') &&
          (await page.locator('[data-action="continue"]').isDisabled()) &&
          loaded.writes === 0,
      })
      if (kind === 'context') {
        await page
          .getByRole('button', { name: 'Open current file', exact: true })
          .click()
        const action = await page.evaluate(() =>
          window.sent.findLast((message) => message.type === 'action'),
        )
        cases.push({
          name: `${phase} enables an explicit source action with the loaded revision`,
          actual: action,
          passed:
            action?.action === 'current-file' &&
            action.revision === revisionAt(0),
        })
        if (phase === 'initial') {
          // Arrange: reproduce a narrow Study column when a followed runtime pause arrives.
          await page.setViewportSize({ width: 260, height: 750 })
          const observed = {
            ...options.message,
            revision: revisionAt(1),
            liveState: 'paused',
            liveTitle: 'Repository operation',
            model: {
              ...options.message.model,
              matching: true,
              selection: {
                ...options.message.model.selection,
                tab: 'live',
                follow: true,
              },
              observation: {
                id: 'pause-1',
                capturedAt: '2026-09-26T05:07:15.000Z',
                values: { pending: true },
                interpretations: [
                  { text: 'The actual form submission is pending.' },
                ],
              },
            },
          }
          // Act: a host loading update precedes the complete pause, as it does during a native run.
          await publish({ ...observed, loading: true })
          await waitUntilRendered(revisionAt(1))
          await publish({ ...observed, revision: revisionAt(2) })
          await waitUntilRendered(revisionAt(2))
          const revealed = await page.evaluate(() => ({
            scrollY: window.scrollY,
            interpretationTop: document
              .querySelector('#live-content h2')
              .getBoundingClientRect().top,
            interpretationBottom: document
              .querySelector('#interpretations')
              .getBoundingClientRect().bottom,
            duplicateValueTable: Boolean(
              document.querySelector('#values, #captured-values-heading'),
            ),
            retiredModeSelector: Boolean(
              document.querySelector('#presentation-mode'),
            ),
            viewportHeight: window.innerHeight,
          }))
          await page.screenshot({
            path: `${options.output}/narrow-followed-pause.png`,
          })
          // Assert: interpretation is visible and native value inspection is not duplicated without moving the app or source panes.
          cases.push({
            name: 'followed pause reveals interpretation without duplicate values or retired modes',
            actual: revealed,
            passed:
              revealed.scrollY > 0 &&
              revealed.interpretationTop >= 0 &&
              revealed.interpretationBottom <= revealed.viewportHeight &&
              !revealed.duplicateValueTable &&
              !revealed.retiredModeSelector,
          })
          await page.evaluate(() => window.scrollTo(0, 0))
          await publish({ ...observed, revision: revisionAt(3) })
          await waitUntilRendered(revisionAt(3))
          cases.push({
            name: 'refresh of the same pause preserves the learner reading position',
            passed: await page.evaluate(() => window.scrollY === 0),
          })
          const longExplanation = {
            ...observed,
            revision: revisionAt(4),
            model: {
              ...observed.model,
              observation: {
                ...observed.model.observation,
                id: 'pause-2',
                interpretations: [
                  {
                    text: 'The operation result is recorded before completion. '.repeat(
                      12,
                    ),
                  },
                ],
              },
            },
          }
          // A new long explanation must remain keyboard-readable while preserving native debugger ownership of values.
          await publish(longExplanation)
          await waitUntilRendered(revisionAt(4))
          const longReading = await page.evaluate(() => ({
            interpretationTop: document
              .querySelector('#live-content h2')
              .getBoundingClientRect().top,
            interpretationHeight:
              document.querySelector('#interpretations').clientHeight,
            interpretationScrollHeight:
              document.querySelector('#interpretations').scrollHeight,
            duplicateValueTable: Boolean(document.querySelector('#values')),
            viewportHeight: window.innerHeight,
          }))
          await page.screenshot({
            path: `${options.output}/narrow-long-explanation.png`,
          })
          cases.push({
            name: 'Live keeps a long keyboard-readable explanation without a duplicate value surface',
            actual: longReading,
            passed:
              longReading.interpretationTop >= 0 &&
              longReading.interpretationScrollHeight >
                longReading.interpretationHeight &&
              !longReading.duplicateValueTable &&
              (await page
                .locator('#interpretations')
                .getAttribute('tabindex')) === '0',
          })
        }
      }
    }
    // Arrange: a loaded study with no run and no recording, so the pane shows neither its live strip nor its replay transport (row 74).
    const paneName = kind === 'context' ? 'Study pane' : 'bottom panel'
    await page.setViewportSize({ width: 420, height: 720 })
    await publish(options.message)
    /** Reads what the live strip shows: its status, its height and whether its Stop button is rendered. */
    const liveStrip = () =>
      page.evaluate(() => ({
        status: document.getElementById('runtime').textContent,
        height: Math.round(
          document.querySelector('.live-strip').getBoundingClientRect().height,
        ),
        stopShown: document
          .querySelector('[data-action="stop"]')
          .checkVisibility(),
      }))
    // Act: the strip's status is read before a run, when a run reports its first state, and after that run stopped.
    const stripBeforeRun = {
      region: await statusRegion('runtime'),
      strip: await liveStrip(),
      looks: await looksAsWithout('.live-strip'),
    }
    await publish({
      ...options.message,
      liveState: 'running',
      liveTitle: 'Repository operation',
    })
    const stripDuringRun = {
      region: await statusRegion('runtime'),
      strip: await liveStrip(),
    }
    await publish({
      ...options.message,
      liveState: 'stopped',
      liveTitle: 'Repository operation',
    })
    const stripAfterRun = {
      region: await statusRegion('runtime'),
      strip: await liveStrip(),
      looks: await looksAsWithout('.live-strip'),
    }
    // Assert
    cases.push({
      name: `in the ${paneName} the live strip’s status is in the page, rendered and empty, before a run starts, and the pane looks as it does without the strip; the run’s first state is the status’s first text, and a stopped run empties it again`,
      actual: { stripBeforeRun, stripDuringRun, stripAfterRun },
      passed:
        JSON.stringify(stripBeforeRun) ===
          JSON.stringify({
            region: emptyRegion('runtime'),
            strip: { status: '', height: 0, stopShown: false },
            looks: { moved: [], samePixels: true },
          }) &&
        JSON.stringify(stripDuringRun.region) ===
          JSON.stringify({
            ...emptyRegion('runtime'),
            text: 'Repository operation — running',
          }) &&
        stripDuringRun.strip.height > 0 &&
        stripDuringRun.strip.stopShown &&
        JSON.stringify(stripAfterRun) === JSON.stringify(stripBeforeRun),
    })

    // Arrange: the same study without a recording; the transport's three status regions have had no text yet (row 74).
    const transportRegionIds = [
      'recording-status',
      'application-covered-remedy',
      'playback-hint',
    ]
    /** Reads the transport as this pane holds it: its three status regions, the name that makes its section a landmark, its height, and whether the pane looks as it does without it. */
    const transportHeld = async () => ({
      regions: [
        await statusRegion(transportRegionIds[0]),
        await statusRegion(transportRegionIds[1]),
        await statusRegion(transportRegionIds[2]),
      ],
      landmarkName: await page
        .locator('#recording-transport')
        .getAttribute('aria-label'),
      height: await page
        .locator('#recording-transport')
        .evaluate((transport) =>
          Math.round(transport.getBoundingClientRect().height),
        ),
      looks: await looksAsWithout('#recording-transport'),
    })
    const transportBeforeRecording = await transportHeld()
    // Act: a recording opens whose moment another tab covers and whose native values are not loaded, which gives each region its first text; then the recording is left.
    await publish({
      ...options.message,
      contentTab: 'recording',
      replayMoment: 'Recorded state · stop 1 of 2',
      recording: {
        revision: revisionAt(1),
        mode: 'paused',
        readiness: 'ready',
        cleared: false,
        presentedMs: 2000,
        range: { startMs: 0, endMs: 5000, endKnown: true },
        recordingStatus: 'finalized',
        nativeValuesUninspected: true,
        applicationCovered: true,
      },
    })
    const transportWithRecording = {
      regions: [
        await statusRegion(transportRegionIds[0]),
        await statusRegion(transportRegionIds[1]),
        await statusRegion(transportRegionIds[2]),
      ],
      landmarkName: await page
        .locator('#recording-transport')
        .getAttribute('aria-label'),
      playShown: await page.locator('#playback-toggle').isVisible(),
    }
    await publish(options.message)
    const transportAfterRecording = await transportHeld()
    // Assert: one case a region, each with the transport it stands in.
    const firstTexts = [
      'Recorded state · stop 1 of 2 · Recorded application is covered by another tab',
      'Bring the Recorded application tab to the front to show this moment again.',
      'Recorded values for this moment are not loaded yet. Show Variables opens Run and Debug and expands them; if the first scope stays closed, expand it. If Call Stack lists several sessions, select “Codebook · Recorded learning” first.',
    ]
    /** Says whether a reading of {@link transportHeld} shows one region empty in a transport that is left out: no name, no height, nothing moved and no pixel changed by taking the transport out. */
    const transportLeftOut = (held, index) =>
      JSON.stringify([
        held.regions[index],
        held.landmarkName,
        held.height,
        held.looks,
      ]) ===
      JSON.stringify([
        emptyRegion(transportRegionIds[index]),
        null,
        0,
        { moved: [], samePixels: true },
      ])
    for (const [index, regionId] of transportRegionIds.entries())
      cases.push({
        name: `in the ${paneName} the transport’s status region #${regionId} is in the page, rendered and empty, before a recording opens, in a transport that shows nothing, takes no room and is no landmark; the recording gives the region its first text, and leaving the recording empties it again`,
        actual: {
          beforeRecording: transportBeforeRecording,
          withRecording: transportWithRecording,
          afterRecording: transportAfterRecording,
        },
        passed:
          transportLeftOut(transportBeforeRecording, index) &&
          JSON.stringify(transportWithRecording.regions[index]) ===
            JSON.stringify({
              ...emptyRegion(regionId),
              text: firstTexts[index],
            }) &&
          transportWithRecording.landmarkName === 'Recorded playback' &&
          transportWithRecording.playShown &&
          transportLeftOut(transportAfterRecording, index),
      })
    if (kind === 'context') {
      await publish({
        ...options.message,
        model: { ...options.message.model, progressByItem: [] },
      })
      cases.push({
        name: 'an absent selection never invents a checkout topic',
        passed:
          (await page.locator('#title').textContent()) === 'Codebook study',
      })
      // Arrange: a normal editor side pane receives recorded history, not an executable target.
      await page.setViewportSize({ width: 600, height: 800 })
      const replay = {
        ...options.message,
        revision: revisionAt(5),
        contentTab: 'recording',
        moments: [4000, 1000, 9000].map((elapsedMs, index) => ({
          id: `recorded-${index}`,
          itemId: options.message.model.selection.itemId,
          title: 'Recorded stop',
          elapsedMs,
          at: '2026-09-27T00:00:00.000Z',
        })),
        replayMoment: 'Not recorded at this moment',
        recording: {
          revision: revisionAt(6),
          mode: 'paused',
          readiness: 'ready',
          presentedMs: 2000,
          range: { startMs: 0, endMs: 8000, endKnown: true },
          recordingStatus: 'finalized',
          historyTimeline: {
            status: 'mapped',
            gaps: [
              { startMs: 0, endMs: 1000 },
              { startMs: 2000, endMs: 4000 },
              { startMs: 5000, endMs: 8000 },
            ],
            recordedPoints: [1000, 4000],
          },
        },
      }
      await publish(replay)
      await page.evaluate(() => window.scrollTo(0, 0))
      cases.push({
        name: 'saved replay marks missing native-history spans and exact stops on the shared timeline',
        passed:
          (await page.locator('#history-coverage .history-gap').count()) ===
            3 &&
          (await page.locator('#history-coverage .history-stop').count()) ===
            2 &&
          (await page
            .locator('#history-coverage')
            .getAttribute('aria-label')) ===
            '3 unrecorded intervals: 0.00 s–1.00 s, 2.00 s–4.00 s, 5.00 s–8.00 s; 2 recorded stops: 1.00 s, 4.00 s' &&
          (await page.locator('#history-coverage-label').textContent()) ===
            'Unrecorded interval' &&
          (await page
            .locator('#history-coverage-label')
            .getAttribute('data-tooltip')) ===
            'Source and debugger are not recorded in the striped part. Ticks mark recorded stops.' &&
          (await page.locator('#recording-status').textContent()) ===
            'Not recorded at this moment',
      })
      await page.screenshot({ path: `${options.output}/history-coverage.png` })
      // Golden DOM (PR-B2, AC14): the browser transport's time slider with its gap and stop marks renders the markup it rendered before its drawing was shared with test replays.
      // Since Cycle 0070 (DES-6) the track also holds the operation row directly above the playhead, so its marks share the slider's width; this replay has no operations, so the row stays hidden and empty.
      const mappedTransportMarkup = await page.evaluate(
        () =>
          document.querySelector('#recording-transport .timeline-track')
            .outerHTML,
      )
      await publish({
        ...replay,
        recording: {
          ...replay.recording,
          historyTimeline: { status: 'unknown' },
        },
      })
      const unknownTransportMarkup = await page.evaluate(
        () =>
          document.querySelector('#recording-transport .timeline-track')
            .outerHTML,
      )
      // Value: protects=the browser transport's slider keeps the markup it had before its drawing was shared with test replays (AC14): the gap and stop marks, mapped and unknown, in the same elements and attributes, and a replay without operations draws no operation row (DES-6: the row is in the track, hidden and empty); fails_when=the shared drawing changes the browser slider's DOM, so a recording's transport reads or looks different, or a replay without operations shows an operation row or marks; why_new=PR-B2 shared the coverage drawing and pinned the old markup as a text fixture; Cycle 0070 added the operation row to the track and the fixture with it; seam=none; no_claim=how the slider looks (native pixels), the row of a replay with operations
      // Computed percentages (left and width of the marks) are compared to a tenth of a percent, so a harmless rounding change of the drawing does not break the fixture (F202).
      const tenthsOfPercent = (markup) =>
        markup.replace(
          /(\d+(?:\.\d+)?)%/g,
          (_, percent) => `${Math.round(Number(percent) * 10) / 10}%`,
        )
      cases.push({
        name: 'the browser transport’s slider with its gap and stop marks, mapped and unknown, renders the same markup as before its drawing was shared with test replays, with the operation row hidden and empty for a replay without operations',
        actual: `${mappedTransportMarkup}\n---\n${unknownTransportMarkup}`,
        passed:
          tenthsOfPercent(
            `${mappedTransportMarkup}\n---\n${unknownTransportMarkup}`,
          ) === tenthsOfPercent(options.goldenHistoryTransport),
      })
      cases.push({
        name: 'an old replay without sealed history avoids invented coverage marks',
        passed:
          (await page.locator('#history-coverage').isHidden()) &&
          (await page.locator('#history-coverage-label').textContent()) ===
            'Unrecorded intervals not known',
      })
      await publish({ ...replay, playbackPanelVisible: true })
      cases.push({
        name: 'visible bottom panel removes duplicate summary transport',
        passed: !(await page.locator('#recording-transport').isVisible()),
      })
      // While the bottom panel shows the transport, the Learning summary keeps its own in the page with nothing in it, also at a moment that has a text for each of its three status regions: another tab covers the application and the native values are not loaded (row 74).
      await publish({
        ...replay,
        playbackPanelVisible: true,
        recording: {
          ...replay.recording,
          nativeValuesUninspected: true,
          applicationCovered: true,
        },
      })
      const transportWhilePanelOwnsIt = await transportHeld()
      await publish({ ...replay, playbackPanelVisible: false })
      cases.push({
        name: 'closing bottom panel restores summary playback controls',
        passed: await page.locator('#recording-transport').isVisible(),
      })
      const transportAfterPanelClosed = {
        status: await statusRegion('recording-status'),
        landmarkName: await page
          .locator('#recording-transport')
          .getAttribute('aria-label'),
      }
      cases.push({
        name: 'while the bottom panel shows the transport, the status regions of the Learning summary’s own transport stay in the page, rendered and empty, and say nothing a second time; the summary looks as it does without that transport, which is no landmark; closing the panel writes the status into the region that was there',
        actual: { transportWhilePanelOwnsIt, transportAfterPanelClosed },
        passed:
          transportRegionIds.every((regionId, index) =>
            transportLeftOut(transportWhilePanelOwnsIt, index),
          ) &&
          JSON.stringify(transportAfterPanelClosed) ===
            JSON.stringify({
              status: {
                ...emptyRegion('recording-status'),
                text: 'Not recorded at this moment',
              },
              landmarkName: 'Recorded playback',
            }),
      })

      const help = page
        .getByRole('button', { name: 'Keyboard shortcuts', exact: true })
        .first()
      const beforeHelp = await page.evaluate(() => window.sent.length)
      await help.hover()
      cases.push({
        name: 'shortcut tooltip exposes its binding on pointer hover',
        passed: await page.getByRole('tooltip').isVisible(),
      })
      await help.focus()
      cases.push({
        name: 'shortcut tooltip is visible on keyboard focus and names the question-mark binding',
        passed:
          (await page.getByRole('tooltip').isVisible()) &&
          (await page.getByRole('tooltip').textContent()).includes(
            'Keyboard shortcuts ?',
          ),
      })
      await help.press('?')
      const shortcutSearch = page.getByRole('searchbox', {
        name: 'Search shortcuts',
      })
      cases.push({
        name: 'question mark opens one searchable dialog and focuses its search',
        passed:
          (await page
            .getByRole('dialog', { name: 'Keyboard shortcuts' })
            .isVisible()) &&
          (await shortcutSearch.evaluate(
            (element) => document.activeElement === element,
          )),
      })
      await page
        .getByRole('button', { name: 'Close keyboard shortcuts', exact: true })
        .press('?')
      cases.push({
        name: 'repeated question mark preserves one dialog and its original return target',
        passed: (await page.getByRole('dialog').count()) === 1,
      })
      await shortcutSearch.focus()
      await shortcutSearch.press('?')
      cases.push({
        name: 'question mark remains editable inside shortcut search without duplicating dialogs',
        passed:
          (await shortcutSearch.inputValue()) === '?' &&
          (await page.getByRole('dialog').count()) === 1,
      })
      await shortcutSearch.fill('no-such-shortcut')
      cases.push({
        name: 'unmatched shortcut search explains the empty result and offers clear',
        passed:
          (await page
            .getByText('No shortcuts match.', { exact: true })
            .isVisible()) &&
          (await page
            .getByRole('button', { name: 'Clear search', exact: true })
            .isVisible()),
      })
      await shortcutSearch.press('Escape')
      cases.push({
        name: 'one Escape closes shortcut help even while search contains text',
        passed:
          !(await page.getByRole('dialog').isVisible()) &&
          (await help.evaluate(
            (element) => document.activeElement === element,
          )),
      })
      await help.click()
      await shortcutSearch.fill('no-such-shortcut')
      await page
        .getByRole('button', { name: 'Clear search', exact: true })
        .click()
      await page.screenshot({
        path: `${options.output}/keyboard-shortcuts.png`,
      })
      await shortcutSearch.press('Escape')
      cases.push({
        name: 'Escape returns focus without changing playback or learner state',
        passed:
          !(await page.getByRole('dialog').isVisible()) &&
          (await help.evaluate(
            (element) => document.activeElement === element,
          )) &&
          (await page.evaluate(() => window.sent.length)) === beforeHelp,
      })
      await help.evaluate((element) => {
        element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: '?',
            isComposing: true,
            bubbles: true,
          }),
        )
        element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: '?',
            ctrlKey: true,
            bubbles: true,
          }),
        )
      })
      cases.push({
        name: 'IME and modified question-mark events never open shortcut help',
        passed: !(await page.getByRole('dialog').isVisible()),
      })
      await page.locator('#playhead').evaluate((element) => {
        element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            ctrlKey: true,
            bubbles: true,
          }),
        )
        element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Home',
            isComposing: true,
            bubbles: true,
          }),
        )
      })
      cases.push({
        name: 'modified and composing timeline keys do not seek the recording',
        passed: (await page.evaluate(() => window.sent.length)) === beforeHelp,
      })
      await help.click()
      await page
        .getByRole('button', { name: 'Close keyboard shortcuts', exact: true })
        .click()
      cases.push({
        name: 'visible help and close controls preserve the same focus return',
        passed: await help.evaluate(
          (element) => document.activeElement === element,
        ),
      })

      // Arrange: the Keyboard shortcuts dialog is open and nothing was searched; its no-match line is a status region (row 81).
      const noMatchSelector = '.shortcut-dialog [role=status]'
      /** Reads the no-match line of the open dialog: its text, whether it is rendered, whether it or an ancestor up to the dialog has the `hidden` attribute or `display:none`, its height, how many shortcuts are listed and whether Clear search is shown. */
      const noMatchLine = () =>
        page.evaluate((selector) => {
          const line = document.querySelector(selector),
            dialog = line.closest('dialog'),
            upToDialog = []
          for (let node = line; node !== dialog; node = node.parentElement)
            upToDialog.push(node)
          return {
            role: line.getAttribute('role'),
            text: line.textContent,
            isRendered: line.checkVisibility(),
            isTakenOut: [...upToDialog, dialog].some(
              (node) =>
                node.hidden || getComputedStyle(node).display === 'none',
            ),
            height: Math.round(line.getBoundingClientRect().height),
            hasRows: dialog.querySelectorAll('.shortcut-row').length > 0,
            clearShown: [...dialog.querySelectorAll('button')]
              .find((button) => button.textContent === 'Clear search')
              .checkVisibility(),
          }
        }, noMatchSelector)
      await help.click()
      const lineBeforeSearch = {
        line: await noMatchLine(),
        looks: await looksAsWithout(noMatchSelector),
      }
      // Act: a search with matches, read also in a page whose stylesheet gives the line a paragraph's margins (as the Wiki reader's page does); a search without a match; a matching search again; and Clear search after one without.
      await shortcutSearch.fill('seek')
      await page.evaluate((selector) => {
        const paragraphMargins = new CSSStyleSheet()
        paragraphMargins.replaceSync(
          `${selector.replace('[role=status]', 'p[role=status]')}{margin:16px 0}`,
        )
        document.adoptedStyleSheets = [paragraphMargins]
      }, noMatchSelector)
      const lineWithMatch = {
        line: await noMatchLine(),
        looks: await looksAsWithout(noMatchSelector),
      }
      await page.evaluate(() => {
        document.adoptedStyleSheets = []
      })
      await shortcutSearch.fill('no-such-shortcut')
      const lineWithoutMatch = await noMatchLine()
      await shortcutSearch.fill('seek')
      const lineWithMatchAgain = await noMatchLine()
      await shortcutSearch.fill('no-such-shortcut')
      await page
        .getByRole('button', { name: 'Clear search', exact: true })
        .click()
      const lineAfterClear = await noMatchLine()
      await shortcutSearch.press('Escape')
      // Assert
      const emptyLine = {
        role: 'status',
        text: '',
        isRendered: true,
        isTakenOut: false,
        height: 0,
        hasRows: true,
      }
      cases.push({
        name: 'the no-match line of the Keyboard shortcuts list is in the open dialog, rendered and empty, while a search has matches, and the dialog looks as it does without the line, also where a stylesheet gives the line a paragraph’s margins; a search without a match gives it No shortcuts match., and a matching search or Clear search empties it again',
        actual: {
          lineBeforeSearch,
          lineWithMatch,
          lineWithoutMatch,
          lineWithMatchAgain,
          lineAfterClear,
        },
        passed:
          JSON.stringify(lineBeforeSearch) ===
            JSON.stringify({
              line: { ...emptyLine, clearShown: false },
              looks: { moved: [], samePixels: true },
            }) &&
          JSON.stringify(lineWithMatch) ===
            JSON.stringify({
              line: { ...emptyLine, clearShown: true },
              looks: { moved: [], samePixels: true },
            }) &&
          JSON.stringify(lineWithoutMatch) ===
            JSON.stringify({
              ...emptyLine,
              text: 'No shortcuts match.',
              height: 24,
              hasRows: false,
              clearShown: true,
            }) &&
          JSON.stringify(lineWithMatchAgain) ===
            JSON.stringify({ ...emptyLine, clearShown: true }) &&
          JSON.stringify(lineAfterClear) ===
            JSON.stringify({ ...emptyLine, clearShown: false }),
      })
      await page.waitForFunction(
        () =>
          document.getElementById('recording-transport').getBoundingClientRect()
            .bottom === window.innerHeight,
      )
      const composition = await page.evaluate(() => ({
        heading: document.getElementById('reader-kind').textContent,
        titleTop: document.getElementById('title').getBoundingClientRect().top,
        footer: document
          .getElementById('recording-transport')
          .getBoundingClientRect()
          .toJSON(),
        paneControlsOpen: document.getElementById('reader-options').open,
      }))
      cases.push({
        name: 'replay opens with the learning heading and compact bottom transport',
        actual: composition,
        passed:
          composition.heading === 'Learning summary' &&
          composition.titleTop < 100 &&
          composition.footer.bottom === 800 &&
          composition.footer.height < 170 &&
          !composition.paneControlsOpen,
      })
      await page.screenshot({
        path: `${options.output}/replay-bottom-transport.png`,
      })
      // The summary lives in a sidebar; retired central-pane commands must not be offered even after a saved preference fails.
      await publish({
        ...replay,
        presentation: openPresentation({ preference: { status: 'failed' } }),
      })
      await page.locator('#replay-more > summary').click()
      await page.locator('#reader-options > summary').click()
      await page.locator('#presentation-options > summary').click()
      cases.push({
        name: 'replay sidebar offers summary focus without obsolete explanation enlargement or layout preference saving',
        passed:
          (await page
            .getByRole('button', { name: 'Read learning summary', exact: true })
            .isVisible()) &&
          !(await page
            .locator('[data-action="enlarge-context"]')
            .isVisible()) &&
          !(await page
            .locator('[data-presentation="save-preference"]')
            .isVisible()) &&
          (await page.locator('#presentation-caption').textContent()).includes(
            'summary stays in the sidebar',
          ),
      })
      await page
        .getByRole('button', { name: 'Read learning summary', exact: true })
        .click()
      cases.push({
        name: 'reading the replay summary sends only its focus action without moving the playhead',
        passed: await page.evaluate(
          () =>
            window.sent.at(-1)?.type === 'action' &&
            window.sent.at(-1)?.action === 'read-context',
        ),
      })
      await page.locator('#reader-options > summary').click()
      // Act: previous and next use the confirmed playhead and real in-range stop times.
      await page
        .getByRole('button', { name: 'Previous recorded stop', exact: true })
        .click()
      await page
        .getByRole('button', { name: 'Next recorded stop', exact: true })
        .click()
      const steps = await page.evaluate(() =>
        window.sent.filter((message) => message.type === 'playback'),
      )
      cases.push({
        name: 'recorded step controls seek to actual earlier and later stops',
        actual: steps,
        passed:
          steps.length === 2 &&
          steps[0].positionMs === 1000 &&
          steps[1].positionMs === 4000 &&
          steps.every(
            (value) =>
              value.action === 'seek' &&
              value.expectedRevision === revisionAt(6) &&
              value.revision === revisionAt(5),
          ),
      })
      // Value: protects=a browser replay's Replay from start sends a seek to the recording's first millisecond, and the readout then reads the start time the host presents; fails_when=Replay from start sends another request or position, or the readout keeps the earlier time (Cycle 0052 task 22, the state cell browser replay × Replay from start); why_new=Replay from start was covered for test replays only; seam=none; no_claim=the host's seek (studyWorkspace tests)
      await publish(replay)
      await page.evaluate(() => {
        window.sent = []
      })
      await page.locator('[data-playback="start"]').click()
      const fromStart = await page.evaluate(() =>
        window.sent.filter((message) => message.type === 'playback'),
      )
      await publish({
        ...replay,
        recording: { ...replay.recording, presentedMs: 0 },
      })
      const readoutAtStart = await page
        .locator('#playback-position')
        .textContent()
      cases.push({
        name: "a browser replay's Replay from start seeks the recording's start and the readout then shows its start time",
        actual: { fromStart, readoutAtStart },
        passed:
          fromStart.length === 1 &&
          fromStart[0].action === 'seek' &&
          fromStart[0].positionMs === 0 &&
          // A replay shorter than ten seconds shows tenths.
          readoutAtStart === '0:00.0 / 0:08.0',
      })
      // Value: protects=a browser replay's Pause sends pause, and the toggle then reads Play once the host presents it paused; fails_when=the toggle sends play or nothing while the recording plays, or keeps reading Pause after the host paused (Cycle 0052 task 22, the state cell browser replay × Pause); why_new=Pause was covered for test replays only; seam=none; no_claim=the host's pause (studyWorkspace tests)
      await publish({
        ...replay,
        recording: { ...replay.recording, mode: 'playing' },
      })
      const toggleWhilePlaying = await page
        .locator('#playback-toggle')
        .textContent()
      await page.evaluate(() => {
        window.sent = []
      })
      await page.locator('#playback-toggle').click()
      const pausing = await page.evaluate(() =>
        window.sent.filter((message) => message.type === 'playback'),
      )
      await publish(replay)
      const toggleAfterPause = await page
        .locator('#playback-toggle')
        .textContent()
      cases.push({
        name: "a browser replay's Pause sends pause and the toggle then reads Play",
        actual: { toggleWhilePlaying, pausing, toggleAfterPause },
        passed:
          toggleWhilePlaying === 'Pause' &&
          pausing.length === 1 &&
          pausing[0].action === 'pause' &&
          toggleAfterPause === 'Play',
      })
      await page.locator('#understood').focus()
      const reading = await page.evaluate(() => ({
        bottom: document.getElementById('understood').getBoundingClientRect()
          .bottom,
        footerTop: document
          .getElementById('recording-transport')
          .getBoundingClientRect().top,
      }))
      cases.push({
        name: 'bottom transport does not cover the focused learning decision',
        actual: reading,
        passed: reading.bottom <= reading.footerTop,
      })
      await publish({
        ...replay,
        recording: { ...replay.recording, presentedMs: 4000 },
      })
      cases.push({
        name: 'next stop is disabled when only out-of-range later observations exist',
        passed: await page.locator('#next-moment').isDisabled(),
      })
      await publish({
        ...replay,
        recording: {
          ...replay.recording,
          cleared: true,
          readiness: 'loading',
          requestedMs: 4000,
        },
      })
      cases.push({
        name: 'pending synchronization keeps pause available and disables recorded stepping',
        passed:
          (await page.locator('#previous-moment').isDisabled()) &&
          (await page.locator('#next-moment').isDisabled()) &&
          (await page
            .getByRole('button', { name: 'Pause playback', exact: true })
            .isEnabled()) &&
          (await page.locator('#playback-pending').textContent()).includes(
            'Waiting for a matching presentation',
          ),
      })
      await publish({
        ...replay,
        recording: { ...replay.recording, nativeValuesUninspected: true },
      })
      cases.push({
        name: 'a moment committed without native values names Show Variables first and the manual step after it, in a polite status',
        actual: await page.locator('#playback-hint').textContent(),
        passed:
          (await page.locator('#playback-hint').isVisible()) &&
          (await page.locator('#playback-hint').getAttribute('role')) ===
            'status' &&
          (await page.locator('#playback-hint').textContent()) ===
            'Recorded values for this moment are not loaded yet. Show Variables opens Run and Debug and expands them; if the first scope stays closed, expand it. If Call Stack lists several sessions, select “Codebook · Recorded learning” first.',
      })
      await page.screenshot({
        path: `${options.output}/replay-native-values-hint.png`,
      })
      // Act: the learner presses the control that comes with the hint (Cycle 0044, 0031-U1).
      const showVariables = page.getByRole('button', {
        name: 'Show Variables',
        exact: true,
      })
      const showVariablesOffered = await showVariables.isVisible()
      await showVariables.click()
      const showVariablesRequests = await page.evaluate(
        () =>
          window.sent.filter(
            (message) =>
              message.type === 'action' && message.action === 'show-variables',
          ).length,
      )
      await publish({
        ...replay,
        recording: { ...replay.recording, nativeValuesUninspected: false },
      })
      cases.push({
        name: 'the Run and Debug hint offers Show Variables, which asks the editor once to open and expand native Variables',
        actual: { showVariablesOffered, showVariablesRequests },
        passed: showVariablesOffered && showVariablesRequests === 1,
      })
      cases.push({
        name: 'the Run and Debug hint leaves once native values load',
        passed:
          (await page.locator('#playback-hint').isHidden()) &&
          (await showVariables.isHidden()),
      })
      await publish({
        ...replay,
        recording: {
          ...replay.recording,
          readiness: 'failed',
          reason: 'Recorded source unavailable',
          nativeValuesUninspected: true,
        },
      })
      cases.push({
        name: 'a failed replay shows its recovery reason instead of the Run and Debug hint',
        passed:
          (await page.locator('#playback-hint').isHidden()) &&
          (await page.locator('#playback-reason').isVisible()),
      })
      // The one-event history's stop is its first event (F305).
      const nodeStop = {
        sequence: 2,
        eventIndex: 0,
        sourceAvailable: true,
        debuggerAvailable: true,
      }
      // The host words the test replay section (projectNodeTestSection); the pane places its lines.
      const nodeSection = {
        status:
          'Test passed · exit code 0 · capture complete · 1 of 1 stops explained',
        position: 'Stop 1 of 1 · 1.20 s',
        pointer: 'Output up to this moment is in the Application pane.',
        applicationClosed: false,
        sameMomentStepIds: [],
        stepActions: {},
        events: 'Events (1)',
        verdict: 'Test passed · exit code 0',
        previousStop: false,
        nextStop: false,
      }
      const unverifiedNodeSection = {
        ...nodeSection,
        notRecorded: 'Source and debugger not recorded at this moment.',
        unverified: 'Recorded source unavailable for this stop.',
      }
      await publish({
        ...replay,
        nodeHistorySection: nodeSection,
        nodeHistoryPosition: { ...nodeStop, nativeValuesUninspected: true },
      })
      const nodeWithoutValues = {
        position: await page.locator('#node-history-position').textContent(),
        hint: await page.locator('#node-history-hint').textContent(),
        role: await page.locator('#node-history-hint').getAttribute('role'),
        muted: await page
          .locator('#node-history-hint')
          .evaluate((element) => element.classList.contains('muted')),
      }
      await publish({
        ...replay,
        nodeHistorySection: nodeSection,
        nodeHistoryPosition: { ...nodeStop, nativeValuesUninspected: false },
      })
      const nodeWithValues = {
        position: await page.locator('#node-history-position').textContent(),
        hint: await page.locator('#node-history-hint').textContent(),
      }
      cases.push({
        name: 'a saved Node stop without native values shows the Run and Debug hint in its own muted status until values load',
        actual: { nodeWithoutValues, nodeWithValues },
        passed:
          nodeWithoutValues.position === 'Stop 1 of 1 · 1.20 s' &&
          nodeWithoutValues.hint ===
            'Recorded values for this moment are not loaded yet. Show Variables opens Run and Debug and expands them; if the first scope stays closed, expand it. If Call Stack lists several sessions, select “Codebook · Recorded learning” first.' &&
          nodeWithoutValues.role === 'status' &&
          nodeWithoutValues.muted &&
          nodeWithValues.position === 'Stop 1 of 1 · 1.20 s' &&
          nodeWithValues.hint === '',
      })
      /** Reads the test replay section's position and the two lines that say what is not recorded. */
      const nodeMomentLines = async () => ({
        position: await page.locator('#node-history-position').textContent(),
        notRecorded: await page
          .locator('#node-history-not-recorded')
          .textContent(),
        unverified: await page
          .locator('#node-history-unverified')
          .textContent(),
      })
      await publish({
        ...replay,
        nodeHistorySection: nodeSection,
        nodeHistoryPosition: { ...nodeStop, debuggerAvailable: false },
      })
      const nodeSessionEnded = await nodeMomentLines()
      await publish({
        ...replay,
        nodeHistorySection: unverifiedNodeSection,
        nodeHistoryPosition: {
          ...nodeStop,
          sourceAvailable: false,
          debuggerAvailable: false,
        },
      })
      const nodeSourceMismatch = await nodeMomentLines()
      // Value: protects=ending the native session of a saved stop keeps the Study section's position line, and only a real source mismatch shows the unavailable-source and not-recorded lines; fails_when=a session that ended is told as a missing source, or a real mismatch shows no line; why_new=PR-B1 moved these lines into the section (the String catalog) and changed this case's expectations; seam=none; no_claim=the host's verification of the stop's source (the workspace tests) (stand-ins: the Study messages the host posts)
      cases.push({
        name: 'a saved test replay stop whose native session ended keeps its position line, and only a real source mismatch shows the unavailable-source and not-recorded lines',
        actual: { nodeSessionEnded, nodeSourceMismatch },
        passed:
          JSON.stringify(nodeSessionEnded) ===
            JSON.stringify({
              position: 'Stop 1 of 1 · 1.20 s',
              notRecorded: '',
              unverified: '',
            }) &&
          JSON.stringify(nodeSourceMismatch) ===
            JSON.stringify({
              position: 'Stop 1 of 1 · 1.20 s',
              notRecorded: 'Source and debugger not recorded at this moment.',
              unverified: 'Recorded source unavailable for this stop.',
            }),
      })
      /** Reads the lines about the extension's requests, its server and its missed stops as they are drawn, `null` for a line that takes no room. */
      const serverRunLines = () =>
        page.evaluate(() =>
          ['requests', 'server-end', 'missed-stops'].map((name) => {
            const line = document.getElementById(`node-history-${name}`)
            return line && line.getBoundingClientRect().height > 0
              ? line.innerText
              : null
          }),
        )
      await publish({
        ...replay,
        nodeHistorySection: {
          ...nodeSection,
          requests:
            'Requests: The server is answering POST /links, which the service worker sent.\nCodebook observed 1 request of the extension.',
        },
        nodeHistoryPosition: nodeStop,
      })
      const atServerStop = await serverRunLines()
      await publish({
        ...replay,
        nodeHistorySection: {
          ...nodeSection,
          serverEnd: 'The API server had ended by itself (exit code 1).',
          missedStops:
            'Stop 4 (server/server.js:3) was not reached: the server had ended by itself before.',
        },
        nodeHistoryPosition: nodeStop,
      })
      const atServerRunResult = await serverRunLines()
      // Value: protects=a learner reads at a stop of the extension's own server which request it was answering, above what the extension had sent, and at the result that the server had ended, above the stops it missed; fails_when=a line is not drawn, takes room where it says nothing, or runs the two sentences of a stop together; seam=none; no_claim=what the host says there (chromeExtensionServerHistory.test.ts)
      cases.push({
        name: 'an Extension replay draws the request that its server was answering on a line above what the extension had sent, and at the result the end of the server above the stops it missed',
        actual: { atServerStop, atServerRunResult },
        passed:
          JSON.stringify(atServerStop) ===
            JSON.stringify([
              'Requests: The server is answering POST /links, which the service worker sent.\nCodebook observed 1 request of the extension.',
              null,
              null,
            ]) &&
          JSON.stringify(atServerRunResult) ===
            JSON.stringify([
              null,
              'The API server had ended by itself (exit code 1).',
              'Stop 4 (server/server.js:3) was not reached: the server had ended by itself before.',
            ]),
      })
      // Arrange: the Node history reader alone, with its selected stop shown by the native session.
      // The host shows a selected test replay in the summary composition and names its family (Cycle 0051, DS-A).
      const nodeReader = {
        ...options.message,
        replayFamily: 'test',
        revision: revisionAt(5),
        nodeHistoryEventCount: 1,
        nodeHistory: {
          header: { studyId: 'node-study' },
          status: 'complete',
          entries: [
            {
              type: 'stop',
              sequence: 2,
              index: 0,
              elapsedMs: 1200,
              source: {
                path: 'src/lib/book.ts',
                hash: 'a'.repeat(64),
                line: 217,
                column: 21,
              },
              frame: { name: 'findBookByNumber', line: 217, column: 21 },
              facts: [],
              debuggerSnapshot: {
                frames: [
                  {
                    line: 217,
                    column: 21,
                    source: {
                      name: 'src/lib/book.ts',
                      hash: 'a'.repeat(64),
                      line: 217,
                    },
                  },
                ],
                variables: [],
              },
            },
          ],
        },
      }
      const nodeInspect = page.locator('[data-inspect-node-history-stop]')
      await publish({ ...nodeReader, nodeHistoryPosition: nodeStop })
      const inspectWhileShown = {
        label: await nodeInspect.textContent(),
        disabled: await nodeInspect.isDisabled(),
      }
      // Act: the learner ends the native session while the same stop stays selected.
      await publish({
        ...nodeReader,
        nodeHistoryPosition: { ...nodeStop, debuggerAvailable: false },
      })
      const inspectAfterSessionEnd = {
        label: await nodeInspect.textContent(),
        disabled: await nodeInspect.isDisabled(),
      }
      cases.push({
        name: 'ending the native session of the selected Node stop offers Inspect in native debugger again',
        actual: { inspectWhileShown, inspectAfterSessionEnd },
        passed:
          inspectWhileShown.label === 'Debugger stop selected' &&
          inspectWhileShown.disabled === true &&
          inspectAfterSessionEnd.label === 'Inspect in native debugger' &&
          inspectAfterSessionEnd.disabled === false,
      })
      // Value: protects=the learner reading a selected test replay without the Repository article's current-source block above it (D32); fails_when=the article's tabs, observation, "Current source unavailable" lines or source-linked flow stay visible above the test replay section while a test replay is selected, or stay hidden after the replay is left; why_new=F390 (Cycle 0050 X3: a red "Current source unavailable" line that is not about the replay); seam=none; no_claim=the host's own source work (studyWorkspace tests) (stand-ins: the Study messages the host posts)
      // Arrange
      const articleBlockShown = () =>
        page.evaluate(() =>
          ['content-tabs', 'observation', 'source-version', 'source-flow'].map(
            (id) => document.getElementById(id).checkVisibility(),
          ),
        )
      // Act: a test replay is selected with no current source, then the learner leaves it.
      await publish({
        ...nodeReader,
        currentSourceAvailable: false,
        model: { ...nodeReader.model, currentSourceAvailable: false },
      })
      const articleWhileReplaySelected = {
        blockShown: await articleBlockShown(),
        replayShown: await page.locator('#node-history').isVisible(),
      }
      await publish({ ...options.message, revision: revisionAt(6) })
      const articleAfterReplayLeft = await articleBlockShown()
      cases.push({
        name: 'a selected test replay hides the article’s tabs, observation, source warning and flow, and leaving it shows them again',
        actual: { articleWhileReplaySelected, articleAfterReplayLeft },
        passed:
          JSON.stringify(articleWhileReplaySelected) ===
            JSON.stringify({
              blockShown: [false, false, false, false],
              replayShown: true,
            }) &&
          JSON.stringify(articleAfterReplayLeft) ===
            JSON.stringify([true, true, true, true]),
      })
      // Value: protects=a learner whose chat runs a test beside this pane is not told that a source nobody chose is unavailable; fails_when=the pane without an open study shows the article's red "Current source unavailable" line, its source links or its understanding check, or keeps them hidden for the next study; why_new=native check of Cycle 0192; seam=none; no_claim=which selection the host sends (configuredPresentation tests) (stand-ins: the Study messages the host posts)
      // Arrange
      const paneNow = () =>
        page.evaluate(() => ({
          title: document.getElementById('title').textContent,
          shown: [
            'observation',
            'source-version',
            'source-drift',
            'understood',
            'source-flow',
          ].filter((id) => document.getElementById(id).checkVisibility()),
          sourceLinks: Array.from(
            document.querySelectorAll(
              '#selected button[data-action="source"],#selected button[data-action="current-file"]',
            ),
          ).filter((link) => link.checkVisibility()).length,
          warnsAboutSource: document
            .getElementById('study-content')
            .innerText.includes('ource unavailable'),
        }))
      // Act: no study is open, then one opens.
      await publish({ ...options.noStudyMessage, revision: revisionAt(6) })
      const withoutStudy = await paneNow()
      await publish({ ...options.message, revision: revisionAt(6) })
      const withStudy = await paneNow()
      // Assert
      cases.push({
        name: 'without an open study the pane says so and shows no source warning, source link, understanding check or flow, and the next study shows them again',
        actual: { withoutStudy, withStudy },
        passed:
          JSON.stringify(withoutStudy) ===
            JSON.stringify({
              title: 'No study is open',
              shown: [],
              sourceLinks: 0,
              warnsAboutSource: false,
            }) &&
          JSON.stringify(withStudy.shown) ===
            JSON.stringify([
              'observation',
              'source-version',
              'understood',
              'source-flow',
            ]) &&
          withStudy.sourceLinks === 2,
      })
      // Value: protects=a keyboard learner on the selected content tab keeping a focused control when a selected test replay hides the content tabs: the focus goes to the summary's fallback (the step heading, else the title heading; Cycle 0051, DS-E), not to the document body; fails_when=the pane hands the lost focus to the selected content tab, which the test replay hid, so nothing takes it and the keyboard rests on the body; why_new=F567 (hosted CodeRabbit on #121); why_changed=F570 (local CodeRabbit CLI): the case publishes its own starting message instead of relying on the state the case before it left; seam=none; no_claim=which transport control the host enables for a real history (stand-ins: the Study messages the host posts, and the flow's test replay message nodeReader)
      // Arrange: no test replay is selected, so the article and its content tabs show; the keyboard stands on the selected content tab.
      await publish({ ...options.message, revision: revisionAt(7) })
      const selectedTab = page.locator('[role=tab][aria-selected=true]')
      await selectedTab.focus()
      const focusBeforeReplay = await focusName()
      // Act: a test replay is selected, which hides the content tabs.
      await publish({ ...nodeReader, revision: revisionAt(8) })
      const focusWhileReplaySelected = await focusName()
      // Assert
      cases.push({
        name: 'the keyboard on the selected content tab goes to the summary’s title heading when the selected test replay hides the tabs and shows no step heading',
        actual: { focusBeforeReplay, focusWhileReplaySelected },
        passed:
          focusBeforeReplay === 'live-tab' &&
          // The summary's fallback (Cycle 0051, DS-E): the moment block's step heading, else the title heading.
          focusWhileReplaySelected === 'title',
      })
      // Value: protects=a selected stop whose values are not loaded offers Inspect in native debugger beside the hint and Show Variables (DS6), not only in the collapsed event list, and a press asks the host to select that stop; the control leaves with the hint once values load and is not offered for a stop whose captured source does not match; fails_when=the row has no Inspect once the session ended, it shows an action while the debugger already shows the stop, it stays after the values load or for a source mismatch, or its press sends another stop or nothing; why_new=F121: Inspect lived in the collapsed event list only; why_changed=F348 (PR-2 /ship Step 11 Codex adversarial): the case published a state the host never sends (no debugger with values not loaded); the host's two states are now checked: the debugger showing the stop with values not loaded (pressed), and the session ended (offered); seam=none; no_claim=the host's selection of the stop (studyWorkspace tests) (stand-ins: the Study messages the host posts and the pane's sent messages)
      // Arrange
      const rowInspect = page.locator('#node-history-inspect')
      const rowInspectState = async () => ({
        visible: await rowInspect.isVisible(),
        label: (await rowInspect.textContent()) ?? '',
        followsShowVariables: await rowInspect.evaluate(
          (button) =>
            button.previousElementSibling?.id === 'node-history-show-variables',
        ),
      })
      // Act: the debugger shows the stop and its values are not loaded; then the learner ends the native session.
      await publish({
        ...nodeReader,
        nodeHistoryPosition: {
          ...nodeStop,
          debuggerAvailable: true,
          nativeValuesUninspected: true,
        },
      })
      const rowInspectWhileShown = {
        ...(await rowInspectState()),
        pressed: await rowInspect.getAttribute('aria-pressed'),
      }
      await publish({
        ...nodeReader,
        nodeHistoryPosition: {
          ...nodeStop,
          debuggerAvailable: false,
          nativeValuesUninspected: false,
        },
      })
      const rowInspectOffered = await rowInspectState()
      await page.evaluate(() => {
        window.sent.length = 0
      })
      await rowInspect.click()
      const rowInspectRequests = await page.evaluate(() =>
        window.sent.filter((message) => message.type === 'node-history-stop'),
      )
      await publish({
        ...nodeReader,
        nodeHistoryPosition: {
          ...nodeStop,
          debuggerAvailable: true,
          nativeValuesUninspected: false,
        },
      })
      const rowInspectAfterValues = await rowInspectState()
      await publish({
        ...nodeReader,
        nodeHistorySection: unverifiedNodeSection,
        nodeHistoryPosition: {
          ...nodeStop,
          sourceAvailable: false,
          debuggerAvailable: false,
          nativeValuesUninspected: true,
        },
      })
      const rowInspectForMismatch = await rowInspectState()
      // Assert
      cases.push({
        name: 'a selected Node stop shows the debugger state beside Show Variables while its values are not loaded, and offers Inspect in native debugger once the session ended, whose press selects that stop (F348)',
        actual: {
          rowInspectWhileShown,
          rowInspectOffered,
          rowInspectRequests,
          rowInspectAfterValues,
          rowInspectForMismatch,
        },
        passed:
          rowInspectWhileShown.visible &&
          rowInspectWhileShown.label === 'Debugger stop selected' &&
          rowInspectWhileShown.pressed === 'true' &&
          rowInspectOffered.visible &&
          rowInspectOffered.label === 'Inspect in native debugger' &&
          rowInspectOffered.followsShowVariables &&
          rowInspectRequests.length === 1 &&
          rowInspectRequests[0].sequence === 2 &&
          !rowInspectAfterValues.visible &&
          !rowInspectForMismatch.visible,
      })
      // Value: protects=while a selection has left the committed moment and not committed the new one (D29, F203), the event list's row of the requested moment is the current one, busy, with no Inspect that acts on a stop, and the transport's Inspect, the values hint and Show Variables are hidden; the commit gives the row its Inspect back and clears the busy mark; fails_when=the pending row keeps no aria-current or aria-busy, offers Inspect before the debugger shows the stop, or the old stop's controls stay; why_new=F203 (the row moved at the commit, so the list and the Study position named different moments for 0.1 to 0.6 s); seam=none; no_claim=the host's timing of the commit (studyWorkspace tests) (stand-ins: the Study messages the host posts)
      // Act
      await publish({
        ...nodeReader,
        nodeHistoryPosition: {
          sequence: nodeStop.sequence,
          eventIndex: nodeStop.eventIndex,
          pending: true,
        },
      })
      const pendingRow = await page.evaluate((sequence) => {
        const select = document.querySelector(
          `.node-history-event [data-node-history-sequence="${sequence}"]`,
        )
        const row = select?.closest('.node-history-event')
        return {
          current: row?.getAttribute('aria-current') ?? null,
          busy: row?.getAttribute('aria-busy') ?? null,
          selectLabel: select?.textContent ?? null,
          rowInspect: Boolean(
            row?.querySelector('[data-inspect-node-history-stop]'),
          ),
        }
      }, nodeStop.sequence)
      const pendingControlsHidden =
        (await page.locator('#node-history-inspect').isHidden()) &&
        (await page.locator('#node-history-hint').isHidden()) &&
        (await page.locator('#node-history-show-variables').isHidden())
      await publish({
        ...nodeReader,
        nodeHistoryPosition: { ...nodeStop, debuggerAvailable: false },
      })
      const committedRow = await page.evaluate((sequence) => {
        const row = document
          .querySelector(
            `.node-history-event [data-node-history-sequence="${sequence}"]`,
          )
          ?.closest('.node-history-event')
        return {
          current: row?.getAttribute('aria-current') ?? null,
          busy: row?.getAttribute('aria-busy') ?? null,
          rowInspect: Boolean(
            row?.querySelector('[data-inspect-node-history-stop]'),
          ),
        }
      }, nodeStop.sequence)
      // Assert
      cases.push({
        name: 'the event list row of the moment being selected is current and busy with no Inspect, and the transport shows no stop control, until the host commits the moment',
        actual: { pendingRow, pendingControlsHidden, committedRow },
        passed:
          pendingRow.current === 'true' &&
          pendingRow.busy === 'true' &&
          pendingRow.selectLabel === 'Selected event' &&
          !pendingRow.rowInspect &&
          pendingControlsHidden &&
          committedRow.current === 'true' &&
          committedRow.busy === null &&
          committedRow.rowInspect,
      })
      // Value: protects=a pending selection hiding the transport's Inspect, Show Variables and the values hint by the pane's own rule, not because the pending position happens to omit their fields; fails_when=the pane offers the three beside a pending position that still carries the earlier stop's sourceAvailable and nativeValuesUninspected (F370); why_new=F370, the case above sends a pending position without those fields, and its hint check read an empty paragraph that is always hidden; seam=none; no_claim=the host's pending positions (studyWorkspace tests) (stand-ins: the Study messages the host posts)
      // Arrange
      const stopControlsVisible = async () => ({
        inspect: await page.locator('#node-history-inspect').isVisible(),
        hint: await page.locator('#node-history-hint').isVisible(),
        showVariables: await page
          .locator('#node-history-show-variables')
          .isVisible(),
      })
      const uninspectedStop = {
        ...nodeStop,
        sourceAvailable: true,
        debuggerAvailable: false,
        nativeValuesUninspected: true,
      }
      await publish({ ...nodeReader, nodeHistoryPosition: uninspectedStop })
      const committedStopControls = await stopControlsVisible()
      // Act
      await publish({
        ...nodeReader,
        nodeHistoryPosition: { ...uninspectedStop, pending: true },
      })
      const pendingStopControls = await stopControlsVisible()
      await publish({ ...nodeReader, nodeHistoryPosition: uninspectedStop })
      const settledStopControls = await stopControlsVisible()
      await publish({
        ...nodeReader,
        nodeHistoryPosition: { ...nodeStop, debuggerAvailable: false },
      })
      // Assert
      cases.push({
        name: 'a pending selection hides the transport Inspect, Show Variables and the values hint even when the position still carries the earlier stop’s fields, and the committed stop shows them again',
        actual: {
          committedStopControls,
          pendingStopControls,
          settledStopControls,
        },
        passed:
          committedStopControls.inspect &&
          committedStopControls.hint &&
          committedStopControls.showVariables &&
          !pendingStopControls.inspect &&
          !pendingStopControls.hint &&
          !pendingStopControls.showVariables &&
          settledStopControls.inspect &&
          settledStopControls.hint &&
          settledStopControls.showVariables,
      })
      // Value: protects=the row's Inspect in native debugger follows the selected stop, not the page of the event list: once the learner pages the list away from the stop, the row still offers Inspect for that stop and a press selects it; fails_when=the row looks for the selected stop among the shown page's events, so it hides the control while another page of events shows; why_new=F353 (hosted CodeRabbit on #120); seam=none; no_claim=the host's paging and its selection of the stop (studyWorkspace tests) (stand-ins: the Study messages the host posts and the pane's sent messages)
      // Arrange: the selected stop is event 1 of 26; the event list shows the second page, which holds outputs only.
      const laterPage = {
        ...nodeReader,
        nodeHistoryEventCount: 26,
        nodeHistoryPage: 1,
        nodeHistoryPageCount: 2,
        nodeHistory: {
          ...nodeReader.nodeHistory,
          entries: [
            {
              type: 'output',
              sequence: 27,
              channel: 'stdout',
              elapsedMs: 4800,
              text: 'page two output',
            },
          ],
        },
        nodeHistoryUnverifiedStops: [],
      }
      // Act: the learner ended the native session, then pages the list away from the stop.
      await publish({
        ...laterPage,
        nodeHistoryPosition: {
          ...nodeStop,
          debuggerAvailable: false,
          nativeValuesUninspected: false,
        },
      })
      const rowInspectOnLaterPage = await rowInspectState()
      await page.evaluate(() => {
        window.sent.length = 0
      })
      if (rowInspectOnLaterPage.visible) await rowInspect.click()
      const rowInspectOnLaterPageRequests = await page.evaluate(() =>
        window.sent.filter((message) => message.type === 'node-history-stop'),
      )
      // Assert
      cases.push({
        name: 'the row offers Inspect in native debugger for the selected stop while the event list shows another page, and its press selects that stop (F353)',
        actual: { rowInspectOnLaterPage, rowInspectOnLaterPageRequests },
        passed:
          rowInspectOnLaterPage.visible &&
          rowInspectOnLaterPage.label === 'Inspect in native debugger' &&
          rowInspectOnLaterPageRequests.length === 1 &&
          rowInspectOnLaterPageRequests[0].sequence === 2,
      })
      // Act: the selected stop's captured source no longer matches its recorded hash.
      await publish({
        ...nodeReader,
        nodeHistorySection: unverifiedNodeSection,
        nodeHistoryPosition: {
          ...nodeStop,
          sourceAvailable: false,
          debuggerAvailable: false,
        },
      })
      // Counted and read without waiting, so a missing element is a failed case instead of a harness timeout.
      const sourceMismatch = {
        unverified: await page
          .locator('#node-history-unverified')
          .textContent(),
        inspectButtons: await nodeInspect.count(),
        explanation: await page
          .locator('#node-history-events .node-history-event p.muted')
          .allTextContents(),
      }
      cases.push({
        name: 'a selected Node stop whose captured source does not match offers no Inspect in native debugger',
        actual: sourceMismatch,
        passed:
          sourceMismatch.unverified ===
            'Recorded source unavailable for this stop.' &&
          sourceMismatch.inspectButtons === 0 &&
          sourceMismatch.explanation.join('|') ===
            'Matching captured source is unavailable for native debugging.',
      })
      // Act: the same stop is published again with matching captured source.
      await publish({
        ...nodeReader,
        nodeHistoryPosition: { ...nodeStop, debuggerAvailable: false },
      })
      const sourceMatches = {
        labels: await nodeInspect.allTextContents(),
        enabled: await nodeInspect.evaluateAll((buttons) =>
          buttons.map((button) => !button.disabled),
        ),
      }
      cases.push({
        name: 'a selected Node stop whose captured source matches offers Inspect in native debugger',
        actual: sourceMatches,
        passed:
          sourceMatches.labels.join('|') === 'Inspect in native debugger' &&
          sourceMatches.enabled.join('|') === 'true',
      })
      // Arrange: a second, unselected stop whose captured text failed the extension's hash check (Cycle 0044, 0033-F3a).
      const secondStop = {
        ...nodeReader.nodeHistory.entries[0],
        sequence: 3,
        index: 1,
        elapsedMs: 1500,
      }
      const twoStops = {
        ...nodeReader,
        nodeHistoryEventCount: 2,
        nodeHistory: {
          ...nodeReader.nodeHistory,
          entries: [nodeReader.nodeHistory.entries[0], secondStop],
        },
      }
      // Act
      await publish({
        ...twoStops,
        nodeHistoryUnverifiedStops: [3],
        nodeHistoryPosition: { ...nodeStop, debuggerAvailable: false },
      })
      const unselectedMismatch = {
        inspectSequences: await nodeInspect.evaluateAll((buttons) =>
          buttons.map((button) => button.dataset.nodeHistorySequence),
        ),
        explanation: await page
          .locator('#node-history-events .node-history-event p.muted')
          .allTextContents(),
      }
      cases.push({
        name: 'an unselected Node stop whose captured source does not match offers no Inspect in native debugger',
        actual: unselectedMismatch,
        passed:
          unselectedMismatch.inspectSequences.join('|') === '2' &&
          unselectedMismatch.explanation.join('|') ===
            'Matching captured source is unavailable for native debugging.',
      })
      // Arrange: keyboard focus on the selected stop's Inspect (Cycle 0044, 0033-OCR4), in the event list the learner expanded (DS16 collapses it).
      await publish({
        ...nodeReader,
        nodeHistoryPosition: { ...nodeStop, debuggerAvailable: false },
      })
      await page.locator('#node-history-events-details').evaluate((details) => {
        details.open = true
      })
      await nodeInspect.focus()
      const stopRequestsBefore = await page.evaluate(
        () =>
          window.sent.filter((message) => message.type === 'node-history-stop')
            .length,
      )
      // Act: the learner presses Inspect, and the host answers that the native session now shows the stop.
      await page.keyboard.press('Enter')
      await publish({ ...nodeReader, nodeHistoryPosition: nodeStop })
      const afterInspect = await page.evaluate(() => ({
        focusedSequence: document.activeElement?.dataset?.nodeHistorySequence,
        focusedIsInspect:
          document.activeElement?.dataset?.inspectNodeHistoryStop === 'true',
        label: document.activeElement?.textContent,
      }))
      await page.keyboard.press('Enter')
      const stopRequestsAfter = await page.evaluate(
        () =>
          window.sent.filter((message) => message.type === 'node-history-stop')
            .length,
      )
      cases.push({
        name: 'pressing Inspect by keyboard keeps focus on that Node stop and a second press sends nothing',
        actual: { afterInspect, stopRequestsBefore, stopRequestsAfter },
        passed:
          afterInspect.focusedSequence === '2' &&
          afterInspect.focusedIsInspect === true &&
          afterInspect.label === 'Debugger stop selected' &&
          stopRequestsAfter === stopRequestsBefore + 1,
      })
      // Arrange: the same stop's Inspect holds the focus, and the learner has left the pane for another part of the editor (row 172).
      await publish({
        ...nodeReader,
        nodeHistoryPosition: { ...nodeStop, debuggerAvailable: false },
      })
      await nodeInspect.focus()
      await leavePane()
      // Act: the native session shows the stop, so the list is rendered again; later the learner returns to the pane.
      await publish({ ...nodeReader, nodeHistoryPosition: nodeStop })
      const nodeFocusWhileAway = await focusName()
      await returnToPane()
      const nodeFocusOnReturn = await focusName()
      // Assert
      cases.push({
        name: 'when the Node event list is rendered again while the pane does not have the focus, the pane takes none, and the same stop’s control has it when the learner returns',
        actual: { nodeFocusWhileAway, nodeFocusOnReturn },
        passed:
          nodeFocusWhileAway === 'body' &&
          nodeFocusOnReturn === 'button: Debugger stop selected',
      })
      // Arrange: a Node playhead scrub that ends without a change event (Cycle 0044, 0031-U6).
      // Two events: a history of one event has no usable slider (Cycle 0051, DS-C).
      const nodeTimeline = {
        ...nodeReader,
        nodeHistoryEventCount: 2,
        nodeHistoryPosition: nodeStop,
        nodeHistoryPlayback: {
          mode: 'paused',
          sequence: 2,
          positionMs: 130560,
          startMs: 0,
          endMs: 400000,
          loading: false,
        },
      }
      await publish(nodeTimeline)
      await page.locator('#playhead').evaluate((playhead) => {
        playhead.value = '150000'
        playhead.dispatchEvent(new Event('input', { bubbles: true }))
        playhead.dispatchEvent(new Event('blur'))
      })
      // Act: a later step moves the selected test time.
      await publish({
        ...nodeTimeline,
        nodeHistoryPlayback: {
          ...nodeTimeline.nodeHistoryPlayback,
          positionMs: 198630,
        },
      })
      const nodePlayheadAfterStep = await page
        .locator('#playhead')
        .evaluate((playhead) => ({
          value: playhead.value,
          valueText: playhead.getAttribute('aria-valuetext'),
        }))
      cases.push({
        name: 'a Node step after an abandoned scrub moves the playhead value and its spoken test time',
        actual: nodePlayheadAfterStep,
        passed:
          nodePlayheadAfterStep.value === '198630' &&
          nodePlayheadAfterStep.valueText === '198.63 s of recorded test time',
      })
      // Value: protects=while the selection is going to a moment that has not committed (F388), the transport's name of the moment and the slider's spoken time say loading beside the requested time, and the commit takes that away; fails_when=the transport names the requested time with no loading cue while the native views still show the left moment, or the words stay after the commit; why_new=F388 (native frames paired Recorded test time · 120.64 s with the left stop's Call Stack and CodeLens for about 230 ms); seam=none; no_claim=the host's timing of the commit (studyWorkspace tests) (stand-ins: the Study messages the host posts)
      // Arrange
      const loadingReadout = () =>
        page.evaluate(() => ({
          readout: document.querySelector('#playback-position')?.textContent,
          exact: document.querySelector('#playback-position')?.dataset.tooltip,
          moment: document.querySelector('#recorded-moment')?.textContent,
          spoken: document
            .querySelector('#playhead')
            ?.getAttribute('aria-valuetext'),
        }))
      // Act
      await publish({
        ...nodeTimeline,
        replayMoment: 'Loading stop 2 of 4…',
        nodeHistoryPlayback: {
          ...nodeTimeline.nodeHistoryPlayback,
          positionMs: 120640,
          pending: true,
        },
      })
      const readoutWhilePending = await loadingReadout()
      await publish({
        ...nodeTimeline,
        replayMoment: 'Recorded state · stop 2 of 4',
        nodeHistoryPlayback: {
          ...nodeTimeline.nodeHistoryPlayback,
          positionMs: 120640,
        },
      })
      const readoutCommitted = await loadingReadout()
      // Assert
      cases.push({
        name: 'the moment’s name and the spoken test time say loading beside the requested time until the moment commits, and the time keeps its width',
        actual: { readoutWhilePending, readoutCommitted },
        passed:
          // The shared transport's readout names the selected and the last test time (Cycle 0051, DS-C).
          readoutWhilePending.readout === '2:00 / 6:40' &&
          readoutWhilePending.exact === '120.64 s of 400.00 s' &&
          readoutWhilePending.moment === 'Loading stop 2 of 4…' &&
          readoutWhilePending.spoken ===
            '120.64 s of recorded test time · loading…' &&
          readoutCommitted.readout === '2:00 / 6:40' &&
          readoutCommitted.moment === 'Recorded state · stop 2 of 4' &&
          readoutCommitted.spoken === '120.64 s of recorded test time',
      })
      // Arrange: the thumb of the Node playhead is moved and the host has not answered yet (SD-5).
      await publish(nodeTimeline)
      await page.locator('#playhead').evaluate((playhead) => {
        playhead.value = '150000'
        playhead.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const spokenUnderThumb = await page
        .locator('#playhead')
        .getAttribute('aria-valuetext')
      // Act: a Study message for another reason arrives while the thumb is still held.
      await publish({ ...nodeTimeline, busy: true })
      const spokenDuringScrub = await page
        .locator('#playhead')
        .getAttribute('aria-valuetext')
      // What Chrome's own accessibility tree holds for the same thumb, beside the attribute (row NF-18, 0031-U6).
      // The tree a debugging client is given carries the role, the name and the range, and has no field for `aria-valuetext`
      // (a plain `<input type="range" aria-valuetext="…">` reads the same there), so the spoken sentence stays pinned by the case above.
      const accessibility = await page.context().newCDPSession(page)
      const { root } = await accessibility.send('DOM.getDocument')
      const { nodeId: playheadNodeId } = await accessibility.send(
        'DOM.querySelector',
        { nodeId: root.nodeId, selector: '#playhead' },
      )
      const { nodes: playheadAccessibility } = await accessibility.send(
        'Accessibility.getPartialAXTree',
        { nodeId: playheadNodeId, fetchRelatives: false },
      )
      await accessibility.detach()
      const rangeProperty = (name) =>
        playheadAccessibility[0]?.properties?.find(
          (property) => property.name === name,
        )?.value?.value
      const readFromAccessibilityTree = {
        role: playheadAccessibility[0]?.role?.value,
        name: playheadAccessibility[0]?.name?.value,
        value: playheadAccessibility[0]?.value?.value,
        minimum: rangeProperty('valuemin'),
        maximum: rangeProperty('valuemax'),
      }
      await page
        .locator('#playhead')
        .dispatchEvent('pointercancel', { bubbles: true })
      // Assert
      cases.push({
        name: 'dragging the Node playhead speaks the time under the thumb before the host answers',
        actual: { spokenUnderThumb, spokenDuringScrub },
        passed:
          spokenUnderThumb === '150.00 s of recorded test time' &&
          spokenDuringScrub === '150.00 s of recorded test time',
      })
      cases.push({
        name: 'Chrome’s accessibility tree gives the test replay’s slider as a slider named Recorded position whose value is the time under the thumb',
        actual: readFromAccessibilityTree,
        passed:
          readFromAccessibilityTree.role === 'slider' &&
          // The shared slider keeps its one label for both families (Cycle 0051, DS-C); its spoken value names the family's time.
          readFromAccessibilityTree.name === 'Recorded position' &&
          readFromAccessibilityTree.value === 150000 &&
          readFromAccessibilityTree.minimum === 0 &&
          readFromAccessibilityTree.maximum === 400000,
      })
      // Arrange: two events, the second one unselected, with keyboard focus on its Select event (SD-1).
      await publish({ ...twoStops, nodeHistoryPosition: nodeStop })
      const selectSecond = page.locator(
        '[data-node-history-sequence="3"]:not([data-inspect-node-history-stop])',
      )
      await selectSecond.focus()
      const eventRequestsBefore = await page.evaluate(
        () =>
          window.sent.filter((message) => message.type === 'node-history-event')
            .length,
      )
      // Act: the learner presses it, the host answers with that event selected, and the learner presses again.
      await page.keyboard.press('Enter')
      await publish({
        ...twoStops,
        nodeHistoryPosition: {
          ...nodeStop,
          sequence: 3,
          eventIndex: 1,
          debuggerAvailable: false,
        },
      })
      const afterSelect = await page.evaluate(() => ({
        focusedSequence: document.activeElement?.dataset?.nodeHistorySequence,
        focusedIsInspect:
          document.activeElement?.dataset?.inspectNodeHistoryStop === 'true',
        label: document.activeElement?.textContent,
        ariaDisabled: document.activeElement?.getAttribute('aria-disabled'),
        disabled: document.activeElement?.disabled,
      }))
      await page.keyboard.press('Enter')
      const eventRequestsAfter = await page.evaluate(
        () =>
          window.sent.filter((message) => message.type === 'node-history-event')
            .length,
      )
      // Assert
      cases.push({
        name: "pressing Select event by keyboard keeps focus on that event's control and a second press sends nothing",
        actual: { afterSelect, eventRequestsBefore, eventRequestsAfter },
        passed:
          afterSelect.focusedSequence === '3' &&
          afterSelect.focusedIsInspect === false &&
          afterSelect.label === 'Selected event' &&
          afterSelect.ariaDisabled === 'true' &&
          afterSelect.disabled === false &&
          eventRequestsAfter === eventRequestsBefore + 1,
      })
      // Arrange: an output event whose text is one unbroken line of 400 characters (SD-9).
      await page.setViewportSize({ width: 300, height: 720 })
      await publish({
        ...nodeReader,
        nodeHistoryEventCount: 2,
        nodeHistory: {
          ...nodeReader.nodeHistory,
          entries: [
            {
              type: 'output',
              sequence: 1,
              channel: 'stdout',
              elapsedMs: 500,
              text: 'x'.repeat(400),
            },
            nodeReader.nodeHistory.entries[0],
          ],
        },
        nodeHistoryPosition: nodeStop,
      })
      // Act
      const cardOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        cardTextLength: document.querySelector('.node-history-event pre')
          .textContent.length,
      }))
      await page.setViewportSize({ width: 600, height: 800 })
      // Assert
      cases.push({
        name: 'a Node event card with one 400-character line does not widen the pane',
        actual: cardOverflow,
        passed:
          cardOverflow.cardTextLength === 400 &&
          cardOverflow.scrollWidth === cardOverflow.clientWidth,
      })

      // Arrange: a test replay of two outputs, one stop and its passing result, with saved learning whose two steps share the stop; every line is worded by the host, as projectNodeTestSection words it (Design 8, red first).
      const replayHash = 'b'.repeat(64)
      const replayEntries = [
        {
          type: 'output',
          sequence: 1,
          elapsedMs: 100,
          channel: 'stdout',
          text: 'RUN src/jobs.test.ts\n',
        },
        {
          type: 'output',
          sequence: 2,
          elapsedMs: 150,
          channel: 'stderr',
          text: 'slow timer\n',
        },
        {
          type: 'stop',
          sequence: 3,
          index: 0,
          elapsedMs: 420,
          source: {
            path: 'src/jobs.ts',
            hash: replayHash,
            line: 12,
            column: 5,
          },
          frame: { name: 'schedule', line: 12, column: 5 },
          facts: [],
          debuggerSnapshot: {
            frames: [
              {
                line: 12,
                column: 5,
                source: { name: 'src/jobs.ts', hash: replayHash, line: 12 },
              },
            ],
            variables: [],
          },
        },
        {
          type: 'result',
          sequence: 4,
          elapsedMs: 900,
          exitCode: 0,
          signal: null,
          outputTail: '',
        },
      ]
      const replayLearning = {
        content: {
          question: 'How does the scheduler delay a job?',
          title:
            'How the job scheduler delays a job until its timer fires and then runs it exactly once',
          summary:
            'The test schedules a job and checks that it runs after its timer.',
          participants: [
            { id: 'test', label: 'Job test' },
            { id: 'scheduler', label: 'schedule' },
            { id: 'timer', label: 'Timer' },
          ],
          steps: [
            {
              id: 'read',
              from: 'test',
              to: 'scheduler',
              label: 'Read the delay',
              explanation: 'The stop shows the delay of 5,000 ms.',
              evidence: 'observed',
              reference: { type: 'stop', sequence: 3, sourceHash: replayHash },
            },
            {
              id: 'keep',
              from: 'scheduler',
              to: 'timer',
              label: 'Keep the timer',
              explanation: 'The scheduler keeps the timer it created.',
              evidence: 'source-derived',
              reference: { type: 'stop', sequence: 3, sourceHash: replayHash },
            },
            {
              id: 'verdict',
              from: 'timer',
              to: 'test',
              label: 'Pass',
              explanation: 'The job ran after its timer, so the test passed.',
              evidence: 'observed',
              reference: { type: 'result', sequence: 4 },
            },
          ],
        },
        positions: [
          { stepId: 'read', elapsedMs: 420, sequence: 3 },
          { stepId: 'keep', elapsedMs: 420, sequence: 3 },
          { stepId: 'verdict', elapsedMs: 900, sequence: 4 },
        ],
      }
      const replaySection = {
        status:
          'Test passed · exit code 0 · capture complete · 1 of 1 stops explained',
        pointer: 'Output up to this moment is in the Application pane.',
        applicationClosed: false,
        sameMomentStepIds: [],
        stepActions: {
          read: 'Inspect stop 1 · 0.42 s',
          keep: 'Inspect stop 1 · 0.42 s',
          verdict: 'Inspect result · 0.90 s',
        },
        events: 'Events (4)',
        verdict: 'Test passed · exit code 0',
        // The whole range is one unrecorded span; the verified stop at 0.42 s is a tick (PR-B2, Design 4).
        timeline: {
          startMs: 100,
          endMs: 900,
          gaps: [{ startMs: 100, endMs: 900 }],
          recordedPoints: [420],
        },
      }
      const notRecordedLine = 'Source and debugger not recorded at this moment.'
      /** The Study message of the job scheduler's test replay at one selected event. */
      const testReplayAt = (
        position,
        section,
        mode = 'paused',
        positionMs = 0,
      ) => ({
        ...nodeReader,
        nodeHistoryEventCount: 4,
        nodeHistory: {
          header: { studyId: 'job-study' },
          status: 'complete',
          entries: replayEntries,
        },
        nodeHistoryLearningSummary: replayLearning,
        nodeHistoryPosition: position,
        nodeHistorySection: { ...replaySection, ...section },
        nodeHistoryPlayback: {
          mode,
          sequence: position.sequence,
          positionMs,
          startMs: 100,
          endMs: 900,
          loading: false,
          // The host's whole-history first and last events (Cycle 0051, DS-C).
          firstSequence: 1,
          lastSequence: 4,
        },
      })
      const atFirstOutput = testReplayAt(
          { sequence: 1, eventIndex: 0 },
          {
            position: 'Output · 0.10 s',
            notRecorded: notRecordedLine,
            previousStop: false,
            nextStop: true,
          },
          'paused',
          100,
        ),
        atStop = testReplayAt(
          {
            sequence: 3,
            eventIndex: 2,
            sourceAvailable: true,
            debuggerAvailable: true,
          },
          {
            position: 'Stop 1 of 1 · 0.42 s',
            explanation: 'The stop shows the delay of 5,000 ms.',
            selectedStepId: 'read',
            sameMomentStepIds: ['keep'],
            previousStop: false,
            nextStop: false,
          },
          'paused',
          420,
        ),
        atResult = testReplayAt(
          { sequence: 4, eventIndex: 3 },
          {
            position: 'Result · Test passed · exit code 0 · 0.90 s',
            explanation: 'The job ran after its timer, so the test passed.',
            notRecorded: notRecordedLine,
            selectedStepId: 'verdict',
            previousStop: true,
            nextStop: false,
          },
          'paused',
          900,
        )
      /** Reads the section's lines, the step marked current and the steps marked as the same recorded moment. */
      const replaySectionLines = () =>
        page.evaluate(() => ({
          position: document.getElementById('node-history-position')
            .textContent,
          explanation: document.getElementById('node-history-explanation')
            .textContent,
          notRecorded: document.getElementById('node-history-not-recorded')
            .textContent,
          current: Array.from(
            document.querySelectorAll(
              '#node-learning-steps [data-node-step][aria-current="true"]',
            ),
            (control) => control.dataset.nodeStep,
          ),
          sameMoment: Array.from(
            document.querySelectorAll(
              '#node-learning-steps .same-moment:not([hidden])',
            ),
            (note) =>
              note.parentElement.querySelector('[data-node-step]').dataset
                .nodeStep,
          ),
          stepControls: document.querySelectorAll(
            '#node-learning-steps [data-node-step]',
          ).length,
        }))
      // Act: the replay opens on its first output, then shows the stop and the result.
      await page.setViewportSize({ width: 600, height: 800 })
      await publish(atFirstOutput)
      const firstOutputLines = await replaySectionLines()
      await publish(atStop)
      const stopLines = await replaySectionLines()
      await publish(atResult)
      const resultLines = await replaySectionLines()
      // Assert
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=the section shows each moment's locator, explanation and not-recorded line, marks exactly the selected step current and names the other steps of its moment as the same recorded moment; fails_when=a moment shows another moment's line, two steps read as current, or the same-moment note names the wrong step; why_new=PR-B1 (Design 8, DS21) draws the summary through the shared renderer with a selected step per event; seam=none; no_claim=how the host chooses the step (projectNodeTestSection's tests) (stand-ins: the Study messages of the job scheduler's replay at three moments)
      cases.push({
        name: 'a test replay section shows each moment’s locator, explanation and not-recorded line, marks exactly the selected step current and names the other steps of its moment (Design 8)',
        actual: { firstOutputLines, stopLines, resultLines },
        passed:
          JSON.stringify({ firstOutputLines, stopLines, resultLines }) ===
          JSON.stringify({
            firstOutputLines: {
              position: 'Output · 0.10 s',
              explanation: '',
              notRecorded: notRecordedLine,
              current: [],
              sameMoment: [],
              stepControls: 3,
            },
            stopLines: {
              position: 'Stop 1 of 1 · 0.42 s',
              explanation: 'The stop shows the delay of 5,000 ms.',
              notRecorded: '',
              current: ['read'],
              sameMoment: ['keep'],
              stepControls: 3,
            },
            resultLines: {
              position: 'Result · Test passed · exit code 0 · 0.90 s',
              explanation: 'The job ran after its timer, so the test passed.',
              notRecorded: notRecordedLine,
              current: ['verdict'],
              sameMoment: [],
              stepControls: 3,
            },
          }),
      })
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=an interrupted or partial test replay shows why its capture ended on its own line under the status, and the line takes no room (it is not displayed) when the capture has no reason; fails_when=the reason never reaches the page (the regression of PR-B1), it is shown for a complete capture, or the empty line keeps its margin; why_new=F130: the section lost the old status line's reason; seam=none; no_claim=how the host words the reason (projectNodeTestSection's tests) (stand-ins: the Study messages the host posts)
      // Arrange
      const readCaptureReason = () =>
        page.evaluate(() => {
          const line = document.getElementById('node-history-capture-reason')
          return {
            text: line.textContent,
            displayed: getComputedStyle(line).display !== 'none',
          }
        })
      // Act
      await publish(
        testReplayAt(
          { sequence: 1, eventIndex: 0 },
          {
            captureReason:
              'Capture interrupted: Interrupted test replay after its verified prefix: Error: EIO',
          },
          'paused',
          100,
        ),
      )
      const interruptedReason = await readCaptureReason()
      await publish(atFirstOutput)
      const completeReason = await readCaptureReason()
      // Assert
      cases.push({
        name: 'an interrupted test replay shows why its capture ended under the status, and a complete one shows no such line',
        actual: { interruptedReason, completeReason },
        passed:
          JSON.stringify({ interruptedReason, completeReason }) ===
          JSON.stringify({
            interruptedReason: {
              text: 'Capture interrupted: Interrupted test replay after its verified prefix: Error: EIO',
              displayed: true,
            },
            completeReason: { text: '', displayed: false },
          }),
      })
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=the test replay's slider showing the whole recorded range as one unrecorded span with a tick at each verified stop and the catalog legend, and nothing for a one-event history; fails_when=the section's timeline is not drawn by the shared coverage drawing, the legend differs, or a one-event history shows a mark; why_new=Design 8's remaining part (gap mark at the first output), red first on the build without the shared drawing; seam=none; no_claim=native pixels or the browser transport (its golden DOM case)
      // Arrange: the replay at its first output, then a replay of one event, which has nothing to mark.
      await publish(atFirstOutput)
      const readCoverage = () =>
        page.evaluate(() => {
          const strip = document.getElementById('history-coverage')
          return {
            hidden: strip.hidden,
            gaps: strip.querySelectorAll('.history-gap').length,
            stops: strip.querySelectorAll('.history-stop').length,
            gapWidth: strip.querySelector('.history-gap')?.style.width ?? '',
            stopLeft: strip.querySelector('.history-stop')?.style.left ?? '',
            legend: document.getElementById('history-coverage-label')
              .textContent,
            name: strip.getAttribute('aria-label'),
            // The strip is drawn inside the slider's track, below the slider.
            insideTrack: Boolean(strip.closest('.timeline-track')),
            height: Math.round(strip.getBoundingClientRect().height),
          }
        })
      // Act
      const firstOutputCoverage = await readCoverage()
      // A history of exactly one event: its events, count and range are the event's alone, and its section has no timeline (F160).
      const fourEventReplay = testReplayAt(
        { sequence: 1, eventIndex: 0 },
        { timeline: undefined, previousStop: false, nextStop: false },
        'paused',
        100,
      )
      await publish({
        ...fourEventReplay,
        nodeHistoryEventCount: 1,
        nodeHistory: {
          ...fourEventReplay.nodeHistory,
          entries: replayEntries.slice(0, 1),
        },
        nodeHistoryPlayback: {
          ...fourEventReplay.nodeHistoryPlayback,
          startMs: 100,
          endMs: 100,
        },
      })
      const oneEventCoverage = await readCoverage()
      // Assert
      cases.push({
        name: 'the test replay’s first output shows its gap mark and a tick at the verified stop under the name of the unrecorded interval, and a history without a span shows no mark',
        actual: { firstOutputCoverage, oneEventCoverage },
        passed:
          JSON.stringify({ firstOutputCoverage, oneEventCoverage }) ===
          JSON.stringify({
            firstOutputCoverage: {
              hidden: false,
              gaps: 1,
              stops: 1,
              gapWidth: '100%',
              stopLeft: '40%',
              legend: 'Unrecorded interval',
              name: '1 unrecorded interval: 0.10 s–0.90 s; 1 recorded stop: 0.42 s',
              insideTrack: true,
              height: 6,
            },
            oneEventCoverage: {
              hidden: true,
              gaps: 0,
              stops: 0,
              gapWidth: '',
              stopLeft: '',
              legend: '',
              name: 'Unrecorded intervals not known',
              insideTrack: true,
              height: 0,
            },
          }),
      })
      // Value: protects=a test replay's open putting its summary in view from its top once (the section follows the summary's title in region 2, Cycle 0051, DS-B), while the learner's later scroll is left alone and the next open scrolls again; fails_when=the message's scroll token is ignored, is honoured at every message (the learner cannot scroll away), the next open does not scroll, or the open scrolls the title out of sight; why_new=F156 (the test replay section started far below the article), changed in Cycle 0051 (moves with D8, F123): the article's controls follow the summary now; seam=none; no_claim=where the host places the pane (the native check)
      // Arrange: a short pane (240 px) scrolled to the end of the page, as a learner who read the event list leaves it.
      const shortPaneHeight = 240
      await page.setViewportSize({ width: 600, height: shortPaneHeight })
      let scrollBeforeOpen,
        scrollAtOpen,
        scrollAfterLearnerScroll,
        scrollAtNextOpen
      try {
        await publish(atFirstOutput)
        const scrollToEnd = () =>
          page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
        const scrolled = () => page.evaluate(() => Math.round(scrollY))
        await scrollToEnd()
        scrollBeforeOpen = await scrolled()
        // Act
        await publish({ ...atFirstOutput, nodeHistoryScrollToken: 11 })
        scrollAtOpen = await scrolled()
        // The learner scrolls to the middle of the page: a scroll at its very end would follow a change of the page's height.
        await page.evaluate(() => window.scrollTo(0, 300))
        const learnersScroll = await scrolled()
        await publish({ ...atFirstOutput, nodeHistoryScrollToken: 11 })
        scrollAfterLearnerScroll = (await scrolled()) - learnersScroll
        await publish({ ...atFirstOutput, nodeHistoryScrollToken: 12 })
        scrollAtNextOpen = await scrolled()
      } finally {
        // The next cases need the 800 px pane even when a step above threw.
        await page.setViewportSize({ width: 600, height: 800 })
      }
      // Assert
      cases.push({
        name: 'a test replay’s open shows its summary from the top once, and a later message of the same open leaves the learner’s scroll alone',
        actual: {
          scrollBeforeOpen,
          scrollAtOpen,
          scrollAfterLearnerScroll,
          scrollAtNextOpen,
        },
        passed:
          scrollBeforeOpen > 0 &&
          scrollAtOpen === 0 &&
          // The same open's later message leaves the learner's own scroll where the learner put it.
          scrollAfterLearnerScroll === 0 &&
          scrollAtNextOpen === 0,
      })
      // Value: protects=a test replay's open token surviving a message that names no section yet, so the open shows the summary from its top once the section arrives; fails_when=the token is spent on a message without the section and the open never scrolls (F371); why_new=F371, the F156 case sends its token with the section already shown; changed in Cycle 0051 (moves with D8, F123): the open shows the summary from its top; seam=none; no_claim=when the host sends the section (studyWorkspace tests)
      // Arrange: the 240 px pane scrolled to the end, the replay selected but its section not worded yet.
      await page.setViewportSize({ width: 600, height: shortPaneHeight })
      let scrollWithoutSection, scrollWhenSectionArrives
      try {
        await publish(atFirstOutput)
        await page.evaluate(() =>
          window.scrollTo(0, document.body.scrollHeight),
        )
        await publish({
          ...atFirstOutput,
          nodeHistorySection: undefined,
          nodeHistoryScrollToken: 21,
        })
        scrollWithoutSection = await page.evaluate(() => Math.round(scrollY))
        // Act
        await publish({ ...atFirstOutput, nodeHistoryScrollToken: 21 })
        scrollWhenSectionArrives = await page.evaluate(() =>
          Math.round(scrollY),
        )
      } finally {
        await page.setViewportSize({ width: 600, height: 800 })
      }
      // Assert
      cases.push({
        name: 'a test replay’s open token that arrives before its section is worded shows the summary from its top once the section arrives',
        actual: { scrollWithoutSection, scrollWhenSectionArrives },
        passed: scrollWithoutSection > 0 && scrollWhenSectionArrives === 0,
      })
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=a closed Application pane is named in the test replay section with a way back: the row with Show recorded output appears, its click asks the host for the pane (`focus-app`), and the row goes once the pane is back; fails_when=the row stays hidden while the pane is closed, the button sends another action (`arrange`, which could not bring the pane back), or the row stays after the pane is back; why_new=Step 9 pass 1b's QA critical (Show recorded output could not bring the pane back) and pass 2's testing review: no DOM case showed the row or clicked it; seam=none; no_claim=that the host builds the pane again, which studyWorkspaceTestReplayOutput.test.ts proves
      // Arrange: the stop of the replay while the learner has closed the Application pane.
      const paneClosedLine = 'The Application pane is closed.'
      await publish(
        testReplayAt(
          atStop.nodeHistoryPosition,
          {
            ...atStop.nodeHistorySection,
            applicationClosed: true,
            pointer: paneClosedLine,
          },
          'paused',
          420,
        ),
      )
      const whenClosed = await page.evaluate(() => ({
        rowShown: !document.getElementById('node-history-closed').hidden,
        pointer: document.getElementById('node-history-pointer').textContent,
      }))
      await page.evaluate(() => {
        window.sent = []
      })
      // Act
      await page.locator('#node-history-closed button').click()
      const sentOnClick = await page.evaluate(() =>
        window.sent
          .filter((message) => message.type === 'action')
          .map((message) => message.action),
      )
      await publish(atStop)
      const rowShownWhenBack = await page.evaluate(
        () => !document.getElementById('node-history-closed').hidden,
      )
      // Assert
      cases.push({
        name: 'a closed Application pane is named in the test replay section, Show recorded output asks for it again, and the row goes once the pane is back (DS7)',
        actual: { whenClosed, sentOnClick, rowShownWhenBack },
        passed:
          JSON.stringify({ whenClosed, sentOnClick, rowShownWhenBack }) ===
          JSON.stringify({
            whenClosed: { rowShown: true, pointer: paneClosedLine },
            sentOnClick: ['focus-app'],
            rowShownWhenBack: false,
          }),
      })
      // Arrange: the keyboard alone, from the opened replay (DS17): a step's title in the list of all steps, Next stop, Previous stop, End on the slider (the last event, C2) and Pause.
      await publish(atFirstOutput)
      await page.evaluate(() => {
        window.sent = []
      })
      // Act: the list of all steps is open from the start.
      await page.locator('#node-learning-steps [data-node-step="keep"]').focus()
      await page.keyboard.press('Enter')
      await page.locator('#next-moment').focus()
      await page.keyboard.press('Enter')
      await publish(atResult)
      await page.locator('#previous-moment').focus()
      await page.keyboard.press('Enter')
      await publish(atStop)
      await page.locator('#playhead').focus()
      await page.keyboard.press('End')
      await publish(
        testReplayAt(
          atStop.nodeHistoryPosition,
          atStop.nodeHistorySection,
          'playing',
          420,
        ),
      )
      await page.locator('#playback-toggle').focus()
      await page.keyboard.press('Enter')
      const keyboardRequests = await page.evaluate(() =>
        window.sent
          .filter((message) => message.type.startsWith('node-history'))
          .map(({ type, sequence, stepId, direction, unit, action }) => ({
            type,
            sequence,
            stepId,
            direction,
            unit,
            action,
          })),
      )
      // Assert
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=the keyboard alone selects a step of the stop in the list of all steps, moves by Next stop and Previous stop, seeks and pauses, each press sending the one request the control names; fails_when=a control cannot be pressed by keyboard or sends another request; why_new=PR-B1 (Design 8, DS17) rebuilt the transport and the summary; seam=none; no_claim=the host's answer to each request and the Application pane's output region (the next case reaches it)
      cases.push({
        name: 'the keyboard alone selects a step of the stop in the list of all steps, moves by Next stop and Previous stop, selects the last event by End and pauses a test replay (Design 8)',
        actual: keyboardRequests,
        passed:
          JSON.stringify(keyboardRequests) ===
          JSON.stringify([
            { type: 'node-history-event', sequence: 3, stepId: 'keep' },
            { type: 'node-history-step', direction: 'next', unit: 'stop' },
            { type: 'node-history-step', direction: 'previous', unit: 'stop' },
            // End on the shared slider selects the history's last event by its sequence (Cycle 0051, C2).
            { type: 'node-history-event', sequence: 4 },
            { type: 'node-history-playback', action: 'pause' },
          ]),
      })
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=the keyboard's whole path through a test replay (DS17): Open the replay from Saved studies (the list's own key handling is the browser's), then Step details, a step, Next stop, Previous stop, a seek and Pause in the Study pane, and then the Application pane's output region, which the first Tab of the document reaches and a page key scrolls; fails_when=choosing the replay by keyboard asks the host for another entry or nothing, a step of the path is not reached by Tab presses (a control outside the tab order passes a script focus, F295), or the output region is no tab stop, has no name or does not scroll by keyboard; why_new=F122 (AC13 path): the keyboard case began after Open and never reached the output region; seam=none; no_claim=the host's answer to each request (the workspace tests) (stand-ins: the pane's sent messages and a document of the Application pane in a page of its own)
      // Arrange: a saved replay listed in Saved studies and none opened.
      const savedReplays = [
          {
            id: 'job-study',
            savedAt: '2026-10-22T06:00:00.000Z',
            profile: 'node-test',
            format: 'node-test-history',
            outcome:
              'Test replay · Test passed · exit code 0 · capture complete · 1 of 1 stops explained',
            metadata: 'validated',
          },
          {
            id: 'other-replay',
            savedAt: '2026-10-21T06:00:00.000Z',
            profile: 'node-test',
            format: 'node-test-history',
            outcome:
              'Test replay · Test failed · exit code 1 · capture complete · 0 of 1 stops explained',
            metadata: 'validated',
          },
        ],
        savedReplayCatalog = [
          { studyId: 'job-study' },
          { studyId: 'other-replay' },
        ]
      await publish({
        ...options.message,
        revision: revisionAt(5),
        studies: savedReplays,
        nodeHistoryCatalog: savedReplayCatalog,
      })
      // The replay chosen below, at a moment: Saved studies still lists both replays, and the history shown is the chosen one (F306).
      const openedAt = (at) => ({
        ...at,
        studies: savedReplays,
        nodeHistoryCatalog: savedReplayCatalog,
        nodeHistory: { ...at.nodeHistory, header: { studyId: 'other-replay' } },
      })
      await page.evaluate(() => {
        window.sent = []
      })
      // Act: Open by keyboard, then the path inside the Study pane.
      await page.locator('#studies').focus()
      const sentHistory = () =>
        page.evaluate(() =>
          window.sent
            .filter((message) => message.type === 'node-history')
            .map(({ type, studyId }) => ({ type, studyId })),
        )
      // The native list's own key handling is the browser's (it opens a popup on some systems); the choice is made as the list reports it.
      await page.selectOption('#studies', 'other-replay')
      const openRequests = await sentHistory()
      const reachableControls = {},
        listedWhileOpen = []
      for (const [name, selector, at] of [
        [
          'stepDetails',
          '#node-learning-steps-details > summary',
          atFirstOutput,
        ],
        ['nextStop', '#next-moment', atFirstOutput],
        ['previousStop', '#previous-moment', atResult],
        ['playhead', '#playhead', atStop],
        ['pause', '#playback-toggle', atStop],
      ]) {
        await publish(openedAt(at))
        listedWhileOpen.push({
          listed: await page
            .locator('#studies option')
            .evaluateAll((choices) => choices.map((choice) => choice.value)),
          chosen: await page.locator('#studies').inputValue(),
        })
        // The press count that reaches the control by Tab from the replay chooser (0 when it is outside the tab order or beyond the limit), never a script focus: a control with tabindex -1 or one that is hidden is not reached (F295).
        await page.locator('#studies').focus()
        let presses = 0
        for (let press = 1; press <= 120 && presses === 0; press++) {
          await page.keyboard.press('Tab')
          if (
            await page.evaluate(
              (selector) =>
                document.activeElement === document.querySelector(selector),
              selector,
            )
          )
            presses = press
        }
        reachableControls[name] = presses > 0
      }
      // Act: the output region of the Application pane, from the first Tab of its document.
      const outputPage = await page.context().newPage()
      await outputPage.setViewportSize({ width: 760, height: 360 })
      await outputPage.goto(options.url)
      await outputPage.evaluate(() => {
        window.savedState = undefined
        window.acquireVsCodeApi = () => ({
          getState: () => window.savedState,
          setState(state) {
            window.savedState = state
          },
          postMessage: () => {},
        })
      })
      await outputPage.setContent(options.html.application)
      // The result's view holds enough lines to scroll.
      await outputPage.evaluate((view) => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'node-history-output',
              generation: 2,
              view: { ...view, generation: 2 },
            },
          }),
        )
      }, options.testReplayViews.result)
      await outputPage.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      await outputPage.keyboard.press('Tab')
      const outputRegion = await outputPage.evaluate(() => {
        const region = document.getElementById('test-output')
        region.scrollTop = 0
        return {
          focused: document.activeElement === region,
          role: region.getAttribute('role'),
          named: Boolean(region.getAttribute('aria-label')),
        }
      })
      await outputPage.keyboard.press('PageDown')
      // The browser scrolls a key press smoothly: wait for the scroll itself, bounded, never a fixed time (F312); the case reads the outcome either way.
      await outputPage
        .waitForFunction(
          () => document.getElementById('test-output').scrollTop > 0,
          undefined,
          { timeout: 5_000 },
        )
        .catch(() => undefined)
      const outputScrolledByKey = await outputPage.evaluate(
        () => document.getElementById('test-output').scrollTop > 0,
      )
      await outputPage.close()
      // Assert
      cases.push({
        name: 'the keyboard reaches a test replay from Open through Step details, Next stop, Previous stop, a seek and Pause to the Application pane’s output region (DS17)',
        actual: {
          openRequests,
          listedWhileOpen,
          reachableControls,
          outputRegion,
          outputScrolledByKey,
        },
        passed:
          JSON.stringify(openRequests) ===
            JSON.stringify([
              { type: 'node-history', studyId: 'other-replay' },
            ]) &&
          listedWhileOpen.every(
            ({ listed, chosen }) =>
              listed.includes('job-study') &&
              listed.includes('other-replay') &&
              chosen === 'other-replay',
          ) &&
          Object.values(reachableControls).every(Boolean) &&
          outputRegion.focused &&
          outputRegion.role === 'region' &&
          outputRegion.named &&
          outputScrolledByKey,
      })
      // Arrange: the section's four move buttons with a replay saved and none chosen, then at three moments of the replay (DS12): the stop buttons follow the stops around the selected event, the event buttons its place among the events.
      /** Reads which of the section's move buttons the learner can press. */
      const enabledMoves = () =>
        page.evaluate(() =>
          Object.fromEntries(
            [
              ['previousStop', 'previous-moment'],
              ['nextStop', 'next-moment'],
              ['previousEvent', 'previous-event'],
              ['nextEvent', 'next-event'],
            ].map(([move, id]) => [
              move,
              !document.getElementById(id).disabled,
            ]),
          ),
        )
      // Act
      await publish({
        ...options.message,
        revision: revisionAt(5),
        nodeHistoryCatalog: [{ studyId: 'job-study' }],
      })
      const movesWithNoReplay = await enabledMoves()
      await publish(atFirstOutput)
      const movesAtTheFirstOutput = await enabledMoves()
      await publish(atStop)
      const movesAtTheOnlyStop = await enabledMoves()
      await publish(atResult)
      const movesAtTheResult = await enabledMoves()
      // Assert
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=the section's four move buttons can be pressed only where the move exists: with no replay chosen none can; at the first output Next stop and Next event can; at the only stop, which has events on both sides, neither stop button can but both event buttons can; at the result Previous stop and Previous event can, and Next stop and Next event cannot; fails_when=a stop button is enabled where no stop lies that way (the learner's press ends in a refusal line), a button the host would honor stays disabled, the stop buttons follow the event position or the event buttons follow the stops, or a button can be pressed with no replay; why_new=PR-B1 adds the stop buttons beside the event buttons and takes their state from the host's flags (DS12), and no case reads a disabled state: the keyboard case presses buttons that are enabled and the focus case reads them for a replay of one event only; seam=none; no_claim=which flags the host sends for each moment (projectNodeTestSection's tests) or what a press sends (the keyboard case) (stand-ins: the Study messages the host posts)
      cases.push({
        name: 'a test replay offers Previous stop and Next stop only where a stop lies that way and Previous event and Next event only where an event does (Design 8, DS12)',
        actual: {
          movesWithNoReplay,
          movesAtTheFirstOutput,
          movesAtTheOnlyStop,
          movesAtTheResult,
        },
        passed:
          JSON.stringify({
            movesWithNoReplay,
            movesAtTheFirstOutput,
            movesAtTheOnlyStop,
            movesAtTheResult,
          }) ===
          JSON.stringify({
            movesWithNoReplay: {
              previousStop: false,
              nextStop: false,
              previousEvent: false,
              nextEvent: false,
            },
            movesAtTheFirstOutput: {
              previousStop: false,
              nextStop: true,
              previousEvent: false,
              nextEvent: true,
            },
            movesAtTheOnlyStop: {
              previousStop: false,
              nextStop: false,
              previousEvent: true,
              nextEvent: true,
            },
            movesAtTheResult: {
              previousStop: true,
              nextStop: false,
              previousEvent: true,
              nextEvent: false,
            },
          }),
      })
      /** Counts the rendered lines of an element by the height of a one-word copy of it, so a clamp to two lines is measured as the learner sees it. */
      const renderedLines = (shownIn, selector) =>
        shownIn.evaluate((selector) => {
          const shown = document.querySelector(selector),
            probe = shown.cloneNode(false)
          probe.removeAttribute('id')
          probe.textContent = 'X'
          shown.after(probe)
          const lines = Math.round(
            shown.getBoundingClientRect().height /
              probe.getBoundingClientRect().height,
          )
          probe.remove()
          return lines
        }, selector)
      // Act: the stop's section at three widths (DS19).
      await publish(atStop)
      const studyWidths = []
      // A title that has the keyboard is shown whole.
      await page.evaluate(() => document.activeElement?.blur())
      for (const width of [320, 480, 760]) {
        await page.setViewportSize({ width, height: 720 })
        studyWidths.push({
          width,
          ...(await page.evaluate(() => {
            const diagram = document.querySelector(
              '#node-learning-sequence .sequence-diagram',
            )
            return {
              pageScrolls:
                document.documentElement.scrollWidth >
                document.documentElement.clientWidth,
              diagramFitsOrScrollsInside:
                diagram.scrollWidth <= diagram.clientWidth ||
                getComputedStyle(diagram).overflowX === 'auto',
            }
          })),
          isTitleCut: await page
            .locator('#title')
            .evaluate((title) => title.scrollHeight > title.clientHeight),
        })
      }
      await page.setViewportSize({ width: 600, height: 800 })
      await page.locator('#node-learning-steps-details').evaluate((details) => {
        details.open = false
      })
      // Assert
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=the section never widens the page at 320, 480 or 760 px, shows its title whole where it fits and lets the diagram scroll inside itself; fails_when=a long title, a wide diagram or a long event line widens the page; why_new=PR-B1 (Design 8, DS19) added the section's widths to the pane; seam=none; no_claim=native pixels (a screenshot is kept beside the result)
      cases.push({
        name: 'a test replay section at 320, 480 and 760 px has no page-level horizontal scroll, a title that is whole beside a wide pane and a sequence diagram that scrolls inside itself (Design 8)',
        actual: studyWidths,
        passed: studyWidths.every(
          (reading) =>
            !reading.pageScrolls &&
            reading.diagramFitsOrScrollsInside &&
            (reading.width <= 420 || !reading.isTitleCut),
        ),
      })
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=the test replay's learning title, clamped to two lines, follows the browser summary's title rule: a cut title is a tab stop that is shown whole while it has the keyboard focus, a title that fits is no tab stop, and the tooltip keeps the whole sentence; fails_when=a cut title can be read only from its hover tooltip, it is not shown whole on focus, or a fitting title takes a tab stop; why_new=F144 (pass 3 maintainability): a test replay's title had no tab stop; seam=none; no_claim=the Application header's test line (its case follows the Application widths)
      // Arrange: the stop's section at 320 px with a long learning title, then with its short one.
      const longTitle =
        'How the job scheduler delays a job until its timer fires and then reports the result of the test to the caller'
      const titleStop = (title) => ({
        ...atStop,
        nodeHistoryLearningSummary: {
          ...atStop.nodeHistoryLearningSummary,
          content: { ...atStop.nodeHistoryLearningSummary.content, title },
        },
      })
      const readLearningTitle = async () => ({
        tabindex: await page.locator('#title').getAttribute('tabindex'),
        lines: await renderedLines(page, '#title'),
        tooltip: await page.locator('#title').getAttribute('title'),
      })
      // Act
      await page.setViewportSize({ width: 320, height: 720 })
      await page.evaluate(() => document.activeElement?.blur())
      await publish(titleStop(longTitle))
      const clampedLearningTitle = await readLearningTitle()
      await page.locator('#title').focus()
      const focusedLearningTitle = await readLearningTitle()
      await page.evaluate(() => document.activeElement.blur())
      await publish(titleStop('Delayed job'))
      const fittingLearningTitle = await readLearningTitle()
      await page.setViewportSize({ width: 600, height: 800 })
      // Assert
      cases.push({
        name: 'a test replay’s learning title that the two-line clamp cuts is a tab stop shown whole on focus, and a title that fits is no tab stop',
        actual: {
          clampedLearningTitle,
          focusedLearningTitle,
          fittingLearningTitle,
        },
        passed:
          clampedLearningTitle.tabindex === '0' &&
          clampedLearningTitle.lines === 2 &&
          clampedLearningTitle.tooltip === longTitle &&
          focusedLearningTitle.lines > 2 &&
          // The page's title takes a lost focus, out of the tab order.
          fittingLearningTitle.tabindex === '-1' &&
          fittingLearningTitle.lines === 1,
      })
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=markup in a test replay's learning material (title, question, summary, participants, step labels and explanations) is shown as text in the Study section and never becomes an element or runs; fails_when=an agent-written `<img onerror>` or `<script>` becomes an element of the section, runs, or is dropped from the text; why_new=F124 (S3-1): the escaping was tested for the Application document only; seam=none; no_claim=the Application document (its own case) (stand-ins: a Study message with hostile learning text)
      // Arrange: a stop whose saved material holds markup in every text.
      const hostile = '<img src=x onerror="window.invented=true">'
      const hostileStop = {
        ...atStop,
        nodeHistoryLearningSummary: {
          content: {
            ...atStop.nodeHistoryLearningSummary.content,
            title: `Title ${hostile}`,
            question: `Question ${hostile}`,
            summary: `Summary <script>window.invented=true</script>`,
            participants: [
              { id: 'test', label: `Test ${hostile}` },
              { id: 'scheduler', label: 'schedule' },
            ],
            steps: atStop.nodeHistoryLearningSummary.content.steps.map(
              (step) => ({
                ...step,
                label: `${step.label} ${hostile}`,
                explanation: `${step.explanation} <b>bold</b>`,
              }),
            ),
          },
          positions: atStop.nodeHistoryLearningSummary.positions,
        },
      }
      await page.evaluate(() => {
        window.invented = undefined
      })
      // Act
      await publish(hostileStop)
      const hostileReading = await page.evaluate(() => {
        // The summary's learning material spans the section (Cycle 0051, DS-B): the title, the clamped texts, the diagram, the selected step and the titles of all steps.
        const block = document.getElementById('node-history')
        return {
          elements: block.querySelectorAll('img, script, b').length,
          invented: window.invented === true,
          title: document.getElementById('title').textContent,
          summary: document.getElementById('node-learning-summary').textContent,
          title1: block.querySelector('#node-learning-steps button')
            ?.textContent,
        }
      })
      await publish(atStop)
      // Assert
      cases.push({
        name: 'markup in a test replay’s learning material is shown as text in its Learning summary and never becomes an element',
        actual: hostileReading,
        passed:
          hostileReading.elements === 0 &&
          !hostileReading.invented &&
          hostileReading.title === `Title ${hostile}` &&
          hostileReading.summary ===
            'Summary <script>window.invented=true</script>' &&
          hostileReading.title1?.includes(hostile) === true,
      })
      // Value: protects=the shared transport a test replay uses (Cycle 0051, DS-C) stays fixed at the pane's bottom with its own scroll room, so a control of the test replay section reached by Shift+Tab (Step details, a step, the learner's choice, Events) is never scrolled under it, also with the live strip pinned above at 960 x 600 (F294), and in a short pane the transport stays fixed and scrolls inside itself; fails_when=a focused control of the section lies under the transport or the live strip, the two bars cover each other, or the transport stops being fixed in a short pane; why_new=F128 (pass 1b red team) for the removed sticky transport, changed in Cycle 0051 (moves with D8, F123): the test replay uses the browser replay's fixed transport; seam=none; no_claim=native pixels (stand-ins: the Study message of a stop at 960 x 420 px, real Shift+Tab presses)
      // Arrange: the stop's section in a short pane with Step details and the event list open, scrolled to the end.
      await page.setViewportSize({ width: 960, height: 420 })
      await publish(atStop)
      await page.evaluate(() => {
        document.getElementById('node-learning-steps-details').open = true
        document.getElementById('node-history-events-details').open = true
      })
      await publish(atStop)
      const readStickyBars = () =>
        page.evaluate(() => {
          const transport = document.getElementById('recording-transport'),
            strip = document.querySelector('.live-strip'),
            transportBox = transport.getBoundingClientRect(),
            focusedBox = document.activeElement.getBoundingClientRect()
          return {
            position: getComputedStyle(transport).position,
            transportTop: Math.round(transportBox.top),
            transportBottom: Math.round(transportBox.bottom),
            stripBottom: strip
              ? Math.round(strip.getBoundingClientRect().bottom)
              : 0,
            stripSticky: strip
              ? getComputedStyle(strip).position === 'sticky'
              : false,
            focusedId: document.activeElement.id,
            focusedInTransport: transport.contains(document.activeElement),
            focusedTop: Math.round(focusedBox.top),
            focusedBottom: Math.round(focusedBox.bottom),
            focusedInSection: document
              .getElementById('node-history')
              .contains(document.activeElement),
          }
        })
      // Act: Shift+Tab from the event list back to Step details, reading where each focused control lies.
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await page.locator('#node-history-events-details > summary').focus()
      const focusReadings = [await readStickyBars()]
      for (let press = 0; press < 12; press++) {
        await page.keyboard.press('Shift+Tab')
        const reading = await readStickyBars()
        focusReadings.push(reading)
        if (reading.focusedInTransport) break
      }
      // Act: a short pane flows the transport, a taller one pins it again, and a running study keeps the transport below its strip.
      await page.setViewportSize({ width: 960, height: 150 })
      await publish(atStop)
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      const inShortPane = await readStickyBars()
      await page.setViewportSize({ width: 960, height: 600 })
      await publish({ ...atStop, liveState: 'running' })
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      const withRunningStudy = await readStickyBars()
      // Act: with both bars pinned (the live strip and the transport at 960 x 600), Shift+Tab from the event list back toward the transport, reading each focused control's clearance (F294).
      await page.locator('#node-history-events-details > summary').focus()
      const withBothBars = [await readStickyBars()]
      for (let press = 0; press < 12; press++) {
        await page.keyboard.press('Shift+Tab')
        const reading = await readStickyBars()
        withBothBars.push(reading)
        if (reading.focusedInTransport) break
      }
      await publish({ ...atStop, liveState: undefined })
      await page.setViewportSize({ width: 600, height: 800 })
      // Assert
      // The transport stands below the section, so Shift+Tab from the event list climbs through the section into the header: the controls of the section are the ones the bars could cover.
      const scrolledBelowBothBars = withBothBars.filter(
        (reading) => reading.focusedInSection,
      )
      const scrolledBelowTransport = focusReadings.filter(
        (reading) => reading.focusedInSection,
      )
      cases.push({
        name: 'a control reached by Shift+Tab is never scrolled under the test replay’s transport fixed at the bottom, in a short pane too, and a running study keeps it clear of the live strip',
        actual: { focusReadings, inShortPane, withRunningStudy, withBothBars },
        // The shared transport is the browser replay's, fixed at the pane's bottom with its own scroll room (Cycle 0051, DS-C): a focused control lies above it.
        passed:
          scrolledBelowTransport.length >= 3 &&
          scrolledBelowTransport.every(
            (reading) =>
              reading.position === 'fixed' &&
              reading.focusedBottom <= reading.transportTop + 1,
          ) &&
          inShortPane.position === 'fixed' &&
          withRunningStudy.stripSticky &&
          withRunningStudy.transportTop >= withRunningStudy.stripBottom - 1 &&
          // Both bars pinned: the focused control lies between the strip and the transport.
          scrolledBelowBothBars.length >= 3 &&
          scrolledBelowBothBars.every(
            (reading) =>
              reading.stripSticky &&
              reading.focusedTop >= reading.stripBottom - 1 &&
              reading.focusedBottom <= reading.transportTop + 1,
          ),
      })
      // Arrange: the section's states before it has a replay or an event to show (DS7), in the pane's fixed words (the String catalog): no replay saved, replays saved and none chosen, then a replay with no event selected and no saved learning, then the same replay with its learning again.
      /** Reads the section's status and locator lines, whether it says that no learning was saved, and what of the replay's diagram and steps is drawn. */
      const sectionReading = () =>
        page.evaluate(() => {
          const noMaterial = document.getElementById('node-history-no-material')
          return {
            status: document.getElementById('node-history-status').textContent,
            position: document.getElementById('node-history-position')
              .textContent,
            noMaterial: noMaterial.hidden ? 'hidden' : noMaterial.textContent,
            learning: document.getElementById('node-history-learning').hidden
              ? 'hidden'
              : 'shown',
            drawn:
              document.getElementById('node-learning-sequence').children
                .length +
              document.getElementById('node-learning-steps').children.length,
          }
        })
      // Act
      await publish({ ...options.message, revision: revisionAt(5) })
      const noReplaySaved = await sectionReading()
      await publish({
        ...options.message,
        revision: revisionAt(5),
        nodeHistoryCatalog: [{ studyId: 'job-study' }],
      })
      const noneChosen = await sectionReading()
      await publish(atStop)
      const withLearning = await sectionReading()
      await publish({
        ...atStop,
        nodeHistoryPosition: undefined,
        nodeHistoryPlayback: undefined,
        nodeHistoryLearningSummary: undefined,
        nodeHistorySection: {
          ...replaySection,
          previousStop: false,
          nextStop: true,
        },
      })
      const withoutSelectionAndLearning = await sectionReading()
      await publish(atStop)
      const learningAgain = await sectionReading()
      // Assert
      const withTheStop = {
        status:
          'Test passed · exit code 0 · capture complete · 1 of 1 stops explained',
        position: 'Stop 1 of 1 · 0.42 s',
        noMaterial: 'hidden',
        learning: 'shown',
        drawn: 2,
      }
      // Moves with D8 (the later region-2 composition): this Study-pane pin follows the test replay section to wherever D8 places it.
      // Value: protects=the Study pane's test replay section is never blank and never stale: it says that no replay is saved, to choose one, or to select an event, says when no learning summary was saved, and keeps no diagram or steps of the replay before it; fails_when=a state shows another's line or none, the no-learning line is missing or stays after learning returns, or a replay without learning shows the diagram of the replay before; why_new=PR-B1 reworded and moved these states (the String catalog) and no test, new or old, read any of them; seam=none; no_claim=what the host projects for each state (projectNodeTestSection's tests) or the line for a closed Application pane (stand-ins: the pane's page and the Study messages the host posts)
      cases.push({
        name: 'a test replay section says that no replay is saved, to choose one and to select an event, says when no learning summary was saved and draws no diagram of the replay before it (Design 8, DS7)',
        actual: {
          noReplaySaved,
          noneChosen,
          withLearning,
          withoutSelectionAndLearning,
          learningAgain,
        },
        passed:
          JSON.stringify({
            noReplaySaved,
            noneChosen,
            withLearning,
            withoutSelectionAndLearning,
            learningAgain,
          }) ===
          JSON.stringify({
            noReplaySaved: {
              status: 'No test replay has been saved in this workspace.',
              position: '',
              noMaterial: 'hidden',
              learning: 'hidden',
              drawn: 0,
            },
            noneChosen: {
              status:
                'Choose a test replay from Saved studies to step through its output and debugger stops.',
              position: '',
              noMaterial: 'hidden',
              learning: 'hidden',
              drawn: 0,
            },
            withLearning: withTheStop,
            withoutSelectionAndLearning: {
              status: withTheStop.status,
              position:
                'Select an event to move through the recorded test history.',
              noMaterial: 'No learning summary was saved for this test replay.',
              learning: 'hidden',
              drawn: 0,
            },
            learningAgain: withTheStop,
          }),
      })
      // Arrange: the Application pane's document of the same replay at its first output (Design 3), in a page of its own; the stand-in for the webview API records what the document tells the host (D22); the Study page stays as it is for the cases that follow.
      const applicationPage = await page.context().newPage()
      await applicationPage.setViewportSize({ width: 760, height: 360 })
      await applicationPage.goto(options.url)
      await applicationPage.evaluate(() => {
        window.sent = []
        window.acquireVsCodeApi = () => ({
          getState: () => undefined,
          setState() {},
          postMessage: (message) => window.sent.push(structuredClone(message)),
        })
      })
      await applicationPage.setContent(options.html.application)
      const twoFrames = () =>
        applicationPage.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
      await twoFrames()
      const firstOutputDocument = await applicationPage.evaluate(() => ({
        time: document.getElementById('test-output-time').textContent,
        lines: Array.from(
          document.querySelectorAll('#test-output .output-text'),
          (line) => line.textContent,
        ).length,
        firstLine: document.querySelector('#test-output .output-text')
          ?.textContent,
        endHidden: document.getElementById('test-output-end').hidden,
      }))
      // Act: the learner scrolls up, selects a line and leaves the keyboard in the output; the host then posts the result's view, and a late older one.
      await applicationPage.evaluate(() => {
        document.getElementById('test-output').scrollTop = 0
      })
      await twoFrames()
      await applicationPage.evaluate(() => {
        const output = document.getElementById('test-output')
        getSelection().selectAllChildren(
          output.querySelectorAll('.output-text')[4],
        )
        output.focus()
      })
      await applicationPage.evaluate((views) => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'node-history-output',
              generation: 2,
              view: views.result,
            },
          }),
        )
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'node-history-output',
              generation: 1,
              view: views.first,
            },
          }),
        )
      }, options.testReplayViews)
      await twoFrames()
      const afterUpdate = await applicationPage.evaluate(() => {
        const output = document.getElementById('test-output')
        return {
          scrollTop: output.scrollTop,
          selection: getSelection().toString(),
          focused: document.activeElement?.id,
          lines: output.querySelectorAll('.output-line').length,
          stderrMarks: output.querySelectorAll('.stderr-mark').length,
          end: document.getElementById('test-output-end').textContent,
          time: document.getElementById('test-output-time').textContent,
          jumpShown: !document.getElementById('test-output-jump').hidden,
        }
      })
      // Act: Jump to latest by keyboard.
      await applicationPage.locator('#test-output-jump').focus()
      await applicationPage.keyboard.press('Enter')
      await twoFrames()
      const afterJump = await applicationPage.evaluate(() => {
        const output = document.getElementById('test-output')
        return {
          atEnd:
            output.scrollHeight - output.scrollTop - output.clientHeight <= 2,
          jumpShown: !document.getElementById('test-output-jump').hidden,
          focused: document.activeElement?.id,
          follow: window.sent
            .filter((message) => message.type === 'node-history-output-state')
            .at(-1)?.follow,
        }
      })
      // Assert
      // Value: protects=the Application document shows only the output up to its moment, and an in-place update to the result keeps the learner's scroll position, text selection and focus, ignores an older view and returns to the end with Jump to latest; fails_when=an update rewrites the page (the selection or focus is lost), an older view overwrites a newer one, or the end cannot be reached again; why_new=PR-B1 (Design 8, EN3) posts each later moment into one document; seam=none; no_claim=VS Code's webview (stand-ins: the page's message event and a stub of the webview API)
      cases.push({
        name: 'the Application document of a test replay shows only the output up to its moment, and an in-place update to the result keeps the learner’s scroll position, selection and focus, ignores an older view and returns to the end with Jump to latest (Design 8)',
        actual: { firstOutputDocument, afterUpdate, afterJump },
        passed:
          JSON.stringify({ firstOutputDocument, afterUpdate, afterJump }) ===
          JSON.stringify({
            firstOutputDocument: {
              time: 'Recorded test output · 0.10 s',
              lines: 40,
              firstLine: 'RUN src/jobs.test.ts',
              endHidden: true,
            },
            afterUpdate: {
              scrollTop: 0,
              selection: 'job 4 scheduled',
              focused: 'test-output',
              lines: 41,
              stderrMarks: 1,
              end: 'Test passed · exit code 0',
              time: 'Recorded test output · 0.90 s',
              jumpShown: true,
            },
            afterJump: {
              atEnd: true,
              jumpShown: false,
              focused: 'test-output',
              follow: true,
            },
          }),
      })
      // Act: the Application document at three widths (DS19).
      const applicationWidths = []
      for (const width of [320, 480, 760]) {
        await applicationPage.setViewportSize({ width, height: 360 })
        applicationWidths.push({
          width,
          pageScrolls: await applicationPage.evaluate(
            () =>
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          ),
          testLines: await renderedLines(applicationPage, '#test-output-test'),
        })
      }
      // Act: the host posts two views of a long recorded output, 32,768 one-character lines, the second without the first line and with one more (EN3: the update matches lines by their number in time linear in the lines).
      const longUpdate = await applicationPage.evaluate(async () => {
        const frames = () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          )
        const lines = Array.from({ length: 32768 }, (_, index) => ({
          channel: 'stdout',
          text: String(index % 10),
          number: index + 1000,
        }))
        const view = {
          time: 'Recorded test output · 0.90 s',
          test: 'src/jobs.test.ts',
          name: 'Recorded test output · src/jobs.test.ts · 0.90 s',
          region: 'Recorded test output up to 0.90 s',
        }
        const post = (generation, shown) =>
          window.dispatchEvent(
            new MessageEvent('message', {
              data: {
                type: 'node-history-output',
                generation,
                view: { ...view, generation, lines: shown },
              },
            }),
          )
        post(10, lines)
        await frames()
        const started = performance.now()
        post(11, [
          ...lines.slice(1),
          { channel: 'stdout', text: 'last', number: 33768 },
        ])
        await frames()
        const elapsed = performance.now() - started
        return {
          // gstack-timing-ok: the bound guards a hang, not a speed: the earlier per-line lookup took 3.5 s and this update 61 ms on the Mac, so 1 s keeps a wide margin each way.
          underASecond: elapsed < 1000,
          lines: document.querySelectorAll('#test-output .output-line').length,
          last: document.querySelector('#test-output .output-line:last-child')
            ?.textContent,
        }
      })
      // Assert
      // Value: protects=an in-place update of the longest recorded output (32,768 one-character lines, then one line dropped and one added) matches lines by their number and takes under a second; fails_when=the update rebuilds the output or matches lines in quadratic time, so Play on a long output stalls the pane; why_new=PR-B1 (EN3): the update path is new and its cost is bounded by this case; seam=the page's performance clock; no_claim=the speed of another machine (the bound is a second, not a benchmark)
      cases.push({
        name: 'an in-place update of a recorded test output of 32,768 lines takes less than a second in the Application pane (Design 8, EN3)',
        actual: longUpdate,
        passed:
          longUpdate.underASecond &&
          longUpdate.lines === 32768 &&
          longUpdate.last === 'last\n',
      })
      // Arrange: Application documents the way the editor loads them, each in a page of its own (a webview loads a new document in a fresh page), with a stand-in for the webview API that records what the document tells the host.
      /** Waits two frames, so a view queued for the next frame is drawn and the layout has settled. */
      const settleFrames = (target) =>
        target.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
      /** Opens an Application document in a fresh page; `prepare` runs in the page before the document is set. */
      const openApplication = async (html, prepare) => {
        const documentPage = await page.context().newPage()
        await documentPage.setViewportSize({ width: 760, height: 360 })
        await documentPage.goto(options.url)
        await documentPage.evaluate(() => {
          window.sent = []
          window.acquireVsCodeApi = () => ({
            // State an earlier document of the replay left in the webview: the document must not read it (D22).
            getState: () => window.priorState,
            setState() {},
            postMessage: (message) =>
              window.sent.push(structuredClone(message)),
          })
        })
        if (prepare) await documentPage.evaluate(prepare)
        await documentPage.setContent(html)
        await settleFrames(documentPage)
        return documentPage
      }
      /** Posts a message into a document as the host does. */
      const postToDocument = (target, data) =>
        target.evaluate(
          (message) =>
            window.dispatchEvent(
              new MessageEvent('message', { data: message }),
            ),
          data,
        )
      /** Reads where a document stands: its header time, whether it is at the end of the output, whether Jump to latest shows, the first line in view with how far its top is above the region's, the last reported state and the scroll position. */
      const readDocument = (target) =>
        target.evaluate(() => {
          const output = document.getElementById('test-output')
          const regionTop = output.getBoundingClientRect().top
          const firstInView = Array.from(output.children).find(
            (line) => line.getBoundingClientRect().bottom > regionTop,
          )
          const reports = window.sent.filter(
            (message) => message.type === 'node-history-output-state',
          )
          return {
            time: document.getElementById('test-output-time').textContent,
            atEnd:
              output.scrollHeight - output.scrollTop - output.clientHeight <= 2,
            jumpShown: !document.getElementById('test-output-jump').hidden,
            firstLine: Number(firstInView?.dataset.line),
            offsetPx: Math.round(
              regionTop - firstInView.getBoundingClientRect().top,
            ),
            lastReport: reports.at(-1) && {
              follow: reports.at(-1).follow,
              anchorLine: reports.at(-1).anchor?.line,
            },
            reportCount: reports.length,
            scrollTop: output.scrollTop,
          }
        })
      /** Gives the document's HTML another reading of the learner, as the host writes a document of the same replay. */
      const withReading = (html, reading) =>
        html.replace(
          '"reading":{"follow":true}',
          `"reading":${JSON.stringify(reading)}`,
        )
      const learnerScrolledTo = (target, top) =>
        target.evaluate((scrollTop) => {
          document.getElementById('test-output').scrollTop = scrollTop
        }, top)
      // Arrange: a workspace that saved only server replays and has none selected waits in the server catalog's words, never as a test (a Study pane change, Cycle 0059 pt3).
      await publish({
        ...options.message,
        revision: revisionAt(5),
        nodeServerHistoryCatalog: [{ studyId: 'server-study' }],
      })
      const onlyServerReplaysSaved = await sectionReading()
      // Value: protects=the Study pane's waiting line for a workspace with only server replays saved reading the server catalog's choose-a-replay line; fails_when=it reads the test replay's line or says that no replay is saved; no_claim=the replay's own section once one is selected
      cases.push({
        name: 'a workspace with only server replays saved waits in the server catalog words',
        actual: onlyServerReplaysSaved,
        passed:
          onlyServerReplaysSaved.status ===
          'Choose a server replay from Saved studies to step through its request, output, debugger stops and response.',
      })
      // Arrange: a workspace that saved only Extension replays and has none selected waits in the Extension words, never as a test replay.
      await publish({
        ...options.message,
        revision: revisionAt(5),
        nodeExtensionHistoryCatalog: [{ studyId: 'extension-study' }],
      })
      const onlyExtensionReplaysSaved = await sectionReading()
      // Value: protects=the Study pane's waiting line for a workspace with only Extension replays saved reading the Extension catalog's choose-a-replay line; fails_when=it asks to choose a test replay; no_claim=the replay's own section once one is selected
      cases.push({
        name: 'a workspace with only Extension replays saved waits in the Extension words',
        actual: onlyExtensionReplaysSaved,
        passed:
          onlyExtensionReplaysSaved.status ===
          'Choose an Extension replay from Saved studies to step through its frames and debugger stops.',
      })
      // Arrange: a server replay's Study message and Application document, worded with the server catalog.
      const serverReplayHash = 'b'.repeat(64)
      const serverTitle =
        'How the server creates an item for POST /api/items when the name is long enough to wrap and clamp in the heading of the Learning summary'
      const serverEntries = [
        {
          type: 'result',
          sequence: 1,
          elapsedMs: 10,
          exitCode: null,
          signal: null,
          outputTail: '',
        },
        {
          type: 'stop',
          sequence: 3,
          index: 0,
          elapsedMs: 50,
          source: {
            path: 'src/handler.ts',
            hash: serverReplayHash,
            line: 2,
            column: 1,
          },
          frame: { name: 'handler', line: 2, column: 1 },
          facts: [],
          debuggerSnapshot: {
            frames: [
              {
                line: 2,
                column: 1,
                source: {
                  name: 'src/handler.ts',
                  hash: serverReplayHash,
                  line: 2,
                },
              },
            ],
            variables: [],
          },
        },
        {
          type: 'result',
          sequence: 4,
          elapsedMs: 90,
          exitCode: null,
          signal: null,
          outputTail: '',
        },
      ]
      const serverEvents = [
        { sequence: 1, heading: 'Request · 0.01 s', body: 'POST /api/items' },
        {
          sequence: 3,
          heading: 'Stop 1 · src/handler.ts:2:1 · 0.05 s',
          body: 'handler\nvalue:id: 7',
        },
        {
          sequence: 4,
          heading: 'Response 201 · application/json · 0.09 s',
          body: '{"id":7}',
        },
      ]
      const serverSection = {
        status: 'Response 201 · capture complete · 0 of 1 stops explained',
        pointer:
          'Request, response and output up to this moment are in the Application pane.',
        applicationClosed: false,
        sameMomentStepIds: [],
        stepActions: { stop: 'Inspect Stop 1 · 0.05 s' },
        events: 'Events (3)',
        verdict: 'Response 201',
        position: 'Stop 1 · 0.05 s',
        explanation: 'No saved explanation for this stop.',
        previousStop: false,
        nextStop: false,
      }
      const serverLearning = {
        content: {
          question: 'How does the server create an item?',
          title: serverTitle,
          summary: 'The handler creates the item and answers.',
          participants: [{ id: 'server', label: 'Handler' }],
          steps: [
            {
              id: 'stop',
              from: 'server',
              to: 'server',
              label: 'Stop',
              explanation: 'The handler stops at its first line.',
              evidence: 'observed',
              reference: {
                type: 'stop',
                sequence: 3,
                sourceHash: serverReplayHash,
              },
            },
          ],
        },
        positions: [{ stepId: 'stop', sequence: 3 }],
      }
      const serverReplayMessage = (withLearning, decision) => ({
        ...nodeReader,
        nodeReplayProfile: 'node-server',
        nodeHistoryEventCount: 3,
        nodeHistory: {
          header: { studyId: 'server-study' },
          status: 'complete',
          entries: serverEntries,
        },
        nodeServerEvents: serverEvents,
        nodeServerHistoryCatalog: [
          {
            studyId: 'server-study',
            title: serverTitle,
            question: 'How does the server create an item?',
          },
        ],
        ...(withLearning ? { nodeHistoryLearningSummary: serverLearning } : {}),
        ...(decision
          ? {
              nodeHistoryLearningDecision: {
                understood: true,
                at: '2026-10-28T00:00:00.000Z',
              },
            }
          : {}),
        nodeHistoryPosition: {
          sequence: 3,
          eventIndex: 1,
          sourceAvailable: true,
          debuggerAvailable: true,
        },
        nodeHistorySection: serverSection,
        nodeHistoryPlayback: {
          mode: 'paused',
          sequence: 3,
          positionMs: 50,
          startMs: 10,
          endMs: 90,
          loading: false,
          firstSequence: 1,
          lastSequence: 4,
        },
      })
      /** What the Study pane shows of a server replay: its fixed words, the replay's transport names, its event headings and every spoken word (accessible name, tooltip, value text, status region) that names a test. */
      const readServerStudy = () =>
        page.evaluate(() => {
          const element = (id) => document.getElementById(id)
          const spoken = Array.from(
            document.querySelectorAll('#node-history, #recording-transport'),
          ).flatMap((region) =>
            [region, ...region.querySelectorAll('*')].flatMap((node) => [
              node.getAttribute('aria-label'),
              node.getAttribute('title'),
              node.getAttribute('aria-valuetext'),
              node.matches('[role=status],[aria-live]')
                ? node.textContent
                : null,
            ]),
          )
          return {
            heading: element('node-history-heading').textContent,
            title: element('title').textContent,
            understanding: element('node-history-understanding-label')
              .textContent,
            understandingNote: element('node-history-understanding-state')
              .textContent,
            understood: element('node-history-understood').checked,
            sequenceLabel: element('node-learning-sequence').getAttribute(
              'aria-label',
            ),
            noMaterial: element('node-history-no-material').hidden
              ? 'hidden'
              : element('node-history-no-material').textContent,
            learning: element('node-history-learning').hidden
              ? 'hidden'
              : 'shown',
            transportStatus: element('recording-status').textContent,
            playLabel: element('playback-toggle').getAttribute('aria-label'),
            valueText: element('playhead').getAttribute('aria-valuetext'),
            readout: element('playback-position').textContent,
            playhead: element('playhead').value,
            // By this mark the shortcut list and the slider's tooltip name the keys as a server replay's.
            shortcutContext:
              element('playhead').dataset.replayProfile === 'node-server',
            events: Array.from(
              document.querySelectorAll('#node-history-events h3'),
              (heading) => heading.textContent,
            ),
            focused: document.activeElement?.id,
            strayTestWords: spoken.filter(
              (word) => typeof word === 'string' && /\btest\b/i.test(word),
            ),
          }
        })
      await publish(serverReplayMessage(false, true))
      await page.locator('#playhead').focus()
      const serverBeforeExplanation = await readServerStudy()
      // Act: the chat's explanation arrives while the replay is open.
      await publish(serverReplayMessage(true, true))
      const serverAfterExplanation = await readServerStudy()
      await page.setViewportSize({ width: 320, height: 720 })
      // The page's heading names this replay by its learning title, which stands there alone.
      const serverTitleLines = await renderedLines(page, '#title')
      await page.setViewportSize({ width: 600, height: 800 })
      // Act: the Application document at each response state, in a page of its own.
      const serverDocument = await openApplication(
        options.html.serverApplication,
      )
      const readServerDocument = () =>
        serverDocument.evaluate(() => {
          const element = (id) => document.getElementById(id)
          const stray = [...document.querySelectorAll('*')].flatMap((node) => [
            node.getAttribute('aria-label'),
            node.getAttribute('title'),
            node.tagName === 'TITLE' ||
            node.classList.contains('test-output-footer')
              ? node.textContent
              : null,
            node.tagName === 'BUTTON' ? node.textContent : null,
          ])
          return {
            requestLine: element('test-output-request-line').textContent,
            claim: element('test-output-request-claim').textContent,
            state: element('test-output-response-state').textContent,
            body: element('test-output-response-body').hidden
              ? 'hidden'
              : element('test-output-response-body').textContent,
            note: element('test-output-response-note').hidden
              ? 'hidden'
              : element('test-output-response-note').textContent,
            end: element('test-output-end').hidden
              ? 'hidden'
              : element('test-output-end').textContent,
            footer: document.querySelector('.test-output-footer').textContent,
            jump: element('test-output-jump').textContent,
            testHeaderLine: Boolean(
              document.getElementById('test-output-test'),
            ),
            strayTestWords: stray.filter(
              (word) => typeof word === 'string' && /\btest\b/i.test(word),
            ),
          }
        })
      const serverStates = {}
      serverStates.beforeResponse = await readServerDocument()
      for (const [name, key, generation] of [
        ['withResponse', 'withResponse', 2],
        ['emptyBody', 'emptyBody', 3],
        ['cutBody', 'cutBody', 4],
        ['failed', 'failed', 5],
        ['notSent', 'notSent', 6],
        ['neverAnswered', 'neverAnswered', 7],
      ]) {
        await postToDocument(serverDocument, {
          type: 'node-history-output',
          generation,
          view: options.serverReplayViews[key],
        })
        await settleFrames(serverDocument)
        serverStates[name] = await readServerDocument()
      }
      await serverDocument.setViewportSize({ width: 320, height: 360 })
      await postToDocument(serverDocument, {
        type: 'node-history-output',
        generation: 8,
        view: { ...options.serverReplayViews.withResponse, generation: 8 },
      })
      await settleFrames(serverDocument)
      const serverRequestLines = await renderedLines(
        serverDocument,
        '#test-output-request-line',
      )
      const serverRequestTitle = await serverDocument.evaluate(() => ({
        title: document.getElementById('test-output-request-line').title,
        tabStop: document
          .getElementById('test-output-request-line')
          .getAttribute('tabindex'),
        pageScrolls:
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      }))
      await serverDocument.close()
      // Assert
      // Value: protects=a server replay reads in the server catalog on every surface a learner or a screen reader meets: the heading, the understanding label and note, the sequence's group name, the transport's status, Play label, slider name and readout, the shortcut context and the event rows, with no spoken word that names a test; the response region's texts at each state (before the response, with a body, empty, cut, failed, never answered), the request claim (`Request sent by Codebook`, `Request not sent: <code>`), a long request path clamped to two lines with its whole text as tooltip and a tab stop, a long title clamped; and the explanation arriving while the replay is open keeps the playhead, the focus and the understanding; fails_when=any of those words reads as the test replay's, a response state is worded otherwise, the long path overflows the pane or loses its tooltip, or the arriving explanation resets the playhead, the focus or the understanding; why_new=Cycle 0059 task 8 (items 8 and 8a): the Study pane gained a server profile; seam=none; no_claim=the host's projection of these messages (studyWorkspaceServerReplay.test.ts) and VS Code's webview
      cases.push({
        name: 'a server replay reads in server words on the Study pane and the Application document: names, response states, clamped path and title, and an explanation that arrives while it is open keeps the playhead, the focus and the understanding (Cycle 0059 task 8)',
        actual: {
          serverBeforeExplanation,
          serverAfterExplanation,
          serverTitleLines,
          serverStates,
          serverRequestLines,
          serverRequestTitle,
        },
        passed:
          JSON.stringify({
            heading: serverAfterExplanation.heading,
            title: serverAfterExplanation.title,
            understanding: serverAfterExplanation.understanding,
            understandingNote: serverAfterExplanation.understandingNote,
            sequenceLabel: serverAfterExplanation.sequenceLabel,
            transportStatus: serverAfterExplanation.transportStatus,
            playLabel: serverAfterExplanation.playLabel,
            valueText: serverAfterExplanation.valueText,
            readout: serverAfterExplanation.readout,
            shortcutContext: serverAfterExplanation.shortcutContext,
            events: serverAfterExplanation.events,
            stray: [
              ...serverBeforeExplanation.strayTestWords,
              ...serverAfterExplanation.strayTestWords,
            ],
            noMaterialBefore: serverBeforeExplanation.noMaterial,
            learningBefore: serverBeforeExplanation.learning,
            noMaterialAfter: serverAfterExplanation.noMaterial,
            learningAfter: serverAfterExplanation.learning,
            keptPlayhead:
              serverBeforeExplanation.playhead ===
              serverAfterExplanation.playhead,
            keptFocus:
              serverBeforeExplanation.focused === 'playhead' &&
              serverAfterExplanation.focused === 'playhead',
            keptUnderstanding:
              serverBeforeExplanation.understood === true &&
              serverAfterExplanation.understood === true,
            titleLines: serverTitleLines,
          }) ===
            JSON.stringify({
              heading: 'Server replay',
              title:
                'How the server creates an item for POST /api/items when the name is long enough to wrap and clamp in the heading of the Learning summary',
              understanding: 'I understand this server history',
              understandingNote:
                'Learner marked understood · 2026-10-28T00:00:00.000Z',
              sequenceLabel: 'Server replay learning sequence',
              transportStatus: 'Server replay paused',
              playLabel: 'Play server replay',
              valueText: '0.05 s of recorded server time',
              readout: '0:00.0 / 0:00.0',
              shortcutContext: true,
              events: [
                'Request · 0.01 s',
                'Stop 1 · src/handler.ts:2:1 · 0.05 s',
                'Response 201 · application/json · 0.09 s',
              ],
              stray: [],
              noMaterialBefore:
                'No learning summary was saved for this server replay. The chat can save one with codebook_explain_node_history.',
              learningBefore: 'hidden',
              noMaterialAfter: 'hidden',
              learningAfter: 'shown',
              keptPlayhead: true,
              keptFocus: true,
              keptUnderstanding: true,
              titleLines: 2,
            }) &&
          JSON.stringify(
            Object.fromEntries(
              Object.entries(serverStates).map(([name, state]) => [
                name,
                [state.claim, state.state, state.body, state.note, state.end],
              ]),
            ),
          ) ===
            JSON.stringify({
              beforeResponse: [
                'Request sent by Codebook',
                'No response recorded yet at this moment.',
                'hidden',
                'hidden',
                'hidden',
              ],
              withResponse: [
                'Request sent by Codebook',
                'Response 201 · application/json',
                '{"id":7,"name":"pen"}',
                'hidden',
                'hidden',
              ],
              emptyBody: [
                'Request sent by Codebook',
                'Response 204 · no content type',
                'hidden',
                'Response body is empty.',
                'hidden',
              ],
              cutBody: [
                'Request sent by Codebook',
                'Response 200 · text/plain',
                'abc',
                'Body shown cut at 3 bytes.',
                'hidden',
              ],
              failed: [
                'Request sent by Codebook',
                'Request failed: ECONNREFUSED',
                'hidden',
                'hidden',
                'hidden',
              ],
              notSent: [
                'Request not sent: RUN_BUSY',
                'No response recorded yet at this moment.',
                'hidden',
                'hidden',
                'hidden',
              ],
              neverAnswered: [
                'Request sent by Codebook',
                'No response was recorded: the history ended before the server answered.',
                'hidden',
                'hidden',
                'Recording ended before the server answered.',
              ],
            }) &&
          Object.values(serverStates).every(
            (state) =>
              state.strayTestWords.length === 0 &&
              state.testHeaderLine === false &&
              state.footer ===
                'Historical server request and output. Reading it does not resend the request or restart the server.' &&
              state.jump === 'Jump to latest',
          ) &&
          serverRequestLines === 2 &&
          serverRequestTitle.title ===
            options.serverReplayViews.withResponse.request.line &&
          serverRequestTitle.tabStop === '0' &&
          serverRequestTitle.pageScrolls === false,
      })
      // Arrange: an Extension replay's Study message and Application document (Cycle 0069 task 1b): the replay header in extension words, and the recorded frame given the pane's height.
      const extensionEvents = [
        {
          sequence: 1,
          heading: 'Frame · 0.30 s',
          body: 'Recorded extension frame',
        },
        {
          sequence: 3,
          heading: 'Page stop 1 · popup.js:2 · 0.50 s',
          body: 'onClick',
        },
      ]
      await publish({
        ...serverReplayMessage(false, false),
        nodeReplayProfile: 'chrome-extension',
        nodeServerEvents: undefined,
        nodeServerHistoryCatalog: [],
        nodeExtensionEvents: extensionEvents,
        nodeExtensionHistoryCatalog: [
          {
            studyId: 'server-study',
            question: 'How does the popup add an article?',
            extensionName: 'Reading List Shelves',
            extensionVersion: '0.1.0',
            surfaceKind: 'popup',
            status: 'complete',
          },
        ],
        nodeHistorySection: {
          ...serverSection,
          status: 'Result changed · capture complete · 1 stop',
          position: 'Page stop 1 · 0.50 s',
          events: 'Events (2)',
          verdict: 'Result changed',
        },
      })
      // Act: the Study pane's words for the replay.
      const extensionStudy = await page.evaluate(() => {
        const element = (id) => document.getElementById(id)
        return {
          heading: element('node-history-heading').textContent,
          title: element('title').textContent,
          understanding: element('node-history-understanding-label')
            .textContent,
          sequenceLabel: element('node-learning-sequence').getAttribute(
            'aria-label',
          ),
          transportStatus: element('recording-status').textContent,
          playLabel: element('playback-toggle').getAttribute('aria-label'),
          events: Array.from(
            document.querySelectorAll('#node-history-events h3'),
            (heading) => heading.textContent,
          ),
        }
      })
      // Act: the Application document at a short pane (about 255 px) and a taller one, with a real 720 x 640 frame.
      const extensionDocument = await openApplication(
        options.html.extensionApplication,
      )
      const readExtensionFrame = async (height) => {
        await extensionDocument.setViewportSize({ width: 720, height })
        await extensionDocument.evaluate(async () => {
          const canvas = document.createElement('canvas')
          canvas.width = 720
          canvas.height = 640
          canvas.getContext('2d').fillRect(0, 0, 720, 640)
          const image = document.getElementById('test-output-frame-image')
          image.src = canvas.toDataURL('image/png')
          await image.decode()
        })
        await settleFrames(extensionDocument)
        return extensionDocument.evaluate(() => {
          const box = (id) =>
            document.getElementById(id).getBoundingClientRect()
          const header = box('test-output-time')
          const surface = box('test-output-test')
          return {
            imageHeight: Math.round(box('test-output-frame-image').height),
            headerOnOneLine: Math.abs(header.top - surface.top) < header.height,
            captionLines: Math.round(
              box('test-output-frame-label').height /
                parseFloat(
                  getComputedStyle(
                    document.getElementById('test-output-frame-label'),
                  ).lineHeight || '16',
                ),
            ),
            captionText: document.getElementById('test-output-frame-label')
              .textContent,
            footerShown:
              getComputedStyle(document.querySelector('.test-output-footer'))
                .display !== 'none',
            pageScrolls:
              document.documentElement.scrollHeight >
              document.documentElement.clientHeight,
          }
        })
      }
      const shortPane = await readExtensionFrame(255)
      const tallerPane = await readExtensionFrame(400)
      await extensionDocument.close()
      // Assert
      // Value: protects=an Extension replay reads in extension words on the Study pane (heading, understanding, sequence, transport, event rows) and its recorded frame keeps most of a 255 px pane (one header line, one caption line, no footer sentence) while a 400 px pane shows the footer; fails_when=a word reads as a test or server replay's, the header stacks on two lines, the frame is squeezed under 150 px in the short pane, the caption is lost or the page scrolls; why_new=Cycle 0069 native smoke finding 3: the frame rendered about 100 px tall in a 255 px pane; seam=none; no_claim=the host's projection (studyWorkspaceExtensionReplay.test.ts) and VS Code's webview
      cases.push({
        name: 'an Extension replay reads in extension words on the Study pane and its recorded frame keeps the height of a short Application pane (Cycle 0069 task 1b)',
        actual: { extensionStudy, shortPane, tallerPane },
        passed:
          JSON.stringify({
            heading: extensionStudy.heading,
            understanding: extensionStudy.understanding,
            sequenceLabel: extensionStudy.sequenceLabel,
            transportStatus: extensionStudy.transportStatus,
            playLabel: extensionStudy.playLabel,
            events: extensionStudy.events.slice(0, extensionEvents.length),
          }) ===
            JSON.stringify({
              heading: 'Extension replay',
              understanding: 'I understand this extension run',
              sequenceLabel: 'Extension replay learning sequence',
              transportStatus: 'Extension replay paused',
              playLabel: 'Play Extension replay',
              events: extensionEvents.map((event) => event.heading),
            }) &&
          shortPane.imageHeight >= 150 &&
          shortPane.headerOnOneLine === true &&
          shortPane.captionLines === 1 &&
          shortPane.captionText === 'Recorded frame captured at this stop' &&
          shortPane.footerShown === false &&
          shortPane.pageScrolls === false &&
          tallerPane.imageHeight > shortPane.imageHeight &&
          tallerPane.footerShown === true &&
          tallerPane.pageScrolls === false,
      })
      const resultView = options.testReplayViews.result
      // Value: protects=a document written for a replay opens where the host says the learner was, and ignores state an earlier document left in the webview: a stored choice not to follow does not outlive the host's choice to follow (F151), a choice not to follow with a scroll anchor opens at that line with Jump to latest, and the learner's place is found again by the line's number and offset (F120, F138); fails_when=the document reads the webview state (it opens at the top of the output for a replay the learner left following), drops the anchor (it opens at the oldest kept line), or follows the output although the host kept the learner reading higher up; why_new=D22 moves the follow choice and the scroll anchor from the webview's state to the host, which passes them in the document's options; seam=none; no_claim=how the host files the reading (the workspace tests), VS Code's own webview state, which the stand-in plays
      // Act: three documents of the same replay at its result: the host's reading is following (with stale webview state saying otherwise), not following at line 20 and 7 px, and the reading a scroll in a first document reported.
      const followingPage = await openApplication(
        options.html.applicationAtResult,
        () => {
          window.priorState = {
            testOutputFollow: false,
            testOutputHistory: 'an earlier document of this replay',
          }
        },
      )
      const followingDespitePriorState = await readDocument(followingPage)
      await followingPage.close()
      const anchoredPage = await openApplication(
        withReading(options.html.applicationAtResult, {
          follow: false,
          anchor: { line: 20, offsetPx: 7 },
        }),
      )
      const openedAtAnchor = await readDocument(anchoredPage)
      await anchoredPage.close()
      const readingPage = await openApplication(
        options.html.applicationAtResult,
      )
      await learnerScrolledTo(readingPage, 250)
      await settleFrames(readingPage)
      const whereLearnerRead = await readDocument(readingPage)
      const reported = await readingPage.evaluate(() =>
        window.sent
          .filter((message) => message.type === 'node-history-output-state')
          .at(-1),
      )
      await readingPage.close()
      const restoredPage = await openApplication(
        withReading(options.html.applicationAtResult, {
          follow: reported.follow,
          anchor: reported.anchor,
        }),
      )
      const restoredReading = await readDocument(restoredPage)
      await restoredPage.close()
      // Assert
      cases.push({
        name: 'an Application document opens where the host says the learner was: following, at a scroll anchor, or where the learner’s own scroll had been reported, and ignores state an earlier document left (D22, F120, F138, F151)',
        actual: {
          followingDespitePriorState,
          openedAtAnchor,
          whereLearnerRead,
          reported,
          restoredReading,
        },
        passed:
          followingDespitePriorState.atEnd &&
          !followingDespitePriorState.jumpShown &&
          followingDespitePriorState.time === 'Recorded test output · 0.90 s' &&
          !openedAtAnchor.atEnd &&
          openedAtAnchor.jumpShown &&
          openedAtAnchor.firstLine === 20 &&
          openedAtAnchor.offsetPx === 7 &&
          reported.follow === false &&
          reported.anchor.line === whereLearnerRead.firstLine &&
          restoredReading.firstLine === whereLearnerRead.firstLine &&
          Math.abs(restoredReading.offsetPx - whereLearnerRead.offsetPx) <= 1 &&
          restoredReading.jumpShown,
      })
      // Value: protects=a document that the editor reloads in place from an earlier write (Developer: Reload Webviews) tells the host it is ready with the generation it shows, and the host's answer with its current view and reading brings it to the host's moment and the learner's place; fails_when=the document sends no ready message (the host cannot tell its view is older), ignores the answer's view or reading, or draws it above an older generation; why_new=F141: the reloaded document showed an earlier moment until the next move; seam=none; no_claim=the host's decision to answer, which the workspace tests pin
      // Act: a document written with the first moment; the host answers its ready message with the result and a reading not following at line 12 and 4 px.
      const readyPage = await openApplication(options.html.application)
      const readyMessage = await readyPage.evaluate(() =>
        window.sent.find(
          (message) => message.type === 'node-history-output-ready',
        ),
      )
      const beforeAnswer = await readDocument(readyPage)
      await postToDocument(readyPage, {
        type: 'node-history-output',
        generation: 2,
        view: resultView,
        reading: { follow: false, anchor: { line: 12, offsetPx: 4 } },
      })
      await settleFrames(readyPage)
      const afterAnswer = await readDocument(readyPage)
      await readyPage.close()
      // Assert
      cases.push({
        name: 'an Application document tells the host it is ready, and the host’s answer brings it to the current moment and the learner’s place (F141)',
        actual: { readyMessage, beforeAnswer, afterAnswer },
        passed:
          readyMessage?.generation === 1 &&
          readyMessage.follow === true &&
          typeof readyMessage.history === 'string' &&
          beforeAnswer.time === 'Recorded test output · 0.10 s' &&
          afterAnswer.time === 'Recorded test output · 0.90 s' &&
          !afterAnswer.atEnd &&
          afterAnswer.jumpShown &&
          afterAnswer.firstLine === 12 &&
          afterAnswer.offsetPx === 4,
      })
      // Value: protects=the host's reading, delivered with the answer to `ready`, survives another view posted in the same animation frame (Play posts up to twenty a second), so the learner's place is still taken; fails_when=the newer queued view replaces the answer whole and the document stays following at the end of the output; why_new=F290: a queued update replaced the queued one with its reading; seam=none; no_claim=the host's decision to answer, which the workspace tests pin
      // Act: the answer (a result view with a reading not following at line 12 and 4 px) and a newer view without a reading arrive in the same task.
      const queuedReadingPage = await openApplication(options.html.application)
      await queuedReadingPage.evaluate((result) => {
        const post = (data) =>
          window.dispatchEvent(new MessageEvent('message', { data }))
        post({
          type: 'node-history-output',
          generation: 2,
          view: { ...result, generation: 2 },
          reading: { follow: false, anchor: { line: 12, offsetPx: 4 } },
        })
        post({
          type: 'node-history-output',
          generation: 3,
          view: {
            ...result,
            generation: 3,
            time: 'Recorded test output · newer',
          },
        })
      }, resultView)
      await settleFrames(queuedReadingPage)
      const afterQueuedReading = await readDocument(queuedReadingPage)
      await queuedReadingPage.close()
      // Assert
      cases.push({
        name: 'the host’s reading in an answer survives a newer view posted in the same frame (F290)',
        actual: { afterQueuedReading },
        passed:
          afterQueuedReading.time === 'Recorded test output · newer' &&
          !afterQueuedReading.atEnd &&
          afterQueuedReading.jumpShown &&
          afterQueuedReading.firstLine === 12 &&
          afterQueuedReading.offsetPx === 4,
      })
      // Value: protects=an answer to `ready` that the host built before the learner scrolled does not pull the learner back: the scroll after `ready` is fresher than the reading the answer carries; fails_when=the answer's follow choice scrolls the output to its end under the learner; why_new=F290: the answer overrode a scroll made after `ready`; seam=none; no_claim=a reading the host files after the scroll's report, which agrees with the scroll
      // Act: the document at the result follows the end; the learner scrolls up; then the answer built before that scroll (following) arrives with a newer view.
      const staleAnswerPage = await openApplication(
        options.html.applicationAtResult,
      )
      await learnerScrolledTo(staleAnswerPage, 250)
      await settleFrames(staleAnswerPage)
      const afterLearnerScroll = await readDocument(staleAnswerPage)
      await postToDocument(staleAnswerPage, {
        type: 'node-history-output',
        generation: 5,
        view: { ...resultView, generation: 5 },
        reading: { follow: true },
      })
      await settleFrames(staleAnswerPage)
      const afterStaleAnswer = await readDocument(staleAnswerPage)
      await staleAnswerPage.close()
      // Assert
      cases.push({
        name: 'an answer built before the learner’s scroll does not override that scroll (F290)',
        actual: { afterLearnerScroll, afterStaleAnswer },
        passed:
          afterLearnerScroll.jumpShown &&
          !afterLearnerScroll.atEnd &&
          !afterStaleAnswer.atEnd &&
          afterStaleAnswer.jumpShown &&
          afterStaleAnswer.firstLine === afterLearnerScroll.firstLine &&
          afterStaleAnswer.lastReport?.follow === false,
      })
      // Value: protects=a reading whose anchor line the view no longer holds (the kept output moved past it) opens the output at its start with Jump to latest, not where the document stood; fails_when=a missing anchor line leaves the region at the end the document followed, or follows again; why_new=F307 (PR-2 coverage audit): restoreAnchor's missing-line branch had no case; seam=none; no_claim=how the host chooses the anchor
      // Act: the document at the result follows its end; the host's answer carries a reading not following, anchored at a line the view does not hold.
      const missingAnchorPage = await openApplication(
        options.html.applicationAtResult,
      )
      const beforeMissingAnchor = await readDocument(missingAnchorPage)
      await postToDocument(missingAnchorPage, {
        type: 'node-history-output',
        generation: 4,
        view: { ...resultView, generation: 4 },
        reading: { follow: false, anchor: { line: 999_999, offsetPx: 7 } },
      })
      await settleFrames(missingAnchorPage)
      const afterMissingAnchor = await readDocument(missingAnchorPage)
      await missingAnchorPage.close()
      // Assert
      cases.push({
        name: 'a reading anchored at a line the view no longer holds opens the output at its start, not where the document followed (F307)',
        actual: { beforeMissingAnchor, afterMissingAnchor },
        passed:
          beforeMissingAnchor.atEnd &&
          beforeMissingAnchor.scrollTop > 0 &&
          afterMissingAnchor.scrollTop === 0 &&
          !afterMissingAnchor.atEnd &&
          afterMissingAnchor.jumpShown,
      })
      // Value: protects=a document that does not follow keeps the line the learner reads where it stood when a later moment's kept output drops its earliest lines (the kept tail slides), whatever the webview's own scroll anchoring does; fails_when=the update only records the scroll position, so the lines dropped above move the learner's line up and the region shows later lines than the learner read; why_new=F354 (hosted CodeRabbit on #120); seam=the browser's scroll anchoring is turned off in the region (`overflow-anchor: none`), so the case sees the document's own anchor and not Chromium's; no_claim=Chromium's scroll anchoring in VS Code's and Cursor's webviews
      // Arrange: the learner reads line 20, 7 px into it, not following.
      const slidingPage = await openApplication(
        withReading(options.html.applicationAtResult, {
          follow: false,
          anchor: { line: 20, offsetPx: 7 },
        }),
      )
      await slidingPage.evaluate(() => {
        document.getElementById('test-output').style.overflowAnchor = 'none'
      })
      const beforeSlide = await readDocument(slidingPage)
      // Act: the next moment keeps the output from line 10 on.
      await postToDocument(slidingPage, {
        type: 'node-history-output',
        generation: 4,
        view: {
          ...resultView,
          generation: 4,
          lines: resultView.lines.filter((value) => value.number >= 10),
        },
      })
      await settleFrames(slidingPage)
      const afterSlide = await readDocument(slidingPage)
      await slidingPage.close()
      // Assert
      cases.push({
        name: 'a document that does not follow keeps the line the learner reads in place when the next moment drops the earliest kept lines (F354)',
        actual: { beforeSlide, afterSlide },
        passed:
          beforeSlide.firstLine === 20 &&
          beforeSlide.offsetPx === 7 &&
          afterSlide.firstLine === 20 &&
          afterSlide.offsetPx === 7 &&
          !afterSlide.atEnd &&
          afterSlide.jumpShown,
      })
      // Value: protects=the document draws only the host's output updates: a message of another kind, or an update without a numeric generation or a view, changes nothing, and a later valid update still draws; fails_when=a malformed update is drawn (a string generation compares as a number and replaces the shown moment) or throws so that later updates stop; why_new=F308 (PR-2 coverage audit): the message filter (F304's isOutputUpdate) had no case; seam=none; no_claim=the host's own filter of the document's reports (readNodeTestOutputReport's unit test)
      // Act: foreign and malformed messages, then a valid newer update.
      const malformedPage = await openApplication(options.html.application)
      const beforeMalformed = await readDocument(malformedPage)
      for (const data of [
        null,
        { type: 'node-history-output-state', follow: true },
        { type: 'node-history-output', view: resultView },
        {
          type: 'node-history-output',
          generation: '9',
          view: { ...resultView, time: 'Recorded test output · forged' },
        },
        { type: 'node-history-output', generation: 9, view: null },
      ])
        await postToDocument(malformedPage, data)
      await settleFrames(malformedPage)
      const afterMalformed = await readDocument(malformedPage)
      await postToDocument(malformedPage, {
        type: 'node-history-output',
        generation: 2,
        view: { ...resultView, generation: 2 },
      })
      await settleFrames(malformedPage)
      const afterValid = await readDocument(malformedPage)
      await malformedPage.close()
      // Assert
      cases.push({
        name: 'messages that are not the host’s output update leave the Application document as it is, and a valid update after them is drawn (F308)',
        actual: { beforeMalformed, afterMalformed, afterValid },
        passed:
          beforeMalformed.time === 'Recorded test output · 0.10 s' &&
          afterMalformed.time === 'Recorded test output · 0.10 s' &&
          afterValid.time === 'Recorded test output · 0.90 s',
      })
      // Value: protects=the cost of drawing a moment in the Application document: an update compares each kept line with the line the document drew, with no document query per line, and an unchanged line keeps its node; fails_when=each frame queries every kept line's text node (a `querySelector` per line, the cost F314 removed) or draws an unchanged line again; why_new=F314 (PR-2 /ship Step 9 performance): every frame walked the output and queried each line's text; seam=the page's Element.prototype.querySelector and querySelectorAll, counted while the update draws; no_claim=wall-clock time
      // Act: the result's document with its first line's node marked; a newer view that changes only its last line, drawn while the document's queries are counted.
      const queryCountPage = await openApplication(
        options.html.applicationAtResult,
      )
      await queryCountPage.evaluate(() => {
        document.getElementById(
          'test-output',
        ).firstElementChild.dataset.marked = 'kept'
        window.queries = 0
        for (const method of ['querySelector', 'querySelectorAll']) {
          const before = Element.prototype[method]
          Element.prototype[method] = function (...input) {
            window.queries++
            return Reflect.apply(before, this, input)
          }
        }
      })
      const lastLineNumber = resultView.lines.at(-1).number
      await postToDocument(queryCountPage, {
        type: 'node-history-output',
        generation: 6,
        view: {
          ...resultView,
          generation: 6,
          lines: resultView.lines.map((line) =>
            line.number === lastLineNumber
              ? { ...line, text: `${line.text} changed` }
              : line,
          ),
        },
      })
      await settleFrames(queryCountPage)
      const drawnWithoutQueries = await queryCountPage.evaluate(() => {
        // The count is read before anything else here can query.
        const queries = window.queries
        const output = document.getElementById('test-output')
        return {
          queries,
          firstLineKept: output.firstElementChild.dataset.marked === 'kept',
          lastLine: output.lastElementChild.textContent,
          lines: output.children.length,
        }
      })
      await queryCountPage.close()
      // Assert
      cases.push({
        name: 'a newer moment is drawn in the Application document without a query per kept line, keeping the unchanged lines’ nodes (F314)',
        actual: { drawnWithoutQueries, lines: resultView.lines.length },
        passed:
          drawnWithoutQueries.queries === 0 &&
          drawnWithoutQueries.firstLineKept &&
          drawnWithoutQueries.lastLine.endsWith(' changed\n') &&
          drawnWithoutQueries.lines === resultView.lines.length,
      })
      // Value: protects=following is decided by the scroll position alone: a scroll to the end that moves nothing (a view of the same height) leaves no mark that swallows the learner's next scroll up, so Jump to latest shows, following is reported off and the next moment does not pull the output back to its end; fails_when=the document's scroll that moved nothing is remembered, the learner's scroll up is read as the document's own, and the next moment scrolls to the end (DS20); why_new=F106: `scrolledByDocument` stayed set when the scroll to the end caused no scroll event; seam=none; no_claim=a clamp to a shorter output, which the in-place case below pins
      // Act: the result's output followed to its end; a view of the same height arrives (no scroll to make); the learner scrolls up; another view arrives.
      const sameHeightPage = await openApplication(
        options.html.applicationAtResult,
      )
      const changedLine = (generation, text) => ({
        ...resultView,
        generation,
        lines: resultView.lines.map((line) =>
          line.number === 1 ? { ...line, text } : line,
        ),
      })
      await postToDocument(sameHeightPage, {
        type: 'node-history-output',
        generation: 3,
        view: changedLine(3, 'job 1 changed'),
      })
      await settleFrames(sameHeightPage)
      await sameHeightPage.evaluate(() => {
        const output = document.getElementById('test-output')
        output.scrollTop = output.scrollTop - 120
      })
      await settleFrames(sameHeightPage)
      const afterScrollUp = await readDocument(sameHeightPage)
      await postToDocument(sameHeightPage, {
        type: 'node-history-output',
        generation: 4,
        view: changedLine(4, 'job 1 changed again'),
      })
      await settleFrames(sameHeightPage)
      const afterNextMoment = await readDocument(sameHeightPage)
      await sameHeightPage.close()
      // Assert
      cases.push({
        name: 'a scroll up after a scroll to the end that moved nothing stops following, shows Jump to latest and is not undone by the next moment (DS20, F106)',
        actual: { afterScrollUp, afterNextMoment },
        passed:
          afterScrollUp.jumpShown &&
          afterScrollUp.lastReport?.follow === false &&
          !afterNextMoment.atEnd &&
          afterNextMoment.jumpShown &&
          afterNextMoment.scrollTop === afterScrollUp.scrollTop,
      })
      // Value: protects=a clamp of the scroll position caused by hiding the verdict and muted lines is the document's own: at the result, scrolled 6 px above the end, the next moment (the same output without the verdict) leaves following off and Jump to latest shown; fails_when=the clamp is read as the learner's return to the end and turns following on; why_new=F142 (not reproduced in Cycle 0049; the host's native check in VS Code is the driving agent's, D25); seam=none; no_claim=the native editor's own scrolling, which the native check covers
      // Act: the learner scrolls to 6 px above the end of the result's output; the same lines arrive without the verdict.
      const clampPage = await openApplication(options.html.applicationAtResult)
      await clampPage.evaluate(() => {
        const output = document.getElementById('test-output')
        output.scrollTop = output.scrollHeight - output.clientHeight - 6
      })
      await settleFrames(clampPage)
      const sixAboveEnd = await readDocument(clampPage)
      const withoutVerdict = { ...resultView, generation: 3 }
      delete withoutVerdict.end
      await postToDocument(clampPage, {
        type: 'node-history-output',
        generation: 3,
        view: withoutVerdict,
      })
      await settleFrames(clampPage)
      const afterClamp = await readDocument(clampPage)
      await clampPage.close()
      // Assert
      cases.push({
        name: 'a clamp of the scroll position caused by hiding the verdict leaves following off (F142)',
        actual: { sixAboveEnd, afterClamp },
        passed:
          sixAboveEnd.jumpShown &&
          sixAboveEnd.lastReport?.follow === false &&
          afterClamp.jumpShown &&
          afterClamp.lastReport?.follow === false,
      })
      // Value: protects=moments posted in a burst, as Play posts them (up to twenty a second), are drawn once per animation frame, the newest only, and an older one that arrives after is ignored; fails_when=each moment is drawn in full (twenty draws of the output for twenty moments), or the older view that came last wins; why_new=F140: a log-heavy replay fell behind Play's 50 ms tick; seam=Element.prototype.setAttribute, counted for the document's main region, which every draw sets once; no_claim=the draw's cost, which the long-output case bounds
      // Act: twenty moments in one task, then one older.
      const burstPage = await openApplication(options.html.application, () => {
        window.draws = 0
        const setAttribute = Element.prototype.setAttribute
        Element.prototype.setAttribute = function (name, value) {
          if (this.id === 'test-output-main' && name === 'aria-label')
            window.draws += 1
          return setAttribute.call(this, name, value)
        }
      })
      const drawsAtOpen = await burstPage.evaluate(() => window.draws)
      await burstPage.evaluate((result) => {
        for (let generation = 2; generation <= 21; generation += 1)
          window.dispatchEvent(
            new MessageEvent('message', {
              data: {
                type: 'node-history-output',
                generation,
                view: {
                  ...result,
                  generation,
                  time: `Recorded test output · burst ${generation}`,
                },
              },
            }),
          )
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'node-history-output',
              generation: 5,
              view: { ...result, generation: 5, time: 'older' },
            },
          }),
        )
      }, resultView)
      await settleFrames(burstPage)
      const burst = await burstPage.evaluate(() => ({
        draws: window.draws,
        time: document.getElementById('test-output-time').textContent,
      }))
      await burstPage.close()
      // Assert
      cases.push({
        name: 'moments posted in a burst are drawn once per frame, the newest only, and an older one that comes last is ignored (F140)',
        actual: { drawsAtOpen, burst },
        passed:
          drawsAtOpen === 1 &&
          burst.draws === 2 &&
          burst.time === 'Recorded test output · burst 21',
      })
      // Value: protects=the learner's scroll anchor reaches the host at most once per TEST_OUTPUT_STATE_REPORT_INTERVAL_MS (500 ms), the anchors of the scrolls in between are joined into one report when the interval ends, a change of the follow choice is reported at once, and the joined anchor is also reported when the document is left; fails_when=each scroll event reports (a message per event), the timer forgets the scrolls joined during the interval, or the pagehide report is missing; why_new=D22: the anchor is reported to the host, and scrolling produces events faster than the host needs them; seam=the page's setTimeout, replaced to hold the document's timers of 100 ms or more until the case runs them; no_claim=the real passage of time, which the held timer stands in for
      // Act: the learner scrolls up (a change of the follow choice) and then scrolls four more times inside the interval.
      const intervalPage = await openApplication(
        options.html.applicationAtResult,
        () => {
          window.heldTimers = []
          const realSetTimeout = window.setTimeout.bind(window)
          window.setTimeout = (callback, delay) => {
            if (delay === undefined || delay >= 100) {
              window.heldTimers.push({ callback, delay })
              return window.heldTimers.length
            }
            return realSetTimeout(callback, delay)
          }
        },
      )
      const stateReports = () =>
        intervalPage.evaluate(
          () =>
            window.sent.filter(
              (message) => message.type === 'node-history-output-state',
            ).length,
        )
      for (const top of [300, 250, 200, 150, 100]) {
        await learnerScrolledTo(intervalPage, top)
        await settleFrames(intervalPage)
      }
      const duringInterval = {
        reports: await stateReports(),
        timers: await intervalPage.evaluate(() =>
          window.heldTimers.map((timer) => timer.delay),
        ),
      }
      await intervalPage.evaluate(() => window.heldTimers[0].callback())
      const afterInterval = await stateReports()
      await learnerScrolledTo(intervalPage, 60)
      await settleFrames(intervalPage)
      const beforeLeaving = await stateReports()
      await intervalPage.evaluate(() =>
        window.dispatchEvent(new Event('pagehide')),
      )
      const afterLeaving = await stateReports()
      await intervalPage.close()
      // Assert
      cases.push({
        name: 'the learner’s scroll anchor is reported to the host once per interval, the follow choice at once and the joined anchor when the document is left (D22)',
        actual: { duringInterval, afterInterval, beforeLeaving, afterLeaving },
        passed:
          JSON.stringify({
            duringInterval,
            afterInterval,
            beforeLeaving,
            afterLeaving,
          }) ===
          JSON.stringify({
            duringInterval: { reports: 2, timers: [500] },
            afterInterval: 3,
            beforeLeaving: 3,
            afterLeaving: 4,
          }),
      })
      // Value: protects=a clamped test line in the Application header is a tab stop that shows the whole name while it has the keyboard focus, as the browser summary's title does, and a test line that fits is no tab stop; fails_when=a name cut at two lines can be read only from its tooltip (a keyboard or touch learner cannot read it), the cut line is not shown whole on focus, or a fitting line takes a tab stop; why_new=F144 (pass 3 maintainability): the clamp had a hover tooltip only; seam=none; no_claim=the Study pane's own title (its case follows the test replay section widths) (stand-ins: the document's own resize measure after the page sets the name)
      // Arrange: the header's test line at 320 px, first with a name of many titles, then with a short one.
      await applicationPage.setViewportSize({ width: 320, height: 360 })
      const readTestLine = () =>
        applicationPage.evaluate(() => {
          const line = document.getElementById('test-output-test')
          return {
            tabindex: line.getAttribute('tabindex'),
            lines: Math.round(
              line.scrollHeight /
                Number.parseFloat(getComputedStyle(line).lineHeight),
            ),
            displayed: getComputedStyle(line).display,
          }
        })
      const setTestLine = (name) =>
        applicationPage.evaluate((value) => {
          const line = document.getElementById('test-output-test')
          line.textContent = value
          line.title = value
          window.dispatchEvent(new Event('resize'))
        }, name)
      // Act
      await setTestLine(
        'src/jobs.test.ts › job scheduler › runs a delayed job after its timer fires and reports the result to the caller › even when the fake clock advances twice',
      )
      const clampedTestLine = await readTestLine()
      await applicationPage.locator('#test-output-test').focus()
      const focusedTestLine = await readTestLine()
      await applicationPage.evaluate(() => document.activeElement.blur())
      await setTestLine('src/jobs.test.ts')
      const fittingTestLine = await readTestLine()
      // Assert
      cases.push({
        name: 'a test line of the Application header that the clamp cuts is a tab stop shown whole on focus, and a test line that fits is no tab stop',
        actual: { clampedTestLine, focusedTestLine, fittingTestLine },
        passed:
          clampedTestLine.tabindex === '0' &&
          clampedTestLine.lines > 2 &&
          focusedTestLine.displayed === 'block' &&
          fittingTestLine.tabindex === null,
      })
      // Value: protects=a test line that fits after the learner has focused and left it drops its tab stop (the stop is decided again on blur); fails_when=a line that was cut while it held the focus, came to fit meanwhile and kept tabindex=0 after the focus left it, so a keyboard learner tabs through a title that needs no stop; why_new=F297 (OCR batch C): installClampedTitleStop measured only at load and resize, and not while the heading held the focus; seam=none; no_claim=the Study pane's own titles (they are measured after every message and were not red)
      // Arrange: a cut test line that holds the keyboard focus.
      await setTestLine(
        'src/jobs.test.ts › job scheduler › runs a delayed job after its timer fires and reports the result to the caller › even when the fake clock advances twice',
      )
      await applicationPage.locator('#test-output-test').focus()
      // Act: the name becomes short while focused (the resize skips a focused line), then the focus leaves.
      await setTestLine('src/jobs.test.ts')
      const whileFocused = await readTestLine()
      await applicationPage.evaluate(() => document.activeElement.blur())
      const afterBlur = await readTestLine()
      // Assert
      cases.push({
        name: 'a test line that came to fit while it held the focus drops its tab stop when the focus leaves it',
        actual: { whileFocused, afterBlur },
        passed: whileFocused.tabindex === '0' && afterBlur.tabindex === null,
      })
      // Value: protects=three cells of the Application document's follow state that no case read, each its own case below: a document that follows the output ignores an older view and stays at the end; a learner who stopped following and scrolls back to the end follows again, with Jump to latest gone; a document loaded again never uses the newer view or the choice not to follow that another replay left in the webview's kept state (it shows its own first view, at the end, with Jump to latest hidden, as its options say); fails_when=an older view moves a following document off its latest moment, scrolling back to the end leaves Jump to latest and the choice behind, or another replay's kept view (a newer generation) or kept choice not to follow is read by this replay's document; why_new=F125 (the document's following x an older view, not-following x a scroll back to the end) and F147 (another replay's newer kept view); seam=none; no_claim=VS Code's own state transport (stand-ins: a stub of the webview API with a kept state)
      // Arrange: a document of its own in a page, as the cases above build one.
      const cellPage = await page.context().newPage()
      await cellPage.setViewportSize({ width: 760, height: 360 })
      const loadCellDocument = async (kept) => {
        await cellPage.goto(options.url)
        await cellPage.evaluate((state) => {
          window.savedState = state
          window.acquireVsCodeApi = () => ({
            getState: () => window.savedState,
            setState(next) {
              window.savedState = next
            },
            postMessage: () => {},
          })
        }, kept)
        await cellPage.setContent(options.html.application)
        await cellPage.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
      }
      const postCellView = async (generation, view) => {
        await cellPage.evaluate(
          ({ generation, view }) =>
            window.dispatchEvent(
              new MessageEvent('message', {
                data: {
                  type: 'node-history-output',
                  generation,
                  view: { ...view, generation },
                },
              }),
            ),
          { generation, view },
        )
        await cellPage.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
      }
      const readCell = () =>
        cellPage.evaluate(() => {
          const output = document.getElementById('test-output')
          return {
            time: document.getElementById('test-output-time').textContent,
            atEnd:
              output.scrollHeight - output.scrollTop - output.clientHeight <= 2,
            jumpHidden: document.getElementById('test-output-jump').hidden,
          }
        })
      await loadCellDocument(undefined)
      // Act: a following document is told a newer moment, then an older one.
      await postCellView(6, options.testReplayViews.result)
      const followingAtNewest = await readCell()
      await postCellView(4, {
        ...options.testReplayViews.result,
        time: 'Recorded test output · 0.05 s',
      })
      const followingAfterOlder = await readCell()
      // Act: the learner scrolls up (not following), then back to the end.
      await cellPage.evaluate(() => {
        const output = document.getElementById('test-output')
        output.scrollTop = 0
        output.dispatchEvent(new Event('scroll'))
      })
      await cellPage.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      const notFollowing = await readCell()
      await cellPage.evaluate(() => {
        const output = document.getElementById('test-output')
        output.scrollTop = output.scrollHeight
        output.dispatchEvent(new Event('scroll'))
      })
      await cellPage.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      const followingAgain = await readCell()
      // Act: a document of this replay, written with the host's reading (following), loaded in a webview whose kept state holds the newer view and the choice not to follow that another replay left (D22: the document reads only the host's reading in its options, never the kept state).
      await loadCellDocument({
        testOutputHistory: 'another-replay',
        testOutputFollow: false,
        testOutputView: {
          ...options.testReplayViews.result,
          time: 'Recorded test output · 9.99 s',
          generation: 99,
        },
      })
      const withOtherReplaysState = await readCell()
      await cellPage.close()
      // Assert
      cases.push({
        name: 'a following Application document ignores an older view and stays at the end of its latest moment (DS20)',
        actual: { followingAtNewest, followingAfterOlder },
        passed:
          followingAtNewest.atEnd &&
          followingAfterOlder.time === followingAtNewest.time &&
          followingAfterOlder.atEnd,
      })
      cases.push({
        name: 'a learner who stopped following and scrolls back to the end follows again, with Jump to latest gone (DS20)',
        actual: { notFollowing, followingAgain },
        passed:
          !notFollowing.atEnd &&
          !notFollowing.jumpHidden &&
          followingAgain.atEnd &&
          followingAgain.jumpHidden,
      })
      cases.push({
        name: 'a document loaded again never shows the newer view that another replay left in the kept state (DS20)',
        actual: { withOtherReplaysState },
        passed:
          withOtherReplaysState.time === 'Recorded test output · 0.10 s' &&
          withOtherReplaysState.atEnd &&
          withOtherReplaysState.jumpHidden,
      })
      await applicationPage.close()
      // Assert
      // Value: protects=the Application document never widens the page at 320, 480 or 760 px and keeps the test name to two lines; fails_when=a long test name or output line widens the page; why_new=PR-B1 (Design 8, DS19) added the document's widths; seam=none; no_claim=native pixels
      cases.push({
        name: 'the Application document of a test replay at 320, 480 and 760 px has no page-level horizontal scroll and a test name of at most two lines (Design 8)',
        actual: applicationWidths,
        passed: applicationWidths.every(
          (reading) =>
            !reading.pageScrolls &&
            reading.testLines >= 1 &&
            reading.testLines <= 2,
        ),
      })
      // Arrange: a second Application document of the same replay, in a page of its own, for the in-place updates that move to another moment (Design 3, EN3, DS20); the page above is closed, and the cases below keep their own.
      const updatePage = await page.context().newPage()
      await updatePage.setViewportSize({ width: 760, height: 360 })
      await updatePage.goto(options.url)
      await updatePage.evaluate(() => {
        window.sent = []
        window.acquireVsCodeApi = () => ({
          getState: () => undefined,
          setState() {},
          postMessage: (message) => window.sent.push(structuredClone(message)),
        })
      })
      await updatePage.setContent(options.html.application)
      /** Posts one view into the document as the host does for a later moment, then waits two frames so the layout has settled. */
      const postOutputView = async (generation, view) => {
        await updatePage.evaluate(
          ({ generation, view }) =>
            window.dispatchEvent(
              new MessageEvent('message', {
                data: {
                  type: 'node-history-output',
                  generation,
                  view: { ...view, generation },
                },
              }),
            ),
          { generation, view },
        )
        await updatePage.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
      }
      /** Reads what the document shows after an update: the numbers of its lines, its header and names, its muted lines (`hidden` when one is left out) and whether it stands at the end of the output. */
      const readOutputUpdate = () =>
        updatePage.evaluate(() => {
          const output = document.getElementById('test-output')
          const mutedLine = (id) => {
            const shown = document.getElementById(id)
            return shown.hidden ? 'hidden' : shown.textContent
          }
          const numbers = Array.from(output.children, (line) =>
            Number(line.dataset.line),
          )
          return {
            first: numbers[0],
            last: numbers.at(-1),
            count: numbers.length,
            ascending: numbers.every(
              (number, index) =>
                index === 0 || number === numbers[index - 1] + 1,
            ),
            time: document.getElementById('test-output-time').textContent,
            title: document.title,
            region: output.getAttribute('aria-label'),
            inspector: mutedLine('test-output-inspector'),
            cut: mutedLine('test-output-cut'),
            placeholder: mutedLine('test-output-placeholder'),
            end: mutedLine('test-output-end'),
            atEnd:
              output.scrollHeight - output.scrollTop - output.clientHeight <= 2,
          }
        })
      const atTheResult = options.testReplayViews.result
      const withoutEnd = { ...atTheResult }
      delete withoutEnd.end
      const earlierName = `Recorded test output · ${atTheResult.test} · 0.05 s`
      /** The view of an earlier moment: jobs `from` to 25 of the output, with the lines it leaves out named. */
      const earlierWindow = (from) => ({
        ...withoutEnd,
        time: 'Recorded test output · 0.05 s',
        name: earlierName,
        region: 'Recorded test output up to 0.05 s',
        lines: Array.from({ length: 26 - from }, (_, index) => ({
          channel: 'stdout',
          text: `job ${from + index} scheduled`,
          number: from + index,
        })),
        cut: '… 120 earlier characters not shown',
        inspector: '2 Node inspector lines hidden',
      })
      // Act: the document follows the output to the result; the host then moves back to an earlier window of the output, widens it at its start and moves to a moment with no output yet.
      await postOutputView(2, atTheResult)
      const followedToResult = await readOutputUpdate()
      await postOutputView(3, earlierWindow(10))
      const windowFromTen = await readOutputUpdate()
      await postOutputView(4, earlierWindow(5))
      const windowFromFive = await readOutputUpdate()
      await postOutputView(5, {
        ...withoutEnd,
        time: 'Recorded test output · 0.05 s',
        name: earlierName,
        region: 'Recorded test output up to 0.05 s',
        lines: [],
        placeholder: 'No test output recorded up to this moment.',
      })
      const noOutputYet = await readOutputUpdate()
      // Assert
      const mutedWhenShown = {
        inspector: '2 Node inspector lines hidden',
        cut: '… 120 earlier characters not shown',
        placeholder: 'hidden',
        end: 'hidden',
        atEnd: true,
      }
      // Value: protects=the Application document's in-place update: while the learner follows the output it ends at the latest line, an update to an earlier moment drops the later lines and the verdict, inserts lines at the start, and shows then hides the lines for what the output leaves out and for no output yet, with the header, the title and the region name following the moment; fails_when=a verdict, a later line or a muted line stays after the move back, the lines come out of order, the document stops following the end, or a name keeps the earlier moment's time; why_new=PR-B1 posts every later moment into one document and no other case posts a view that shortens or restarts the output, shows the cut and inspector lines or hides the verdict; seam=none; no_claim=the host's choice of views (the workspace and projection tests) or VS Code's own webview (stand-ins: the page's message event as the host posts it and a stub of the webview API)
      cases.push({
        name: 'an in-place update of the Application document follows the output to the result, then at an earlier moment drops the later lines and the verdict, shows what the output leaves out and hides it again (Design 8, EN3, DS20)',
        actual: {
          followedToResult,
          windowFromTen,
          windowFromFive,
          noOutputYet,
        },
        passed:
          JSON.stringify({
            followedToResult,
            windowFromTen,
            windowFromFive,
            noOutputYet,
          }) ===
          JSON.stringify({
            followedToResult: {
              first: 0,
              last: 40,
              count: 41,
              ascending: true,
              time: 'Recorded test output · 0.90 s',
              title: atTheResult.name,
              region: 'Recorded test output up to 0.90 s',
              inspector: 'hidden',
              cut: 'hidden',
              placeholder: 'hidden',
              end: 'Test passed · exit code 0',
              atEnd: true,
            },
            windowFromTen: {
              first: 10,
              last: 25,
              count: 16,
              ascending: true,
              time: 'Recorded test output · 0.05 s',
              title: earlierName,
              region: 'Recorded test output up to 0.05 s',
              ...mutedWhenShown,
            },
            windowFromFive: {
              first: 5,
              last: 25,
              count: 21,
              ascending: true,
              time: 'Recorded test output · 0.05 s',
              title: earlierName,
              region: 'Recorded test output up to 0.05 s',
              ...mutedWhenShown,
            },
            noOutputYet: {
              count: 0,
              ascending: true,
              time: 'Recorded test output · 0.05 s',
              title: earlierName,
              region: 'Recorded test output up to 0.05 s',
              inspector: 'hidden',
              cut: 'hidden',
              placeholder: 'No test output recorded up to this moment.',
              end: 'hidden',
              atEnd: true,
            },
          }),
      })
      // Act: a line the test was still printing at one moment is finished at the next, and a later line holds markup as a repository's test may print it.
      const markup = '<img src=x onerror="window.invented=true">'
      const runLine = {
        channel: 'stdout',
        text: 'RUN src/jobs.test.ts',
        number: 0,
      }
      await postOutputView(6, {
        ...withoutEnd,
        lines: [runLine, { channel: 'stdout', text: 'job 1 sch', number: 1 }],
      })
      await updatePage.evaluate(() => {
        window.runNode = document.querySelector('#test-output [data-line="0"]')
        window.unfinishedNode = document.querySelector(
          '#test-output [data-line="1"]',
        )
      })
      await postOutputView(7, {
        ...withoutEnd,
        lines: [
          runLine,
          { channel: 'stdout', text: 'job 1 scheduled', number: 1 },
          { channel: 'stderr', text: markup, number: 2 },
        ],
      })
      const finishedLine = await updatePage.evaluate(() => {
        const output = document.getElementById('test-output')
        return {
          unchangedLineKeepsItsNode:
            output.querySelector('[data-line="0"]') === window.runNode,
          finishedText: output.querySelector('[data-line="1"] .output-text')
            .textContent,
          unfinishedNodeLeft: !window.unfinishedNode.isConnected,
          markupText: output.querySelector('[data-line="2"] .output-text')
            .textContent,
          markupMark: output.querySelector('[data-line="2"] .stderr-mark')
            ?.textContent,
          elementsInOutput: output.querySelectorAll('img, script, [onerror]')
            .length,
          scriptRan: window.invented === true,
        }
      })
      // Value: protects=a move back to a shorter moment while the learner has stopped following leaves following off: the browser's clamp of the scroll position to the shorter output is the document's change, not the learner's scroll back to the end; fails_when=the clamp turns following on, hides Jump to latest and saves that choice, so the next moment scrolls the learner to the end although they never scrolled back or pressed Jump to latest (DS20); why_new=Step 9 pass 2's state-machines review (wrong row: not following × a newer view whose output is shorter); seam=none; no_claim=a scroll the learner makes back to the end, which turns following on
      // Arrange: the result's whole output, which the learner scrolls to its end and then just above it.
      const settleUpdatePage = () =>
        updatePage.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
      const readFollow = () =>
        updatePage.evaluate(() => ({
          jumpShown: !document.getElementById('test-output-jump').hidden,
          follow: window.sent
            .filter((message) => message.type === 'node-history-output-state')
            .at(-1)?.follow,
        }))
      await postOutputView(8, atTheResult)
      await updatePage.evaluate(() => {
        const output = document.getElementById('test-output')
        output.scrollTop = output.scrollHeight
      })
      await settleUpdatePage()
      await updatePage.evaluate(() => {
        const output = document.getElementById('test-output')
        output.scrollTop = output.scrollHeight - output.clientHeight - 40
      })
      await settleUpdatePage()
      const stoppedFollowing = await readFollow()
      // Act: an earlier moment whose output is shorter than the scroll position.
      await postOutputView(9, earlierWindow(20))
      const afterShorter = await readFollow()
      // Assert
      cases.push({
        name: 'a move back to a shorter moment leaves the Application document not following when the learner stopped following (DS20)',
        actual: { stoppedFollowing, afterShorter },
        passed:
          JSON.stringify({ stoppedFollowing, afterShorter }) ===
          JSON.stringify({
            stoppedFollowing: { jumpShown: true, follow: false },
            afterShorter: { jumpShown: true, follow: false },
          }),
      })
      await updatePage.close()
      // Assert
      // Value: protects=the in-place update replaces exactly the line whose text changed (a line finished at the next moment), keeps the nodes of the lines that did not change, and shows output that holds markup as text, never as elements; fails_when=a finished line keeps its earlier text, an unchanged line's node is replaced (the learner's selection and focus there are lost), or markup in recorded output becomes an element; why_new=PR-B1's update path builds the line nodes in the browser, which the escaping test of the first document does not cover; seam=none; no_claim=the document's Content Security Policy, which the browser enforces (stand-ins: the page's message event and a stub of the webview API)
      cases.push({
        name: 'an in-place update replaces a line whose text changed, keeps the nodes of the other lines and shows output that holds markup as text (Design 8, EN3, S3-1)',
        actual: finishedLine,
        passed:
          JSON.stringify(finishedLine) ===
          JSON.stringify({
            unchangedLineKeepsItsNode: true,
            finishedText: 'job 1 scheduled',
            unfinishedNodeLeft: true,
            markupText: markup,
            markupMark: '[stderr] ',
            elementsInOutput: 0,
            scriptRan: false,
          }),
      })
      await publish({
        ...replay,
        recording: {
          ...replay.recording,
          readiness: 'failed',
          reason: 'Recorded source unavailable',
        },
      })
      await page.locator('#playback-options > summary').click()
      cases.push({
        name: 'failed replay retains reload and visible recovery guidance in the bottom strip',
        passed:
          (await page
            .getByRole('button', {
              name: 'Reload saved recording',
              exact: true,
            })
            .isVisible()) &&
          (await page.locator('#playback-reason').isVisible()) &&
          (await page.locator('#playback-toggle').isDisabled()),
      })
      await page.screenshot({ path: `${options.output}/replay-recovery.png` })

      cases.push({
        name: 'old recordings disclose missing learning material instead of inventing a summary',
        passed:
          (await page.locator('#learning-unavailable').isVisible()) &&
          !(await page.locator('#learning-material').isVisible()),
      })
      const reference = {
        snapshotUri: 'codebook://recorded-stop',
        sourceHash: 'a'.repeat(64),
      }
      const learningSummary = {
        explanationId: '44444444-4444-4444-8444-444444444444',
        createdAt: '2026-09-27T00:00:00.000Z',
        content: {
          question: 'How is the operation handled?',
          title: 'Saved processing path',
          summary: 'A saved explanation <script>window.invented=true</script>',
          participants: [
            { id: 'ui', label: 'Application' },
            { id: 'handler', label: 'Source handler' },
          ],
          steps: [
            {
              id: '__proto__',
              from: 'ui',
              to: 'handler',
              label: 'Observed submission',
              explanation: 'The recorded source stop follows the user input.',
              evidence: 'observed',
              reference,
            },
            {
              id: 'derive',
              from: 'handler',
              to: 'ui',
              label: 'Source relationship',
              explanation:
                'Derived from captured source, not proof of execution.',
              evidence: 'source-derived',
              reference,
            },
            {
              id: 'constructor',
              from: 'handler',
              to: 'handler',
              label: 'Unknown completion',
              explanation: '<img src=x onerror="window.invented=true">',
              evidence: 'unknown',
            },
          ],
        },
        positions: [
          { stepId: '__proto__', elapsedMs: 2000 },
          { stepId: 'derive', elapsedMs: 2000 },
        ],
      }
      const learning = {
        ...replay,
        revision: revisionAt(7),
        recording: {
          ...replay.recording,
          learningSummary,
          shownStepId: '__proto__',
        },
        model: {
          ...replay.model,
          observation: {
            ...replay.model.observation,
            snapshotUri: reference.snapshotUri,
          },
        },
      }
      // The golden below pins the diagram's markup, not a system's fonts: while this sample is drawn every character measures 6 px, so its labels break where they break on every system (F350: Chrome on CI's Linux measured "1. Observed submission" wider than its 144 px box and wrapped it, while the Mac's font fits it).
      const measureText = await page.evaluateHandle(() => {
        const measured = CanvasRenderingContext2D.prototype.measureText
        CanvasRenderingContext2D.prototype.measureText = function (value) {
          return { width: [...value].length * 6 }
        }
        return measured
      })
      await publish(learning)
      await page.locator('#learning-material').scrollIntoViewIfNeeded()
      const diagram = await page.evaluate(() => ({
        arrows: document.querySelectorAll('#learning-sequence svg path').length,
        steps: [
          ...document.querySelectorAll('#learning-steps .step-title'),
        ].map((value) => value.textContent),
        unsafeElements: document.querySelectorAll(
          '#learning-material script, #learning-material img',
        ).length,
        invented: window.invented === true,
        links: document.querySelectorAll('[data-summary-step]').length,
        summary: document.getElementById('learning-summary').textContent,
      }))
      cases.push({
        name: 'saved sequence renders evidence classifications and agent markup only as text',
        actual: diagram,
        passed:
          diagram.arrows === 3 &&
          diagram.steps.join('|') ===
            '1. Observed submission observed|2. Source relationship source-derived|3. Unknown completion unknown' &&
          diagram.unsafeElements === 0 &&
          !diagram.invented &&
          diagram.links === 2 &&
          diagram.summary.includes('<script>'),
      })
      // Golden DOM (Design 5, AC14): the browser's saved sequence renders the markup it rendered before the summary renderer was shared with test replays.
      // Changed on purpose for the summary that answers first: the drawing takes the width of its pane, marks the selected step by its id, and the steps stand as titles in a place of their own; and before that (F206, D24): a step that loops on one participant centers its label over that participant's lifeline (x 260 -> 240) so the label of the last participant stays inside the diagram; names and labels wrap at word boundaries inside their boxes, which this sample's short text does not show.
      const sequenceMarkup = await page.evaluate(
        () =>
          document.getElementById('learning-sequence').innerHTML +
          document.getElementById('learning-steps').innerHTML,
      )
      // The diagrams after this one are measured in the page's own font again.
      await page.evaluate((measured) => {
        CanvasRenderingContext2D.prototype.measureText = measured
      }, measureText)
      await measureText.dispose()
      // Value: protects=the browser summary's sequence renders the markup of the golden fixture, so a change of the shared renderer shows as a change of this fixture with a reason; fails_when=the shared renderer changes the diagram's elements or attributes without the fixture and its reason changing together (the fixture changed once, for F206: a loop's label is centered on its lifeline); why_new=PR-B1 shared the renderer with test replays (Design 5, AC14); seam=none; why_changed=F350 (required CI on #120): the label's break followed the runner's default font, so the fixture held only where the Mac's font fits the label; the sample is now drawn with every character measured 6 px; no_claim=how the diagram looks (native pixels) and where the page's own fonts break its labels (the F206 and F293 cases measure those)
      cases.push({
        name: 'the saved learning sequence of a browser replay renders the markup of its golden fixture: the same elements and attributes as before the renderer was shared with test replays, with a loop label centered on its lifeline',
        actual: sequenceMarkup,
        passed: sequenceMarkup === options.goldenLearningSequence,
      })
      await page.screenshot({
        path: `${options.output}/saved-learning-sequence.png`,
      })
      // The figure of a browser recording stands at times: a gap at 2.00 s, then its second step at 4.00 s.
      const browserFigures = []
      for (const positionMs of [2000, 4000]) {
        await publish({
          ...learning,
          recording: { ...learning.recording, presentedMs: positionMs },
          replayFigures: options.browserFigures[positionMs],
        })
        await page.evaluate(() => {
          window.sent = []
        })
        // Forced: the step the replay stands at is aria-disabled, which the browser CLI would wait for although a learner can press it.
        await page
          .locator('#learning-figures .figure-press')
          .nth(1)
          .click({ force: true })
        browserFigures.push(
          await page.evaluate(() => ({
            now: document.querySelector('#learning-figures .figure-now')
              .textContent,
            lit: document.querySelectorAll('#learning-figures .figure-lit')
              .length,
            sent: window.sent
              .filter((entry) => entry.type === 'playback')
              .map((entry) => [entry.action, entry.positionMs]),
            inHistoryPlace: document.querySelectorAll(
              '#node-learning-figures .replay-figure',
            ).length,
          })),
        )
      }
      // The replay is on its way to 4.00 s: a second press still counts, but not before the recording was read.
      const underWay = []
      for (const range of [learning.recording.range, undefined]) {
        await publish({
          ...learning,
          recording: {
            ...learning.recording,
            ...{ range, readiness: 'loading', cleared: true },
            ...{ presentedMs: 2000, requestedMs: 4000 },
          },
          replayFigures: options.browserFigures.underWay,
        })
        await page.evaluate(() => {
          window.sent = []
        })
        await page.locator('#learning-figures .figure-press').first().click()
        underWay.push(
          await page.evaluate(() =>
            window.sent
              .filter((entry) => entry.type === 'playback')
              .map((entry) => [entry.action, entry.positionMs]),
          ),
        )
      }
      await publish(learning)
      const afterFigures = await page
        .locator('#learning-figures .replay-figure')
        .count()
      // Value: protects=the learner of a browser recording, whose playhead is a time: a press in a figure seeks the recording there, and the step the replay stands at sends nothing; fails_when=the figure stands in the place of another replay's, its press sends an event of a history, a press made while the replay is still on its way is dropped without a word, or a summary without figures keeps the last ones; why_new=Cycle 0209, and the second press of the review of 0.2.198; seam=the views come from the product's projection of written values; no_claim=how the host answers a seek (browserStudyFigures.test.ts)
      cases.push({
        name: 'a step of a browser recording’s figure seeks the recording to its recorded time, and is lit there',
        actual: { browserFigures, underWay, afterFigures },
        passed:
          JSON.stringify({ browserFigures, underWay, afterFigures }) ===
          JSON.stringify({
            browserFigures: [
              {
                now: 'Not recorded at this moment · after step 1',
                lit: 0,
                sent: [['seek', 4000]],
                inHistoryPlace: 0,
              },
              { now: 'At step 2 of 2', lit: 1, sent: [], inHistoryPlace: 0 },
            ],
            underWay: [[['seek', 1000]], []],
            afterFigures: 0,
          }),
      })
      const wideLearning = JSON.parse(JSON.stringify(learning))
      wideLearning.recording.learningSummary.content.participants = Array.from(
        { length: 8 },
        (_, index) => ({
          id: `actor-${index}`,
          label: `Participant ${index + 1}`,
        }),
      )
      wideLearning.recording.learningSummary.content.steps = [
        {
          id: 'wide',
          from: 'actor-0',
          to: 'actor-7',
          label: 'Across the project',
          explanation: 'Source-derived relationship.',
          evidence: 'source-derived',
          reference,
        },
      ]
      wideLearning.recording.learningSummary.positions = [
        { stepId: 'wide', elapsedMs: 2000 },
      ]
      await page.setViewportSize({ width: 320, height: 800 })
      await publish(wideLearning)
      await page.locator('.sequence-diagram').scrollIntoViewIfNeeded()
      await page.locator('.sequence-diagram').focus()
      for (let index = 0; index < 40; index++)
        await page.keyboard.press('ArrowRight')
      // The key presses scroll smoothly: wait until the diagram reaches its end, bounded, never a fixed time (F312); the case reads the outcome either way.
      await page
        .waitForFunction(
          () => {
            const region = document.querySelector('.sequence-diagram')
            return (
              region.scrollLeft + region.clientWidth >= region.scrollWidth - 1
            )
          },
          undefined,
          { timeout: 5_000 },
        )
        .catch(() => undefined)
      const scrolledDiagram = await page
        .locator('.sequence-diagram')
        .evaluate((element) => ({
          focused: document.activeElement === element,
          left: element.scrollLeft,
          width: element.clientWidth,
          contentWidth: element.scrollWidth,
          pageOverflow:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
          // Names what widens the page when the case fails; the diagram's own content scrolls inside it and is not counted.
          overflowing: [...document.querySelectorAll('body *')]
            .filter(
              (candidate) =>
                !element.contains(candidate) &&
                candidate.getBoundingClientRect().right >
                  document.documentElement.clientWidth + 1,
            )
            .map(
              (candidate) =>
                `${candidate.tagName.toLowerCase()}${candidate.id ? `#${candidate.id}` : ''}${typeof candidate.className === 'string' && candidate.className ? `.${candidate.className}` : ''}`,
            )
            .slice(0, 12),
        }))
      const firstTwoNamesRight = await page
        .locator('.sequence-diagram svg')
        .evaluate((drawing) => {
          const { x, width } = drawing
            .querySelectorAll('.sequence-names text')[1]
            .getBBox()
          return x + width
        })
      cases.push({
        name: 'wide saved sequence remains reachable by keyboard inside its own scroll area',
        actual: scrolledDiagram,
        passed:
          scrolledDiagram.focused &&
          scrolledDiagram.left + scrolledDiagram.width >=
            scrolledDiagram.contentWidth - 1 &&
          // It does scroll, and what stands in view before that is the first two participants, whole.
          scrolledDiagram.contentWidth > scrolledDiagram.width &&
          firstTwoNamesRight <= scrolledDiagram.width &&
          !scrolledDiagram.pageOverflow,
      })
      await page.screenshot({
        path: `${options.output}/wide-sequence-scrolled.png`,
      })
      await page.setViewportSize({ width: 600, height: 800 })
      /** Reads where a sequence diagram's names and labels lie: outside its bounds, over each other, below their own arrow or beyond its top and bottom. Runs in the page. */
      const readSequenceGeometry = (region) => {
        const svg = region.querySelector('svg'),
          participants = svg.querySelectorAll('line').length,
          diagramWidth = Number(svg.getAttribute('width')),
          diagramHeight = Number(svg.getAttribute('height')),
          read = (text) =>
            [...text.querySelectorAll('tspan')].length
              ? [...text.querySelectorAll('tspan')]
                  .map((span) => span.textContent)
                  .join('')
              : text.textContent,
          boxes = [...svg.querySelectorAll('text')].map((text) => {
            const box = text.getBBox()
            return {
              words: read(text),
              left: box.x,
              right: box.x + box.width,
              top: box.y,
              bottom: box.y + box.height,
            }
          }),
          arrows = [...svg.querySelectorAll('path')].map((path) => {
            const [, x, y] = path
              .getAttribute('d')
              .match(/^M ([\d.]+) ([\d.]+)/)
            return { x: Number(x), y: Number(y) }
          }),
          labels = boxes.slice(0, -participants),
          overlapping = []
        for (let first = 0; first < boxes.length; first++)
          for (let second = first + 1; second < boxes.length; second++) {
            const a = boxes[first],
              b = boxes[second]
            if (
              a.left < b.right - 0.5 &&
              b.left < a.right - 0.5 &&
              a.top < b.bottom - 0.5 &&
              b.top < a.bottom - 0.5
            )
              overlapping.push(`${a.words} / ${b.words}`)
          }
        return {
          diagramWidth,
          diagramHeight,
          outside: boxes
            .filter((box) => box.left < -0.5 || box.right > diagramWidth + 0.5)
            .map((box) => box.words),
          overlapping,
          belowArrow: labels
            .filter((label, index) => label.bottom > arrows[index].y + 0.5)
            .map((label) => label.words),
          aboveTop: boxes
            .filter((box) => box.top < -0.5)
            .map((box) => box.words),
          beyondBottom: boxes
            .filter((box) => box.bottom > diagramHeight + 0.5)
            .map((box) => box.words),
        }
      }
      // Value: protects=the shared sequence renderer at the Study pane's width names every interaction: participant names and step labels break between words and never inside one, no label ends in an ellipsis, the diagram grows taller for the extra lines, every name and label stays inside the diagram's bounds, and a diagram wider than the pane scrolls inside its own region so the last participant is reachable by keyboard; fails_when=a word is cut (`findJournalsOnShelve` / `s`), a label is shortened with `…`, a fourth participant lies beyond the right edge with no way to scroll to it, or the page itself scrolls sideways; why_new=the renderer cut names every 20 characters and labels at 20 characters with an ellipsis; seam=none; no_claim=native pixels (a screenshot is kept beside the result) (stand-ins: the Study message of a browser summary at 420 px, the width of a Study pane)
      // Arrange: four participants, one with a long identifier, and labels longer than one line, in a Study pane of 420 px.
      await page.setViewportSize({ width: 420, height: 720 })
      const namedLearning = JSON.parse(JSON.stringify(learning))
      namedLearning.recording.learningSummary.content.participants = [
        { id: 'page', label: 'Catalog page' },
        { id: 'action', label: 'findJournalsOnShelves' },
        { id: 'database', label: 'Database client' },
        { id: 'cache', label: 'Revalidation cache' },
      ]
      namedLearning.recording.learningSummary.content.steps = [
        {
          id: 'ask',
          from: 'page',
          to: 'action',
          label: 'Ask for the journals that match the search',
          explanation: 'The page passes the search text.',
          evidence: 'observed',
          reference,
        },
        {
          id: 'query',
          from: 'action',
          to: 'cache',
          label: 'Query and then refresh the cached list',
          explanation: 'The action reads and writes.',
          evidence: 'source-derived',
          reference,
        },
        {
          id: 'loop',
          from: 'cache',
          to: 'cache',
          label: 'Mark the cached list as fresh again',
          explanation: 'The cache keeps its state.',
          evidence: 'unknown',
        },
      ]
      namedLearning.recording.learningSummary.positions = [
        { stepId: 'ask', elapsedMs: 1000 },
        { stepId: 'query', elapsedMs: 2000 },
      ]
      // Act
      await publish(namedLearning)
      await page.locator('.sequence-diagram').scrollIntoViewIfNeeded()
      const namedDiagram = await page
        .locator('#learning-sequence .sequence-diagram')
        .evaluate((region) => {
          const svg = region.querySelector('svg'),
            texts = [...svg.querySelectorAll('text')],
            diagramWidth = Number(svg.getAttribute('width')),
            read = (text) =>
              [...text.querySelectorAll('tspan')].length
                ? [...text.querySelectorAll('tspan')]
                    .map((span) => span.textContent)
                    .join(' ')
                : text.textContent
          return {
            lines: texts.map((text) => ({
              words: read(text),
              tspans: text.querySelectorAll('tspan').length,
            })),
            hasEllipsis: texts.some((text) => read(text).includes('…')),
            outside: texts
              .filter((text) => {
                const box = text.getBBox()
                return box.x < -0.5 || box.x + box.width > diagramWidth + 0.5
              })
              .map((text) => read(text)),
            height: Number(svg.getAttribute('height')),
            diagramWidth,
            regionWidth: region.clientWidth,
            regionScrollWidth: region.scrollWidth,
            pageOverflow:
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          }
        })
      const namedGeometry = await page
        .locator('#learning-sequence .sequence-diagram')
        .evaluate(readSequenceGeometry)
      await page.screenshot({
        path: `${options.output}/named-sequence-study-width.png`,
      })
      // Assert
      cases.push({
        name: 'a sequence of four participants at the Study pane’s width wraps names and labels at word boundaries without an ellipsis and fits the pane without scrolling sideways',
        actual: { namedDiagram, namedGeometry },
        passed:
          namedDiagram.lines.some(
            (line) => line.words === 'findJournalsOnShelves',
          ) &&
          namedDiagram.lines.some(
            (line) =>
              line.words === '1. Ask for the journals that match the search',
          ) &&
          namedDiagram.lines.some((line) => line.tspans > 1) &&
          !namedDiagram.hasEllipsis &&
          namedDiagram.outside.length === 0 &&
          // Vertical placement: no two texts overlap, each label sits above its own arrow, and nothing lies above or below the diagram (F296).
          namedGeometry.overlapping.length === 0 &&
          namedGeometry.belowArrow.length === 0 &&
          namedGeometry.aboveTop.length === 0 &&
          namedGeometry.beyondBottom.length === 0 &&
          // Three labels of two lines under names of two lines.
          namedDiagram.height > 150 &&
          namedDiagram.regionScrollWidth === namedDiagram.regionWidth &&
          !namedDiagram.pageOverflow,
      })
      // Value: protects=a sequence diagram shows Japanese participant names and step labels (text without spaces, about 12 px a glyph) and an upper-case label whole at the Study pane's width: every name and label lies inside the diagram (no clip at the left edge), no two texts overlap, each step's label sits above its own arrow and inside the span of its columns, and the diagram grows taller for the extra lines; fails_when=columns are sized at the width of a lower-case Latin letter and lines break only at spaces, so a Japanese label stays one line wider than its column and overlaps its neighbours, or an upper-case label is cut by the next column; why_new=F293 (OCR batch C, F206's scope; the owner reads Japanese): the renderer measured 6.5 px a character and wrapped at spaces only; seam=none; no_claim=native pixels or the font a host substitutes (stand-ins: the Study message of a browser summary at 420 px)
      // Arrange: Japanese and upper-case participant names and labels, in a Study pane of 420 px.
      const japaneseLearning = JSON.parse(JSON.stringify(learning))
      japaneseLearning.recording.learningSummary.content.participants = [
        { id: 'page', label: '貸出票の一覧ページ' },
        { id: 'action', label: '貸出票を取得するサーバーアクション' },
        { id: 'gateway', label: 'API GATEWAY' },
      ]
      japaneseLearning.recording.learningSummary.content.steps = [
        {
          id: 'ask',
          from: 'page',
          to: 'action',
          label: '検索条件に一致する貸出票をまとめて取得するよう依頼する',
          explanation: 'ページが検索語を渡す。',
          evidence: 'observed',
          reference,
        },
        {
          id: 'forward',
          from: 'action',
          to: 'gateway',
          label: 'VALIDATE THE REQUEST BODY AND FORWARD IT',
          explanation: 'The action forwards the request.',
          evidence: 'source-derived',
          reference,
        },
        {
          id: 'loop',
          from: 'gateway',
          to: 'gateway',
          label: '応答をキャッシュに保存して、次の依頼に備える',
          explanation: 'ゲートウェイが状態を保つ。',
          evidence: 'unknown',
        },
      ]
      japaneseLearning.recording.learningSummary.positions = [
        { stepId: 'ask', elapsedMs: 1000 },
        { stepId: 'forward', elapsedMs: 2000 },
      ]
      // Act
      await publish(japaneseLearning)
      await page.locator('.sequence-diagram').scrollIntoViewIfNeeded()
      const japaneseDiagram = await page
        .locator('#learning-sequence .sequence-diagram')
        .evaluate(readSequenceGeometry)
      await page.screenshot({
        path: `${options.output}/japanese-sequence-study-width.png`,
      })
      // Assert
      cases.push({
        name: 'a sequence with Japanese and upper-case names and labels keeps every text inside the diagram, above its own arrow and clear of its neighbours at the Study pane’s width',
        actual: japaneseDiagram,
        passed:
          japaneseDiagram.outside.length === 0 &&
          japaneseDiagram.overlapping.length === 0 &&
          japaneseDiagram.belowArrow.length === 0 &&
          japaneseDiagram.aboveTop.length === 0 &&
          japaneseDiagram.beyondBottom.length === 0 &&
          japaneseDiagram.diagramHeight > 150,
      })
      // Arrange: the Learning summary as a narrow side bar at default zoom, with a long saved title (Cycle 0044, 0031-U3).
      await page.setViewportSize({ width: 300, height: 720 })
      const denseLearning = JSON.parse(JSON.stringify(learning))
      denseLearning.recording.learningSummary.content.title =
        'How submitting the booking form reaches the server action and updates the saved booking'
      // Act
      await publish(denseLearning)
      await page.evaluate(() => window.scrollTo(0, 0))
      const summaryDensity = await page.evaluate(() => {
        const title = document.getElementById('title'),
          diagram = document.querySelector(
            '#learning-sequence .sequence-diagram',
          )
        const range = document.createRange()
        range.selectNodeContents(title)
        return {
          // Distinct line boxes of the rendered title, including any the reader clips.
          titleLines: new Set(
            [...range.getClientRects()].map((rect) => Math.round(rect.top)),
          ).size,
          titleHeight: Math.round(title.getBoundingClientRect().height),
          titleLineHeight: Math.round(
            Number.parseFloat(getComputedStyle(title).lineHeight),
          ),
          fullTitle: title.getAttribute('title'),
          sequenceTop: Math.round(diagram.getBoundingClientRect().top),
          // The fixed transport covers the bottom of the pane; the sequence must begin above it.
          transportTop: Math.round(
            document
              .getElementById('recording-transport')
              .getBoundingClientRect().top,
          ),
          viewportHeight: window.innerHeight,
          pageOverflow:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        }
      })
      await page.screenshot({
        path: `${options.output}/narrow-learning-summary.png`,
      })
      cases.push({
        name: 'a narrow Learning summary keeps a long title to two lines and its sequence in view',
        actual: summaryDensity,
        passed:
          summaryDensity.titleHeight <=
            summaryDensity.titleLineHeight * 2 + 1 &&
          summaryDensity.fullTitle ===
            'How submitting the booking form reaches the server action and updates the saved booking' &&
          summaryDensity.sequenceTop < summaryDensity.viewportHeight &&
          summaryDensity.sequenceTop < summaryDensity.transportTop &&
          !summaryDensity.pageOverflow,
      })
      /** Measures a title: its rendered lines, whether its text is cut, and whether the keyboard reaches it. */
      const titleReading = (id) =>
        page.evaluate((titleId) => {
          const title = document.getElementById(titleId),
            range = document.createRange()
          range.selectNodeContents(title)
          return {
            lines: new Set(
              [...range.getClientRects()].map((rect) => Math.round(rect.top)),
            ).size,
            // How many line heights the heading's box is tall: two while the clamp holds.
            shownLines: Math.round(
              title.getBoundingClientRect().height /
                Number.parseFloat(getComputedStyle(title).lineHeight),
            ),
            cut: title.scrollHeight > title.clientHeight,
            tabIndex: title.getAttribute('tabindex'),
            tooltip: title.getAttribute('title'),
            focused: document.activeElement === title,
          }
        }, id)
      // Act: the long title in the narrow side bar, reached from the control behind it with Shift+Tab (SD-4, DR-11).
      const clampedSummaryTitle = await titleReading('title')
      await page.locator('.learning-header [data-shortcut-help]').focus()
      await page.keyboard.press('Shift+Tab')
      const focusedSummaryTitle = await titleReading('title')
      await page.locator('#replay-more > summary').focus()
      // A title that fits in two lines, in the same side bar.
      await publish(learning)
      const fittingSummaryTitle = await titleReading('title')
      // Assert
      cases.push({
        name: 'in a 300 px side bar a Learning summary title longer than two lines is reached with the keyboard and shown whole while focused, and a title that fits is not a tab stop',
        actual: {
          clampedSummaryTitle,
          focusedSummaryTitle,
          fittingSummaryTitle,
        },
        passed:
          clampedSummaryTitle.lines > 2 &&
          clampedSummaryTitle.shownLines === 2 &&
          clampedSummaryTitle.cut &&
          clampedSummaryTitle.tabIndex === '0' &&
          focusedSummaryTitle.focused &&
          focusedSummaryTitle.shownLines === focusedSummaryTitle.lines &&
          !focusedSummaryTitle.cut &&
          // The page's title takes a lost focus, out of the tab order.
          fittingSummaryTitle.tabIndex === '-1' &&
          !fittingSummaryTitle.cut,
      })

      // Arrange: a replay without an explanation, which its article heads, with a title longer than two lines (SD-4, the replay heading).
      const longArticleTitle =
          'How submitting the booking form reaches the server action and updates the saved booking',
        longHeading = {
          ...learning,
          recording: { ...learning.recording, learningSummary: undefined },
          model: {
            ...learning.model,
            progressByItem: learning.model.progressByItem.map((item) => ({
              ...item,
              title: longArticleTitle,
            })),
          },
        }
      // Act
      await publish(longHeading)
      await page.evaluate(() => window.scrollTo(0, 0))
      const clampedHeading = await titleReading('title')
      await page.locator('#title').focus()
      const focusedHeading = await titleReading('title')
      await page.locator('#replay-more > summary').focus()
      // Assert
      cases.push({
        name: 'the clamped replay heading carries its whole title as a tooltip and opens the same way',
        actual: { clampedHeading, focusedHeading },
        passed:
          clampedHeading.tooltip === longArticleTitle &&
          clampedHeading.shownLines === 2 &&
          clampedHeading.cut &&
          clampedHeading.tabIndex === '0' &&
          focusedHeading.focused &&
          focusedHeading.shownLines === focusedHeading.lines &&
          !focusedHeading.cut,
      })

      // Act: the same long Learning summary title in a wider side bar.
      await page.setViewportSize({ width: 480, height: 720 })
      const longerLearning = JSON.parse(JSON.stringify(learning))
      longerLearning.recording.learningSummary.content.title =
        'How submitting the booking form reaches the server action, validates the period, writes the booking to the database and updates the saved booking list'
      await publish(longerLearning)
      const wideSummaryTitle = await titleReading('title')
      // Assert
      cases.push({
        name: 'in a side bar 480 px wide a long Learning summary title is shown whole',
        actual: wideSummaryTitle,
        passed:
          wideSummaryTitle.lines > 2 &&
          wideSummaryTitle.shownLines === wideSummaryTitle.lines &&
          !wideSummaryTitle.cut &&
          wideSummaryTitle.tabIndex === '-1' &&
          wideSummaryTitle.tooltip ===
            'How submitting the booking form reaches the server action, validates the period, writes the booking to the database and updates the saved booking list',
      })

      // Arrange: another tab is in front of the recorded application; the moment is recorded and only hidden (NF-31, DR-19).
      await page.setViewportSize({ width: 600, height: 800 })
      const coveredLearning = {
        ...learning,
        recording: {
          ...learning.recording,
          cleared: true,
          applicationCovered: true,
        },
      }
      /** Reads the transport's second status region, which announces the remedy for a covered application: its role, its text and whether it is rendered (`checkVisibility` is false when it or an ancestor is `display:none`), so its first text changes a region that already exists. */
      const coveredRemedy = () =>
        page.evaluate(() => {
          const region = document.getElementById('application-covered-remedy')
          return {
            role: `${region.getAttribute('role')}/${region.getAttribute('aria-live')}`,
            text: region.textContent,
            isRendered: region.checkVisibility(),
          }
        })
      await publish(learning)
      const remedyBeforeCovered = await coveredRemedy()
      // Act
      await publish(coveredLearning)
      const whileCovered = await page.evaluate(() => {
        const shownText = (id) =>
          document.getElementById(id).getClientRects().length
            ? document.getElementById(id).textContent
            : null
        return {
          line: shownText('loading'),
          lineRole: document.getElementById('loading').getAttribute('role'),
          selectedShown:
            document.getElementById('selected').getClientRects().length > 0,
          transportStatus: shownText('recording-status'),
        }
      })
      const remedyWhileCovered = await coveredRemedy()
      await publish(learning)
      const afterReturnToFront = await page.evaluate(() => ({
        lineShown:
          document.getElementById('loading').getClientRects().length > 0,
        transportStatus:
          document.getElementById('recording-status').textContent,
      }))
      const remedyAfterReturnToFront = await coveredRemedy()
      // Assert
      cases.push({
        name: 'while another tab covers the recorded application the Learning summary says so and names the remedy, not that the observation is loading',
        actual: {
          remedyBeforeCovered,
          whileCovered,
          remedyWhileCovered,
          afterReturnToFront,
          remedyAfterReturnToFront,
        },
        passed:
          whileCovered.line ===
            'Recorded application is covered by another tab. Bring the Recorded application tab to the front to show this moment again.' &&
          // The visible line is no live region: "Loading the selected observation…" must not be announced at every seek.
          whileCovered.lineRole === null &&
          whileCovered.selectedShown &&
          whileCovered.transportStatus ===
            'Not recorded at this moment · Recorded application is covered by another tab' &&
          !afterReturnToFront.lineShown &&
          afterReturnToFront.transportStatus ===
            'Not recorded at this moment' &&
          // The remedy is announced from a status region that is rendered and empty before the cover begins.
          remedyBeforeCovered.role === 'status/polite' &&
          remedyBeforeCovered.text === '' &&
          remedyBeforeCovered.isRendered &&
          remedyWhileCovered.text ===
            'Bring the Recorded application tab to the front to show this moment again.' &&
          remedyWhileCovered.isRendered &&
          remedyAfterReturnToFront.text === '',
      })

      // Act: the covered recording fails (row 26, DR-3).
      await publish({
        ...coveredLearning,
        recording: {
          ...coveredLearning.recording,
          readiness: 'failed',
          reason: 'Recorded source unavailable',
        },
      })
      const coveredAndFailed = {
        line: await page.locator('#loading').textContent(),
        lineShown: await page.locator('#loading').isVisible(),
        remedy: (await coveredRemedy()).text,
      }
      await publish(learning)
      // Assert
      cases.push({
        name: 'a covered recorded application whose replay failed shows that the recorded context is unavailable and announces no remedy',
        actual: coveredAndFailed,
        passed:
          coveredAndFailed.lineShown &&
          coveredAndFailed.line ===
            'Recorded context unavailable. Reload after resolving the reported problem.' &&
          coveredAndFailed.remedy === '',
      })

      // Arrange: a recorded stop declared on line 73 that the debugger bound on line 75 (SD-16, DR-28).
      const movedStop = {
        ...learning,
        model: {
          ...learning.model,
          source: {
            ...learning.model.source,
            hash: 'b'.repeat(64),
            line: 75,
          },
          sourceDeclaredLine: 73,
        },
      }
      // Act
      await publish(movedStop)
      const movedStopLabel = await page.locator('#source-version').textContent()
      await publish({
        ...movedStop,
        model: { ...movedStop.model, sourceDeclaredLine: undefined },
      })
      const unmovedStopLabel = await page
        .locator('#source-version')
        .textContent()
      // Assert
      cases.push({
        name: 'a stop the debugger moved names both its declared and its bound line',
        actual: { movedStopLabel, unmovedStopLabel },
        passed:
          movedStopLabel ===
            'Captured source · line 75 (declared on line 73) · bbbbbbbbbbbb' &&
          unmovedStopLabel === 'Captured source · line 75 · bbbbbbbbbbbb',
      })

      // Arrange: a recorded stop whose explanations are shown ahead of their saved times, beside a later annotation (Cycle 0045 cause 10).
      const explainedAhead = {
        ...learning,
        model: {
          ...learning.model,
          observation: {
            ...learning.model.observation,
            interpretations: [
              { text: 'Saved while paused.', savedLater: 'while-pause-held' },
              {
                text: 'Saved after the pause.',
                savedLater: 'after-pause-ended',
              },
              {
                text: 'Saved after the film.',
                savedLater: 'after-recording-ended',
              },
              { text: 'Saved before this time.' },
            ],
          },
        },
        recording: {
          ...learning.recording,
          laterInterpretations: [
            { text: 'A revision saved later.', availableMs: 7000 },
          ],
        },
      }
      // Act
      await publish(explainedAhead)
      const explanationNotes = await page.evaluate(() => ({
        shown: [...document.getElementById('interpretations').children].map(
          (paragraph) => `${paragraph.className}: ${paragraph.textContent}`,
        ),
        later: [
          ...document.getElementById('later-interpretations').children,
        ].map((paragraph) => paragraph.textContent),
      }))
      await publish(learning)
      // Assert
      cases.push({
        name: 'an explanation shown before its saved time is followed by the note that says when it was saved, and Later annotations holds only the other explanations',
        actual: explanationNotes,
        passed:
          JSON.stringify(explanationNotes.shown) ===
            JSON.stringify([
              'interpretation: Saved while paused.',
              'muted: This explanation was saved while this pause was held.',
              'interpretation: Saved after the pause.',
              'muted: This explanation was saved after this pause ended.',
              'interpretation: Saved after the film.',
              'muted: This explanation was saved after the recording ended.',
              'interpretation: Saved before this time.',
            ]) &&
          JSON.stringify(explanationNotes.later) ===
            JSON.stringify(['Added at 7.00 s · A revision saved later.']),
      })
      await page.setViewportSize({ width: 600, height: 800 })
      await publish(learning)

      const beforeLearningWrites = (await inspect()).writes
      await page.locator('[data-summary-step="__proto__"]').click()
      const inspection = await page.evaluate(() =>
        window.sent.filter((value) => value.type === 'playback').at(-1),
      )
      cases.push({
        name: 'sequence inspection seeks its source-bound stop through the current replay revision',
        actual: inspection,
        passed:
          inspection.action === 'seek' &&
          inspection.positionMs === 2000 &&
          inspection.expectedRevision === revisionAt(6) &&
          inspection.revision === revisionAt(7),
      })
      await page.locator('[data-summary-step="derive"]').focus()
      await publish({
        ...learning,
        revision: revisionAt(8),
        recording: { ...learning.recording, presentedMs: 6000 },
      })
      cases.push({
        name: 'playhead updates preserve the full saved sequence and focused inspection control',
        passed:
          (await page.evaluate(
            () => document.activeElement?.dataset.summaryStep === 'derive',
          )) &&
          (await page.locator('#learning-steps li').count()) === 3 &&
          (await inspect()).writes === beforeLearningWrites,
      })
      await publish({
        ...learning,
        revision: revisionAt(9),
        recording: {
          ...learning.recording,
          readiness: 'loading',
          cleared: true,
        },
      })
      cases.push({
        name: 'pending replay synchronization disables summary navigation',
        passed:
          (await page
            .locator('[data-summary-step="__proto__"]')
            .isDisabled()) &&
          (await page.locator('[data-summary-step="derive"]').isDisabled()),
      })
      await publish({ ...replay, revision: revisionAt(10) })
      cases.push({
        name: 'switching to older history hides previous learning material',
        passed:
          !(await page.locator('#learning-material').isVisible()) &&
          (await page.locator('#learning-unavailable').isVisible()),
      })
      // Arrange: the saved sequence again, with the keyboard focus on a step's inspection control (row 85).
      await publish(learning)
      await page.locator('[data-summary-step="derive"]').focus()
      const focusOnSequenceStep = await page.evaluate(
        () => document.activeElement.dataset.summaryStep,
      )
      // Act: the reader shows a history without learning material, so the sequence leaves under the focus.
      await publish({ ...replay, revision: revisionAt(10) })
      const focusAfterSequenceLeft = await focusName()
      // Assert
      cases.push({
        name: 'in the Study pane, when the learning material leaves while a step’s inspection control holds the keyboard focus, the focus goes to the summary’s title, not to the document body',
        actual: { focusOnSequenceStep, focusAfterSequenceLeft },
        passed:
          focusOnSequenceStep === 'derive' &&
          focusAfterSequenceLeft === 'title',
      })

      // Arrange: one replay moment without its native values and the same moment with them (SD-8, T-3, SD-15).
      const withoutValues = {
          ...replay,
          revision: revisionAt(11),
          recording: { ...replay.recording, nativeValuesUninspected: true },
        },
        withValues = { ...replay, revision: revisionAt(12) }
      /** Names the element that holds the pane's focus by its id, or by its tag when it has none. */
      const focusedControl = () =>
        page.evaluate(
          () => document.activeElement.id || document.activeElement.tagName,
        )
      // Act
      await publish(withoutValues)
      const footerButton = await page.evaluate(() => {
        const style = (id) => getComputedStyle(document.getElementById(id)),
          height = (id) =>
            Math.round(
              document.getElementById(id).getBoundingClientRect().height,
            )
        return {
          showVariablesHeight: height('playback-show-variables'),
          showVariablesMinHeight: style('playback-show-variables').minHeight,
          showVariablesFontSize: style('playback-show-variables').fontSize,
          playHeight: height('playback-toggle'),
          playMinHeight: style('playback-toggle').minHeight,
          hintFontSize: style('playback-hint').fontSize,
        }
      })
      // The Node test history offers the same button under its own hint.
      await publish({
        ...withoutValues,
        nodeHistoryPosition: { ...nodeStop, nativeValuesUninspected: true },
      })
      const nodeShowVariablesHeight = await page
        .locator('#node-history-show-variables')
        .evaluate((control) =>
          Math.round(control.getBoundingClientRect().height),
        )
      await publish(withoutValues)
      // Assert
      cases.push({
        name: 'Show Variables and Play are 28 px high in the low rows of the replay footer, and Show Variables beside the event list keeps the pane’s 44 px',
        actual: { ...footerButton, nodeShowVariablesHeight },
        passed:
          footerButton.showVariablesHeight === 28 &&
          footerButton.showVariablesMinHeight === '28px' &&
          footerButton.showVariablesFontSize === '12px' &&
          footerButton.playMinHeight === '28px' &&
          footerButton.playHeight === 28 &&
          footerButton.hintFontSize === '12px' &&
          nodeShowVariablesHeight === 44,
      })

      // Act: the same moment with and without the hint, in a side bar at two widths (T-3, ER-18).
      // The playback details opened earlier in this flow are closed again: a learner's footer starts without them.
      await page.locator('#playback-options').evaluate((details) => {
        details.open = false
      })
      const sideBarTops = {}
      for (const width of [600, 300]) {
        await page.setViewportSize({ width, height: 720 })
        await publish(withValues)
        const before = await transportTops()
        await publish(withoutValues)
        sideBarTops[width] = {
          before,
          withHint: await transportTops(),
          // The footer scrolls inside itself once it reaches its greatest height; a hint that makes it scroll would hide controls.
          footerScrolls: await page
            .locator('#recording-transport')
            .evaluate((footer) => footer.scrollHeight > footer.clientHeight),
          hintShown: await page.locator('#playback-hint').isVisible(),
          footerHeight: await page
            .locator('#recording-transport')
            .evaluate((footer) =>
              Math.round(footer.getBoundingClientRect().height),
            ),
        }
      }
      await page.setViewportSize({ width: 600, height: 800 })
      // Assert
      cases.push({
        name: "the transport's buttons do not move when the values hint appears",
        actual: sideBarTops,
        passed:
          sideBarTops[600].before === sideBarTops[600].withHint &&
          sideBarTops[600].hintShown &&
          !sideBarTops[600].footerScrolls &&
          sideBarTops[300].before === sideBarTops[300].withHint &&
          sideBarTops[300].hintShown &&
          !sideBarTops[300].footerScrolls,
      })

      /** Says for each named part of the replay transport whether its whole box lies inside the transport's visible box. */
      const insideTransport = (selectors) =>
        page.evaluate((parts) => {
          const box = document
            .getElementById('recording-transport')
            .getBoundingClientRect()
          return Object.fromEntries(
            parts.map((selector) => {
              const part = document
                .querySelector(selector)
                .getBoundingClientRect()
              return [
                selector,
                part.height > 0 &&
                  part.top >= box.top &&
                  part.bottom <= box.bottom,
              ]
            }),
          )
        }, selectors)

      // Arrange: the moment whose values are not loaded, in a side bar at two widths (row 26, DR-1).
      const footerWithDetails = {},
        allPartsInside = {
          '#playback-toggle': true,
          '#playhead': true,
          '#playback-options > summary': true,
          '[data-action="reload-recording"]': true,
        }
      for (const width of [300, 600]) {
        await page.setViewportSize({ width, height: 720 })
        await publish(withoutValues)
        // Act: the learner opens Playback details by keyboard, and closes them again.
        await toggleByKeyboard('playback-options')
        const opened = await page
          .locator('#recording-transport')
          .evaluate((footer) => ({
            height: Math.round(footer.getBoundingClientRect().height),
            maxHeight: getComputedStyle(footer).maxHeight,
            focusedSummaryOf: document.activeElement.parentElement.id,
          }))
        const partsInside = await insideTransport([
          '#playback-toggle',
          '#playhead',
          '#playback-options > summary',
          '[data-action="reload-recording"]',
        ])
        await toggleByKeyboard('playback-options')
        footerWithDetails[width] = {
          ...opened,
          partsInside,
          scrollsAfterClosing: await page
            .locator('#recording-transport')
            .evaluate((footer) => footer.scrollHeight > footer.clientHeight),
          maxHeightAfterClosing: await page
            .locator('#recording-transport')
            .evaluate((footer) => getComputedStyle(footer).maxHeight),
        }
      }
      // Assert: 40vh of 720 px is 288 px; the closed footer keeps its 60vh (432 px).
      cases.push({
        name: 'with the values hint shown, opening Playback details in the Learning summary keeps the transport within 40% of a 720 px pane with Play, the playhead, the summary and Reload saved recording in view, and closing them leaves a footer that does not scroll',
        actual: footerWithDetails,
        passed:
          footerWithDetails[300].height <= 288 &&
          footerWithDetails[300].maxHeight === '288px' &&
          footerWithDetails[300].focusedSummaryOf === 'playback-options' &&
          JSON.stringify(footerWithDetails[300].partsInside) ===
            JSON.stringify(allPartsInside) &&
          !footerWithDetails[300].scrollsAfterClosing &&
          footerWithDetails[300].maxHeightAfterClosing === '432px' &&
          footerWithDetails[600].height <= 288 &&
          footerWithDetails[600].maxHeight === '288px' &&
          footerWithDetails[600].focusedSummaryOf === 'playback-options' &&
          JSON.stringify(footerWithDetails[600].partsInside) ===
            JSON.stringify(allPartsInside) &&
          !footerWithDetails[600].scrollsAfterClosing &&
          footerWithDetails[600].maxHeightAfterClosing === '432px',
      })

      // Arrange: a short side bar whose replay failed with a diagnostic of 12 lines (row 26, DR-1).
      await page.setViewportSize({ width: 960, height: 600 })
      const failedWithDiagnostic = {
        ...withValues,
        recording: {
          ...replay.recording,
          readiness: 'failed',
          reason: Array.from(
            { length: 12 },
            (_, line) => `Recorded source unavailable (line ${line + 1})`,
          ).join('\n'),
        },
      }
      await publish(failedWithDiagnostic)
      // Act: the learner opens Playback details and then Recording error details by keyboard.
      await toggleByKeyboard('playback-options')
      await toggleByKeyboard('playback-diagnostics', 'Space')
      const shortSideBar = await page.evaluate(() => {
        const transport = document.getElementById('recording-transport'),
          box = transport.getBoundingClientRect(),
          diagnosticText = document.getElementById(
            'playback-diagnostic',
          ).firstChild,
          firstLine = document.createRange()
        firstLine.setStart(diagnosticText, 0)
        firstLine.setEnd(diagnosticText, diagnosticText.data.indexOf('\n'))
        const firstLineBox = firstLine.getBoundingClientRect()
        return {
          transportHeight: Math.round(box.height),
          paneAboveTransport: Math.round(box.top),
          scrollsInside: transport.scrollHeight > transport.clientHeight,
          firstDiagnosticLine: firstLine.toString(),
          firstDiagnosticLineInside:
            firstLineBox.height > 0 &&
            firstLineBox.top >= box.top &&
            firstLineBox.bottom <= box.bottom,
          focusedSummaryOf: document.activeElement.parentElement.id,
        }
      })
      const errorDetailsInside = await insideTransport([
        '#playback-diagnostics > summary',
      ])
      await page.screenshot({
        path: `${options.output}/replay-recovery-short-side-bar.png`,
      })
      // Assert: 40% of 600 px is 240 px, so 360 px of the pane stay above the transport.
      cases.push({
        name: 'in a 960 x 600 Learning summary a failed replay with Playback details and Recording error details open leaves 60% of the pane above the transport, which scrolls inside itself and shows the opened error details',
        actual: { ...shortSideBar, errorDetailsInside },
        passed:
          shortSideBar.transportHeight <= 240 &&
          shortSideBar.paneAboveTransport >= 360 &&
          shortSideBar.scrollsInside &&
          errorDetailsInside['#playback-diagnostics > summary'] &&
          shortSideBar.firstDiagnosticLine ===
            'Recorded source unavailable (line 1)' &&
          shortSideBar.firstDiagnosticLineInside &&
          shortSideBar.focusedSummaryOf === 'playback-diagnostics',
      })

      // Act: both disclosures of the transport are measured as targets, and their label against the status beside it (row 62).
      const disclosureTargets = await page.evaluate(() => {
        const summaryHeight = (id) =>
            Math.round(
              document.querySelector(`#${id} > summary`).getBoundingClientRect()
                .height,
            ),
          // The top of an element's first line of text.
          textTop = (element) => {
            const text = document.createRange()
            text.selectNodeContents(element)
            return Math.round(text.getClientRects()[0].top)
          },
          // The label stands on the status line while the details are closed; opened, they take the line below it.
          details = document.getElementById('playback-options')
        details.open = false
        const [labelTop, statusTop] = [
          textTop(document.querySelector('#playback-options > summary')),
          textTop(document.getElementById('recording-status')),
        ]
        details.open = true
        return {
          playbackDetails: summaryHeight('playback-options'),
          recordingErrorDetails: summaryHeight('playback-diagnostics'),
          summaryMinHeight: getComputedStyle(
            document.querySelector('#playback-options > summary'),
          ).minHeight,
          labelTop,
          statusTop,
          marker: getComputedStyle(
            document.querySelector('#playback-options > summary'),
          ).display,
        }
      })
      // Assert
      cases.push({
        name: 'Playback details is a target of 28 px in the low rows of the replay footer, with its label on the line of the status, and Recording error details inside it one of 44 px',
        actual: disclosureTargets,
        passed:
          disclosureTargets.playbackDetails === 28 &&
          disclosureTargets.recordingErrorDetails === 44 &&
          disclosureTargets.summaryMinHeight === '28px' &&
          Math.abs(disclosureTargets.labelTop - disclosureTargets.statusTop) <=
            1 &&
          // The summary keeps its disclosure triangle.
          disclosureTargets.marker === 'list-item',
      })
      // The details are closed again: a learner's footer starts without them.
      await page.locator('#playback-options').evaluate((details) => {
        details.open = false
        document.getElementById('playback-diagnostics').open = false
      })
      await page.setViewportSize({ width: 600, height: 800 })

      // Arrange: a replay with nothing to report: no error, no hint, no removal, no saved study, no layout notice (row 63, ND-5).
      await publish(withValues)
      // Act: every status region that can be empty is read before it has text.
      const emptyStatusRegions = await page.evaluate(() =>
        [
          'errors',
          'presentation-status',
          'recording-save-state',
          'playback-hint',
          'application-covered-remedy',
          'node-history-hint',
          'delete-study-status',
        ].map((id) => {
          const region = document.getElementById(id),
            // False when the region or an ancestor is `display:none`, or a closed disclosure holds it.
            isRendered = region.checkVisibility()
          // What the region adds to the height of its parent: none when the parent is as tall without it.
          const parentHeight = () =>
              region.parentElement.getBoundingClientRect().height,
            withRegion = parentHeight()
          region.style.display = 'none'
          const withoutRegion = parentHeight()
          region.style.display = ''
          return {
            id,
            role: region.getAttribute('role'),
            text: region.textContent,
            isRendered,
            height: region.getBoundingClientRect().height,
            roomTaken: withRegion - withoutRegion,
          }
        }),
      )
      // Assert
      cases.push({
        name: 'each status region of the Study pane is in the page before it has text, rendered and taking no room, so its first text is a change of a region that exists',
        actual: emptyStatusRegions,
        passed:
          JSON.stringify(emptyStatusRegions) ===
          JSON.stringify(
            [
              ['errors', 0],
              ['presentation-status', 0],
              ['recording-save-state', 0],
              ['playback-hint', 0],
              // Hidden from sight in the summary by a 1 px clip; the bottom panel shows it as a line.
              ['application-covered-remedy', 1],
              ['node-history-hint', 0],
              ['delete-study-status', 0],
            ].map(([id, height]) => ({
              id,
              role: 'status',
              text: '',
              isRendered: true,
              height,
              roomTaken: 0,
            })),
          ),
      })

      // Arrange: Live, then Overview, then Recording: the Recording tab closes "Study view and pane controls", and the presentation has nothing to report (row 74).
      const presentationOf = (layoutConfirmed) =>
        openPresentation({ layoutConfirmed })
      await publish({ ...options.message, contentTab: 'live' })
      await publish({ ...options.message, contentTab: 'overview' })
      await publish({ ...withValues, presentation: presentationOf(true) })
      /** Reads the presentation status and what stands around it: whether the pane controls are open, the line's height, how far it starts below the title's row, and whether the pane controls stand below it. */
      const presentationLine = () =>
        page.evaluate(() => {
          const line = document
              .getElementById('presentation-status')
              .getBoundingClientRect(),
            disclosure = document.getElementById('reader-options')
          return {
            disclosureOpen: disclosure.open,
            height: Math.round(line.height),
            belowTitle: Math.round(
              line.top -
                document
                  .querySelector('.learning-header')
                  .getBoundingClientRect().bottom,
            ),
            controlsBelow: disclosure.getBoundingClientRect().top > line.bottom,
          }
        })
      const statusBeforeNotice = {
        region: await statusRegion('presentation-status'),
        line: await presentationLine(),
        looks: await looksAsWithout('#presentation-status'),
      }
      // Act: the host reports that the layout is not confirmed, and then that it is.
      await publish({ ...withValues, presentation: presentationOf(false) })
      const statusWithNotice = {
        region: await statusRegion('presentation-status'),
        line: await presentationLine(),
      }
      await publish({ ...withValues, presentation: presentationOf(true) })
      const statusAfterNotice = {
        region: await statusRegion('presentation-status'),
        line: await presentationLine(),
        looks: await looksAsWithout('#presentation-status'),
      }
      // Assert
      cases.push({
        name: 'in a replay, which folds Study view and pane controls below the explanation, the presentation status is in the page, rendered and empty, and the pane looks as it does without it; a layout that is not confirmed is its first text, shown under the title, and a confirmed layout empties it again',
        actual: { statusBeforeNotice, statusWithNotice, statusAfterNotice },
        passed:
          JSON.stringify(statusBeforeNotice) ===
            JSON.stringify({
              region: emptyRegion('presentation-status'),
              line: {
                disclosureOpen: false,
                height: 0,
                belowTitle: 12,
                controlsBelow: true,
              },
              looks: { moved: [], samePixels: true },
            }) &&
          JSON.stringify(statusWithNotice) ===
            JSON.stringify({
              region: {
                ...emptyRegion('presentation-status'),
                text: 'Layout not confirmed. Restore it or focus a pane under More.',
              },
              line: {
                disclosureOpen: false,
                height: 24,
                belowTitle: 12,
                controlsBelow: true,
              },
            }) &&
          JSON.stringify(statusAfterNotice) ===
            JSON.stringify(statusBeforeNotice),
      })

      // Arrange: native Summary can be 299 px wide within an ordinary expanded editor.
      await page.setViewportSize({ width: 299, height: 928 })
      await publish({ ...withValues, presentation: presentationOf(true) })
      const compactEmptyBefore = await statusRegion('presentation-status')
      const compactLooksBefore = await looksAsWithout('#presentation-status')
      // Act: disclose an unconfirmed layout, then expand its controls and confirm it.
      await publish({ ...withValues, presentation: presentationOf(false) })
      const compactClosedNotice = await presentationLine()
      await openMore()
      await page.locator('#reader-options > summary').click()
      const compactOpenNotice = await presentationLine()
      await publish({ ...withValues, presentation: presentationOf(true) })
      const compactEmptyAfter = await statusRegion('presentation-status')
      const compactLooksAfter = await looksAsWithout('#presentation-status')
      // Assert: compact replay retains the status gap required in both native hosts.
      cases.push({
        name: 'a 299 px learning summary places its layout notice eight pixels below the title, above closed and expanded pane controls, and clears it without an empty band',
        actual: {
          compactClosedNotice,
          compactOpenNotice,
          compactEmptyBefore,
          compactEmptyAfter,
          compactLooksBefore,
          compactLooksAfter,
        },
        passed:
          compactClosedNotice.disclosureOpen === false &&
          compactClosedNotice.belowTitle === 8 &&
          compactClosedNotice.controlsBelow &&
          compactOpenNotice.disclosureOpen === true &&
          compactOpenNotice.belowTitle === 8 &&
          compactOpenNotice.controlsBelow &&
          JSON.stringify(compactEmptyBefore) ===
            JSON.stringify(emptyRegion('presentation-status')) &&
          JSON.stringify(compactEmptyAfter) ===
            JSON.stringify(emptyRegion('presentation-status')) &&
          JSON.stringify(compactLooksBefore) ===
            JSON.stringify({ moved: [], samePixels: true }) &&
          JSON.stringify(compactLooksAfter) ===
            JSON.stringify({ moved: [], samePixels: true }),
      })
      await page.locator('#reader-options > summary').click()
      await page.setViewportSize({ width: 600, height: 800 })

      // Arrange: a press on the replay thumb that moves nothing fires neither input nor change (SD-17).
      await publish(withValues)
      const playheadValue = () =>
        page.locator('#playhead').evaluate((playhead) => playhead.value)
      await page
        .locator('#playhead')
        .dispatchEvent('pointerdown', { bubbles: true })
      // Act: the host answers a keyboard seek with a new presented position.
      await publish({
        ...withValues,
        recording: { ...replay.recording, presentedMs: 3000 },
      })
      const afterPressWithoutDrag = await playheadValue()
      // A drag holds the thumb under the pointer until it ends, also when it ends without a change event.
      await page.locator('#playhead').evaluate((playhead) => {
        playhead.value = '5000'
        playhead.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await publish({
        ...withValues,
        recording: { ...replay.recording, presentedMs: 3500 },
      })
      const whileDragging = await playheadValue()
      await page
        .locator('#playhead')
        .dispatchEvent('pointercancel', { bubbles: true })
      await publish({
        ...withValues,
        recording: { ...replay.recording, presentedMs: 3600 },
      })
      const afterCancelledDrag = await playheadValue()
      // Assert
      cases.push({
        name: 'a press on the replay thumb without a drag does not stop the playhead from following a keyboard seek',
        actual: { afterPressWithoutDrag, whileDragging, afterCancelledDrag },
        passed:
          afterPressWithoutDrag === '3000' &&
          whileDragging === '5000' &&
          afterCancelledDrag === '3600',
      })

      // Arrange: keyboard focus on Show Variables (SD-15).
      await publish(withoutValues)
      await page.locator('#playback-show-variables').focus()
      // Act: the learner presses it, and the values load.
      await page.keyboard.press('Enter')
      await publish(withValues)
      // Assert
      cases.push({
        name: 'after Show Variables is pressed by keyboard and the values load, focus rests on Play, not on the document body (replay)',
        actual: await focusedControl(),
        passed: (await focusedControl()) === 'playback-toggle',
      })

      // Arrange: the same press, but the editor moved the focus to Run and Debug, so this document has none (DR-24).
      await publish(withoutValues)
      await page.locator('#playback-show-variables').focus()
      await page.keyboard.press('Enter')
      await leavePane()
      // Act: the values load while the learner is in Run and Debug; later the learner returns to the pane.
      await publish(withValues)
      const focusWhileAway = await focusedControl()
      await returnToPane()
      const focusOnReturn = await focusedControl()
      // Assert
      cases.push({
        name: "when Show Variables is hidden while the pane does not have the focus, the pane's focus is on Play when the learner returns",
        actual: { focusWhileAway, focusOnReturn },
        passed:
          focusWhileAway !== 'playback-toggle' &&
          focusOnReturn === 'playback-toggle',
      })

      // Arrange: a Node test history of two stops whose first, selected stop has no native values (SD-15, the Node button).
      const nodeWithoutNativeValues = {
          ...twoStops,
          revision: revisionAt(13),
          nodeHistoryPosition: {
            ...nodeStop,
            nativeValuesUninspected: true,
          },
          nodeHistoryPlayback: {
            mode: 'paused',
            sequence: 2,
            positionMs: 1200,
            startMs: 0,
            endMs: 1500,
            loading: false,
          },
        },
        nodeWithNativeValues = {
          ...nodeWithoutNativeValues,
          revision: revisionAt(14),
          nodeHistoryPosition: nodeStop,
        }
      await publish(nodeWithoutNativeValues)
      await page.locator('#node-history-show-variables').focus()
      // Act
      await page.keyboard.press('Enter')
      await publish(nodeWithNativeValues)
      // Assert
      cases.push({
        name: 'after Show Variables is pressed by keyboard and the values load, focus rests on the summary’s title heading, not on the document body (Node test history)',
        actual: await focusedControl(),
        // The summary's fallback (Cycle 0051, DS-E): the moment block's step heading, else the title heading; this stop has no saved learning, so no step heading.
        passed: (await focusedControl()) === 'title',
      })

      // Value: protects=a keyboard learner on Inspect in native debugger keeps the pane's focus when the control is hidden (the stop's values load, or Play moves to an output), as with Show Variables: it goes to the first usable control of the transport, never to the document body; fails_when=Inspect is hidden through `hidden` alone, so the focused control disappears and the focus falls to the body; why_new=F292 (OCR batch C): the Inspect control was hidden with no focus handling; seam=none; no_claim=the host's answer to the press or native pixels
      // Arrange: the selected stop has no native values, so Inspect in native debugger is offered, and the keyboard stands on it.
      await publish(nodeWithoutNativeValues)
      await page.locator('#node-history-inspect').focus()
      const inspectFocused = await page.evaluate(
        () => document.activeElement?.id,
      )
      // Act: the values load, so the control is hidden.
      await publish(nodeWithNativeValues)
      const afterInspectHidden = await page.evaluate(() => ({
        inspectHidden: document.getElementById('node-history-inspect').hidden,
        focusedId: document.activeElement?.id ?? '',
        inTransport: document
          .getElementById('recording-transport')
          .contains(document.activeElement),
      }))
      // Assert
      cases.push({
        name: 'when Inspect in native debugger is hidden while the keyboard stands on it, the focus goes to the summary’s fallback heading, not to the document body',
        actual: { inspectFocused, afterInspectHidden },
        passed:
          inspectFocused === 'node-history-inspect' &&
          afterInspectHidden.inspectHidden &&
          // The summary's fallback (Cycle 0051, DS-E): no saved learning, so the title heading.
          afterInspectHidden.focusedId === 'title',
      })

      // Act: Play cannot take the focus at the end of a recording (PC-3.7).
      const atRecordingEnd = {
        ...withValues,
        recording: { ...replay.recording, presentedMs: 8000 },
      }
      await publish({
        ...atRecordingEnd,
        recording: {
          ...atRecordingEnd.recording,
          nativeValuesUninspected: true,
        },
      })
      await page.locator('#playback-show-variables').focus()
      await publish(atRecordingEnd)
      const focusAtRecordingEnd = await page.evaluate(() => ({
        playDisabled: document.getElementById('playback-toggle').disabled,
        focused: document.activeElement.getAttribute('aria-label'),
      }))
      // Act: while the replay loads its next moment the toggle is Pause and stays usable.
      await publish(withoutValues)
      await page.locator('#playback-show-variables').focus()
      await publish({
        ...withValues,
        recording: {
          ...replay.recording,
          cleared: true,
          readiness: 'loading',
          requestedMs: 4000,
        },
      })
      const focusWhileLoading = await page.evaluate(() => ({
        focused: document.activeElement.id,
        label: document.activeElement.textContent,
      }))
      // Act: a Node test history with a single event, whose transport has no usable control, with its event list collapsed as it opens (DS16).
      await page.locator('#node-history-events-details').evaluate((details) => {
        details.open = false
      })
      const singleEvent = {
        ...nodeReader,
        nodeHistorySection: nodeSection,
        revision: revisionAt(15),
        nodeHistoryPlayback: {
          mode: 'paused',
          sequence: 2,
          positionMs: 1200,
          startMs: 1200,
          endMs: 1200,
          loading: false,
        },
      }
      await publish({
        ...singleEvent,
        nodeHistoryPosition: {
          ...nodeStop,
          nativeValuesUninspected: true,
        },
      })
      await page.locator('#node-history-show-variables').focus()
      await publish({
        ...singleEvent,
        nodeHistoryPosition: nodeStop,
      })
      const focusWithSingleEvent = await page.evaluate(() => ({
        transportDisabled: [
          'playback-toggle',
          'playhead',
          'previous-event',
          'next-event',
        ].every((id) => document.getElementById(id).disabled),
        focused: document.activeElement.id,
        focusedSequence: document.activeElement.dataset.nodeHistorySequence,
      }))
      // Assert
      cases.push({
        name: "when Play cannot be used as Show Variables leaves, focus goes to the first transport control that can: at the end of a recording and while a moment loads; in a history with a single event it goes to the summary's title heading",
        actual: {
          focusAtRecordingEnd,
          focusWhileLoading,
          focusWithSingleEvent,
        },
        passed:
          focusAtRecordingEnd.playDisabled &&
          focusAtRecordingEnd.focused === 'Replay from start' &&
          focusWhileLoading.focused === 'playback-toggle' &&
          focusWhileLoading.label === 'Pause' &&
          focusWithSingleEvent.transportDisabled &&
          // The summary's fallback (Cycle 0051, DS-E): the title heading, the shared transport having no usable control for one event.
          focusWithSingleEvent.focused === 'title' &&
          focusWithSingleEvent.focusedSequence === undefined,
      })
      await publish({ ...replay, revision: revisionAt(10) })
    } else {
      await page.setViewportSize({ width: 1200, height: 180 })
      await publish({
        ...options.message,
        revision: revisionAt(5),
        contentTab: 'recording',
        playbackPanelVisible: true,
        repositoryArticleAvailable: true,
        study: {
          terminal: true,
          studyOutcome: 'demonstrated',
          historyOutcome: 'saved',
          finalOutcome: 'demonstrated',
          recordingSave: { status: 'finalized', contextStatus: 'saved' },
        },
        recording: {
          revision: revisionAt(6),
          mode: 'paused',
          readiness: 'ready',
          cleared: false,
          presentedMs: 2000,
          range: { startMs: 0, endMs: 5000, endKnown: true },
          recordingStatus: 'finalized',
        },
      })
      cases.push({
        name: 'bottom panel presents playback without duplicate learning or library sections',
        passed:
          (await page.locator('#recording-transport').isVisible()) &&
          !(await page.locator('.learning-header').isVisible()) &&
          !(await page.locator('#observed-moments').isVisible()) &&
          !(await page.locator('#saved-studies').isVisible()) &&
          !(await page.locator('[data-action="open-article"]').isVisible()) &&
          !(await page.locator('#recording-save-state').isVisible()) &&
          !(await page.locator('#evidence-details').isVisible()) &&
          (await page.locator('#playback-toggle').isEnabled()),
      })
      const compactPanel = await page.evaluate(() => ({
        transportTop: document
          .getElementById('recording-transport')
          .getBoundingClientRect().top,
        playTop: document
          .getElementById('playback-toggle')
          .getBoundingClientRect().top,
        viewportHeight: window.innerHeight,
      }))
      cases.push({
        name: 'short bottom panel keeps replay controls at its visible top edge',
        actual: compactPanel,
        passed:
          compactPanel.transportTop <= 16 &&
          compactPanel.playTop < compactPanel.viewportHeight,
      })
      await page.locator('#playback-toggle').click()
      const play = await page.evaluate(() =>
        window.sent.filter((value) => value.type === 'playback').at(-1),
      )
      cases.push({
        name: 'bottom panel uses the current recording revision for playback',
        passed:
          play.action === 'play' &&
          play.revision === revisionAt(5) &&
          play.expectedRevision === revisionAt(6),
      })
      await publish({
        ...options.message,
        revision: revisionAt(6),
        contentTab: 'recording',
        playbackPanelVisible: true,
        errors: [
          'The editor did not retain the requested Codebook layout. '.repeat(
            12,
          ),
        ],
        recording: {
          revision: revisionAt(6),
          mode: 'paused',
          readiness: 'ready',
          cleared: false,
          presentedMs: 2000,
          range: { startMs: 0, endMs: 5000, endKnown: true },
          recordingStatus: 'finalized',
        },
      })
      const errorPanel = await page.evaluate(() => ({
        transportTop: document
          .getElementById('recording-transport')
          .getBoundingClientRect().top,
        errorTop: document.getElementById('errors').getBoundingClientRect().top,
      }))
      cases.push({
        name: 'layout errors stay below the replay controls in a short panel',
        actual: errorPanel,
        passed:
          errorPanel.transportTop <= 16 &&
          errorPanel.errorTop > errorPanel.transportTop,
      })
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      const scrolledPanel = await page.evaluate(() => ({
        transportTop: document
          .getElementById('recording-transport')
          .getBoundingClientRect().top,
        scrollY: window.scrollY,
      }))
      cases.push({
        name: 'short panel keeps playback accessible after its error area scrolls',
        actual: scrolledPanel,
        passed: scrolledPanel.scrollY > 0 && scrolledPanel.transportTop <= 16,
      })
      await page.screenshot({
        path: `${options.output}/bottom-playback-panel.png`,
      })
      // Arrange: the bottom panel's transport starts at the panel's top, so its hint stands below the controls (T-3, ER-18).
      const panelReplay = {
        ...options.message,
        revision: revisionAt(7),
        contentTab: 'recording',
        playbackPanelVisible: true,
        replayMoment: 'Recorded state · stop 1 of 2',
        recording: {
          revision: revisionAt(6),
          mode: 'paused',
          readiness: 'ready',
          cleared: false,
          presentedMs: 2000,
          range: { startMs: 0, endMs: 5000, endKnown: true },
          recordingStatus: 'finalized',
        },
      }
      await publish(panelReplay)
      await page.evaluate(() => window.scrollTo(0, 0))
      const panelTopsBefore = await transportTops()
      // Act
      await publish({
        ...panelReplay,
        recording: { ...panelReplay.recording, nativeValuesUninspected: true },
      })
      const panelTopsWithHint = await transportTops(),
        panelHintBelowControls = await page.evaluate(
          () =>
            document.getElementById('playback-hint').getBoundingClientRect()
              .top >
            document.getElementById('playback-toggle').getBoundingClientRect()
              .bottom,
        )
      // Assert
      cases.push({
        name: "in the bottom panel the transport's buttons do not move when the values hint appears",
        actual: { panelTopsBefore, panelTopsWithHint, panelHintBelowControls },
        passed: panelTopsBefore === panelTopsWithHint && panelHintBelowControls,
      })
      // Act: the hint and its button are measured against the page of a panel 180 px high, which is 145 px high under the editor's own row.
      await page.setViewportSize({ width: 1200, height: 145 })
      const panelHint = await page.evaluate(() => {
        const hint = document
            .getElementById('playback-hint')
            .getBoundingClientRect(),
          control = document
            .getElementById('playback-show-variables')
            .getBoundingClientRect()
        return {
          panelHeight: window.innerHeight,
          buttonHeight: Math.round(control.height),
          buttonBottom: Math.round(control.bottom),
          hintBottom: Math.round(hint.bottom),
          buttonAboveHint: control.bottom <= hint.top,
        }
      })
      await page.screenshot({
        path: `${options.output}/bottom-panel-values-hint.png`,
      })
      await page.setViewportSize({ width: 1200, height: 180 })
      // Assert
      cases.push({
        name: 'in a bottom panel 180 px high Show Variables stands among the controls and the values hint under them, both inside the panel',
        actual: panelHint,
        passed:
          panelHint.panelHeight === 145 &&
          panelHint.buttonHeight === 28 &&
          panelHint.buttonBottom <= 145 &&
          panelHint.hintBottom <= 145 &&
          panelHint.buttonAboveHint,
      })

      // Arrange: the bottom panel alone shows the replay (the summary is collapsed), and its transport has no line above the moment (rows 26 and 60, DR-3, ND-2).
      await publish(panelReplay)
      /** Reads the bottom panel's remedy line: its text, whether it is rendered and takes room, where it stands and how tall the transport is with it. */
      const panelRemedy = () =>
        page.evaluate(() => {
          const region = document.getElementById('application-covered-remedy'),
            box = region.getBoundingClientRect(),
            style = getComputedStyle(region)
          return {
            role: `${region.getAttribute('role')}/${region.getAttribute('aria-live')}`,
            text: region.textContent,
            display: style.display,
            fontSize: style.fontSize,
            isMuted: region.classList.contains('muted'),
            height: Math.round(box.height),
            width: Math.round(box.width),
            belowStatus:
              box.top >=
              document
                .getElementById('recording-status')
                .getBoundingClientRect().bottom,
            insideViewport: box.top >= 0 && box.bottom <= window.innerHeight,
            status: document.getElementById('recording-status').textContent,
            transportHeight: Math.round(
              document
                .getElementById('recording-transport')
                .getBoundingClientRect().height,
            ),
          }
        })
      const panelBeforeCovered = await panelRemedy()
      // Act: another tab comes in front of the recorded application, and leaves again.
      await publish({
        ...panelReplay,
        recording: { ...panelReplay.recording, applicationCovered: true },
      })
      const panelWhileCovered = await panelRemedy()
      await page.screenshot({
        path: `${options.output}/bottom-panel-covered-remedy.png`,
      })
      await publish(panelReplay)
      const panelAfterReturnToFront = await panelRemedy()
      // Assert
      cases.push({
        name: 'in the bottom panel a covered recorded application is named in the transport’s status and the remedy is a visible 12 px line under it, in a status region that is rendered and takes no room before',
        actual: {
          panelBeforeCovered,
          panelWhileCovered,
          panelAfterReturnToFront,
        },
        passed:
          panelBeforeCovered.role === 'status/polite' &&
          panelBeforeCovered.text === '' &&
          panelBeforeCovered.display !== 'none' &&
          panelBeforeCovered.height === 0 &&
          panelWhileCovered.status ===
            'Recorded state · stop 1 of 2 · Recorded application is covered by another tab' &&
          panelWhileCovered.text ===
            'Bring the Recorded application tab to the front to show this moment again.' &&
          panelWhileCovered.height === 18 &&
          panelWhileCovered.width > 400 &&
          panelWhileCovered.fontSize === '12px' &&
          panelWhileCovered.isMuted &&
          panelWhileCovered.belowStatus &&
          panelWhileCovered.insideViewport &&
          panelWhileCovered.transportHeight ===
            panelBeforeCovered.transportHeight + 18 &&
          panelAfterReturnToFront.text === '' &&
          panelAfterReturnToFront.transportHeight ===
            panelBeforeCovered.transportHeight,
      })

      // Act: the learner opens Playback details in the bottom panel, whose transport starts at the panel's top and is not a scroller (row 26, DR-1).
      await page.locator('#playback-options > summary').click()
      const panelTransportBound = await page
        .locator('#recording-transport')
        .evaluate((transport) => getComputedStyle(transport).maxHeight)
      await page.locator('#playback-options > summary').click()
      // Assert
      cases.push({
        name: 'in the bottom panel the transport is not bounded while Playback details are open',
        actual: panelTransportBound,
        passed: panelTransportBound === 'none',
      })

      // Arrange: the low strip (Cycle 0213) at the widths of an ordinary editor, a narrow one and a side by side pair, as high as the host makes it from the 258 px VS Code opens the panel's page at.
      const stripRecording = {
        ...panelReplay,
        replayFamily: 'browser',
        replayMoment: 'Recorded state · Before database insert',
        recording: {
          ...panelReplay.recording,
          studyId: 'strip',
          presentedMs: 18_400,
          range: { startMs: 0, endMs: 196_020, endKnown: true },
          historyTimeline: {
            status: 'mapped',
            gaps: [{ startMs: 30_000, endMs: 196_020 }],
            recordedPoints: [18_000],
          },
        },
      }
      const stripTest = {
        ...options.message,
        revision: revisionAt(7),
        replayFamily: 'test',
        playbackPanelVisible: true,
        replayMoment: 'Recorded state · stop 2 of 4',
        nodeHistory: {
          header: { studyId: 'strip-test' },
          entries: [],
          status: 'complete',
        },
        nodeHistoryEventCount: 6,
        nodeHistoryPlayback: {
          mode: 'paused',
          sequence: 3,
          positionMs: 420,
          startMs: 0,
          endMs: 900,
          loading: false,
          firstSequence: 1,
          lastSequence: 6,
        },
        nodeHistorySection: {
          status: '',
          pointer: '',
          applicationClosed: false,
          sameMomentStepIds: [],
          stepActions: {},
          events: 'Events (6)',
          verdict: '',
          previousStop: true,
          nextStop: true,
          timeline: {
            startMs: 0,
            endMs: 900,
            gaps: [{ startMs: 0, endMs: 900 }],
            recordedPoints: [420, 700],
          },
        },
        nodeHistoryCatalog: [],
      }
      const quickOperations = Array.from({ length: 9 }, (_, index) => ({
        index: index + 1,
        total: 9,
        kind: 'click',
        title: `Press ${index + 1}`,
        state: index === 2 ? 'failed' : 'done',
        atMs: 60_000 + index * 500,
      }))
      /** Publishes a replay into a page of this size and reads which of its controls a learner can see and press without scrolling, and what the page tells the host of its size. */
      const stripAt = async (width, height, message) => {
        await page.setViewportSize({ width, height })
        await page.evaluate(() => {
          window.sent = []
        })
        await publish(message)
        return page.evaluate(() => {
          const controls = [
            ...document.querySelectorAll(
              '#recording-transport :is(button,input,summary)',
            ),
          ].filter((control) => control.checkVisibility())
          const boxes = controls.map((control) =>
            control.getBoundingClientRect(),
          )
          /** Says whether a press in the middle of a control reaches it, which no other control and no edge of the panel then covers. */
          const isReached = (control, box) =>
            control.contains(
              document.elementFromPoint(
                (box.left + box.right) / 2,
                (box.top + box.bottom) / 2,
              ),
            )
          return {
            controls: controls.length,
            outOfReach: controls
              .filter(
                (control, index) =>
                  boxes[index].bottom > innerHeight ||
                  boxes[index].right > innerWidth ||
                  Math.min(boxes[index].width, boxes[index].height) < 24 ||
                  !isReached(control, boxes[index]),
              )
              .map((control) => control.id || control.textContent),
            isWider: document.documentElement.scrollWidth > innerWidth,
            markLines: new Set(
              [...document.querySelectorAll('.operation-mark')].map(
                (mark) => mark.getBoundingClientRect().top,
              ),
            ).size,
            reported: window.sent.findLast(({ type }) => type === 'strip-size'),
          }
        })
      }
      // protects=a learner has to scroll the low panel for a control, or cannot press one because another covers it; fails_when=a control falls below the page of the height the host gives it, is under 24 px, or the rows run out of the page; no_claim=that the host sets that height (replayPanelHeight.test.ts) and the fonts of an editor.
      for (const [kind, message, heights] of [
        // At 540 px the controls need a third row: more than the 111 px a panel of Cursor is fitted to in a wide window, and no more than one step above it.
        [
          'a page’s replay',
          stripRecording,
          { 1300: 138, 720: 138, 540: 171, 420: 138 },
        ],
        [
          'a page’s replay with nine quick operations',
          {
            ...stripRecording,
            recording: {
              ...stripRecording.recording,
              operations: quickOperations,
            },
          },
          { 1300: 198, 720: 198, 420: 198 },
        ],
        [
          'a page’s replay whose values are not loaded and whose first run was not seen',
          {
            ...stripRecording,
            recording: {
              ...stripRecording.recording,
              nativeValuesUninspected: true,
              firstExecutionNote: true,
            },
          },
          { 1300: 138, 720: 138, 420: 198 },
        ],
        ['a test’s replay', stripTest, { 1300: 138, 720: 138, 420: 138 }],
        // The question stands above the controls, so all of them need more room for as long as it is asked.
        [
          'a page’s replay under the question whether to open another one',
          {
            ...stripRecording,
            awaitedReplay: {
              studyId: 'another-study',
              sentence:
                'A chat opened another replay. Press Open Replay to show it.',
            },
          },
          { 1300: 205, 720: 205, 420: 260 },
        ],
      ])
        for (const [width, height] of Object.entries(heights)) {
          // Act
          const strip = await stripAt(Number(width), height, message)
          if (width !== '720')
            await page.screenshot({
              path: `${options.output}/strip-${width}-${kind.replace(/\W+/g, '-')}.png`,
            })
          // Assert
          cases.push({
            name: `in a bottom panel ${width} px wide every control of ${kind} is seen and can be pressed without scrolling, at a height of ${height} px`,
            actual: strip,
            passed:
              strip.controls >= 7 &&
              strip.outOfReach.length === 0 &&
              !strip.isWider &&
              strip.markLines === (kind.includes('operations') ? 2 : 0) &&
              strip.reported?.heightPx === height &&
              strip.reported.widthPx === Number(width) &&
              (width !== '540' || strip.reported.replay?.neededPx > 111) &&
              strip.reported.replay?.neededPx <= height &&
              (kind.includes('question')
                ? strip.reported.replay.neededPx > 111 &&
                  strip.reported.replay.limitPx > 145
                : strip.reported.replay.limitPx ===
                  (kind.includes('operations') ? 205 : 145)),
          })
        }
      // protects=the strip says how a recording is stored instead of which moment is shown, or a learner cannot find the exact time; fails_when=the moment's name, the clock, its exact seconds or the name of the striped part is missing, or an earlier word is back; no_claim=the host's choice of the name (describeReplayMoment.test.ts).
      const stripWords = async (message) => {
        await stripAt(1300, 138, message)
        return page.evaluate(() => ({
          words: document
            .getElementById('recording-transport')
            .innerText.split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
          exact: document.getElementById('playback-position').dataset.tooltip,
          spoken: document
            .getElementById('playhead')
            .getAttribute('aria-valuetext'),
        }))
      }
      const wordsOfPage = await stripWords(stripRecording),
        wordsOfTest = await stripWords({
          ...stripTest,
          nodeHistoryRefusal: 'There is no next stop in this test replay.',
        })
      cases.push({
        name: 'the strip names the moment, the time as a clock and the unrecorded interval, keeps the exact seconds in the tooltip and the spoken value, and tells a refused move below',
        actual: { wordsOfPage, wordsOfTest },
        passed:
          JSON.stringify(wordsOfPage) ===
            JSON.stringify({
              words: [
                '?',
                '↤',
                '◀|',
                'Play',
                '|▶',
                'Recorded position',
                '0:18 / 3:16',
                'Recorded state · Before database insert',
                'Unrecorded interval',
                'Playback details',
                'Learning summary',
              ],
              exact: '18.40 s of 196.02 s',
              spoken: '18.40 s of 196.02 s',
            }) &&
          JSON.stringify(wordsOfTest) ===
            JSON.stringify({
              words: [
                '?',
                '↤',
                '◀|',
                'Play',
                '|▶',
                'Recorded position',
                '0:00.4 / 0:00.9',
                'Previous event',
                'Next event',
                'Recorded state · stop 2 of 4',
                'Test replay paused · There is no next stop in this test replay.',
                'Unrecorded interval',
                'Learning summary',
              ],
              exact: '0.42 s of 0.90 s',
              spoken: '0.42 s of recorded test time',
            }),
      })
      // protects=a learner in a narrow panel cannot read the name of the moment to its end, or reads it twice; fails_when=a name that is cut has no tooltip, or one that is seen whole has one; no_claim=the look of the tooltip (shortcutTooltip.test.ts).
      const longMoment =
        `Recorded state · ${'The server action checks the period '.repeat(6)}`.trim()
      const momentTooltips = []
      for (const message of [
        { ...stripTest, replayMoment: longMoment },
        { ...stripRecording, replayMoment: longMoment },
        stripTest,
      ]) {
        await stripAt(720, 138, message)
        momentTooltips.push(
          await page.evaluate(() =>
            ['recorded-moment', 'recording-status'].map(
              (id) => document.getElementById(id).dataset.tooltip ?? '',
            ),
          ),
        )
      }
      cases.push({
        name: 'the strip tells the name of a moment whole in a tooltip where it is cut, and only there',
        actual: momentTooltips,
        passed:
          JSON.stringify(momentTooltips) ===
          JSON.stringify([
            [longMoment, ''],
            ['', longMoment],
            ['', ''],
          ]),
      })
      // protects=a learner who points at the slider of a low strip sees neither the slider nor the buttons beside it; fails_when=the tooltip with the six keys covers the row it belongs to, or leaves the panel; no_claim=the wording of the keys (shortcutTooltip.test.ts) and the fonts of an editor.
      // The two names have the same letter widths on a Mac and on the runner, whose own font is wider than those of the editors.
      await page.evaluate(() =>
        document.documentElement.style.setProperty(
          '--vscode-font-family',
          'Arial, "Liberation Sans"',
        ),
      )
      const stripTooltips = []
      for (const [width, height, message] of [
        [1300, 138, stripRecording],
        [810, 111, stripRecording],
        [810, 111, stripTest],
        [720, 138, stripTest],
        [420, 138, stripRecording],
      ]) {
        await stripAt(width, height, message)
        await page.locator('#playhead').hover()
        stripTooltips.push(
          await page.evaluate(() => {
            const tooltip = document
                .getElementById('shortcut-tooltip')
                .getBoundingClientRect(),
              slider = document
                .getElementById('playhead')
                .getBoundingClientRect()
            return {
              width: innerWidth,
              isInside:
                tooltip.top >= 0 &&
                tooltip.bottom <= innerHeight &&
                tooltip.left >= 0 &&
                tooltip.right <= innerWidth,
              // The slider's thumb runs along its middle.
              leavesThumb: tooltip.top > (slider.top + slider.bottom) / 2 + 6,
              coveredButtons: [
                ...document.querySelectorAll('.playback-row button'),
              ].filter(
                (button) =>
                  button.checkVisibility() &&
                  button.getBoundingClientRect().bottom > tooltip.top,
              ).length,
            }
          }),
        )
        await page.mouse.move(0, 0)
      }
      await page.evaluate(() =>
        document.documentElement.style.removeProperty('--vscode-font-family'),
      )
      cases.push({
        name: 'the tooltip of the strip’s slider stands inside the panel, below the slider and the buttons of its row, also in the lowest panel',
        actual: stripTooltips,
        passed:
          stripTooltips.length === 5 &&
          stripTooltips.every(
            ({ isInside, leavesThumb, coveredButtons }) =>
              isInside && leavesThumb && coveredButtons === 0,
          ),
      })
      // protects=a learner in a narrow panel gets buttons a screen reader cannot name; fails_when=the sign that stands for the words is read, or the words are gone; no_claim=how a screen reader speaks.
      await stripAt(420, 138, stripTest)
      const narrowNames = await page
        .getByRole('button', { name: 'Next event', exact: true })
        .evaluateAll((controls) =>
          controls.map((control) => ({
            sign: getComputedStyle(control, '::before').content,
            width: Math.round(control.getBoundingClientRect().width),
          })),
        )
      cases.push({
        name: 'in a narrow bottom panel the event buttons show a sign and keep their names',
        actual: narrowNames,
        passed:
          narrowNames.length === 1 &&
          narrowNames[0].sign.includes('›') &&
          narrowNames[0].width < 40,
      })
      await page.setViewportSize({ width: 1200, height: 180 })
      await publish(panelReplay)

      // Arrange: the bottom panel during a replay; it has no pane controls, so a presentation's status is the Study pane's to report (row 74).
      await publish(panelReplay)
      const panelStatusBeforeNotice = {
        region: await statusRegion('presentation-status'),
        looks: await looksAsWithout('#presentation-status'),
      }
      // Act: the host reports a layout that is not confirmed.
      await publish({
        ...panelReplay,
        presentation: openPresentation({ layoutConfirmed: false }),
      })
      const panelStatusWithNotice = {
        region: await statusRegion('presentation-status'),
        looks: await looksAsWithout('#presentation-status'),
      }
      // Assert
      cases.push({
        name: 'in the bottom panel, which has no pane controls, the presentation status is in the page, rendered and empty, and stays empty when the layout is not confirmed, so only the Study pane reports it; the panel looks as it does without the line',
        actual: { panelStatusBeforeNotice, panelStatusWithNotice },
        passed:
          JSON.stringify(panelStatusBeforeNotice) ===
            JSON.stringify({
              region: emptyRegion('presentation-status'),
              looks: { moved: [], samePixels: true },
            }) &&
          JSON.stringify(panelStatusWithNotice) ===
            JSON.stringify(panelStatusBeforeNotice),
      })

      // Arrange: the bottom panel during a replay, which shows the transport alone; no run is live and no study is shown (row 176).
      await publish(panelReplay)
      /** Reads the two status regions the bottom panel leaves out during a replay, the strip's height and whether the panel looks as it does without each of them. */
      const leftOutDuringReplay = async () => ({
        runtime: await statusRegion('runtime'),
        saveState: await statusRegion('recording-save-state'),
        stripHeight: await page
          .locator('.live-strip')
          .evaluate((strip) =>
            Math.round(strip.getBoundingClientRect().height),
          ),
        looksWithoutStrip: await looksAsWithout('.live-strip'),
        looksWithoutSaveState: await looksAsWithout('#recording-save-state'),
      })
      const replayAlone = await leftOutDuringReplay()
      // Act: a run starts during the replay and the shown study's recording is saved; then the replay is left while the run goes on.
      const runAndSavedStudy = {
        liveState: 'running',
        liveTitle: 'Repository operation',
        study: {
          terminal: true,
          studyOutcome: 'demonstrated',
          historyOutcome: 'saved',
          finalOutcome: 'demonstrated',
          recordingSave: { status: 'finalized', contextStatus: 'saved' },
        },
      }
      await publish({ ...panelReplay, ...runAndSavedStudy })
      const runStartedDuringReplay = await leftOutDuringReplay()
      await publish({
        ...options.message,
        revision: revisionAt(8),
        ...runAndSavedStudy,
      })
      const replayLeft = {
        runtime: await statusRegion('runtime'),
        saveState: await statusRegion('recording-save-state'),
        stopShown: await page.locator('[data-action="stop"]').isVisible(),
      }
      // Assert
      const emptyAndUnseen = {
        runtime: emptyRegion('runtime'),
        saveState: emptyRegion('recording-save-state'),
        stripHeight: 0,
        looksWithoutStrip: { moved: [], samePixels: true },
        looksWithoutSaveState: { moved: [], samePixels: true },
      }
      cases.push({
        name: 'in the bottom panel during a replay the live strip’s status and the recording’s save state are in the page, rendered and empty, and the panel looks as it does without them, also when a run starts and the recording is saved meanwhile; when the replay is left, the run’s state and the save state are their first texts',
        actual: { replayAlone, runStartedDuringReplay, replayLeft },
        passed:
          JSON.stringify(replayAlone) === JSON.stringify(emptyAndUnseen) &&
          JSON.stringify(runStartedDuringReplay) ===
            JSON.stringify(emptyAndUnseen) &&
          JSON.stringify(replayLeft) ===
            JSON.stringify({
              runtime: {
                ...emptyRegion('runtime'),
                text: 'Repository operation — running',
              },
              saveState: {
                ...emptyRegion('recording-save-state'),
                text: 'Recording saved.',
              },
              stopShown: true,
            }),
      })

      // Arrange: a retained Node journal must not add another transport to application replay (row 509); the host shows a selected test replay in the summary composition (Cycle 0051, DS-A).
      const nodeJournalWithoutReplay = {
        ...options.message,
        replayFamily: 'test',
        nodeHistory: {
          header: { studyId: 'node-study' },
          status: 'complete',
          entries: [
            {
              type: 'output',
              sequence: 1,
              elapsedMs: 0,
              channel: 'stdout',
              text: 'First recorded output',
            },
            {
              type: 'output',
              sequence: 2,
              elapsedMs: 1000,
              channel: 'stdout',
              text: 'Second recorded output',
            },
          ],
        },
        nodeHistoryEventCount: 2,
        nodeHistoryPosition: { sequence: 1, eventIndex: 0 },
        nodeHistoryPlayback: {
          mode: 'paused',
          sequence: 1,
          loading: false,
          startMs: 0,
          endMs: 1000,
          positionMs: 0,
        },
        nodeHistorySection: {
          status:
            'No result recorded · capture complete · 0 of 0 stops explained',
          position: 'Output · 0.00 s',
          notRecorded: 'Source and debugger not recorded at this moment.',
          pointer: 'Output up to this moment is in the Application pane.',
          applicationClosed: false,
          sameMomentStepIds: [],
          stepActions: {},
          events: 'Events (2)',
          verdict: 'No result recorded',
          previousStop: false,
          nextStop: false,
        },
      }
      await publish({
        ...panelReplay,
        ...nodeJournalWithoutReplay,
        replayFamily: 'browser',
        recording: panelReplay.recording,
      })
      // Act: inspect the unrelated controls and status regions, then return to the independent Node reader.
      const nodeDuringApplicationReplay = {
        regions: [
          await statusRegion('node-history-status'),
          await statusRegion('node-history-moment'),
          await statusRegion('node-history-hint'),
        ],
        height: await page
          .locator('#node-history')
          .evaluate((section) =>
            Math.round(section.getBoundingClientRect().height),
          ),
        applicationPlayVisible: await page
          .locator('#playback-toggle')
          .isVisible(),
        looks: await looksAsWithout('#node-history'),
      }
      await publish(nodeJournalWithoutReplay)
      const nodeAfterApplicationReplay = {
        status: await page.locator('#node-history-status').textContent(),
        sectionHeight: await page
          .locator('#node-history')
          .evaluate((section) =>
            Math.round(section.getBoundingClientRect().height),
          ),
        playVisible: await page.locator('#playback-toggle').isVisible(),
        playEnabled: await page.locator('#playback-toggle').isEnabled(),
        timelineVisible: await page.locator('#playhead').isVisible(),
        eventStepsVisible: await page.locator('#next-event').isVisible(),
        understood: await page.locator('#node-history-understood').isChecked(),
      }
      // Assert: empty rendered status nodes take no space; the normal Node reader keeps its own controls.
      cases.push({
        name: 'application replay in the bottom panel shows one transport and empty rendered Node status regions; leaving it for the test replay shows the shared transport alone, without marking understanding',
        actual: { nodeDuringApplicationReplay, nodeAfterApplicationReplay },
        passed:
          JSON.stringify(nodeDuringApplicationReplay) ===
            JSON.stringify({
              regions: [
                { ...emptyRegion('node-history-status'), role: 'status/null' },
                emptyRegion('node-history-moment'),
                emptyRegion('node-history-hint'),
              ],
              height: 0,
              applicationPlayVisible: true,
              looks: { moved: [], samePixels: true },
            }) &&
          // The test replay in the bottom panel shows the shared transport with its event steps and no second copy of the section (Cycle 0051, DS-D).
          JSON.stringify(nodeAfterApplicationReplay) ===
            JSON.stringify({
              status: '',
              sectionHeight: 0,
              playVisible: true,
              playEnabled: true,
              timelineVisible: true,
              eventStepsVisible: true,
              understood: false,
            }),
      })
      // Value: protects=while a browser replay holds the bottom panel the test replay's learning block is not drawn, so no step reads `No recorded event is linked to this step.` beside the recording, and the block returns with the replay's own Study message; fails_when=the block stays visible under the recording, its steps read the missing-event line, or it does not return when the browser replay is left; why_new=F153 (D20): a suppressed section still drew the learning block of the retired replay; seam=none; no_claim=the host's retiring of the test replay (studyWorkspaceTestReplayBrowser.test.ts) (stand-ins: the Study messages the host posts)
      // Arrange: a test replay with learning material and a browser replay in the bottom panel.
      const journalWithLearning = {
        ...nodeJournalWithoutReplay,
        nodeHistoryLearningSummary: {
          content: {
            question: 'Why does the job wait?',
            title: 'Job wait',
            summary: 'The job waits for its timer.',
            participants: [
              { id: 'test', label: 'Test' },
              { id: 'job', label: 'Job' },
            ],
            steps: [
              {
                id: 'wait',
                from: 'test',
                to: 'job',
                label: 'Wait for the timer',
                explanation: 'The timer fires after the delay.',
                evidence: 'observed',
                reference: {
                  type: 'stop',
                  sequence: 9,
                  sourceHash: 'a'.repeat(64),
                },
              },
            ],
          },
          positions: [],
        },
      }
      const learningBlock = () =>
        page.evaluate(() => ({
          blockHidden: document.getElementById('node-history-learning').hidden,
          noMaterialHidden: document.getElementById('node-history-no-material')
            .hidden,
          missingEventLines: Array.from(
            document.querySelectorAll('#node-learning-steps .muted'),
          ).filter((line) =>
            line.textContent.includes('No recorded event is linked'),
          ).length,
        }))
      // Act
      await publish({
        ...panelReplay,
        ...journalWithLearning,
        replayFamily: 'browser',
        recording: panelReplay.recording,
      })
      const learningDuringReplay = await learningBlock()
      await publish(journalWithLearning)
      const learningAfterReplay = await learningBlock()
      // Assert
      cases.push({
        name: 'while a replay of either family holds the bottom panel the test replay’s learning block and its missing-material line are not drawn there',
        actual: { learningDuringReplay, learningAfterReplay },
        // The test replay's learning block is the Learning summary's; the bottom panel shows its transport alone (Cycle 0051, DS-D).
        passed:
          JSON.stringify(learningDuringReplay) ===
            JSON.stringify({
              blockHidden: true,
              noMaterialHidden: true,
              missingEventLines: 0,
            }) &&
          JSON.stringify(learningAfterReplay) ===
            JSON.stringify({
              blockHidden: true,
              noMaterialHidden: true,
              missingEventLines: 0,
            }),
      })
      // Value: protects=a test replay's open token surviving a browser replay that holds the bottom panel, so the section is scrolled into view once it shows instead of the token being spent while it is not; fails_when=the token is spent on the first message that names it while the replay is shown, so the open never scrolls once the replay is left (F371); why_new=F371, the F156 case sends its token with the section already shown; seam=none; no_claim=where the host places the panes or that a hidden bottom-panel section scrolls anything (native check)
      // Arrange: a browser replay is shown in the bottom panel; the section's scrollIntoView is counted.
      await page.evaluate(() => {
        window.scrollsOfNodeHistory = 0
        document.getElementById('node-history').scrollIntoView = () => {
          window.scrollsOfNodeHistory++
        }
      })
      const scrollsOfNodeHistory = () =>
        page.evaluate(() => window.scrollsOfNodeHistory)
      const sectionShown = {
        ...panelReplay,
        recording: undefined,
        nodeHistorySection: { status: 'Test passed', position: 'Stop 1 of 1' },
        nodeHistoryScrollToken: 31,
      }
      // Act: the token arrives while the replay holds the panel; the replay is left, so the section shows; the same token arrives again.
      await publish({
        ...panelReplay,
        revision: revisionAt(40),
        nodeHistoryScrollToken: 31,
      })
      const scrollsWhileReplayHoldsPanel = await scrollsOfNodeHistory()
      await publish({ ...sectionShown, revision: revisionAt(41) })
      const scrollsWhenSectionShows = await scrollsOfNodeHistory()
      await publish({ ...sectionShown, revision: revisionAt(42) })
      const scrollsAfterRepeat = await scrollsOfNodeHistory()
      // Assert
      cases.push({
        name: 'a test replay’s open token that arrives while a browser replay holds the bottom panel scrolls the section into view once it shows, and only once',
        actual: {
          scrollsWhileReplayHoldsPanel,
          scrollsWhenSectionShows,
          scrollsAfterRepeat,
        },
        passed:
          scrollsWhileReplayHoldsPanel === 0 &&
          scrollsWhenSectionShows === 1 &&
          scrollsAfterRepeat === 1,
      })
    }
  }
  // The keyboard focus when a part of the pane leaves while it holds it (row 85): each case puts the focus on a control of that part, publishes the Study message under which the part leaves, and reads where the focus is; the same step with the focus on a control that stays must move nothing.
  /** Loads a fresh document of one pane at a size and waits until it is ready for its first Study message; `html` is the pane's document unless a case gives its own. */
  const openPane = async (kind, size, html = options.html[kind]) => {
    await page.setViewportSize(size)
    await page.goto(options.url)
    await page.evaluate(() => {
      window.sent = []
      window.acquireVsCodeApi = () => ({
        getState: () => undefined,
        setState() {},
        postMessage: (message) => window.sent.push(message),
      })
    })
    await page.setContent(html)
    await page.waitForFunction(() =>
      window.sent.some((message) => message.type === 'ready'),
    )
  }
  /** Opens the disclosures a case needs by script, as an arrangement: the pane then closes or hides them itself. */
  const openDisclosures = (ids) =>
    page.evaluate((ids) => {
      for (const id of ids) document.getElementById(id).open = true
    }, ids)
  /**
   * Runs one situation twice from the same start: with the focus on a control of the part that leaves, and with it on a control that stays. `between` are Study messages the host publishes before the part leaves, as while it works on a pressed control.
   * @returns The focus before and after the part left, and the focus of the second run after it, which must be the staying control.
   */
  const focusWhenPartLeaves = async ({
    before,
    opened = [],
    leaving,
    staying,
    between = [],
    after,
  }) => {
    const run = async (selector) => {
      await publish(before)
      await openDisclosures(opened)
      await page.locator(selector).first().focus()
      const held = await focusName()
      for (const message of between) await publish(message)
      await publish(after)
      return { held, then: await focusName() }
    }
    return { leaving: await run(leaving), staying: await run(staying) }
  }
  const storageError = 'Error: History not saved: disk is read-only',
    liveRun = {
      ...options.message,
      liveState: 'running',
      liveTitle: 'Repository operation',
    },
    stoppedRun = { ...liveRun, liveState: 'stopped' },
    openRecording = {
      ...options.message,
      contentTab: 'recording',
      recording: {
        revision: revisionAt(1),
        mode: 'paused',
        readiness: 'ready',
        cleared: false,
        presentedMs: 2000,
        range: { startMs: 0, endMs: 5000, endKnown: true },
        recordingStatus: 'finalized',
      },
    },
    overview = { ...options.message, contentTab: 'overview' },
    savedOne = {
      id: 'window_run-focus01',
      savedAt: '2026-09-20T00:00:10.000Z',
      profile: 'repository-browser',
      format: 'v3',
      outcome: 'demonstrated',
      metadata: 'validated',
    }
  const helpButtonName = 'button: Keyboard shortcuts ?'
  /**
   * Runs one situation in which the host disables a control while it works and then offers it again, twice from the same start: with the focus left where the press put it, and with the learner moving the focus to another control while the first is disabled.
   * @returns The focus on the control, while it is disabled and when it is offered again; and for the second run the focus after the control is offered again, which must still be the other control.
   */
  const focusWhenControlReturns = async ({
    before,
    opened = [],
    control,
    working,
    after,
    other,
  }) => {
    const press = async () => {
      await publish(before)
      await openDisclosures(opened)
      await page.locator(control).first().focus()
      const held = await focusName()
      await publish(working)
      return { held, whileDisabled: await focusName() }
    }
    const kept = await press()
    await publish(after)
    kept.offeredAgain = await focusName()
    await press()
    await page.locator(other).first().focus()
    await publish(after)
    return { kept, movedOn: await focusName() }
  }
  const recordedStops = [1000, 3000, 4000].map((elapsedMs, index) => ({
      id: `recorded-stop-${index}`,
      itemId: options.message.model.selection.itemId,
      title: 'Recorded stop',
      elapsedMs,
      at: '2026-09-27T00:00:00.000Z',
    })),
    /** A recording with three recorded stops, shown at one position: Next recorded stop can be used at 2 s and at 3 s. */
    recordingAt = (presentedMs, extra = {}) => ({
      ...openRecording,
      moments: recordedStops,
      ...extra,
      recording: { ...openRecording.recording, presentedMs },
    }),
    /** The same recording while a requested moment is not shown yet, which disables the recorded steps. */
    recordingPendingAt = (presentedMs, extra = {}) => {
      const shown = recordingAt(presentedMs, extra)
      return {
        ...shown,
        recording: { ...shown.recording, readiness: 'loading', cleared: true },
      }
    }
  const returningSituations = (paneName, otherBesideStop, extra = {}) => [
    {
      name: `in the ${paneName}, after Next recorded stop is pressed by keyboard and the requested moment is shown, the keyboard focus is on Next recorded stop again, so a second press steps on; a learner who moved the focus meanwhile keeps it`,
      before: recordingAt(2000, extra),
      control: '#next-moment',
      working: recordingPendingAt(2000, extra),
      after: recordingAt(3000, extra),
      other: '#playback-toggle',
      expected: ['next-moment', 'playback-toggle'],
    },
    {
      name: `in the ${paneName}, when Stop is disabled while the host works and offered again because the run goes on, the keyboard focus is on Stop again; a learner who moved the focus meanwhile keeps it`,
      before: { ...liveRun, ...extra },
      control: '[data-action="stop"]',
      working: { ...liveRun, ...extra, busy: true },
      after: { ...liveRun, ...extra },
      other: otherBesideStop.selector,
      expected: ['stop', otherBesideStop.name],
    },
  ]
  /** Adds one case a situation of {@link focusWhenControlReturns}. */
  const addReturningCases = async (situations) => {
    for (const situation of situations) {
      const actual = await focusWhenControlReturns(situation)
      cases.push({
        name: situation.name,
        actual,
        passed:
          JSON.stringify(actual) ===
          JSON.stringify({
            kept: {
              held: situation.expected[0],
              whileDisabled: 'body',
              offeredAgain: situation.expected[0],
            },
            movedOn: situation.expected[1],
          }),
      })
    }
  }

  // Arrange: the Study pane.
  await openPane('context', { width: 600, height: 800 })
  await publish(options.message)
  const studyPaneSituations = [
    {
      name: 'in the Study pane, when the run stops while Stop holds the keyboard focus, the live strip leaves and the focus goes to the selected content tab, not to the document body; a focus outside the strip stays where it was',
      before: liveRun,
      leaving: '[data-action="stop"]',
      staying: '[data-action="outline"]',
      after: stoppedRun,
      expected: ['stop', 'live-tab', 'outline'],
    },
    {
      name: 'in the Study pane, when Stop is pressed, the host first reports that it is working, which disables Stop under the focus, and then that the run stopped: the focus goes to the selected content tab, not to the document body; a focus outside the strip stays where it was',
      before: liveRun,
      leaving: '[data-action="stop"]',
      staying: '[data-action="outline"]',
      between: [{ ...liveRun, busy: true }],
      after: stoppedRun,
      expected: ['stop', 'live-tab', 'outline'],
    },
    {
      name: 'in the Study pane, when the bottom panel takes the transport over while Play holds the keyboard focus, the focus goes to the summary’s title, not to the document body; a focus outside the transport stays where it was',
      before: openRecording,
      opened: ['replay-more'],
      leaving: '#playback-toggle',
      staying: '[data-action="outline"]',
      after: { ...openRecording, playbackPanelVisible: true },
      expected: ['playback-toggle', 'title', 'outline'],
    },
    {
      name: 'in the Study pane, when the recording is left while Play holds the keyboard focus, the transport leaves and the focus goes to the selected content tab, not to the document body; a focus on a control behind More is on that control again in its own place',
      before: openRecording,
      opened: ['replay-more'],
      leaving: '#playback-toggle',
      staying: '[data-action="outline"]',
      after: options.message,
      expected: ['playback-toggle', 'live-tab', 'outline'],
    },
    {
      name: 'in the Study pane, when Retry storage / refresh leaves after its press because the error is gone, the focus goes to the selected content tab, not to the document body; a focus on another control stays where it was',
      before: { ...options.message, errors: [storageError] },
      leaving: '#study-content > [data-action="retry"]',
      staying: '[data-action="outline"]',
      after: options.message,
      expected: ['retry', 'live-tab', 'outline'],
    },
    {
      name: 'in the Study pane, when Save preference leaves after its press because the preference is saved, the focus goes to the summary of View options, which holds the button, not to the document body; a focus on another control stays where it was',
      before: {
        ...overview,
        presentation: openPresentation({ preference: { status: 'failed' } }),
      },
      opened: ['reader-options', 'presentation-options'],
      leaving: '[data-presentation="save-preference"]',
      staying: '[data-action="outline"]',
      after: {
        ...overview,
        presentation: openPresentation({ preference: { status: 'saved' } }),
      },
      expected: ['button: Save preference', 'summary: View options', 'outline'],
    },
    {
      name: 'in the Study pane, when a recording opens and takes the pane controls behind More while one of them holds the keyboard focus, the focus goes to the summary’s title, not to the document body, also from a control of another part that goes there',
      before: overview,
      opened: ['reader-options'],
      leaving: '[data-action="read-app"]',
      staying: '[data-action="outline"]',
      after: openRecording,
      expected: ['read-app', 'title', 'outline', 'title'],
    },
    {
      name: 'in the Study pane, when Recording error details leave because the replay no longer fails while their summary holds the keyboard focus, the focus goes to the summary of Playback details, which holds them, not to the document body; a focus outside stays where it was',
      before: {
        ...openRecording,
        recording: {
          ...openRecording.recording,
          readiness: 'failed',
          reason: 'A recorded frame is missing.',
        },
      },
      opened: ['playback-options', 'playback-diagnostics', 'replay-more'],
      leaving: '#playback-diagnostics > summary',
      staying: '[data-action="outline"]',
      after: openRecording,
      expected: [
        'summary: Recording error details',
        'summary: Playback details',
        'outline',
      ],
    },
    {
      name: 'in the Study pane, when Open article leaves after its press because the article is open, the focus goes to the selected content tab, not to the document body; a focus on another control stays where it was',
      before: { ...options.message, repositoryArticleAvailable: true },
      leaving: '[data-action="open-article"]',
      staying: '[data-action="outline"]',
      after: {
        ...options.message,
        repositoryArticleAvailable: true,
        repositoryReturnAvailable: true,
      },
      expected: ['open-article', 'live-tab', 'outline'],
    },
    {
      name: 'in the Study pane, when the selected observation starts to load while Open current file holds the keyboard focus, the observation’s part leaves and the focus goes to the selected content tab, not to the document body; a focus outside that part stays where it was',
      before: options.message,
      leaving: '[data-action="current-file"]',
      staying: '[data-action="outline"]',
      after: { ...options.message, loading: true },
      expected: ['current-file', 'live-tab', 'outline'],
    },
    {
      name: 'in the Study pane, when the host changes the content tab while Read the linked source of the Overview holds the keyboard focus, the Overview leaves and the focus goes to the selected content tab, not to the document body; a focus outside the Overview stays where it was',
      before: overview,
      leaving: '#overview [data-action="source"]',
      staying: '[data-action="outline"]',
      after: { ...options.message, contentTab: 'live' },
      expected: ['source', 'live-tab', 'outline'],
    },
    {
      name: 'in the Study pane, when a recording opens while the summary of Study controls holds the keyboard focus, Study controls leave and the focus goes to the summary’s title, not to the document body, also from a control that goes behind More',
      before: options.message,
      leaving: '#study-controls > summary',
      staying: '[data-action="outline"]',
      after: openRecording,
      expected: ['summary: Study controls', 'title', 'outline', 'title'],
    },
    {
      name: 'in the Study pane, when a study is no longer shown while the summary of Evidence status holds the keyboard focus, Evidence status leaves and the focus goes to the selected content tab, not to the document body; a focus on a control that stays is left alone',
      before: {
        ...options.message,
        study: {
          terminal: true,
          studyOutcome: 'demonstrated',
          historyOutcome: 'saved',
          finalOutcome: 'demonstrated',
          recordingSave: { status: 'finalized', contextStatus: 'saved' },
        },
      },
      leaving: '#evidence-details > summary',
      staying: '[data-action="outline"]',
      after: options.message,
      expected: ['evidence-summary', 'live-tab', 'outline'],
    },
    {
      name: 'in the Study pane, when Return to Wiki leaves after its press because the reader is back in the Wiki, the focus goes to the selected content tab, not to the document body; a focus on another control stays where it was',
      before: { ...options.message, repositoryReturnAvailable: true },
      leaving: '[data-action="return-wiki"]',
      staying: '[data-action="outline"]',
      after: options.message,
      expected: ['return-wiki', 'live-tab', 'outline'],
    },
    {
      name: 'in the Study pane, when Later annotations leave because the recorded time has none while their summary holds the keyboard focus, the focus goes to the summary’s title, not to the document body; a focus on a control that stays is left alone',
      before: {
        ...openRecording,
        recording: {
          ...openRecording.recording,
          laterInterpretations: [
            { text: 'A revision saved later.', availableMs: 7000 },
          ],
        },
      },
      opened: ['replay-more'],
      leaving: '#later-annotations > summary',
      staying: '[data-action="outline"]',
      after: openRecording,
      expected: [
        'summary: Later annotations — not available at this recorded time',
        'title',
        'outline',
      ],
    },
    {
      name: 'in the Study pane, when the observed moment whose control holds the keyboard focus is no longer listed, the focus goes to the selected content tab, not to the document body; a focus on a control that stays is left alone',
      before: {
        ...options.message,
        moments: [
          {
            id: 'observed-1',
            itemId: 'no-item-of-the-next-list',
            title: 'Observed stop',
            at: '2026-09-27T00:00:00.000Z',
          },
        ],
      },
      leaving: '#moments button',
      staying: '[data-action="outline"]',
      after: options.message,
      expected: [
        `button: Observed stop · ${new Date('2026-09-27T00:00:00.000Z').toLocaleTimeString()}`,
        'live-tab',
        'outline',
      ],
    },
    {
      name: 'in the Study pane, when the last saved study leaves the library by another pane’s removal while Delete saved study… holds the keyboard focus, the button leaves and the focus goes to the selected content tab, not to the document body; a focus on the Saved studies list stays where it was',
      before: {
        ...options.message,
        studies: [savedOne],
        model: {
          ...options.message.model,
          selection: {
            ...options.message.model.selection,
            studyId: savedOne.id,
          },
        },
      },
      leaving: '#delete-study',
      staying: '#studies',
      after: options.message,
      expected: ['delete-study', 'live-tab', 'studies'],
    },
  ]
  // Act
  for (const situation of studyPaneSituations)
    situation.actual = await focusWhenPartLeaves(situation)
  // Assert
  for (const { name, actual, expected } of studyPaneSituations)
    cases.push({
      name,
      actual,
      passed:
        JSON.stringify(actual) ===
        JSON.stringify({
          leaving: { held: expected[0], then: expected[1] },
          staying: { held: expected[2], then: expected[3] ?? expected[2] },
        }),
    })

  // Arrange: controls of the Study pane the host disables while it works on their press (found with row 85): the browser hands the focus of a disabled control to the document body.
  await addReturningCases([
    ...returningSituations('Study pane', {
      selector: '[data-action="outline"]',
      name: 'outline',
    }),
    {
      name: 'in the Study pane, when Restore is disabled while the presentation changes and offered again, the keyboard focus is on Restore again; a learner who moved the focus meanwhile keeps it',
      before: { ...overview, presentation: openPresentation({}) },
      opened: ['reader-options'],
      control: '[data-presentation="restore"]',
      working: {
        ...overview,
        presentation: openPresentation({ state: 'applying' }),
      },
      after: { ...overview, presentation: openPresentation({}) },
      other: '[data-action="read-app"]',
      expected: ['button: Restore', 'read-app'],
    },
  ])
  // Arrange: Play holds the focus in the pane, which has the focus (found with row 85, rewritten with row 326: until then the case let the learner take the focus off Play by the click that returned to the pane, and such a click must give the focus back).
  await publish(recordingAt(2000))
  await page.locator('#playback-toggle').focus()
  const paneBackground = await backgroundPoint()
  // Act: the learner presses the pane's background, which takes the focus off Play; then leaves the pane, a message arrives, and the learner returns.
  await page.mouse.click(paneBackground.x, paneBackground.y)
  const focusAfterPressOnBackground = await focusName()
  await leavePane()
  await publish(recordingAt(2000))
  await returnToPane()
  const focusAfterLearnerLeftControl = await focusName()
  // Assert
  cases.push({
    name: 'a focus the learner took off a control that is shown and can be used, by a press on the pane’s background, is not put back when the learner leaves the pane and returns',
    actual: { focusAfterPressOnBackground, focusAfterLearnerLeftControl },
    passed:
      focusAfterPressOnBackground === 'body' &&
      focusAfterLearnerLeftControl === 'body',
  })

  // Arrange: Play holds the focus, and nothing changes while the learner is away (row 326: the editor takes the focus from the control when the pane is left, and the pane gives it back).
  await page.locator('#playback-toggle').focus()
  // Act: the learner leaves and returns four times: by the editor's command, by a press on the pane's background in either order of the focus event and the press, and by a press on another control.
  await leavePane()
  const focusWhileAway = await focusName()
  await publish(recordingAt(2000))
  const focusAfterMessageWhileAway = await focusName()
  await returnToPane()
  const focusOnReturnByCommand = await focusName()
  await leavePane()
  await returnToPaneByPressAt(paneBackground, 'focus-first')
  const focusOnReturnByPressAfterFocusEvent = await focusName()
  await leavePane()
  await returnToPaneByPressAt(paneBackground, 'press-first')
  const focusOnReturnByPressBeforeFocusEvent = await focusName()
  await leavePane()
  await returnToPaneByPressAt(await middleOf('#next-moment'), 'focus-first')
  const focusOnReturnByPressOnAnotherControl = await focusName()
  await page.locator('#playback-toggle').focus()
  await leavePane()
  await returnToPaneByPressAt(await middleOf('#next-moment'), 'press-first')
  const focusOnReturnByEarlierPressOnAnotherControl = await focusName()
  // Assert
  cases.push({
    name: 'a learner who leaves the pane while a control has the keyboard and returns finds the keyboard on that control again when nothing changed: after the editor’s focus command, and after a press on the pane’s background whichever of the focus event and the press comes first; a return by a press on another control leaves the keyboard on that control; and the pane takes no focus while it is away',
    actual: {
      focusWhileAway,
      focusAfterMessageWhileAway,
      focusOnReturnByCommand,
      focusOnReturnByPressAfterFocusEvent,
      focusOnReturnByPressBeforeFocusEvent,
      focusOnReturnByPressOnAnotherControl,
      focusOnReturnByEarlierPressOnAnotherControl,
    },
    passed:
      focusWhileAway === 'body' &&
      focusAfterMessageWhileAway === 'body' &&
      focusOnReturnByCommand === 'playback-toggle' &&
      focusOnReturnByPressAfterFocusEvent === 'playback-toggle' &&
      focusOnReturnByPressBeforeFocusEvent === 'playback-toggle' &&
      focusOnReturnByPressOnAnotherControl === 'next-moment' &&
      focusOnReturnByEarlierPressOnAnotherControl === 'next-moment',
  })

  // Arrange: Stop holds the focus of a running study, and the learner has left the pane (rows 85 and 326: the control the learner left is the one the editor took the focus from).
  await publish(liveRun)
  await page.locator('[data-action="stop"]').focus()
  await leavePane()
  // Act: the run stops while the learner is away, so the live strip leaves; later the learner returns.
  await publish(stoppedRun)
  const stopFocusWhileAway = await focusName()
  await returnToPane()
  const stopFocusOnReturn = await focusName()
  // Assert
  cases.push({
    name: 'when the run stops while the learner, who left the pane with the keyboard on Stop, is away, the pane takes no focus, and on return the keyboard is on the selected content tab, not on the document body',
    actual: { stopFocusWhileAway, stopFocusOnReturn },
    passed: stopFocusWhileAway === 'body' && stopFocusOnReturn === 'live-tab',
  })

  // Arrange: the presentation is changing, the keyboard stands on the Overview tab, and the learner has left the pane for the editor (row 329: the host captures the pane's reading pose, replaces the pane's document and restores the pose in the new one).
  const changingPresentation = {
      ...overview,
      presentation: openPresentation({ state: 'applying' }),
    },
    poseIdentity = {
      captureId: '22222222-2222-4222-8222-222222222222',
      presentationId: changingPresentation.presentation.presentationId,
      expectedRevision:
        changingPresentation.presentation.presentationControlRevision,
      revision: changingPresentation.revision,
      itemId: changingPresentation.model.selection.itemId,
      sourceHash: changingPresentation.model.source.hash,
      studyId: changingPresentation.model.selection.studyId,
      observationId: changingPresentation.model.observation?.id,
      contentTab: 'overview',
    }
  /** Waits until the pane has answered a pose restore: the restore runs in an animation frame. */
  const poseAnswer = () =>
    page
      .waitForFunction(() =>
        window.sent.some(
          (message) =>
            message.type === 'presentation-pose-restored' ||
            message.type === 'presentation-pose-invalidated',
        ),
      )
      .then(() =>
        page.evaluate(
          () =>
            window.sent.findLast((message) =>
              message.type.startsWith('presentation-pose-'),
            ).type,
        ),
      )
  /** Replaces the pane's document as a change of the presentation does and publishes the Study message of that change; the new document does not have the focus when `isAway`, as while the learner works in the editor. */
  const replacePaneDocument = async (isAway) => {
    await openPane('context', { width: 600, height: 800 })
    if (isAway)
      await page.evaluate(() => {
        document.hasFocus = () => false
      })
    await publish(changingPresentation)
  }
  await publish(changingPresentation)
  await page.locator('#overview-tab').focus()
  await leavePane()
  // Act: the host captures the pose and replaces the document, restores the pose in the new document, which has no focus, and the learner returns.
  await publish({ type: 'capture-presentation-pose', ...poseIdentity })
  const capturedPose = await page.evaluate(
    () =>
      window.sent.findLast((message) => message.type === 'presentation-pose')
        ?.pose,
  )
  await replacePaneDocument(true)
  await publish({
    type: 'restore-presentation-pose',
    ...poseIdentity,
    pose: capturedPose,
  })
  const answerInReplacedPane = await poseAnswer()
  const focusInReplacedPaneWhileAway = await focusName()
  await returnToPane()
  const focusInReplacedPaneOnReturn = await focusName()
  // The same pose restored in a new document that has the focus: the learner returned while the presentation was changing.
  await replacePaneDocument(false)
  await publish({
    type: 'restore-presentation-pose',
    ...poseIdentity,
    pose: capturedPose,
  })
  await poseAnswer()
  const focusInReplacedPaneWithFocus = await focusName()
  // Assert
  cases.push({
    name: 'when a change of the presentation replaces the pane’s document while the learner, who left the pane with the keyboard on a control, is away, the pose names that control, the new document takes no focus, and on return the keyboard is on the same control; a new document that has the focus gives it to the control at once',
    actual: {
      capturedFocus: capturedPose?.focus,
      answerInReplacedPane,
      focusInReplacedPaneWhileAway,
      focusInReplacedPaneOnReturn,
      focusInReplacedPaneWithFocus,
    },
    passed:
      JSON.stringify(capturedPose?.focus) ===
        JSON.stringify({ kind: 'id', id: 'overview-tab' }) &&
      answerInReplacedPane === 'presentation-pose-restored' &&
      focusInReplacedPaneWhileAway === 'body' &&
      focusInReplacedPaneOnReturn === 'overview-tab' &&
      focusInReplacedPaneWithFocus === 'overview-tab',
  })

  // protects=the bottom panel offers Return to current pause, Continue inspected pause and Stop of a script that is over (seen natively in Devin Desktop), or takes Stop from one that goes on.
  // Arrange: the bottom panel's pane without a Study's replay, open during a script's run.
  await openPane('moments', { width: 1200, height: 400 })
  for (const [liveState, status, shown] of [
    ['preparing', 'Runtime — preparing', 'stop'],
    ['paused', 'Runtime — paused', 'stop'],
    ['ended', 'Runtime — ended', ''],
    ['failed', 'Runtime — failed', ''],
    ['stopped', '', ''],
  ]) {
    // A paused test names the item of its article, and no title of it: the panel read "Live study — paused at undefined" (seen natively in VS Code).
    const model =
      liveState === 'paused'
        ? { ...options.message.model, currentItemId: 'memo-equality' }
        : options.message.model
    // Act
    await publish({
      ...options.message,
      model,
      liveState,
      liveRunHasNoPage: true,
    })
    const strip = await page.evaluate(() => ({
      status: document.getElementById('runtime').textContent,
      shown: Array.from(document.querySelectorAll('.live-strip [data-action]'))
        .filter((control) => control.checkVisibility())
        .map((control) => control.dataset.action)
        .join(),
    }))
    // Assert
    cases.push({
      name: `in the bottom panel, a run without a page that reads ${liveState} ${shown ? 'offers its Stop alone' : 'offers no control'}`,
      actual: strip,
      passed: strip.status === status && strip.shown === shown,
    })
  }

  // Arrange: the bottom panel's pane, which has no content tabs: a focus that loses its control goes to Play while the transport is shown, else to the first control the pane shows.
  await openPane('moments', { width: 1200, height: 400 })
  await publish(options.message)
  const panelRecording = {
      ...openRecording,
      playbackPanelVisible: true,
      errors: [storageError],
    },
    panelWithoutRecording = {
      ...options.message,
      errors: [storageError],
      studies: [savedOne],
      moments: [
        {
          id: 'observed-1',
          itemId: options.message.model.selection.itemId,
          title: 'Observed stop',
          at: '2026-09-27T00:00:00.000Z',
        },
      ],
    },
    mainRetry = '#study-content > [data-action="retry"]'
  const bottomPanelSituations = [
    {
      name: 'in the bottom panel, when the run stops while Stop holds the keyboard focus, the live strip leaves and the focus goes to the first control the pane shows, not to the document body; a focus outside the strip stays where it was',
      before: { ...liveRun, studies: [savedOne] },
      leaving: '[data-action="stop"]',
      staying: '#studies',
      after: { ...stoppedRun, studies: [savedOne] },
      expected: ['stop', helpButtonName, 'studies'],
    },
    {
      name: 'in the bottom panel, when Stop is pressed, the host first reports that it is working, which disables Stop under the focus, and then that the run stopped: the focus goes to the first control the pane shows, not to the document body; a focus outside the strip stays where it was',
      before: { ...liveRun, studies: [savedOne] },
      leaving: '[data-action="stop"]',
      staying: '#studies',
      between: [{ ...liveRun, studies: [savedOne], busy: true }],
      after: { ...stoppedRun, studies: [savedOne] },
      expected: ['stop', helpButtonName, 'studies'],
    },
    {
      name: 'in the bottom panel, when the recording is left while Play holds the keyboard focus, the transport leaves and the focus goes to the first control the pane shows, not to the document body; a focus outside the transport stays where it was',
      before: panelRecording,
      leaving: '#playback-toggle',
      staying: mainRetry,
      after: panelWithoutRecording,
      expected: ['playback-toggle', helpButtonName, 'retry'],
    },
    {
      name: 'in the bottom panel, when a recording opens while the Saved studies list holds the keyboard focus, Saved studies leave and the focus goes to Play, not to the document body; a focus on a control that stays is left alone',
      before: panelWithoutRecording,
      leaving: '#studies',
      staying: mainRetry,
      after: { ...panelRecording, studies: [savedOne] },
      expected: ['studies', 'playback-toggle', 'retry'],
    },
    {
      name: 'in the bottom panel, when a recording opens while an observed moment holds the keyboard focus, Observed moments leave and the focus goes to Play, not to the document body; a focus on a control that stays is left alone',
      before: panelWithoutRecording,
      leaving: '#moments button',
      staying: mainRetry,
      after: { ...panelRecording, moments: panelWithoutRecording.moments },
      expected: [
        `button: Observed stop · ${new Date('2026-09-27T00:00:00.000Z').toLocaleTimeString()}`,
        'playback-toggle',
        'retry',
      ],
    },
    {
      name: 'in the bottom panel, when a recording opens while Keyboard shortcuts of the heading holds the keyboard focus, the heading leaves and the focus goes to Play, not to the document body; a focus on a control that stays is left alone',
      before: panelWithoutRecording,
      leaving: '.learning-header [data-shortcut-help]',
      staying: mainRetry,
      after: panelRecording,
      expected: [helpButtonName, 'playback-toggle', 'retry'],
    },
    {
      name: 'in the bottom panel, when Retry storage / refresh leaves after its press because the error is gone, the focus goes to the first control the pane shows, not to the document body; a focus on another control stays where it was',
      before: panelWithoutRecording,
      leaving: mainRetry,
      staying: '#studies',
      after: { ...panelWithoutRecording, errors: [] },
      expected: ['retry', helpButtonName, 'studies'],
    },
  ]
  // Act
  for (const situation of bottomPanelSituations)
    situation.actual = await focusWhenPartLeaves(situation)
  // Assert
  for (const { name, actual, expected } of bottomPanelSituations)
    cases.push({
      name,
      actual,
      passed:
        JSON.stringify(actual) ===
        JSON.stringify({
          leaving: { held: expected[0], then: expected[1] },
          staying: { held: expected[2], then: expected[2] },
        }),
    })

  await addReturningCases(
    returningSituations(
      'bottom panel',
      { selector: '#studies', name: 'studies' },
      { playbackPanelVisible: true },
    ),
  )

  // Arrange: the bottom panel's pane lists one observed moment, which holds the focus, and the learner has left the panel for the editor (row 326, the run of the native round).
  const panelMoment = (number) => ({
    id: `observed-${number}`,
    itemId: options.message.model.selection.itemId,
    title: 'Observed stop',
    at: '2026-09-27T00:00:00.000Z',
  })
  const panelMoments = (count) => ({
    ...options.message,
    studies: [savedOne],
    moments: Array.from({ length: count }, (_, index) =>
      panelMoment(index + 1),
    ),
  })
  await publish(panelMoments(1))
  await page.locator('#moments button').first().focus()
  await leavePane()
  // Act: a run observes five more moments, so the list is rendered again five times under the moment the learner left; later the learner returns with the editor's command.
  const panelFocusWhileAway = []
  for (let count = 2; count <= 6; count++) {
    await publish(panelMoments(count))
    panelFocusWhileAway.push(await focusName())
  }
  await returnToPane()
  const panelMomentOnReturn = await page.evaluate(
    () => document.activeElement.dataset.observation,
  )
  // Assert
  cases.push({
    name: 'in the bottom panel, when five more moments are observed while the learner, who left the panel with the keyboard on an observed moment, is in the editor, the panel takes no focus, and on return the keyboard is on the same moment of the list that was rendered again',
    actual: { panelFocusWhileAway, panelMomentOnReturn },
    passed:
      panelFocusWhileAway.join() === 'body,body,body,body,body' &&
      panelMomentOnReturn === 'observed-1',
  })

  // Arrange: the bottom panel's pane with one saved study chosen, in a window with a Trash; no removal has an outcome (row 200).
  const withStudyChosen = {
      ...options.message,
      studies: [savedOne],
      model: {
        ...options.message.model,
        selection: {
          ...options.message.model.selection,
          studyId: savedOne.id,
        },
      },
    },
    replayWithStudyChosen = {
      ...withStudyChosen,
      contentTab: 'recording',
      playbackPanelVisible: true,
      recording: openRecording.recording,
    },
    refusedDuringRecording = {
      status: 'refused',
      studyId: savedOne.id,
      text: 'Choose Overview or Live to leave Recording before deleting this study.',
    },
    movedDuringRecording = {
      status: 'moved',
      studyId: 'window_run-gone0002',
      text: 'Saved study moved to the Trash. The library now holds 1 of 64 saved studies.',
    }
  /** Reads the three status regions of the Saved studies part and whether Remove by hand is open. */
  const savedStudiesStatus = async () => ({
    removal: await statusRegion('delete-study-status'),
    filesNote: await statusRegion('study-files-note'),
    copyLine: await statusRegion('copy-study-files-status'),
    removeByHandOpen: await page
      .locator('#study-files')
      .evaluate((disclosure) => disclosure.open),
  })
  await publish(withStudyChosen)
  // Act: a replay opens; the learner's delete request in the Study pane is refused during it, and then another window's removal ends; each time the replay is left with that outcome still in the host's message. After the replay a new refusal arrives.
  await publish(replayWithStudyChosen)
  await publish({
    ...replayWithStudyChosen,
    studyRemoval: refusedDuringRecording,
  })
  const refusalDuringReplay = (await savedStudiesStatus()).removal
  await publish({ ...withStudyChosen, studyRemoval: refusedDuringRecording })
  const leftWithRefusal = (await savedStudiesStatus()).removal
  await publish({
    ...replayWithStudyChosen,
    studyRemoval: movedDuringRecording,
  })
  await publish({ ...withStudyChosen, studyRemoval: movedDuringRecording })
  const leftWithRemoval = (await savedStudiesStatus()).removal
  await publish({
    ...withStudyChosen,
    studyRemoval: {
      status: 'refused',
      studyId: savedOne.id,
      text: 'Stop the run before deleting its study.',
    },
  })
  const refusalAfterReplay = (await savedStudiesStatus()).removal
  // A window without a Trash: Remove by hand is open with the study's file listed and a copy confirmed, when a replay opens and is left again.
  const listedWithoutTrash = {
    ...withStudyChosen,
    removalWithoutTrash: true,
    studyFiles: {
      [savedOne.id]: ['/home/learner/studies/focus01.study.v3.json'],
    },
  }
  await publish(listedWithoutTrash)
  await toggleByKeyboard('study-files')
  await page.locator('#copy-study-files').focus()
  await page.keyboard.press('Enter')
  await publish({
    type: 'study-files-copied',
    studyId: savedOne.id,
    status: 'copied',
    count: 1,
  })
  const openBeforeReplay = await savedStudiesStatus()
  // The note is read in the turn that handles the replay's message, before the browser has told the pane that the disclosure closed.
  const noteAsTheReplayOpens = await page.evaluate(
    (message) => {
      window.dispatchEvent(new MessageEvent('message', { data: message }))
      return document.getElementById('study-files-note').textContent
    },
    {
      ...replayWithStudyChosen,
      removalWithoutTrash: true,
      studyFiles: listedWithoutTrash.studyFiles,
    },
  )
  const openDuringReplay = await savedStudiesStatus()
  await publish(listedWithoutTrash)
  const leftWithFilesListed = await savedStudiesStatus()
  // Arrange and Act: the Study pane, where the learner asked, gets the same refusal during the replay.
  await openPane('context', { width: 600, height: 800 })
  await publish({
    ...replayWithStudyChosen,
    playbackPanelVisible: false,
    studyRemoval: refusedDuringRecording,
  })
  const refusalInTheStudyPane = (await savedStudiesStatus()).removal
  // Assert
  const emptyStatus = (id, isRendered = true) => ({
    ...emptyRegion(id),
    isRendered,
  })
  cases.push({
    name: 'the bottom panel takes no status of a removal while a replay keeps Saved studies out of it: a refusal and a removal that arrive during the replay leave its status region empty when the replay is left, the Study pane shows the refusal, and a refusal after the replay is shown again; Remove by hand that was open comes back closed, with its note and its copy line empty',
    actual: {
      refusalDuringReplay,
      leftWithRefusal,
      leftWithRemoval,
      refusalAfterReplay,
      openBeforeReplay,
      noteAsTheReplayOpens,
      openDuringReplay,
      leftWithFilesListed,
      refusalInTheStudyPane,
    },
    passed:
      JSON.stringify(refusalDuringReplay) ===
        JSON.stringify(emptyStatus('delete-study-status', false)) &&
      JSON.stringify(leftWithRefusal) ===
        JSON.stringify(emptyStatus('delete-study-status')) &&
      JSON.stringify(leftWithRemoval) ===
        JSON.stringify(emptyStatus('delete-study-status')) &&
      refusalAfterReplay.text === 'Stop the run before deleting its study.' &&
      openBeforeReplay.removeByHandOpen &&
      openBeforeReplay.filesNote.text ===
        'This window has no Trash, so Codebook cannot delete a saved study here. Remove these files by hand, then press Retry storage / refresh.' &&
      openBeforeReplay.copyLine.text === 'Copied 1 path.' &&
      noteAsTheReplayOpens === '' &&
      JSON.stringify(openDuringReplay) ===
        JSON.stringify({
          removal: emptyStatus('delete-study-status', false),
          filesNote: emptyStatus('study-files-note', false),
          copyLine: emptyStatus('copy-study-files-status', false),
          removeByHandOpen: false,
        }) &&
      JSON.stringify(leftWithFilesListed) ===
        JSON.stringify({
          removal: emptyStatus('delete-study-status'),
          filesNote: emptyStatus('study-files-note', false),
          copyLine: emptyStatus('copy-study-files-status', false),
          removeByHandOpen: false,
        }) &&
      refusalInTheStudyPane.text ===
        'Choose Overview or Live to leave Recording before deleting this study.',
  })

  // Arrange: a page whose own content carries the two ids the Keyboard shortcuts list names its dialog and its tooltip by, as a Wiki page published before the publisher kept such ids apart can (row 101); the Study pane's document stands in for it, with two such elements ahead of the pane.
  /** Reads what Chrome's accessibility tree holds for one element: its role, its name and its description. */
  const accessibleNode = async (selector) => {
    const accessibility = await page.context().newCDPSession(page)
    const { root } = await accessibility.send('DOM.getDocument')
    const { nodeId } = await accessibility.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    })
    const { nodes } = await accessibility.send(
      'Accessibility.getPartialAXTree',
      { nodeId, fetchRelatives: false },
    )
    await accessibility.detach()
    return {
      role: nodes[0]?.role?.value,
      name: nodes[0]?.name?.value,
      description: nodes[0]?.description?.value,
    }
  }
  /** Puts the focus on the heading's Keyboard shortcuts button, which shows the tooltip, opens the dialog with it, and reads how both are named: the ids they refer to and what Chrome's accessibility tree gives. */
  const keyboardHelpNaming = async () => {
    const helpSelector = '.learning-header [data-shortcut-help]'
    await page.locator(helpSelector).focus()
    const button = await accessibleNode(helpSelector)
    const describedBy = await page
      .locator(helpSelector)
      .getAttribute('aria-describedby')
    await page.locator(helpSelector).press('Enter')
    const dialog = await accessibleNode('.shortcut-dialog')
    const labelledBy = await page
      .locator('.shortcut-dialog')
      .getAttribute('aria-labelledby')
    await page.keyboard.press('Escape')
    return { button, describedBy, dialog, labelledBy }
  }
  await openPane(
    'context',
    { width: 600, height: 800 },
    options.html.context.replace(
      '<p id="bootstrap-status"',
      '<h2 id="shortcut-title">A heading of the page</h2><p id="shortcut-tooltip">A paragraph of the page</p><p id="bootstrap-status"',
    ),
  )
  await publish(options.message)
  // Act: the same reading on that page and on the Study pane as it is.
  const namingBesideThePagesIds = await keyboardHelpNaming()
  await openPane('context', { width: 600, height: 800 })
  await publish(options.message)
  const namingInTheStudyPane = await keyboardHelpNaming()
  // Assert
  const helpNaming = (describedBy, labelledBy) => ({
    button: {
      role: 'button',
      name: 'Keyboard shortcuts',
      description: 'Keyboard shortcuts ?',
    },
    describedBy,
    dialog: { role: 'dialog', name: 'Keyboard shortcuts' },
    labelledBy,
  })
  cases.push({
    name: 'on a page whose content carries the ids shortcut-title and shortcut-tooltip, Chrome names the Keyboard shortcuts dialog Keyboard shortcuts and describes the focused Keyboard shortcuts button by the tooltip, not by the page’s elements; the Study pane keeps both ids as they were',
    actual: { namingBesideThePagesIds, namingInTheStudyPane },
    passed:
      JSON.stringify(namingBesideThePagesIds) ===
        JSON.stringify(helpNaming('shortcut-tooltip-2', 'shortcut-title-2')) &&
      JSON.stringify(namingInTheStudyPane) ===
        JSON.stringify(helpNaming('shortcut-tooltip', 'shortcut-title')),
  })

  // Saved studies: the delete control, its reasons, an entry that cannot be opened, the outcome line and focus.
  await page.setViewportSize({ width: 420, height: 720 })
  await page.goto(options.url)
  await page.evaluate(() => {
    window.sent = []
    window.acquireVsCodeApi = () => ({
      getState: () => undefined,
      setState() {},
      postMessage: (message) => window.sent.push(message),
    })
  })
  await page.setContent(options.html.context)
  await page.waitForFunction(() =>
    window.sent.some((message) => message.type === 'ready'),
  )
  // Arrange: a fresh document in a page that has the focus (NF-17: the host has no other way to learn the pane's focus).
  const focusReports = () =>
    page.evaluate(() =>
      window.sent
        .filter((message) => message.type === 'pane-focus')
        .map((message) => message.focused),
    )
  const reportsAtLoad = await focusReports()
  // Act: the document loses the focus (the learner goes to another part of the editor) and gains it again.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  const reportsAfterLeaving = await focusReports()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const reportsAfterReturning = await focusReports()
  // Assert
  cases.push({
    name: 'the pane reports to the host when its document gains and when it loses the keyboard focus',
    actual: { reportsAtLoad, reportsAfterLeaving, reportsAfterReturning },
    passed:
      JSON.stringify(reportsAtLoad) === JSON.stringify([true]) &&
      JSON.stringify(reportsAfterLeaving) === JSON.stringify([true, false]) &&
      JSON.stringify(reportsAfterReturning) ===
        JSON.stringify([true, false, true]),
  })
  const savedStudy = (id, overrides = {}) => ({
      id,
      savedAt: '2026-09-20T00:00:10.000Z',
      profile: 'repository-browser',
      format: 'v3',
      outcome: 'demonstrated',
      metadata: 'validated',
      ...overrides,
    }),
    shownStudy = savedStudy('window_run-shown01'),
    otherStudy = savedStudy('window_run-other02'),
    staleStudy = savedStudy('window_run-stale03', {
      profile: undefined,
      outcome: 'unverified',
      metadata: 'unavailable',
    }),
    legacyStudy = savedStudy('window_run-legacy4', {
      format: 'legacy-v1',
      outcome: 'Unsupported historical format; original file preserved',
      metadata: 'unavailable',
    }),
    nodeHistory = savedStudy('window_run-node005', {
      profile: 'node-test',
      format: 'node-test-history',
      outcome: 'Node test complete',
    }),
    brokenNodeHistory = savedStudy('window_run-node006', {
      profile: 'node-test',
      format: 'node-test-history',
      outcome: 'Node test partial',
      metadata: 'unavailable',
      reason: 'Journal entry 1 is not valid JSON.',
    })
  let savedRevision = 100
  /** Builds one Study message for the Saved studies cases under the counter's revision; `chosen` is the study the reader shows. */
  const libraryMessage = (studies, chosen, extra) => ({
    ...options.message,
    revision: savedRevision,
    studies,
    model: {
      ...options.message.model,
      selection: { ...options.message.model.selection, studyId: chosen },
    },
    ...extra,
  })
  /** Publishes one Study message for the Saved studies cases under a new revision, as the host does when it renders: it shows another study, or the Study workspace is open while Retry storage / refresh ends. */
  const library = (studies, chosen, extra = {}) => {
    savedRevision += 1
    return publish(libraryMessage(studies, chosen, extra))
  }
  /** Publishes one Study message under the revision of the message before it, as the host does when it answers a pane's request (a removal's state, a study's files, a refusal) or reports its own progress: its revision changes only with a render, a navigation or a close, so an answer carries the revision the request was sent with. */
  const libraryAnswer = (studies, chosen, extra = {}) =>
    publish(libraryMessage(studies, chosen, extra))
  const removalControl = () =>
    page.evaluate(() => {
      const visible = (id) =>
          document.getElementById(id).getClientRects().length > 0,
        // The text of a line the learner can see; null while the line is hidden.
        shownText = (id) =>
          visible(id) ? document.getElementById(id).textContent : null,
        control = document.getElementById('delete-study'),
        list = document.getElementById('studies'),
        status = document.getElementById('delete-study-status'),
        sent = (type) => window.sent.filter((message) => message.type === type)
      return {
        heading: document.querySelector('#saved-studies h2').textContent,
        options: [...list.options].map((option) => [
          option.value,
          option.disabled,
        ]),
        chosen: list.value,
        shownText: list.selectedOptions[0]?.textContent,
        buttonVisible: visible('delete-study'),
        ariaDisabled: control.getAttribute('aria-disabled'),
        disabledAttribute: control.hasAttribute('disabled'),
        describedBy: control.getAttribute('aria-describedby'),
        listDescribedBy: list.getAttribute('aria-describedby'),
        reason: shownText('delete-study-reason'),
        note: shownText('study-unopenable'),
        repairNote: shownText('study-repairable'),
        newerNote: shownText('study-newer'),
        repairVisible: visible('repair-study'),
        // The "Remove by hand" disclosure of a window without a Trash; null while it is hidden. What a closed disclosure holds is not rendered, which `checkVisibility` tells and a client rectangle does not.
        removeByHand: visible('study-files')
          ? {
              open: document.getElementById('study-files').open,
              summary: document.querySelector('#study-files > summary')
                .textContent,
              note: document
                .getElementById('study-files-note')
                .checkVisibility()
                ? document.getElementById('study-files-note').textContent
                : null,
              noteIsError: document
                .getElementById('study-files-note')
                .classList.contains('error'),
              // The paths the learner can see, in order.
              files: [...document.querySelectorAll('#study-files-list li')]
                .filter((item) => item.checkVisibility())
                .map((item) => item.textContent),
              copyVisible: document
                .getElementById('copy-study-files')
                .checkVisibility(),
              retryVisible: document
                .querySelector('#study-files [data-action="retry"]')
                .checkVisibility(),
              copyStatus: document.getElementById('copy-study-files-status')
                .textContent,
              copyStatusIsError: document
                .getElementById('copy-study-files-status')
                .classList.contains('error'),
            }
          : null,
        status: status.textContent,
        statusIsError: status.classList.contains('error'),
        statusRole: `${status.getAttribute('role')}/${status.getAttribute('aria-live')}`,
        focus: document.activeElement.id,
        deletes: sent('delete-study').map((message) => [
          message.studyId,
          message.revision,
        ]),
        histories: sent('history').length,
        removalRequests: sent('delete-study').map(
          (message) => message.removalRequest,
        ),
        copies: sent('copy-study-files').map((message) => message.studyId),
        retries: sent('action').filter((message) => message.action === 'retry')
          .length,
      }
    })
  /** Reads the number the pane gave its last delete request. */
  const lastRemovalRequest = () =>
    page.evaluate(
      () =>
        window.sent.findLast((message) => message.type === 'delete-study')
          ?.removalRequest,
    )
  /** Gives a removal state the number of the pane's last delete request, as the host does in every state of the removal that request started or was refused with. */
  const answering = async (removal) => ({
    ...removal,
    request: await lastRemovalRequest(),
  })
  /** Opens "Remove by hand" by keyboard where the pane then asks the host for the chosen study's files, and waits until that request is sent, five seconds at most. A request that does not come is left to the case, which counts the requests and fails on its own comparison. */
  const openRemoveByHandAndAwaitRequest = async () => {
    const requestCount = () =>
      window.sent.filter((message) => message.type === 'delete-study').length
    const requestsBefore = await page.evaluate(requestCount)
    await toggleByKeyboard('study-files')
    await page
      .waitForFunction(
        (requestsBefore) =>
          window.sent.filter((message) => message.type === 'delete-study')
            .length > requestsBefore,
        requestsBefore,
        { timeout: 5_000 },
      )
      .catch(() => undefined)
  }
  const deleteButton = page.getByRole('button', {
    name: 'Delete saved study…',
    exact: true,
  })

  await library([], undefined)
  const emptyLibrary = await removalControl()
  cases.push({
    name: 'an empty library shows No saved study yet under its own heading and offers no delete control',
    actual: emptyLibrary,
    passed:
      emptyLibrary.heading === 'Saved studies' &&
      emptyLibrary.shownText === 'No saved study yet' &&
      emptyLibrary.options.length === 1 &&
      !emptyLibrary.buttonVisible &&
      emptyLibrary.reason === null,
  })

  await library([shownStudy, otherStudy], undefined)
  await page.locator('#studies').focus()
  await page.keyboard.press('Tab')
  const reachedByTab = await removalControl()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
  // A learner can still press a button that is only marked unavailable; Playwright waits for an enabled one unless forced.
  await deleteButton.click({ force: true })
  const nothingChosen = await removalControl()
  await page
    .locator('#saved-studies')
    .screenshot({ path: `${options.output}/saved-studies-reason.png` })
  cases.push({
    name: 'with no study chosen the delete button is reached by Tab, says why it cannot be used and sends nothing',
    actual: nothingChosen,
    passed:
      (await deleteButton.count()) === 1 &&
      reachedByTab.focus === 'delete-study' &&
      nothingChosen.buttonVisible &&
      nothingChosen.ariaDisabled === 'true' &&
      !nothingChosen.disabledAttribute &&
      nothingChosen.describedBy === 'delete-study-reason delete-study-status' &&
      nothingChosen.reason === 'Choose a saved study to delete.' &&
      nothingChosen.statusRole === 'status/polite' &&
      nothingChosen.focus === 'delete-study' &&
      nothingChosen.deletes.length === 0,
  })

  await library([shownStudy, otherStudy], shownStudy.id)
  const deletable = await removalControl()
  await deleteButton.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
  const requested = await removalControl()
  cases.push({
    name: 'for the shown saved study Enter and Space on the delete button each ask the host to delete it',
    actual: { deletable, requested },
    passed:
      deletable.chosen === shownStudy.id &&
      deletable.ariaDisabled === null &&
      deletable.reason === null &&
      JSON.stringify(requested.deletes) ===
        JSON.stringify([
          [shownStudy.id, 103],
          [shownStudy.id, 103],
        ]),
  })
  const deletesSoFar = requested.deletes.length

  const replaying = {
    contentTab: 'recording',
    study: {
      terminal: true,
      studyOutcome: 'demonstrated',
      historyOutcome: 'saved',
      finalOutcome: 'demonstrated',
      recordingSave: { status: 'finalized', contextStatus: 'saved' },
    },
    recording: {
      revision: revisionAt(6),
      mode: 'paused',
      readiness: 'ready',
      cleared: false,
      presentedMs: 2000,
      range: { startMs: 0, endMs: 5000, endKnown: true },
      recordingStatus: 'finalized',
    },
  }
  await library([shownStudy, nodeHistory], undefined, {
    nodeHistory: { header: { studyId: nodeHistory.id }, entries: [] },
    unstoppedStudyId: nodeHistory.id,
    unstoppedStudyProfile: 'node-test',
    ...replaying,
  })
  const nodeReason = (await removalControl()).reason
  await library([shownStudy, otherStudy], shownStudy.id, {
    unstoppedStudyId: shownStudy.id,
    ...replaying,
  })
  const liveReason = (await removalControl()).reason
  await library([shownStudy, otherStudy], shownStudy.id, replaying)
  const recordingReason = (await removalControl()).reason
  await library([shownStudy, otherStudy], shownStudy.id, {
    unstoppedStudyId: shownStudy.id,
    studyRemoval: {
      status: 'moving',
      studyId: shownStudy.id,
      text: 'Moving the saved study to the Trash…',
    },
  })
  const moving = await removalControl()
  await deleteButton.click({ force: true })
  cases.push({
    name: 'the delete button gives one reason at a time: recording Node history, then a run that has not stopped, then an open Recording; a removal in progress is named by the status line',
    actual: { nodeReason, liveReason, recordingReason, moving },
    passed:
      nodeReason === 'Stop the run before deleting its test replay.' &&
      liveReason === 'Stop the run before deleting its study.' &&
      recordingReason ===
        'Choose Overview or Live to leave Recording before deleting this study.' &&
      moving.ariaDisabled === 'true' &&
      moving.reason === null &&
      moving.status === 'Moving the saved study to the Trash…' &&
      !moving.statusIsError &&
      (await removalControl()).deletes.length === deletesSoFar,
  })

  const mixedLibrary = [
    shownStudy,
    staleStudy,
    legacyStudy,
    nodeHistory,
    brokenNodeHistory,
  ]
  await library(mixedLibrary, shownStudy.id)
  const historiesBefore = (await removalControl()).histories
  await page.selectOption('#studies', staleStudy.id)
  const choseUnopenable = await removalControl()
  await library(mixedLibrary, shownStudy.id)
  const keptAcrossRender = await removalControl()
  await deleteButton.click()
  const askedForUnopenable = await removalControl()
  await page.selectOption('#studies', legacyStudy.id)
  const choseLegacy = await removalControl()
  await library([shownStudy, nodeHistory, brokenNodeHistory], shownStudy.id)
  const afterItLeft = await removalControl()
  cases.push({
    name: 'a saved study that cannot be opened can be chosen and deleted without being opened, stays chosen across a render, and an unavailable Node history stays selectable for deletion',
    actual: {
      choseUnopenable,
      keptAcrossRender,
      askedForUnopenable,
      choseLegacy,
      afterItLeft,
    },
    passed:
      JSON.stringify(choseUnopenable.options) ===
        JSON.stringify([
          ['', true],
          [shownStudy.id, false],
          [staleStudy.id, false],
          [legacyStudy.id, false],
          [nodeHistory.id, false],
          [brokenNodeHistory.id, false],
        ]) &&
      choseUnopenable.chosen === staleStudy.id &&
      choseUnopenable.histories === historiesBefore &&
      choseUnopenable.note ===
        'This saved study cannot be opened. It can still be deleted.' &&
      choseUnopenable.ariaDisabled === null &&
      keptAcrossRender.chosen === staleStudy.id &&
      keptAcrossRender.note ===
        'This saved study cannot be opened. It can still be deleted.' &&
      JSON.stringify(askedForUnopenable.deletes.at(-1)) ===
        JSON.stringify([staleStudy.id, 109]) &&
      askedForUnopenable.deletes.length === deletesSoFar + 1 &&
      choseLegacy.chosen === legacyStudy.id &&
      choseLegacy.histories === historiesBefore &&
      choseLegacy.ariaDisabled === null &&
      afterItLeft.chosen === shownStudy.id &&
      afterItLeft.note === null,
  })

  const partlyMoved = {
    status: 'failed',
    studyId: staleStudy.id,
    text: 'The saved study was only partly moved to the Trash; delete it again to finish. Trash refused the archive',
  }
  await library(mixedLibrary, staleStudy.id, { studyRemoval: partlyMoved })
  const failedOutcome = await removalControl()
  await page
    .locator('#saved-studies')
    .screenshot({ path: `${options.output}/saved-studies-failed.png` })
  await library(mixedLibrary, staleStudy.id, { studyRemoval: partlyMoved })
  const outcomeAfterRender = await removalControl()
  await page.selectOption('#studies', legacyStudy.id)
  const outcomeAfterAnotherChoice = await removalControl()
  await library(mixedLibrary, staleStudy.id, {
    studyRemoval: { status: 'confirming', studyId: legacyStudy.id },
  })
  await library(mixedLibrary, staleStudy.id, { studyRemoval: partlyMoved })
  const outcomeOfTheNextAttempt = await removalControl()
  cases.push({
    name: 'the outcome of a removal stays under the button across renders, is shown as an error when it failed, and gives way when another entry is chosen',
    actual: {
      failedOutcome,
      outcomeAfterRender,
      outcomeAfterAnotherChoice,
      outcomeOfTheNextAttempt,
    },
    passed:
      failedOutcome.status === partlyMoved.text &&
      failedOutcome.statusIsError &&
      failedOutcome.chosen === staleStudy.id &&
      failedOutcome.note ===
        'This saved study cannot be opened. It can still be deleted.' &&
      outcomeAfterRender.status === partlyMoved.text &&
      outcomeAfterAnotherChoice.status === '' &&
      outcomeOfTheNextAttempt.status === partlyMoved.text,
  })

  const confirming = { status: 'confirming', studyId: shownStudy.id },
    movingShown = {
      status: 'moving',
      studyId: shownStudy.id,
      text: 'Moving the saved study to the Trash…',
    },
    movedShown = {
      status: 'moved',
      studyId: shownStudy.id,
      text: 'Saved study moved to the Trash. The library now holds 1 of 64 saved studies.',
    }
  // This pane asks, the learner confirms, the study moves: focus goes to the list.
  await library([shownStudy, otherStudy], shownStudy.id)
  await deleteButton.click()
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: await answering(confirming),
  })
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: await answering(movingShown),
  })
  await library([otherStudy], otherStudy.id, {
    studyRemoval: await answering(movedShown),
  })
  const afterOwnRemoval = await removalControl()
  await page
    .locator('#saved-studies')
    .screenshot({ path: `${options.output}/saved-studies-moved.png` })
  // This pane asks and the learner cancels: the field is cleared and focus stays on the button.
  await library([shownStudy, otherStudy], shownStudy.id)
  await deleteButton.click()
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: await answering(confirming),
  })
  await library([shownStudy, otherStudy], shownStudy.id)
  const afterCancel = await removalControl()
  // This pane asks and the host refuses at once.
  await deleteButton.click()
  await page.evaluate(() => document.activeElement.blur())
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: await answering({
      status: 'refused',
      studyId: shownStudy.id,
      text: 'Stop the run before deleting its study.',
    }),
  })
  const afterRefusal = await removalControl()
  // Another pane asked: this pane shows the outcome and moves no focus.
  await library([shownStudy, otherStudy], shownStudy.id)
  await deleteButton.focus()
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: confirming,
  })
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: movingShown,
  })
  await library([otherStudy], otherStudy.id, { studyRemoval: movedShown })
  const afterAnotherPanesRemoval = await removalControl()
  // This pane asked, but the learner moved on to another control before the answer.
  await library([shownStudy, otherStudy], shownStudy.id)
  await deleteButton.click()
  await page.locator('#overview-tab').focus()
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: await answering(confirming),
  })
  await library([otherStudy], otherStudy.id, {
    studyRemoval: await answering(movedShown),
  })
  const afterMovingOn = await removalControl()
  // Arrange (row 329): the editor's confirming dialog takes the focus from the pane when Delete saved study… is pressed, so the pane is away while the host answers.
  await library([shownStudy, otherStudy], shownStudy.id)
  await deleteButton.click()
  await leavePane()
  // Act: the learner confirms, the study moves and the host answers before the pane has the focus back; then the focus returns to the pane.
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: await answering(confirming),
  })
  await library([otherStudy], otherStudy.id, {
    studyRemoval: await answering(movedShown),
  })
  const removalFocusWhileDialogOpen = await focusName()
  await returnToPane()
  const removalFocusAfterDialog = await focusName()
  // The same with Cancel: the request ends without an outcome while the pane is away.
  await library([shownStudy, otherStudy], shownStudy.id)
  await deleteButton.click()
  await leavePane()
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: await answering(confirming),
  })
  await library([shownStudy, otherStudy], shownStudy.id)
  await returnToPane()
  const cancelFocusAfterDialog = await focusName()
  cases.push({
    name: 'when the host answers a pane’s own delete request while the confirming dialog still has the focus, the pane takes none, and when the focus returns it is on the Saved studies list after a removal, not on the delete button of the next study, and on the delete button after Cancel',
    actual: {
      removalFocusWhileDialogOpen,
      removalFocusAfterDialog,
      cancelFocusAfterDialog,
    },
    passed:
      removalFocusWhileDialogOpen === 'body' &&
      removalFocusAfterDialog === 'studies' &&
      cancelFocusAfterDialog === 'delete-study',
  })
  cases.push({
    name: 'after its own delete request a pane moves focus once: to the list after a removal, to the button after Cancel or a refusal, and nowhere when the learner moved on or another pane asked',
    actual: {
      afterOwnRemoval,
      afterCancel,
      afterRefusal,
      afterAnotherPanesRemoval,
      afterMovingOn,
    },
    passed:
      afterOwnRemoval.focus === 'studies' &&
      afterOwnRemoval.status === movedShown.text &&
      !afterOwnRemoval.statusIsError &&
      afterOwnRemoval.chosen === otherStudy.id &&
      afterCancel.focus === 'delete-study' &&
      afterCancel.status === '' &&
      afterRefusal.focus === 'delete-study' &&
      afterRefusal.status === 'Stop the run before deleting its study.' &&
      afterRefusal.statusIsError &&
      afterAnotherPanesRemoval.focus === 'delete-study' &&
      afterAnotherPanesRemoval.status === movedShown.text &&
      afterMovingOn.focus === 'overview-tab',
  })

  /** Publishes a Study message with the revision of the one before it, as a host message does that was sent before the pane's request arrived. */
  const republish = (studies, chosen, extra = {}) => {
    savedRevision -= 1
    return library(studies, chosen, extra)
  }
  await library([shownStudy, otherStudy], shownStudy.id)
  const beforeChoice = await removalControl()
  await page.selectOption('#studies', otherStudy.id)
  const rightAfterChoice = await removalControl()
  // A message the host sent before the request arrived still shows the earlier study.
  await republish([shownStudy, otherStudy], shownStudy.id)
  const afterEarlierMessage = await removalControl()
  await deleteButton.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
  await deleteButton.click({ force: true })
  await republish([shownStudy, otherStudy], shownStudy.id, { loading: true })
  const whileHostLoads = await removalControl()
  await page
    .locator('#saved-studies')
    .screenshot({ path: `${options.output}/saved-studies-opening.png` })
  await deleteButton.click({ force: true })
  const afterPresses = await removalControl()
  await library([shownStudy, otherStudy], otherStudy.id)
  const onceShown = await removalControl()
  await deleteButton.click()
  const askedForChosen = await removalControl()
  cases.push({
    name: 'while a chosen saved study is still opening the list keeps it and the delete button waits with its reason and sends nothing; once the host shows it the button deletes that study',
    actual: {
      rightAfterChoice,
      afterEarlierMessage,
      whileHostLoads,
      afterPresses,
      onceShown,
      askedForChosen,
    },
    passed:
      rightAfterChoice.chosen === otherStudy.id &&
      rightAfterChoice.histories === beforeChoice.histories + 1 &&
      rightAfterChoice.ariaDisabled === 'true' &&
      rightAfterChoice.reason === 'Wait for the chosen saved study to open.' &&
      afterEarlierMessage.chosen === otherStudy.id &&
      afterEarlierMessage.ariaDisabled === 'true' &&
      afterEarlierMessage.reason ===
        'Wait for the chosen saved study to open.' &&
      whileHostLoads.chosen === otherStudy.id &&
      whileHostLoads.ariaDisabled === 'true' &&
      afterPresses.deletes.length === beforeChoice.deletes.length &&
      onceShown.chosen === otherStudy.id &&
      onceShown.ariaDisabled === null &&
      onceShown.reason === null &&
      askedForChosen.deletes.length === beforeChoice.deletes.length + 1 &&
      JSON.stringify(askedForChosen.deletes.at(-1)) ===
        JSON.stringify([otherStudy.id, savedRevision]),
  })

  /** Reads the number the pane gave its last request to open an entry. */
  const lastOpenRequest = () =>
    page.evaluate(
      () =>
        window.sent.findLast(
          (message) =>
            message.type === 'history' || message.type === 'node-history',
        )?.openRequest,
    )
  /** Answers one open request the way the host does once the request has ended: a reply to this pane only. */
  const settleOpenRequest = (openRequest) =>
    publish({ type: 'open-request-settled', openRequest })

  // The host starts loading the chosen entry, shows the earlier study again and answers the request: the open failed.
  await library([shownStudy, otherStudy], shownStudy.id)
  await page.selectOption('#studies', otherStudy.id)
  await republish([shownStudy, otherStudy], shownStudy.id, { loading: true })
  await library([shownStudy, otherStudy], shownStudy.id, {
    errors: ['Error: Study archive is unavailable.'],
  })
  await settleOpenRequest(await lastOpenRequest())
  const afterFailedOpen = await removalControl()
  // The host answers with another revision without ever loading, and answers the request: it was refused as stale.
  await page.selectOption('#studies', otherStudy.id)
  await library([shownStudy, otherStudy], shownStudy.id)
  await settleOpenRequest(await lastOpenRequest())
  const afterRefusedRequest = await removalControl()
  // Forced, so a button that still waits is a failed case instead of a harness timeout.
  await deleteButton.click({ force: true })
  const askedForShown = await removalControl()
  cases.push({
    name: 'when the chosen saved study does not open the list returns to the shown study and the delete button is offered for it',
    actual: { afterFailedOpen, afterRefusedRequest, askedForShown },
    passed:
      afterFailedOpen.chosen === shownStudy.id &&
      afterFailedOpen.ariaDisabled === null &&
      afterFailedOpen.reason === null &&
      afterRefusedRequest.chosen === shownStudy.id &&
      afterRefusedRequest.ariaDisabled === null &&
      JSON.stringify(askedForShown.deletes.at(-1)) ===
        JSON.stringify([shownStudy.id, savedRevision]),
  })

  // The host refuses the request before it loads anything: the same revision, the earlier study, no loading state.
  await library([shownStudy, otherStudy, nodeHistory], shownStudy.id)
  await page.selectOption('#studies', otherStudy.id)
  const refusedRequest = await lastOpenRequest()
  await republish([shownStudy, otherStudy, nodeHistory], shownStudy.id)
  const refusedWithoutReply = await removalControl()
  // A reply to an earlier request of this pane does not end the wait for the newer one.
  await settleOpenRequest(refusedRequest - 1)
  const afterEarlierReply = await removalControl()
  cases.push({
    name: 'a chosen saved study the host has not answered stays chosen and the delete button keeps waiting, also after a reply to an earlier request',
    actual: { refusedRequest, refusedWithoutReply, afterEarlierReply },
    passed:
      Number.isInteger(refusedRequest) &&
      refusedRequest > 1 &&
      refusedWithoutReply.chosen === otherStudy.id &&
      refusedWithoutReply.ariaDisabled === 'true' &&
      refusedWithoutReply.reason ===
        'Wait for the chosen saved study to open.' &&
      afterEarlierReply.chosen === otherStudy.id &&
      afterEarlierReply.ariaDisabled === 'true' &&
      afterEarlierReply.reason === 'Wait for the chosen saved study to open.',
  })
  await settleOpenRequest(refusedRequest)
  const afterReply = await removalControl()
  // Forced, so a button that still waits is a failed case instead of a harness timeout.
  await deleteButton.click({ force: true })
  const askedAfterReply = await removalControl()
  cases.push({
    name: 'when the host answers a chosen saved study it refused before loading, the list returns to the shown study and the delete button deletes that study',
    actual: { afterReply, askedAfterReply },
    passed:
      afterReply.chosen === shownStudy.id &&
      afterReply.ariaDisabled === null &&
      afterReply.reason === null &&
      JSON.stringify(askedAfterReply.deletes.at(-1)) ===
        JSON.stringify([shownStudy.id, savedRevision]),
  })

  // A Node test history the host refuses to open (as it does during Recording) is answered the same way.
  await page.selectOption('#studies', nodeHistory.id)
  const nodeRequest = await lastOpenRequest()
  const whileNodeHistoryWaits = await removalControl()
  await settleOpenRequest(nodeRequest)
  const afterNodeReply = await removalControl()
  cases.push({
    name: 'when the host answers a chosen Node test history it did not open, the list returns to the shown study and the delete button is offered for it',
    actual: { nodeRequest, whileNodeHistoryWaits, afterNodeReply },
    passed:
      nodeRequest === refusedRequest + 1 &&
      whileNodeHistoryWaits.chosen === nodeHistory.id &&
      whileNodeHistoryWaits.ariaDisabled === 'true' &&
      whileNodeHistoryWaits.reason ===
        'Wait for the chosen saved study to open.' &&
      afterNodeReply.chosen === shownStudy.id &&
      afterNodeReply.ariaDisabled === null &&
      afterNodeReply.reason === null,
  })

  const runRefusal =
    'The last run did not start: Study library is full at its maximum of 256 saved studies. Delete a saved study from Saved studies in the Study workspace before starting another run. Existing learning was kept.'
  await library([shownStudy], shownStudy.id, { runRefusal })
  const refusalAlone = await page.evaluate(() => ({
    errors: document.getElementById('errors').textContent,
    retryVisible:
      document.querySelector('[data-action="retry"]').getClientRects().length >
      0,
  }))
  await library([shownStudy], shownStudy.id, {
    runRefusal,
    errors: ['Error: History not saved: disk is read-only'],
  })
  const refusalWithStorageError = await page.evaluate(() => ({
    errors: document.getElementById('errors').textContent,
    retryVisible:
      document.querySelector('[data-action="retry"]').getClientRects().length >
      0,
  }))
  cases.push({
    name: 'a run that did not start is named first in the error region and offers Retry storage only beside a storage error',
    actual: { refusalAlone, refusalWithStorageError },
    passed:
      refusalAlone.errors === runRefusal &&
      !refusalAlone.retryVisible &&
      refusalWithStorageError.errors ===
        `${runRefusal}\nError: History not saved: disk is read-only` &&
      refusalWithStorageError.retryVisible,
  })
  await page.screenshot({ path: `${options.output}/run-refusal.png` })

  // The only saved study leaves the library: the list shows its placeholder instead of a blank.
  await library([shownStudy], shownStudy.id)
  const beforeLastStudyLeft = await removalControl()
  await library([], undefined)
  const afterLastStudyLeft = await removalControl()
  cases.push({
    name: 'after the only saved study left the library the list shows No saved study yet instead of a blank',
    actual: { beforeLastStudyLeft, afterLastStudyLeft },
    passed:
      beforeLastStudyLeft.chosen === shownStudy.id &&
      afterLastStudyLeft.chosen === '' &&
      afterLastStudyLeft.shownText === 'No saved study yet' &&
      !afterLastStudyLeft.buttonVisible,
  })

  // An earlier refusal for the same study is still shown when the learner asks again: it does not answer the new request.
  const refusedBefore = {
    status: 'refused',
    studyId: shownStudy.id,
    text: 'Choose Overview or Live to leave Recording before deleting this study.',
  }
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: refusedBefore,
  })
  await deleteButton.focus()
  await page.keyboard.press('Enter')
  // A message for another reason still carries the earlier refusal.
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: refusedBefore,
    busy: true,
  })
  const whileNewRequestWaits = await removalControl()
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: await answering(movingShown),
  })
  await library([otherStudy], otherStudy.id, {
    studyRemoval: await answering(movedShown),
  })
  const afterNewRequestWasAnswered = await removalControl()
  cases.push({
    name: 'a refusal that was already shown does not answer a new delete request: focus moves to the list only when the new removal has ended',
    actual: { whileNewRequestWaits, afterNewRequestWasAnswered },
    passed:
      whileNewRequestWaits.focus === 'delete-study' &&
      afterNewRequestWasAnswered.focus === 'studies' &&
      afterNewRequestWasAnswered.chosen === otherStudy.id,
  })

  // Arrange: a current-format entry whose catalog checkpoint is stale can be repaired; the delete-only note is for files no repair reaches (CX-D1, DR-25).
  const repairableReason =
      'Catalog unavailable; retry storage. Error: Archive changed after its catalog checkpoint.',
    repairableStudy = savedStudy('window_run-repair7', {
      profile: undefined,
      outcome: 'unverified',
      metadata: 'unavailable',
      reason: repairableReason,
    }),
    repairButton = page.getByRole('button', {
      name: 'Repair saved study',
      exact: true,
    })
  await library([shownStudy, repairableStudy, legacyStudy], shownStudy.id, {
    errors: [repairableReason],
  })
  await page.selectOption('#studies', repairableStudy.id)
  const repairableChosen = await removalControl(),
    repairButtons = await repairButton.count()
  const repairLayout = await page.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect()
    return {
      // The repair button stands in the row directly under its note, before the delete button.
      noteToRowGap: Math.round(
        box('delete-study-row').top - box('study-repairable').bottom,
      ),
      repairBeforeDelete: box('repair-study').left < box('delete-study').left,
      sameRow: box('repair-study').top === box('delete-study').top,
      repairDescribedBy: document
        .getElementById('repair-study')
        .getAttribute('aria-describedby'),
      // Repair is the primary action of the row: filled like Play, while Delete saved study… keeps the standard button.
      repairIsPrimary: document
        .getElementById('repair-study')
        .classList.contains('primary'),
      repairBackground: getComputedStyle(
        document.getElementById('repair-study'),
      ).backgroundColor,
      playBackground: getComputedStyle(
        document.getElementById('playback-toggle'),
      ).backgroundColor,
      deleteBackground: getComputedStyle(
        document.getElementById('delete-study'),
      ).backgroundColor,
    }
  })
  await page
    .locator('#saved-studies')
    .screenshot({ path: `${options.output}/saved-studies-repair.png` })
  // Act: the learner presses the repair button by keyboard, and the host answers with the repaired entry.
  // Focused by its id, so a button that is not offered is a failed case instead of a harness timeout.
  await page.locator('#repair-study').focus()
  await page.keyboard.press('Enter')
  const afterRepairPress = await removalControl()
  await library(
    [
      shownStudy,
      { ...repairableStudy, metadata: 'validated', reason: undefined },
      legacyStudy,
    ],
    shownStudy.id,
  )
  const afterRepair = await removalControl()
  await page.selectOption('#studies', legacyStudy.id)
  const legacyChosen = await removalControl()
  // Assert
  cases.push({
    name: 'a saved study whose checkpoint can be repaired offers Repair saved study under its note, and pressing it asks the host to retry',
    actual: {
      repairableChosen,
      repairButtons,
      repairLayout,
      afterRepairPress,
      afterRepair,
      legacyChosen,
    },
    passed:
      repairButtons === 1 &&
      repairableChosen.note === null &&
      repairableChosen.repairNote ===
        "This saved study's catalog checkpoint is missing or out of date. Repair it, or delete the study." &&
      repairableChosen.repairVisible &&
      repairLayout.repairBeforeDelete &&
      repairLayout.sameRow &&
      repairLayout.repairDescribedBy === 'study-repairable' &&
      repairLayout.repairIsPrimary &&
      repairLayout.repairBackground === repairLayout.playBackground &&
      repairLayout.repairBackground !== repairLayout.deleteBackground &&
      afterRepairPress.retries === repairableChosen.retries + 1 &&
      afterRepairPress.focus === 'repair-study' &&
      // The button left with its note: the keyboard focus is on the list, not on the document body (PC-3.10).
      afterRepair.repairNote === null &&
      !afterRepair.repairVisible &&
      afterRepair.focus === 'studies' &&
      legacyChosen.note ===
        'This saved study cannot be opened. It can still be deleted.' &&
      legacyChosen.repairNote === null &&
      !legacyChosen.repairVisible,
  })

  // Arrange: the same three entries, to measure the notes above the delete row (SD-3).
  await library([shownStudy, repairableStudy, legacyStudy], shownStudy.id)
  const gapAboveDeleteRow = (noteId) =>
    page.evaluate(
      (id) =>
        Math.round(
          document.getElementById('delete-study-row').getBoundingClientRect()
            .top - document.getElementById(id).getBoundingClientRect().bottom,
        ),
      noteId,
    )
  // Act
  await page.selectOption('#studies', repairableStudy.id)
  const repairNoteGap = await gapAboveDeleteRow('study-repairable')
  await page.selectOption('#studies', legacyStudy.id)
  const deleteOnlyNoteGap = await gapAboveDeleteRow('study-unopenable')
  // Assert
  cases.push({
    name: 'the repair note of a saved study sits 8 px above the delete row, like the delete-only note',
    actual: { repairNoteGap, deleteOnlyNoteGap },
    passed: repairNoteGap === 8 && deleteOnlyNoteGap === 8,
  })

  // Act: each kind of chosen entry, read for what describes the list and the delete button (SD-7).
  await page.selectOption('#studies', repairableStudy.id)
  const describedWhileRepairable = await removalControl()
  await page.selectOption('#studies', legacyStudy.id)
  const describedWhileUnopenable = await removalControl()
  await library([shownStudy, repairableStudy], shownStudy.id)
  const describedWhileOpenable = await removalControl()
  // Assert
  cases.push({
    name: 'a saved study that can be repaired or cannot be opened is described to the list and to the delete button by its note',
    actual: {
      describedWhileRepairable,
      describedWhileUnopenable,
      describedWhileOpenable,
    },
    passed:
      describedWhileRepairable.listDescribedBy === 'study-repairable' &&
      describedWhileRepairable.describedBy ===
        'study-repairable delete-study-reason delete-study-status' &&
      describedWhileUnopenable.listDescribedBy === 'study-unopenable' &&
      describedWhileUnopenable.describedBy ===
        'study-unopenable delete-study-reason delete-study-status' &&
      describedWhileOpenable.chosen === shownStudy.id &&
      describedWhileOpenable.listDescribedBy === null &&
      describedWhileOpenable.describedBy ===
        'delete-study-reason delete-study-status',
  })

  // Arrange: a study a newer Codebook saved, listed with the catalog's sentence as its reason (RT-1, DX-15).
  const newerSentence =
      'This study was saved in format 6 by a newer Codebook; this Codebook reads formats up to 4. Update the extension to open it. The study is kept as it is.',
    newerStudy = savedStudy('window_run-newer08', {
      profile: undefined,
      format: 'newer',
      outcome: 'Saved by a newer Codebook; kept as it is',
      metadata: 'unavailable',
      reason: newerSentence,
    })
  await library([shownStudy, newerStudy], shownStudy.id)
  const deletesBeforeNewer = (await removalControl()).deletes.length
  // Act
  await page.selectOption('#studies', newerStudy.id)
  await deleteButton.click({ force: true })
  const newerChosen = await removalControl()
  // Assert
  cases.push({
    name: 'a saved study of a newer format is listed with the sentence that names both formats as its note, offers no repair and says why it cannot be deleted here',
    actual: newerChosen,
    passed:
      newerChosen.chosen === newerStudy.id &&
      newerChosen.newerNote === newerSentence &&
      newerChosen.note === null &&
      newerChosen.repairNote === null &&
      !newerChosen.repairVisible &&
      newerChosen.listDescribedBy === 'study-newer' &&
      newerChosen.describedBy ===
        'study-newer delete-study-reason delete-study-status' &&
      newerChosen.ariaDisabled === 'true' &&
      newerChosen.reason ===
        'This study was saved by a newer Codebook and is kept as it is. Update the extension, then delete it there.' &&
      newerChosen.deletes.length === deletesBeforeNewer,
  })

  // Arrange: a removal that leaves other studies while the host shows none of them (SD-6).
  await library([shownStudy, otherStudy], shownStudy.id)
  await deleteButton.click()
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: await answering(movingShown),
  })
  // Act
  await library([otherStudy], undefined, {
    studyRemoval: await answering(movedShown),
  })
  const noneChosenAfterRemoval = await removalControl()
  const promptOption = await page
    .locator('#studies option')
    .first()
    .evaluate((option) => ({
      value: option.value,
      disabled: option.disabled,
      // Left out of the open list.
      rendered: getComputedStyle(option).display !== 'none',
    }))
  // Assert
  cases.push({
    name: 'after a removal that leaves other studies and none chosen, the list reads Choose a saved study instead of a blank',
    actual: { noneChosenAfterRemoval, promptOption },
    passed:
      noneChosenAfterRemoval.chosen === '' &&
      noneChosenAfterRemoval.shownText === 'Choose a saved study' &&
      noneChosenAfterRemoval.focus === 'studies' &&
      JSON.stringify(noneChosenAfterRemoval.options) ===
        JSON.stringify([
          ['', true],
          [otherStudy.id, false],
        ]) &&
      promptOption.value === '' &&
      promptOption.disabled &&
      !promptOption.rendered,
  })

  // Arrange: the reader showed a saved study and was closed (Close Study Workspace keeps its selection, so the message still names it).
  await library([shownStudy, otherStudy], shownStudy.id)
  const whileReaderOpen = await removalControl()
  await page.evaluate(() => {
    window.sent = []
  })
  // Act: the reader closes, then the learner chooses the entry the closed reader showed.
  await library([shownStudy, otherStudy], shownStudy.id, {
    readerClosed: true,
  })
  const whileReaderClosed = await removalControl()
  await page.selectOption('#studies', shownStudy.id)
  const openAskedAfterClose = await page.evaluate(
    (studyId) =>
      window.sent.filter(
        (message) => message.type === 'history' && message.studyId === studyId,
      ).length,
    shownStudy.id,
  )
  // The host opens the reader again with that study.
  await library([shownStudy, otherStudy], shownStudy.id)
  const afterReaderOpened = await removalControl()
  // Assert
  // Value: protects=the learner choosing, right after Close Study Workspace, the saved study the closed reader showed and having it open (the list named it, so the choice fired no change event); fails_when=a closed reader's list names the study the reader showed, or the list stops naming the study once the reader is open again; why_new=Cycle 0056 task 31 (N56-F1, found in Cursor); seam=none; no_claim=the host's own open (studyWorkspace tests) (stand-ins: the Study messages the host posts)
  cases.push({
    name: 'after Close Study Workspace the Saved studies list names no study, so choosing the study the closed reader showed opens it, and an open reader names its study again',
    actual: {
      whileReaderOpen,
      whileReaderClosed,
      openAskedAfterClose,
      afterReaderOpened,
    },
    passed:
      whileReaderOpen.chosen === shownStudy.id &&
      whileReaderClosed.chosen === '' &&
      whileReaderClosed.shownText === 'Choose a saved study' &&
      openAskedAfterClose === 1 &&
      afterReaderOpened.chosen === shownStudy.id,
  })

  // Arrange: the learner chose a saved study that cannot be opened, to delete it, and the Study workspace closes (the bottom panel's Saved studies survives the close and offers the delete control).
  await library([shownStudy, staleStudy], shownStudy.id)
  await page.selectOption('#studies', staleStudy.id)
  // Act
  await library([shownStudy, staleStudy], shownStudy.id, {
    readerClosed: true,
  })
  const unopenableWhileReaderClosed = await removalControl()
  // Assert
  // Value: protects=the learner's own choice of a saved study that cannot be opened, to delete it, surviving Close Study Workspace; fails_when=the closed reader empties the list and the delete control loses the study the learner chose (task 31 clears only the study the reader showed: a study that cannot be opened has no open for a repeated choice to miss); why_new=local CodeRabbit CR2 (Cycle 0056 pt3), decided as not a defect; seam=the Study messages the host posts; no_claim=the host's delete
  cases.push({
    name: 'a saved study that cannot be opened and was chosen for deletion stays chosen, with its delete control, after Close Study Workspace',
    actual: { unopenableWhileReaderClosed },
    passed:
      unopenableWhileReaderClosed.chosen === staleStudy.id &&
      unopenableWhileReaderClosed.ariaDisabled === null,
  })

  // Arrange: a delete request the host refuses, shown under the button (A-L5, AD-14, DR-26).
  const sameRefusal = {
    status: 'refused',
    studyId: shownStudy.id,
    text: 'Stop the run before deleting its study.',
  }
  await library([shownStudy, otherStudy], shownStudy.id)
  await deleteButton.focus()
  await page.keyboard.press('Enter')
  const firstRemovalRequest = await lastRemovalRequest()
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: { ...sameRefusal, request: firstRemovalRequest },
  })
  // Act: the learner asks again and leaves the button; the host refuses with the same sentence under the new number.
  await page.keyboard.press('Enter')
  const secondRemovalRequest = await lastRemovalRequest()
  await page.evaluate(() => document.activeElement.blur())
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: { ...sameRefusal, request: firstRemovalRequest },
    busy: true,
  })
  const whileSecondRequestWaits = await removalControl()
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: { ...sameRefusal, request: secondRemovalRequest },
  })
  const afterSecondRefusal = await removalControl()
  // A refusal for that study that answers another pane's request arrives later.
  await page.evaluate(() => document.activeElement.blur())
  await library([shownStudy, otherStudy], shownStudy.id, {
    studyRemoval: { ...sameRefusal, request: secondRemovalRequest + 1 },
  })
  const afterLaterRefusal = await removalControl()
  // Assert
  cases.push({
    name: 'a second refusal with the same sentence answers the new delete request: a later refusal for that study moves no focus',
    actual: {
      firstRemovalRequest,
      secondRemovalRequest,
      whileSecondRequestWaits,
      afterSecondRefusal,
      afterLaterRefusal,
    },
    passed:
      Number.isInteger(firstRemovalRequest) &&
      secondRemovalRequest === firstRemovalRequest + 1 &&
      whileSecondRequestWaits.focus === '' &&
      afterSecondRefusal.focus === 'delete-study' &&
      afterSecondRefusal.status === 'Stop the run before deleting its study.' &&
      afterLaterRefusal.focus === '' &&
      afterLaterRefusal.status === 'Stop the run before deleting its study.',
  })

  // Arrange: a window without a Trash (a WSL remote window); the host names a study's files only in its answer to a delete request (RT-7, DR-14), which the pane sends when the learner opens Remove by hand (row 27, DR-5).
  const withoutTrash = { removalWithoutTrash: true },
    listedSentence =
      'This window has no Trash, so Codebook cannot delete a saved study here. Remove these files by hand, then press Retry storage / refresh.',
    studyFiles = [
      '/home/learner/.config/Code/User/workspaceStorage/0123/laststance.codebook/recordings/window_run-shown01',
      '/home/learner/.config/Code/User/workspaceStorage/0123/laststance.codebook/studies/window_run-shown01.study.v4.json',
      '/home/learner/.config/Code/User/workspaceStorage/0123/laststance.codebook/studies/window_run-shown01.study.v4.meta.json',
      '/home/learner/.config/Code/User/globalStorage/laststance.codebook/agent/window/run-shown01',
    ],
    otherStudyFile =
      '/home/learner/.config/Code/User/workspaceStorage/0123/laststance.codebook/studies/window_run-other02.study.v4.json'
  await library([otherStudy], undefined, withoutTrash)
  const withoutTrashNothingChosen = await removalControl()
  // Act: the host shows a study, which asks for nothing; the learner opens Remove by hand by keyboard, and the host answers.
  await library([shownStudy, otherStudy], shownStudy.id, withoutTrash)
  const studyChosen = await removalControl()
  await openRemoveByHandAndAwaitRequest()
  const askedForFiles = await removalControl()
  const filesAnswer = await answering({
    status: 'refused',
    studyId: shownStudy.id,
    text: listedSentence,
    files: studyFiles,
  })
  await libraryAnswer([shownStudy, otherStudy], shownStudy.id, {
    ...withoutTrash,
    studyRemoval: filesAnswer,
    studyFiles: { [shownStudy.id]: studyFiles },
  })
  await libraryAnswer([shownStudy, otherStudy], shownStudy.id, {
    ...withoutTrash,
    studyRemoval: filesAnswer,
    studyFiles: { [shownStudy.id]: studyFiles },
    busy: true,
  })
  const filesListed = await removalControl()
  // Another pane asked for the other study's files: the removal state answers that request, and the host keeps both lists by study.
  const bothListed = {
    ...withoutTrash,
    studyRemoval: {
      status: 'refused',
      studyId: otherStudy.id,
      text: listedSentence,
      files: [otherStudyFile],
      request: 1,
    },
    studyFiles: {
      [shownStudy.id]: studyFiles,
      [otherStudy.id]: [otherStudyFile],
    },
  }
  await libraryAnswer([shownStudy, otherStudy], shownStudy.id, bothListed)
  const besideAnotherPanesAnswer = await removalControl()
  const removeByHandSummary = await page
    .locator('#study-files > summary')
    .evaluate((summary) => ({
      height: Math.round(summary.getBoundingClientRect().height),
      focused: document.activeElement === summary,
    }))
  await page
    .locator('#saved-studies')
    .screenshot({ path: `${options.output}/saved-studies-without-trash.png` })
  // The learner chooses the other study: the disclosure leaves while that study opens, and is offered closed once the host shows it.
  await page.selectOption('#studies', otherStudy.id)
  const whileOtherOpens = await removalControl()
  await library([shownStudy, otherStudy], otherStudy.id, bothListed)
  const otherChosen = await removalControl()
  await page
    .locator('#saved-studies')
    .screenshot({ path: `${options.output}/saved-studies-remove-by-hand.png` })
  // Assert
  cases.push({
    name: 'in a window without a Trash, Saved studies lists the chosen study’s files after Remove by hand is opened, offers Copy paths and shows no delete button',
    actual: {
      withoutTrashNothingChosen,
      studyChosen,
      askedForFiles,
      filesListed,
      besideAnotherPanesAnswer,
      removeByHandSummary,
      whileOtherOpens,
      otherChosen,
    },
    passed:
      // (1) With no study chosen the reason says what choosing one and opening the disclosure gives.
      !withoutTrashNothingChosen.buttonVisible &&
      withoutTrashNothingChosen.reason ===
        'This window has no Trash, so Codebook cannot delete a saved study here. Choose a saved study, then open Remove by hand to list its files.' &&
      withoutTrashNothingChosen.removeByHand === null &&
      withoutTrashNothingChosen.deletes.length ===
        afterLaterRefusal.deletes.length &&
      // (2) A chosen study asks the host for nothing and shows the closed disclosure, with no sentence under the hidden delete button.
      studyChosen.deletes.length === afterLaterRefusal.deletes.length &&
      !studyChosen.buttonVisible &&
      studyChosen.reason === null &&
      studyChosen.status === '' &&
      studyChosen.removeByHand.open === false &&
      studyChosen.removeByHand.summary === 'Remove by hand' &&
      studyChosen.removeByHand.files.length === 0 &&
      // (3) Opening it sends one numbered request for the shown study's files and says that they are being listed.
      askedForFiles.deletes.length === afterLaterRefusal.deletes.length + 1 &&
      askedForFiles.deletes.at(-1)[0] === shownStudy.id &&
      Number.isInteger(askedForFiles.removalRequests?.at(-1)) &&
      askedForFiles.removeByHand.open &&
      askedForFiles.removeByHand.note === "Listing this study's files…" &&
      askedForFiles.removeByHand.files.length === 0 &&
      !askedForFiles.removeByHand.copyVisible &&
      !askedForFiles.removeByHand.retryVisible &&
      // (4) The host's answer is shown inside the disclosure only, in order, with both buttons.
      !filesListed.buttonVisible &&
      filesListed.reason === null &&
      filesListed.status === '' &&
      !filesListed.statusIsError &&
      filesListed.removeByHand.note === listedSentence &&
      !filesListed.removeByHand.noteIsError &&
      JSON.stringify(filesListed.removeByHand.files) ===
        JSON.stringify(studyFiles) &&
      filesListed.removeByHand.copyVisible &&
      filesListed.removeByHand.retryVisible &&
      // A later Study message with the answer asks nothing again.
      filesListed.deletes.length === askedForFiles.deletes.length &&
      // The answer to another pane's request leaves this pane's list as it is, and this pane asks nothing again.
      JSON.stringify(besideAnotherPanesAnswer.removeByHand.files) ===
        JSON.stringify(studyFiles) &&
      besideAnotherPanesAnswer.deletes.length ===
        askedForFiles.deletes.length &&
      // The summary is a 44 px target and keeps the focus while the files arrive.
      removeByHandSummary.height === 44 &&
      removeByHandSummary.focused &&
      // (5) Another study closes the disclosure and asks for nothing, although the host already lists that study's files.
      whileOtherOpens.removeByHand === null &&
      otherChosen.chosen === otherStudy.id &&
      otherChosen.removeByHand.open === false &&
      otherChosen.removeByHand.files.length === 0 &&
      otherChosen.deletes.length === askedForFiles.deletes.length,
  })

  // Arrange: Remove by hand is offered closed for the other study, whose file the host already lists; its note is a status region (row 175).
  await library([shownStudy, otherStudy], otherStudy.id, bothListed)
  /** Reads the note of Remove by hand as the page holds it: its text, whether it is rendered, and how many paths the list holds. */
  const filesNote = () =>
    page.evaluate(() => {
      const note = document.getElementById('study-files-note')
      return {
        text: note.textContent,
        isRendered: note.checkVisibility(),
        paths: document.querySelectorAll('#study-files-list li').length,
      }
    })
  const noteWhileClosed = await filesNote()
  // The note is read once more at the toggle event that reports the opened disclosure, ahead of the pane's own handler: a capturing listener of the document runs before the listeners of the disclosure.
  await page.evaluate(() => {
    window.noteAtOpening = undefined
    document.addEventListener(
      'toggle',
      (event) => {
        if (
          event.target.id !== 'study-files' ||
          !event.target.open ||
          window.noteAtOpening
        )
          return
        const note = document.getElementById('study-files-note')
        window.noteAtOpening = {
          text: note.textContent,
          isRendered: note.checkVisibility(),
        }
      },
      { capture: true },
    )
  })
  // Act: the learner opens the disclosure by keyboard and closes it again.
  await toggleByKeyboard('study-files')
  const noteAtOpening = await page.evaluate(() => window.noteAtOpening)
  const noteWhileOpen = await filesNote()
  await toggleByKeyboard('study-files')
  const noteAfterClosing = await filesNote()
  // Assert
  cases.push({
    name: 'the note of Remove by hand is empty while the disclosure is closed, also when the host already lists the study’s files, is rendered and still empty when the disclosure has opened, and gets its sentence then, as a change of a status region that exists; closing empties it again',
    actual: { noteWhileClosed, noteAtOpening, noteWhileOpen, noteAfterClosing },
    passed:
      JSON.stringify(noteWhileClosed) ===
        JSON.stringify({ text: '', isRendered: false, paths: 0 }) &&
      JSON.stringify(noteAtOpening) ===
        JSON.stringify({ text: '', isRendered: true }) &&
      JSON.stringify(noteWhileOpen) ===
        JSON.stringify({ text: listedSentence, isRendered: true, paths: 1 }) &&
      JSON.stringify(noteAfterClosing) === JSON.stringify(noteWhileClosed),
  })

  // Arrange: the same window with the shown study's four files listed and Remove by hand open (row 27, DR-6).
  const copyButton = page.getByRole('button', {
    name: 'Copy paths',
    exact: true,
  })
  /** Posts the host's answer to Copy paths into the pane, as the host does to the pane that asked. */
  const answerCopy = (answer) =>
    publish({ type: 'study-files-copied', ...answer })
  await library([shownStudy, otherStudy], shownStudy.id, bothListed)
  await toggleByKeyboard('study-files')
  const copyStatusWhileEmpty = await page
    .locator('#copy-study-files-status')
    .evaluate((line) => ({
      role: `${line.getAttribute('role')}/${line.getAttribute('aria-live')}`,
      display: getComputedStyle(line).display,
      height: line.getBoundingClientRect().height,
    }))
  // Act: the learner presses Copy paths by keyboard, and the host answers once the clipboard took the four paths.
  await copyButton.focus()
  await page.keyboard.press('Enter')
  const afterFirstPress = await removalControl()
  // An answer for another study than the one whose files are listed changes nothing.
  await answerCopy({ studyId: otherStudy.id, status: 'copied', count: 1 })
  const afterForeignAnswer = await removalControl()
  await answerCopy({ studyId: shownStudy.id, status: 'copied', count: 4 })
  const afterFirstAnswer = await removalControl()
  // A second press empties the line before the host answers again.
  await page.keyboard.press('Enter')
  const afterSecondPress = await removalControl()
  await answerCopy({ studyId: shownStudy.id, status: 'copied', count: 4 })
  const afterSecondAnswer = await removalControl()
  // The clipboard refuses a third copy.
  await page.keyboard.press('Enter')
  await answerCopy({ studyId: shownStudy.id, status: 'failed' })
  const afterRefusedCopy = await removalControl()
  // The learner closes the disclosure and opens it again.
  await toggleByKeyboard('study-files')
  await toggleByKeyboard('study-files')
  const afterReopening = await removalControl()
  // The other study has one listed file.
  await library([shownStudy, otherStudy], otherStudy.id, bothListed)
  await toggleByKeyboard('study-files')
  await copyButton.focus()
  await page.keyboard.press('Enter')
  await answerCopy({ studyId: otherStudy.id, status: 'copied', count: 1 })
  const afterCopyOfOne = await removalControl()
  await library([shownStudy, otherStudy], shownStudy.id, bothListed)
  await toggleByKeyboard('study-files')
  const afterAnotherStudy = await removalControl()
  // Assert
  cases.push({
    name: 'Copy paths confirms with the number of paths the host copied, again after a second press, says when the clipboard took nothing, and the line is cleared when the disclosure closes or another study is chosen',
    actual: {
      copyStatusWhileEmpty,
      afterFirstPress,
      afterForeignAnswer,
      afterFirstAnswer,
      afterSecondPress,
      afterSecondAnswer,
      afterRefusedCopy,
      afterReopening,
      afterCopyOfOne,
      afterAnotherStudy,
    },
    passed:
      (await copyButton.count()) === 1 &&
      // The confirmation line is a status region that is rendered while empty and takes no room.
      copyStatusWhileEmpty.role === 'status/polite' &&
      copyStatusWhileEmpty.display !== 'none' &&
      copyStatusWhileEmpty.height === 0 &&
      JSON.stringify(afterFirstPress.copies) ===
        JSON.stringify([shownStudy.id]) &&
      afterFirstPress.removeByHand.copyStatus === '' &&
      afterForeignAnswer.removeByHand.copyStatus === '' &&
      afterFirstAnswer.removeByHand.copyStatus === 'Copied 4 paths.' &&
      !afterFirstAnswer.removeByHand.copyStatusIsError &&
      afterFirstAnswer.focus === 'copy-study-files' &&
      afterSecondPress.removeByHand.copyStatus === '' &&
      afterSecondAnswer.removeByHand.copyStatus === 'Copied 4 paths.' &&
      afterRefusedCopy.removeByHand.copyStatus ===
        'Could not copy the paths. Select them in the list above and copy them by hand.' &&
      afterRefusedCopy.removeByHand.copyStatusIsError &&
      afterRefusedCopy.focus === 'copy-study-files' &&
      afterReopening.removeByHand.open &&
      afterReopening.removeByHand.copyStatus === '' &&
      !afterReopening.removeByHand.copyStatusIsError &&
      // The files were listed before: opening again asks the host for nothing.
      afterReopening.deletes.length === otherChosen.deletes.length &&
      afterCopyOfOne.removeByHand.copyStatus === 'Copied 1 path.' &&
      afterAnotherStudy.removeByHand.copyStatus === '' &&
      JSON.stringify(afterAnotherStudy.copies) ===
        JSON.stringify([
          shownStudy.id,
          shownStudy.id,
          shownStudy.id,
          otherStudy.id,
        ]),
  })

  // Arrange: a study none of whose files is left, and one whose files the host refuses to list (row 27, DR-5).
  const thirdStudy = savedStudy('window_run-third09'),
    emptiedStudy = savedStudy('window_run-empty10'),
    threeStudies = [shownStudy, thirdStudy, emptiedStudy]
  await library(threeStudies, emptiedStudy.id, withoutTrash)
  await openRemoveByHandAndAwaitRequest()
  // Act: the host answers with a list that holds no file.
  await libraryAnswer(threeStudies, emptiedStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: emptiedStudy.id,
      text: listedSentence,
      files: [],
    }),
    studyFiles: { [emptiedStudy.id]: [] },
  })
  const noFileLeft = await removalControl()
  // Act: the host refuses the request for the third study's files, because a recording began to open meanwhile.
  const refusalSentence =
    "Choose Overview or Live to leave Recording before removing this study's files by hand."
  await library(threeStudies, thirdStudy.id, withoutTrash)
  await openRemoveByHandAndAwaitRequest()
  const beforeRefusal = await removalControl()
  const refusedFiles = {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: thirdStudy.id,
      text: refusalSentence,
    }),
  }
  await libraryAnswer(threeStudies, thirdStudy.id, refusedFiles)
  const filesRefused = await removalControl()
  // A later Study message that still carries the refusal asks nothing again.
  await libraryAnswer(threeStudies, thirdStudy.id, {
    ...refusedFiles,
    busy: true,
  })
  const afterRefusalStayed = await removalControl()
  // The learner closes the disclosure and opens it again: that asks the host once more, and this time it lists the files.
  await toggleByKeyboard('study-files')
  await openRemoveByHandAndAwaitRequest()
  const askedAgain = await removalControl()
  await libraryAnswer(threeStudies, thirdStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: thirdStudy.id,
      text: listedSentence,
      files: [otherStudyFile],
    }),
    studyFiles: { [thirdStudy.id]: [otherStudyFile] },
  })
  const listedAfterAskingAgain = await removalControl()
  // Assert
  cases.push({
    name: 'Remove by hand says when no file of the study is left and shows a refusal of the host as an error, each with Retry storage / refresh only; opening it again asks the host again',
    actual: {
      noFileLeft,
      beforeRefusal,
      filesRefused,
      afterRefusalStayed,
      askedAgain,
      listedAfterAskingAgain,
    },
    passed:
      noFileLeft.removeByHand.note ===
        'No file of this study is left. Press Retry storage / refresh to update the list.' &&
      !noFileLeft.removeByHand.noteIsError &&
      noFileLeft.removeByHand.files.length === 0 &&
      !noFileLeft.removeByHand.copyVisible &&
      noFileLeft.removeByHand.retryVisible &&
      noFileLeft.status === '' &&
      beforeRefusal.removeByHand.note === "Listing this study's files…" &&
      filesRefused.removeByHand.note === refusalSentence &&
      filesRefused.removeByHand.noteIsError &&
      filesRefused.removeByHand.files.length === 0 &&
      !filesRefused.removeByHand.copyVisible &&
      filesRefused.removeByHand.retryVisible &&
      // The refusal stands inside the disclosure only: nothing is written above the summary the learner pressed.
      filesRefused.status === '' &&
      afterRefusalStayed.deletes.length === filesRefused.deletes.length &&
      askedAgain.deletes.length === filesRefused.deletes.length + 1 &&
      askedAgain.deletes.at(-1)[0] === thirdStudy.id &&
      askedAgain.removeByHand.note === "Listing this study's files…" &&
      !askedAgain.removeByHand.noteIsError &&
      !askedAgain.removeByHand.retryVisible &&
      listedAfterAskingAgain.removeByHand.note === listedSentence &&
      JSON.stringify(listedAfterAskingAgain.removeByHand.files) ===
        JSON.stringify([otherStudyFile]) &&
      listedAfterAskingAgain.removeByHand.copyVisible,
  })

  // Arrange: the listed files of the third study, with the keyboard focus on a control inside Remove by hand (PC-3.10 for the disclosure).
  const thirdListed = {
    ...withoutTrash,
    studyFiles: {
      [thirdStudy.id]: [otherStudyFile],
      [shownStudy.id]: studyFiles,
    },
  }
  await library(threeStudies, thirdStudy.id, thirdListed)
  await copyButton.focus()
  // Act: another pane makes the host show another study, so the disclosure closes under the focused button.
  await library(threeStudies, shownStudy.id, thirdListed)
  const focusAfterClosing = await page.evaluate(() => ({
    summaryOf: document.activeElement.parentElement?.id,
    tag: document.activeElement.tagName,
  }))
  // Act: the learner removed the files by hand and presses Retry storage / refresh inside the disclosure; the study leaves the list.
  await toggleByKeyboard('study-files')
  await page.locator('#study-files [data-action="retry"]').focus()
  await page.keyboard.press('Enter')
  const retriesAfterPress = (await removalControl()).retries
  await library([thirdStudy, emptiedStudy], undefined, withoutTrash)
  const afterStudyLeft = await removalControl()
  // Assert
  cases.push({
    name: 'when Remove by hand closes or leaves under the focused control, the keyboard focus stays in Saved studies: on its summary while it is offered, on the list after Retry storage / refresh took the study away',
    actual: { focusAfterClosing, retriesAfterPress, afterStudyLeft },
    passed:
      focusAfterClosing.tag === 'SUMMARY' &&
      focusAfterClosing.summaryOf === 'study-files' &&
      retriesAfterPress === listedAfterAskingAgain.retries + 1 &&
      afterStudyLeft.removeByHand === null &&
      afterStudyLeft.chosen === '' &&
      afterStudyLeft.focus === 'studies',
  })

  // Arrange: three listed files of the third study, Remove by hand open, and the keyboard focus on Retry storage / refresh inside it (row 73).
  const threeListedFiles = [
    '/home/learner/.config/Code/User/globalStorage/laststance.codebook/agent/window/run-third09',
    '/home/learner/.config/Code/User/workspaceStorage/0123/laststance.codebook/studies/window_run-third09.study.meta.v2.json',
    '/home/learner/.config/Code/User/workspaceStorage/0123/laststance.codebook/studies/window_run-third09.study.v2.json',
  ]
  /** Reads which control of Remove by hand holds the keyboard focus: its tag, and the element it stands in. */
  const focusInRemoveByHand = () =>
    page.evaluate(() => ({
      tag: document.activeElement.tagName,
      within: document.activeElement.parentElement?.id,
    }))
  await library(threeStudies, thirdStudy.id, withoutTrash)
  await openRemoveByHandAndAwaitRequest()
  await libraryAnswer(threeStudies, thirdStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: thirdStudy.id,
      text: listedSentence,
      files: threeListedFiles,
    }),
    studyFiles: { [thirdStudy.id]: threeListedFiles },
  })
  const threeListed = await removalControl()
  await page.locator('#study-files [data-action="retry"]').focus()
  // Act: the learner, who removed two of the files by hand, presses Retry storage / refresh; the host forgets its lists and names no files for the study, and then answers the pane's new request.
  await page.keyboard.press('Enter')
  // The Study workspace is closed (Saved studies stand in the bottom panel), so Retry ends without a render and its message carries the revision before it.
  await libraryAnswer(threeStudies, thirdStudy.id, withoutTrash)
  const askedAfterRetry = await removalControl(),
    focusWhileListing = await focusInRemoveByHand()
  await libraryAnswer(threeStudies, thirdStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: thirdStudy.id,
      text: listedSentence,
      files: [threeListedFiles[2]],
    }),
    studyFiles: { [thirdStudy.id]: [threeListedFiles[2]] },
  })
  const oneLeft = await removalControl(),
    focusAfterAnswer = await focusInRemoveByHand()
  // Assert
  cases.push({
    name: 'after Retry storage / refresh, for which the host forgets its file lists, an open Remove by hand asks the host again by itself and shows the one file that is left of three, and the keyboard focus that stood on Retry storage / refresh rests on the disclosure’s summary',
    actual: {
      threeListed,
      askedAfterRetry,
      focusWhileListing,
      oneLeft,
      focusAfterAnswer,
    },
    passed:
      // The pane asked for the list under the revision every later message of this case carries.
      threeListed.removeByHand.open &&
      JSON.stringify(threeListed.removeByHand.files) ===
        JSON.stringify(threeListedFiles) &&
      askedAfterRetry.retries === threeListed.retries + 1 &&
      // One new request for the same study, under the Study message that names no files.
      askedAfterRetry.deletes.length === threeListed.deletes.length + 1 &&
      askedAfterRetry.deletes.at(-1)[0] === thirdStudy.id &&
      askedAfterRetry.removeByHand.open &&
      askedAfterRetry.removeByHand.note === "Listing this study's files…" &&
      askedAfterRetry.removeByHand.files.length === 0 &&
      !askedAfterRetry.removeByHand.copyVisible &&
      !askedAfterRetry.removeByHand.retryVisible &&
      // The pressed button is not rendered while the host is asked; the focus stays with the disclosure.
      JSON.stringify(focusWhileListing) ===
        JSON.stringify({ tag: 'SUMMARY', within: 'study-files' }) &&
      oneLeft.removeByHand.note === listedSentence &&
      JSON.stringify(oneLeft.removeByHand.files) ===
        JSON.stringify([threeListedFiles[2]]) &&
      oneLeft.removeByHand.copyVisible &&
      oneLeft.removeByHand.retryVisible &&
      oneLeft.deletes.length === askedAfterRetry.deletes.length &&
      JSON.stringify(focusAfterAnswer) ===
        JSON.stringify({ tag: 'SUMMARY', within: 'study-files' }),
  })

  // Arrange: the parts of Saved studies that name the place of a lost focus themselves, each with the pane out of focus: the learner works in another part of the editor while the host's message arrives (row 172).
  await library(threeStudies, thirdStudy.id, thirdListed)
  await copyButton.focus()
  await leavePane()
  // Act: another pane makes the host show another study, so Remove by hand closes under the focused button; later the learner returns.
  await library(threeStudies, shownStudy.id, thirdListed)
  const disclosureFocusWhileAway = await focusName()
  await returnToPane()
  const disclosureFocusOnReturn = await focusName()
  // The repair button leaves under the focus because the host repaired the entry.
  const libraryToRepair = [shownStudy, repairableStudy, legacyStudy]
  await library(libraryToRepair, shownStudy.id)
  await page.selectOption('#studies', repairableStudy.id)
  await page.locator('#repair-study').focus()
  await leavePane()
  await library(
    [
      shownStudy,
      { ...repairableStudy, metadata: 'validated', reason: undefined },
      legacyStudy,
    ],
    shownStudy.id,
  )
  const repairFocusWhileAway = await focusName()
  await returnToPane()
  const repairFocusOnReturn = await focusName()
  // An observed moment's control is rendered again because another moment was observed.
  const observedMoment = (id) => ({
    id,
    itemId: options.message.model.selection.itemId,
    title: 'Observed stop',
    at: '2026-09-27T00:00:00.000Z',
  })
  await library([shownStudy], shownStudy.id, {
    moments: [observedMoment('observed-1')],
  })
  await page.locator('#moments button').first().focus()
  await leavePane()
  await library([shownStudy], shownStudy.id, {
    moments: [observedMoment('observed-1'), observedMoment('observed-2')],
  })
  const momentFocusWhileAway = await focusName()
  await returnToPane()
  const momentFocusOnReturn = await page.evaluate(
    () => document.activeElement.dataset.observation,
  )
  // Assert
  cases.push({
    name: 'while the pane does not have the focus, a part of it that leaves or is rendered again under the control the learner left takes no focus, and when the learner returns the focus is where that part puts it: on the summary of Remove by hand, on the Saved studies list after a repair, on the same item of the observed moments',
    actual: {
      disclosureFocusWhileAway,
      disclosureFocusOnReturn,
      repairFocusWhileAway,
      repairFocusOnReturn,
      momentFocusWhileAway,
      momentFocusOnReturn,
    },
    passed:
      disclosureFocusWhileAway === 'body' &&
      disclosureFocusOnReturn === 'summary: Remove by hand' &&
      repairFocusWhileAway === 'body' &&
      repairFocusOnReturn === 'studies' &&
      momentFocusWhileAway === 'body' &&
      momentFocusOnReturn === 'observed-1',
  })

  // Arrange: Remove by hand opened for the other study, whose files the host has not listed; every message until the host renders again carries the revision the pane asked under (row 168).
  const othersFiles = { [shownStudy.id]: studyFiles },
    studiesWithOther = [shownStudy, otherStudy, thirdStudy]
  /** The state of the host's removal that answers another pane's request for the shown study's files. */
  const anotherPanesAnswer = (request) => ({
    status: 'refused',
    studyId: shownStudy.id,
    text: listedSentence,
    files: studyFiles,
    request,
  })
  await library(studiesWithOther, otherStudy.id, withoutTrash)
  await openRemoveByHandAndAwaitRequest()
  const askedFirst = await removalControl()
  // Act: a run of this study turns out not to have stopped, so the disclosure leaves beside that reason, and the host's refusal of the request arrives while the disclosure is not offered; then the run has stopped and another pane's answer stands in the message.
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    unstoppedStudyId: otherStudy.id,
    studyRemoval: await answering({
      status: 'refused',
      studyId: otherStudy.id,
      text: "Stop the run before removing its study's files by hand.",
    }),
  })
  const besideReason = await removalControl()
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    studyRemoval: anotherPanesAnswer(1),
    studyFiles: othersFiles,
  })
  // The learner opens the disclosure that is offered again: the request before is nobody's any more, so the pane asks anew.
  await openRemoveByHandAndAwaitRequest()
  const answerOwed = await removalControl()
  // The host answers another pane's request first.
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    studyRemoval: anotherPanesAnswer(1),
    studyFiles: othersFiles,
  })
  const besideForeignAnswer = await removalControl()
  // The host refuses this pane's request.
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: otherStudy.id,
      text: refusalSentence,
    }),
    studyFiles: othersFiles,
  })
  const ownRefusal = await removalControl()
  // The answer to another pane's next request takes the refusal's place in the host's message.
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    studyRemoval: anotherPanesAnswer(2),
    studyFiles: othersFiles,
  })
  const refusalAfterForeignAnswer = await removalControl()
  // The learner presses Retry storage / refresh beside the refusal, and the host reports that it is working.
  await page.locator('#study-files [data-action="retry"]').focus()
  await page.keyboard.press('Enter')
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    saving: true,
    studyRemoval: anotherPanesAnswer(2),
    studyFiles: othersFiles,
  })
  const askedAtRetry = await removalControl()
  // The host renders again before the pane has an answer: under the new revision the pane asks again. (The host answers a request the pane sent by itself, like this one, also after it rendered again; a request the learner made on the old view it refuses with a line and never answers. The pane cannot tell the two apart from here and asks again in both.)
  await library(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    studyRemoval: anotherPanesAnswer(2),
    studyFiles: othersFiles,
  })
  const askedUnderNewRevision = await removalControl()
  // The host lists the study's file for that request.
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: otherStudy.id,
      text: listedSentence,
      files: [otherStudyFile],
    }),
    studyFiles: { ...othersFiles, [otherStudy.id]: [otherStudyFile] },
  })
  const listedAtLast = await removalControl()
  // Assert
  /** Reads which of the pane's last requests for files were marked as sent by the pane itself, newest last. */
  const lastRequestMarks = (count) =>
    page.evaluate(
      (count) =>
        window.sent
          .filter((message) => message.type === 'delete-study')
          .slice(-count)
          .map((message) => message.unprompted === true),
      count,
    )
  // The four requests of this case, in order: the learner opened the disclosure twice, then the pane asked by itself after Retry storage / refresh and again under the host's new revision.
  const requestMarks = await lastRequestMarks(4)
  cases.push({
    name: 'a request for a study’s files that the learner makes by opening Remove by hand carries no mark, and one the pane sends by itself (after Retry storage / refresh, and again when the host has rendered since) is marked unprompted, so the host answers it without a line when it arrives late',
    actual: requestMarks,
    passed:
      JSON.stringify(requestMarks) ===
      JSON.stringify([false, false, true, true]),
  })
  const requests = (control) => control.deletes.length
  cases.push({
    name: 'Remove by hand knows the host’s answer to its request by the request’s number, under a revision the host does not change: another pane’s answer is not taken for it and nothing is asked twice while it is owed; a refusal stays when another pane’s answer takes its place in the message; Retry storage / refresh beside a refusal asks again; a disclosure that left beside a reason asks anew when it is opened again; and a request the host left behind with a new revision is sent again',
    actual: {
      askedFirst,
      besideReason,
      answerOwed,
      besideForeignAnswer,
      ownRefusal,
      refusalAfterForeignAnswer,
      askedAtRetry,
      askedUnderNewRevision,
      listedAtLast,
    },
    passed:
      // A disclosure that left beside a reason and is offered again asks anew when it is opened, under the same revision.
      besideReason.removeByHand === null &&
      requests(besideReason) === requests(askedFirst) &&
      requests(answerOwed) === requests(askedFirst) + 1 &&
      answerOwed.removeByHand.note === "Listing this study's files…" &&
      // Another pane's answer under the same revision: still listing, nothing asked again.
      besideForeignAnswer.removeByHand.note === "Listing this study's files…" &&
      !besideForeignAnswer.removeByHand.retryVisible &&
      requests(besideForeignAnswer) === requests(answerOwed) &&
      // The answer with this pane's number under the same revision is shown.
      ownRefusal.removeByHand.note === refusalSentence &&
      ownRefusal.removeByHand.noteIsError &&
      ownRefusal.removeByHand.retryVisible &&
      requests(ownRefusal) === requests(answerOwed) &&
      // It stays, and the pane does not ask again, when the host's message no longer carries it.
      refusalAfterForeignAnswer.removeByHand.note === refusalSentence &&
      refusalAfterForeignAnswer.removeByHand.retryVisible &&
      requests(refusalAfterForeignAnswer) === requests(answerOwed) &&
      // Retry storage / refresh beside it: one new request with the next message, and the disclosure lists again.
      requests(askedAtRetry) === requests(answerOwed) + 1 &&
      askedAtRetry.deletes.at(-1)[0] === otherStudy.id &&
      askedAtRetry.removeByHand.note === "Listing this study's files…" &&
      !askedAtRetry.removeByHand.noteIsError &&
      // A new revision without an answer: the request is sent again, once.
      requests(askedUnderNewRevision) === requests(answerOwed) + 2 &&
      askedUnderNewRevision.removeByHand.note ===
        "Listing this study's files…" &&
      listedAtLast.removeByHand.note === listedSentence &&
      JSON.stringify(listedAtLast.removeByHand.files) ===
        JSON.stringify([otherStudyFile]) &&
      requests(listedAtLast) === requests(askedUnderNewRevision),
  })

  // Arrange: Remove by hand opened for a study whose files the host cannot list (row 251).
  const listingFailed =
    "Codebook could not list this study's files. Press Retry storage / refresh to try again. EACCES: permission denied, lstat '/library/recordings.v2'"
  // Another study is shown first, so the disclosure is offered closed for the study the learner then looks at.
  await library(studiesWithOther, shownStudy.id, withoutTrash)
  await library(studiesWithOther, otherStudy.id, withoutTrash)
  await openRemoveByHandAndAwaitRequest()
  // Act: the host answers the request with the listing's failure; the learner presses Retry storage / refresh, and the host lists the file for the request that follows.
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: otherStudy.id,
      text: listingFailed,
    }),
  })
  const listingFailure = await removalControl()
  await page.locator('#study-files [data-action="retry"]').focus()
  await page.keyboard.press('Enter')
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    saving: true,
  })
  const askedAfterFailure = await removalControl()
  await libraryAnswer(studiesWithOther, otherStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: otherStudy.id,
      text: listedSentence,
      files: [otherStudyFile],
    }),
    studyFiles: { [otherStudy.id]: [otherStudyFile] },
  })
  const listedAfterFailure = await removalControl()
  // Assert
  cases.push({
    name: 'when the host could not list a study’s files, Remove by hand shows the host’s reason as an error with Retry storage / refresh and no Copy paths, and a press on Retry asks again and lists the files',
    actual: { listingFailure, askedAfterFailure, listedAfterFailure },
    passed:
      listingFailure.removeByHand.note === listingFailed &&
      listingFailure.removeByHand.noteIsError &&
      listingFailure.removeByHand.retryVisible &&
      !listingFailure.removeByHand.copyVisible &&
      listingFailure.removeByHand.files.length === 0 &&
      askedAfterFailure.deletes.length === listingFailure.deletes.length + 1 &&
      askedAfterFailure.removeByHand.note === "Listing this study's files…" &&
      listedAfterFailure.removeByHand.note === listedSentence &&
      JSON.stringify(listedAfterFailure.removeByHand.files) ===
        JSON.stringify([otherStudyFile]),
  })

  // Arrange: Remove by hand opened for the third study and closed again before the host has answered (row 252).
  await library(studiesWithOther, thirdStudy.id, withoutTrash)
  await openRemoveByHandAndAwaitRequest()
  const askedThenClosed = await removalControl()
  await toggleByKeyboard('study-files')
  // Act: the host's refusal arrives while the disclosure is closed, and another pane's answer then takes its place in the message; the learner opens the disclosure again, and the host lists the file.
  await libraryAnswer(studiesWithOther, thirdStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: thirdStudy.id,
      text: listingFailed,
    }),
  })
  await libraryAnswer(studiesWithOther, thirdStudy.id, {
    ...withoutTrash,
    studyRemoval: anotherPanesAnswer(3),
    studyFiles: othersFiles,
  })
  const closedWithAnswer = await removalControl()
  await toggleByKeyboard('study-files')
  await page
    .waitForFunction(
      (requestsBefore) =>
        window.sent.filter((message) => message.type === 'delete-study')
          .length > requestsBefore,
      closedWithAnswer.deletes.length,
      { timeout: 2_000 },
    )
    .catch(() => undefined)
  const reopened = await removalControl()
  await libraryAnswer(studiesWithOther, thirdStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: thirdStudy.id,
      text: listedSentence,
      files: [otherStudyFile],
    }),
    studyFiles: { ...othersFiles, [thirdStudy.id]: [otherStudyFile] },
  })
  const listedAfterReopening = await removalControl()
  // Assert
  cases.push({
    name: 'a refusal that arrives while Remove by hand is closed does not leave the disclosure waiting: opened again, it asks the host again and shows the files, not Listing this study’s files… with no button',
    actual: {
      askedThenClosed,
      closedWithAnswer,
      reopened,
      listedAfterReopening,
    },
    passed:
      closedWithAnswer.removeByHand.open === false &&
      closedWithAnswer.deletes.length === askedThenClosed.deletes.length &&
      // Opening again sends one new request, marked as the learner's own.
      reopened.deletes.length === askedThenClosed.deletes.length + 1 &&
      reopened.deletes.at(-1)[0] === thirdStudy.id &&
      reopened.removeByHand.note === "Listing this study's files…" &&
      listedAfterReopening.removeByHand.note === listedSentence &&
      JSON.stringify(listedAfterReopening.removeByHand.files) ===
        JSON.stringify([otherStudyFile]) &&
      listedAfterReopening.removeByHand.retryVisible,
  })

  // Arrange: a window without a Trash and the states in which a study cannot be removed (row 59, ND-1).
  const deletesBeforeReasons = (await removalControl()).deletes.length
  /** Reads the reason shown under the list and whether Remove by hand is offered beside it. */
  const reasonWithoutTrash = async () => {
    const shown = await removalControl()
    return {
      reason: shown.reason,
      removeByHandOffered: shown.removeByHand !== null,
      buttonVisible: shown.buttonVisible,
    }
  }
  // Act
  await library([shownStudy, nodeHistory], undefined, {
    ...withoutTrash,
    nodeHistory: { header: { studyId: nodeHistory.id }, entries: [] },
    unstoppedStudyId: nodeHistory.id,
    unstoppedStudyProfile: 'node-test',
    ...replaying,
  })
  const nodeWithoutTrash = await reasonWithoutTrash()
  await library([shownStudy, otherStudy], shownStudy.id, {
    ...withoutTrash,
    unstoppedStudyId: shownStudy.id,
    ...replaying,
  })
  const liveWithoutTrash = await reasonWithoutTrash()
  await library([shownStudy, otherStudy], shownStudy.id, {
    ...withoutTrash,
    ...replaying,
  })
  const recordingWithoutTrash = await reasonWithoutTrash()
  await library([shownStudy, newerStudy], shownStudy.id, withoutTrash)
  await page.selectOption('#studies', newerStudy.id)
  const newerWithoutTrash = await reasonWithoutTrash()
  const newerNoteWithoutTrash = (await removalControl()).newerNote
  const shownReasons = [
    nodeWithoutTrash,
    liveWithoutTrash,
    recordingWithoutTrash,
    newerWithoutTrash,
  ]
  // Assert
  cases.push({
    name: 'in a window without a Trash each reason under Saved studies speaks of removing the study’s files by hand, none of deleting, and Remove by hand is not offered beside a reason',
    actual: {
      nodeWithoutTrash,
      liveWithoutTrash,
      recordingWithoutTrash,
      newerWithoutTrash,
      newerNoteWithoutTrash,
    },
    passed:
      nodeWithoutTrash.reason ===
        "Stop the run before removing its test replay's files by hand." &&
      liveWithoutTrash.reason ===
        "Stop the run before removing its study's files by hand." &&
      recordingWithoutTrash.reason ===
        "Choose Overview or Live to leave Recording before removing this study's files by hand." &&
      newerWithoutTrash.reason ===
        'This study was saved by a newer Codebook and is kept as it is. Update the extension to list its files for removal by hand.' &&
      newerNoteWithoutTrash === newerSentence &&
      shownReasons.every(
        (shown) =>
          !shown.reason.includes('delet') &&
          !shown.removeByHandOffered &&
          !shown.buttonVisible,
      ) &&
      (await removalControl()).deletes.length === deletesBeforeReasons,
  })

  // Arrange: an entry that cannot be opened and one whose checkpoint can be repaired, in a window with a Trash and in one without (row 27, DR-4 and DR-7).
  /** Reads the shown note, what it describes and how the row under it is filled, for the entry chosen in the list. */
  const noteAndRow = async () => {
    const shown = await removalControl()
    const row = await page.evaluate(() => {
      const background = (id) =>
        getComputedStyle(document.getElementById(id)).backgroundColor
      return {
        repairDescribedBy: document
          .getElementById('repair-study')
          .getAttribute('aria-describedby'),
        repairIsPrimary: document
          .getElementById('repair-study')
          .classList.contains('primary'),
        repairBackground: background('repair-study'),
        playBackground: background('playback-toggle'),
        deleteBackground: background('delete-study'),
      }
    })
    return {
      note: shown.note,
      repairNote: shown.repairNote,
      listDescribedBy: shown.listDescribedBy,
      repairVisible: shown.repairVisible,
      deleteVisible: shown.buttonVisible,
      removeByHandOffered: shown.removeByHand !== null,
      ...row,
    }
  }
  const unopenableAndRepairable = [shownStudy, repairableStudy, legacyStudy]
  // Act
  await library(unopenableAndRepairable, shownStudy.id)
  await page.selectOption('#studies', legacyStudy.id)
  const unopenableWithTrash = await noteAndRow()
  await page.selectOption('#studies', repairableStudy.id)
  const repairableWithTrash = await noteAndRow()
  await library(unopenableAndRepairable, shownStudy.id, withoutTrash)
  await page.selectOption('#studies', legacyStudy.id)
  const unopenableWithoutTrash = await noteAndRow()
  await page.selectOption('#studies', repairableStudy.id)
  const repairableWithoutTrash = await noteAndRow()
  await page
    .locator('#saved-studies')
    .screenshot({ path: `${options.output}/saved-studies-repair-no-trash.png` })
  // Assert
  cases.push({
    name: 'the note of a saved study that cannot be opened or can be repaired names what a window with a Trash and one without can still do, and describes the list and Repair saved study, which is the filled button',
    actual: {
      unopenableWithTrash,
      repairableWithTrash,
      unopenableWithoutTrash,
      repairableWithoutTrash,
    },
    passed:
      unopenableWithTrash.note ===
        'This saved study cannot be opened. It can still be deleted.' &&
      unopenableWithTrash.listDescribedBy === 'study-unopenable' &&
      repairableWithTrash.repairNote ===
        "This saved study's catalog checkpoint is missing or out of date. Repair it, or delete the study." &&
      repairableWithTrash.listDescribedBy === 'study-repairable' &&
      repairableWithTrash.repairDescribedBy === 'study-repairable' &&
      repairableWithTrash.repairVisible &&
      repairableWithTrash.deleteVisible &&
      unopenableWithoutTrash.note ===
        'This saved study cannot be opened. This window has no Trash, so it can only be removed by hand.' &&
      unopenableWithoutTrash.listDescribedBy === 'study-unopenable' &&
      unopenableWithoutTrash.removeByHandOffered &&
      !unopenableWithoutTrash.deleteVisible &&
      repairableWithoutTrash.repairNote ===
        "This saved study's catalog checkpoint is missing or out of date. Repair it, or remove its files by hand." &&
      repairableWithoutTrash.listDescribedBy === 'study-repairable' &&
      repairableWithoutTrash.repairDescribedBy === 'study-repairable' &&
      // Without a Trash the row holds Repair alone, and the manual removal stays offered under it.
      repairableWithoutTrash.repairVisible &&
      !repairableWithoutTrash.deleteVisible &&
      repairableWithoutTrash.removeByHandOffered &&
      // Repair is the filled button like Play; Delete saved study… stays the standard one.
      [repairableWithTrash, repairableWithoutTrash].every(
        (shown) =>
          shown.repairIsPrimary &&
          shown.repairBackground === shown.playBackground &&
          shown.repairBackground !== shown.deleteBackground,
      ),
  })

  // Arrange: two deleted replays whose folders never reached the Trash, as the host names them after an editor restart.
  const leftFolders = [
    '/Users/learner/Library/Application Support/Code/User/globalStorage/laststance.codebook/learning/0123456789abcdef/removed-histories.v1/5f0c1a52-0a54-4c6e-9d43-3f1b2c4d5e6f_0b8f6a11-7c39-4d2e-8a55-9c0d1e2f3a4b.7d9e8f10-1a2b-4c3d-8e4f-5a6b7c8d9e0f',
    '/Users/learner/Library/Application Support/Code/User/globalStorage/laststance.codebook/learning/0123456789abcdef/removed-histories.v1/5f0c1a52-0a54-4c6e-9d43-3f1b2c4d5e6f_1c9a7b22-8d4a-4e3f-9b66-0d1e2f3a4b5c.8e0f9a21-2b3c-4d4e-9f50-6b7c8d9e0f1a',
  ]
  /** Reads the disclosure of the folders deleted replays left on disk, whether the page grew wider than the pane, and where the keyboard focus is. */
  const removedReplays = () =>
    page.evaluate(() => {
      const disclosure = document.getElementById('removed-replays')
      return {
        isShown: disclosure.getClientRects().length > 0,
        isOpen: disclosure.open,
        summary: disclosure.querySelector('summary').textContent,
        folders: [...disclosure.querySelectorAll('li')].map(
          (item) => item.textContent,
        ),
        isPageWiderThanPane:
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
        focus: document.activeElement?.id ?? '',
      }
    })
  await library([shownStudy], shownStudy.id)
  const withoutLeftFolders = await removedReplays()
  // Act: the host names the folders; the learner opens the list by keyboard, and presses Retry storage / refresh after removing them.
  await library([shownStudy], shownStudy.id, {
    removedReplayFolders: leftFolders,
  })
  const leftFoldersNamed = await removedReplays()
  await toggleByKeyboard('removed-replays')
  const leftFoldersOpened = await removedReplays()
  await page
    .locator('#saved-studies')
    .screenshot({ path: `${options.output}/saved-studies-removed-replays.png` })
  await page.locator('#removed-replays [data-action="retry"]').focus()
  await page.keyboard.press('Enter')
  await library([shownStudy], shownStudy.id)
  const leftFoldersRemoved = await removedReplays()
  // Assert
  cases.push({
    name: 'Saved studies counts the deleted replays still on disk in one closed line, lists their folders inside the pane’s width when opened, and leaves with the last folder, the keyboard focus going to the list of studies',
    actual: {
      withoutLeftFolders,
      leftFoldersNamed,
      leftFoldersOpened,
      leftFoldersRemoved,
    },
    passed:
      !withoutLeftFolders.isShown &&
      leftFoldersNamed.isShown &&
      !leftFoldersNamed.isOpen &&
      leftFoldersNamed.summary === 'Deleted replays still on disk (2)' &&
      leftFoldersOpened.isOpen &&
      JSON.stringify(leftFoldersOpened.folders) ===
        JSON.stringify(leftFolders) &&
      !leftFoldersOpened.isPageWiderThanPane &&
      !leftFoldersRemoved.isShown &&
      leftFoldersRemoved.focus === 'studies',
  })

  // Arrange: sealed and unavailable non-browser replays carry their profile and targetKind on delete-study and copy-study-files, never offer browser-only Repair, refuse recording entries via per-profile catalogs without unstoppedStudyId, and preserve exact selection across duplicate studyIds (Cycle 0184 Part 2).
  const readSentProfileMessages = () =>
    page.evaluate(() => ({
      deletes: window.sent
        .filter((message) => message.type === 'delete-study')
        .map((message) => ({
          studyId: message.studyId,
          profile: message.profile,
          targetKind: message.targetKind,
        })),
      copies: window.sent
        .filter((message) => message.type === 'copy-study-files')
        .map((message) => ({
          studyId: message.studyId,
          profile: message.profile,
          targetKind: message.targetKind,
        })),
      nodeOpens: window.sent
        .filter((message) => message.type === 'node-history')
        .map((message) => ({
          studyId: message.studyId,
          profile: message.profile,
        })),
    }))
  await library([shownStudy, nodeHistory, brokenNodeHistory], undefined, {
    nodeHistory: { header: { studyId: nodeHistory.id }, entries: [] },
  })
  const sealedNodeBeforeDelete = await removalControl()
  const beforeSealedDelete = await readSentProfileMessages()
  await deleteButton.click()
  const afterSealedDelete = await readSentProfileMessages()
  const sealedNodeDeletesDelta = afterSealedDelete.deletes.slice(
    beforeSealedDelete.deletes.length,
  )
  const nodeOpensBeforeUnavailable = afterSealedDelete.nodeOpens.length
  await page.selectOption('#studies', brokenNodeHistory.id)
  const unavailableNodeWithTrash = await removalControl()
  const beforeUnavailableTrash = await readSentProfileMessages()
  await deleteButton.click()
  const afterUnavailableTrash = await readSentProfileMessages()
  const unavailableNodeDeletesDelta = afterUnavailableTrash.deletes.slice(
    beforeUnavailableTrash.deletes.length,
  )
  const brokenFolder = `/tmp/codebook-node-tests/${brokenNodeHistory.id}`
  // Start unavailable node-test manual removal WITHOUT pre-populated studyFiles to verify it requests file listing with profile and targetKind.
  await library([shownStudy, brokenNodeHistory], shownStudy.id, {
    ...withoutTrash,
  })
  await page.selectOption('#studies', brokenNodeHistory.id)
  const unavailableNodeNoTrash = await removalControl()
  const beforeUnavailableList = await readSentProfileMessages()
  await openRemoveByHandAndAwaitRequest()
  const afterUnavailableList = await readSentProfileMessages()
  const unavailableNodeListDelta = afterUnavailableList.deletes.slice(
    beforeUnavailableList.deletes.length,
  )
  await libraryAnswer([shownStudy, brokenNodeHistory], shownStudy.id, {
    ...withoutTrash,
    studyRemoval: await answering({
      status: 'refused',
      studyId: brokenNodeHistory.id,
      profile: 'node-test',
      text: listedSentence,
      files: [brokenFolder],
    }),
    studyFiles: {
      [`node-test:${brokenNodeHistory.id}`]: [brokenFolder],
    },
  })
  const unavailableNodeListed = await removalControl()
  const beforeUnavailableCopy = await readSentProfileMessages()
  await page.locator('#copy-study-files').click()
  const afterUnavailableCopy = await readSentProfileMessages()
  const unavailableNodeCopiesDelta = afterUnavailableCopy.copies.slice(
    beforeUnavailableCopy.copies.length,
  )
  // Catalog-driven recording refusal (without unstoppedStudyId) for node-server in Trash and no-Trash modes.
  const recordingServerEntry = savedStudy('window_run-srvrec07', {
    profile: 'node-server',
    format: 'node-test-history',
    outcome: 'Server replay · Recording',
  })
  const recordingServerCatalog = [
    {
      studyId: recordingServerEntry.id,
      status: 'recording',
      question: 'How does POST /items work?',
    },
  ]
  await library([shownStudy, recordingServerEntry], undefined, {
    nodeHistory: { header: { studyId: recordingServerEntry.id }, entries: [] },
    nodeReplayProfile: 'node-server',
    nodeServerHistoryCatalog: recordingServerCatalog,
  })
  const catalogRecordingWithTrash = await removalControl()
  await library([shownStudy, recordingServerEntry], undefined, {
    ...withoutTrash,
    nodeHistory: { header: { studyId: recordingServerEntry.id }, entries: [] },
    nodeReplayProfile: 'node-server',
    nodeServerHistoryCatalog: recordingServerCatalog,
  })
  const catalogRecordingNoTrash = await removalControl()
  // Duplicate studyId across two non-browser profiles (node-test + node-server): 2nd option stays selected across same-revision pre-confirmation re-renders and after confirmation, deletes exact profile, requests unpopulated Remove by hand files with profile/targetKind, and filters study-files-copied by profile.
  const sharedStudyId = 'window_run-shared08'
  const sharedTestEntry = savedStudy(sharedStudyId, {
    profile: 'node-test',
    format: 'node-test-history',
    outcome: 'Test replay complete',
  })
  const sharedServerEntry = savedStudy(sharedStudyId, {
    profile: 'node-server',
    format: 'node-test-history',
    outcome: 'Server replay complete',
  })
  const sharedBrowserUnavailable = savedStudy(sharedStudyId, {
    profile: 'repository-browser',
    format: 'archive-missing',
    outcome: 'Archive missing; remaining files kept',
    metadata: 'unavailable',
  })
  const selectedOptionMeta = () =>
    page.evaluate(() => {
      const selected = document.getElementById('studies').selectedOptions[0]
      return {
        value: selected?.value,
        profile: selected?.dataset.studyProfile,
        format: selected?.dataset.studyFormat,
      }
    })
  const sharedCatalogs = {
    nodeHistoryCatalog: [
      {
        studyId: sharedStudyId,
        testFile: 'src/app.test.ts',
        testTitles: ['colliding test'],
      },
    ],
    nodeServerHistoryCatalog: [
      {
        studyId: sharedStudyId,
        status: 'complete',
        question: 'Explain server POST',
        title: 'Colliding server title',
      },
    ],
  }
  await library([sharedTestEntry, sharedServerEntry], undefined, {
    replayFamily: 'test',
    nodeHistory: { header: { studyId: sharedStudyId }, entries: [] },
    ...sharedCatalogs,
  })
  // The list of saved studies stands behind More during a replay.
  await openMore()
  const sharedTestTitle = await page.locator('#title').textContent()
  const beforeSharedOpen = await readSentProfileMessages()
  await page.evaluate(() => {
    const list = document.getElementById('studies')
    const index = [...list.options].findIndex(
      (option) => option.dataset.studyProfile === 'node-server',
    )
    list.selectedIndex = index
    list.dispatchEvent(new Event('change'))
  })
  const afterSharedOpen = await readSentProfileMessages()
  const sharedServerOpenDelta = afterSharedOpen.nodeOpens.slice(
    beforeSharedOpen.nodeOpens.length,
  )
  // Re-deliver a same-revision message still showing node-test before open confirmation to verify pending choice stays on node-server.
  await libraryAnswer([sharedTestEntry, sharedServerEntry], undefined, {
    replayFamily: 'test',
    nodeHistory: { header: { studyId: sharedStudyId }, entries: [] },
    ...sharedCatalogs,
  })
  const sharedServerSelectedBeforeConfirm = await selectedOptionMeta()
  await library([sharedTestEntry, sharedServerEntry], undefined, {
    replayFamily: 'test',
    nodeHistory: { header: { studyId: sharedStudyId }, entries: [] },
    nodeReplayProfile: 'node-server',
    ...sharedCatalogs,
  })
  const sharedServerTitle = await page.locator('#title').textContent()
  const sharedServerSelected = await selectedOptionMeta()
  const beforeSharedServerDelete = await readSentProfileMessages()
  await deleteButton.click()
  const afterSharedServerDelete = await readSentProfileMessages()
  const sharedServerDeleteDelta = afterSharedServerDelete.deletes.slice(
    beforeSharedServerDelete.deletes.length,
  )
  // Duplicate studyId across non-browser + unavailable browser study: picking 2nd (unavailable browser) stays selected across re-renders and sends exactly one targetKind: 'browser' delete request.
  await library([sharedTestEntry, sharedBrowserUnavailable], undefined, {
    nodeHistory: { header: { studyId: sharedStudyId }, entries: [] },
  })
  await page.evaluate(() => {
    const list = document.getElementById('studies')
    const index = [...list.options].findIndex(
      (option) => option.dataset.studyFormat === 'archive-missing',
    )
    list.selectedIndex = index
    list.dispatchEvent(new Event('change'))
  })
  await libraryAnswer([sharedTestEntry, sharedBrowserUnavailable], undefined, {
    nodeHistory: { header: { studyId: sharedStudyId }, entries: [] },
  })
  const sharedBrowserSelected = await selectedOptionMeta()
  const sharedBrowserControl = await removalControl()
  const beforeSharedBrowserDelete = await readSentProfileMessages()
  await deleteButton.click()
  const afterSharedBrowserDelete = await readSentProfileMessages()
  const sharedBrowserDeleteDelta = afterSharedBrowserDelete.deletes.slice(
    beforeSharedBrowserDelete.deletes.length,
  )
  // WSL Remove by hand without pre-populated studyFiles on 2nd duplicate-id option (node-server), plus study-files-copied profile matching/mismatching.
  const sharedServerFolder = `/tmp/codebook-node-servers/${sharedStudyId}`
  await library([sharedTestEntry, sharedServerEntry], undefined, {
    ...withoutTrash,
    nodeHistory: { header: { studyId: sharedStudyId }, entries: [] },
    nodeReplayProfile: 'node-server',
  })
  const beforeSharedFilesList = await readSentProfileMessages()
  await openRemoveByHandAndAwaitRequest()
  const afterSharedFilesList = await readSentProfileMessages()
  const sharedServerFilesDelta = afterSharedFilesList.deletes.slice(
    beforeSharedFilesList.deletes.length,
  )
  await libraryAnswer([sharedTestEntry, sharedServerEntry], undefined, {
    ...withoutTrash,
    nodeHistory: { header: { studyId: sharedStudyId }, entries: [] },
    nodeReplayProfile: 'node-server',
    studyRemoval: await answering({
      status: 'refused',
      studyId: sharedStudyId,
      profile: 'node-server',
      text: listedSentence,
      files: [sharedServerFolder],
    }),
    studyFiles: { [`node-server:${sharedStudyId}`]: [sharedServerFolder] },
  })
  const beforeSharedCopy = await readSentProfileMessages()
  await page.locator('#copy-study-files').click()
  const afterSharedCopy = await readSentProfileMessages()
  const sharedServerCopyDelta = afterSharedCopy.copies.slice(
    beforeSharedCopy.copies.length,
  )
  await publish({
    type: 'study-files-copied',
    studyId: sharedStudyId,
    profile: 'node-test',
    status: 'copied',
    count: 1,
  })
  const copyStatusAfterMismatch = (await removalControl()).removeByHand
    ?.copyStatus
  await publish({
    type: 'study-files-copied',
    studyId: sharedStudyId,
    profile: 'node-server',
    status: 'copied',
    count: 1,
  })
  const copyStatusAfterMatch = (await removalControl()).removeByHand?.copyStatus
  cases.push({
    name: 'sealed, recording, unavailable and duplicate-id non-browser replays send profile and targetKind on delete and WSL copy without opening unavailable entries, showing Repair, or snapping to the wrong duplicate option',
    actual: {
      sealedNodeBeforeDelete,
      sealedNodeDeletesDelta,
      unavailableNodeWithTrash,
      unavailableNodeDeletesDelta,
      nodeOpensDelta:
        afterUnavailableTrash.nodeOpens.length - nodeOpensBeforeUnavailable,
      unavailableNodeNoTrash,
      unavailableNodeListDelta,
      unavailableNodeListed: unavailableNodeListed.removeByHand,
      unavailableNodeCopiesDelta,
      catalogRecordingWithTrash: catalogRecordingWithTrash.reason,
      catalogRecordingNoTrash: catalogRecordingNoTrash.reason,
      sharedTestTitle,
      sharedServerTitle,
      sharedServerOpenDelta,
      sharedServerSelectedBeforeConfirm,
      sharedServerSelected,
      sharedServerDeleteDelta,
      sharedBrowserSelected,
      sharedBrowserNote: sharedBrowserControl.note,
      sharedBrowserDeleteDelta,
      sharedServerFilesDelta,
      sharedServerCopyDelta,
      copyStatusAfterMismatch,
      copyStatusAfterMatch,
    },
    passed:
      sealedNodeBeforeDelete.ariaDisabled === null &&
      sealedNodeBeforeDelete.reason === null &&
      JSON.stringify(sealedNodeDeletesDelta) ===
        JSON.stringify([
          {
            studyId: nodeHistory.id,
            profile: 'node-test',
            targetKind: 'node',
          },
        ]) &&
      afterUnavailableTrash.nodeOpens.length === nodeOpensBeforeUnavailable &&
      unavailableNodeWithTrash.chosen === brokenNodeHistory.id &&
      unavailableNodeWithTrash.note ===
        'This saved study cannot be opened. It can still be deleted.' &&
      !unavailableNodeWithTrash.repairVisible &&
      unavailableNodeWithTrash.ariaDisabled === null &&
      JSON.stringify(unavailableNodeDeletesDelta) ===
        JSON.stringify([
          {
            studyId: brokenNodeHistory.id,
            profile: 'node-test',
            targetKind: 'node',
          },
        ]) &&
      unavailableNodeNoTrash.note ===
        'This saved study cannot be opened. This window has no Trash, so it can only be removed by hand.' &&
      !unavailableNodeNoTrash.repairVisible &&
      JSON.stringify(unavailableNodeListDelta) ===
        JSON.stringify([
          {
            studyId: brokenNodeHistory.id,
            profile: 'node-test',
            targetKind: 'node',
          },
        ]) &&
      unavailableNodeListed.removeByHand?.open === true &&
      JSON.stringify(unavailableNodeListed.removeByHand?.files) ===
        JSON.stringify([brokenFolder]) &&
      JSON.stringify(unavailableNodeCopiesDelta) ===
        JSON.stringify([
          {
            studyId: brokenNodeHistory.id,
            profile: 'node-test',
            targetKind: 'node',
          },
        ]) &&
      catalogRecordingWithTrash.reason ===
        'Stop the run before deleting its server replay.' &&
      catalogRecordingNoTrash.reason ===
        "Stop the run before removing its server replay's files by hand." &&
      sharedTestTitle === 'src/app.test.ts › colliding test' &&
      sharedServerTitle === 'Colliding server title' &&
      JSON.stringify(sharedServerOpenDelta) ===
        JSON.stringify([
          {
            studyId: sharedStudyId,
            profile: 'node-server',
          },
        ]) &&
      JSON.stringify(sharedServerSelectedBeforeConfirm) ===
        JSON.stringify({
          value: sharedStudyId,
          profile: 'node-server',
          format: 'node-test-history',
        }) &&
      JSON.stringify(sharedServerSelected) ===
        JSON.stringify({
          value: sharedStudyId,
          profile: 'node-server',
          format: 'node-test-history',
        }) &&
      JSON.stringify(sharedServerDeleteDelta) ===
        JSON.stringify([
          {
            studyId: sharedStudyId,
            profile: 'node-server',
            targetKind: 'node',
          },
        ]) &&
      JSON.stringify(sharedBrowserSelected) ===
        JSON.stringify({
          value: sharedStudyId,
          profile: 'repository-browser',
          format: 'archive-missing',
        }) &&
      sharedBrowserControl.note ===
        'This saved study cannot be opened. It can still be deleted.' &&
      JSON.stringify(sharedBrowserDeleteDelta) ===
        JSON.stringify([
          {
            studyId: sharedStudyId,
            targetKind: 'browser',
          },
        ]) &&
      JSON.stringify(sharedServerFilesDelta) ===
        JSON.stringify([
          {
            studyId: sharedStudyId,
            profile: 'node-server',
            targetKind: 'node',
          },
        ]) &&
      JSON.stringify(sharedServerCopyDelta) ===
        JSON.stringify([
          {
            studyId: sharedStudyId,
            profile: 'node-server',
            targetKind: 'node',
          },
        ]) &&
      copyStatusAfterMismatch === '' &&
      copyStatusAfterMatch === 'Copied 1 path.',
  })

  // Arrange: what is left of a study without its archive, as the library lists it since it lists such rests: an entry that cannot be opened and has no reason, because nothing Retry storage does brings the archive back (row 181).
  const restOfStudy = savedStudy('window_run-rest0011', {
    profile: undefined,
    format: 'archive-missing',
    outcome: 'Archive missing; remaining files kept',
    metadata: 'unavailable',
  })
  await library([shownStudy, restOfStudy], shownStudy.id)
  const opensBeforeRest = (await removalControl()).histories
  // Act: the learner chooses the rest in a window with a Trash and presses the delete button by keyboard; then the same entry in a window without a Trash, where the learner opens Remove by hand.
  await page.selectOption('#studies', restOfStudy.id)
  const restWithTrash = await removalControl()
  await deleteButton.focus()
  await page.keyboard.press('Enter')
  const askedToDeleteRest = await removalControl()
  await library([shownStudy, restOfStudy], shownStudy.id, withoutTrash)
  const restWithoutTrash = await removalControl()
  await openRemoveByHandAndAwaitRequest()
  const askedForRestFiles = await removalControl()
  // Assert
  cases.push({
    name: 'what is left of a saved study without its archive is listed as an entry that cannot be opened: it is chosen without asking the host to open it, its note says that it can still be deleted where the window has a Trash and that it can only be removed by hand where it has none, no repair is offered, and the delete button or Remove by hand asks the host for that entry',
    actual: {
      restWithTrash,
      askedToDeleteRest,
      restWithoutTrash,
      askedForRestFiles,
    },
    passed:
      restWithTrash.chosen === restOfStudy.id &&
      restWithTrash.shownText.includes(
        ' · Archive missing; remaining files kept · rest0011',
      ) &&
      restWithTrash.histories === opensBeforeRest &&
      restWithTrash.note ===
        'This saved study cannot be opened. It can still be deleted.' &&
      restWithTrash.repairNote === null &&
      !restWithTrash.repairVisible &&
      restWithTrash.buttonVisible &&
      restWithTrash.ariaDisabled === null &&
      restWithTrash.reason === null &&
      askedToDeleteRest.deletes.length === restWithTrash.deletes.length + 1 &&
      askedToDeleteRest.deletes.at(-1)[0] === restOfStudy.id &&
      // Without a Trash the same entry stays chosen and offers the removal by hand in place of the delete button.
      restWithoutTrash.chosen === restOfStudy.id &&
      restWithoutTrash.note ===
        'This saved study cannot be opened. This window has no Trash, so it can only be removed by hand.' &&
      !restWithoutTrash.repairVisible &&
      !restWithoutTrash.buttonVisible &&
      restWithoutTrash.reason === null &&
      restWithoutTrash.removeByHand.open === false &&
      restWithoutTrash.removeByHand.summary === 'Remove by hand' &&
      askedForRestFiles.deletes.length ===
        askedToDeleteRest.deletes.length + 1 &&
      askedForRestFiles.deletes.at(-1)[0] === restOfStudy.id &&
      askedForRestFiles.removeByHand.note === "Listing this study's files…" &&
      askedForRestFiles.histories === opensBeforeRest,
  })

  // Retry storage is offered for what it can answer: not for a layout notice or a refused control alone.
  const retryVisible = () =>
    page.evaluate(
      () =>
        document.querySelector('[data-action="retry"]').getClientRects()
          .length > 0,
    )
  const layoutNotice =
      'Error: Existing editor groups were preserved because the editor did not retain the requested Codebook layout.',
    controlRefusal = 'Error: Close browser replay before opening a test replay.'
  await library([shownStudy], shownStudy.id, {
    errors: [layoutNotice],
    unretryableErrorCount: 1,
  })
  const retryBesideLayoutNotice = await retryVisible()
  await library([shownStudy], shownStudy.id, {
    errors: [controlRefusal],
    unretryableErrorCount: 1,
  })
  const retryBesideControlRefusal = await retryVisible()
  await library([shownStudy], shownStudy.id, {
    errors: [layoutNotice, 'Error: History not saved: disk is read-only'],
    unretryableErrorCount: 1,
  })
  const retryBesideStorageError = await retryVisible()
  cases.push({
    name: 'a layout notice or a refused control alone does not offer Retry storage; a storage error beside it does',
    actual: {
      retryBesideLayoutNotice,
      retryBesideControlRefusal,
      retryBesideStorageError,
    },
    passed:
      !retryBesideLayoutNotice &&
      !retryBesideControlRefusal &&
      retryBesideStorageError,
  })

  // A pane document that is loaded again numbers its open requests above every number of the document before it, so a late reply to an old request names no new one.
  await library([shownStudy, otherStudy], shownStudy.id)
  await page.selectOption('#studies', otherStudy.id)
  const lastRequestOfFirstDocument = await lastOpenRequest()
  await page.waitForTimeout(5)
  await page.evaluate(() => {
    window.sent = []
  })
  await page.setContent(options.html.context)
  await page.waitForFunction(() =>
    window.sent.some((message) => message.type === 'ready'),
  )
  await library([shownStudy, otherStudy], shownStudy.id)
  await page.selectOption('#studies', otherStudy.id)
  const firstRequestOfSecondDocument = await lastOpenRequest()
  cases.push({
    name: 'a pane document that is loaded again numbers its open requests above those of the document before it',
    actual: { lastRequestOfFirstDocument, firstRequestOfSecondDocument },
    passed:
      Number.isInteger(lastRequestOfFirstDocument) &&
      Number.isInteger(firstRequestOfSecondDocument) &&
      firstRequestOfSecondDocument > lastRequestOfFirstDocument,
  })
  // Arrange: a page of the Wiki reader at 720 px, where its right rail is a row (701 to 1000 px) and an outline entry that cannot break leaves the row short of room.
  await page.setViewportSize({ width: 720, height: 720 })
  await page.goto(options.url)
  await page.setContent(options.wikiShell)
  // Act: the open control's label is measured line by line, the outline by its width.
  const railRow = await page.evaluate(() => {
    const openLink = document.querySelector('.open-in-editor a')
    const label = document.createRange()
    label.selectNodeContents(openLink)
    return {
      railDisplay: getComputedStyle(document.querySelector('.right-rail'))
        .display,
      // A range answers one box per line of its text.
      openLabelLines: label.getClientRects().length,
      openControlWidth: Math.round(openLink.getBoundingClientRect().width),
      outlineWidth: Math.round(
        document.querySelector('.right-rail nav').getBoundingClientRect().width,
      ),
    }
  })
  await page
    .locator('.right-rail')
    .screenshot({ path: `${options.output}/wiki-rail-row.png` })
  // Assert
  cases.push({
    name: 'in the Wiki reader at 720 px the open control of the right rail keeps its label on one line, and the outline is no narrower than it',
    actual: railRow,
    passed:
      railRow.railDisplay === 'flex' &&
      railRow.openLabelLines === 1 &&
      railRow.outlineWidth >= railRow.openControlWidth,
  })
  // Arrange: the same page at 960 px with the sentence of a refused update in the panel, as the owned clone's native check W-3 showed it (about 300 characters in a 288 px panel).
  await page.setViewportSize({ width: 960, height: 720 })
  await page.goto(options.url)
  await page.setContent(options.wikiShell)
  // Act: the rail's content is measured against the rail's own box.
  const railStrip = await page.evaluate(() => {
    document.querySelector('[data-codebook-update-status]').innerHTML =
      '<strong>Update failed</strong> at 11:05 AM: An earlier chat or another editor window appears to be updating this Wiki (candidate wiki.stage-c34c9bc0-55bd-4a45-9bc0-eecfaa647e2b, written 11:04 AM GMT+9). Codebook waits for it until 11:19 AM GMT+9. If that chat was stopped, choose Update anyway in the editor’s notification. Nothing had been replaced by then.'
    const rail = document.querySelector('.right-rail')
    const railBox = rail.getBoundingClientRect()
    const groupBox = document
      .querySelector('[data-codebook-update-group]')
      .getBoundingClientRect()
    return {
      railDisplay: getComputedStyle(rail).display,
      railHeight: Math.round(railBox.height),
      railScrollHeight: rail.scrollHeight,
      groupBottomBelowRailBottom: Math.round(groupBox.bottom - railBox.bottom),
    }
  })
  await page
    .locator('.right-rail')
    .screenshot({ path: `${options.output}/wiki-rail-refusal-960.png` })
  // Assert
  cases.push({
    name: 'in the Wiki reader at 960 px the update panel shows the whole sentence of a refused update, with no scroll in the right rail',
    actual: railStrip,
    passed:
      railStrip.railDisplay === 'flex' &&
      railStrip.railScrollHeight <= railStrip.railHeight &&
      railStrip.groupBottomBelowRailBottom <= 0,
  })
  {
    // Cycle 0051: a test replay in the region-2 composition of the v9 image (DS-A to DS-G; AC2 to AC5, AC11, AC13, AC14). Each case loads a fresh document of its pane, so no earlier case's focus or scroll reaches it.
    /** Loads a fresh document of one pane kind at a viewport, with a recorder of what it sends, and waits for its ready message. */
    const freshPane = async (kind, viewport = { width: 420, height: 720 }) => {
      await page.setViewportSize(viewport)
      await page.goto(options.url)
      await page.evaluate(() => {
        window.sent = []
        window.acquireVsCodeApi = () => ({
          getState: () => undefined,
          setState() {},
          postMessage: (message) => window.sent.push(message),
        })
      })
      await page.setContent(options.html[kind])
      await page.waitForFunction(() =>
        window.sent.some((message) => message.type === 'ready'),
      )
    }
    // The region-2 cases' messages stand 200 steps after the first message and count on from there, as revisionAt(step) reads a distance.
    let regionTwoStep = 200
    const c51Hash = 'c'.repeat(64)
    /** One recorded stop of the readers query's test replay. */
    const c51Stop = (sequence, index, elapsedMs, line) => ({
      type: 'stop',
      sequence,
      index,
      elapsedMs,
      source: { path: 'src/lib/book.ts', hash: c51Hash, line, column: 3 },
      frame: { name: 'countReaders', line, column: 3 },
      facts: [],
      debuggerSnapshot: {
        frames: [
          {
            line,
            column: 3,
            source: { name: 'src/lib/book.ts', hash: c51Hash, line },
          },
        ],
        variables: [],
      },
    })
    const c51Entries = [
      {
        type: 'output',
        sequence: 1,
        elapsedMs: 100,
        channel: 'stdout',
        text: 'RUN src/lib/book.test.ts\n',
      },
      c51Stop(2, 0, 300, 12),
      {
        type: 'output',
        sequence: 3,
        elapsedMs: 450,
        channel: 'stdout',
        text: 'readers rows: 12\n',
      },
      c51Stop(4, 1, 600, 18),
      {
        type: 'result',
        sequence: 5,
        elapsedMs: 900,
        exitCode: 0,
        signal: null,
        outputTail: '',
      },
    ]
    const c51Content = {
      question: 'Which months does the readers query return?',
      title: 'How the readers query reads its rows',
      summary:
        'The test calls countReaders, which reads the rows and returns them in month order.',
      participants: [
        { id: 'test', label: 'Readers test' },
        { id: 'query', label: 'countReaders' },
        { id: 'db', label: 'Database' },
      ],
      steps: [
        {
          id: 'call',
          from: 'test',
          to: 'query',
          label: 'Call countReaders',
          explanation: 'The test calls the query.',
          evidence: 'observed',
          reference: { type: 'stop', sequence: 2, sourceHash: c51Hash },
        },
        {
          id: 'rows',
          from: 'query',
          to: 'db',
          label: 'Read the rows',
          explanation: 'The query reads twelve rows.',
          evidence: 'observed',
          reference: { type: 'stop', sequence: 4, sourceHash: c51Hash },
        },
        {
          id: 'verdict',
          from: 'query',
          to: 'test',
          label: 'Return the rows',
          explanation: 'The rows come back and the test passes.',
          evidence: 'observed',
          reference: { type: 'result', sequence: 5 },
        },
      ],
    }
    const c51Positions = [
      { stepId: 'call', elapsedMs: 300, sequence: 2 },
      { stepId: 'rows', elapsedMs: 600, sequence: 4 },
      { stepId: 'verdict', elapsedMs: 900, sequence: 5 },
    ]
    const notRecordedLine = 'Source and debugger not recorded at this moment.'
    // What the host says at each moment (projectNodeTestSection), by sequence.
    const c51Moments = {
      1: {
        position: 'Output · 0.10 s',
        notRecorded: notRecordedLine,
        previousStop: false,
        nextStop: true,
      },
      2: {
        position: 'Stop 1 of 2 · 0.30 s',
        explanation: 'The test calls the query.',
        selectedStepId: 'call',
        previousStop: false,
        nextStop: true,
      },
      3: {
        position: 'Output · 0.45 s',
        notRecorded: notRecordedLine,
        previousStop: true,
        nextStop: true,
      },
      4: {
        position: 'Stop 2 of 2 · 0.60 s',
        explanation: 'The query reads twelve rows.',
        selectedStepId: 'rows',
        previousStop: true,
        nextStop: false,
      },
      5: {
        position: 'Result · Test passed · exit code 0 · 0.90 s',
        explanation: 'The rows come back and the test passes.',
        notRecorded: notRecordedLine,
        selectedStepId: 'verdict',
        previousStop: true,
        nextStop: false,
      },
    }
    /**
     * Builds the Study message of the readers query's test replay at one moment, as the host sends it in the summary composition: the family named, the whole-history first and last events, the transport in this pane unless `extra` says the bottom panel holds it.
     */
    const regionTwoAt = (sequence, extra = {}) => {
      const entry = c51Entries.find(
        (candidate) => candidate.sequence === sequence,
      )
      return {
        ...options.message,
        revision: revisionAt(regionTwoStep++),
        replayFamily: 'test',
        playbackPanelVisible: false,
        nodeHistoryEventCount: c51Entries.length,
        nodeHistory: {
          header: { studyId: 'readers-study' },
          status: 'complete',
          entries: c51Entries,
        },
        nodeHistoryCatalog: [
          {
            studyId: 'readers-study',
            testFile: 'src/lib/book.test.ts',
            testTitles: ['readers', 'returns twelve months'],
          },
        ],
        nodeHistoryLearningSummary: {
          content: c51Content,
          positions: c51Positions,
        },
        nodeHistoryPosition:
          entry.type === 'stop'
            ? {
                sequence,
                eventIndex: sequence - 1,
                sourceAvailable: true,
                sourcePath: 'src/lib/book.ts',
                debuggerAvailable: true,
              }
            : { sequence, eventIndex: sequence - 1 },
        nodeHistorySection: {
          status:
            'Test passed · exit code 0 · capture complete · 2 of 2 stops explained',
          pointer: 'Output up to this moment is in the Application pane.',
          applicationClosed: false,
          sameMomentStepIds: [],
          stepActions: {
            call: 'Inspect stop 1 · 0.30 s',
            rows: 'Inspect stop 2 · 0.60 s',
            verdict: 'Inspect result · 0.90 s',
          },
          events: 'Events (5)',
          verdict: 'Test passed · exit code 0',
          timeline: {
            startMs: 100,
            endMs: 900,
            gaps: [{ startMs: 100, endMs: 900 }],
            recordedPoints: [300, 600],
          },
          ...c51Moments[sequence],
        },
        nodeHistoryPlayback: {
          mode: 'paused',
          sequence,
          positionMs: entry.elapsedMs,
          startMs: 100,
          endMs: 900,
          loading: false,
          firstSequence: 1,
          lastSequence: 5,
        },
        ...extra,
      }
    }
    /** A browser replay's Study message in the summary composition, paused at 5 s of a 20 s recording. */
    const browserReplayAt = (extra = {}) => ({
      ...options.message,
      revision: revisionAt(regionTwoStep++),
      contentTab: 'recording',
      replayFamily: 'browser',
      playbackPanelVisible: false,
      recording: {
        revision: revisionAt(regionTwoStep++),
        mode: 'paused',
        readiness: 'ready',
        cleared: false,
        presentedMs: 5000,
        range: { startMs: 0, endMs: 20000, endKnown: true },
        recordingStatus: 'finalized',
      },
      ...extra,
    })
    /** Reads the node-history messages the pane sent since the recorder was last cleared, in the fields a request carries. */
    const nodeRequests = () =>
      page.evaluate(() =>
        window.sent
          .filter((message) => message.type.startsWith('node-history'))
          .map(({ type, direction, unit, action, sequence, positionMs }) => ({
            type,
            ...(direction === undefined ? {} : { direction }),
            ...(unit === undefined ? {} : { unit }),
            ...(action === undefined ? {} : { action }),
            ...(sequence === undefined ? {} : { sequence }),
            ...(positionMs === undefined ? {} : { positionMs }),
          })),
      )
    const clearSent = () =>
      page.evaluate(() => {
        window.sent = []
      })
    /** Reads which of the summary's parts are shown, in the order the page holds them (DS-B). */
    const summaryOrder = () =>
      page.evaluate(() => {
        const ids = [
          'title',
          'node-learning-run',
          'node-history-status',
          'node-history-capture-reason',
          'node-learning-question',
          'node-learning-summary',
          'node-learning-sequence',
          'node-learning-steps-details',
          'node-history-step-heading',
          'node-history-position',
          'node-history-explanation',
          'node-history-not-recorded',
          'node-history-unverified',
          'node-history-pointer',
          'node-history-understood',
          'node-history-events-details',
        ]
        return ids
          .map((id) => document.getElementById(id))
          .filter((element) => element.checkVisibility())
          .sort((a, b) =>
            a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
              ? -1
              : 1,
          )
          .map((element) => element.id)
      })
    /** Reads the drawing's marked step: each marked node by tag and step, and how the marked label is drawn. */
    const drawingMark = () =>
      page.evaluate(() => {
        const marked = Array.from(
          document.querySelectorAll(
            '#node-learning-sequence [aria-current="step"]',
          ),
        )
        const label = marked.find((node) => node.tagName === 'text')
        return {
          marked: marked.map((node) => `${node.tagName}:${node.dataset.step}`),
          classed: marked.every((node) =>
            node.classList.contains('current-step'),
          ),
          weight: label ? getComputedStyle(label).fontWeight : '',
          underline: label
            ? getComputedStyle(label).textDecorationLine.includes('underline')
            : false,
          heading: document.getElementById('node-history-step-heading').hidden
            ? ''
            : document.getElementById('node-history-step-heading').textContent,
        }
      })

    const longText = (start) =>
      `${start} ${'month rows are read in order and checked against the expected list. '.repeat(120)}`.slice(
        0,
        8192,
      )
    const longRegionTwo = (sequence, extra = {}) =>
      regionTwoAt(sequence, {
        nodeHistoryLearningSummary: {
          content: {
            ...c51Content,
            question:
              'Which months does the readers query return, in which order, and what does the test compare them with before it passes?',
            summary: longText('The test calls countReaders.'),
            participants: [
              ...c51Content.participants,
              { id: 'cache', label: 'Readers cache' },
              { id: 'clock', label: 'Clock' },
              { id: 'log', label: 'Logger' },
            ],
          },
          positions: c51Positions,
        },
        nodeHistorySection: {
          ...regionTwoAt(sequence).nodeHistorySection,
          status:
            'Test passed · exit code 0 · capture partial · 2 of 2 stops explained',
          captureReason: longText('Capture interrupted:'),
        },
        ...extra,
      })
    const clampReading = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-show-more]')).map(
          (control) => {
            const target = document.getElementById(control.dataset.showMore)
            return {
              id: target.id,
              controlShown: !control.hidden,
              expanded: control.getAttribute('aria-expanded'),
              label: control.textContent,
              clamped: target.classList.contains('clamp'),
              cut: target.scrollHeight > target.clientHeight + 1,
            }
          },
        ),
      )
    /** Reads the shown controls of the transport's playback row, in order, by id or name. */
    const playbackRow = () =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            '#recording-transport .playback-row button, #recording-transport .playback-row input',
          ),
        )
          .filter((control) => control.checkVisibility())
          .map(
            (control) =>
              control.id ||
              control.getAttribute('aria-label') ||
              control.textContent,
          ),
      )
    const transportControls = () =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            '#recording-transport button, #recording-transport input, #recording-transport summary',
          ),
        )
          .filter((control) => control.checkVisibility())
          .map(
            (control) =>
              `${control.id || control.getAttribute('aria-label') || control.textContent.trim()}`,
          ),
      )
    /** Reads the browser seeks the pane sent since the recorder was cleared. */
    const playbackSeeks = () =>
      page.evaluate(() =>
        window.sent
          .filter(
            (message) =>
              message.type === 'playback' && message.action === 'seek',
          )
          .map((message) => message.positionMs),
      )
    const hostileLabel = 'Read <b>"rows"</b></text><text y="0">injected'
    /** Runs one case group of this block, and records a group that throws (a control or line it reads is missing, as on a build without the change) as one failed case, so every group gives its own result. */
    const regionTwoCase = async (group, body) => {
      try {
        await body()
      } catch (error) {
        cases.push({
          name: `a Cycle 0051 case group threw: ${group}`,
          actual: String(error).slice(0, 400),
          passed: false,
        })
      }
    }
    // Value: protects=a test replay's Learning summary in region 2's order (DS-B): title and question, summary, diagram, the moment block with its step heading, the titles of all steps, the status, the understanding check and the event list, for a stop, an output and the result; fails_when=a part is missing, out of order, or the step heading names the step of another moment; why_new=Cycle 0051 AC2: the parts stood in the Study pane's section in another order; seam=none; no_claim=the host's wording of each line (projectNodeTestSection's tests)
    await regionTwoCase(
      "a test replay's Learning summary in region 2's order (DS-B): title and question, summary, diagram, the selected step",
      async () => {
        await freshPane('context')
        for (const [sequence, kind, expected, heading] of [
          [
            2,
            'a stop',
            [
              'title',
              'node-learning-run',
              'node-learning-question',
              'node-learning-summary',
              'node-learning-sequence',
              'node-history-step-heading',
              'node-history-position',
              'node-history-explanation',
              'node-learning-steps-details',
              'node-history-status',
              'node-history-pointer',
              'node-history-understood',
              'node-history-events-details',
            ],
            'Step 1 · Call countReaders',
          ],
          [
            3,
            'an output',
            [
              'title',
              'node-learning-run',
              'node-learning-question',
              'node-learning-summary',
              'node-learning-sequence',
              'node-history-position',
              'node-history-not-recorded',
              'node-learning-steps-details',
              'node-history-status',
              'node-history-pointer',
              'node-history-understood',
              'node-history-events-details',
            ],
            '',
          ],
          [
            5,
            'the result',
            [
              'title',
              'node-learning-run',
              'node-learning-question',
              'node-learning-summary',
              'node-learning-sequence',
              'node-history-step-heading',
              'node-history-position',
              'node-history-explanation',
              'node-history-not-recorded',
              'node-learning-steps-details',
              'node-history-status',
              'node-history-pointer',
              'node-history-understood',
              'node-history-events-details',
            ],
            'Step 3 · Return the rows',
          ],
        ]) {
          // Arrange & Act
          await publish(regionTwoAt(sequence))
          const order = await summaryOrder()
          const reading = await drawingMark()
          // Assert
          cases.push({
            name: `a test replay’s Learning summary at ${kind} shows region 2’s parts in its order, with the step heading of that moment only`,
            actual: { order, heading: reading.heading },
            passed:
              JSON.stringify(order) === JSON.stringify(expected) &&
              reading.heading === heading,
          })
        }
      },
    )
    /** The checks of the steps of the readers query, none of them marked. */
    const c51Checks = (studyId) => ({
      studyId,
      status: 'ready',
      steps: c51Content.steps.map(({ id }) => ({
        stepId: id,
        stepHash: 'a'.repeat(64),
        understood: false,
        reviewNeeded: false,
        saving: false,
      })),
      understoodCount: 0,
      selectableCount: 3,
    })
    /** A browser recording of the readers query, presented at the stop of a step; its last step cites nothing, as a step read from the source does. */
    const readersRecordingAt = (stepId, extra = {}, content = c51Content) => {
      const { recording, ...others } = extra
      const message = browserReplayAt({
        stepUnderstanding: c51Checks('readers-recording'),
        ...others,
      })
      const cited = content.steps.filter(({ id }) => id !== 'verdict')
      message.model = {
        ...message.model,
        ...extra.model,
        observation: {
          ...options.message.model.observation,
          snapshotUri: `codebook://${stepId}`,
        },
      }
      message.moments = [
        {
          id: message.model.observation.id,
          itemId: 'repository/readers',
          title: 'Readers query',
          at: '2026-12-27T00:00:00.000Z',
          elapsedMs: 5000,
          sourcePath: 'src/lib/book.ts',
        },
      ]
      message.recording = {
        ...message.recording,
        studyId: 'readers-recording',
        presentedMs: stepId === 'rows' ? 5000 : 3000,
        // The host names the step of the shown moment; a moment without a recorded step has none.
        ...(cited.some(({ id }) => id === stepId)
          ? { shownStepId: stepId }
          : {}),
        learningSummary: {
          content: {
            ...content,
            steps: content.steps.map(({ reference: _, ...step }) => ({
              ...step,
              ...(step.id === 'verdict'
                ? { evidence: 'source-derived' }
                : {
                    reference: {
                      snapshotUri: `codebook://${step.id}`,
                      sourceHash: c51Hash,
                    },
                  }),
            })),
          },
          positions: cited.map(({ id }) => ({
            stepId: id,
            elapsedMs: id === 'rows' ? 5000 : 3000,
          })),
        },
        ...recording,
      }
      return message
    }
    /** Names the shown ones of these elements from the top of the page down, as the learner meets them; the page's own order has to be the same, because the keyboard and a screen reader follow that one. */
    const shownFromTop = (ids) =>
      page.evaluate((ids) => {
        const shown = ids
          .map((id) => document.getElementById(id))
          .filter(
            (element) =>
              element?.checkVisibility() &&
              (element.textContent !== '' || element.tagName === 'INPUT'),
          )
        const topOf = (element) => element.getBoundingClientRect().top
        const inPage = shown.toSorted((a, b) =>
          a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
            ? -1
            : 1,
        )
        return {
          order: inPage.map(({ id }) => id),
          isSeenInThatOrder: inPage.every(
            (element, index) =>
              index === 0 || topOf(inPage[index - 1]) <= topOf(element),
          ),
        }
      }, ids)
    // protects=the learner who opens a saved replay to get an answer: title and question, the questions that ask first, the answer, the figures, the diagram, the selected step with its link and check, then the titles of all steps, and last what is not about this replay (region 2 of the approved image). Seen natively before: a paragraph of 400 characters, a cut diagram and eight open steps stood above the figure that answers.
    await regionTwoCase(
      'the parts of a replay’s summary stand in reading order in both families',
      async () => {
        await freshPane('context', { width: 320, height: 885 })
        for (const [family, prefix, message, step, check] of [
          [
            'browser',
            'learning',
            readersRecordingAt('rows', { replayFigures: options.asking[4] }),
            [
              'learning-step-heading',
              'learning-step-evidence',
              'learning-step-explanation',
              'learning-step-link',
            ],
            'learning-step',
          ],
          [
            'test',
            'node-learning',
            regionTwoAt(4, {
              replayFigures: options.asking[4],
              stepUnderstanding: c51Checks('readers-study'),
            }),
            [
              'node-history-step-heading',
              'node-history-step-evidence',
              'node-history-explanation',
              'node-step-link',
            ],
            'node-step',
          ],
        ]) {
          const expected = [
            'title',
            // Both are headed by what they explain; a test's summary names the test below.
            ...(family === 'test' ? ['node-learning-run'] : []),
            `${prefix}-question`,
            `${prefix}-bets`,
            `${prefix}-summary`,
            `${prefix}-figures`,
            `${prefix}-sequence`,
            ...step,
            `${check}-understood`,
            `${check}-progress`,
            `${prefix}-steps`,
            'replay-more',
          ]
          // Act
          await publish(message)
          const actual = await shownFromTop(expected.toReversed())
          // Assert
          cases.push({
            name: `a ${family} replay’s summary answers first: question, questions that ask, answer, figures, diagram, the selected step, the titles of all steps, and the rest of the page last`,
            actual,
            passed:
              JSON.stringify(actual) ===
              JSON.stringify({ order: expected, isSeenInThatOrder: true }),
          })
        }
      },
    )
    // protects=the learner who looks for one step among many: each stands as one title with its number and evidence word, the shown one is marked, and a press moves the replay as the step's link did; a step without a recorded moment, which no press can select, still gives its text; fails_when=the texts of all steps stand open again, a title sends another message, or the text of an uncited step is out of reach.
    await regionTwoCase(
      'all steps are titles that select, in both families',
      async () => {
        await freshPane('context', { width: 320, height: 885 })
        for (const [family, list, message, sent, ends] of [
          [
            'browser',
            'learning-steps',
            readersRecordingAt('rows'),
            {
              type: 'playback',
              action: 'seek',
              positionMs: 3000,
              stepId: 'call',
            },
            'false,true,',
          ],
          [
            'test',
            'node-learning-steps',
            regionTwoAt(4),
            { type: 'node-history-event', sequence: 2, stepId: 'call' },
            'false,true,false',
          ],
        ]) {
          // Act
          await publish(message)
          const titles = page.locator(`#${list} .step-title`)
          const reading = {
            shown: (await page.locator(`#${list}`).innerText())
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean),
            current: await titles.evaluateAll((controls) =>
              controls
                .map((control) => control.getAttribute('aria-current') ?? '')
                .join(),
            ),
          }
          await clearSent()
          await titles.first().press('Enter')
          const requests = await page.evaluate(() =>
            window.sent.map(
              ({ type, action, positionMs, sequence, stepId }) => ({
                type,
                action,
                positionMs,
                sequence,
                stepId,
              }),
            ),
          )
          // Assert
          cases.push({
            name: `the steps of a ${family} replay stand as titles alone, with number, label and evidence word, the shown one marked, and a press moves the replay to that step`,
            actual: { reading, requests },
            passed:
              reading.shown.join(' | ') ===
                `1. Call countReaders observed | 2. Read the rows observed | 3. Return the rows ${family === 'browser' ? 'source-derived' : 'observed'}` &&
              reading.current === ends &&
              JSON.stringify(requests) === JSON.stringify([sent]),
          })
        }
        // Act: the browser recording's last step cites nothing.
        await publish(readersRecordingAt('rows'))
        await clearSent()
        const uncited = page.locator('#learning-steps summary.step-title')
        await uncited.press('Enter')
        const opened = {
          text: await page.locator('#learning-steps details').innerText(),
          sent: await page.evaluate(() => window.sent.length),
          selected: await page.locator('#learning-step-heading').textContent(),
        }
        // Assert
        cases.push({
          name: 'the title of a step without a recorded moment opens its text in place and moves nothing',
          actual: opened,
          passed:
            opened.text.includes('The rows come back and the test passes.') &&
            opened.text.includes(
              'No recorded evidence is linked to this step.',
            ) &&
            opened.sent === 0 &&
            opened.selected === 'Step 2 · Read the rows',
        })
      },
    )
    // protects=the learner whose summary was half controls: during a replay what is not about it stands behind one closed line at the end, while an error, a layout that needs an action, a changed source, a save, a removal and a run that waits are told in the open, and the Study reader has every part back in its place; fails_when=a control stands between the parts of the explanation, a warning is inside the closed disclosure, or a part stays behind it after the replay.
    await regionTwoCase(
      'what is not about the open replay stands behind More, and no warning does',
      async () => {
        await freshPane('context', { width: 320, height: 885 })
        const readerParts = () =>
          page.evaluate(() =>
            Array.from(
              document.querySelectorAll(
                '#study-content :is(section,details,button,p,div)[id]',
              ),
            )
              .filter(({ id }) => id !== 'replay-more')
              .map(({ id }) => id)
              .join(),
          )
        const reader = {
          ...options.message,
          repositoryArticleAvailable: true,
          presentation: openPresentation({}),
        }
        await publish(reader)
        const partsBefore = await readerParts()
        const told = {
          errors: ['History not saved: disk is read-only'],
          presentation: openPresentation({ layoutConfirmed: false }),
          removedReplayFolders: ['/removed/one'],
          repositoryArticleAvailable: true,
          repositoryReturnAvailable: false,
          studyRemoval: {
            status: 'failed',
            studyId: 'another',
            text: 'The Trash refused the study.',
          },
          liveState: 'paused',
          liveTitle: 'scripts/count',
        }
        const others = [
          'open-article',
          'reader-options',
          'content-tabs',
          'article-source',
          'source-flow',
          'observed-moments',
          'saved-studies',
          'workspace-panes',
        ]
        for (const [family, message, notices] of [
          [
            'browser',
            readersRecordingAt('rows', {
              ...told,
              model: { ...options.message.model, sourceChanged: true },
              study: {
                terminal: true,
                studyOutcome: 'partial',
                historyOutcome: 'saved',
                finalOutcome: 'demonstrated',
                recordingSave: { status: 'partial', reason: 'One frame.' },
              },
            }),
            [
              'presentation-status',
              'runtime',
              'errors',
              'recording-save-state',
              'evidence-summary',
              'source-drift',
              'removed-replays',
              'delete-study-status',
            ],
          ],
          [
            'test',
            regionTwoAt(4, told),
            [
              'presentation-status',
              'runtime',
              'errors',
              'removed-replays',
              'delete-study-status',
            ],
          ],
        ]) {
          // Act
          await publish(message)
          const closed = await shownFromTop([...others, ...notices])
          const more = await page.evaluate((others) => {
            const disclosure = document.getElementById('replay-more')
            return {
              name: disclosure.querySelector(':scope > summary').textContent,
              isOpen: disclosure.open,
              isLast:
                disclosure.nextElementSibling.id === 'recording-transport',
              outside: others.filter(
                (id) => !disclosure.contains(document.getElementById(id)),
              ),
            }
          }, others)
          await page.locator('#replay-more > summary').press('Enter')
          const opened = await page
            .getByRole('button', { name: 'Focus application' })
            .isVisible()
          await page.locator('#replay-more > summary').press('Enter')
          // Assert
          cases.push({
            name: `a ${family} replay’s summary holds what is not about the replay behind one closed More, and tells errors, the layout, a save, a removal and a waiting run in the open`,
            actual: { closed, more, opened },
            passed:
              JSON.stringify({ closed, more, opened }) ===
              JSON.stringify({
                closed: { order: notices, isSeenInThatOrder: true },
                more: {
                  name: 'More',
                  isOpen: false,
                  isLast: true,
                  outside: [],
                },
                opened: true,
              }),
          })
        }
        // Act
        await publish(reader)
        const partsAfter = await readerParts()
        const isMoreLeft = await page.locator('#replay-more').isVisible()
        // Assert
        cases.push({
          name: 'after a replay the Study reader has every part back at its own place and no More',
          actual: { partsBefore, partsAfter, isMoreLeft },
          passed: partsAfter === partsBefore && !isMoreLeft,
        })
      },
    )
    // protects=the learner with a narrow side bar: the whole diagram of up to four participants stands in the pane, its letters stay readable, and a wider or narrower pane lays it out again under the same mark and the same keyboard; fails_when=the second participant is cut or the pane scrolls sideways (seen natively at 230 px), a text is smaller than 11 px or leaves the drawing, or the new layout loses the marked step or the focus.
    await regionTwoCase(
      'the diagram of two to four participants fits a pane from 230 px on',
      async () => {
        const named = [
          { id: 'test', label: 'src/lib/book.test.ts' },
          { id: 'query', label: 'findJournalsOnShelves' },
          { id: 'db', label: 'PostgreSQL' },
          { id: 'cache', label: '再検証キャッシュ' },
        ]
        const misfits = []
        for (const [family, place, messageOf] of [
          [
            'browser',
            '#learning-sequence',
            (content) => readersRecordingAt('rows', {}, content),
          ],
          [
            'test',
            '#node-learning-sequence',
            (content) =>
              regionTwoAt(4, {
                nodeHistoryLearningSummary: {
                  content,
                  positions: c51Positions,
                },
              }),
          ],
        ])
          for (const count of [2, 3, 4]) {
            await freshPane('context', { width: 480, height: 885 })
            const participants = named.slice(0, count),
              known = new Set(participants.map(({ id }) => id))
            await publish(
              messageOf({
                ...c51Content,
                participants,
                steps: c51Content.steps.map((step) => ({
                  ...step,
                  to: known.has(step.to) ? step.to : step.from,
                })),
              }),
            )
            const region = page.locator(`${place} .sequence-diagram`)
            // The region has the keyboard, as while the learner scrolls a tall drawing.
            await region.evaluate((element) => {
              element.tabIndex = 0
              element.focus()
            })
            for (const width of [480, 320, 230]) {
              await page.setViewportSize({ width, height: 885 })
              await page.evaluate(
                () =>
                  new Promise((resolve) =>
                    requestAnimationFrame(() =>
                      requestAnimationFrame(() =>
                        requestAnimationFrame(resolve),
                      ),
                    ),
                  ),
              )
              const reading = await region.evaluate((element) => {
                const drawing = element.querySelector('svg'),
                  drawnWidth = Number(drawing.getAttribute('width')),
                  texts = Array.from(drawing.querySelectorAll('text'))
                return {
                  sidewaysPx: element.scrollWidth - element.clientWidth,
                  // A drawing that keeps an earlier, narrower layout leaves room unused.
                  unusedPx: Math.floor((element.clientWidth - drawnWidth) / 5),
                  outside: texts
                    .filter((text) => {
                      const { x, width } = text.getBBox()
                      return x < -0.5 || x + width > drawnWidth + 0.5
                    })
                    .map((text) => text.textContent),
                  smallestPx: Math.min(
                    ...texts.map((text) =>
                      Number.parseFloat(getComputedStyle(text).fontSize),
                    ),
                  ),
                  marked: Array.from(
                    drawing.querySelectorAll('[aria-current=step]'),
                  )
                    .map((node) => node.dataset.step)
                    .join(),
                  hasFocus: document.activeElement === element,
                }
              })
              if (
                JSON.stringify({
                  ...reading,
                  smallestPx: reading.smallestPx >= 11,
                }) !==
                JSON.stringify({
                  sidewaysPx: 0,
                  unusedPx: 0,
                  outside: [],
                  smallestPx: true,
                  marked: 'rows,rows',
                  hasFocus: true,
                })
              )
                misfits.push({ family, count, width, ...reading })
              await region.screenshot({
                path: `${options.output}/sequence-${family}-${count}-${width}.png`,
              })
            }
          }
        cases.push({
          name: 'a diagram of two, three or four participants fits a summary of 480, 320 and 230 px without a sideways scroll, and a new width keeps its marked step and the keyboard',
          actual: misfits,
          passed: misfits.length === 0,
        })
      },
    )
    // protects=the learner of a path through many services, who scrolls down and still sees whose lifeline an arrow leaves; fails_when=the names scroll away with the first steps, a step is drawn over them, or the last of nine participants cannot be reached.
    await regionTwoCase(
      'the names of nine participants stay above a long diagram',
      async () => {
        await freshPane('context', { width: 320, height: 885 })
        const participants = Array.from({ length: 9 }, (_nothing, index) => ({
          id: `service${index}`,
          label: `Service ${index + 1}`,
        }))
        const [first] = c51Content.steps
        await publish(
          readersRecordingAt(
            'rows',
            {},
            {
              ...c51Content,
              participants,
              steps: Array.from({ length: 40 }, (_nothing, index) => ({
                ...first,
                id: `step${index}`,
                from: `service${index % 9}`,
                to: `service${(index + 1) % 9}`,
              })),
            },
          ),
        )
        const region = page.locator('#learning-sequence .sequence-diagram')
        await region.scrollIntoViewIfNeeded()
        const reading = await region.evaluate(async (element) => {
          element.scrollTo(element.scrollWidth, element.scrollHeight)
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          )
          const view = element.getBoundingClientRect()
          const names = Array.from(
            element.querySelectorAll('.sequence-names text'),
          )
          const boxes = names.map((name) => name.getBoundingClientRect())
          const last = boxes.at(-1)
          return {
            names: names.length,
            scrolls:
              element.scrollTop > 0 &&
              element.scrollWidth > element.clientWidth,
            areInView: boxes.every(
              ({ top, bottom }) => top >= view.top && bottom <= view.top + 40,
            ),
            isLastReached: last.right <= view.left + element.clientWidth + 1,
            // What a learner sees at the name: the name or its ground, no step.
            onTop:
              document
                .elementFromPoint(last.left + 2, last.top + 4)
                ?.closest('.sequence-names') !== null,
          }
        })
        await region.screenshot({
          path: `${options.output}/sequence-nine-participants.png`,
        })
        cases.push({
          name: 'a diagram of nine participants and forty steps keeps their names above the steps while it is scrolled, and its last participant can be reached',
          actual: reading,
          passed:
            reading.names === 9 &&
            reading.scrolls &&
            reading.areInView &&
            reading.isLastReached &&
            reading.onTop,
        })
      },
    )
    // protects=the learner who reads why something works before they know that it did not: a failed run and a recording that is not whole are told above the explanation and seen without a scroll, in both families, and a run that ended well stays below the steps; fails_when=the line stands under all steps in each state (found by review: at 1041 of 1429 px), or a passed run takes the first place again.
    await regionTwoCase(
      'a failed run and an incomplete recording are told first',
      async () => {
        await freshPane('context', { width: 298, height: 885 })
        /** Says where a line stands: before the question and in the pane without a scroll, or below the steps. */
        const placeOf = (line, question, steps) =>
          page.evaluate(
            ([line, question, steps]) => {
              const boxOf = (id) =>
                document.getElementById(id).getBoundingClientRect()
              if (!document.getElementById(line).checkVisibility())
                return 'gone'
              if (boxOf(line).top >= boxOf(steps).bottom)
                return 'below the steps'
              return boxOf(line).bottom <= boxOf(question).top &&
                boxOf(line).bottom <= innerHeight
                ? 'first'
                : 'between'
            },
            [line, question, steps],
          )
        const studyThat = (studyOutcome, recordingSave) => ({
          study: {
            terminal: true,
            studyOutcome,
            historyOutcome: 'saved',
            finalOutcome: 'demonstrated',
            recordingSave,
          },
        })
        const whole = { status: 'finalized', contextStatus: 'saved' }
        const seen = {}
        for (const [state, message, line] of [
          [
            'browser: evidence missing',
            readersRecordingAt('rows', studyThat('not-demonstrated', whole)),
            'evidence-summary',
          ],
          [
            'browser: recording incomplete',
            readersRecordingAt(
              'rows',
              studyThat('demonstrated', { status: 'partial', reason: 'EIO.' }),
            ),
            'recording-save-state',
          ],
          [
            'browser: demonstrated and saved',
            readersRecordingAt('rows', studyThat('demonstrated', whole)),
            'evidence-summary',
          ],
        ]) {
          await publish(message)
          seen[state] = await placeOf(
            line,
            'learning-question',
            'learning-steps',
          )
        }
        for (const [state, status, isStatusFirst] of [
          [
            'test: failed',
            'Test failed · exit code 1 · capture complete',
            true,
          ],
          [
            'test: interrupted without a reason',
            'Test passed · exit code 0 · capture interrupted',
            true,
          ],
          ['test: passed', 'Test passed · exit code 0 · capture complete'],
        ]) {
          await publish(
            regionTwoAt(4, {
              nodeHistorySection: {
                ...regionTwoAt(4).nodeHistorySection,
                status,
                ...(isStatusFirst ? { isStatusFirst } : {}),
              },
            }),
          )
          seen[state] = await placeOf(
            'node-history-status',
            'node-learning-question',
            'node-learning-steps',
          )
        }
        // Assert
        cases.push({
          name: 'a failed run and a recording that is not whole are told before the explanation of either replay family, in view, and a run that ended well below the steps',
          actual: seen,
          passed:
            JSON.stringify(seen) ===
            JSON.stringify({
              'browser: evidence missing': 'first',
              'browser: recording incomplete': 'first',
              'browser: demonstrated and saved': 'below the steps',
              'test: failed': 'first',
              'test: interrupted without a reason': 'first',
              'test: passed': 'below the steps',
            }),
        })
      },
    )
    // protects=the learner who presses Delete saved study… behind More and has to learn what became of it: the outcome stands under the button while More is open and in front of More while it is closed; fails_when=the outcome stands above the line More, out of the pane, while the learner looks at the button (found by review: 907 px above it).
    await regionTwoCase(
      'the outcome of a deletion stands where the learner looks',
      async () => {
        await freshPane('context', { width: 320, height: 800 })
        const outcomeOf = () =>
          page.evaluate(() => {
            const topOf = (id) =>
              document.getElementById(id).getBoundingClientRect().top
            const { top, bottom } = document
              .getElementById('delete-study-status')
              .getBoundingClientRect()
            return {
              isInView: bottom > top && top >= 0 && bottom <= innerHeight,
              isUnderButton: top >= topOf('delete-study'),
              isBeforeMore: bottom <= topOf('replay-more'),
            }
          })
        const failed = {
          studyRemoval: {
            status: 'failed',
            studyId: 'another',
            text: 'The Trash refused the study.',
          },
        }
        const seen = {}
        for (const [family, messageOf] of [
          ['browser', (extra) => readersRecordingAt('rows', extra)],
          ['test', (extra) => regionTwoAt(4, extra)],
        ]) {
          await publish(messageOf({ studies: [savedOne] }))
          await toggleByKeyboard('replay-more')
          await page.locator('#delete-study').evaluate((control) => {
            control.scrollIntoView({ block: 'center', behavior: 'instant' })
          })
          // Act: the host answers the press.
          await publish(messageOf({ studies: [savedOne], ...failed }))
          const whileOpen = await outcomeOf()
          await toggleByKeyboard('replay-more')
          const { isBeforeMore } = await outcomeOf()
          seen[family] = { ...whileOpen, isBeforeClosedMore: isBeforeMore }
          await publish(messageOf({ studies: [savedOne] }))
        }
        // Assert
        const expected = {
          isInView: true,
          isUnderButton: true,
          isBeforeMore: false,
          isBeforeClosedMore: true,
        }
        cases.push({
          name: 'the outcome of a deletion stands under its button while More is open and in front of More once it is closed, in both replay families',
          actual: seen,
          passed:
            JSON.stringify(seen) ===
            JSON.stringify({ browser: expected, test: expected }),
        })
      },
    )
    // protects=the learner who came from the Wiki by View recording and wants to go back: Return to Wiki is the first control of the page; fails_when=it stands at the end of the summary (found by review: at 1226 of 1335 px).
    await regionTwoCase(
      'Return to Wiki stays on top of a replay’s summary',
      async () => {
        await freshPane('context', { width: 320, height: 800 })
        const seen = {}
        for (const [family, message, question] of [
          [
            'browser',
            readersRecordingAt('rows', { repositoryReturnAvailable: true }),
            'learning-question',
          ],
          [
            'test',
            regionTwoAt(4, { repositoryReturnAvailable: true }),
            'node-learning-question',
          ],
        ]) {
          await publish(message)
          seen[family] = await page.evaluate((question) => {
            const { top, bottom } = document
              .getElementById('return-wiki')
              .getBoundingClientRect()
            return (
              bottom > top &&
              bottom <=
                document.getElementById(question).getBoundingClientRect().top
            )
          }, question)
        }
        cases.push({
          name: 'Return to Wiki stands above the explanation of either replay family',
          actual: seen,
          passed: seen.browser && seen.test,
        })
      },
    )
    // protects=the learner of a step that shares its stop with the one before it: Play shows the first of them only, and the title of the other says that it belongs to this moment, as in a test replay; the note keeps its line, so the titles stand still; fails_when=a browser recording says nothing of the second step (found by review), or the note moves the titles below it.
    await regionTwoCase(
      'steps of one recorded moment say so in both families',
      async () => {
        await freshPane('context', { width: 320, height: 885 })
        const readTitles = (list) =>
          page.evaluate((list) => {
            const rows = Array.from(document.querySelectorAll(`#${list} li`))
            return {
              told: rows.flatMap((row, index) =>
                row
                  .querySelector('.same-moment')
                  ?.checkVisibility({ visibilityProperty: true })
                  ? [index + 1]
                  : [],
              ),
              tops: rows.map((row) => Math.round(row.offsetTop)).join(),
            }
          }, list)
        const recordingAt = (presentedMs) => {
          const message = readersRecordingAt(
            presentedMs === 5000 ? 'rows' : 'call',
          )
          const { learningSummary } = message.recording
          // The last step was read from the source of the stop before it, which it cites.
          const [call, rows, verdict] = learningSummary.content.steps
          return {
            ...message,
            recording: {
              ...message.recording,
              presentedMs,
              learningSummary: {
                content: {
                  ...learningSummary.content,
                  steps: [
                    call,
                    rows,
                    { ...verdict, reference: rows.reference },
                  ],
                },
                positions: [
                  ...learningSummary.positions,
                  { stepId: 'verdict', elapsedMs: 5000 },
                ],
              },
            },
          }
        }
        // Act
        await publish(recordingAt(3000))
        const apart = await readTitles('learning-steps')
        await publish(recordingAt(5000))
        const together = await readTitles('learning-steps')
        // Assert
        cases.push({
          name: 'a browser replay’s title of a step that shares the shown moment reads Same recorded moment, and the note moves no title',
          actual: { apart, together },
          passed:
            apart.told.length === 0 &&
            together.told.join() === '3' &&
            apart.tops === together.tops,
        })
      },
    )
    // protects=the learner who wants the code of the step they read: the link names the file, as region 2 of the approved image does, and brings the recorded source to the front; fails_when=the link leads to the moment the replay already stands at, or stands there without a recorded source.
    await regionTwoCase(
      'the link of the selected step is its source',
      async () => {
        await freshPane('context', { width: 320, height: 885 })
        const seen = {}
        for (const [family, link, atStop, atResult] of [
          [
            'browser',
            'learning-step-link',
            readersRecordingAt('rows'),
            { ...readersRecordingAt('rows'), moments: [] },
          ],
          ['test', 'node-step-link', regionTwoAt(4), regionTwoAt(5)],
        ]) {
          await publish(atStop)
          await clearSent()
          const words = await page.locator(`#${link}`).textContent()
          await page.locator(`#${link}`).press('Enter')
          const sent = await page.evaluate(() =>
            window.sent.map(({ type, action }) => `${type} ${action}`),
          )
          await publish(atResult)
          seen[family] = {
            words,
            sent,
            isLeftWithoutSource: !(await page.locator(`#${link}`).isVisible()),
          }
        }
        const expected = {
          words: 'src/lib/book.ts',
          sent: ['action source'],
          isLeftWithoutSource: true,
        }
        cases.push({
          name: 'the selected step’s link names the file its moment paused in and shows its recorded source, in both replay families, and is gone at a moment without one',
          actual: seen,
          passed:
            JSON.stringify(seen) ===
            JSON.stringify({ browser: expected, test: expected }),
        })
      },
    )
    // protects=the learner who opens another saved replay from the end of the page: its answer stands before them; a message of the same replay, or of one that loads again, changes neither More nor the reading place; fails_when=More stays open and the page at its end (found by review), or each message closes More under the learner's hands.
    await regionTwoCase(
      'another replay starts at its top with More closed',
      async () => {
        await freshPane('context', { width: 320, height: 800 })
        const recording = (studyId) =>
          readersRecordingAt('rows', {
            studies: [savedOne],
            recording: { studyId },
          })
        const stateNow = () =>
          page.evaluate(() => ({
            isMoreOpen: document.getElementById('replay-more').open,
            isAtTop: window.scrollY === 0,
            keyboard: document.activeElement.id,
          }))
        await publish(recording('first'))
        await page.locator('#replay-more > summary').press('Enter')
        await page.locator('#studies').focus()
        // Act
        await publish(recording('first'))
        const same = await stateNow()
        await publish({ ...recording('first'), recording: undefined })
        await publish(recording('first'))
        const reloaded = await stateNow()
        await publish(recording('second'))
        const other = await stateNow()
        // Assert
        cases.push({
          name: 'another recording opens at the top of its summary with More closed and the keyboard on its title, and the same one leaves More, the place and the keyboard',
          actual: { same, reloaded, other },
          passed:
            JSON.stringify({ same, reloaded, other }) ===
            JSON.stringify({
              same: { isMoreOpen: true, isAtTop: false, keyboard: 'studies' },
              reloaded: {
                isMoreOpen: true,
                isAtTop: false,
                keyboard: 'studies',
              },
              other: { isMoreOpen: false, isAtTop: true, keyboard: 'title' },
            }),
        })
      },
    )
    // protects=a replay's summary starts with "Runtime — ended", Return to current pause, Continue inspected pause, Stop and the time limit of a run that is over, where region 2 has the title, the sentence and the diagram (seen natively after every saved run); or a run that goes on beside a replay cannot be stopped or returned to.
    await regionTwoCase(
      "a replay's summary shows a run's controls only while that run goes on",
      async () => {
        /** Reads what of the live strip is shown, and which of the replay's own parts is the first below the title. */
        const liveControls = () =>
          page.evaluate(() => ({
            height: Math.round(
              document.querySelector('.live-strip').getBoundingClientRect()
                .height,
            ),
            status: document.getElementById('runtime').textContent,
            shown: ['return-current', 'continue', 'stop'].filter((action) =>
              document
                .querySelector(`.live-strip [data-action="${action}"]`)
                .checkVisibility(),
            ),
          }))
        const run = {
          liveTitle: 'scripts/count',
          liveRunHasNoPage: true,
          deadlineAt: '2026-12-25T10:00:00.000Z',
        }
        // A script has no pause to return to, so Return to current pause stands only where it leaves the replay.
        for (const [family, replayAt, controlsBeside, words] of [
          [
            'test',
            (extra) => regionTwoAt(2, extra),
            'return-current,stop',
            'Return to current pause and Stop',
          ],
          ['browser', browserReplayAt, 'stop', 'Stop alone'],
        ]) {
          for (const liveState of ['ended', 'failed', 'completed', 'stopped']) {
            // Act
            await publish(replayAt({ ...run, liveState }))
            const controls = await liveControls()
            // Assert
            cases.push({
              name: `a ${family} replay’s summary shows nothing of a run that reads ${liveState}`,
              actual: controls,
              passed:
                JSON.stringify(controls) ===
                JSON.stringify({ height: 0, status: '', shown: [] }),
            })
          }
          // Act
          await publish(replayAt({ ...run, liveState: 'paused' }))
          const beside = await liveControls()
          // Assert
          cases.push({
            name: `a ${family} replay’s summary beside a script that goes on names it and offers ${words}, not Continue`,
            actual: beside,
            passed:
              beside.height > 0 &&
              beside.status === 'scripts/count — paused' &&
              beside.shown.join() === controlsBeside,
          })
        }
        await publish(regionTwoAt(2))
      },
    )
    // protects=the first replay after a window reload starts with the open pane controls (App, Source, Summary, Restore, View options) above its explanation, and a wide "Keyboard shortcuts ?" under its title (seen natively); fails_when=the page's first message is a replay's and the controls stand open or above it, or the help takes a row of its own.
    await regionTwoCase(
      "a replay's summary starts with its title, the small ? and the explanation",
      async () => {
        for (const [family, replayAt] of [
          // The tab of a script's or a program's replay, which leaves the controls open in a side bar this wide.
          ['test', () => regionTwoAt(2, { contentTab: 'live' })],
          ['browser', browserReplayAt],
        ]) {
          // Arrange: a page that has shown nothing yet.
          await freshPane('context', { width: 760, height: 720 })
          // Act
          await publish(replayAt({}))
          const top = await page.evaluate(() => {
            const box = (selector) =>
                document.querySelector(selector).getBoundingClientRect(),
              controls = document.getElementById('reader-options'),
              help = document.querySelector(
                '.learning-header [data-shortcut-help]',
              )
            return {
              controlsOpen: controls.open,
              controlsBelowExplanation:
                box('#reader-options').top > box('#node-history').bottom - 1,
              helpText: help.innerText.trim(),
              helpName: help.getAttribute('aria-label'),
              helpIsSmall:
                box('.learning-header [data-shortcut-help]').width <= 40,
              helpInTitleRow:
                box('.learning-header [data-shortcut-help]').top <
                box('#title').bottom,
            }
          })
          // Assert
          cases.push({
            name: `the first ${family} replay of a page starts with its title, the small ? beside it and the explanation; the pane controls stand folded below`,
            actual: top,
            passed:
              JSON.stringify(top) ===
              JSON.stringify({
                controlsOpen: false,
                controlsBelowExplanation: true,
                helpText: '?',
                helpName: 'Keyboard shortcuts',
                helpIsSmall: true,
                helpInTitleRow: true,
              }),
          })
        }
        await publish(regionTwoAt(2))
      },
    )
    // protects=a script's or a program's replay shows its title twice in a row, as it is named by the title the chat saved.
    await regionTwoCase(
      'a learning title that is the replay’s name stands once',
      async () => {
        // Arrange
        const replay = regionTwoAt(2)
        const title = await page.evaluate(
          () => document.getElementById('node-learning-run').textContent,
        )
        // Act
        await publish({
          ...replay,
          nodeHistoryLearningSummary: {
            ...replay.nodeHistoryLearningSummary,
            content: { ...replay.nodeHistoryLearningSummary.content, title },
          },
        })
        const order = await summaryOrder()
        await publish(regionTwoAt(2))
        const usualOrder = await summaryOrder()
        // Assert
        cases.push({
          name: 'a replay named by its learning title shows that title once, and a test’s replay shows its own beside the test’s name',
          actual: { order, usualOrder },
          passed:
            order.slice(0, 2).join() === 'title,node-learning-question' &&
            usualOrder.slice(0, 2).join() === 'title,node-learning-run',
        })
      },
    )
    // Value: protects=the drawing marks the selected step on its arrow and label with aria-current="step" and a cue that is not color alone (weight 600, underline), and the moment block's heading names it; fails_when=the mark rides on color alone, or names another step; why_new=Cycle 0051 DS-B (AC2): the PNG marks its current arrow, and only the numbered steps were marked; seam=none; no_claim=native pixels
    await regionTwoCase(
      'the drawing marks the selected step on its arrow and label with aria-current="step" and a cue that is not color alone (w',
      async () => {
        await publish(regionTwoAt(4))
        const markAtStop = await drawingMark()
        cases.push({
          name: 'a test replay’s drawing marks the selected step’s arrow and label by weight and underline as well as color, and the step heading names it',
          actual: markAtStop,
          passed:
            JSON.stringify(markAtStop) ===
            JSON.stringify({
              marked: ['path:rows', 'text:rows'],
              classed: true,
              weight: '600',
              underline: true,
              heading: 'Step 2 · Read the rows',
            }),
        })
      },
    )
    // Value: protects=an event no step references (an output) marks no step and shows no step heading, never the step of an earlier moment; fails_when=the mark or the heading of the stop before stays; why_new=Cycle 0051 DS-B (AC2); seam=none; no_claim=none beyond protects
    await regionTwoCase(
      'an event no step references (an output) marks no step and shows no step heading, never the step of an earlier moment',
      async () => {
        await publish(regionTwoAt(3))
        const markAtOutput = await drawingMark()
        cases.push({
          name: 'a test replay’s output marks no step in the drawing and shows no step heading after a stop that had one',
          actual: markAtOutput,
          passed:
            markAtOutput.marked.length === 0 && markAtOutput.heading === '',
        })
      },
    )
    // Value: protects=a pending moment (D29) withholds the step heading, the explanation and the drawing's mark although the host's section still names the step; fails_when=the mark or the heading shows the moment before it commits; why_new=Cycle 0051 DS-G (AC14): the mark is new; seam=none; no_claim=native paint timing
    await regionTwoCase(
      "a pending moment (D29) withholds the step heading, the explanation and the drawing's mark although the host's section st",
      async () => {
        await publish(regionTwoAt(4))
        await publish(
          regionTwoAt(4, {
            nodeHistoryPosition: { sequence: 5, eventIndex: 4, pending: true },
            nodeHistorySection: {
              ...regionTwoAt(5).nodeHistorySection,
              explanation: undefined,
            },
          }),
        )
        const markWhilePending = await drawingMark()
        const explanationWhilePending = await page
          .locator('#node-history-explanation')
          .textContent()
        cases.push({
          name: 'a pending test replay moment withholds the step heading, the explanation and the drawing’s mark',
          actual: { markWhilePending, explanationWhilePending },
          passed:
            markWhilePending.marked.length === 0 &&
            markWhilePending.heading === '' &&
            explanationWhilePending === '',
        })
      },
    )
    // Value: protects=the mark moves by attribute on the drawing that stays, so a move keeps the diagram's own scroll position (and the focus inside it); fails_when=each move draws the diagram again, which resets its scroll; why_new=Cycle 0051 DS-B, the Eng review's finding; seam=none; no_claim=none beyond protects
    await regionTwoCase(
      "the mark moves by attribute on the drawing that stays, so a move keeps the diagram's own scroll position (and the focus ",
      async () => {
        await page.setViewportSize({ width: 298, height: 885 })
        // Six participants: the drawing is wider than this pane.
        await publish(longRegionTwo(2))
        await page.evaluate(() => {
          const area = document.querySelector(
            '#node-learning-sequence .sequence-diagram',
          )
          window.regionTwoDrawing = area.querySelector('svg')
          area.scrollLeft = 40
          area.scrollTop = 10
        })
        const scrollBefore = await page.evaluate(() => {
          const area = document.querySelector(
            '#node-learning-sequence .sequence-diagram',
          )
          return { left: area.scrollLeft, top: area.scrollTop }
        })
        await publish(longRegionTwo(4))
        const afterMove = await page.evaluate(() => {
          const area = document.querySelector(
            '#node-learning-sequence .sequence-diagram',
          )
          return {
            sameDrawing: area.querySelector('svg') === window.regionTwoDrawing,
            left: area.scrollLeft,
            top: area.scrollTop,
          }
        })
        const markAfterMove = await drawingMark()
        cases.push({
          name: 'a test replay move marks the next step on the drawing that stays, keeping the diagram’s scroll position',
          actual: { scrollBefore, afterMove, marked: markAfterMove.marked },
          passed:
            scrollBefore.left > 0 &&
            afterMove.sameDrawing &&
            afterMove.left === scrollBefore.left &&
            afterMove.top === scrollBefore.top &&
            JSON.stringify(markAfterMove.marked) ===
              JSON.stringify(['path:rows', 'text:rows']),
        })
      },
    )
    // Value: protects=markup in a step label and an output line (`<`, `"`, `</text>`) shown as text in the summary's SVG, Step details and the event list, never as an element; fails_when=innerHTML or unescaped SVG text turns it into markup; why_new=Cycle 0051 AC2: the strings moved into a new view; seam=none; no_claim=CSP enforcement in the real webview
    await regionTwoCase(
      'markup in a step label and an output line (`<`, `"`, `</text>`) shown as text in the summary\'s SVG, Step details and the',
      async () => {
        await freshPane('context')
        await publish(
          regionTwoAt(4, {
            nodeHistory: {
              header: { studyId: 'readers-study' },
              status: 'complete',
              entries: c51Entries.map((entry) =>
                entry.sequence === 3
                  ? { ...entry, text: `${hostileLabel}\n` }
                  : entry,
              ),
            },
            nodeHistoryLearningSummary: {
              content: {
                ...c51Content,
                steps: c51Content.steps.map((step) =>
                  step.id === 'rows' ? { ...step, label: hostileLabel } : step,
                ),
              },
              positions: c51Positions,
            },
          }),
        )
        await page.evaluate(() => {
          document.getElementById('node-history-events-details').open = true
        })
        const hostileRegionTwo = await page.evaluate(
          (label) => ({
            elements: document.querySelectorAll('#node-history b').length,
            drawnLabel:
              document.querySelector(
                '#node-learning-sequence text[data-step="rows"]',
              )?.textContent ?? '',
            svgTexts: document.querySelectorAll('#node-learning-sequence text')
              .length,
            heading: document.getElementById('node-history-step-heading')
              .textContent,
            eventListHoldsText: document
              .getElementById('node-history-events')
              .textContent.includes(label),
          }),
          hostileLabel,
        )
        cases.push({
          name: 'markup in a test replay’s step label and output line is shown as text in the summary’s drawing, step heading and event list',
          actual: hostileRegionTwo,
          passed:
            hostileRegionTwo.elements === 0 &&
            // Where the label wraps depends on the machine's fonts, and a line of the drawing keeps no blank at its end. Three participants and three steps make its six text elements, none of them the injected one.
            hostileRegionTwo.drawnLabel.replaceAll(/\s/g, '') ===
              `2. ${hostileLabel}`.replaceAll(/\s/g, '') &&
            hostileRegionTwo.svgTexts === 6 &&
            hostileRegionTwo.heading === `Step 2 · ${hostileLabel}` &&
            hostileRegionTwo.eventListHoldsText,
        })
      },
    )
    // Value: protects=the drawing marks the selected step's own arrow and label also when its nodes do not stand in step order, because the renderer names each arrow and label by its step as it draws them; fails_when=the marker pairs arrows with steps by their order and labels by nextElementSibling, so a drawing whose labels stand before their arrows marks another step's label or leaves an arrow unnamed (Cycle 0052 task 19, /ship review); why_new=the drawing-mark case drew the nodes in step order only; seam=the page's Element.prototype.append, patched in this case to append each step's label before its arrow and restored after; no_claim=native pixels
    await regionTwoCase(
      "the drawing marks the selected step's own arrow and label also when its labels stand before their arrows",
      async () => {
        await freshPane('context')
        await page.evaluate(() => {
          const append = Element.prototype.append
          window.originalAppend = append
          Element.prototype.append = function (...nodes) {
            const [first, second] = nodes
            // Only the drawing's arrow-and-label pairs swap: the label goes in before its arrow.
            if (
              this instanceof SVGSVGElement &&
              nodes.length === 2 &&
              first instanceof SVGPathElement &&
              first.classList.contains('sequence-arrow')
            )
              return append.call(this, second, first)
            return append.apply(this, nodes)
          }
        })
        let marked
        try {
          await publish(regionTwoAt(4))
          marked = await page.evaluate(() =>
            Array.from(
              document.querySelectorAll(
                '#node-learning-sequence [aria-current="step"]',
              ),
            ).map((node) =>
              node.tagName === 'text'
                ? `text:${node.textContent}`
                : `${node.tagName}:${node.dataset.step}`,
            ),
          )
        } finally {
          // The page's own append comes back also when the publish or the reading threw, so no later case draws through the patch.
          await page.evaluate(() => {
            Element.prototype.append = window.originalAppend
          })
        }
        cases.push({
          name: "a test replay's drawing whose labels stand before their arrows marks the selected step's own label and arrow",
          actual: marked,
          passed:
            JSON.stringify(marked) ===
            JSON.stringify(['text:2. Read the rows', 'path:rows']),
        })
      },
    )
    // Value: protects=every open of a test replay starts with its clamped texts collapsed, the same replay opened again too, while a move inside the open keeps the learner's expanded text; fails_when=the expanded state of Show more lives on in the button's aria-expanded across opens, so a later open starts expanded (Cycle 0052 task 20, /ship review); why_new=the Show more case read one open only; seam=the Study message's nodeHistoryScrollToken, which names each open; no_claim=native fonts
    await regionTwoCase(
      'every open of a test replay starts with its clamped texts collapsed, while a move inside the open keeps an expanded text',
      async () => {
        await freshPane('context', { width: 298, height: 885 })
        const summaryState = async () =>
          (await clampReading()).find(
            (reading) => reading.id === 'node-learning-summary',
          ).expanded
        await publish(longRegionTwo(4, { nodeHistoryScrollToken: 31 }))
        await page.locator('[data-show-more="node-learning-summary"]').click()
        // A move inside the open: the same open's token.
        await publish(longRegionTwo(2, { nodeHistoryScrollToken: 31 }))
        const afterMove = await summaryState()
        // The same replay opened again: a new token.
        await publish(longRegionTwo(4, { nodeHistoryScrollToken: 32 }))
        const afterReopen = await summaryState()
        cases.push({
          name: 'a test replay opened again starts with its processing summary collapsed, and a move inside an open keeps it expanded',
          actual: { afterMove, afterReopen },
          passed: afterMove === 'true' && afterReopen === 'false',
        })
      },
    )
    // Value: protects=the question, the processing summary and the capture reason each clamped to three lines with Show more, which shows the whole text in place and Show less takes back; fails_when=a long text pushes the moment block down unclamped, the control is missing, or it does not expand and collapse; why_new=Cycle 0051 DS-B, the Eng review's finding (schema-length texts); seam=none; no_claim=native fonts
    await regionTwoCase(
      'the question, the processing summary and the capture reason each clamped to three lines with Show more, which shows the ',
      async () => {
        await freshPane('context', { width: 298, height: 885 })
        await publish(longRegionTwo(4))
        const clampedTexts = await clampReading()
        await page.locator('[data-show-more="node-learning-summary"]').click()
        const expandedSummary = (await clampReading()).find(
          (reading) => reading.id === 'node-learning-summary',
        )
        await page.locator('[data-show-more="node-learning-summary"]').click()
        const collapsedSummary = (await clampReading()).find(
          (reading) => reading.id === 'node-learning-summary',
        )
        cases.push({
          name: 'a test replay’s long processing summary and capture reason are clamped to three lines with Show more, which expands one in place and Show less takes back',
          actual: { clampedTexts, expandedSummary, collapsedSummary },
          passed:
            ['node-history-capture-reason', 'node-learning-summary'].every(
              (id) =>
                clampedTexts.some(
                  (reading) =>
                    reading.id === id &&
                    reading.controlShown &&
                    reading.expanded === 'false' &&
                    reading.label === 'Show more' &&
                    reading.clamped &&
                    reading.cut,
                ),
            ) &&
            expandedSummary.expanded === 'true' &&
            expandedSummary.label === 'Show less' &&
            !expandedSummary.clamped &&
            !expandedSummary.cut &&
            collapsedSummary.expanded === 'false' &&
            collapsedSummary.clamped,
        })
      },
    )
    // Value: protects=the first viewport at task 2's measured summary sizes (VS Code 298 × 885, Cursor 440 × 965): with a three-line question, schema-length summary and capture reason and six participants, the moment block's step heading starts inside the view without scrolling; fails_when=the long texts or the diagram push the moment below the fold; why_new=Cycle 0051 DS-B (AC2); seam=none; no_claim=sizes in hosts other than task 2's measurement
    await regionTwoCase(
      "the first viewport at task 2's measured summary sizes (VS Code 298 × 885, Cursor 440 × 965): with a three-line question,",
      async () => {
        const firstViewport = {}
        for (const [host, viewport] of [
          ['VS Code', { width: 298, height: 885 }],
          ['Cursor', { width: 440, height: 965 }],
        ]) {
          await freshPane('context', viewport)
          await publish(longRegionTwo(4, { playbackPanelVisible: true }))
          await page.evaluate(() => window.scrollTo(0, 0))
          firstViewport[host] = await page.evaluate(() => {
            const box = document
              .getElementById('node-history-step-heading')
              .getBoundingClientRect()
            return {
              top: Math.round(box.top),
              bottom: Math.round(box.bottom),
              viewportHeight: innerHeight,
            }
          })
        }
        cases.push({
          name: 'at the measured Learning summary sizes the moment block’s step heading starts in the first viewport with schema-length texts and six participants',
          actual: firstViewport,
          passed: Object.values(firstViewport).every(
            (reading) =>
              reading.top >= 0 && reading.bottom <= reading.viewportHeight,
          ),
        })
      },
    )
    // Value: protects=each of the shared transport's seven move controls sends the test replay's own request (DS-C): Replay from start the first event by sequence, the stop and event buttons their steps, Play the playback, the slider a seek; fails_when=a control sends the browser's request, another test replay request, or nothing; why_new=Cycle 0051 AC3: the test replay had a transport of its own; seam=none; no_claim=the host's answer (studyWorkspace tests)
    await regionTwoCase(
      "each of the shared transport's seven move controls sends the test replay's own request (DS-C): Replay from start the fir",
      async () => {
        await freshPane('context')
        await publish(regionTwoAt(3))
        for (const [control, act, expected] of [
          [
            'Replay from start',
            () => page.locator('[data-playback="start"]').click(),
            { type: 'node-history-event', sequence: 1 },
          ],
          [
            'Previous recorded stop',
            () => page.locator('#previous-moment').click(),
            { type: 'node-history-step', direction: 'previous', unit: 'stop' },
          ],
          [
            'Play',
            () => page.locator('#playback-toggle').click(),
            { type: 'node-history-playback', action: 'play' },
          ],
          [
            'Next recorded stop',
            () => page.locator('#next-moment').click(),
            { type: 'node-history-step', direction: 'next', unit: 'stop' },
          ],
          [
            'the slider',
            () =>
              page.locator('#playhead').evaluate((playhead) => {
                playhead.value = '700'
                playhead.dispatchEvent(new Event('input', { bubbles: true }))
                playhead.dispatchEvent(new Event('change', { bubbles: true }))
              }),
            { type: 'node-history-playback', action: 'seek', positionMs: 700 },
          ],
          [
            'Previous event',
            () => page.locator('#previous-event').click(),
            { type: 'node-history-step', direction: 'previous', unit: 'event' },
          ],
          [
            'Next event',
            () => page.locator('#next-event').click(),
            { type: 'node-history-step', direction: 'next', unit: 'event' },
          ],
        ]) {
          // Arrange
          await publish(regionTwoAt(3))
          await clearSent()
          // Act
          await act()
          const requests = await nodeRequests()
          // Assert
          cases.push({
            name: `the shared transport’s ${control} sends the test replay’s own request`,
            actual: requests,
            passed: JSON.stringify(requests) === JSON.stringify([expected]),
          })
        }
      },
    )
    // Value: protects=the transport's order and groups per family (DS-C): ?, Replay from start, Previous stop, Play, Next stop, the slider, then for a test replay only the event group; fails_when=the event steps show for a browser replay, stand before the slider, or a control moves; why_new=Cycle 0051 AC3; seam=none; no_claim=native layout
    await regionTwoCase(
      "the transport's order and groups per family (DS-C): ?, Replay from start, Previous stop, Play, Next stop, the slider, th",
      async () => {
        await publish(regionTwoAt(3))
        const testReplayRow = await playbackRow()
        cases.push({
          name: 'a test replay’s transport row reads ?, Replay from start, Previous stop, Play, Next stop, the slider, then Previous event and Next event',
          actual: testReplayRow,
          passed:
            JSON.stringify(testReplayRow) ===
            JSON.stringify([
              'Keyboard shortcuts',
              'Replay from start',
              'previous-moment',
              'playback-toggle',
              'next-moment',
              'playhead',
              'previous-event',
              'next-event',
            ]),
        })
        await publish(browserReplayAt())
        const browserReplayRow = await playbackRow()
        cases.push({
          name: 'a browser replay’s transport row keeps its controls and order with no event steps',
          actual: browserReplayRow,
          passed:
            JSON.stringify(browserReplayRow) ===
            JSON.stringify([
              'Keyboard shortcuts',
              'Replay from start',
              'previous-moment',
              'playback-toggle',
              'next-moment',
              'playhead',
            ]),
        })
      },
    )
    // Value: protects=a browser replay's transport in the Learning summary keeps exactly today's controls (ids, order, labels): the 5A button stands in the bottom panel's transport only; fails_when=any browser control is added, removed, renamed or reordered in the summary; why_new=Cycle 0051 AC3 (a closed list); seam=none; no_claim=the bottom panel (its own case)
    await regionTwoCase(
      "a browser replay's transport in the Learning summary keeps exactly today's controls (ids, order, labels): the 5A button ",
      async () => {
        // The group publishes its own starting state: a browser replay in the Learning summary.
        await publish(browserReplayAt())
        const browserSummaryControls = await transportControls()
        cases.push({
          name: 'a browser replay’s transport in the Learning summary keeps exactly its controls, ids, order and labels',
          actual: browserSummaryControls,
          passed:
            JSON.stringify(browserSummaryControls) ===
            JSON.stringify([
              'Keyboard shortcuts',
              'Replay from start',
              'previous-moment',
              'playback-toggle',
              'next-moment',
              'playhead',
              'Playback details',
            ]),
        })
      },
    )
    // Value: protects=a test replay transport after a browser replay redraws for its family (AC13): the event steps, the slider's test wording and family mark, and back again for the browser replay; fails_when=the slider keeps the other family's tooltip or wording, or the event steps stay; why_new=Cycle 0051 AC13; seam=none; no_claim=none beyond protects
    await regionTwoCase(
      "a test replay transport after a browser replay redraws for its family (AC13): the event steps, the slider's test wording",
      async () => {
        await publish(regionTwoAt(3))
        const testReplaySlider = await page.evaluate(() => ({
          family:
            document.getElementById('playhead').dataset.replayFamily ?? '',
          spoken: document
            .getElementById('playhead')
            .getAttribute('aria-valuetext'),
          eventSteps: document
            .getElementById('playback-events')
            .checkVisibility(),
          keys: document
            .getElementById('playhead')
            .getAttribute('aria-keyshortcuts'),
        }))
        await publish(browserReplayAt())
        const browserSlider = await page.evaluate(() => ({
          family:
            document.getElementById('playhead').dataset.replayFamily ?? '',
          spoken: document
            .getElementById('playhead')
            .getAttribute('aria-valuetext'),
          eventSteps: document
            .getElementById('playback-events')
            .checkVisibility(),
          keys: document
            .getElementById('playhead')
            .getAttribute('aria-keyshortcuts'),
        }))
        await page.locator('#playhead').hover()
        browserSlider.tooltipNamesRecording = (
          await page.getByRole('tooltip').textContent()
        ).startsWith('5.00 s of 20.00 s Seek backward one second ← ↓')
        await page.mouse.move(0, 0)
        cases.push({
          name: 'the shared transport redraws for each family: a test replay after a browser replay shows its event steps and test wording, and the browser replay after it its own',
          actual: { testReplaySlider, browserSlider },
          passed:
            JSON.stringify(testReplaySlider) ===
              JSON.stringify({
                family: 'test',
                spoken: '0.45 s of recorded test time',
                eventSteps: true,
                keys: 'ArrowLeft ArrowRight ArrowUp ArrowDown PageUp PageDown Home End',
              }) &&
            JSON.stringify(browserSlider) ===
              JSON.stringify({
                family: '',
                spoken: '5.00 s of 20.00 s',
                eventSteps: false,
                keys: null,
                tooltipNamesRecording: true,
              }),
        })
      },
    )
    // Value: protects=each key of the focused test replay slider (C2): arrows step by event, Page keys by stop (Page Up forward), Home and End select the first and last event by sequence; fails_when=a key seeks by time, steps the other unit or direction, or sends nothing; why_new=Cycle 0051 AC11 (C2): the browser keys seek by time and a test replay's moments are events; seam=none; no_claim=the host's answer (studyWorkspace tests)
    await regionTwoCase(
      'each key of the focused test replay slider (C2): arrows step by event, Page keys by stop (Page Up forward), Home and End',
      async () => {
        for (const [key, expected] of [
          [
            'ArrowLeft',
            { type: 'node-history-step', direction: 'previous', unit: 'event' },
          ],
          [
            'ArrowDown',
            { type: 'node-history-step', direction: 'previous', unit: 'event' },
          ],
          [
            'ArrowRight',
            { type: 'node-history-step', direction: 'next', unit: 'event' },
          ],
          [
            'ArrowUp',
            { type: 'node-history-step', direction: 'next', unit: 'event' },
          ],
          [
            'PageDown',
            { type: 'node-history-step', direction: 'previous', unit: 'stop' },
          ],
          [
            'PageUp',
            { type: 'node-history-step', direction: 'next', unit: 'stop' },
          ],
          ['Home', { type: 'node-history-event', sequence: 1 }],
          ['End', { type: 'node-history-event', sequence: 5 }],
        ]) {
          // Arrange
          await publish(regionTwoAt(3))
          await page.locator('#playhead').focus()
          await clearSent()
          // Act
          await page.keyboard.press(key)
          const requests = await nodeRequests()
          // Assert
          cases.push({
            name: `${key} on the focused test replay slider sends ${expected.type === 'node-history-event' ? `the event of sequence ${expected.sequence}` : `a step to the ${expected.direction} ${expected.unit}`}`,
            actual: requests,
            passed: JSON.stringify(requests) === JSON.stringify([expected]),
          })
        }
      },
    )
    // Value: protects=modifier keys, IME composition and an event already handled move nothing on the test replay slider; fails_when=a chord or a composing key moves the replay; why_new=Cycle 0051 AC11; seam=none; no_claim=a real IME
    await regionTwoCase(
      'modifier keys, IME composition and an event already handled move nothing on the test replay slider',
      async () => {
        await publish(regionTwoAt(3))
        await page.locator('#playhead').focus()
        await clearSent()
        for (const chord of [
          'Shift+ArrowRight',
          'Control+End',
          'Alt+PageUp',
          'Meta+Home',
        ])
          await page.keyboard.press(chord)
        await page.evaluate(() => {
          const playhead = document.getElementById('playhead')
          // Short names keep the key fields under the pre-gate scanner's secret-named value length.
          const toNext = 'ArrowRight',
            toLast = 'End'
          playhead.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: toNext,
              isComposing: true,
              bubbles: true,
              cancelable: true,
            }),
          )
          const handled = new KeyboardEvent('keydown', {
            key: toLast,
            bubbles: true,
            cancelable: true,
          })
          handled.preventDefault()
          playhead.dispatchEvent(handled)
        })
        const ignoredRequests = await nodeRequests()
        // The same key without a modifier still moves the replay: the slider handles its keys, and only the chords are ignored.
        await page.keyboard.press('ArrowRight')
        const plainRequests = await nodeRequests()
        cases.push({
          name: 'modifier chords, IME composition and an already handled key move nothing on the test replay slider, while the plain key moves it',
          actual: { ignoredRequests, plainRequests },
          passed:
            ignoredRequests.length === 0 &&
            JSON.stringify(plainRequests) ===
              JSON.stringify([
                { type: 'node-history-step', direction: 'next', unit: 'event' },
              ]),
        })
      },
    )
    // Value: protects=the browser replay's slider keys as before (C2 keeps them): arrows seek one second, Page keys ten seconds with Page Up forward, Home and End the recording's ends; fails_when=a browser key steps by event or seeks another time; why_new=Cycle 0051 AC11 (three regression cases); seam=none; no_claim=native timing
    await regionTwoCase(
      "the browser replay's slider keys as before (C2 keeps them): arrows seek one second, Page keys ten seconds with Page Up f",
      async () => {
        for (const [kind, keys, expected] of [
          [
            'arrows',
            ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'],
            [6000, 4000, 6000, 4000],
          ],
          ['Page keys', ['PageUp', 'PageDown'], [15000, 0]],
          ['Home and End', ['Home', 'End'], [0, 20000]],
        ]) {
          // Arrange
          await publish(browserReplayAt())
          await page.locator('#playhead').focus()
          await clearSent()
          // Act
          for (const key of keys) await page.keyboard.press(key)
          const seeks = await playbackSeeks()
          // Assert
          cases.push({
            name: `the browser replay’s slider ${kind} seek as before`,
            actual: seeks,
            passed: JSON.stringify(seeks) === JSON.stringify(expected),
          })
        }
      },
    )
    // Value: protects=the shortcut list shows the six test replay timeline entries with their context, beside the recording timeline's, so the list, the tooltips and the keys agree (D035); fails_when=an entry is missing or names no context; why_new=Cycle 0051 AC11; seam=none; no_claim=the host's own keybindings
    await regionTwoCase(
      "the shortcut list shows the six test replay timeline entries with their context, beside the recording timeline's, so the",
      async () => {
        await publish(regionTwoAt(3))
        await page.locator('#recording-transport [data-shortcut-help]').click()
        // The list groups its entries under a heading per context.
        const listedTestReplayKeys = await page.evaluate(() =>
          Array.from(document.querySelectorAll('.shortcut-list section'))
            .filter(
              (group) =>
                group.querySelector('h3')?.textContent ===
                'Focused test replay timeline',
            )
            .flatMap((group) =>
              Array.from(group.querySelectorAll('.shortcut-row'), (row) =>
                row.textContent.replace(/\s+/g, ' ').trim(),
              ),
            ),
        )
        await page.keyboard.press('Escape')
        cases.push({
          name: 'the Keyboard shortcuts list shows the six test replay timeline entries with their context',
          actual: listedTestReplayKeys,
          passed:
            listedTestReplayKeys.length === 6 &&
            [
              'Previous event',
              'Next event',
              'Previous stop',
              'Next stop',
              'First event',
              'Last event',
            ].every((entry) =>
              listedTestReplayKeys.some((text) => text.includes(entry)),
            ),
        })
      },
    )
    // Value: protects=Replay from start and Home reach the first event by sequence when the first two events share one time, from any page of the event list, and End the history's last event; fails_when=either seeks by time (selecting the second event) or takes the page's own first or last entry; why_new=Cycle 0051 DS-C, the Eng review's findings (equal times, pages of 20); seam=none; no_claim=the host's projection (studyWorkspace tests)
    await regionTwoCase(
      'Replay from start and Home reach the first event by sequence when the first two events share one time, from any page of ',
      async () => {
        const sameTimeEntries = c51Entries.map((entry) =>
          entry.sequence === 2 ? { ...entry, elapsedMs: 100 } : entry,
        )
        await publish(
          regionTwoAt(3, {
            nodeHistory: {
              header: { studyId: 'readers-study' },
              status: 'complete',
              entries: sameTimeEntries,
            },
          }),
        )
        await clearSent()
        await page.locator('[data-playback="start"]').click()
        await page.locator('#playhead').focus()
        await page.keyboard.press('Home')
        const firstEventRequests = await nodeRequests()
        const secondPageEntries = Array.from({ length: 20 }, (_, index) => ({
          type: 'output',
          sequence: index + 21,
          elapsedMs: (index + 21) * 10,
          channel: 'stdout',
          text: `row ${index + 21}\n`,
        }))
        await publish(
          regionTwoAt(3, {
            nodeHistoryEventCount: 41,
            nodeHistoryPage: 1,
            nodeHistoryPageCount: 3,
            nodeHistory: {
              header: { studyId: 'readers-study' },
              status: 'complete',
              entries: secondPageEntries,
            },
            nodeHistoryPosition: { sequence: 30, eventIndex: 29 },
            nodeHistoryPlayback: {
              mode: 'paused',
              sequence: 30,
              positionMs: 300,
              startMs: 10,
              endMs: 410,
              loading: false,
              firstSequence: 1,
              lastSequence: 41,
            },
          }),
        )
        await clearSent()
        await page.locator('#playhead').focus()
        await page.keyboard.press('Home')
        await page.keyboard.press('End')
        const pagedRequests = await nodeRequests()
        cases.push({
          name: 'Replay from start and Home reach the first event by sequence when two events share its time, and Home and End reach the whole history’s ends from the event list’s second page',
          actual: { firstEventRequests, pagedRequests },
          passed:
            JSON.stringify(firstEventRequests) ===
              JSON.stringify([
                { type: 'node-history-event', sequence: 1 },
                { type: 'node-history-event', sequence: 1 },
              ]) &&
            JSON.stringify(pagedRequests) ===
              JSON.stringify([
                { type: 'node-history-event', sequence: 1 },
                { type: 'node-history-event', sequence: 41 },
              ]),
        })
      },
    )
    // Value: protects=a history whose events all share one time keeps the slider enabled and focusable for its keys, and a drag sends no seek; fails_when=the zero time range disables the slider (today's rule) or a drag seeks; why_new=Cycle 0051 DS-C, the Eng review's finding; seam=none; no_claim=none beyond protects
    await regionTwoCase(
      'a history whose events all share one time keeps the slider enabled and focusable for its keys, and a drag sends no seek',
      async () => {
        const zeroRangeEntries = c51Entries.map((entry) => ({
          ...entry,
          elapsedMs: 100,
        }))
        await publish(
          regionTwoAt(3, {
            nodeHistory: {
              header: { studyId: 'readers-study' },
              status: 'complete',
              entries: zeroRangeEntries,
            },
            nodeHistoryPlayback: {
              ...regionTwoAt(3).nodeHistoryPlayback,
              positionMs: 100,
              startMs: 100,
              endMs: 100,
            },
          }),
        )
        await clearSent()
        const zeroRangeSlider = await page.evaluate(() => ({
          disabled: document.getElementById('playhead').disabled,
        }))
        await page.locator('#playhead').focus()
        await page.keyboard.press('ArrowRight')
        await page.locator('#playhead').evaluate((playhead) => {
          playhead.dispatchEvent(new Event('input', { bubbles: true }))
          playhead.dispatchEvent(new Event('change', { bubbles: true }))
        })
        const zeroRangeRequests = await nodeRequests()
        const zeroRangeFocused = await focusName()
        cases.push({
          name: 'a test replay whose events share one time keeps its slider enabled for its keys, and a drag sends no seek',
          actual: { zeroRangeSlider, zeroRangeRequests, zeroRangeFocused },
          passed:
            !zeroRangeSlider.disabled &&
            zeroRangeFocused === 'playhead' &&
            JSON.stringify(zeroRangeRequests) ===
              JSON.stringify([
                { type: 'node-history-step', direction: 'next', unit: 'event' },
              ]),
        })
      },
    )
    // Value: protects=a key move speaks once: the slider's spoken value changes once with the host's answer and the status line, a live region, says nothing for a move; fails_when=the status line repeats the moment, or the spoken value changes twice; why_new=Cycle 0051 DS-C; seam=none; no_claim=a real screen reader
    await regionTwoCase(
      "a key move speaks once: the slider's spoken value changes once with the host's answer and the status line, a live region",
      async () => {
        await publish(regionTwoAt(3))
        await page.locator('#playhead').focus()
        await page.evaluate(() => {
          window.spokenChanges = 0
          window.statusChanges = 0
          new MutationObserver(() => {
            window.spokenChanges++
          }).observe(document.getElementById('playhead'), {
            attributes: true,
            attributeFilter: ['aria-valuetext'],
          })
          new MutationObserver(() => {
            window.statusChanges++
          }).observe(document.getElementById('recording-status'), {
            childList: true,
            characterData: true,
            subtree: true,
          })
        })
        await page.keyboard.press('ArrowRight')
        await publish(regionTwoAt(4))
        const speaking = await page.evaluate(() => ({
          spokenChanges: window.spokenChanges,
          statusChanges: window.statusChanges,
          status: document.getElementById('recording-status').textContent,
        }))
        cases.push({
          name: 'a test replay key move changes the slider’s spoken value once and leaves the transport’s status line as it was',
          actual: speaking,
          passed:
            speaking.spokenChanges === 1 &&
            speaking.statusChanges === 0 &&
            speaking.status === 'Test replay paused',
        })
      },
    )
    // Value: protects=a refused or failed move shows the host's sentence in the transport's status line (role=status), which is read with the summary hidden too, and the committed moment stays; fails_when=the sentence reaches only the error lines, or the moment changes; why_new=Cycle 0051 DS-G (AC14); seam=none; no_claim=the host's wording (studyWorkspace tests)
    await regionTwoCase(
      "a refused or failed move shows the host's sentence in the transport's status line (role=status), which is read with the ",
      async () => {
        await publish(
          regionTwoAt(2, {
            nodeHistoryRefusal:
              'There is no previous stop in this test replay.',
          }),
        )
        const refusalLine = await page.evaluate(() => ({
          status: document.getElementById('recording-status').textContent,
          role: document
            .getElementById('recording-status')
            .getAttribute('role'),
          position: document.getElementById('node-history-position')
            .textContent,
        }))
        cases.push({
          name: 'a refused test replay move shows the host’s sentence in the transport’s status line and keeps the moment',
          actual: refusalLine,
          passed:
            JSON.stringify(refusalLine) ===
            JSON.stringify({
              status:
                'Test replay paused · There is no previous stop in this test replay.',
              role: 'status',
              position: 'Stop 1 of 2 · 0.30 s',
            }),
        })
      },
    )
    // Value: protects=a test replay's transport hides the browser-only recovery: Reload saved recording, Recording error details, the pending and reason lines and the covered-application remedy; fails_when=a browser control or line shows for a test replay; why_new=Cycle 0051 DS-G (AC14); seam=none; no_claim=none beyond protects
    await regionTwoCase(
      "a test replay's transport hides the browser-only recovery: Reload saved recording, Recording error details, the pending ",
      async () => {
        await publish(
          browserReplayAt({
            recording: {
              ...browserReplayAt().recording,
              applicationCovered: true,
              nativeValuesUninspected: true,
            },
          }),
        )
        await publish(regionTwoAt(2))
        const browserRecovery = await page.evaluate(() => ({
          transportShown: document
            .getElementById('recording-transport')
            .checkVisibility(),
          status: document.getElementById('recording-status').textContent,
          details: document
            .getElementById('playback-options')
            .checkVisibility(),
          reload: document
            .querySelector('[data-action="reload-recording"]')
            .checkVisibility(),
          pending: document.getElementById('playback-pending').textContent,
          reason: document.getElementById('playback-reason').textContent,
          remedy: document.getElementById('application-covered-remedy')
            .textContent,
          hint: document.getElementById('playback-hint').textContent,
        }))
        cases.push({
          name: 'a test replay’s transport hides the browser replay’s recovery controls and lines, also after a browser replay showed them',
          actual: browserRecovery,
          passed:
            JSON.stringify(browserRecovery) ===
            JSON.stringify({
              transportShown: true,
              status: 'Test replay paused',
              details: false,
              reload: false,
              pending: '',
              reason: '',
              remedy: '',
              hint: '',
            }),
        })
      },
    )
    // Value: protects=a test replay's summary reads the replay alone: the saved browser study behind it (its Open article, its recording line and its Evidence status) stays out of the summary; fails_when=the summary shows the browser study's parts above the test replay; why_new=Cycle 0051 native smoke in VS Code 1.142.0 (the host sends the selected browser study with the replay); seam=none; no_claim=the host's selection (studyWorkspace tests)
    await regionTwoCase(
      "a test replay's summary reads the replay alone: the saved browser study behind it stays out of the summary",
      async () => {
        await freshPane('context')
        await publish(
          regionTwoAt(2, {
            repositoryArticleAvailable: true,
            study: {
              terminal: true,
              studyOutcome: 'demonstrated',
              historyOutcome: 'saved',
              finalOutcome: 'demonstrated',
            },
          }),
        )
        const browserStudyParts = await page.evaluate(() => ({
          openArticle: document
            .querySelector('[data-action="open-article"]')
            .checkVisibility(),
          evidence: document
            .getElementById('evidence-details')
            .checkVisibility(),
          recordingLine: document.getElementById('recording-save-state')
            .textContent,
          testReplayShown: document
            .getElementById('node-history-position')
            .checkVisibility(),
        }))
        cases.push({
          name: 'a test replay’s Learning summary leaves out the saved browser study behind it: no Open article, no recording line, no Evidence status',
          actual: browserStudyParts,
          passed:
            JSON.stringify(browserStudyParts) ===
            JSON.stringify({
              openArticle: false,
              evidence: false,
              recordingLine: '',
              testReplayShown: true,
            }),
        })
      },
    )
    // Value: protects=the step mark and the event buttons' text keep a contrast of at least 4.5:1 against the editor background in the four supported themes' variable sets, and the mark keeps its non-color cue; fails_when=a theme's link or button color falls below 4.5:1, or the cue is color alone; why_new=Cycle 0051 AC14; seam=the four themes' variable sets (fixtures); no_claim=installed themes (N51 (f) covers two per host)
    await regionTwoCase(
      "the step mark and the event buttons' text keep a contrast of at least 4.5:1 against the editor background in the four su",
      async () => {
        await publish(regionTwoAt(3))
        await publish(regionTwoAt(4))
        const themeContrast = await page.evaluate(() => {
          const sets = {
            dark: { editor: '#1f1f1f', link: '#4daafc', button: '#cccccc' },
            light: { editor: '#ffffff', link: '#005fb8', button: '#3b3b3b' },
            highContrastDark: {
              editor: '#000000',
              link: '#21a6ff',
              button: '#ffffff',
            },
            highContrastLight: {
              editor: '#ffffff',
              link: '#0f4a85',
              button: '#292929',
            },
          }
          /** Gives the relative luminance of a CSS color the page computed. */
          const luminance = (color) => {
            const [red, green, blue] = color
              .match(/\d+(\.\d+)?/g)
              .slice(0, 3)
              .map((value) => Number(value) / 255)
              .map((value) =>
                value <= 0.03928
                  ? value / 12.92
                  : ((value + 0.055) / 1.055) ** 2.4,
              )
            return 0.2126 * red + 0.7152 * green + 0.0722 * blue
          }
          const ratio = (first, second) => {
            const [lighter, darker] = [
              luminance(first),
              luminance(second),
            ].sort((a, b) => b - a)
            return (lighter + 0.05) / (darker + 0.05)
          }
          const root = document.documentElement
          const results = {}
          for (const [name, set] of Object.entries(sets)) {
            root.style.setProperty('--vscode-editor-background', set.editor)
            root.style.setProperty('--vscode-textLink-foreground', set.link)
            root.style.setProperty(
              '--vscode-button-secondaryForeground',
              set.button,
            )
            const label = document.querySelector(
              '#node-learning-sequence text.current-step',
            )
            // The page's background is the root's (`:root`), which the body shows through.
            const background = getComputedStyle(root).backgroundColor
            results[name] = {
              mark:
                Math.round(
                  ratio(getComputedStyle(label).fill, background) * 10,
                ) / 10,
              eventButton:
                Math.round(
                  ratio(
                    getComputedStyle(document.getElementById('previous-event'))
                      .color,
                    background,
                  ) * 10,
                ) / 10,
              underline:
                getComputedStyle(label).textDecorationLine.includes(
                  'underline',
                ),
            }
          }
          for (const variable of [
            '--vscode-editor-background',
            '--vscode-textLink-foreground',
            '--vscode-button-secondaryForeground',
          ])
            root.style.removeProperty(variable)
          return results
        })
        cases.push({
          name: 'the step mark and the event buttons keep a contrast of at least 4.5:1 in the four themes’ variable sets, and the mark keeps its underline',
          actual: themeContrast,
          passed: Object.values(themeContrast).every(
            (reading) =>
              reading.mark >= 4.5 &&
              reading.eventButton >= 4.5 &&
              reading.underline,
          ),
        })
      },
    )
    // Value: protects=5A's reopen for a paused test replay and a paused browser replay keeps the control the summary held and its reading position (DS-E); fails_when=the reopen drops the focus on the body, moves it, or scrolls the summary; why_new=Cycle 0051 AC5; seam=leavePane and returnToPane as the host's hide and Show Learning Summary; no_claim=the hosts' own hide and focus (N51 (c))
    await regionTwoCase(
      "5A's reopen for a paused test replay and a paused browser replay keeps the control the summary held and its reading posi",
      async () => {
        for (const [family, message, control] of [
          [
            'test',
            () => regionTwoAt(2),
            '#node-learning-steps-details > summary',
          ],
          ['browser', () => browserReplayAt(), '#playback-options > summary'],
        ]) {
          // Arrange
          await freshPane('context', { width: 420, height: 500 })
          await publish(message())
          await page.locator(control).focus()
          const before = await page.evaluate(() => ({
            scroll: Math.round(scrollY),
          }))
          const focusBefore = await focusName()
          // Act
          await leavePane()
          await returnToPane()
          const after = await page.evaluate(() => ({
            scroll: Math.round(scrollY),
          }))
          const focusAfter = await focusName()
          // Assert
          cases.push({
            name: `5A’s reopen of a paused ${family} replay’s summary gives the keyboard back to the control it held and keeps the reading position`,
            actual: { before, after, focusBefore, focusAfter },
            passed:
              focusAfter === focusBefore &&
              focusAfter !== 'body' &&
              after.scroll === before.scroll,
          })
        }
      },
    )
    // Value: protects=the summary's focus fallback on reopen (DS-E): with no control held before (the first open) the title heading takes the focus, and a held control gone at the reopen (Inspect hidden after playback moved to a stop) gives it to the moment block's step heading, both without scrolling; fails_when=the focus rests on the body, or the reopen scrolls; why_new=Cycle 0051 AC5: the removed transport was the last resort; seam=leavePane and returnToPane; no_claim=the hosts' focus timing (N51 (c))
    await regionTwoCase(
      "the summary's focus fallback on reopen (DS-E): with no control held before (the first open) the title heading takes the ",
      async () => {
        await freshPane('context', { width: 420, height: 500 })
        await publish(regionTwoAt(2))
        await returnToPane()
        const firstOpenFocus = await focusName()
        await freshPane('context', { width: 420, height: 500 })
        await publish(
          regionTwoAt(2, {
            nodeHistoryPosition: {
              ...regionTwoAt(2).nodeHistoryPosition,
              nativeValuesUninspected: true,
            },
          }),
        )
        await page.locator('#node-history-inspect').focus()
        const heldControl = await focusName()
        await leavePane()
        await publish(regionTwoAt(4))
        const scrollAtReopen = await page.evaluate(() => Math.round(scrollY))
        await returnToPane()
        const goneControlFocus = await focusName()
        const scrollAfterReopen = await page.evaluate(() => Math.round(scrollY))
        cases.push({
          name: 'the reopened summary focuses its title heading with no control held before, and the step heading when the held Inspect is gone',
          actual: {
            firstOpenFocus,
            heldControl,
            goneControlFocus,
            scrollAtReopen,
            scrollAfterReopen,
          },
          passed:
            firstOpenFocus === 'title' &&
            heldControl === 'node-history-inspect' &&
            goneControlFocus === 'node-history-step-heading' &&
            scrollAfterReopen === scrollAtReopen,
        })
      },
    )
    // Value: protects=the bottom panel during a test replay shows the shared transport alone (DS-D): no Saved studies, no Observed moments, no copy of the test replay section, with its event steps and 5A's Learning summary button; fails_when=the panel draws a second working copy of the Study pane or misses the transport; why_new=Cycle 0051 task 7 (AC4), the entry audit's finding; seam=none; no_claim=the panel's title (host tests)
    await regionTwoCase(
      'the bottom panel during a test replay shows the shared transport alone (DS-D): no Saved studies, no Observed moments, no',
      async () => {
        await freshPane('moments', { width: 1200, height: 260 })
        await publish(regionTwoAt(2, { playbackPanelVisible: true }))
        const bottomPanel = await page.evaluate(() => ({
          transport: document
            .getElementById('recording-transport')
            .checkVisibility(),
          eventSteps: document
            .getElementById('playback-events')
            .checkVisibility(),
          learningSummaryButton: document
            .getElementById('show-learning-summary')
            .checkVisibility(),
          savedStudies: document
            .getElementById('saved-studies')
            .checkVisibility(),
          observedMoments: document
            .getElementById('observed-moments')
            .checkVisibility(),
          sectionHeight: Math.round(
            document.getElementById('node-history').getBoundingClientRect()
              .height,
          ),
          header: document.querySelector('.learning-header').checkVisibility(),
        }))
        cases.push({
          name: 'during a test replay the bottom panel shows only the shared transport, with its event steps and the Learning summary button',
          actual: bottomPanel,
          passed:
            JSON.stringify(bottomPanel) ===
            JSON.stringify({
              transport: true,
              eventSteps: true,
              learningSummaryButton: true,
              savedStudies: false,
              observedMoments: false,
              sectionHeight: 0,
              header: false,
            }),
        })
      },
    )
    // Value: protects=5A's Learning summary button in the bottom panel: labelled Learning summary with the accessible name Show learning summary, outside the status line's live region, and its press asks the host to show the summary; fails_when=the button is missing, sits in the live region, or sends another action; why_new=Cycle 0051 DS-E (AC5); seam=none; no_claim=the host's Show Learning Summary (host tests)
    await regionTwoCase(
      "5A's Learning summary button in the bottom panel: labelled Learning summary with the accessible name Show learning summa",
      async () => {
        // The group opens its own bottom panel with a test replay in it.
        await freshPane('moments', { width: 1200, height: 260 })
        await publish(regionTwoAt(2, { playbackPanelVisible: true }))
        await clearSent()
        await page.locator('#show-learning-summary').click()
        const learningSummaryButton = await page.evaluate(() => {
          const button = document.getElementById('show-learning-summary')
          return {
            label: button.textContent,
            name: button.getAttribute('aria-label'),
            tooltip: button.title,
            inLiveRegion: Boolean(button.closest('[role=status],[aria-live]')),
            sent: window.sent
              .filter((message) => message.type === 'action')
              .map((message) => message.action),
          }
        })
        cases.push({
          name: 'the bottom panel’s Learning summary button is named Show learning summary, stands outside the status line’s live region and asks the host to show the summary',
          actual: learningSummaryButton,
          passed:
            JSON.stringify(learningSummaryButton) ===
            JSON.stringify({
              label: 'Learning summary',
              name: 'Show learning summary',
              tooltip: 'Show learning summary',
              inLiveRegion: false,
              sent: ['focus-context'],
            }),
        })
      },
    )
    // Value: protects=a browser replay's transport in the bottom panel is today's controls plus the Learning summary button, in a closed list; fails_when=any other browser control changes; why_new=Cycle 0051 AC3; seam=none; no_claim=native layout
    await regionTwoCase(
      "a browser replay's transport in the bottom panel is today's controls plus the Learning summary button, in a closed list",
      async () => {
        await publish(browserReplayAt({ playbackPanelVisible: true }))
        const browserPanelControls = await transportControls()
        cases.push({
          name: 'a browser replay’s transport in the bottom panel is its controls plus the Learning summary button',
          actual: browserPanelControls,
          passed:
            JSON.stringify(browserPanelControls) ===
            JSON.stringify([
              'Keyboard shortcuts',
              'Replay from start',
              'previous-moment',
              'playback-toggle',
              'next-moment',
              'playhead',
              'Playback details',
              'show-learning-summary',
            ]),
        })
      },
    )
    /** Reads what the summary's figures show now: each figure's line, its lit rows or steps, and which of them say so to assistive technology. */
    const shownFigures = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('.replay-figure'), (figure) => {
          const parts = Array.from(
            figure.querySelectorAll('[data-figure-part]'),
          )
          return {
            now: figure.querySelector('.figure-now')?.textContent,
            lit: parts.flatMap((part, index) =>
              part.classList.contains('figure-lit') ? [index] : [],
            ),
            current: parts.flatMap((part, index) =>
              part
                .querySelector('.figure-press')
                .getAttribute('aria-current') === 'step'
                ? [index]
                : [],
            ),
          }
        }),
      )
    /** Names the figure's control that holds the keyboard. */
    const focusedFigureControl = () =>
      page.evaluate(() => {
        const focused = document.activeElement
        return `${focused.closest('.replay-figure')?.dataset.figure}: ${focused.firstChild?.textContent}`
      })
    // Value: protects=the learner who reads recorded values in the summary: by mouse and by keyboard a row or a step moves the one playhead through the page's own message, and both figures stand where the replay stands, forward, back, playing and in a gap; fails_when=a press sends nothing, another event or a message of its own, a row stays lit in a gap, a redraw takes the keyboard's place, or a text is read as markup; why_new=Cycle 0199; seam=the figures' views come from the product's projection of written values; no_claim=how the host answers a press (studyWorkspaceReplayFigures.test.ts) and native themes
    await regionTwoCase(
      'both figures of a saved replay are operated by mouse and keyboard and follow the playhead, also back and in a gap',
      async () => {
        await freshPane('context')
        await page.emulateMedia({ reducedMotion: 'reduce' })
        const at = (sequence, mode = 'paused') => {
          const message = regionTwoAt(sequence, {
            replayFigures: options.replayFigures[sequence],
          })
          return {
            ...message,
            nodeHistoryPlayback: { ...message.nodeHistoryPlayback, mode },
          }
        }
        const press = async (locator, key) => {
          await clearSent()
          if (key) await locator.press(key)
          // Forced: the row the replay stands at is aria-disabled, which the browser CLI would wait for although a learner can press it.
          else await locator.click({ force: true })
          return nodeRequests()
        }
        const table = page.locator('[data-figure=rows-read]')
        const carry = page.locator('[data-figure=month-carried]')
        await publish(at(2))
        const opened = await shownFigures()
        // Act: a value of the second row by mouse, the first row's own button by keyboard, and the row the replay stands at.
        const byMouse = await press(table.locator('tbody td').nth(4))
        const lit = await press(table.locator('.figure-press').first())
        await publish(at(4))
        const atSecond = await shownFigures()
        const byEnter = await press(
          table.locator('.figure-press').first(),
          'Enter',
        )
        const bySpace = await press(
          carry.locator('.figure-press').first(),
          'Space',
        )
        // Playback goes on under the keyboard: a gap, then back to the first stop.
        await publish(at(3, 'playing'))
        const inGap = await shownFigures()
        const heldInGap = await focusedFigureControl()
        const byNext = await press(
          carry.getByRole('button', { name: 'Next' }),
          'Enter',
        )
        await publish(at(2, 'playing'))
        const back = await shownFigures()
        const heldAfterBack = await focusedFigureControl()
        const atFirst = await press(
          carry.getByRole('button', { name: 'Back' }),
          'Enter',
        )
        const drawn = await page.evaluate(() => {
          const figure = document.querySelector('[data-figure=rows-read]')
          return {
            gap: figure.querySelector('.figure-gap').textContent,
            changed: figure.querySelector('.figure-changed').textContent,
            legend: figure.querySelector(':scope > small').textContent,
            markup: document.querySelectorAll('#node-learning-figures img')
              .length,
            point: figure.querySelector('figcaption p').textContent,
            notice: document.querySelector('[data-figure=hot-code] .muted')
              .textContent,
            // One row with words of the chat, one without.
            rowNames: Array.from(
              figure.querySelectorAll('.figure-press'),
              (rowPress) => rowPress.textContent,
            ),
            moving: Array.from(
              document.querySelectorAll('#node-learning-figures *'),
            ).filter((element) => {
              const style = getComputedStyle(element)
              return (
                style.transitionDuration !== '0s' ||
                style.animationName !== 'none'
              )
            }).length,
          }
        })
        await page.emulateMedia({ reducedMotion: null })
        const actual = {
          opened,
          byMouse,
          lit,
          atSecond,
          byEnter,
          bySpace,
          inGap,
          heldInGap,
          byNext,
          back,
          heldAfterBack,
          atFirst,
          drawn,
        }
        const standing = (row, step, index) => [
          { now: row, lit: index, current: index },
          { now: step, lit: index, current: index },
          { lit: [], current: [] },
        ]
        const event = (sequence) => [{ type: 'node-history-event', sequence }]
        cases.push({
          name: 'a value, a row, a step and Next of a replay’s two figures select their events by mouse, Enter and Space; the figures follow the replay, light no row in a gap and keep the keyboard’s place',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              opened: standing('At row 1 of 2', 'At step 1 of 2', [0]),
              byMouse: event(4),
              lit: [],
              atSecond: standing('At row 2 of 2', 'At step 2 of 2', [1]),
              byEnter: event(2),
              bySpace: event(2),
              inGap: standing(
                'Not recorded at this moment · after row 1',
                'Not recorded at this moment · after step 1',
                [],
              ),
              heldInGap: 'month-carried: Asked for',
              byNext: event(4),
              back: standing('At row 1 of 2', 'At step 1 of 2', [0]),
              heldAfterBack: 'month-carried: Next',
              atFirst: [],
              drawn: {
                gap: 'Not recorded at this moment',
                changed: '12 (changed)',
                legend:
                  'Values come from the recording. Press a row to move the replay there. Bold: a recorded change since the row above, in the same function.',
                markup: 0,
                point: 'Twelve rows come back, <img src=x> in none.',
                notice: 'Flame Graph: this figure needs a newer Codebook.',
                rowNames: [
                  'before the query 0.30 s · book.ts:12',
                  '0.60 s · book.ts:18',
                ],
                moving: 0,
              },
            }),
        })
      },
    )
    // Value: protects=the learner whose summary is a narrow column: the page never scrolls sideways, and a table wider than the column is reached by the keyboard; fails_when=a figure widens the page, a wide table is no tab stop or loses its first column while it scrolls, or a press target is lower than 24 px; why_new=Cycle 0199; seam=the views come from the product's projection; no_claim=native widths and themes
    await regionTwoCase(
      'the figures of a saved replay fit a summary of 300, 400 and 480 px',
      async () => {
        await freshPane('context')
        const layouts = []
        for (const width of [300, 400, 480]) {
          await page.setViewportSize({ width, height: 900 })
          await publish(
            regionTwoAt(4, { replayFigures: options.replayFigures[4] }),
          )
          // The table's place in the tab order is measured in the frame after its size changed.
          await page.waitForFunction(() => {
            const scroller = document.querySelector('.figure-scroll')
            return (
              scroller.scrollWidth > scroller.clientWidth ===
              scroller.hasAttribute('tabindex')
            )
          })
          layouts.push(
            await page.evaluate(() => {
              const scroller = document.querySelector('.figure-scroll')
              scroller.scrollLeft = 1000
              const head = scroller.querySelector('tbody th')
              const layout = {
                pageOverflowPx:
                  document.documentElement.scrollWidth - window.innerWidth,
                isTableCut: scroller.scrollWidth > scroller.clientWidth,
                isTabStop: scroller.tabIndex === 0,
                firstColumnShift: Math.round(
                  head.getBoundingClientRect().left -
                    scroller.getBoundingClientRect().left,
                ),
                lowestPressPx: Math.min(
                  ...Array.from(
                    document.querySelectorAll('.replay-figure button'),
                    (button) =>
                      Math.floor(button.getBoundingClientRect().height),
                  ),
                ),
              }
              scroller.scrollLeft = 0
              return layout
            }),
          )
          await page.locator('#node-learning-figures').screenshot({
            path: `${options.output}/replay-figures-${width}.png`,
          })
        }
        cases.push({
          name: 'a replay’s figures fit a summary of 300, 400 and 480 px: a wider table scrolls under its first column and is a tab stop',
          actual: layouts,
          passed:
            layouts.every(
              (layout) =>
                layout.pageOverflowPx <= 0 &&
                layout.isTableCut === layout.isTabStop &&
                Math.abs(layout.firstColumnShift) <= 1 &&
                layout.lowestPressPx >= 24,
            ) && layouts[0].isTableCut,
        })
      },
    )
    // Value: protects=the learner whose chat saves the explanation again while the keyboard stands in a figure, in the pane or away in the chat: the keyboard and the table's scroll position stay where they were; fails_when=the return gives the focus to the title, a focus is placed while the pane is away, or a figure that did not change is drawn again and loses its scroll position; why_new=review of 0.2.196: the figures read document.activeElement, which is the page body once the editor took the focus; seam=leavePane and returnToPane, the figures' views from the product's projection; no_claim=the hosts' own focus events
    await regionTwoCase(
      'a figure keeps the keyboard’s place when a chat saves the figures again',
      async () => {
        /** A Study message at the first stop with the figures a chat saved in place of the ones shown, in their new order. */
        const savedAgain = (order, changes = {}) => {
          const { figures, states } = options.replayFigures[2]
          return regionTwoAt(2, {
            replayFigures: {
              figures: order.map((index) => ({
                ...figures[index],
                ...changes[index],
              })),
              states: order.map((index) => states[index]),
            },
          })
        }
        /** Reads where the keyboard stands and how the table is drawn. */
        const tableState = () =>
          page.evaluate(() => {
            const scroller = document.querySelector('.figure-scroll')
            return {
              title: document.querySelector('[data-figure=rows-read] strong')
                .textContent,
              isFocused: document.activeElement === scroller,
              isSameTable: scroller === window.tableBefore,
              scrollLeft: scroller.scrollLeft,
            }
          })
        // Arrange: the keyboard on a row, then the learner goes to the chat, which saves twice.
        await freshPane('context', { width: 320, height: 900 })
        await publish(savedAgain([0, 1, 2]))
        await page
          .locator('[data-figure=rows-read] .figure-press')
          .first()
          .focus()
        await leavePane()
        // Act
        await publish(savedAgain([0, 1, 2], { 0: { title: 'First again' } }))
        await publish(savedAgain([0, 1, 2], { 0: { title: 'Second again' } }))
        const whileAway = await focusName()
        await returnToPane()
        const afterReturn = await focusedFigureControl()
        // Arrange: the keyboard on the table's scroller, which the learner scrolled, in the pane.
        await page.locator('.figure-scroll[tabindex]').focus()
        await page.evaluate(() => {
          window.tableBefore = document.querySelector('.figure-scroll')
          window.tableBefore.scrollLeft = 80
        })
        // Act
        const second = { title: 'Second again' }
        await publish(
          savedAgain([0, 1, 2], { 0: second, 1: { title: 'The month' } }),
        )
        const afterOtherChanged = await tableState()
        await publish(savedAgain([1, 0, 2], { 0: second }))
        const afterMoved = await tableState()
        await publish(savedAgain([1, 0, 2], { 0: { title: 'Third again' } }))
        const afterChanged = await tableState()
        const [column] = options.replayFigures[2].figures[0].columns
        await publish(
          savedAgain([1, 0, 2], {
            0: {
              columns: [column],
              rows: options.replayFigures[2].figures[0].rows.map((row) => ({
                ...row,
                cells: row.cells.slice(0, 1),
              })),
            },
          }),
        )
        const afterItFits = await focusedFigureControl()
        // Assert
        const actual = {
          whileAway,
          afterReturn,
          afterOtherChanged,
          afterMoved,
          afterChanged,
          afterItFits,
        }
        cases.push({
          name: 'a row and a scrolled table of a replay’s figures keep the keyboard and the scroll position when a chat saves the figures again, also while the learner is in the chat; nothing takes the focus until the learner returns',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              whileAway: 'body',
              afterReturn: 'rows-read: before the query',
              afterOtherChanged: {
                title: 'Second again',
                isFocused: true,
                isSameTable: true,
                scrollLeft: 80,
              },
              afterMoved: {
                title: 'Second again',
                isFocused: true,
                isSameTable: true,
                scrollLeft: 80,
              },
              afterChanged: {
                title: 'Third again',
                isFocused: true,
                isSameTable: false,
                scrollLeft: 80,
              },
              afterItFits: 'rows-read: before the query',
            }),
        })
      },
    )
    // Value: protects=the learner who reads a table wider than the summary in a high contrast theme, or with the older Light+ colours: the first column covers the values that scroll under it, also under the pointer, and the small text of the lit row can be read; fails_when=a hovered row takes the theme's translucent hover colour alone, or the lit row's muted text falls below 4.5:1; why_new=review of 0.2.196 (3.86:1 in Light+); seam=the variable sets of three of VS Code's default themes; no_claim=installed themes
    await regionTwoCase(
      'a figure’s first column covers the values under it in high contrast, and a lit row’s small text can be read in Light+',
      async () => {
        /** Shows the figures at the first stop, whose row is lit, with the given colours of the editor. */
        const showWith = async (colours) => {
          await freshPane('context', { width: 320, height: 900 })
          await page.evaluate((colours) => {
            for (const [name, colour] of Object.entries(colours))
              document.documentElement.style.setProperty(
                `--vscode-${name}`,
                colour,
              )
          }, colours)
          await publish(
            regionTwoAt(2, { replayFigures: options.replayFigures[2] }),
          )
        }
        /** Reads the pixels painted in a part of the viewport: red, green, blue and alpha of each. */
        const paintedIn = async (clip) => {
          const picture = await page.screenshot({ clip })
          return page.evaluate(async (encoded) => {
            const bytes = Uint8Array.from(atob(encoded), (character) =>
              character.charCodeAt(0),
            )
            const image = await createImageBitmap(new Blob([bytes]))
            const canvas = document.createElement('canvas')
            canvas.width = image.width
            canvas.height = image.height
            const context = canvas.getContext('2d')
            context.drawImage(image, 0, 0)
            return Array.from(
              context.getImageData(0, 0, image.width, image.height).data,
            )
          }, picture.toString('base64'))
        }
        /** Reads the second row's first column under the pointer, inside its borders, with the table scrolled by `left` px. */
        const hoveredFirstColumn = async (left) => {
          const head = page.locator('[data-figure=rows-read] tbody th').nth(1)
          await page.evaluate((left) => {
            document.querySelector('.figure-scroll').scrollLeft = left
          }, left)
          await head.hover()
          const box = await head.boundingBox()
          return paintedIn({
            x: Math.ceil(box.x) + 2,
            y: Math.ceil(box.y) + 2,
            width: Math.floor(box.width) - 6,
            height: Math.floor(box.height) - 6,
          })
        }
        // Act: the default high contrast themes. The largest difference of a colour channel is what shows through; an edge of a letter may be smoothed otherwise after a scroll.
        const shinesThrough = {}
        for (const [theme, colours] of Object.entries({
          highContrastDark: {
            'editor-background': '#000000',
            foreground: '#ffffff',
            descriptionForeground: 'rgba(255,255,255,0.7)',
            'list-hoverBackground': 'rgba(255,255,255,0.1)',
          },
          highContrastLight: {
            'editor-background': '#ffffff',
            foreground: '#292929',
            descriptionForeground: 'rgba(41,41,41,0.7)',
            'list-hoverBackground': 'rgba(15,74,133,0.1)',
          },
        })) {
          await showWith(colours)
          const unscrolled = await hoveredFirstColumn(0)
          const scrolled = await hoveredFirstColumn(150)
          shinesThrough[theme] = scrolled.reduce(
            (most, value, index) =>
              Math.max(most, Math.abs(value - unscrolled[index])),
            0,
          )
        }
        // Act: Light+, whose focus border colours the lit row.
        await showWith({
          'editor-background': '#ffffff',
          foreground: '#616161',
          descriptionForeground: '#717171',
          focusBorder: '#0090f1',
        })
        /** Gives the relative luminance of a colour by its red, green and blue. */
        const luminance = (channels) => {
          const [red, green, blue] = channels
            .slice(0, 3)
            .map((value) => value / 255)
            .map((value) =>
              value <= 0.03928
                ? value / 12.92
                : ((value + 0.055) / 1.055) ** 2.4,
            )
          return 0.2126 * red + 0.7152 * green + 0.0722 * blue
        }
        /** Gives the contrast of a text to the colour painted in the corner of the cell it stands in. */
        const contrastOf = async (selector) => {
          const text = page.locator(selector).first()
          await text.scrollIntoViewIfNeeded()
          const { colour, corner } = await text.evaluate((element) => {
            const cell = element.closest('th,td').getBoundingClientRect()
            return {
              colour: getComputedStyle(element)
                .color.match(/\d+(\.\d+)?/g)
                .map(Number),
              corner: { x: cell.right - 5, y: cell.bottom - 5 },
            }
          })
          const ground = await paintedIn({ ...corner, width: 1, height: 1 })
          const [darker, lighter] = [luminance(colour), luminance(ground)].sort(
            (one, other) => one - other,
          )
          return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100
        }
        const contrast = {
          time: await contrastOf('tr.figure-lit .figure-press small'),
          gap: await contrastOf('tr.figure-lit .figure-gap'),
        }
        // Assert
        cases.push({
          name: 'in high contrast a hovered row’s first column covers the values scrolled under it, and in Light+ the time and the gap of the lit row have a contrast of at least 4.5:1',
          actual: { shinesThrough, contrast },
          passed:
            shinesThrough.highContrastDark <= 8 &&
            shinesThrough.highContrastLight <= 8 &&
            contrast.time >= 4.5 &&
            contrast.gap >= 4.5,
        })
      },
    )
    // Value: protects=the learner who asks what state a thing is in: the drawing lights the recorded state and the arrow that led there, also when the thing comes back to an earlier state, and nothing in a gap; fails_when=an arrow or a state stays lit after the moment left, the way back up is not drawn, a press on a state moves the replay elsewhere than to its first stop, or the drawing widens a narrow summary; why_new=Cycle 0209; seam=the views come from the product's projection of written values; no_claim=native themes
    await regionTwoCase(
      'a State Machine Replay lights the state and the arrow of the replay’s moment',
      async () => {
        await freshPane('context')
        const showAt = (sequence) =>
          publish(
            regionTwoAt(sequence, {
              replayFigures: options.stateMachine[sequence],
            }),
          )
        const readMachine = () =>
          page.evaluate(() => {
            const figure = document.querySelector('.replay-figure')
            const placesOf = (selector, name) =>
              Array.from(figure.querySelectorAll(selector)).flatMap(
                (element, index) =>
                  element.classList.contains(name) ? [index] : [],
              )
            return {
              litStates: placesOf('.figure-state', 'figure-lit'),
              statesAhead: placesOf('.figure-state', 'figure-ahead'),
              litArrows: Array.from(
                figure.querySelectorAll('.figure-machine svg'),
                (side) => side.querySelectorAll('.figure-lit').length,
              ),
              litEvents: placesOf('li', 'figure-lit'),
              now: figure.querySelector('.figure-now').textContent,
            }
          })
        await showAt(2)
        const atOpen = await readMachine()
        await clearSent()
        await page.locator('.figure-state').nth(2).click()
        const byState = await nodeRequests()
        await showAt(3)
        const inGap = await readMachine()
        // A long state stands whole at its own event; a screen reader finds it there at any moment.
        const readWhole = () =>
          page.evaluate(() =>
            Array.from(document.querySelectorAll('.figure-whole'), (whole) => [
              whole.closest('li').querySelector('.figure-press').textContent,
              whole.textContent,
              whole.getBoundingClientRect().height > 1,
            ]),
          )
        await showAt(4)
        const wholeAtClose = await readWhole()
        // Tall enough that the transport covers nothing of the figure.
        await page.setViewportSize({ width: 300, height: 1600 })
        await page.locator('#node-learning-figures').screenshot({
          path: `${options.output}/state-machine-long-300.png`,
        })
        await page.setViewportSize({ width: 300, height: 900 })
        await showAt(5)
        const wholeLater = await readWhole()
        const backAgain = await readMachine()
        const words = await page.evaluate(() => {
          const drawing = document.querySelector('.figure-machine')
          return {
            isDrawingHidden: drawing.getAttribute('aria-hidden') === 'true',
            tabStops: drawing.querySelectorAll('button, [tabindex]').length,
            changes: Array.from(
              document.querySelectorAll('.figure-change'),
              (change) => change.textContent,
            ),
          }
        })
        const overflows = []
        for (const width of [300, 480]) {
          await page.setViewportSize({ width, height: 900 })
          overflows.push(
            await page.evaluate(
              () => document.documentElement.scrollWidth - window.innerWidth,
            ),
          )
          await page.locator('#node-learning-figures').screenshot({
            path: `${options.output}/state-machine-${width}.png`,
          })
        }
        const actual = {
          atOpen,
          byState,
          inGap,
          wholeAtClose,
          wholeLater,
          backAgain,
          words,
          overflows,
        }
        cases.push({
          name: 'a State Machine Replay lights the state of the replay’s moment and the arrow that led there, down and back up, and none in a gap; a press on a state goes to its first stop, and a long state stands whole at its own event',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              atOpen: {
                litStates: [1],
                statesAhead: [2],
                // The left side holds the ways back up, the right side the ways down.
                litArrows: [0, 1],
                litEvents: [1],
                now: 'At event 2 of 5',
              },
              byState: [{ type: 'node-history-event', sequence: 4 }],
              inGap: {
                litStates: [],
                statesAhead: [2],
                litArrows: [0, 0],
                litEvents: [],
                now: 'Not recorded at this moment · after event 3',
              },
              wholeAtClose: [
                [
                  'server stops 0.40 s · socket.ts:40',
                  "'closed, because the server went away and the phone lost its network'",
                  true,
                ],
              ],
              wholeLater: [
                [
                  'server stops 0.40 s · socket.ts:40',
                  "'closed, because the server went away and the phone lost its network'",
                  false,
                ],
              ],
              backAgain: {
                litStates: [0],
                statesAhead: [],
                litArrows: [1, 0],
                litEvents: [4],
                now: 'At event 5 of 5',
              },
              words: {
                isDrawingHidden: true,
                tabStops: 0,
                changes: [
                  "is 'connecting'",
                  "'connecting' → 'open'",
                  'Not recorded at this moment',
                  "is 'closed, because the server went away a…",
                  "'closed, because the server went away a… → 'connecting'",
                ],
              },
              overflows: [0, 0],
            }),
        })
      },
    )
    // Value: protects=the learner who guesses first: neither the recorded value nor its reason is shown before they chose, both come at once after it, and the guess stays in the page alone; fails_when=the answer stands in the page before the guess, the guess is sent to the host or lost when the replay moves on, the reader loses the keyboard's place, or the recorded moment cannot be reached; why_new=Cycle 0209; seam=the views come from the product's projection of written values; no_claim=what a screen reader says
    await regionTwoCase(
      'a Place Your Bets figure asks before it shows the recorded value',
      async () => {
        await freshPane('context')
        await page.setViewportSize({ width: 300, height: 900 })
        const showAt = (sequence) =>
          publish(
            regionTwoAt(sequence, {
              replayFigures: options.placeYourBets[sequence],
            }),
          )
        const readFigure = () =>
          page.evaluate(() => {
            const figure = document.querySelector('.replay-figure')
            return {
              text: figure.innerText
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean),
              marks: Array.from(
                figure.querySelectorAll('.figure-choices button'),
                (choice) => choice.dataset.mark ?? '',
              ),
              focused: document.activeElement?.firstChild?.textContent,
              isLit: figure.querySelector('.figure-lit') !== null,
            }
          })
        await showAt(1)
        await clearSent()
        const { focused: _, ...before } = await readFigure()
        const choice = page.locator('.figure-choices button')
        await choice.nth(2).press('Enter')
        await showAt(2)
        const wrong = await readFigure()
        const sentByGuess = await page.evaluate(
          () =>
            window.sent.filter((message) => message.type !== 'rendered').length,
        )
        await clearSent()
        await page
          .getByRole('button', { name: /See it in the replay/ })
          .press('Enter')
        const byAnswer = await nodeRequests()
        await showAt(4)
        const isLitThere = (await readFigure()).isLit
        await page.locator('#node-learning-bets').screenshot({
          path: `${options.output}/place-your-bets-300.png`,
        })
        await page.getByRole('button', { name: 'Guess again' }).press('Enter')
        const again = await readFigure()
        await choice.nth(1).click()
        const right = await page.locator('.replay-figure [role=status]')
        const actual = {
          before,
          wrong,
          sentByGuess,
          byAnswer,
          isLitThere,
          again: { marks: again.marks, focused: again.focused },
          right: await right.textContent(),
          overflowPx: await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          ),
        }
        cases.push({
          name: 'a Place Your Bets figure shows neither its answer nor its reason before the guess, both after it, sends no guess, and leads to the recorded moment',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              before: {
                text: [
                  'How many rows come back',
                  'How many rows does the query return?',
                  '0',
                  '6',
                  '12',
                  'Choose an answer first; the recorded one comes after it. Your answer is not saved.',
                ],
                marks: ['', '', ''],
                isLit: false,
              },
              wrong: {
                text: [
                  'How many rows come back',
                  'How many rows does the query return?',
                  '0',
                  '6',
                  'recorded',
                  '12',
                  'your guess',
                  'Not this time. The recording holds 6. The query asks for six rows, not for all.',
                  'See it in the replay',
                  '0.40 s · socket.ts:40',
                  '6',
                  'rows.length',
                  'Guess again',
                  'Choose an answer first; the recorded one comes after it. Your answer is not saved.',
                ],
                marks: ['', 'recorded', 'your guess'],
                focused: '12',
                isLit: false,
              },
              sentByGuess: 0,
              byAnswer: [{ type: 'node-history-event', sequence: 4 }],
              isLitThere: true,
              again: { marks: ['', '', ''], focused: '0' },
              right:
                'Right. The recording holds 6. The query asks for six rows, not for all.',
              overflowPx: 0,
            }),
        })
      },
    )
    /** Reads the parts of the summary the learner sees, in the order of the page, and what else of it is told. */
    const askingPane = (pane) =>
      page.evaluate((prefix) => {
        const ids = [
          `${prefix}-question`,
          `${prefix}-bets`,
          `${prefix}-summary`,
          `${prefix}-sequence`,
          `${prefix}-figures`,
          'node-learning-steps-details',
          'node-history-step-heading',
          'node-history-position',
          'node-history-explanation',
          'node-step',
          'node-history-events-details',
          'learning-step',
          'interpretation-section',
          'later-annotations',
        ]
        const shown = [
          ...ids.map((id) => document.getElementById(id)),
          ...document.querySelectorAll('[data-action=show-explanation]'),
        ].filter(
          (element) =>
            element.checkVisibility() &&
            (element.textContent !== '' || element.childElementCount > 0),
        )
        const { activeElement } = document
        return {
          parts: shown
            .sort((a, b) =>
              a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
                ? -1
                : 1,
            )
            .map((element) => element.id || element.textContent),
          figures: Array.from(document.querySelectorAll('.replay-figure'))
            .filter((figure) => figure.checkVisibility())
            .map((figure) => figure.dataset.figure),
          told: document.getElementById('explanation-status').textContent,
          focused:
            activeElement === document.body
              ? ''
              : activeElement.id || activeElement.firstChild?.textContent,
        }
      }, pane)
    /** Gives the actions the pane asked the host for. */
    const askedActions = () =>
      page.evaluate(() =>
        window.sent
          .filter(({ type }) => type === 'action')
          .map(({ action }) => action),
      )
    // Value: protects=the learner who asked to guess first: until they answered, nothing in the summary tells the recorded value, and then the explanation opens without moving what they read; fails_when=the summary, a step, another figure or the event list stands open beside a question, the first of two answers opens it, the page jumps or the keyboard moves at the last one, or a screen reader hears another order than the page shows; why_new=Cycle 0213, seen natively in Cursor: summary and sequence told the answer above the question; seam=the views come from the product's projection of written values, the host's answers are published by hand; no_claim=where the replay opens (studyWorkspaceHeldExplanation.test.ts)
    await regionTwoCase(
      'an explanation that asks first waits behind its questions',
      async () => {
        await freshPane('context')
        await page.setViewportSize({ width: 300, height: 900 })
        const showAt = (sequence, explanationHeld) =>
          publish(
            regionTwoAt(sequence, {
              replayFigures: options.asking[sequence],
              ...(explanationHeld ? { explanationHeld } : {}),
            }),
          )
        await showAt(4, true)
        await clearSent()
        const held = await askingPane('node-learning')
        const spoken = await page.locator('#node-history').ariaSnapshot()
        await page.screenshot({
          path: `${options.output}/held-explanation-300.png`,
        })
        const question = page.locator('.replay-figure .figure-choices')
        await question.nth(0).locator('button').nth(1).press('Enter')
        const afterFirst = await askedActions()
        const last = question.nth(1).locator('button').nth(0)
        await last.press('Enter')
        const afterLast = await askedActions()
        const topBefore = (await last.boundingBox()).y
        await showAt(4, false)
        const topAfter = (await last.boundingBox()).y
        const open = await askingPane('node-learning')
        await page.screenshot({
          path: `${options.output}/opened-explanation-300.png`,
        })
        const actual = {
          held,
          isToldEarly: [
            'reads the rows',
            'Read the rows',
            'The query reads',
            'All six come',
            'Events (5)',
          ].filter((words) => spoken.includes(words)),
          isQuestionBeforeControl:
            spoken.indexOf('How many rows does the query return?') <
              spoken.indexOf('Show the explanation') &&
            spoken.indexOf('Which month comes first?') <
              spoken.indexOf('Show the explanation'),
          afterFirst,
          afterLast,
          movedPx: Math.round(topAfter - topBefore),
          open,
          overflowPx: await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          ),
        }
        cases.push({
          name: 'an explanation that asks shows its questions alone, for a screen reader too, opens by itself after the last answer and moves neither the page nor the keyboard',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              held: {
                parts: [
                  'node-learning-question',
                  'node-learning-bets',
                  'Show the explanation',
                  'node-history-position',
                ],
                figures: ['rows', 'order'],
                told: '',
                focused: '',
              },
              isToldEarly: [],
              isQuestionBeforeControl: true,
              afterFirst: [],
              afterLast: ['show-explanation'],
              movedPx: 0,
              open: {
                parts: [
                  'node-learning-question',
                  'node-learning-bets',
                  'node-learning-summary',
                  'node-learning-figures',
                  'node-learning-sequence',
                  'node-history-step-heading',
                  'node-history-position',
                  'node-history-explanation',
                  'node-step',
                  'node-learning-steps-details',
                  'node-history-events-details',
                ],
                figures: ['rows', 'order', 'reads'],
                told: 'The explanation is open below.',
                focused: "'Dec'",
              },
              overflowPx: 0,
            }),
        })
      },
    )
    // Value: protects=the learner who does not want to guess, and the one whose chat adds a question while they read; fails_when=the explanation needs more than one press, the press loses the keyboard, a new question leaves the keyboard inside a hidden part, or a replay without a question is announced as opened; why_new=Cycle 0213; seam=the host's answers are published by hand; no_claim=what a screen reader says
    await regionTwoCase(
      'one press shows an explanation that waits, and the keyboard goes along',
      async () => {
        await freshPane('context')
        const control = page.getByRole('button', {
          name: 'Show the explanation',
        })
        await publish(
          regionTwoAt(1, {
            replayFigures: options.asking[1],
            explanationHeld: true,
          }),
        )
        await clearSent()
        await control.press('Enter')
        const asked = await askedActions()
        await publish(regionTwoAt(1, { replayFigures: options.asking[1] }))
        const byPress = await askingPane('node-learning')
        const region = await page.evaluate(() => {
          const explanation = document.getElementById(
            'node-learning-explanation',
          )
          return [
            explanation.getAttribute('role'),
            explanation.getAttribute('aria-label'),
          ]
        })
        await page.locator('#node-learning-steps-summary').focus()
        await publish(
          regionTwoAt(1, {
            replayFigures: options.asking[1],
            explanationHeld: true,
          }),
        )
        const byNewQuestion = await askingPane('node-learning')
        await publish(regionTwoAt(1))
        const withoutQuestion = await askingPane('node-learning')
        const actual = {
          asked,
          byPress: [byPress.focused, byPress.told],
          region,
          byNewQuestion: [byNewQuestion.focused, byNewQuestion.told],
          withoutQuestion: [
            withoutQuestion.told,
            withoutQuestion.parts.includes('node-learning-summary'),
            withoutQuestion.parts.includes('node-learning-bets'),
          ],
        }
        cases.push({
          name: 'one press opens an explanation that waits and takes the keyboard there, a new question takes it back to that control, and a replay without a question says nothing of it',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              asked: ['show-explanation'],
              byPress: [
                'node-learning-explanation',
                'The explanation is open below.',
              ],
              region: ['region', 'Explanation'],
              byNewQuestion: ['Show the explanation', ''],
              withoutQuestion: ['', true, false],
            }),
        })
      },
    )
    // Value: protects=the learner of a browser recording, whose summary has parts of its own: the step's block, the agent's interpretation and the notes added later; fails_when=one of them stands open beside the question; why_new=Cycle 0213; seam=the views come from the product's projection of written values
    await regionTwoCase(
      'the explanation of a browser recording waits behind its question',
      async () => {
        await freshPane('context', { width: 300, height: 900 })
        const showRecording = (extra) => {
          const message = browserReplayAt({
            replayFigures: options.asking[4],
            ...extra,
          })
          message.recording.learningSummary = {
            content: {
              ...c51Content,
              steps: c51Content.steps.map(({ reference: _, ...step }) => step),
            },
            positions: [{ stepId: 'rows', elapsedMs: 5000 }],
          }
          message.recording.shownStepId = 'rows'
          message.recording.laterInterpretations = [
            { text: 'Six rows came back.', availableMs: null },
          ]
          return publish(message)
        }
        await showRecording({ explanationHeld: true })
        await clearSent()
        const held = await askingPane('learning')
        for (const figure of [0, 1])
          await page
            .locator('#learning-bets .figure-choices')
            .nth(figure)
            .locator('button')
            .first()
            .click()
        const asked = await askedActions()
        await showRecording({})
        const open = await askingPane('learning')
        // The empty place of another kind of replay stands in this pane too.
        const ownParts = ({ parts }) =>
          parts.filter((part) => !part.startsWith('node-history'))
        const actual = { held: ownParts(held), asked, open: ownParts(open) }
        cases.push({
          name: 'the summary, steps, interpretations and later notes of a browser recording wait behind its questions',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              held: [
                'learning-question',
                'learning-bets',
                'Show the explanation',
              ],
              asked: ['show-explanation'],
              open: [
                'learning-question',
                'learning-bets',
                'learning-summary',
                'learning-figures',
                'learning-sequence',
                'learning-step',
                'interpretation-section',
                'later-annotations',
              ],
            }),
        })
      },
    )
    // Value: protects=the learner who compares a failure with the good way: a button shows the other scenario without moving the replay, and the figure turns to the scenario the replay comes to; fails_when=both scenarios are shown at once, a button moves the replay, the figure stays at a scenario the replay left, or the keyboard's place is lost when it turns; why_new=Cycle 0209; seam=the views come from the product's projection of written values; no_claim=native themes
    await regionTwoCase(
      'a Scenario Switch shows one scenario at a time and follows the replay',
      async () => {
        await freshPane('context')
        await page.setViewportSize({ width: 300, height: 900 })
        const showAt = (sequence, view = sequence) =>
          publish(
            regionTwoAt(sequence, {
              replayFigures: options.scenarioSwitch[view],
            }),
          )
        const readFigure = () =>
          page.evaluate(() => {
            const figure = document.querySelector('.replay-figure')
            const items = Array.from(figure.querySelectorAll('li')).filter(
              (item) => item.getClientRects().length > 0,
            )
            return {
              pressed: figure.querySelector(
                '.figure-scenarios [aria-pressed=true]',
              ).textContent,
              given: Array.from(figure.querySelectorAll('code'))
                .filter((given) => given.getClientRects().length > 0)
                .map((given) => given.textContent),
              lines: items.map(
                (item) =>
                  item.querySelector('.figure-value, .figure-gap')?.textContent,
              ),
              lit: items.flatMap((item, index) =>
                item.classList.contains('figure-lit') ? [index] : [],
              ),
              now: figure.querySelector('.figure-now').textContent,
              focused: document.activeElement?.firstChild?.textContent,
            }
          })
        await showAt(2)
        const { focused: _, ...first } = await readFigure()
        await clearSent()
        await page
          .getByRole('button', { name: 'nobody has this name' })
          .press('Enter')
        const byButton = await nodeRequests()
        await showAt(2)
        // The same moment is shown again, as after a hidden pane: the reader's choice stays.
        await showAt(2, 'again')
        await showAt(2)
        const turned = await readFigure()
        // The keyboard stands on a line of the scenario the replay then leaves.
        await page.getByRole('button', { name: 'user exists' }).click()
        await page.getByRole('button', { name: /asks for the user/ }).focus()
        await showAt(4)
        const followed = await readFigure()
        await showAt(5)
        await clearSent()
        await page
          .getByRole('button', { name: /asks for the user/ })
          .press('Enter')
        const byLine = await nodeRequests()
        await page.locator('#node-learning-figures').screenshot({
          path: `${options.output}/scenario-switch-300.png`,
        })
        const actual = {
          first,
          byButton,
          turned,
          followed,
          byLine,
          overflowPx: await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          ),
        }
        cases.push({
          name: 'a Scenario Switch shows the scenario the reader or the replay turns to, tells a line without a stop, moves nothing by itself and keeps the keyboard’s place',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              first: {
                pressed: 'user exists',
                given: ["name = 'ada'"],
                lines: [
                  "'ada'",
                  'true (another value than in another scenario)',
                ],
                lit: [1],
                now: 'At line 2 of “user exists”',
              },
              byButton: [],
              turned: {
                pressed: 'nobody has this name',
                given: ["name = 'bob'"],
                lines: ["'bob'", 'No stop was recorded here'],
                lit: [],
                now: 'At line 2 of “user exists”',
                focused: 'nobody has this name',
              },
              followed: {
                pressed: 'nobody has this name',
                given: ["name = 'bob'"],
                lines: ["'bob'", 'No stop was recorded here'],
                lit: [0],
                now: 'At line 1 of “nobody has this name”',
                focused: 'nobody has this name',
              },
              byLine: [{ type: 'node-history-event', sequence: 4 }],
              overflowPx: 0,
            }),
        })
      },
    )
    // Value: protects=the learner who reads what calls do to one thing: the operations and the states stand in one column, the state of the replay's moment is lit, and a press on it moves the replay; fails_when=a new member is told by its weight alone, a state behind a gap looks as if its call had changed nothing, a state without a record looks empty, or long members widen a narrow summary; why_new=Cycle 0209; seam=the views come from the product's projection of written values; no_claim=native themes
    await regionTwoCase(
      'a 動作イメージ figure stands at the replay’s moment and leads to each state',
      async () => {
        await freshPane('context')
        await page.setViewportSize({ width: 300, height: 900 })
        await publish(
          regionTwoAt(4, { replayFigures: options.operationStateChain[4] }),
        )
        const drawn = await page.evaluate(() => {
          const figure = document.querySelector('.replay-figure')
          return {
            now: figure.querySelector('.figure-now').textContent,
            lit: Array.from(figure.querySelectorAll('li')).map((item) =>
              item.classList.contains('figure-lit'),
            ),
            states: Array.from(
              figure.querySelectorAll('.figure-chips'),
              (chips) => Array.from(chips.children, (chip) => chip.textContent),
            ),
            operations: Array.from(
              figure.querySelectorAll('.figure-press'),
              (press) => press.textContent,
            ),
            notCompared: Array.from(
              figure.querySelectorAll('li > small'),
              (sentence) => sentence.textContent,
            ),
            overflowPx:
              document.documentElement.scrollWidth - window.innerWidth,
          }
        })
        await clearSent()
        await page
          .locator('.figure-chips')
          .nth(1)
          .click({ position: { x: 4, y: 4 } })
        const byState = await nodeRequests()
        await page.locator('#node-learning-figures').screenshot({
          path: `${options.output}/operation-state-chain-300.png`,
        })
        const actual = { ...drawn, byState }
        cases.push({
          name: 'a 動作イメージ figure lights the state of the replay’s moment, says which members are new and which state is not recorded, and a press on a state moves the replay there',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              now: 'At state 4 of 4',
              lit: [false, false, false, true],
              states: [
                ["'/'"],
                ["'/'", "'/products/a-very-long-address-that-has… (new)"],
                ['Not recorded at this moment'],
                ["'/'", "'/new'", 'and 2 more'],
              ],
              operations: [
                '0.10 s · socket.ts:10',
                "↓ push('/products/…') 0.20 s · socket.ts:20",
                '↓ back() 0.30 s · socket.ts:30',
                "↓ push('/new') 0.40 s · socket.ts:40",
              ],
              notCompared: ['Not compared with the state before.'],
              overflowPx: 0,
              byState: [{ type: 'node-history-event', sequence: 2 }],
            }),
        })
      },
    )
    // Value: protects=the learner who asks which way most of it goes: every line holds dots in proportion to its recorded count, and they move only while the reader lets them; fails_when=a line holds more dots than it has room for or none for a small count, the dots move by themselves or against reduced motion, or a press does not lead to the recorded moment; why_new=Cycle 0209; seam=the views come from the product's projection of written values; no_claim=native themes
    await regionTwoCase(
      'a Flow Dots figure draws the recorded counts and moves its dots only on request',
      async () => {
        await freshPane('context')
        await page.setViewportSize({ width: 300, height: 900 })
        await publish(regionTwoAt(4, { replayFigures: options.flowDots[4] }))
        const movingDots = () =>
          page.evaluate(
            () =>
              document
                .querySelector('.replay-figure')
                .getAnimations({ subtree: true })
                .filter((animation) => animation.playState === 'running')
                .length,
          )
        const drawn = await page.evaluate(() => {
          const figure = document.querySelector('.replay-figure')
          return {
            now: figure.querySelector('.figure-now').textContent,
            ways: Array.from(figure.querySelectorAll('li'), (way) => {
              const line = way.querySelector('.figure-line')
              const room = line.getBoundingClientRect().right
              const dots = Array.from(line.querySelectorAll('i'))
              return {
                ends: way.querySelector('.figure-ends').innerText.split('\n'),
                count: way.querySelector('.figure-change').textContent,
                dots: dots.length,
                isLess: dots.some((dot) =>
                  dot.classList.contains('figure-less'),
                ),
                fits: dots.every(
                  (dot) => dot.getBoundingClientRect().right <= room,
                ),
              }
            }),
            overflowPx:
              document.documentElement.scrollWidth - window.innerWidth,
          }
        })
        const still = await movingDots()
        const run = page.getByRole('button', { name: 'Let it flow' })
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await run.press('Enter')
        const flowing = await movingDots()
        await page.locator('#node-learning-figures').screenshot({
          path: `${options.output}/flow-dots-300.png`,
        })
        await page.emulateMedia({ reducedMotion: 'reduce' })
        const reduced = {
          moving: await movingDots(),
          isButtonShown: await run.isVisible(),
        }
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await run.press('Enter')
        const stopped = await movingDots()
        await clearSent()
        await publish(regionTwoAt(5, { replayFigures: options.flowDots[5] }))
        await clearSent()
        await page.locator('.figure-press').first().press('Enter')
        const byWay = await nodeRequests()
        await page.emulateMedia({ reducedMotion: null })
        const actual = { ...drawn, still, flowing, reduced, stopped, byWay }
        cases.push({
          name: 'a Flow Dots figure draws dots in proportion to the recorded counts inside its lines, moves them only while the reader lets them and never under reduced motion',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              now: 'At ways 1, 2 and 3 of 3',
              ways: [
                {
                  ends: ['app', 'cache'],
                  count: 'requests: 80',
                  dots: 20,
                  isLess: false,
                  fits: true,
                },
                {
                  ends: ['cache', 'database'],
                  count: 'requests: 19',
                  dots: 5,
                  isLess: false,
                  fits: true,
                },
                {
                  ends: ['database', 'archive'],
                  count: 'requests: 1',
                  dots: 1,
                  isLess: true,
                  fits: true,
                },
              ],
              overflowPx: 0,
              still: 0,
              flowing: 26,
              reduced: { moving: 0, isButtonShown: false },
              stopped: 0,
              byWay: [{ type: 'node-history-event', sequence: 4 }],
            }),
        })
      },
    )
    /** A replay that the learner's chat opened, while it waits for their press on Open Replay. */
    const awaitedReplay = (extra = {}) =>
      browserReplayAt({
        loading: true,
        awaitedReplay: options.awaited,
        recording: {
          revision: revisionAt(regionTwoStep++),
          studyId: options.awaited.studyId,
          mode: 'paused',
          readiness: 'loading',
          cleared: true,
          waitsForPress: { studyId: options.awaited.studyId },
        },
        ...extra,
      })
    // Value: protects=a learner whose chat opened a replay that needs their press, and who did not see the notice: the Learning summary, the bottom panel's controls and the recorded application say what it waits for, with a button that keyboard and screen reader reach, and none of them says that it loads; fails_when=one of the loading lines stays, the button has no name or no description, its press names no replay, or it stays after the press; no_claim=that the press opens the replay (studyWorkspaceAwaitedReplay.test.ts) and what an editor draws
    await regionTwoCase(
      'a replay that waits for the learner says so with its button',
      async () => {
        const actual = {}
        for (const [place, kind, message] of [
          ['summary', 'context', awaitedReplay()],
          ['strip', 'moments', awaitedReplay({ playbackPanelVisible: true })],
          ['application', 'awaitedApplication'],
        ]) {
          if (message) await freshPane(kind)
          else {
            await page.goto(options.url)
            await page.evaluate(() => {
              window.sent = []
              window.acquireVsCodeApi = () => ({
                postMessage: (posted) => window.sent.push(posted),
              })
            })
            await page.setContent(options.html[kind])
          }
          if (message) await publish(message)
          await page.screenshot({
            path: `${options.output}/awaited-replay-${place}.png`,
          })
          const button = page.getByRole('button', {
              name: 'Open Replay',
              exact: true,
            }),
            { text } = await inspect()
          const asked = {
            asks: text.includes(options.awaited.sentence),
            saysLoading: /loading|waiting for (?:a|the) matching/i.test(text),
            // The recording was not read yet, so nothing is known of its summary.
            saysNoSummary: text.includes('No processing summary'),
            buttons: await button.count(),
            isPauseOffered: await page
              .getByRole('button', { name: 'Pause playback' })
              .isVisible(),
          }
          await button.focus()
          await page.keyboard.press('Enter')
          actual[place] = {
            ...asked,
            sent: await page.evaluate(() =>
              window.sent.filter(({ type }) => type === 'open-replay'),
            ),
          }
          if (!message) continue
          // The host's next message comes as the replay goes on loading.
          await publish({
            ...message,
            awaitedReplay: undefined,
            recording: { ...message.recording, waitsForPress: undefined },
          })
          actual[place].afterwards = {
            isButtonShown: await button.isVisible(),
            saysLoading: /loading/i.test((await inspect()).text),
          }
        }
        // In Cursor the summary stands below the application in one pane: its own button is the only one there while the learner has it open.
        await page.goto(options.url)
        await page.evaluate(() => {
          window.acquireVsCodeApi = () => ({ postMessage() {} })
        })
        await page.setContent(options.html.awaitedApplicationInCursor)
        actual.isButtonInApplicationShown = {}
        for (const summary of ['', 'has-summary', 'has-summary summary-hidden'])
          actual.isButtonInApplicationShown[summary || 'no summary'] =
            await page.evaluate((classes) => {
              document.body.className = classes
              return document
                .querySelector('[data-open-replay]')
                .checkVisibility()
            }, summary)
        const asked = {
            asks: true,
            saysLoading: false,
            saysNoSummary: false,
            buttons: 1,
            isPauseOffered: false,
            sent: [{ type: 'open-replay', studyId: options.awaited.studyId }],
          },
          afterwards = { isButtonShown: false, saysLoading: true }
        cases.push({
          name: 'a replay that waits for the learner’s press says so in the Learning summary, in the bottom panel’s controls and in the recorded application, with one Open Replay button for the keyboard and no word of loading; the press names the replay, and the loading lines come back once it goes on',
          actual,
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              summary: { ...asked, afterwards },
              strip: { ...asked, afterwards },
              application: asked,
              isButtonInApplicationShown: {
                'no summary': true,
                'has-summary': false,
                'has-summary summary-hidden': true,
              },
            }),
        })
      },
    )
    // Value: protects=the learner who works in any of the four supported editor themes, also one whose system wears the other scheme: every text of a replay's panes, of the shortcut list, of the tooltip and of every kind of figure is read at 4.5:1 or better, the keyboard's place is ringed at 3:1, the marks of the operations and the numbers of the present steps keep their shape at 3:1, the present step and the pressed choice are marked by form too, and nothing moves under reduced motion, the system's or the editor's; fails_when=a page takes a color no theme pairs with its ground (as the terminal's red on the output, or a placeholder of the browser's), fades a text, marks by color alone, or draws the browser's own controls in the system's scheme; why_new=Issue 512, criterion 9: the last look at all four themes was on 2026-10-29, at one view; seam=the themes' color sets, resolved from VS Code's own files; no_claim=the Learning Library, which the editor draws, a theme of the learner's own, and the editors themselves
    await regionTwoCase(
      'every pane, list, tooltip and figure of a replay can be read in the four editor themes',
      async () => {
        await page.emulateMedia({
          reducedMotion: 'reduce',
          colorScheme: 'dark',
        })
        const figuresAt = (sequence, views, extra = {}) =>
          regionTwoAt(sequence, { replayFigures: views[sequence], ...extra })
        const press = (name) => () =>
          page.getByRole('button', { name }).first().click()
        /** Every place, with its document, the message it shows and what a learner does there first. */
        const places = [
          ['a test replay’s summary at a stop', 'context', regionTwoAt(2)],
          ['at an output line', 'context', regionTwoAt(3)],
          ['a page’s replay', 'context', browserReplayAt()],
          ['a replay that waits for the press', 'context', awaitedReplay()],
          [
            'the same in the strip',
            'moments',
            awaitedReplay({ playbackPanelVisible: true }),
          ],
          ['the same in the application', 'awaitedApplication'],
          ['no study', 'context', options.noStudyMessage],
          ['a live study', 'context', options.message],
          [
            'the shortcut list',
            'context',
            regionTwoAt(2),
            () => page.locator('.learning-header [data-shortcut-help]').click(),
          ],
          [
            'the tooltip',
            'context',
            regionTwoAt(2),
            () => page.locator('.learning-header [data-shortcut-help]').hover(),
          ],
          [
            'the strip',
            'moments',
            regionTwoAt(2, { playbackPanelVisible: true }),
          ],
          [
            'the marks of a page’s operations',
            'context',
            browserReplayAt({
              recording: {
                ...browserReplayAt().recording,
                studyId: 'marks',
                operations: ['done', 'failed', 'pending'].map(
                  (state, index) => ({
                    index: index + 1,
                    total: 3,
                    kind: 'click',
                    title: `Press ${index + 1}`,
                    state,
                    atMs: 4_000 + index * 4_000,
                  }),
                ),
              },
            }),
          ],
          [
            'a table and a carry',
            'context',
            figuresAt(2, options.replayFigures),
          ],
          ['both in a gap', 'context', figuresAt(3, options.replayFigures)],
          ['a state machine', 'context', figuresAt(4, options.stateMachine)],
          ['an open question', 'context', figuresAt(2, options.placeYourBets)],
          [
            'an answered question',
            'context',
            figuresAt(4, options.placeYourBets),
            () => page.locator('.figure-choices button').nth(0).click(),
          ],
          [
            'an explanation that waits',
            'context',
            figuresAt(2, options.placeYourBets, { explanationHeld: true }),
          ],
          [
            'a scenario switch',
            'context',
            figuresAt(2, options.scenarioSwitch),
          ],
          [
            'operations and states',
            'context',
            figuresAt(4, options.operationStateChain),
          ],
          ['flow dots', 'context', figuresAt(4, options.flowDots)],
          [
            'a figure of a newer Codebook',
            'context',
            figuresAt(2, options.figureNotice),
          ],
          ['a test’s output', 'applicationAtResult'],
          ['a server’s output', 'serverApplication'],
          ['an extension’s picture', 'extensionApplication'],
          ['a running page', 'livePage'],
          ['a recorded page', 'recordedPage'],
        ]
        const defects = []
        const schemes = {}
        let textCount = 0,
          markCount = 0
        for (const [place, kind, message, act] of places) {
          await page.setViewportSize({ width: 420, height: 1600 })
          await page.goto(options.url)
          await page.evaluate(() => {
            window.sent = []
            window.acquireVsCodeApi = () => ({
              getState: () => undefined,
              setState() {},
              postMessage: (message) => window.sent.push(message),
            })
          })
          await page.setContent(options.html[kind])
          if (message) await publish(message)
          await act?.()
          for (const [theme, wear] of Object.entries(options.themes)) {
            await page.evaluate(wear)
            const seen = await page.evaluate(options.readPageContrast)
            textCount += seen.textCount
            markCount += await page.locator('.operation-mark').count()
            for (const [defect, names] of Object.entries({
              'too faint to read': seen.faintTexts,
              'no ring that is seen': seen.faintRings,
              'no shape that is seen': seen.faintShapes,
              'marked by color alone': seen.colorOnlyMarks,
              moving: seen.moving ? [String(seen.moving)] : [],
              empty: seen.textCount ? [] : ['no text'],
            }))
              for (const name of names)
                defects.push(`${place}, ${theme}: ${defect}: ${name}`)
            // What the browser draws itself, as a check box, wears the editor's scheme, not the system's, which is dark here.
            if (kind === 'moments')
              schemes[theme] = await page.evaluate(
                () => getComputedStyle(document.documentElement).colorScheme,
              )
          }
        }
        // The editor's own setting reaches the page as a class, whatever the system says.
        await freshPane('context', { width: 420, height: 1600 })
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await publish(figuresAt(4, options.flowDots))
        await press('Let it flow')()
        const movingDots = () =>
          page.evaluate(
            () =>
              document
                .getAnimations()
                .filter(({ playState }) => playState === 'running').length,
          )
        const flowing = await movingDots()
        await page.evaluate(() =>
          document.body.classList.add('vscode-reduce-motion'),
        )
        const underReduceMotion = await movingDots()
        await page.emulateMedia({ reducedMotion: null, colorScheme: null })
        const actual = {
          defects,
          isEnoughRead: textCount > 1_000,
          areMarksDrawn: markCount >= 12,
          doesFlow: flowing > 0,
          underReduceMotion,
          schemes,
        }
        cases.push({
          name: 'in Dark Modern, Light Modern, Dark High Contrast and Light High Contrast every text of a replay’s panes, of the shortcut list, the tooltip and every kind of figure is read at 4.5:1 or better, every control’s ring and every mark’s shape at 3:1, every present step is marked by form too, and nothing moves under reduced motion',
          actual: { ...actual, textCount },
          passed:
            JSON.stringify(actual) ===
            JSON.stringify({
              defects: [],
              isEnoughRead: true,
              areMarksDrawn: true,
              doesFlow: true,
              underReduceMotion: 0,
              schemes: {
                'Dark Modern': 'dark',
                'Light Modern': 'light',
                'Dark High Contrast': 'dark',
                'Light High Contrast': 'light',
              },
            }),
        })
      },
    )
    await page.setViewportSize({ width: 420, height: 720 })
  }
}

/**
 * Fills the Wiki reader's shell the way the publisher does for one page, so the check can lay out the right rail without a published Wiki.
 * @param shell - The text of `skills/codebook/reader-shell.html`, with LF line endings as the publisher reads it.
 * @returns The page: every field of the shell replaced, with an outline entry that cannot break and the open control as the publisher prints it: the link with its label alone and, beside it, the file and line it opens, shown and, as written, as the link's description.
 * @throws When the shell names a field this page has no text for, so a new field cannot reach the browser as `{{FIELD}}`.
 * @example
 * wikiShellPage('<title>{{TITLE}}</title>') // => '<title>Overview</title>'
 */
function wikiShellPage(shell) {
  const fields = {
    TITLE: 'Overview',
    REPOSITORY: 'sample',
    DATE: '5 Oct 2026',
    REVISION: 'a1b2c3d',
    ROOT: '/home/learner/sample',
    FULL_REVISION: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
    INDEX_TIME: '5 Oct 2026, 12:00',
    SOURCE_COUNT: '12',
    EXCLUSIONS: 'none',
    OUTPUT: '/home/learner/sample/.codebook/wiki',
    OUTPUT_LABEL: '.codebook/wiki',
    // A Wiki whose manifest names no language declares none.
    LANGUAGE: '',
    ENGLISH: '',
    NAVIGATION:
      '<details class="chapter-group" open><summary class="group-label">Guide</summary><ul><li><a href="index.html" aria-current="page">Overview</a></li></ul></details>',
    PATH: '<li>Guide</li><li aria-current="page">Overview</li>',
    // The headings the search of a Wiki lists, and the files they cite; wiki-reader-dom-qa.mjs checks it.
    HEADINGS: '',
    CITED: '',
    // The sentence of the Index details on folders of which no page tells.
    NOT_CITED: '',
    SOURCES: '<li>src/a.ts</li>',
    ARTICLE: '<h2 id="rendering">Rendering</h2><p>How a page is rendered.</p>',
    UPDATE: '#update',
    OUTLINE:
      '<li><a href="#rendering">Rendering</a></li><li><a href="#preparation">createConfiguredBrowserRunPreparationForReplay</a></li>',
    OPEN_SOURCE:
      '<p class="open-in-editor"><a href="#source" aria-describedby="codebook-open-target">Open in VS Code</a> <span class="open-target" aria-hidden="true">src/<wbr>utils/<wbr>a.ts<wbr>:12</span><span class="sr-only" id="codebook-open-target">src/utils/a.ts:12</span></p>',
    SETTINGS: '#settings',
    // The policy in the page's head names the shell's two scripts by their hashes, as the publisher fills it.
    SHELL_SCRIPT_HASHES: [...shell.matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map(
        ([, script]) =>
          `'sha256-${createHash('sha256').update(script).digest('base64')}'`,
      )
      .join(' '),
    // Both are empty on a page without a figure of an Explainer Pattern.
    FIGURE_STYLE: '',
    FIGURE_SCRIPT: '',
  }
  return shell.replace(/\{\{([A-Z_]+)\}\}/g, (field, name) => {
    assert.ok(Object.hasOwn(fields, name), `no text for the field ${field}`)
    return fields[name]
  })
}

// The job scheduler's test replay in the Application pane (Design 8): its first output, forty lines so the region scrolls, then its result, with a test name long enough to wrap; worded as projectNodeTestApplication words them.
const replayTestName =
  'src/jobs.test.ts › job scheduler › runs a delayed job after its timer even when the clock jumps forward by more than one interval'
const replayFirstLines = [
  { channel: 'stdout', text: 'RUN src/jobs.test.ts', number: 0 },
  ...Array.from({ length: 39 }, (_, index) => ({
    channel: 'stdout',
    text: `job ${index + 1} scheduled`,
    number: index + 1,
  })),
]
const testReplayViews = {
  first: {
    generation: 1,
    time: 'Recorded test output · 0.10 s',
    test: replayTestName,
    name: `Recorded test output · ${replayTestName} · 0.10 s`,
    region: 'Recorded test output up to 0.10 s',
    lines: replayFirstLines,
  },
  result: {
    generation: 2,
    time: 'Recorded test output · 0.90 s',
    test: replayTestName,
    name: `Recorded test output · ${replayTestName} · 0.90 s`,
    region: 'Recorded test output up to 0.90 s',
    lines: [
      ...replayFirstLines,
      { channel: 'stderr', text: 'slow timer', number: 40 },
    ],
    end: 'Test passed · exit code 0',
  },
}

// A server replay in the Application pane: the request and response regions and the output log, worded as projectServerApplication words them; the path is long enough to wrap and clamp.
const serverLongPath = `/api/items/${'segment-'.repeat(40)}details`
const serverRequest = {
  line: `GET ${serverLongPath}`,
  claim: 'Request sent by Codebook',
}
const serverView = (generation, fields) => ({
  profile: 'node-server',
  generation,
  time: 'Recorded server output · 0.05 s',
  test: '',
  name: `Server replay · GET ${serverLongPath}`,
  region: 'Recorded server output up to 0.05 s',
  lines: [{ channel: 'stdout', text: 'listening on :4100', number: 0 }],
  request: serverRequest,
  ...fields,
})
// An Extension replay in the Application pane: the recorded frame of a popup at a stop, worded as projectExtensionApplication words it; the image itself is drawn in the page.
const extensionReplayView = {
  profile: 'chrome-extension',
  generation: 1,
  time: 'Recorded extension frame · 122.87 s',
  test: 'Reading List Shelves 0.1.0 · popup',
  name: 'Recorded extension frame · 122.87 s · Reading List Shelves 0.1.0 · popup',
  lines: [],
  frame: {
    src: 'data:image/png;base64,AAAA',
    label: 'Recorded frame captured at this stop',
    width: 720,
    height: 640,
  },
}
const serverReplayViews = {
  beforeResponse: serverView(1, {
    response: { state: 'No response recorded yet at this moment.' },
  }),
  withResponse: serverView(2, {
    response: {
      state: 'Response 201 · application/json',
      body: '{"id":7,"name":"pen"}',
    },
  }),
  emptyBody: serverView(3, {
    response: {
      state: 'Response 204 · no content type',
      note: 'Response body is empty.',
    },
  }),
  cutBody: serverView(4, {
    response: {
      state: 'Response 200 · text/plain',
      body: 'abc',
      note: 'Body shown cut at 3 bytes.',
    },
  }),
  failed: serverView(5, {
    response: { state: 'Request failed: ECONNREFUSED' },
  }),
  notSent: serverView(6, {
    request: {
      line: 'POST /api/items',
      claim: 'Request not sent: RUN_BUSY',
    },
    response: { state: 'No response recorded yet at this moment.' },
  }),
  neverAnswered: serverView(7, {
    response: {
      state:
        'No response was recorded: the history ended before the server answered.',
    },
    end: 'Recording ended before the server answered.',
  }),
}

/** The figures of the readers query's saved replay, as {@link NodeHistoryStore.readFigures} gives them: a Trace Table and a carry figure over its two stops (events 2 and 4 of 5), and one that only a newer Codebook draws. */
const replayFigures = [
  {
    kind: 'trace-table',
    id: 'rows-read',
    title: 'What the query holds at each stop',
    point: 'Twelve rows come back, <img src=x> in none.',
    columns: [
      { label: 'rows', fact: 'data.rows.length' },
      { label: 'month', fact: 'month' },
      { label: 'latest', fact: 'latest' },
      { label: 'year', fact: 'latest.year' },
    ],
    rows: [
      {
        stop: 2,
        moment: 2,
        time: '0.30 s',
        place: 'book.ts:12',
        wholePlace: 'countReaders · src/lib/book.ts:12',
        label: 'before the query',
        cells: [
          { text: '0', scope: 'inspected' },
          { text: "'2026-01'", scope: 'Local: countReaders' },
          { isGap: true },
          { text: '2025', scope: 'inspected' },
        ],
      },
      {
        stop: 4,
        moment: 4,
        time: '0.60 s',
        place: 'book.ts:18',
        wholePlace: 'countReaders · src/lib/book.ts:18',
        cells: [
          { text: '12', scope: 'inspected', isChanged: true },
          { text: "'2026-01'", scope: 'Local: countReaders' },
          {
            text: "{month: '2026-12', readers: 4800}",
            scope: 'Local: countReaders',
          },
          { text: '2026', scope: 'inspected', isChanged: true },
        ],
      },
    ],
  },
  {
    kind: 'carry',
    id: 'month-carried',
    title: 'How the month becomes a row',
    point: 'The month asked for comes back with its readers.',
    steps: [
      {
        stop: 2,
        moment: 2,
        time: '0.30 s',
        place: 'book.ts:12',
        wholePlace: 'countReaders · src/lib/book.ts:12',
        label: 'Asked for',
        fact: 'month',
        cell: {
          text: "'2026-01'",
          type: 'string',
          scope: 'Local: countReaders',
        },
      },
      {
        stop: 4,
        moment: 4,
        time: '0.60 s',
        place: 'book.ts:18',
        wholePlace: 'countReaders · src/lib/book.ts:18',
        label: 'Read from the database',
        note: 'The row holds the readers beside it.',
        fact: 'data.rows[0]',
        cell: { text: "{month: '2026-01', readers: 2000}", scope: 'inspected' },
      },
    ],
  },
  {
    kind: 'notice',
    id: 'hot-code',
    title: 'Hot code',
    notice: 'Flame Graph: this figure needs a newer Codebook.',
  },
]
/** The figures' views at each of the replay's five events, from the product's own projection. */
const replayFigureViews = Object.fromEntries(
  [1, 2, 3, 4, 5].map((selected) => [
    selected,
    projectReplayFigures(replayFigures, {
      events: [1, 2, 3, 4, 5].map((sequence) => ({ sequence })),
      selected,
      shownStop: [2, 4].includes(selected) ? selected : undefined,
      isPending: false,
    }).replayFigures,
  ]),
)
/** Projects figures at each of the replay's five events; a stop stands at every event but the third, where nothing is recorded. */
const viewsAtEachEvent = (...figures) =>
  Object.fromEntries(
    [1, 2, 3, 4, 5].map((selected) => [
      selected,
      projectReplayFigures(figures, {
        events: [1, 2, 3, 4, 5].map((sequence) => ({ sequence })),
        selected,
        shownStop: selected === 3 ? undefined : selected,
        isPending: false,
      }).replayFigures,
    ]),
  )
/** Names the moment of an event of that replay. */
const momentAt = (sequence) => ({
  stop: sequence,
  moment: sequence,
  time: `0.${sequence}0 s`,
  place: `socket.ts:${sequence}0`,
  wholePlace: `reconnect · src/lib/socket.ts:${sequence}0`,
})
/** A connection that opens, closes and dials again, as {@link NodeHistoryStore.readFigures} gives it; its third look does not hold the state. */
const stateMachineViews = viewsAtEachEvent({
  kind: 'state-machine-replay',
  id: 'connection',
  title: 'What state the connection is in',
  point: 'A closed connection dials again.',
  fact: 'socket.status',
  states: [
    "'connecting'",
    "'open'",
    "'closed, because the server went away and the phone lost its network'",
  ],
  events: [
    { ...momentAt(1), label: 'dials', state: 0 },
    { ...momentAt(2), label: 'server answers', state: 1 },
    { ...momentAt(3), label: 'waits' },
    { ...momentAt(4), label: 'server stops', state: 2 },
    { ...momentAt(5), label: 'timer ends', state: 0 },
  ],
})
/** A question about the row count that the fourth event recorded. */
const rowsQuestion = {
  kind: 'place-your-bets',
  id: 'rows',
  title: 'How many rows come back',
  point: 'The query asks for six rows, not for all.',
  question: 'How many rows does the query return?',
  fact: 'rows.length',
  choices: ['0', '6', '12'],
  recorded: 1,
  answer: momentAt(4),
}
const placeYourBetsViews = viewsAtEachEvent(rowsQuestion)
/** Two questions with another figure between them, as an author can write them: the answers stand in that figure too. */
const askingViews = viewsAtEachEvent(
  rowsQuestion,
  {
    kind: 'flow-dots',
    id: 'reads',
    title: 'Where the rows come from',
    point: 'All six come from the database.',
    unit: 'rows',
    perDot: 1,
    ways: [
      {
        ...momentAt(4),
        from: 'database',
        to: 'query',
        fact: 'rows.length',
        count: '6',
        dots: 6,
      },
      {
        ...momentAt(4),
        from: 'cache',
        to: 'query',
        fact: 'cached.length',
        count: '0',
        dots: 0,
      },
    ],
  },
  {
    ...rowsQuestion,
    id: 'order',
    title: 'In which order they come',
    point: 'The query sorts them.',
    question: 'Which month comes first?',
    fact: 'rows[0].month',
    choices: ["'Dec'", "'Jan'"],
  },
)
/** Two sign-ins of one run: the first at the events 1 and 2, the second at 4 alone; the fifth event is a stop of neither. */
const signInFigure = {
  kind: 'scenario-switch',
  id: 'sign-in',
  title: 'Signing in',
  point: 'Only a user who exists gets a session.',
  lines: [
    { label: 'asks for the user', fact: 'name', place: 'socket.ts:10' },
    { label: 'creates a session', fact: 'created', place: 'socket.ts:20' },
  ],
  scenarios: [
    {
      label: 'user exists',
      given: { stop: 1, fact: 'name', cell: { text: "'ada'", scope: 'Local' } },
      passes: [
        { ...momentAt(1), line: 0, cell: { text: "'ada'", scope: 'Local' } },
        {
          ...momentAt(2),
          line: 1,
          cell: { text: 'true', scope: 'Local', isChanged: true },
        },
      ],
    },
    {
      label: 'nobody has this name',
      given: { stop: 4, fact: 'name', cell: { text: "'bob'", scope: 'Local' } },
      passes: [
        { ...momentAt(4), line: 0, cell: { text: "'bob'", scope: 'Local' } },
      ],
    },
  ],
}
const scenarioSwitchViews = {
  ...viewsAtEachEvent(signInFigure),
  again: projectReplayFigures([signInFigure], {
    events: [1, 2, 3, 4, 5].map((sequence) => ({ sequence })),
    selected: 2,
    shownStop: 2,
    isPending: true,
  }).replayFigures,
}
/** The entries of a browser history after each call; the third event holds none. */
const operationStateChainViews = viewsAtEachEvent({
  kind: 'operation-state-chain',
  id: 'history',
  title: 'What push does after back',
  point: 'The entry ahead is gone.',
  fact: 'router.entries',
  states: [
    {
      ...momentAt(1),
      cell: { text: "(1) ['/']", scope: 'Local' },
      members: [{ text: "'/'" }],
    },
    {
      ...momentAt(2),
      operation: "push('/products/…')",
      cell: { text: '(2) [{…}, {…}]', scope: 'Local' },
      members: [
        { text: "'/'" },
        {
          text: "'/products/a-very-long-address-that-has-to-wrap'",
          isNew: true,
        },
      ],
    },
    { ...momentAt(3), operation: 'back()', cell: { isGap: true } },
    {
      ...momentAt(4),
      operation: "push('/new')",
      cell: { text: '(4) [{…}, {…}]', scope: 'Local' },
      members: [{ text: "'/'" }, { text: "'/new'" }],
      more: 2,
      notCompared: 'compared with the state before',
      note: 'The product page is gone.',
    },
  ],
})
/** The counts of a cache that the fourth event recorded. */
const flowDotsViews = viewsAtEachEvent({
  kind: 'flow-dots',
  id: 'cache',
  title: 'What reaches the database',
  point: 'One request in four goes past the cache.',
  unit: 'requests',
  perDot: 4,
  ways: [
    { from: 'app', to: 'cache', fact: 'stats.asked', count: '80', dots: 20 },
    {
      from: 'cache',
      to: 'database',
      label: 'not stored yet',
      fact: 'stats.missed',
      count: '19',
      dots: 5,
    },
    {
      from: 'database',
      to: 'archive',
      fact: 'stats.archived',
      count: '1',
      dots: 0,
    },
  ].map((way) => ({ ...momentAt(4), ...way })),
})
/** What stands in the place of a figure that only a newer Codebook draws. */
const figureNoticeViews = viewsAtEachEvent({
  kind: 'notice',
  id: 'newer',
  title: 'How the rows are sorted',
  point: 'The newest month comes first.',
  notice: 'This figure needs a newer Codebook.',
})
/** The carry figure in a browser recording, whose stops stand at 1.00 s and 4.00 s. */
const browserFigure = {
  ...replayFigures[1],
  steps: replayFigures[1].steps.map((step, index) => ({
    ...step,
    stop: index + 1,
    moment: [1000, 4000][index],
  })),
}
/** That figure at a position between its stops, at the second one, and on the way there. */
const browserFigureViews = Object.fromEntries(
  [
    [2000, { selected: 2000, isPending: false }],
    [4000, { selected: 4000, shownStop: 4000, isPending: false }],
    ['underWay', { selected: 4000, shownStop: 4000, isPending: true }],
  ].map(([name, playhead]) => [
    name,
    projectReplayFigures([browserFigure], {
      events: [1000, 2000, 4000].map((sequence) => ({ sequence })),
      ...playhead,
    }).replayFigures,
  ]),
)

const report = {
  mode,
  qualification:
    'Real Chromium/compiled product HTML; delayed simulated host snapshots, not native acceptance.',
  compiledSha256: createHash('sha256')
    .update(await readFile(new URL('../dist/ui/studyHtml.js', import.meta.url)))
    .digest('hex'),
  cases: [],
}
// The server only gives the page an address to load: the check navigates to it before it sets each document.
const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html')
  response.end('<!doctype html><title>Codebook bootstrap verification</title>')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
// The check and its fixtures reach `run-code` as one function in a file it loads itself (`--filename`): together they exceed the size a single command argument may have on Linux (E2BIG), and this script turns no text into code on its own. `run-code` calls that function outside Node's module system, so the check cannot import and takes everything it uses from `options`. {@link readerDomFlowText} writes the file's text, in which the check runs inside {@link runFlowKeepingCases}: a step that throws then ends as one failed case after the cases that passed, instead of a call without a result.
const flowPath = `${output}/flow.js`
let recording = false
try {
  await writeFile(
    flowPath,
    readerDomFlowText(check, {
      html: {
        context: studyHtml('context'),
        moments: studyHtml('moments'),
        application: capturedAppHtml({
          ...message,
          nodeHistoryApplication: testReplayViews.first,
        }),
        applicationAtResult: capturedAppHtml({
          ...message,
          nodeHistoryApplication: testReplayViews.result,
        }),
        serverApplication: capturedAppHtml({
          ...message,
          nodeHistoryApplication: serverReplayViews.beforeResponse,
        }),
        extensionApplication: capturedAppHtml({
          ...message,
          nodeHistoryApplication: extensionReplayView,
        }),
        awaitedApplication: capturedAppHtml({
          ...message,
          loading: true,
          awaitedReplay: awaited,
        }),
        awaitedApplicationInCursor: withSummaryPart(
          capturedAppHtml({
            ...message,
            loading: true,
            awaitedReplay: awaited,
          }),
          'summary',
        ),
        livePage: viewportHtml(),
        recordedPage: viewportHtml('recording'),
      },
      testReplayViews,
      serverReplayViews,
      replayFigures: replayFigureViews,
      browserFigures: browserFigureViews,
      stateMachine: stateMachineViews,
      placeYourBets: placeYourBetsViews,
      asking: askingViews,
      scenarioSwitch: scenarioSwitchViews,
      operationStateChain: operationStateChainViews,
      flowDots: flowDotsViews,
      figureNotice: figureNoticeViews,
      themes: Object.fromEntries(
        Object.keys(EDITOR_THEMES).map((name) => [name, wearTheme(name)]),
      ),
      readPageContrast: `(${readPageContrast.toString()})()`,
      // With LF line endings, as the publisher writes a page and a browser hashes its script, also from a checkout that holds the shell with CRLF.
      wikiShell: wikiShellPage(
        (
          await readFile(
            new URL('../skills/codebook/reader-shell.html', import.meta.url),
            'utf8',
          )
        ).replace(/\r\n?/g, '\n'),
      ),
      // The browser sequence's markup before the shared renderer (Design 5): a text fixture, which the formatter leaves as it is.
      goldenLearningSequence: (
        await readFile(
          new URL('./fixtures/learning-sequence-golden.txt', import.meta.url),
          'utf8',
        )
      ).trimEnd(),
      // The browser transport's slider markup before the shared drawing (PR-B2, AC14), with the hidden operation row Cycle 0070 put above the playhead (DES-6): a text fixture.
      goldenHistoryTransport: (
        await readFile(
          new URL('./fixtures/history-transport-golden.txt', import.meta.url),
          'utf8',
        )
      ).trimEnd(),
      message,
      noStudyMessage,
      awaited,
      output,
      url: `http://127.0.0.1:${server.address().port}/`,
    }),
  )
  await command(['open', 'about:blank'], 'open')
  await command(
    [
      'run-code',
      `async page => { await page.setViewportSize({ width: 420, height: 720 }); await page.screencast.start({ path: ${JSON.stringify(`${output}/flow.webm`)}, size: { width: 420, height: 720 } }); }`,
    ],
    'video-start',
  )
  recording = true
  const result = await command(['run-code', `--filename=${flowPath}`], 'flow')
  Object.assign(
    report,
    JSON.parse(result.split('### Result\n')[1].split('\n###')[0]),
  )
  await command(
    ['run-code', 'async page => await page.screencast.stop()'],
    'video-stop',
  )
  recording = false
  assert.deepEqual(report.errors, [])
  assert.equal(
    report.cases.every((entry) => entry.passed),
    mode !== 'red',
    JSON.stringify(report.cases),
  )
} finally {
  // Preserve diagnostics and release each owned resource independently after assertions or transport failures.
  try {
    await writeFile(
      `${output}/result.json`,
      `${JSON.stringify(report, null, 2)}\n`,
    )
  } finally {
    try {
      if (recording)
        await command(
          ['run-code', 'async page => await page.screencast.stop()'],
          'failure-video-stop',
        )
    } finally {
      try {
        await command(['close'], 'close')
      } finally {
        await new Promise((resolve) => server.close(resolve))
      }
    }
  }
}
console.log(
  JSON.stringify(
    report.cases.map((entry) => ({ name: entry.name, passed: entry.passed })),
  ),
)
