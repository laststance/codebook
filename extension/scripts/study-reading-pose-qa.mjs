import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'

import { projectStudy } from '../dist/studyModel.js'
import { createConfiguredStudy } from '../dist/tests/utils/createConfiguredStudy.js'
import { longestPageRequestsFact } from '../dist/tests/utils/longestPageRequestsFact.js'
import { studyHtml } from '../dist/ui/studyHtml.js'
import { decodeLearnerProgress } from '../dist/utils/decodeLearnerProgress.js'
import { selectStudy } from '../dist/utils/selectStudy.js'

import { readerDomCommandOptions } from './utils/readerDomCommandOptions.mjs'
import { readerDomFlowText } from './utils/readerDomFlowText.mjs'
import { readerDomSessionName } from './utils/readerDomSessionName.mjs'

// Exercise the reading pose of the compiled Study pane in Chromium: what the pane captures before the host replaces its document, and what it restores in the new one.
const [mode = 'verify', outputPath = 'artifacts/reading-pose-dom'] =
  process.argv.slice(2)
assert.ok(['red', 'verify'].includes(mode))
const output = resolve(outputPath),
  session = readerDomSessionName('reading-pose', mode, output),
  html = studyHtml('context'),
  momentsHtml = studyHtml('moments')
await mkdir(output, { recursive: true })
const study = createConfiguredStudy(),
  baseline = {
    text: '',
    hash: '0'.repeat(64),
    line: 1,
    path: '/fixture/unused.mts',
  }
const model = projectStudy({
  study,
  selection: { ...selectStudy(study), tab: 'live' },
  progress: decodeLearnerProgress(
    { version: 4, workspaceKey: study.workspaceKey, decisions: [] },
    study.workspaceKey,
  ),
  baselines: { server: baseline, browser: baseline },
  citationSources: study.descriptor.sources.map((source) => ({
    path: source.path,
    hash: source.hash,
    currentHash: source.hash,
    status: 'current',
  })),
})
model.observation.interpretations = [
  {
    text: 'This is source and explanation context for a reader transfer. '.repeat(
      35,
    ),
  },
]
const message = {
  type: 'study',
  revision: 1,
  model,
  busy: false,
  saving: false,
  loading: false,
  errors: [],
  canClick: false,
  canRun: false,
  profiles: [],
  moments: [],
  studies: [],
  presentation: {
    presentationId: '11111111-1111-4111-8111-111111111111',
    presentationControlRevision: 1,
    mode: 'study-workspace',
    state: 'open',
    layoutConfirmed: true,
    preference: { status: 'default' },
    panes: {},
  },
}

/** Runs the owned Chromium session through the CLI and retains transport failures separately from assertions; {@link readerDomCommandOptions} gives the call labelled `flow` the flow's own limit. @example command(['open', 'about:blank'], 'open') */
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

/** Recreates the actual product DOM and exercises capture, restoration and newer keyboard input; native host messages are simulated. It adds its cases and the page's errors to the lists of `collected`, which {@link runFlowKeepingCases} answers. @example check(page, options, { cases: [], errors: [] }) */
async function check(page, options, collected) {
  const { cases, errors } = collected
  page.on('pageerror', (error) => errors.push(String(error)))
  page.setDefaultTimeout(5_000)
  /** Whether a part stands where it stood: a browser puts a place between two pixels on one of them, on Linux at times on the other one. */
  const standsStill = (top, before) =>
    top === before || Math.abs(top - before) <= 1
  const publish = (message) =>
    page.evaluate(
      (message) =>
        window.dispatchEvent(new MessageEvent('message', { data: message })),
      message,
    )
  const render = async (message, pageHtml = options.html) => {
    await page.goto(options.url)
    await page.evaluate(() => {
      window.sent = []
      window.acquireVsCodeApi = () => ({
        getState: () => undefined,
        setState() {},
        postMessage: (message) => window.sent.push(message),
      })
    })
    await page.setContent(pageHtml)
    await publish(message)
    try {
      await page.waitForFunction(
        () => window.sent.some((message) => message.type === 'rendered'),
        undefined,
        { timeout: 5_000 },
      )
    } catch (error) {
      throw new Error(
        JSON.stringify({
          stage: 'initial product render',
          error: String(error),
          errors,
          sent: await page.evaluate(() => window.sent),
        }),
      )
    }
  }
  const inspect = () =>
    page.evaluate(() => ({
      focus: document.activeElement?.id,
      scrollY: window.scrollY,
      anchorTop: document
        .getElementById('source-version')
        .getBoundingClientRect().top,
      expanded: [...document.querySelectorAll('details[open]')].map(
        (element) => element.id,
      ),
      visited: [
        ...new Set(
          [...document.querySelectorAll('.visited')].map(
            (element) => element.dataset.action,
          ),
        ),
      ],
      understood: document.getElementById('understood').checked,
      invalidated: window.sent.filter(
        (message) => message.type === 'presentation-pose-invalidated',
      ).length,
      restored: window.sent.filter(
        (message) => message.type === 'presentation-pose-restored',
      ).length,
      understandingWrites: window.sent.filter((message) =>
        ['understanding', 'step-understanding'].includes(message.type),
      ).length,
      actionWrites: window.sent.filter((message) => message.type === 'action')
        .length,
      summaryFocused:
        document.activeElement ===
        document.querySelector('#presentation-options > summary'),
      interpretationFocused:
        document.activeElement === document.getElementById('interpretations'),
      duplicateValues: Boolean(
        document.querySelector('.table-scroll, #values'),
      ),
    }))
  const applying = {
    ...options.message,
    presentation: { ...options.message.presentation, state: 'applying' },
  }
  const request = {
    type: 'capture-presentation-pose',
    captureId: '22222222-2222-4222-8222-222222222222',
    presentationId: applying.presentation.presentationId,
    expectedRevision: 1,
    revision: 1,
    itemId: applying.model.selection.itemId,
    sourceHash: applying.model.source.hash,
    studyId: applying.model.selection.studyId,
    observationId: applying.model.observation?.id,
    contentTab: applying.model.selection.tab,
  }
  await page.setViewportSize({ width: 390, height: 640 })
  await render(options.message)
  await page.locator('#reader-options > summary').click()
  await page.locator('#presentation-options > summary').click()
  await page.locator('[data-action="source"]').nth(1).click()
  await page.locator('#understood').focus()
  const before = await inspect()
  await publish(applying)
  await publish(request)
  const captured = await page.evaluate(() =>
    window.sent.findLast((message) => message.type === 'presentation-pose'),
  )
  const replacement = { ...applying }
  await page.screenshot({ path: `${options.output}/before-replacement.png` })
  await page.waitForTimeout(500) // Video reading pause after capture; it does not satisfy a product readiness predicate.
  // A real document replacement deliberately has no old local state or HTMLElement references.
  await render(replacement)
  if (captured?.pose) {
    await publish({ ...captured, type: 'restore-presentation-pose' })
    await page.waitForFunction(() =>
      window.sent.some(
        (message) => message.type === 'presentation-pose-restored',
      ),
    )
  }
  const after = await inspect()
  await page.screenshot({ path: `${options.output}/after-replacement.png` })
  await page.waitForTimeout(500)
  cases.push({
    name: 'replacement preserves reading, disclosure, visited link and focused control',
    before,
    after,
    passed:
      Boolean(captured?.pose) &&
      before.focus === 'understood' &&
      after.focus === 'understood' &&
      Math.abs(after.anchorTop - before.anchorTop) <= 2 &&
      JSON.stringify(after.expanded) === JSON.stringify(before.expanded) &&
      JSON.stringify(after.visited) === JSON.stringify(before.visited) &&
      after.understood === before.understood &&
      after.understandingWrites === 0 &&
      after.restored === 1,
  })
  if (!captured?.pose)
    throw new Error('No serializable reading pose was captured.')
  const restore = { ...captured, type: 'restore-presentation-pose' }
  await render(applying)
  await page.locator('#understood').focus()
  await publish(request)
  await page.keyboard.press('Tab')
  const newer = await inspect()
  await publish(restore)
  await page.waitForFunction(() =>
    window.sent.some(
      (message) => message.type === 'presentation-pose-invalidated',
    ),
  )
  const retained = await inspect()
  await page.waitForTimeout(500)
  cases.push({
    name: 'later keyboard input invalidates the old capture',
    newer,
    retained,
    passed:
      retained.focus === newer.focus &&
      retained.scrollY === newer.scrollY &&
      retained.restored === 0 &&
      retained.invalidated >= 1,
  })
  await render(applying)
  await publish(request)
  // The wheel turns over the pane's title: the explanation below it scrolls within itself, so a wheel over it does not move the page.
  await page.locator('#title').hover()
  await page.mouse.wheel(0, 300)
  await page.waitForFunction(() => window.scrollY > 0)
  // Wait for the wheel's native scroll to settle before comparing the later rejected restore.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  )
  const scrolled = await inspect()
  await publish(restore)
  const scrollRetained = await inspect()
  await page.waitForTimeout(500)
  cases.push({
    name: 'later wheel input preserves its new reading position',
    scrolled,
    scrollRetained,
    passed:
      scrolled.scrollY > 0 &&
      scrollRetained.scrollY === scrolled.scrollY &&
      scrollRetained.restored === 0 &&
      scrollRetained.invalidated >= 1,
  })
  await render(replacement)
  await page.keyboard.press('Tab')
  const freshInput = await inspect()
  await publish(restore)
  await page.waitForFunction(() =>
    window.sent.some(
      (message) => message.type === 'presentation-pose-invalidated',
    ),
  )
  const freshRetained = await inspect()
  await page.waitForTimeout(500)
  cases.push({
    name: 'new renderer input wins over imported state',
    freshInput,
    freshRetained,
    passed:
      freshRetained.focus === freshInput.focus &&
      freshRetained.scrollY === freshInput.scrollY &&
      freshRetained.restored === 0,
  })
  await render(replacement)
  await page.evaluate(() => {
    window.queuedFrames = []
    window.requestAnimationFrame = (callback) => {
      window.queuedFrames.push(callback)
      return window.queuedFrames.length
    }
  })
  await publish(restore)
  await page.keyboard.press('Tab')
  const between = await inspect()
  await page.evaluate(() => {
    for (const callback of window.queuedFrames.splice(0))
      callback(performance.now())
  })
  const afterFrame = await inspect()
  await page.waitForTimeout(500)
  cases.push({
    name: 'keyboard input before the queued restore frame keeps its new focus and scroll',
    between,
    afterFrame,
    passed:
      afterFrame.focus === between.focus &&
      afterFrame.scrollY === between.scrollY &&
      afterFrame.restored === 0 &&
      afterFrame.invalidated >= 1,
  })
  await render({ ...replacement, revision: 2 })
  await publish(restore)
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(resolve)),
  )
  const stale = await inspect()
  await page.waitForTimeout(500)
  cases.push({
    name: 'a different displayed model cannot acknowledge an old pose',
    stale,
    passed: stale.restored === 0 && stale.scrollY === 0,
  })
  await render({
    ...replacement,
    model: {
      ...replacement.model,
      observation: {
        ...replacement.model.observation,
        id: 'browser-session:999',
      },
    },
  })
  await publish(restore)
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(resolve)),
  )
  const differentObservation = await inspect()
  await page.waitForTimeout(500)
  cases.push({
    name: 'another observation of the same source cannot inherit the old reading receipt',
    differentObservation,
    passed:
      differentObservation.restored === 0 && differentObservation.scrollY === 0,
  })
  await page.setViewportSize({ width: 330, height: 640 })
  for (const focus of ['summary', 'interpretation']) {
    // Arrange: retain the disclosure or explanation focus without a duplicate value surface.
    await render(options.message)
    await page.locator('#reader-options > summary').click()
    await page.locator('#presentation-options > summary').click()
    await page
      .locator(
        focus === 'summary'
          ? '#presentation-options > summary'
          : '#interpretations',
      )
      .focus()
    const beforeReading = await inspect()
    await publish(applying)
    await publish(request)
    const readingPose = await page.evaluate(() =>
      window.sent.findLast((message) => message.type === 'presentation-pose'),
    )
    await page.screenshot({
      path: `${options.output}/${focus}-before-replacement.png`,
    })
    await page.waitForTimeout(400)
    // Act: replace the real document, then restore only its serialized host receipt.
    await render(replacement)
    await publish({ ...readingPose, type: 'restore-presentation-pose' })
    await page.waitForFunction(() =>
      window.sent.some(
        (message) => message.type === 'presentation-pose-restored',
      ),
    )
    const afterReading = await inspect()
    await page.screenshot({
      path: `${options.output}/${focus}-after-replacement.png`,
    })
    await page.waitForTimeout(400)
    // Assert: explanation reading and keyboard ownership survive without runtime or learning writes.
    cases.push({
      name: `replacement retains explanation reading with ${focus} focus`,
      before: beforeReading,
      after: afterReading,
      passed:
        !beforeReading.duplicateValues &&
        !afterReading.duplicateValues &&
        beforeReading[`${focus}Focused`] &&
        afterReading[`${focus}Focused`] &&
        afterReading.expanded.includes('presentation-options') &&
        afterReading.understood === beforeReading.understood &&
        !afterReading.understood &&
        afterReading.understandingWrites === 0 &&
        afterReading.actionWrites === 0 &&
        afterReading.restored === 1,
    })
  }
  for (const focus of [
    { kind: 'values' },
    { kind: 'id', id: 'presentation-mode' },
  ]) {
    // Arrange: an archived receipt may still name a retired control.
    await render(replacement)
    const legacy = {
      ...restore,
      pose: { ...restore.pose, focus, valuesScrollLeft: 120 },
    }
    // Act: importing the receipt must recover a useful existing reading surface.
    await publish(legacy)
    await page.waitForFunction(() =>
      window.sent.some(
        (message) => message.type === 'presentation-pose-restored',
      ),
    )
    const restored = await inspect()
    // Assert: focus migration cannot recreate values UI or trigger learning/runtime actions.
    cases.push({
      name: `retired ${focus.id ?? focus.kind} focus restores the explanation`,
      restored,
      passed:
        restored.interpretationFocused &&
        !restored.duplicateValues &&
        restored.restored === 1 &&
        restored.understandingWrites === 0 &&
        restored.actionWrites === 0,
    })
  }
  // A saved sequence link must survive a fresh webview, not just an in-place update.
  const replay = {
    ...applying,
    contentTab: 'recording',
    recording: {
      revision: 1,
      mode: 'paused',
      readiness: 'ready',
      presentedMs: 2000,
      range: { startMs: 0, endMs: 8000, endKnown: true },
      recordingStatus: 'finalized',
      learningSummary: {
        explanationId: '44444444-4444-4444-8444-444444444444',
        createdAt: '2026-09-27T00:00:00.000Z',
        content: {
          question: 'What did this source execute?',
          title: 'Recorded selection',
          summary: 'A retained source stop.',
          participants: [{ id: 'source', label: 'Source' }],
          steps: [
            {
              id: 'selected',
              from: 'source',
              to: 'source',
              label: 'Recorded selection',
              explanation: 'Read the captured source.',
              evidence: 'observed',
              reference: {
                snapshotUri: 'codebook://recorded-stop',
                sourceHash: options.message.model.source.hash,
              },
            },
          ],
        },
        positions: [{ stepId: 'selected', elapsedMs: 2000 }],
      },
    },
  }
  await render(replay)
  await page.locator('[data-summary-step="selected"]').focus()
  await publish({ ...request, contentTab: 'recording' })
  const sequencePose = await page.evaluate(() =>
    window.sent.findLast((message) => message.type === 'presentation-pose'),
  )
  await render(replay)
  await publish({ ...sequencePose, type: 'restore-presentation-pose' })
  await page.waitForFunction(() =>
    window.sent.some(
      (message) => message.type === 'presentation-pose-restored',
    ),
  )
  const sequenceFocus = await page.evaluate(() => ({
    stepId: document.activeElement?.dataset.summaryStep,
    top: document.activeElement.getBoundingClientRect().top,
    bottom: document.activeElement.getBoundingClientRect().bottom,
    footerTop: document
      .getElementById('recording-transport')
      .getBoundingClientRect().top,
    writes: window.sent.filter((message) =>
      ['playback', 'action', 'understanding', 'step-understanding'].includes(
        message.type,
      ),
    ).length,
  }))
  cases.push({
    name: 'replacement restores the saved sequence inspection control without seeking or marking understanding',
    actual: sequenceFocus,
    passed:
      sequencePose?.pose.focus.kind === 'summary-step' &&
      sequenceFocus.stepId === 'selected' &&
      sequenceFocus.writes === 0 &&
      sequenceFocus.top >= 0 &&
      sequenceFocus.bottom <= sequenceFocus.footerTop,
  })
  await page.screenshot({
    path: `${options.output}/sequence-focus-restored.png`,
  })

  // The selected-step block of a replay with per-step checks: reading it, with the check focused through a capture, a document replacement and a restore, writes no step decision and leaves the check as it was.
  const stepReplay = {
    ...replay,
    recording: {
      ...replay.recording,
      // The host names the step of the shown moment.
      shownStepId: 'selected',
      studyId:
        '11111111-1111-4111-8111-111111111111_22222222-2222-4222-8222-222222222222',
      learningSummary: {
        ...replay.recording.learningSummary,
        content: {
          ...replay.recording.learningSummary.content,
          steps: replay.recording.learningSummary.content.steps.map((step) => ({
            ...step,
            reference: {
              ...step.reference,
              snapshotUri:
                options.message.model.observation?.snapshotUri ??
                step.reference.snapshotUri,
            },
          })),
        },
      },
    },
    stepUnderstanding: {
      studyId:
        '11111111-1111-4111-8111-111111111111_22222222-2222-4222-8222-222222222222',
      status: 'ready',
      steps: [
        {
          stepId: 'selected',
          stepHash: 'a'.repeat(64),
          understood: true,
          at: '2026-11-10T01:02:03.000Z',
          reviewNeeded: false,
          saving: false,
        },
      ],
      understoodCount: 1,
      selectableCount: 1,
    },
  }
  await render(stepReplay)
  const stepBlock = await page.evaluate(() => ({
    visible: document.getElementById('learning-step').checkVisibility(),
    checked: document.getElementById('learning-step-understood').checked,
  }))
  await page.locator('#learning-step-understood').focus()
  await publish({ ...request, contentTab: 'recording' })
  const stepPose = await page.evaluate(() =>
    window.sent.findLast((message) => message.type === 'presentation-pose'),
  )
  // The replacement document starts a new list of sent messages, so what the first document sent is counted before it goes.
  const stepWritesBeforeReplacement = await page.evaluate(
    () =>
      window.sent.filter((message) => message.type === 'step-understanding')
        .length,
  )
  await render(stepReplay)
  if (!stepPose?.pose)
    throw new Error(
      'No serializable reading pose was captured for the step block.',
    )
  await publish({ ...stepPose, type: 'restore-presentation-pose' })
  await page.waitForFunction(() =>
    window.sent.some(
      (message) => message.type === 'presentation-pose-restored',
    ),
  )
  const stepReading = await page.evaluate(
    (writesBefore) => ({
      stepWrites:
        writesBefore +
        window.sent.filter((message) => message.type === 'step-understanding')
          .length,
      checked: document.getElementById('learning-step-understood').checked,
      visible: document.getElementById('learning-step').checkVisibility(),
      activeId: document.activeElement?.id ?? '',
    }),
    stepWritesBeforeReplacement,
  )
  cases.push({
    name: 'reading the selected-step block (focus on its check, capture, replacement, restore) sends no step-understanding write and leaves the check as it was',
    actual: { stepBlock, stepReading },
    passed:
      stepBlock.visible &&
      stepBlock.checked === true &&
      stepReading.stepWrites === 0 &&
      stepReading.checked === true &&
      stepReading.visible &&
      stepReading.activeId === 'learning-step-understood',
  })

  // protects=the learner who reads the summary while the replay plays: the selected step's text is short, then long, then gone, and neither its heading nor the titles below it move, nor does the keyboard leave a title; also while the next moment loads and when it says less than the one before; fails_when=the titles follow the height of the step's text, a moment without a step or one that loads folds its place away, a text longer than the place pushes away what stands below while the learner reads there, or the page gets shorter than the view and the browser pulls it down under the pointer (found by review: 125 to 215 px at every press and every stop of Play); seam=the host's messages during Play are published by hand; no_claim=how smoothly a host's own frames follow.
  const playedSteps = [
    ['submit', 'Submit the form', 'The form sends its fields.'],
    [
      'validate',
      'Validate the input',
      'The schema turns the period into minutes and checks the room. '.repeat(
        3,
      ),
    ],
    ['slots', 'Convert to slots', 'periodInSlots is 6.'],
    [
      'insert',
      'Insert the booking',
      'The row is written with its reader, its room and its date. '.repeat(30),
    ],
  ].map(([id, label, explanation]) => ({
    id,
    from: 'form',
    to: 'action',
    label,
    explanation,
    evidence: 'observed',
  }))
  const playedContent = {
    question: 'What happens when I create a booking?',
    title: 'Creating a booking',
    summary: 'The action checks the input, converts it and writes one row.',
    participants: [
      { id: 'form', label: 'Booking form' },
      { id: 'action', label: 'createBooking' },
    ],
    steps: playedSteps,
  }
  /** The recording at one step while it plays, or at a moment no step was recorded at. */
  const playedRecordingAt = (stepId, isLoading = false) => ({
    ...replay,
    playbackPanelVisible: true,
    loading: isLoading,
    model: {
      ...replay.model,
      observation:
        stepId && !isLoading
          ? {
              ...replay.model.observation,
              snapshotUri: `codebook://${stepId}`,
              // What the chat said at the stop: much at the first two, one line at the others.
              interpretations: [
                {
                  text: 'The action holds the period in slots and writes one row next. '.repeat(
                    { submit: 9, validate: 5 }[stepId] ?? 1,
                  ),
                },
              ],
            }
          : undefined,
    },
    recording: {
      ...replay.recording,
      studyId: 'played',
      mode: 'playing',
      // The host names the step of the shown moment; one that still loads, or that no step was recorded at, has none.
      ...(playedSteps.some(({ id }) => id === stepId) && !isLoading
        ? { shownStepId: stepId }
        : {}),
      ...(isLoading ? { readiness: 'loading', cleared: true } : {}),
      presentedMs:
        1000 * (1 + playedSteps.findIndex(({ id }) => id === stepId)),
      learningSummary: {
        ...replay.recording.learningSummary,
        content: {
          ...playedContent,
          steps: playedSteps.map((step) => ({
            ...step,
            reference: {
              snapshotUri: `codebook://${step.id}`,
              sourceHash: options.message.model.source.hash,
            },
          })),
        },
        positions: playedSteps.map(({ id }, index) => ({
          stepId: id,
          elapsedMs: 1000 * (1 + index),
        })),
      },
    },
  })
  /** The same steps in a test replay while it plays; a moment without a step is an output there. */
  const playedHistoryAt = (stepId, isLoading = false) => {
    const index = playedSteps.findIndex(({ id }) => id === stepId)
    return {
      ...applying,
      replayFamily: 'test',
      playbackPanelVisible: true,
      nodeHistoryEventCount: 5,
      nodeHistoryScrollToken: 1,
      nodeHistory: {
        header: { studyId: 'played' },
        status: 'complete',
        entries: [],
      },
      nodeHistoryLearningSummary: {
        content: playedContent,
        positions: playedSteps.map(({ id }, sequence) => ({
          stepId: id,
          elapsedMs: 1000 * (1 + sequence),
          sequence: 2 + sequence,
        })),
      },
      // Values wait to be loaded at every stop, which offers Show Variables below the titles.
      nodeHistoryPosition: {
        sequence: 2 + index,
        eventIndex: 1 + index,
        ...(isLoading
          ? { pending: true }
          : stepId && {
              sourceAvailable: true,
              debuggerAvailable: true,
              nativeValuesUninspected: true,
            }),
      },
      nodeHistoryPlayback: { mode: 'playing', loading: false },
      nodeHistorySection: {
        status: 'Test passed · exit code 0 · capture complete',
        pointer: 'Output up to this moment is in the Application pane.',
        applicationClosed: false,
        sameMomentStepIds: [],
        stepActions: Object.fromEntries(
          playedSteps.map(({ id }, stop) => [id, `Inspect stop ${stop + 1}`]),
        ),
        events: 'Events (5)',
        verdict: 'Test passed · exit code 0',
        previousStop: true,
        nextStop: true,
        ...(isLoading
          ? { position: `Stop ${index + 1} of 4 · loading…` }
          : stepId
            ? {
                selectedStepId: stepId,
                position: `Stop ${index + 1} of 4`,
                explanation: playedSteps[index].explanation,
              }
            : {
                position: 'Output · 0.40 s',
                notRecorded: 'Source and debugger not recorded at this moment.',
              }),
      },
    }
  }
  await page.setViewportSize({ width: 320, height: 760 })
  for (const [family, messageAt, heading, list] of [
    [
      'browser',
      playedRecordingAt,
      'learning-step-heading',
      'learning-steps-details',
    ],
    [
      'test',
      playedHistoryAt,
      'node-history-step-heading',
      'node-learning-steps-details',
    ],
  ])
    for (const { reads, scrollTo, topPx, focused, steps } of [
      {
        reads: 'the selected step with the titles under it',
        scrollTo: heading,
        topPx: 100,
        steps: ['validate', 'slots', undefined, 'submit'],
      },
      {
        reads: 'the titles',
        scrollTo: list,
        topPx: 60,
        steps: ['validate', undefined, 'insert', 'slots'],
      },
      {
        reads: 'the titles with the keyboard on one of them',
        scrollTo: list,
        topPx: 300,
        focused: `#${list} .step-title`,
        steps: ['validate', undefined, 'insert', 'slots'],
      },
    ]) {
      // Arrange
      await render(messageAt('submit'))
      await page.evaluate(
        ({ scrollTo, topPx }) => {
          const { top } = document
            .getElementById(scrollTo)
            .getBoundingClientRect()
          window.scrollBy({ top: top - topPx, behavior: 'instant' })
        },
        { scrollTo, topPx },
      )
      // Focused as the keyboard does it, without the browser's own scroll to the control.
      if (focused)
        await page
          .locator(focused)
          .nth(1)
          .evaluate((control) => control.focus({ preventScroll: true }))
      const readingNow = () =>
        page.evaluate(
          async ({ heading, list }) => {
            // Two frames, so that what the page or the browser still moves by itself is counted.
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            )
            const topOf = (id) =>
              Math.round(
                document.getElementById(id).getBoundingClientRect().top,
              )
            return {
              heading: document.getElementById(heading).checkVisibility()
                ? topOf(heading)
                : 'none',
              list: topOf(list),
              keyboard: document.activeElement.textContent.slice(0, 9),
            }
          },
          { heading, list },
        )
      const before = await readingNow()
      // Act
      const played = []
      for (const step of steps)
        // The host says that the next moment loads before it shows it.
        for (const isLoading of [true, false]) {
          await publish(messageAt(step, isLoading))
          played.push({ step, isLoading, ...(await readingNow()) })
        }
      // Assert: the heading is held where the learner reads it; below, the titles are.
      const isStepRead = scrollTo === heading
      cases.push({
        name: `while a ${family} replay plays, what the learner reads stands still as the selected step's text changes its height: ${reads}`,
        actual: { before, played },
        passed: played.every(
          (now) =>
            standsStill(now.list, before.list) &&
            (!isStepRead ||
              standsStill(now.heading, before.heading) ||
              now.heading === 'none') &&
            // A title is disabled while a recorded page loads its moment and has the keyboard again after it.
            (now.isLoading ||
              (now.keyboard === before.keyboard &&
                (!focused || now.keyboard === '2. Valida'))),
        ),
      })
    }
  /** Reads where a title of the played steps, the keyboard and the text a learner asked for stand. */
  const titleReading = (list, index) =>
    page.evaluate(
      async ({ list, index }) => {
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        )
        const isInView = (element) => {
          const { top, bottom } = element.getBoundingClientRect()
          return element.checkVisibility() && top >= 0 && bottom <= innerHeight
        }
        const title = document.querySelectorAll(`#${list} .step-title`)[index]
        return {
          top: Math.round(title.getBoundingClientRect().top),
          keyboard: document.activeElement === title,
          textsInView: Array.from(document.querySelectorAll('.step-text'))
            .filter(isInView)
            .map((text) => text.textContent),
        }
      },
      { list, index },
    )
  // protects=the learner of a long explanation who presses a title far down the list: the text of that step comes to where they look, and the title stays under the pointer; fails_when=the text changes only in the selected step's place above the pane, so the press seems to do nothing (found by review with 14 steps and more), the title moves away under the pointer while the moment loads, or the text of the title pressed before stays; seam=the host's answers to a press are published by hand.
  const manySteps = Array.from({ length: 24 }, (_, index) => ({
    ...playedSteps[index % 3],
    id: `step-${index}`,
    label: `Part ${index + 1} of the way`,
    explanation: `What part ${index + 1} does.`,
  }))
  for (const [family, messageOf, list] of [
    [
      'browser',
      (index, isLoading) => {
        const message = playedRecordingAt('submit', isLoading)
        const { learningSummary } = message.recording
        return {
          ...message,
          model: {
            ...message.model,
            observation: message.model.observation && {
              ...message.model.observation,
              snapshotUri: `codebook://step-${index}`,
            },
          },
          recording: {
            ...message.recording,
            mode: 'paused',
            presentedMs: 1000 * (1 + index),
            range: { startMs: 0, endMs: 30_000, endKnown: true },
            ...(isLoading ? {} : { shownStepId: `step-${index}` }),
            learningSummary: {
              ...learningSummary,
              content: {
                ...learningSummary.content,
                steps: manySteps.map((step) => ({
                  ...step,
                  reference: {
                    snapshotUri: `codebook://${step.id}`,
                    sourceHash: options.message.model.source.hash,
                  },
                })),
              },
              positions: manySteps.map(({ id }, place) => ({
                stepId: id,
                elapsedMs: 1000 * (1 + place),
              })),
            },
          },
        }
      },
      'learning-steps',
    ],
    [
      'test',
      (index, isLoading) => {
        const message = playedHistoryAt('submit', isLoading)
        return {
          ...message,
          nodeHistoryLearningSummary: {
            content: { ...playedContent, steps: manySteps },
            positions: manySteps.map(({ id }, place) => ({
              stepId: id,
              elapsedMs: 1000 * (1 + place),
              sequence: 2 + place,
            })),
          },
          nodeHistoryPosition: {
            ...message.nodeHistoryPosition,
            sequence: 2 + index,
            eventIndex: 1 + index,
          },
          nodeHistorySection: {
            ...message.nodeHistorySection,
            stepActions: Object.fromEntries(
              manySteps.map(({ id }, stop) => [id, `Inspect stop ${stop + 1}`]),
            ),
            ...(isLoading
              ? {}
              : {
                  selectedStepId: `step-${index}`,
                  explanation: manySteps[index].explanation,
                }),
          },
        }
      },
      'node-learning-steps',
    ],
  ]) {
    // Arrange
    await render(messageOf(0, false))
    const titles = page.locator(`#${list} .step-title`)
    await titles
      .nth(20)
      .evaluate((title) =>
        title.scrollIntoView({ block: 'center', behavior: 'instant' }),
      )
    const presses = []
    for (const index of [20, 21]) {
      const before = await titleReading(list, index)
      // Act: a press with the pointer, then what the host answers.
      await titles.nth(index).click()
      await publish(messageOf(index, true))
      const whileLoading = await titleReading(list, index)
      await publish(messageOf(index, false))
      presses.push({
        before,
        whileLoading,
        after: await titleReading(list, index),
      })
    }
    // Assert
    cases.push({
      name: `in a ${family} replay with many steps a title pressed far down the list stays under the pointer and its step's text comes into view, the text of that title alone`,
      actual: presses,
      passed: presses.every(
        ({ before, whileLoading, after }, press) =>
          whileLoading.top === before.top &&
          after.top === before.top &&
          after.keyboard &&
          JSON.stringify(after.textsInView) ===
            JSON.stringify([`What part ${press === 0 ? 21 : 22} does.`]),
      ),
    })
  }
  // protects=the learner who has scrolled a little when something goes wrong: the error, the layout that needs an action and a run that waits show where the title is, as at the top of the page; fails_when=the page scrolls by itself to hold the reading place and pushes the message out of the pane (found by review from 1 px on).
  for (const [family, messageAt] of [
    ['browser', playedRecordingAt],
    ['test', playedHistoryAt],
  ]) {
    // Arrange
    await render(messageAt('validate'))
    await page.evaluate(() => window.scrollBy({ top: 25, behavior: 'instant' }))
    // Act
    await publish({
      ...messageAt('validate'),
      errors: ['History not saved: disk is read-only'],
      liveState: 'paused',
      liveTitle: 'scripts/count',
      presentation: {
        ...options.message.presentation,
        layoutConfirmed: false,
      },
    })
    const told = await page.evaluate(() => ({
      scrollY: window.scrollY,
      inView: ['presentation-status', 'runtime', 'errors'].filter((id) => {
        const { top, bottom } = document
          .getElementById(id)
          .getBoundingClientRect()
        return top >= 0 && bottom > top && bottom <= innerHeight
      }),
    }))
    // Assert
    cases.push({
      name: `a ${family} replay’s summary that was scrolled by a few pixels shows an error, an unconfirmed layout and a waiting run where they come`,
      actual: told,
      passed:
        told.scrollY === 25 &&
        told.inView.join() === 'presentation-status,runtime,errors',
    })
  }
  /** Gives a played message whose steps each have their own check. */
  const withChecks = (message) => ({
    ...message,
    stepUnderstanding: {
      studyId: 'played',
      status: 'ready',
      steps: playedSteps.map(({ id }) => ({
        stepId: id,
        stepHash: 'a'.repeat(64),
        understood: false,
        reviewNeeded: false,
        saving: false,
      })),
      understoodCount: 0,
      selectableCount: 4,
    },
  })
  // protects=the learner with the keyboard on the selected step's check when the replay goes on to a moment without a step: the keyboard stays where they read; fails_when=it goes to the page's title above the pane, from where the next Tab scrolls the page to its top (found by review).
  for (const [family, messageAt, check, list] of [
    [
      'browser',
      playedRecordingAt,
      'learning-step-understood',
      'learning-steps-summary',
    ],
    [
      'test',
      playedHistoryAt,
      'node-step-understood',
      'node-learning-steps-summary',
    ],
  ]) {
    // Arrange
    await render(withChecks(messageAt('validate')))
    await page.locator(`#${check}`).evaluate((control) => {
      window.scrollBy({
        top: control.getBoundingClientRect().top - 300,
        behavior: 'instant',
      })
      control.focus({ preventScroll: true })
    })
    const scrolledTo = await page.evaluate(() => window.scrollY)
    // Act
    await publish(withChecks(messageAt(undefined)))
    const place = await page.evaluate(() => {
      const { top, bottom } = document.activeElement.getBoundingClientRect()
      return {
        id: document.activeElement.id,
        isInView: top >= 0 && bottom <= innerHeight,
      }
    })
    await page.keyboard.press('Tab')
    const afterTab = await page.evaluate(() => window.scrollY)
    // Assert
    cases.push({
      name: `when a ${family} replay leaves the step whose check has the keyboard, the keyboard goes to the list of all steps beside it and the next Tab does not scroll the page`,
      actual: { scrolledTo, place, afterTab },
      passed:
        scrolledTo > 0 &&
        place.id === list &&
        place.isInView &&
        afterTab === scrolledTo,
    })
  }
  /** Gives a played message whose last step has 60 sentences instead of 30, several screens of text. */
  const withLongStep = (message) => {
    const text =
      'The row is written with its reader, its room and its date. '.repeat(60)
    const lengthen = (summary) =>
      summary && {
        ...summary,
        content: {
          ...summary.content,
          steps: summary.content.steps.map((step) =>
            step.id === 'insert' ? { ...step, explanation: text } : step,
          ),
        },
      }
    const section = message.nodeHistorySection
    return {
      ...message,
      // The bottom panel is closed, so the transport stands in this pane.
      playbackPanelVisible: false,
      ...(message.nodeHistoryLearningSummary && {
        nodeHistoryLearningSummary: lengthen(
          message.nodeHistoryLearningSummary,
        ),
        nodeHistorySection:
          section.selectedStepId === 'insert'
            ? { ...section, explanation: text }
            : section,
      }),
      ...(message.recording && {
        recording: {
          ...message.recording,
          learningSummary: lengthen(message.recording.learningSummary),
        },
      }),
    }
  }
  /** Reads what the learner has before them above the transport, and the highest stretch of the page without a word. */
  const screenReading = (ids) =>
    page.evaluate(async (ids) => {
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      )
      const transport = document.getElementById('recording-transport')
      const endPx = transport.getBoundingClientRect().top
      const words = document.createTreeWalker(
        document.getElementById('study-content'),
        NodeFilter.SHOW_TEXT,
      )
      const lines = []
      while (words.nextNode()) {
        const { parentElement } = words.currentNode
        if (
          !words.currentNode.data.trim() ||
          transport.contains(parentElement) ||
          !parentElement.checkVisibility({ visibilityProperty: true })
        )
          continue
        const range = document.createRange()
        range.selectNodeContents(words.currentNode)
        for (const { top, bottom, width } of range.getClientRects())
          // Text for a screen reader alone is one pixel wide.
          if (width > 1) lines.push({ top, bottom })
      }
      lines.sort((a, b) => a.top - b.top)
      let endOfText = lines[0].bottom,
        highestGapPx = 0
      for (const { top, bottom } of lines) {
        highestGapPx = Math.max(highestGapPx, top - endOfText)
        endOfText = Math.max(endOfText, bottom)
      }
      const topOf = (id) => {
        const part = document.getElementById(id)
        return part.checkVisibility()
          ? Math.round(part.getBoundingClientRect().top)
          : 'none'
      }
      return {
        tops: Object.fromEntries(ids.map((id) => [id, topOf(id)])),
        linesInView: lines.filter(
          ({ top, bottom }) => bottom > 0 && top < endPx,
        ).length,
        highestGapPx: Math.round(highestGapPx),
        endPx: Math.round(endPx),
      }
    }, ids)
  for (const [family, messageAt, heading, text, list] of [
    [
      'browser',
      playedRecordingAt,
      'learning-step-heading',
      'learning-step-explanation',
      'learning-steps-summary',
    ],
    [
      'test',
      playedHistoryAt,
      'node-history-step-heading',
      'node-history-explanation',
      'node-learning-steps-summary',
    ],
  ])
    for (const { reads, isAtEnd } of [
      { reads: 'the end of a step longer than the pane', isAtEnd: true },
      { reads: 'the middle of a step longer than the pane', isAtEnd: false },
    ]) {
      // protects=the learner who reads far down in a long step while the replay goes on to short ones: they never look at an empty pane; at its end the titles below stay where they are, and in its middle, where nothing else was in view, the next step is read from its heading; fails_when=the page keeps the old scroll position although all its content ended above it (found by review: More stood 1,019 px above the pane); seam=the host's messages during Play are published by hand.
      // Arrange
      await render(withLongStep(messageAt('insert')))
      await page.evaluate(
        ({ text, isAtEnd }) => {
          const { top, bottom } = document
            .getElementById(text)
            .getBoundingClientRect()
          window.scrollBy({
            top: isAtEnd ? bottom - 360 : (top + bottom) / 2 - 360,
            behavior: 'instant',
          })
        },
        { text, isAtEnd },
      )
      const before = await screenReading([heading, list])
      // Act
      const played = []
      for (const [step, isLoading] of [
        ['slots', true],
        ['slots', false],
        [undefined, false],
        ['submit', true],
        ['submit', false],
      ]) {
        await publish(withLongStep(messageAt(step, isLoading)))
        played.push({
          step,
          isLoading,
          ...(await screenReading([heading, list])),
        })
      }
      // Assert
      const isHeadingInView = ({ tops, endPx }) =>
        tops[heading] === 'none' ||
        (tops[heading] >= 0 && tops[heading] < endPx / 2)
      cases.push({
        name: `while a ${family} replay plays, a learner who reads ${reads} never looks at an empty pane: ${isAtEnd ? 'the titles below it stand still' : 'the next step is read from its heading'}`,
        actual: { before, played },
        passed: played.every(
          (now) =>
            now.linesInView >= 3 &&
            (isAtEnd
              ? before.tops[list] < before.endPx &&
                standsStill(now.tops[list], before.tops[list])
              : before.tops[list] > before.endPx &&
                before.tops[heading] < 0 &&
                isHeadingInView(now)),
        ),
      })
    }
  // protects=the learner who scrolls through the summary of a page's replay after a moment with a long interpretation and a long step: what follows is not screens away; fails_when=a place keeps the height of its longest text for the rest of the replay (found by review: 2,561 px kept for 177 px), so whole screens hold nothing; seam=the host's messages are published by hand.
  const recordingThatSaysMuch = withLongStep(playedRecordingAt('insert'))
  // Arrange
  await render({
    ...recordingThatSaysMuch,
    model: {
      ...recordingThatSaysMuch.model,
      observation: {
        ...recordingThatSaysMuch.model.observation,
        interpretations: [
          { text: 'The action writes one row next. '.repeat(200) },
        ],
      },
    },
  })
  const saidMuch = await screenReading([])
  // Act
  await publish(withLongStep(playedRecordingAt('slots', true)))
  await publish(withLongStep(playedRecordingAt('slots')))
  const saidLittle = await screenReading([])
  // Assert
  cases.push({
    name: 'after a moment with several screens of text a browser replay’s summary has no screen without content, wherever the learner scrolls',
    actual: { saidMuch, saidLittle },
    passed:
      saidLittle.highestGapPx < 380 &&
      saidLittle.highestGapPx < saidLittle.endPx,
  })
  // protects=the learner with the keyboard on a control of the selected step just above the transport when the replay goes on to a moment without a step, or to a step whose values are loaded and need no Show Variables: they see where the keyboard went; fails_when=it goes to the list of all steps although the transport covers it (found by review at 320 × 760 px), or to the step's heading above the pane; seam=the host's message is published by hand.
  for (const [family, messageAt, control, placed, abovePx, step, next] of [
    // The list's line begins 20 px above the transport, which covers the rest of it.
    [
      'browser',
      playedRecordingAt,
      'learning-step-understood',
      'learning-steps-summary',
      20,
      undefined,
      'learning-step-none',
    ],
    [
      'test',
      playedHistoryAt,
      'node-step-understood',
      'node-learning-steps-summary',
      20,
      undefined,
      'node-history-position',
    ],
    // The button stands whole above the transport, and the heading of its step above the pane.
    [
      'test',
      playedHistoryAt,
      'node-history-show-variables',
      'node-history-show-variables',
      60,
      'slots',
      'node-learning-steps-summary',
    ],
  ]) {
    const inThisPane = (stepId) => ({
      ...withChecks(messageAt(stepId)),
      playbackPanelVisible: false,
    })
    // Arrange
    await render(inThisPane('validate'))
    await page.evaluate(
      ({ control, placed, abovePx }) => {
        const topOf = (id) =>
          document.getElementById(id).getBoundingClientRect().top
        window.scrollBy({
          top: topOf(placed) - topOf('recording-transport') + abovePx,
          behavior: 'instant',
        })
        document.getElementById(control).focus({ preventScroll: true })
      },
      { control, placed, abovePx },
    )
    const placeOfKeyboard = () =>
      page.evaluate(() => {
        const { top, bottom } = document.activeElement.getBoundingClientRect()
        return {
          id: document.activeElement.id,
          isSeen:
            top >= 0 &&
            bottom <=
              document
                .getElementById('recording-transport')
                .getBoundingClientRect().top,
        }
      })
    const before = await placeOfKeyboard()
    // Act
    const shown = inThisPane(step)
    await publish({
      ...shown,
      ...(step && {
        nodeHistoryPosition: {
          ...shown.nodeHistoryPosition,
          nativeValuesUninspected: false,
        },
      }),
    })
    const after = await placeOfKeyboard()
    // Assert
    cases.push({
      name: `when a ${family} replay leaves the step with ${control} under the keyboard, just above the transport, the keyboard goes to a line the learner sees`,
      actual: { before, after },
      passed:
        before.id === control &&
        before.isSeen &&
        after.id === next &&
        after.isSeen,
    })
  }
  await page.setViewportSize({ width: 390, height: 640 })

  // Cycle 0070: the replay's operation row. A host answer to a seek is simulated by publishing the Study message that follows it.
  /** Derives a Study message's revision from the first message's by its distance in the flow, so no case carries a bare revision number of its own. @example revisionAt(1) // the second message's revision */
  const revisionAt = (step) => options.message.revision + step
  const sentPlayback = () =>
    page.evaluate(() =>
      window.sent.filter((message) => message.type === 'playback'),
    )
  const markOf = (index) => page.locator(`[data-operation-mark="${index}"]`)
  const fourMarks = [
    {
      index: 1,
      total: 4,
      kind: 'choose',
      title: 'Location',
      atMs: 1000,
      state: 'done',
    },
    {
      index: 2,
      total: 4,
      kind: 'text',
      title: 'People',
      atMs: 1500,
      state: 'done',
    },
    {
      index: 3,
      total: 4,
      kind: 'click',
      title: 'Morning',
      atMs: 3500,
      state: 'failed',
    },
    {
      index: 4,
      total: 4,
      kind: 'click',
      title: 'Create Booking',
      atMs: undefined,
      state: 'pending',
    },
  ]
  /** A browser replay message of the Study page with the given operations, presented position and learning summary; `step` is its distance from the first message. */
  const operationReplay = (step, overrides = {}) => ({
    ...options.message,
    revision: revisionAt(step),
    contentTab: 'recording',
    recording: {
      revision: 1,
      mode: 'paused',
      readiness: 'ready',
      presentedMs: 0,
      range: { startMs: 0, endMs: 8000, endKnown: true },
      recordingStatus: 'finalized',
      historyTimeline: {
        status: 'mapped',
        gaps: [{ startMs: 5000, endMs: 5600 }],
        recordedPoints: [2000],
      },
      operations: fourMarks,
      ...overrides,
    },
  })
  const waitUntilRendered = (revision) =>
    page.waitForFunction(
      (awaitedRevision) =>
        window.sent.some(
          (message) =>
            message.type === 'rendered' && message.revision === awaitedRevision,
        ),
      revision,
    )
  /** Reads what the learner sees of the row: the focused mark, the announcement, the caption, the position and whether the row, Play and the 4A text lie inside the viewport. */
  const readRow = () =>
    page.evaluate(() => {
      const box = (id) => document.getElementById(id).getBoundingClientRect()
      const visible = (id) => document.getElementById(id).checkVisibility()
      return {
        focusedMark: document.activeElement?.dataset?.operationMark ?? null,
        announcement: document.getElementById('operation-status').textContent,
        caption: visible('operation-caption')
          ? document.getElementById('operation-caption').textContent
          : '',
        playhead: document.getElementById('playhead').value,
        status: document.getElementById('recording-status').textContent,
        currentMark:
          document.querySelector('[data-operation-mark][aria-current=true]')
            ?.dataset.operationMark ?? null,
        rowVisible: visible('operation-row'),
        insideViewport: [
          'operation-row',
          'playback-toggle',
          'playback-position',
          'recording-status',
        ].every((id) => visible(id) && box(id).right <= window.innerWidth + 1),
        previousDisabled:
          document.getElementById('previous-operation').disabled,
        nextDisabled: document.getElementById('next-operation').disabled,
      }
    })
  for (const width of [960, 480]) {
    // Arrange: a replay of four operations, the third failed and the fourth never sent, opened at the start.
    await page.setViewportSize({ width, height: 640 })
    await render(operationReplay(0))
    await markOf(1).focus()
    // Act: Tab to mark 3 and press Enter.
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    const afterEnter = await readRow()
    const seeks = await sentPlayback()
    // The host presents the moment: the Study message that follows the seek.
    await publish(operationReplay(1, { presentedMs: 3500 }))
    await waitUntilRendered(revisionAt(1))
    const presented = await readRow()
    // Assert
    cases.push({
      name: `Tab to mark 3 and Enter seeks to its moment, announces it, keeps the focus on the mark and captions the moment at ${width} px`,
      actual: { afterEnter, seeks, presented },
      passed:
        afterEnter.focusedMark === '3' &&
        afterEnter.announcement === 'Moved to operation 3' &&
        seeks.length === 1 &&
        seeks[0].action === 'seek' &&
        seeks[0].positionMs === 3500 &&
        presented.playhead === '3500' &&
        presented.focusedMark === '3' &&
        presented.currentMark === '3' &&
        presented.caption ===
          'Operation 3 · Morning · showing the last frame before it was sent' &&
        presented.insideViewport,
    })
  }
  // Space also seeks, and the mark's accessible name carries its place, kind, title, time and state.
  await page.setViewportSize({ width: 960, height: 640 })
  await render(operationReplay(0))
  await markOf(2).focus()
  await page.keyboard.press(' ')
  const names = await page.evaluate(() =>
    [...document.querySelectorAll('[data-operation-mark]')].map((mark) =>
      mark.getAttribute('aria-label'),
    ),
  )
  const spaceSeeks = await sentPlayback()
  // protects=a screen reader reads a sent mark's time as "at <t> s" and a never-sent mark as "not sent"; fails_when=the never-sent mark's name reads "at not sent"; why_changed=the local CodeRabbit CLI (Cycle 0070 pt1) found that phrase, which is not English; no_claim=how a real screen reader speaks the name (stand-ins: the Study messages the host posts)
  cases.push({
    name: 'Space seeks to the mark and every mark is named with its place, kind, title, time and state',
    actual: { names, spaceSeeks: spaceSeeks.map((seek) => seek.positionMs) },
    passed:
      spaceSeeks.at(-1)?.positionMs === 1500 &&
      names[0] === 'Operation 1 of 4, choose, Location, at 1.00 s, done' &&
      names[2] === 'Operation 3 of 4, click, Morning, at 3.50 s, failed' &&
      names[3] ===
        'Operation 4 of 4, click, Create Booking, not sent, not finished',
  })
  // Cycle 0101: a press mark names its key beside its kind in the tooltip and the accessible name; its visible number is unchanged. A text typed key by key names its pace the same way (API 1.69).
  await render(
    operationReplay(0, {
      operations: [
        {
          ...fourMarks[0],
          kind: 'text',
          title: 'Type the term',
          typing: 'one key every 120 ms, 2 of 4 characters typed',
        },
        {
          index: 2,
          total: 4,
          kind: 'press',
          key: 'Control+k',
          title: 'Open the palette',
          atMs: 1500,
          state: 'done',
        },
        fourMarks[2],
        fourMarks[3],
      ],
    }),
  )
  const [typedMark, pressMark] = await page.evaluate(() =>
    ['1', '2'].map((index) => {
      const mark = document.querySelector(`[data-operation-mark="${index}"]`)
      return {
        name: mark.getAttribute('aria-label'),
        tooltip: mark.title,
        text: mark.textContent,
      }
    }),
  )
  // Protects from: a replayed text that was typed key by key looking like one inserted at once, or a stopped typing like a whole one.
  cases.push({
    name: 'a mark of a text typed key by key names its pace and how far it came',
    actual: typedMark,
    passed:
      typedMark.name ===
        'Operation 1 of 4, text, one key every 120 ms, 2 of 4 characters typed, Type the term, at 1.00 s, done' &&
      typedMark.tooltip ===
        '1 · text, one key every 120 ms, 2 of 4 characters typed · Type the term' &&
      typedMark.text === '1',
  })
  // protects=a replayed press is read and hovered with the key that was sent; fails_when=the mark names only "press", so the learner cannot tell which key ran; no_claim=how a real screen reader speaks the name, or that the host projects the key (stand-ins: the Study message the host posts)
  cases.push({
    name: 'a press mark names its key beside its kind in its accessible name and tooltip',
    actual: pressMark,
    passed:
      pressMark.name ===
        'Operation 2 of 4, press Control+k, Open the palette, at 1.50 s, done' &&
      pressMark.tooltip === '2 · press Control+k · Open the palette' &&
      pressMark.text === '2',
  })
  // Done, failed and pending differ by shape and text, not colour alone; a mark that was never sent has no moment to move to.
  const shapes = await page.evaluate(() =>
    [...document.querySelectorAll('[data-operation-mark]')].map(
      (mark) => mark.textContent,
    ),
  )
  await markOf(4).click()
  const notSent = await readRow()
  cases.push({
    name: 'done, failed and pending marks differ by text, and a mark never sent announces that it has no moment',
    actual: { shapes, notSent },
    passed:
      shapes[0] === '1' &&
      shapes[1] === '2' &&
      shapes[2] === '3 ✕ failed' &&
      shapes[3] === '4 ?' &&
      notSent.announcement ===
        'Operation 4 was not sent, so there is no moment to show',
  })
  // Previous and Next operation step between sent operations.
  await render(operationReplay(0, { presentedMs: 2000 }))
  await page.locator('#next-operation').click()
  const nextSeek = (await sentPlayback()).at(-1)
  await render(operationReplay(0, { presentedMs: 2000 }))
  await page.locator('#previous-operation').click()
  const previousSeek = (await sentPlayback()).at(-1)
  cases.push({
    name: 'Previous operation and Next operation seek to the sent operation before and after the position',
    actual: { previous: previousSeek?.positionMs, next: nextSeek?.positionMs },
    passed: previousSeek?.positionMs === 1500 && nextSeek?.positionMs === 3500,
  })
  // The operation the learner sought belongs to the replay it was sought in: opening another saved replay in the same webview forgets it.
  await render(operationReplay(0, { studyId: 'replay-a' }))
  await markOf(3).click()
  // The same webview opens another saved replay (`publish`, not a fresh page).
  await publish(operationReplay(1, { studyId: 'replay-b', presentedMs: 2000 }))
  await waitUntilRendered(revisionAt(1))
  const sentBeforeSwitchedNext = (await sentPlayback()).length
  // A disabled button gets no click, as in the learner's page; the case then reports no seek.
  await page.evaluate(() => document.getElementById('next-operation').click())
  const switchedSeeks = (await sentPlayback()).slice(sentBeforeSwitchedNext)
  cases.push({
    name: 'Next operation after opening another replay is computed from that replay, not from the operation sought in the previous one',
    actual: switchedSeeks.map((message) => message.positionMs),
    passed: switchedSeeks.length === 1 && switchedSeeks[0].positionMs === 3500,
  })
  // Value: protects=after the learner moved to operation 2 here and another pane (the sidebar's Learning summary) then moved the same replay to 4.00 s, Previous and Next operation and their disabled state count from 4.00 s; fails_when=this page keeps stepping from operation 2's moment, so Next seeks operation 3 (3.50 s), which lies behind the shown moment, and Previous seeks operation 1; why_new=CodeRabbit CLI Cycle 0070 pt1 finding 6; seam=none; no_claim=the host's broadcast of one replay's position to both panes (studyWorkspace tests) (stand-ins: the Study messages the host posts)
  // Arrange: operation 2 is sought and presented here, then the host presents 4.00 s after a move this page did not send.
  await render(operationReplay(0))
  await markOf(2).click()
  await publish(operationReplay(1, { presentedMs: 1500 }))
  await waitUntilRendered(revisionAt(1))
  await publish(operationReplay(2, { presentedMs: 4000 }))
  await waitUntilRendered(revisionAt(2))
  const movedElsewhere = await readRow()
  const sentBeforeMovedElsewhereSteps = (await sentPlayback()).length
  // Act: press Next operation, then Previous operation, as the page offers them (a disabled button gets no click and sends no seek).
  await page.evaluate(() => document.getElementById('next-operation').click())
  await page.evaluate(() =>
    document.getElementById('previous-operation').click(),
  )
  const movedElsewhereSeeks = (await sentPlayback())
    .slice(sentBeforeMovedElsewhereSteps)
    .map((message) => message.positionMs)
  // Assert
  cases.push({
    name: 'after another pane moves the replay past operation 3, Next operation is disabled and Previous operation seeks operation 3, not the steps around the operation sought here',
    actual: { movedElsewhere, movedElsewhereSeeks },
    passed:
      movedElsewhere.nextDisabled === true &&
      movedElsewhere.previousDisabled === false &&
      movedElsewhere.caption === '' &&
      movedElsewhereSeeks.length === 1 &&
      movedElsewhereSeeks[0] === 3500,
  })
  // Value: protects=an operation sent at a fractional moment (1.5005 s) and presented at whole milliseconds (1.500 s) counts as the shown position, so the caption stays and Next operation moves on to operation 3; fails_when=the steps count from the presented 1.500 s alone and Next seeks operation 2 again; why_new=CodeRabbit CLI Cycle 0070 pt1 finding 6 keeps this rule while it drops a sought operation the replay no longer shows; seam=none; no_claim=how the host rounds a presented moment (playbackController tests) (stand-ins: the Study messages the host posts)
  // Arrange: operation 2 sent at 1500.5 ms is sought and the host presents 1500 ms.
  const fractional = [
    { ...fourMarks[0] },
    { ...fourMarks[1], atMs: 1500.5 },
    { ...fourMarks[2] },
    { ...fourMarks[3] },
  ]
  await render(operationReplay(0, { operations: fractional }))
  await markOf(2).click()
  await publish(
    operationReplay(1, { operations: fractional, presentedMs: 1500 }),
  )
  await waitUntilRendered(revisionAt(1))
  const fractionalShown = await readRow()
  const sentBeforeFractionalNext = (await sentPlayback()).length
  // Act: press Next operation.
  await page.locator('#next-operation').click()
  const fractionalNext = (await sentPlayback())
    .slice(sentBeforeFractionalNext)
    .map((message) => message.positionMs)
  // Assert
  cases.push({
    name: 'Next operation from an operation sent at a fractional moment and presented at the whole millisecond seeks the following operation, not the same one',
    actual: { fractionalShown, fractionalNext },
    passed:
      fractionalShown.caption ===
        'Operation 2 · People · showing the last frame before it was sent' &&
      fractionalShown.previousDisabled === false &&
      fractionalShown.nextDisabled === false &&
      fractionalNext.length === 1 &&
      fractionalNext[0] === 3500,
  })
  // Inside an unrecorded interval the transport keeps its own text and the caption is not shown.
  const inGap = [
    { ...fourMarks[0] },
    { ...fourMarks[1], atMs: 5200 },
    { ...fourMarks[2], atMs: 6000 },
    { ...fourMarks[3] },
  ]
  await render(operationReplay(0, { operations: inGap }))
  await markOf(2).click()
  await publish({
    ...operationReplay(1, { operations: inGap, presentedMs: 5200 }),
    replayMoment: 'Not recorded at this moment',
  })
  await waitUntilRendered(revisionAt(1))
  const gap = await readRow()
  cases.push({
    name: 'a seek to an operation inside an unrecorded interval keeps the Not recorded text and shows no caption',
    actual: gap,
    passed:
      gap.status.includes('Not recorded at this moment') &&
      gap.caption === '' &&
      gap.focusedMark === '2',
  })
  // The Learning summary has one line for the marks; what finds no place on it is gathered behind the mark that stands there, so the explanation keeps its room (Cycle 0213). The bottom panel's two lines are checked with its strip (study-bootstrap-qa.mjs).
  const crowded = [
    { ...fourMarks[0], atMs: 1000 },
    { ...fourMarks[1], atMs: 1010 },
    { ...fourMarks[2], atMs: 1020 },
    { ...fourMarks[3], atMs: 7000, state: 'done' },
  ]
  await render(operationReplay(0, { operations: crowded }))
  const tops = await page.evaluate(() =>
    [...document.querySelectorAll('[data-operation-mark]')].map(
      (mark) => mark.getBoundingClientRect().top,
    ),
  )
  const crowdedLayout = await page.evaluate(() => ({
    rowWidth: document.getElementById('operation-row').getBoundingClientRect()
      .width,
    lefts: [...document.querySelectorAll('[data-operation-mark]')].map(
      (mark) => mark.style.left,
    ),
  }))
  const gathered = page.locator('[data-operation-group]')
  const gatheredWords = {
    text: await gathered.textContent(),
    name: await gathered.getAttribute('aria-label'),
    tooltip: await gathered.getAttribute('title'),
  }
  cases.push({
    name: 'operation marks closer than 24 px stay on one line, and a mark with their count and names stands for those that find no place on it',
    actual: { tops, crowdedLayout, gatheredWords },
    passed:
      tops.length === 2 &&
      tops[1] === tops[0] &&
      gatheredWords.text === '+3 ✕' &&
      gatheredWords.name ===
        '3 operations close together, press to go through them: 1, Location, done; 2, People, done; 3, Morning, failed' &&
      gatheredWords.tooltip ===
        '1 · choose · Location\n2 · text · People\n3 · click · Morning',
  })
  // protects=an operation behind a mark with a count can be reached by it; fails_when=a press always goes to the first of them, or to none; no_claim=the host's seek (stand-ins: the Study messages the host posts)
  const gatheredSeeks = []
  for (const [step, presentedMs] of [
    [1, 1000],
    [2, 1010],
    [3, 1020],
    [4, 1000],
  ]) {
    await gathered.press('Enter')
    gatheredSeeks.push((await sentPlayback()).at(-1).positionMs)
    await publish(operationReplay(step, { operations: crowded, presentedMs }))
    await waitUntilRendered(revisionAt(step))
  }
  const currentWhileGathered = await gathered.getAttribute('aria-current')
  cases.push({
    name: 'each press of a mark with a count goes to the next of its operations and begins again after the last, and the mark is the current one meanwhile',
    actual: { gatheredSeeks, currentWhileGathered },
    passed:
      gatheredSeeks.join() === '1000,1010,1020,1000' &&
      currentWhileGathered === 'true',
  })
  // Value: protects=a fresh page's first replay message places the operation marks on the shown row before the page reports the message rendered, so the host and a case reading the page then see the marks where they stay; fails_when=the marks are placed on the row of no width the still hidden content had (every mark at the row's start) and only the next frame's resize notification moves them; why_new=the case above failed on PR 177's CI and in 1 of 4, 2 of 9 and 1 of 20 local runs when it read the row before that frame; seam=none; no_claim=what the learner sees painted, which the resize observer corrected before the next paint already (stand-ins: the Study messages the host posts)
  // Arrange: a fresh page whose host stand-in reads the marks in the task that reports a message rendered.
  await page.goto(options.url)
  await page.evaluate(() => {
    window.sent = []
    window.acquireVsCodeApi = () => ({
      getState: () => undefined,
      setState() {},
      postMessage: (message) => {
        if (message.type === 'rendered')
          window.marksAtRendered = [
            ...document.querySelectorAll('[data-operation-mark]'),
          ].map((mark) => ({ left: mark.style.left, top: mark.style.top }))
        window.sent.push(message)
      },
    })
  })
  await page.setContent(options.html)
  // Act: the page's first Study message opens the crowded replay; two frames later every resize notification has been handled.
  await publish(operationReplay(0, { operations: crowded }))
  await waitUntilRendered(revisionAt(0))
  const marksAtRendered = await page.evaluate(() => window.marksAtRendered)
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  )
  const marksAfterFrames = await page.evaluate(() =>
    [...document.querySelectorAll('[data-operation-mark]')].map((mark) => ({
      left: mark.style.left,
      top: mark.style.top,
    })),
  )
  // Assert
  cases.push({
    name: 'a fresh page places the crowded operation marks on the shown row before it reports its first replay message rendered',
    actual: { marksAtRendered, marksAfterFrames },
    passed:
      (marksAtRendered ?? []).map((mark) => mark.top).join('|') === '0px|0px' &&
      JSON.stringify(marksAtRendered) === JSON.stringify(marksAfterFrames),
  })
  // Below 480 px the labels hide and the numbers stay.
  await page.setViewportSize({ width: 479, height: 640 })
  await render(operationReplay(0))
  const narrow = await page.evaluate(() => ({
    labelDisplays: [...document.querySelectorAll('.operation-mark-label')].map(
      (label) => getComputedStyle(label).display,
    ),
    numbers: [...document.querySelectorAll('[data-operation-mark]')].map(
      (mark) => mark.firstElementChild.textContent,
    ),
  }))
  cases.push({
    name: 'below a 480 px webview the failed label hides and the numbers stay',
    actual: narrow,
    passed:
      narrow.labelDisplays.every((display) => display === 'none') &&
      narrow.numbers.join('|') === '1|2|3 ✕|4 ?',
  })
  // A replay without operations shows no row and no operation buttons.
  await page.setViewportSize({ width: 960, height: 640 })
  await render(operationReplay(0, { operations: [] }))
  const without = await page.evaluate(() => ({
    rowVisible: document.getElementById('operation-row').checkVisibility(),
    marks: document.querySelectorAll('[data-operation-mark]').length,
    groupVisible: document.getElementById('playback-events').checkVisibility(),
  }))
  cases.push({
    name: 'a replay without operations shows no operation row and no operation buttons',
    actual: without,
    passed: !without.rowVisible && without.marks === 0 && !without.groupVisible,
  })
  // Switching in one webview from a replay with operations to one without: the row's width changes to zero when it hides, and the resize observer that follows must not draw the previous replay's marks again.
  await render(operationReplay(0))
  await publish(operationReplay(1, { operations: [] }))
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  )
  const withoutAfterResize = await page.evaluate(() => ({
    rowVisible: document.getElementById('operation-row').checkVisibility(),
    marks: document.querySelectorAll('[data-operation-mark]').length,
    groupVisible: document.getElementById('playback-events').checkVisibility(),
  }))
  cases.push({
    name: 'a replay without operations stays without marks after the hidden row is resized',
    actual: withoutAfterResize,
    passed:
      !withoutAfterResize.rowVisible &&
      withoutAfterResize.marks === 0 &&
      !withoutAfterResize.groupVisible,
  })
  // Switching from a browser replay with operations to a test (or Server or Extension) replay in one webview: the row hides, and the resize observer that follows must neither draw the old marks nor hide Previous and Next event.
  await page.setViewportSize({ width: 960, height: 640 })
  await render(operationReplay(0))
  await publish({
    ...options.message,
    revision: revisionAt(1),
    replayFamily: 'test',
    recording: undefined,
  })
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  )
  const afterTestReplay = await page.evaluate(() => ({
    rowVisible: document.getElementById('operation-row').checkVisibility(),
    marks: document.querySelectorAll('[data-operation-mark]').length,
    previousOperationVisible: document
      .getElementById('previous-operation')
      .checkVisibility(),
    previousEventVisible: document
      .getElementById('previous-event')
      .checkVisibility(),
    nextEventVisible: document.getElementById('next-event').checkVisibility(),
  }))
  cases.push({
    name: 'switching to a test replay leaves no operation marks or buttons and keeps Previous and Next event visible',
    actual: afterTestReplay,
    passed:
      !afterTestReplay.rowVisible &&
      afterTestReplay.marks === 0 &&
      !afterTestReplay.previousOperationVisible &&
      afterTestReplay.previousEventVisible &&
      afterTestReplay.nextEventVisible,
  })
  // A summary step links to its mark when the host names a valid operation, and stays unlinked otherwise.
  const learning = {
    explanationId: '44444444-4444-4444-8444-444444444444',
    createdAt: '2026-09-27T00:00:00.000Z',
    content: {
      question: 'How is a booking created?',
      title: 'Create booking',
      summary: 'The form posts.',
      participants: [{ id: 'ui', label: 'UI' }],
      steps: ['people', 'ghost', 'plain'].map((id) => ({
        id,
        from: 'ui',
        to: 'ui',
        label: id,
        explanation: `The ${id} step.`,
        evidence: 'unknown',
      })),
    },
    positions: [],
    operationLinks: [
      { stepId: 'people', operationIndex: 2 },
      { stepId: 'ghost', operationIndex: 9 },
    ],
  }
  await render(operationReplay(0, { learningSummary: learning }))
  const links = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '#learning-steps button[data-operation-mark]',
      ),
    ].map((link) => link.textContent),
  )
  // The step has no recorded moment of its own: its title opens its text and the link.
  await page.locator('#learning-steps summary.step-title').first().click()
  await page.locator('#learning-steps button[data-operation-mark]').click()
  const linkSeek = (await sentPlayback()).at(-1)
  cases.push({
    name: 'a summary step links to the mark of its operation, a step naming an operation the replay lacks stays unlinked',
    actual: { links, linkSeek: linkSeek?.positionMs },
    passed:
      links.length === 1 &&
      links[0] === 'Go to operation 2 · People' &&
      linkSeek?.positionMs === 1500,
  })
  await page.screenshot({ path: `${options.output}/operation-row.png` })

  // Cycle 0071 (task 3a): a replay of server-render pauses, with no operations.
  const selectedId = options.message.model.observation?.id ?? 'none'
  const pauseMoments = [
    {
      id: selectedId,
      itemId: 'repository/book/node',
      title: 'Page load · Server render · src/lib/book.ts:23',
      pauseName: {
        state: 'Page load',
        kind: 'Server render',
        path: 'src/lib/book.ts',
        line: 23,
        text: 'Page load · Server render · src/lib/book.ts:23',
      },
      at: '2026-11-02T00:00:00.000Z',
      elapsedMs: 1000,
    },
    {
      id: 'second',
      itemId: 'repository/book/node',
      title:
        'After operation 2 · Server render · src/view/bookings/day.tsx:8 · route not confirmed (declared 1)',
      pauseName: {
        state: 'After operation 2',
        kind: 'Server render',
        path: 'src/view/bookings/day.tsx',
        line: 8,
        attribution: 'route not confirmed',
        declared: 1,
        text: 'After operation 2 · Server render · src/view/bookings/day.tsx:8 · route not confirmed (declared 1)',
      },
      at: '2026-11-02T00:00:01.000Z',
      elapsedMs: 3000,
    },
    {
      id: 'third',
      itemId: 'repository/book/node',
      title: 'Server action · src/lib/reserve.ts:5',
      pauseName: {
        kind: 'Server action',
        path: 'src/lib/reserve.ts',
        line: 5,
        text: 'Server action · src/lib/reserve.ts:5',
      },
      at: '2026-11-02T00:00:02.000Z',
      elapsedMs: 5000,
    },
  ]
  const serverRenderReplay = (step, overrides = {}) => ({
    ...operationReplay(step, {
      operations: [],
      firstExecutionNote: true,
      presentedMs: 1000,
      ...overrides,
    }),
    moments: pauseMoments,
  })
  const readPauses = () =>
    page.evaluate(() => ({
      noteVisible: document
        .getElementById('first-execution-note')
        .checkVisibility(),
      noteText: document.getElementById('first-execution-text').textContent,
      rowVisible: document.getElementById('operation-row').checkVisibility(),
      previousEnabled: !document.getElementById('previous-moment').disabled,
      nextEnabled: !document.getElementById('next-moment').disabled,
      nextName: document
        .getElementById('next-moment')
        .getAttribute('aria-label'),
      momentNames: [...document.querySelectorAll('.pause-moment')].map(
        (moment) => moment.getAttribute('aria-label'),
      ),
      momentTexts: [...document.querySelectorAll('.pause-moment')].map(
        (moment) => moment.textContent,
      ),
      announcement: document.getElementById('pause-announcement').textContent,
      selected: document.getElementById('observation').textContent,
    }))
  for (const width of [960, 320]) {
    await page.setViewportSize({ width, height: 640 })
    await render(serverRenderReplay(0))
    const pauses = await readPauses()
    // protects=a learner sees the run-level note and every pause named by kind and attribution in words, with Previous/Next recorded stop kept and no operation row; fails_when=the note is missing, a pause name loses its attribution suffix or declared position, or the operation row shows for a zero-operation replay; no_claim=native theme colours (stand-ins: the Study message the host posts)
    cases.push({
      name: `a zero-operation server-render replay shows the first-execution note, named pauses and Previous/Next recorded stop without an operation row at ${width} px`,
      actual: pauses,
      passed:
        pauses.noteVisible &&
        pauses.noteText ===
          'First execution not observed: Codebook loaded the page once before recording.' &&
        !pauses.rowVisible &&
        pauses.nextEnabled &&
        pauses.nextName ===
          'Next recorded stop: After operation 2 · Server render · src/view/bookings/day.tsx:8 · route not confirmed (declared 1)' &&
        pauses.momentNames[1] ===
          'After operation 2 · Server render · src/view/bookings/day.tsx:8 · route not confirmed (declared 1) · 3.00 s' &&
        pauses.momentTexts[0] ===
          'Page load · Server render · src/lib/book.ts:23 · 1.00 s' &&
        pauses.momentTexts[2] ===
          'Server action · src/lib/reserve.ts:5 · 5.00 s' &&
        pauses.selected.startsWith(
          'Page load · Server render · src/lib/book.ts:23 · Recorded observation',
        ) &&
        pauses.announcement ===
          'Selected stop: Page load · Server render · src/lib/book.ts:23',
    })
  }
  // At the narrow width the attribution suffix stays whole while the path gives way first.
  const narrowPause = await page.evaluate(() => {
    const moment = document.querySelectorAll('.pause-moment')[1]
    const box = (selector) =>
      moment.querySelector(selector).getBoundingClientRect()
    const attribution = box('.pause-attribution')
    return {
      attributionWidth: Math.round(attribution.width),
      attributionClipped:
        attribution.right > moment.getBoundingClientRect().right + 1,
      attributionText: moment.querySelector('.pause-attribution').textContent,
    }
  })
  cases.push({
    name: 'at 320 px the route not confirmed suffix stays whole while the path is cut',
    actual: narrowPause,
    passed:
      !narrowPause.attributionClipped &&
      narrowPause.attributionText === ' · route not confirmed',
  })
  // The note stays visible when the Learning summary is collapsed or open, and one announcement per stop change.
  await page.setViewportSize({ width: 960, height: 640 })
  await render(serverRenderReplay(0))
  // Count every write into the announcement so a rewrite of the same sentence fails.
  await page.evaluate(() => {
    window.announcementWrites = 0
    new MutationObserver((records) => {
      window.announcementWrites += records.length
    }).observe(document.getElementById('pause-announcement'), {
      childList: true,
      characterData: true,
      subtree: true,
    })
  })
  await publish(serverRenderReplay(1, { presentedMs: 1000 }))
  await waitUntilRendered(revisionAt(1))
  const announcements = await page.evaluate(
    () => document.getElementById('pause-announcement').textContent,
  )
  const announcementWrites = await page.evaluate(
    () => window.announcementWrites,
  )
  const summaryOpen = await page.evaluate(() => {
    document.getElementById('learning-material').hidden = false
    return document.getElementById('first-execution-note').checkVisibility()
  })
  const summaryCollapsed = await page.evaluate(() => {
    document.getElementById('learning-material').hidden = true
    return document.getElementById('first-execution-note').checkVisibility()
  })
  await page.locator('#first-execution-details summary').click()
  const detailsOpen = await page.evaluate(() =>
    document.querySelector('#first-execution-details p').checkVisibility(),
  )
  cases.push({
    name: 'the first-execution note stays visible with the Learning summary open or collapsed, opens its details, and a repeated message does not announce the stop again',
    actual: {
      announcements,
      announcementWrites,
      summaryOpen,
      summaryCollapsed,
      detailsOpen,
    },
    passed:
      summaryOpen &&
      summaryCollapsed &&
      detailsOpen &&
      announcementWrites === 0 &&
      announcements ===
        'Selected stop: Page load · Server render · src/lib/book.ts:23',
  })
  // Leaving the replay empties the stop announcement; reopening the same replay announces its stop again.
  await publish({ ...serverRenderReplay(2), recording: undefined })
  await waitUntilRendered(revisionAt(2))
  const announcementAfterLeaving = await page.evaluate(
    () => document.getElementById('pause-announcement').textContent,
  )
  await publish(serverRenderReplay(3, { presentedMs: 1000 }))
  await waitUntilRendered(revisionAt(3))
  const announcementAfterReopening = await page.evaluate(
    () => document.getElementById('pause-announcement').textContent,
  )
  // protects=a screen reader reads no stale selected stop after the learner leaves the replay, and the same replay reopened announces its stop again; fails_when=the announcement keeps its text without a recording or the reopened replay stays silent; no_claim=native screen reader speech (stand-ins: the Study message the host posts)
  cases.push({
    name: 'leaving a replay clears the selected stop announcement and reopening it announces the stop again',
    actual: { announcementAfterLeaving, announcementAfterReopening },
    passed:
      announcementAfterLeaving === '' &&
      announcementAfterReopening ===
        'Selected stop: Page load · Server render · src/lib/book.ts:23',
  })
  // A disabled Next recorded stop has no target: a stop without a recorded time must not lend it a name.
  await publish({
    ...serverRenderReplay(4, { presentedMs: 5000 }),
    moments: [
      ...pauseMoments,
      {
        ...pauseMoments[0],
        id: `${selectedId}-untimed`,
        elapsedMs: undefined,
        pauseName: {
          state: 'Page load',
          kind: 'Server render',
          path: 'app/unreached.ts',
          line: 1,
          text: 'Page load · Server render · app/unreached.ts:1',
        },
      },
    ],
  })
  await waitUntilRendered(revisionAt(4))
  const disabledNext = await page.evaluate(() => {
    const next = document.getElementById('next-moment')
    return {
      disabled: next.disabled,
      label: next.getAttribute('aria-label'),
      title: next.title,
    }
  })
  // protects=the disabled Next recorded stop at the last stop names no stop; fails_when=the disabled control's label or tooltip names a stop that is not a move target; no_claim=native theme colours (stand-ins: the Study message the host posts)
  cases.push({
    name: 'a disabled Next recorded stop at the last stop keeps its plain name',
    actual: disabledNext,
    passed:
      disabledNext.disabled &&
      disabledNext.label === 'Next recorded stop' &&
      disabledNext.title === 'Next recorded stop',
  })
  await page.screenshot({ path: `${options.output}/server-render-replay.png` })
  // The bottom panel owns the transport, so this pane shows none: its stop announcement must stay empty while the panel announces the stop.
  await publish({
    ...serverRenderReplay(5, { presentedMs: 1000 }),
    playbackPanelVisible: true,
  })
  await waitUntilRendered(revisionAt(5))
  const coveredAnnouncement = await page.evaluate(() => ({
    announcement: document.getElementById('pause-announcement').textContent,
    noteVisible: document
      .getElementById('first-execution-note')
      .checkVisibility(),
  }))
  // The panel closing hands the transport back, so this pane announces the stop again.
  await publish(serverRenderReplay(6, { presentedMs: 1000 }))
  await waitUntilRendered(revisionAt(6))
  const returnedAnnouncement = await page.evaluate(
    () => document.getElementById('pause-announcement').textContent,
  )
  // protects=with the bottom panel open only the panel announces the selected stop, so two live regions never read the same stop; fails_when=a pane that shows no transport writes or keeps the stop announcement, or the summary stays silent after the panel closes; no_claim=native screen reader speech (stand-ins: the Study message the host posts)
  cases.push({
    name: 'a pane without the transport leaves its selected stop announcement empty and announces again when the transport returns',
    actual: { coveredAnnouncement, returnedAnnouncement },
    passed:
      coveredAnnouncement.announcement === '' &&
      !coveredAnnouncement.noteVisible &&
      returnedAnnouncement ===
        'Selected stop: Page load · Server render · src/lib/book.ts:23',
  })

  // Cycle 0167 (Issue 421, Task 2): a format 26 replay names the page requests observed by the selected moment on a line of its own under the line that names the moment.
  const postObserved =
    "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /rooms/112/bookings (40 ms after the input, no answer yet)."
  /** The Observed moments of a replay whose selected moment is the server stop after operation 4, with the given page request sentence. */
  const requestMoments = (pageRequestsSentence) => [
    {
      id: selectedId,
      itemId: 'repository/book/node',
      title: 'After operation 4 · Server action · src/lib/reserve.ts:12',
      pauseName: {
        state: 'After operation 4',
        kind: 'Server action',
        path: 'src/lib/reserve.ts',
        line: 12,
        text: 'After operation 4 · Server action · src/lib/reserve.ts:12',
      },
      pageRequestsSentence,
      at: '2026-11-02T00:00:00.000Z',
      elapsedMs: 1000,
    },
  ]
  /** A browser replay message presenting the server stop after operation 4, whose moment carries the given sentence; `step` is its distance from the first message. */
  const requestReplay = (step, pageRequestsSentence) => ({
    ...operationReplay(step, { operations: [], presentedMs: 1000 }),
    moments: requestMoments(pageRequestsSentence),
  })
  /** A message of the same study read as history, with no recording open, whose selected moment carries the given sentence. */
  const requestHistory = (step, pageRequestsSentence) => ({
    ...options.message,
    revision: revisionAt(step),
    moments: requestMoments(pageRequestsSentence),
  })
  /** Reads the selected-observation block as the learner sees it: its lines, whether the page request line starts below the last character of the line before it, whether the block holds markup, and the stop announcement. */
  const readRequestLine = () =>
    page.evaluate(() => {
      const block = document.getElementById('observation')
      const text = block.textContent
      const breakAt = text.indexOf('\n')
      const box = (offset) => {
        const range = document.createRange()
        range.setStart(block.firstChild, offset)
        range.setEnd(block.firstChild, offset + 1)
        return range.getBoundingClientRect()
      }
      return {
        lines: text.split('\n'),
        ownLineBelow:
          breakAt > 0 && box(breakAt + 1).top >= box(breakAt - 1).bottom - 0.5,
        wrapsInside: block.scrollWidth <= block.clientWidth,
        visible: block.checkVisibility(),
        markupElements: block.childElementCount,
        announcement: document.getElementById('pause-announcement').textContent,
      }
    })
  const requestLineCases = []
  for (const width of [960, 461]) {
    await page.setViewportSize({ width, height: 640 })
    await render(requestReplay(0, postObserved))
    const line = await readRequestLine()
    if (width === 960)
      await page.screenshot({
        path: `${options.output}/page-requests-line.png`,
      })
    requestLineCases.push({ width, line })
  }
  // protects=a learner who selects the server stop after operation 4 in a reopened replay reads, on its own line under the line that names that stop, the page's POST the run observed by then, wrapped inside the pane at the desktop layout's wide pane and its side column, while the stop announcement stays the stop's name; fails_when=the line is missing, joins the moment's line, lacks its "Page requests: " label, overflows the pane, or enters the stop announcement; no_claim=native webview fonts and theme (stand-ins: the Study message the host posts)
  cases.push({
    name: 'the selected moment of a replay shows its page request sentence on its own line under the line that names it, at 960 and 461 px',
    actual: requestLineCases,
    passed: requestLineCases.every(
      ({ line }) =>
        line.visible &&
        line.lines.length === 2 &&
        line.lines[0] ===
          'After operation 4 · Server action · src/lib/reserve.ts:12 · Recorded observation · 2.00 s' &&
        line.lines[1] ===
          "Page requests: Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /rooms/112/bookings (40 ms after the input, no answer yet)." &&
        line.ownLineBelow &&
        line.wrapsInside &&
        line.announcement ===
          'Selected stop: After operation 4 · Server action · src/lib/reserve.ts:12',
    ),
  })
  // A stop in the middle of a text typed key by key (API 1.69): what the page had received stands between the moment's name and its page requests.
  const typedSoFar =
    'Operation 4 (Type the term): the page had received “ca” of “cats”, one key every 120 ms.'
  await render({
    ...requestReplay(0, postObserved),
    moments: requestMoments(postObserved).map((moment) => ({
      ...moment,
      typedSoFar,
    })),
  })
  const typedLine = await readRequestLine()
  // Protects from: a learner who sees a stop in the middle of a typing and is not told what had been typed.
  cases.push({
    name: 'a moment in the middle of a typing says on its own line what had been typed, above the page requests',
    actual: typedLine,
    passed:
      typedLine.lines.length === 3 &&
      typedLine.lines[1] ===
        'Typed so far: Operation 4 (Type the term): the page had received “ca” of “cats”, one key every 120 ms.' &&
      typedLine.lines[2].startsWith('Page requests: ') &&
      typedLine.ownLineBelow &&
      typedLine.wrapsInside,
  })
  // The history branch: the same study read without its recording, at a moment whose pause recorded no fact.
  await page.setViewportSize({ width: 960, height: 640 })
  await render(
    requestHistory(0, 'Page requests were not recorded at this moment.'),
  )
  const historyLine = await readRequestLine()
  // protects=a learner reading a saved moment as history, without its recording, still reads the page request line, and a moment whose pause recorded no fact says so without the "Page requests: " label; fails_when=the history branch drops the line, or the not-recorded sentence carries the label; no_claim=native webview fonts and theme (stand-ins: the Study message the host posts)
  cases.push({
    name: 'a moment read as history shows its page request line, and a moment without a recorded fact says so without the label',
    actual: historyLine,
    passed:
      historyLine.visible &&
      historyLine.lines.length === 2 &&
      historyLine.lines[0].startsWith('Captured observation — history · ') &&
      historyLine.lines[1] ===
        'Page requests were not recorded at this moment.' &&
      historyLine.ownLineBelow,
  })
  // A saved sentence is the page's own text: markup in a request path is shown as written.
  await render(
    requestReplay(
      0,
      "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /<b>bold</b> (40 ms after the input, no answer yet).",
    ),
  )
  const markupLine = await readRequestLine()
  // protects=a saved sentence whose request path holds markup reaches the learner as the characters the run saved, never as markup the pane runs or draws; fails_when=the pane parses the sentence as HTML, so a <b> element appears in the block or the tags disappear from the line; no_claim=every injection shape (the line is written as text only)
  cases.push({
    name: 'a page request sentence holding <b> is shown literally as text',
    actual: markupLine,
    passed:
      markupLine.markupElements === 0 &&
      markupLine.lines[1] ===
        "Page requests: Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /<b>bold</b> (40 ms after the input, no answer yet).",
  })
  // The playhead moves before the first recorded stop: no observation is selected.
  await render(requestReplay(0, postObserved))
  const lineBeforeLeaving = await readRequestLine()
  await publish({
    ...requestReplay(1, postObserved),
    model: { ...options.message.model, observation: undefined },
  })
  await waitUntilRendered(revisionAt(1))
  const lineWithoutSelection = await readRequestLine()
  // protects=with the playhead before the first recorded stop no page request line shows, also right after one showed, so no moment's requests read as the present state; fails_when=the line stays after the selection is gone, or the block keeps a second line; no_claim=the host's choice of the selected observation (studyWorkspacePageRequests.test.ts)
  cases.push({
    name: 'the page request line shown at a selected moment is gone when no observation is selected',
    actual: { lineBeforeLeaving, lineWithoutSelection },
    passed:
      lineBeforeLeaving.lines.length === 2 &&
      lineWithoutSelection.lines.length === 1 &&
      lineWithoutSelection.lines[0] ===
        'No source or values were observed by this recorded position.',
  })
  // A study saved before format 26 never kept the fact, so the host sends its moment without a page request sentence.
  const [olderMoment] = requestMoments('').map(
    ({ pageRequestsSentence: _none, ...moment }) => moment,
  )
  await render({ ...requestReplay(0, ''), moments: [olderMoment] })
  const olderReplayLine = await readRequestLine()
  await render({ ...requestHistory(0, ''), moments: [olderMoment] })
  const olderHistoryLine = await readRequestLine()
  // protects=a learner who reopens a study saved before format 26 reads the selected moment's line alone, in the replay and as history, with no page request line, no empty second line and no claim that requests were not recorded; fails_when=the pane writes a line for a moment without a sentence ("Page requests: undefined", the not-recorded sentence or a stray line break); no_claim=the host's choice to send no sentence for an older study (studyWorkspacePageRequests.test.ts), native webview fonts and theme (stand-ins: the Study message the host posts)
  cases.push({
    name: 'a moment of a study saved before format 26 shows no page request line, in the replay and read as history',
    actual: { olderReplayLine, olderHistoryLine },
    passed:
      olderReplayLine.visible &&
      olderReplayLine.lines.length === 1 &&
      olderReplayLine.lines[0] ===
        'After operation 4 · Server action · src/lib/reserve.ts:12 · Recorded observation · 2.00 s' &&
      olderHistoryLine.visible &&
      olderHistoryLine.lines.length === 1 &&
      olderHistoryLine.lines[0].startsWith('Captured observation — history · '),
  })
  // The longest sentence a run can save: eight 2,048-character paths with no space to break at.
  const longestLineCases = []
  for (const width of [960, 461]) {
    await page.setViewportSize({ width, height: 640 })
    await render(requestReplay(0, options.longestPageRequestsSentence))
    const line = await readRequestLine()
    const pageOverflows = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    )
    if (width === 461)
      await page.screenshot({
        path: `${options.output}/page-requests-longest-line.png`,
      })
    longestLineCases.push({
      width,
      lineCount: line.lines.length,
      labelled:
        line.lines[1] ===
        `Page requests: ${options.longestPageRequestsSentence}`,
      ownLineBelow: line.ownLineBelow,
      wrapsInside: line.wrapsInside,
      pageOverflows,
    })
  }
  // protects=a learner who selects a moment whose pause saved the longest sentence a run can keep (the entry-load window, eight 2,048-character paths without a space) reads it whole on its own line, wrapped inside the pane at the desktop layout's wide pane and its side column, with no horizontal scrolling; fails_when=a path without a break point runs past the pane's edge (the block or the page scrolls sideways), or the line is cut or loses its label; no_claim=native webview fonts and theme, and how far the pane scrolls down (stand-ins: the Study message the host posts, the sentence from the product's own wording)
  cases.push({
    name: 'the longest page request sentence a run can save wraps inside the pane without horizontal overflow, at 960 and 461 px',
    actual: longestLineCases,
    passed: longestLineCases.every(
      (entry) =>
        entry.lineCount === 2 &&
        entry.labelled &&
        entry.ownLineBelow &&
        entry.wrapsInside &&
        !entry.pageOverflows,
    ),
  })

  // Cycle 0167 ship review (p3/red-team#1): the block keeps its line breaks so the page request line stands on a row of its own; a line break saved inside the line that names the moment (the operation title the API request note quotes, the route a pause name holds) must not draw a row of its own.
  const lineSeparators = {
    'line feed': '\n',
    'carriage return and line feed': '\r\n',
    'carriage return': '\r',
    'next line': '\u0085',
    'line separator': '\u{2028}',
    'paragraph separator': '\u{2029}',
    'line tabulation': '\v',
    'form feed': '\f',
  }
  /** The saved sentence of the API request note, quoting the title of operation 4 with `separator` inside it. */
  const titledApiSentence = (separator) =>
    `While the API paused here, the page's POST /api/orders, sent after operation 4 "Add${separator}booking", was the only request waiting for it; Codebook matched it by time and did not read it inside the API.`
  /** The moments of `requestMoments` with the page's POST observed, whose selected moment also carries the given API request sentence. */
  const apiNoteMoments = (apiRequestSentence) =>
    requestMoments(postObserved).map((moment) => ({
      ...moment,
      apiRequestSentence,
    }))
  /** Reads the selected-observation block as the learner sees it: its text lines, its rendered lines (`innerText`), whether the last character of `from` and the first of `to` share a row, whether the page request line starts below the line before it, and whether it holds markup; `whiteSpaceNormalOneRow` reads the same row with the block's white-space set back to normal (its style before Cycle 0167), for comparison only. */
  const readMomentRow = (from, to) =>
    page.evaluate(
      ({ from, to }) => {
        const block = document.getElementById('observation')
        const text = block.textContent
        const box = (offset) => {
          const range = document.createRange()
          range.setStart(block.firstChild, offset)
          range.setEnd(block.firstChild, offset + 1)
          return range.getBoundingClientRect()
        }
        const fromAt = text.indexOf(from) + from.length - 1,
          toAt = text.indexOf(to),
          requestBreakAt = text.lastIndexOf('\nPage requests: ')
        const oneRow = () => Math.abs(box(toAt).top - box(fromAt).top) < 0.5
        const reading = {
          lines: text.split('\n'),
          renderedLines: block.innerText.split('\n').length,
          oneRow: oneRow(),
          requestLineBelow:
            requestBreakAt > 0 &&
            box(requestBreakAt + 1).top >= box(requestBreakAt - 1).bottom - 0.5,
          markupElements: block.childElementCount,
        }
        block.style.whiteSpace = 'normal'
        reading.whiteSpaceNormalOneRow = oneRow()
        block.style.whiteSpace = ''
        return reading
      },
      { from, to },
    )
  await page.setViewportSize({ width: 960, height: 640 })
  const noteRows = []
  for (const [separator, character] of Object.entries(lineSeparators)) {
    await render({
      ...requestReplay(0, postObserved),
      moments: apiNoteMoments(titledApiSentence(character)),
    })
    if (separator === 'line feed')
      await page.screenshot({
        path: `${options.output}/api-request-note-one-line.png`,
      })
    noteRows.push({
      separator,
      branch: 'replay',
      ...(await readMomentRow('"Add', 'booking"')),
    })
  }
  await render({
    ...requestHistory(0, postObserved),
    moments: apiNoteMoments(titledApiSentence('\n')),
  })
  noteRows.push({
    separator: 'line feed',
    branch: 'history',
    ...(await readMomentRow('"Add', 'booking"')),
  })
  // protects=a learner who selects an API server stop whose saved note quotes an operation title holding a line break reads the note on the line that names the stop, the title's break shown as one space, and the page request line still on a row of its own under it, in the replay and read as history; fails_when=a line feed, carriage return, next line, line or paragraph separator, line tabulation or form feed in the title starts a row of its own, or the page request line joins the line above; no_claim=native webview fonts and theme (stand-ins: the Study message the host posts)
  cases.push({
    name: 'an API request note quoting a title with a line break stays on the line that names the moment, with the page request line under it',
    actual: noteRows,
    passed: noteRows.every(
      (row) =>
        row.lines.length === 2 &&
        (row.branch === 'replay'
          ? row.lines[0] ===
            `After operation 4 · Server action · src/lib/reserve.ts:12 · Recorded observation · 2.00 s · ${titledApiSentence(' ')}`
          : row.lines[0].startsWith('Captured observation — history · ') &&
            row.lines[0].endsWith(` · ${titledApiSentence(' ')}`)) &&
        row.lines[1] === `Page requests: ${postObserved}` &&
        row.renderedLines === 2 &&
        row.oneRow &&
        row.requestLineBelow &&
        row.markupElements === 0,
    ),
  })
  // A route saved with a line break: a study file holds any character there, and a run's own path may hold a line separator.
  const nameRows = []
  for (const separator of ['line feed', 'line separator']) {
    const character = lineSeparators[separator]
    const name = `After operation 4 · Route handler POST /api/new${character}bookings · app/api/new${character}bookings/route.ts:3`
    const [moment] = requestMoments(postObserved)
    await render({
      ...requestReplay(0, postObserved),
      moments: [
        {
          ...moment,
          title: name,
          pauseName: {
            state: 'After operation 4',
            kind: `Route handler POST /api/new${character}bookings`,
            path: `app/api/new${character}bookings/route.ts`,
            line: 3,
            text: name,
          },
        },
      ],
    })
    nameRows.push({
      separator,
      ...(await readMomentRow('/api/new', 'bookings')),
    })
  }
  // protects=a learner who selects a stop whose saved pause name holds a line break (a route handler's route) reads the name on one line in the selected-observation text, with the page request line under it; fails_when=the route's line feed or line separator starts a row of its own in the block; no_claim=the selected-stop label, the announcement and the Observed moments list, other elements whose style keeps no line break; native webview fonts and theme
  cases.push({
    name: 'a pause name holding a line break stays on one line in the selected-observation text, with the page request line under it',
    actual: nameRows,
    passed: nameRows.every(
      (row) =>
        row.lines.length === 2 &&
        row.lines[0] ===
          'After operation 4 · Route handler POST /api/new bookings · app/api/new bookings/route.ts:3 · Recorded observation · 2.00 s' &&
        row.lines[1] === `Page requests: ${postObserved}` &&
        row.renderedLines === 2 &&
        row.oneRow &&
        row.requestLineBelow,
    ),
  })

  // Cycle 0138 T1: the timeline's width follows the position label's width, so it must not change when the time gains a digit, which it does at ten minutes since Cycle 0213.
  // protects=a learner's click aimed at a stop's tick on the timeline lands on that tick while a replay plays past ten minutes, because the timeline keeps its width; fails_when=the slider is narrower or wider at 10:00 than at 9:59, or at 0:10 than at 0:09, by more than 0.5 px, in either pane at either width, the slider is hidden or under 40 px at any time, or a label's text changes; no_claim=native webview fonts and zoom (stand-ins: Chromium with the product's own styles and a simulated host message)
  const longReplay = (step, presentedMs) =>
    operationReplay(step, {
      presentedMs,
      range: { startMs: 0, endMs: 955820, endKnown: true },
      historyTimeline: {
        status: 'mapped',
        gaps: [{ startMs: 955450, endMs: 955820 }],
        recordedPoints: [2000, 60000],
      },
    })
  const timelineWidths = [],
    timelineTexts = []
  for (const [pane, pageHtml] of [
    ['context', options.html],
    ['moments', options.momentsHtml],
  ]) {
    for (const width of [420, 960]) {
      await page.setViewportSize({ width, height: 640 })
      await render(longReplay(0, 9990), pageHtml)
      let step = 0
      for (const presentedMs of [9990, 10000, 599990, 600000]) {
        await publish(longReplay(step + 1, presentedMs))
        await waitUntilRendered(revisionAt(step + 1))
        step += 1
        const read = await page.evaluate(() => ({
          width: document.getElementById('playhead').getBoundingClientRect()
            .width,
          text: document.getElementById('playback-position').textContent,
        }))
        timelineWidths.push({ pane, width, presentedMs, track: read.width })
        timelineTexts.push(read.text)
      }
    }
  }
  const trackAt = (pane, width, presentedMs) =>
    timelineWidths.find(
      (entry) =>
        entry.pane === pane &&
        entry.width === width &&
        entry.presentedMs === presentedMs,
    )?.track
  const steady = ['context', 'moments'].every((pane) =>
    [420, 960].every(
      (width) =>
        Math.abs(trackAt(pane, width, 9990) - trackAt(pane, width, 10000)) <=
          0.5 &&
        Math.abs(trackAt(pane, width, 599990) - trackAt(pane, width, 600000)) <=
          0.5,
    ),
  )
  cases.push({
    name: 'the timeline keeps its width when the time gains a digit at ten minutes, in both panes at 420 and 960 px',
    actual: { timelineWidths, timelineTexts },
    passed:
      steady &&
      timelineTexts.length === 16 &&
      timelineTexts.includes('9:59 / 15:55') &&
      timelineTexts.includes('10:00 / 15:55') &&
      timelineTexts.includes('0:09 / 15:55') &&
      timelineTexts.includes('0:10 / 15:55') &&
      timelineWidths.every((entry) => entry.track > 40),
  })
}

const report = {
  mode,
  qualification:
    'Compiled product HTML and real Chromium input; simulated host transport, not native acceptance.',
  compiled: 'extension/dist/ui/studyHtml.js',
  compiledSha256: createHash('sha256')
    .update(await readFile(new URL('../dist/ui/studyHtml.js', import.meta.url)))
    .digest('hex'),
  cases: [],
}
// A loopback secure context supplies the real crypto API; never patch the product's focus identity generator.
const server = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html')
  response.end('<!doctype html><title>Codebook reading pose control</title>')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}/`
// The check and its fixtures reach `run-code` as one function in a file it loads itself (`--filename`): handed over as one command argument, the pane's page alone exceeds the size the system allows for one argument, and the script could not start (E2BIG, Cycle 0046 row 333).
const flowPath = `${output}/flow.js`
let recording = false
try {
  await writeFile(
    flowPath,
    readerDomFlowText(check, {
      html,
      momentsHtml,
      message,
      output,
      url,
      // The longest sentence a run can save, built by the product's own wording outside the page.
      longestPageRequestsSentence: longestPageRequestsFact().sentence,
    }),
  )
  await command(['open', 'about:blank'], 'open')
  await command(
    [
      'run-code',
      `async page => { await page.setViewportSize({ width: 390, height: 640 }); await page.screencast.start({ path: ${JSON.stringify(`${output}/flow.webm`)}, size: { width: 390, height: 640 } }); }`,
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
  // Each owned resource must close even when saving evidence or stopping its recording fails.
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
