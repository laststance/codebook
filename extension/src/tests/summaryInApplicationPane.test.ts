import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { viewportHtml } from '../runtimeSupport/utils/viewportHtml'
import type * as SummaryInApplicationPaneModule from '../studyWorkspace/summaryInApplicationPane'
import type { SummaryPartRequest } from '../studyWorkspace/summaryPartMessages'
import type * as SummarySurfacesModule from '../studyWorkspace/summarySurfaces'

import { loadModule } from './utils/loadModule'

/** The editor's event emitter, as far as the summary uses it. */
class EventEmitter {
  private readonly listeners = new Set<(value: unknown) => void>()
  event = (listener: (value: unknown) => void) => {
    this.listeners.add(listener)
    return { dispose: () => this.listeners.delete(listener) }
  }
  fire(value?: unknown): void {
    for (const listener of this.listeners) listener(value)
  }
}

/** Makes the summary of a fake Application pane whose page the test plays. */
async function summaryPane() {
  const { SummaryInApplicationPane } = await loadModule<
    typeof SummaryInApplicationPaneModule
  >(resolve(__dirname, '../studyWorkspace/summaryInApplicationPane.js'), {
    vscode: { EventEmitter },
  })
  const messages = new EventEmitter(),
    viewStates = new EventEmitter(),
    disposals = new EventEmitter()
  const asked: SummaryPartRequest[] = []
  const pane = {
    visible: true,
    webview: {
      onDidReceiveMessage: messages.event,
      postMessage: async (request: SummaryPartRequest) => {
        asked.push(structuredClone(request))
        return true
      },
    },
    onDidChangeViewState: viewStates.event,
    onDidDispose: disposals.event,
  }
  const kept: number[] = []
  const summary = new SummaryInApplicationPane(pane as never, {
    read: () => 0.6,
    keep: (share) => kept.push(share),
  })
  const heard: unknown[] = [],
    visibility: boolean[] = []
  summary.webview.onDidReceiveMessage((message: unknown) => heard.push(message))
  summary.onDidChangeVisibility(() => visibility.push(summary.visible))
  /** Reports as a page of the pane does. */
  const report = (page: string, content: unknown): void =>
    messages.fire({ type: 'codebook-summary', page, content })
  return {
    summary,
    pane,
    asked,
    kept,
    heard,
    visibility,
    report,
    viewStates,
    disposals,
  }
}

/** Makes the places of the summary in Cursor during a replay, with a pane whose new state the editor reports a moment after `reveal`, as VS Code's extension host does. */
async function cursorSurfaces() {
  const place = (name: string): string =>
    resolve(__dirname, `../studyWorkspace/${name}.js`)
  const { SummarySurfaces } = await loadModule<typeof SummarySurfacesModule>(
    place('summarySurfaces'),
    { vscode: { EventEmitter } },
    {},
    {
      './summaryInApplicationPane': place('summaryInApplicationPane'),
      './summaryPlaceChoice': place('summaryPlaceChoice'),
    },
  )
  const { pane, asked, report, viewStates } = await summaryPane()
  Object.assign(pane.webview, { html: '' })
  const kept = new Map<string, unknown>()
  const memory = {
    get: (key: string) => kept.get(key),
    update: async (key: string, value: unknown) => void kept.set(key, value),
  }
  const heard: unknown[] = []
  const surfaces = new SummarySurfaces({
    context: { globalState: memory, workspaceState: memory },
    app: pane,
    summaryComposition: true,
    isCursorHost: () => true,
    bindSummarySurface: (surface: SummarySurfacesModule.SummarySurface) =>
      surface.webview.onDidReceiveMessage((message) => heard.push(message)),
    summaryPlaceChanged: () => surfaces.giveDocument(),
    revealPane: () =>
      setImmediate(() => {
        pane.visible = true
        viewStates.fire()
      }),
    privateRoots: () => [],
  } as never)
  surfaces.notePane(pane as never)
  return { surfaces, pane, asked, heard, report, viewStates }
}

/** The kinds of what the pane's page was asked, in order. */
const kindsOf = (asked: SummaryPartRequest[]): string[] =>
  asked.map((request) => request.content.kind)

// Value: protects=the summary comes with whichever page the pane shows: each page names itself and gets the summary with the learner's share; fails_when=a page written for the next moment or replay stays without its summary, or a message goes to a page that is gone; no_claim=the page's own script (Reader DOM check)
test('every page of the Application pane gets the Learning summary, and an earlier page is not heard any more', async () => {
  // Arrange
  const { summary, asked, heard, report } = await summaryPane()
  const first = randomUUID(),
    second = randomUUID()
  summary.webview.html = '<p>summary</p>'
  const askedWithoutPage = asked.length

  // Act
  report(first, { kind: 'page-ready' })
  report(first, { kind: 'message', message: { type: 'ready' } })
  report(second, { kind: 'page-ready' })
  report(first, { kind: 'message', message: { type: 'from-the-first' } })
  report(second, { kind: 'message', message: { type: 'from-the-second' } })

  // Assert
  assert.equal(askedWithoutPage, 0)
  assert.deepEqual(
    asked.map(({ page, content }) => ({ page, content })),
    [first, second].map((page) => ({
      page,
      content: {
        kind: 'document',
        html: '<p>summary</p>',
        share: 0.6,
        isHidden: false,
        hadKeyboard: false,
      },
    })),
  )
  assert.deepEqual(heard, [{ type: 'ready' }, { type: 'from-the-second' }])
})

// Value: protects=no recorded moment waits for a summary nobody can see; fails_when=a summary that loads, that the learner hid, or that stands behind another tab counts as shown; no_claim=what the reader does with it
test('the Learning summary counts as shown only while its page runs, is not hidden and has no tab in front', async () => {
  // Arrange
  const { summary, pane, visibility, report, viewStates } = await summaryPane()
  const page = randomUUID()

  // Act
  summary.webview.html = '<p>summary</p>'
  report(page, { kind: 'page-ready' })
  const whileLoading = summary.visible
  report(page, { kind: 'message', message: { type: 'ready' } })
  report(page, { kind: 'hidden', isHidden: true })
  summary.show()
  pane.visible = false
  viewStates.fire()
  pane.visible = true
  viewStates.fire()
  report(randomUUID(), { kind: 'page-ready' })

  // Assert
  assert.equal(whileLoading, false)
  assert.deepEqual(visibility, [true, false, true, false, true, false])
})

// Value: protects=the learner's keyboard over a page that is written again while it stands in the summary, as when they choose another saved study there; fails_when=the next page is not told, or is told although the learner went on; no_claim=that the page then takes it (Reader DOM check)
test('the next page is told that the keyboard stood in the Learning summary, and not once the learner left it', async () => {
  // Arrange
  const { summary, asked, report } = await summaryPane()
  const pages = [randomUUID(), randomUUID(), randomUUID()] as const
  summary.webview.html = '<p>summary</p>'
  report(pages[0], { kind: 'page-ready' })

  // Act
  report(pages[0], {
    kind: 'message',
    message: { type: 'pane-focus', focused: true },
  })
  report(pages[1], { kind: 'page-ready' })
  report(pages[1], {
    kind: 'message',
    message: { type: 'pane-focus', focused: false },
  })
  report(pages[2], { kind: 'page-ready' })

  // Assert
  assert.deepEqual(
    asked.map(({ content }) =>
      content.kind === 'document' ? content.hadKeyboard : content.kind,
    ),
    [false, true, false],
  )
})

// Value: protects=the learner who went to the chat while the pane's page was written again: the page that is gone no longer says that the summary has the keyboard; fails_when=the reader goes on believing the old page, and gives the summary the keyboard or moves it out of the chat; no_claim=what the reader does with the report
test('with a new page the last word of the old one counts no more: the summary has no keyboard until the new page says so', async () => {
  // Arrange
  const { summary, heard, visibility, report } = await summaryPane()
  const first = randomUUID(),
    second = randomUUID()
  summary.webview.html = '<p>summary</p>'
  report(first, { kind: 'page-ready' })
  report(first, { kind: 'message', message: { type: 'ready' } })
  report(first, {
    kind: 'message',
    message: { type: 'pane-focus', focused: true },
  })
  const heardBefore = heard.length

  // Act: the pane's page is about to be written; its successor starts and has no keyboard.
  summary.expectPage()
  const whileWriting = {
    heard: structuredClone(heard.slice(heardBefore)),
    isShown: summary.visible,
  }
  report(first, { kind: 'message', message: { type: 'from-the-old-page' } })
  report(second, { kind: 'page-ready' })
  report(second, { kind: 'message', message: { type: 'ready' } })

  // Assert
  assert.deepEqual(whileWriting, {
    heard: [{ type: 'pane-focus', focused: false }],
    isShown: false,
  })
  assert.equal(
    heard.some(
      (message) => JSON.stringify(message) === '{"type":"from-the-old-page"}',
    ),
    false,
  )
  assert.deepEqual(visibility, [true, false, true])
})

// Value: protects=Learning summary pressed while a tab of the learner stands in front of the pane: the pane comes forward and the summary gets the keyboard, as when the pane is in front; fails_when=the request ends because the editor has not yet reported the pane as visible, and the pane comes without the keyboard; no_claim=the page's own part of it (Reader DOM check)
test('the summary gets the keyboard also when a tab stood in front of the pane until the learner asked for it', async () => {
  // Arrange
  const { surfaces, pane, asked, report, viewStates } = await cursorSurfaces()
  const page = randomUUID()
  report(page, { kind: 'page-ready' })
  report(page, { kind: 'message', message: { type: 'ready' } })
  pane.visible = false
  viewStates.fire()
  asked.length = 0

  // Act
  await surfaces.bringForward(false, () => undefined, undefined)

  // Assert
  assert.deepEqual(kindsOf(asked), ['show', 'keyboard'])
})

// Value: protects=the time between the write of the pane's page and the start of the new one: the summary of the old page is gone already; fails_when=the reader counts the old summary as shown and as the holder of the keyboard until the new page speaks, which a page that cannot run never does; no_claim=what the reader does with it
test('from the moment the pane’s page is written again its old summary is neither shown nor the holder of the keyboard', async () => {
  // Arrange
  const { surfaces, heard, report } = await cursorSurfaces()
  const page = randomUUID()
  report(page, { kind: 'page-ready' })
  report(page, { kind: 'message', message: { type: 'ready' } })
  report(page, {
    kind: 'message',
    message: { type: 'pane-focus', focused: true },
  })
  const isShownBefore = surfaces.current()?.visible

  // Act
  surfaces.completePage(viewportHtml('recording'))

  // Assert
  assert.deepEqual(
    {
      isShownBefore,
      isShown: surfaces.current()?.visible,
      lastHeard: structuredClone(heard.at(-1)),
    },
    {
      isShownBefore: true,
      isShown: false,
      lastHeard: { type: 'pane-focus', focused: false },
    },
  )
})

// Value: protects=the keyboard of the learner's own open when the summary's page is slow: the request comes with the page; fails_when=a request before the page runs is lost, and the summary never gets the keyboard; no_claim=that the page asks whether the pane has the keyboard (Reader DOM check)
test('a request for the keyboard while the summary loads goes along with its page, and only once', async () => {
  // Arrange
  const { summary, asked, report } = await summaryPane()
  const pages = [randomUUID(), randomUUID()] as const
  summary.webview.html = '<p>summary</p>'

  // Act
  summary.takeKeyboard()
  report(pages[0], { kind: 'page-ready' })
  report(pages[0], { kind: 'message', message: { type: 'ready' } })
  report(pages[1], { kind: 'page-ready' })

  // Assert
  assert.deepEqual(
    asked.map(({ content }) =>
      content.kind === 'document' ? content.hadKeyboard : content.kind,
    ),
    [true, false],
  )
})

// Value: protects=the pane's other messages and its bounds: the application's page speaks through the same channel; fails_when=a painted frame, a share out of bounds or an unknown report changes the summary; no_claim=the application's own messages
test('messages of the application and shares out of bounds change nothing of the Learning summary', async () => {
  // Arrange
  const { summary, asked, kept, heard, report } = await summaryPane()
  const page = randomUUID()
  summary.webview.html = '<p>summary</p>'
  report(page, { kind: 'page-ready' })

  // Act
  report(page, { kind: 'share', share: 0.7 })
  report(page, { kind: 'share', share: 0.99 })
  report(page, { kind: 'painted' })
  report('no page', { kind: 'page-ready' })

  // Assert
  assert.deepEqual(kept, [0.7])
  assert.deepEqual(heard, [])
  assert.deepEqual(kindsOf(asked), ['document'])
})

// Value: protects=leaving a replay and closing the pane: the page is asked to take the summary out, and a closed pane is asked nothing; fails_when=the summary of a closed replay stays below the application, or a message goes to a disposed pane, which throws in the editor; no_claim=the page's own cleanup
test('an empty page takes the Learning summary out of the pane, and a closed pane is asked nothing more', async () => {
  // Arrange
  const { summary, asked, report, disposals } = await summaryPane()
  const page = randomUUID()
  let disposed = 0
  summary.onDidDispose(() => disposed++)
  summary.webview.html = '<p>summary</p>'
  report(page, { kind: 'page-ready' })

  // Act
  summary.webview.html = ''
  disposals.fire()
  const isDelivered = await summary.webview.postMessage({ type: 'study' })

  // Assert
  assert.deepEqual(
    { kinds: kindsOf(asked), isDelivered, disposed, isShown: summary.visible },
    {
      kinds: ['document', 'withdraw'],
      isDelivered: false,
      disposed: 1,
      isShown: false,
    },
  )
})
