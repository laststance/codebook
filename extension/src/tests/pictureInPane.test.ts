import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { inflateSync } from 'node:zlib'

import { viewportHtml } from '../runtimeSupport/utils/viewportHtml'

import { closeRealChrome, openRealChromePage } from './utils/realChromePage'

after(closeRealChrome)

/** Stands in for the editor: keeps what the document says, so that a picture can name its epoch. */
const EDITOR = `<head><script>
window.sent = []
window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message), getState: () => undefined, setState: () => undefined })
</script>`

/** Sends a red picture of a page of 1280 × 800 and waits until the pane has painted it. */
const SHOW_RED_PAGE = `(async () => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 800 })
  const context = canvas.getContext('2d')
  context.fillStyle = 'rgb(255, 0, 0)'
  context.fillRect(0, 0, 1280, 800)
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'requestReady', requestId: 'first' } }))
  const { epoch } = window.sent.find(({ type }) => type === 'ready')
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'frame', epoch, id: 1, phase: 'live', required: false, data: canvas.toDataURL('image/png').split(',')[1] } }))
  while (!window.sent.some(({ type }) => type === 'painted')) await new Promise((resolve) => setTimeout(resolve, 20))
  return document.querySelector('header').getBoundingClientRect().bottom
})()`

/** Joins the image data of a PNG, which an encoder may spread over several chunks. */
function imageDataOf(png: Buffer): Buffer {
  const parts: Buffer[] = []
  // Eight bytes of signature, then chunks: the length, the name, the data and a checksum.
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at))
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT')
      parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)))
  return Buffer.concat(parts)
}

// Value: protects=the recorded and the live page beside the source, where the pane is higher than wide: the page begins right below the pane's header, and in a low pane it stands in the middle with nothing cut off; fails_when=a picture wider than high floats in the middle of a high pane; seam=the editor's messages; no_claim=the editor's own pane (native check)
test('real Chrome: a page that is wider than high begins at the top of a high pane and stands in the middle of a low one', async (context) => {
  // Arrange
  const opened = await openRealChromePage(
    context,
    viewportHtml('recording').replace('<head>', EDITOR),
  )
  if (!opened) return
  const { cdp } = opened
  const sizePane = (width: number, height: number): Promise<unknown> =>
    cdp.request('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })
  /** Whether the pane shows the page at a place: one pixel of a PNG, its first byte the filter. */
  const isPageAt = async (x: number, y: number): Promise<boolean> => {
    const shot = await cdp.request('Page.captureScreenshot', {
      format: 'png',
      clip: { x, y, width: 1, height: 1, scale: 1 },
    })
    const png = Buffer.from(shot.data, 'base64')
    const [red, green] = inflateSync(imageDataOf(png)).subarray(1)
    return red === 255 && green === 0
  }
  await sizePane(640, 1000)
  const { result } = await cdp.request('Runtime.evaluate', {
    expression: SHOW_RED_PAGE,
    awaitPromise: true,
    returnByValue: true,
  })
  const headerEnd = Number(result.value)
  // Act
  const inHighPane = [
    await isPageAt(2, headerEnd + 2),
    await isPageAt(637, headerEnd + 397),
    await isPageAt(320, headerEnd + 405),
  ]
  await sizePane(1000, 400)
  const inLowPane = [
    await isPageAt(500, 395),
    await isPageAt(2, 300),
    await isPageAt(997, 300),
  ]
  // Assert
  assert.deepEqual(inHighPane, [true, true, false])
  assert.deepEqual(inLowPane, [true, false, false])
})
