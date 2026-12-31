import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** Reads the tabs of the editor's columns from left to right. */
function columns(harness: Harness): string[][] {
  return harness.groups.map((group) => group.tabs.map(({ label }) => label))
}

/** Reads the page the Application pane shows. */
function applicationPage(harness: Harness): string {
  return harness.reader['app']?.webview.html ?? ''
}

/** Makes a window with the learner's `dw` in its only column and a closed Study, whose last run ended and left a picture. */
async function windowAfterARun(): Promise<Harness> {
  const harness = await recordedReaderHarness(true, true)
  await harness.reader.close()
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.focusMutableDraft('dw', 1)
  harness.closeDisposedPanelTabsLater()
  harness.letStartsOpenStudy()
  return harness
}

/** Starts a browser run as `codebook_start` does and waits until it is prepared. */
async function startBrowserRun(harness: Harness): Promise<void> {
  harness.service.start({
    instanceId: harness.service.instanceId,
    profile: 'repository-browser',
    configuration: harness.configuration,
    key: randomUUID(),
  })
  await [...harness.service.records.values()].at(-1)!.preparation
}

/** What the learner can have on the screen when the chat starts a browser run. */
const BEFORE_THE_START = {
  'with the Study closed': async () => {},
  'with the Study open on Overview, as a chat opened it': async (
    harness: Harness,
  ) => {
    const state = harness.reader.presentationState()
    await harness.reader.changePresentation(
      {
        presentationId: state.presentationId,
        expectedRevision: state.presentationControlRevision,
        mode: 'study-workspace',
        action: 'select',
      },
      'agent',
    )
    await readerSeams(harness).receive(
      {
        type: 'tab',
        revision: harness.reader.inspect().view!.revision,
        tab: 'overview',
      },
      'context',
    )
  },
  'with a saved replay open': async (harness: Harness) => {
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
    await harness.controller.settle()
  },
} as const

for (const [state, arrange] of Object.entries(BEFORE_THE_START))
  // protects=the Study stands as a third column beside the Application and the source through a whole browser run (seen natively in VS Code and Cursor); fails_when=the start leaves the Study closed, on another tab or on a replay
  test(`a browser run started ${state} stands as the Application on the left and the source on the right, without a third column`, async () => {
    // Arrange
    const harness = await windowAfterARun()
    try {
      await arrange(harness)

      // Act
      await startBrowserRun(harness)

      // Assert
      assert.equal(harness.groups.length, 2)
      assert.deepEqual(columns(harness)[0], ['codebook · Application'])
      assert.equal(columns(harness).flat().includes('codebook · Study'), false)
      const { state: reader, reader: shown } =
        harness.reader.presentationState()
      assert.equal(reader, 'open')
      assert.equal(shown.contentTab, 'live')
      assert.equal(shown.followingCurrentRun, true)
    } finally {
      await harness.close()
    }
  })

for (const [place, isArranged] of [
  ['the Study', false],
  ['the panes of the run before', true],
] as const)
  // protects=a question about the `todos` app shows the last picture of the `board` app until the new page comes (seen natively).
  test(`a browser run started beside ${place} shows nothing of the older study while its own page is not there yet`, async () => {
    // Arrange
    const harness = await windowAfterARun()
    try {
      await harness.reader.open()
      if (isArranged) await harness.reader.action('return-current')
      const pageBefore = applicationPage(harness)
      let pageDuringPreparation = ''
      const makeWayForRun = harness.reader.makeWayForRun.bind(harness.reader)
      harness.reader.makeWayForRun = async (needsReader): Promise<void> => {
        await makeWayForRun(needsReader)
        pageDuringPreparation = applicationPage(harness)
      }

      // Act
      await startBrowserRun(harness)

      // Assert
      assert.match(pageBefore, /<img /)
      assert.match(pageDuringPreparation, /Codebook is checking the project\./)
      assert.match(pageDuringPreparation, /Waiting for <span id="waited">0 s</)
      assert.doesNotMatch(pageDuringPreparation, /<img /)
    } finally {
      await harness.close()
    }
  })

// Value: protects=the learner who watches the Application while the development server starts and compiles the page; fails_when=the view keeps the words it had at the start, or is written anew at each look, which would flicker; no_claim=the seconds, which the page counts by itself
test('the Application says what a run waits for as it changes, until the page is there', async () => {
  // Arrange
  const harness = await windowAfterARun()
  let letPrepare = (): void => undefined
  // Made before the run, which may prepare later than the page shows its first words.
  const mayPrepare = new Promise<void>((resolve) => {
    letPrepare = resolve
  })
  try {
    await harness.reader.open()
    const environment = harness.service.environment
    const createRuntime = environment.createRuntime.bind(environment)
    const startedAtMs = Date.now() - 65_000
    let text = 'The development server is starting.'
    environment.createRuntime = async (...arguments_) => {
      const runtime = await createRuntime(...arguments_)
      const view = runtime.view.bind(runtime),
        prepare = runtime.prepare.bind(runtime)
      let isPreparing = true
      runtime.view = () => ({
        ...view(),
        ...(isPreparing && {
          preparationWait: { text, startedAtMs },
        }),
      })
      runtime.prepare = async (): Promise<void> => {
        await mayPrepare
        isPreparing = false
        await prepare()
      }
      return runtime
    }
    const prepared = startBrowserRun(harness)
    const pageWith = (words: string) =>
      waitUntil(async () => {
        // As the reader's own timer does.
        await harness.reader['refresh']()
        const page = applicationPage(harness)
        return page.includes(words) ? page : undefined
      }, `the words "${words}"`)

    // Act
    const pageAtStart = await pageWith('The development server is starting.')
    await harness.reader['refresh']()
    const pageAfterAnotherLook = applicationPage(harness)
    text = 'The development server has not answered /shop yet.'
    const pageAtCompile = await pageWith('not answered /shop')
    letPrepare()
    await prepared
    await harness.reader['refresh']()

    // Assert
    assert.match(pageAtStart, /Waiting for <span id="waited">1 min \d+ s</)
    assert.equal(pageAfterAnotherLook, pageAtStart)
    assert.match(
      pageAtCompile,
      /The development server has not answered \/shop yet\./,
    )
    assert.doesNotMatch(applicationPage(harness), /answered \/shop/)
  } finally {
    letPrepare()
    await harness.close()
  }
})

// protects=the reader saves the new run while it leaves the replay, then the editor refuses its layout: the answer said that nothing was saved, while Saved studies kept a study that never ended.
test('a browser run refused after the reader already saved it is told as saved, and its study ends', async () => {
  // Arrange
  const harness = await windowAfterARun()
  try {
    await BEFORE_THE_START['with a saved replay open'](harness)
    harness.reader['open'] = async (): Promise<void> => {
      throw new Error('The editor kept its columns.')
    }

    // Act
    await startBrowserRun(harness)
    const run = [...harness.service.records.values()].at(-1)!
    await waitUntil(
      async () => {
        // As the reader's own timer does.
        await harness.reader['refresh']()
        return harness.service.state(run).historyOutcome.status !== 'pending'
      },
      'the end of the refused run in the library',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    const library = await harness.reader.learningStorage()
    const studies = await library.list()
    const { historyOutcome } = harness.service.state(run)
    assert.equal(run.error?.causeDetail, 'The editor kept its columns.')
    assert.equal(historyOutcome.reason, undefined)
    assert.equal(historyOutcome.status, 'saved')
    assert.deepEqual(
      studies.flatMap(({ id, outcome }) =>
        id.endsWith(run.id) ? [outcome] : [],
      ),
      ['not-demonstrated'],
    )
  } finally {
    await harness.close()
  }
})

// protects=a window whose Study cannot be opened costs the learner the run, which can show its page without the Study.
test('a browser run goes on when the editor refuses to open the Study', async () => {
  // Arrange
  const harness = await windowAfterARun()
  try {
    harness.reader['open'] = async (): Promise<void> => {
      throw new Error('The editor kept its columns.')
    }

    // Act
    await startBrowserRun(harness)

    // Assert
    const run = [...harness.service.records.values()].at(-1)!
    assert.equal(run.stopped, false)
    assert.equal(run.error, undefined)
  } finally {
    await harness.close()
  }
})
