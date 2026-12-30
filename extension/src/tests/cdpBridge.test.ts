import assert from 'node:assert/strict'
import { once } from 'node:events'
import { get } from 'node:http'
import { test, type TestContext } from 'node:test'

import { WebSocket, WebSocketServer } from 'ws'

import { CdpBridge } from '../runtimeSupport/cdpBridge'

/** Opens a bridge to a made-up browser, with rules that pass every message on. */
async function openBridge(context: TestContext): Promise<number> {
  const upstream = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(upstream, 'listening')
  const address = upstream.address()
  assert.ok(address && typeof address !== 'string')
  const bridge = new CdpBridge(`ws://127.0.0.1:${address.port}`, () => ({
    fromDebugger: (message) => ({ toBrowser: message }),
    fromBrowser: (message) => message,
  }))
  const port = await bridge.listen()
  context.after(async () => {
    await bridge.close()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  })
  return port
}

/** Asks the bridge for the address of the browser under a name of the caller's choice. */
async function askAs(
  port: number,
  host: string,
): Promise<{ status?: number; text: string }> {
  return new Promise((resolve, reject) => {
    get(
      { port, host: '127.0.0.1', path: '/json/version', headers: { host } },
      async (response) => {
        let text = ''
        for await (const chunk of response) text += String(chunk)
        resolve({ status: response.statusCode, text })
      },
    ).on('error', reject)
  })
}

/** Opens the browser's address with the given headers and tells whether it opened. */
async function opens(
  address: string,
  headers: Record<string, string>,
): Promise<boolean> {
  const client = new WebSocket(address, { headers })
  const isOpen = await new Promise<boolean>((resolve) => {
    client.on('open', () => resolve(true))
    client.on('error', () => resolve(false))
  })
  client.terminate()
  return isOpen
}

// Value: protects=no website that the learner visits during a run can take over the test browser: one whose name was pointed at this computer gets no address, and one that knows the address gets no connection; fails_when=the bridge answers to a foreign name, or opens to a page, which always names its origin; seam=a made-up browser behind the bridge; no_claim=another program on this computer, which Chrome's own port does not keep out either
test('the bridge answers the debugger on this computer and no website', async (context) => {
  // Arrange
  const port = await openBridge(context)
  // Act
  const asDebugger = await askAs(port, 'localhost')
  const byNumber = await askAs(port, `127.0.0.1:${port}`)
  const asWebsite = await askAs(port, `site.example:${port}`)
  const { webSocketDebuggerUrl: address } = JSON.parse(asDebugger.text)
  // Assert
  assert.deepEqual(
    [asDebugger.status, byNumber.status, asWebsite.status],
    [200, 200, 403],
  )
  assert.equal(asWebsite.text, '')
  assert.equal(await opens(address, { host: 'localhost' }), true)
  assert.equal(await opens(address, { origin: 'http://site.example' }), false)
  assert.equal(await opens(address, { host: `site.example:${port}` }), false)
})
