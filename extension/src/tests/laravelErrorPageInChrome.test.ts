import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test, type TestContext } from 'node:test'

import { ErrorPages } from '../configuredBrowserRun/errorPages'
import type { Cdp } from '../runtimeSupport/cdp'
import { SecretFrameGate } from '../runtimeSupport/secretFrameGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { closeRealChrome, openRealChromePage } from './utils/realChromePage'

after(closeRealChrome)

/** A page of one colour, with a form whose answer is the error page, and one that asks for it by a script and draws the answer in a dialog, as Inertia does. */
const FORM_PAGE = `<!doctype html><body style="margin:0;background:#0f0">
<form method="post" action="/fails"><button>Save</button></form>
<script>
  async function saveByScript(path) {
    const answer = await fetch(path, { method: 'POST' })
    const frame = document.createElement('iframe')
    frame.style = 'position:fixed;inset:0;width:100%;height:100%;border:0'
    frame.srcdoc = await answer.text()
    document.body.append(frame)
  }
</script></body>`
/** The error page: red, where Laravel's would print the cookies. */
const ERROR_PAGE =
  '<!doctype html><body style="margin:0;background:#f00"><h1>RuntimeException</h1><p>No order.</p></body>'
/** The page the learner opens after it. */
const NEXT_PAGE =
  '<!doctype html><body style="margin:0;background:#00f"></body>'

/** What each failing address answers with: an exception, and an HTTP error that Laravel has no page of its own for. */
const FAILURES: Record<string, number> = { '/fails': 500, '/refuses': 405 }

/** Serves the three pages. @returns The application's origin. */
async function serveApplication(context: TestContext): Promise<string> {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    const failure = FAILURES[request.url ?? '']
    response.statusCode = failure ?? 200
    response.end(
      failure ? ERROR_PAGE : request.url === '/next' ? NEXT_PAGE : FORM_PAGE,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  return `http://127.0.0.1:${port}`
}

/** Names the colour in the lower middle of a picture, which the page itself decodes. */
async function colourOf(cdp: Cdp, png: string): Promise<string> {
  const { result } = await cdp.request('Runtime.evaluate', {
    expression: `(async () => {
      const image = new Image()
      image.src = 'data:image/png;base64,${png}'
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const drawing = canvas.getContext('2d')
      drawing.drawImage(image, 0, 0)
      return drawing.getImageData(image.width / 2, image.height * 0.8, 1, 1).data.join()
    })()`,
    awaitPromise: true,
    returnByValue: true,
  })
  const names: Record<string, string> = {
    '0,255,0,255': 'form',
    '255,0,0,255': 'error page',
    '0,0,255,255': 'next page',
    '255,255,255,255': 'blank',
  }
  return names[String(result.value)] ?? String(result.value)
}

/**
 * Records a real page as a run does: each frame of the screencast and one picture at the end of each step are kept only when the gate lets them through.
 * @param steps - What the learner does, each as an expression of the page, and the title-free condition that says it is done.
 * @returns What the kept pictures show, and what was told.
 */
async function recordedThrough(
  context: TestContext,
  steps: { does: string; until: string }[],
): Promise<{ kept: string[]; told: string[] } | undefined> {
  const page = await openRealChromePage(context, '<body></body>')
  if (!page) return undefined
  const { cdp } = page
  const origin = await serveApplication(context)
  const gate = new SecretFrameGate({ evaluate: async () => undefined })
  const told: string[] = []
  const errorPages = new ErrorPages({
    gate,
    isOwned: (asked) => asked === origin,
    mask: (text) => text,
    tell: (sentence) => told.push(sentence),
  })
  const pictures: string[] = []
  const verdicts: Promise<unknown>[] = []
  const keep = (data: string, fromMs: number, toMs: number): void => {
    verdicts.push(
      gate.admitCapture(fromMs, toMs).then((verdict) => {
        if (verdict === 'pass') pictures.push(data)
      }),
    )
  }
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (!frame.parentId) errorPages.noteDocument(frame.loaderId)
  })
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const takenAtMs = (metadata.timestamp ?? Date.now() / 1000) * 1000
    keep(data, takenAtMs, takenAtMs)
    void cdp.requestQuietly('Page.screencastFrameAck', { sessionId })
  })
  errorPages.watch(cdp)
  await cdp.request('Page.enable', undefined)
  // Chrome records only the tab in front, and each test opens one.
  await cdp.request('Page.bringToFront', undefined)
  await cdp.request('Network.enable', {})
  await cdp.request('Page.navigate', { url: `${origin}/form` })
  const isTrue = async (expression: string): Promise<boolean> =>
    cdp
      .request('Runtime.evaluate', { expression, returnByValue: true })
      .then(({ result }) => result.value === true)
  // Another origin is another process of Chrome, which records nothing before its page stands.
  await waitUntil(
    () =>
      isTrue(
        "location.pathname === '/form' && document.readyState === 'complete'",
      ),
    'the form',
  )
  await cdp.request('Page.startScreencast', { format: 'png' })
  for (const { does, until } of [{ does: '0', until: 'true' }, ...steps]) {
    await cdp.request('Runtime.evaluate', { expression: does })
    await waitUntil(() => isTrue(until), until)
    // Two pictures of the settled page: the one of the run, and what the screencast sends for it.
    const fromMs = Date.now()
    const { data } = await cdp.request('Page.captureScreenshot', {
      format: 'png',
    })
    keep(data, fromMs, Date.now())
  }
  await cdp.request('Page.stopScreencast', undefined)
  await Promise.all(verdicts)
  const shown: string[] = []
  for (const picture of pictures) shown.push(await colourOf(cdp, picture))
  return { kept: [...new Set(shown)].toSorted(), told }
}

const OPEN_NEXT = {
  does: "location.href = '/next'",
  until: "location.pathname === '/next' && document.readyState === 'complete'",
}

// Value: protects=no picture of a recording shows the error page a form was answered with, whose text can hold the cookies of the learner's session, while the pages before and after it are kept; fails_when=a frame of the error page passes the gate, or the page after it is lost too; no_claim=a browser other than Chrome
test('no picture shows the error page a form led to, and the pages around it are kept', async (context) => {
  // Arrange
  const steps = [
    {
      does: "document.querySelector('button').click()",
      until:
        "location.pathname === '/fails' && document.readyState === 'complete'",
    },
    OPEN_NEXT,
  ]
  // Act
  const recorded = await recordedThrough(context, steps)
  if (!recorded) return
  // Assert
  assert.deepEqual(
    recorded.kept.filter((page) => page !== 'blank'),
    ['form', 'next page'],
  )
  assert.deepEqual(recorded.told, [
    'The page answered 500: RuntimeException: No order. Its picture is not kept, because an error page can print the cookies of your session.',
  ])
})

// Value: protects=the same for an error that the page's own code draws in a dialog over the page, as Inertia does; fails_when=only a new document counts as an error page; no_claim=an error page that a script writes from an answer without HTML
for (const { path, sentence } of [
  { path: '/fails', sentence: 'The page answered 500: RuntimeException: ' },
  { path: '/refuses', sentence: 'The page answered 405: RuntimeException: ' },
])
  test(`no picture shows the error page of ${path} that the page draws in a dialog`, async (context) => {
    // Arrange
    const steps = [
      {
        does: `saveByScript('${path}')`,
        until:
          "Boolean(document.querySelector('iframe')?.contentDocument?.querySelector('h1'))",
      },
      OPEN_NEXT,
    ]
    // Act
    const recorded = await recordedThrough(context, steps)
    if (!recorded) return
    // Assert
    assert.deepEqual(
      recorded.kept.filter((page) => page !== 'blank'),
      ['form', 'next page'],
    )
    assert.equal(recorded.told.length, 1)
    assert.ok(recorded.told[0]?.startsWith(sentence), recorded.told[0])
  })
