import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createViteOwnAddressPlugin } from '../utils/viteOwnAddressPlugin'

const PAGE = 'http://localhost:52011'

/** What a project's `server` settings hold after the plugin's hook. */
function afterPlugin<Settings extends object>(server: Settings): Settings {
  createViteOwnAddressPlugin(PAGE).config.handler({ server })
  return server
}

// Value: protects=the page of the run loads its modules in a project that names the pages Vite may answer (`server.cors.origin`, as Laravel's documentation shows it), and the project's own pages still do; fails_when=the browser blocks every module of the run's page, or one of the project's own origins is lost; no_claim=how Vite answers with these settings, which a check by hand with the real one shows
test('a project that names its own pages lets the page of the run in as well', async () => {
  // Arrange
  const asked: unknown[] = []
  const byFunction = afterPlugin({
    cors: {
      origin: (
        asking: string | undefined,
        answer: (error: Error | null, allowed?: boolean) => void,
      ): void => answer(null, asking === 'https://shop.test'),
    },
  })

  // Act
  const origins = [
    'https://shop.test',
    /\.shop\.test$/,
    ['https://shop.test', 'https://admin.shop.test'],
    '*',
    true,
    false,
  ].map((origin) => afterPlugin({ cors: { origin } }).cors.origin)
  for (const page of [PAGE, 'https://shop.test', 'https://other.test'])
    byFunction.cors.origin(page, (_error, allowed) => asked.push(allowed))

  // Assert
  assert.deepEqual(origins, [
    ['https://shop.test', 'http://localhost:52011'],
    [/\.shop\.test$/, 'http://localhost:52011'],
    ['https://shop.test', 'https://admin.shop.test', 'http://localhost:52011'],
    '*',
    true,
    false,
  ])
  assert.deepEqual(asked, [true, true, false])
  // Without an origin of its own, Vite or the plugin decide as before.
  assert.deepEqual(afterPlugin({ cors: true }), { cors: true })
  assert.deepEqual(afterPlugin({ cors: { credentials: true } }), {
    cors: { credentials: true },
  })
})

// Value: protects=a project set up for Docker, whose websocket settings repeat Vite's own port, can be learned from; fails_when=that port is taken for a listener of its own and the run is refused, or a port of its own is dropped silently; no_claim=none
test('a websocket port that is Vite’s own is no listener of its own', () => {
  // Act
  const repeated = afterPlugin({
    port: 5173,
    hmr: { host: 'localhost', port: 5173, overlay: false },
    ws: { port: 5173 },
  })
  const usual = afterPlugin({ hmr: { port: 5173 } })
  const another = afterPlugin({ port: 5173, hmr: { port: 24_999 } })

  // Assert
  assert.deepEqual(repeated, { port: 5173, hmr: { overlay: false }, ws: {} })
  assert.deepEqual(usual, { hmr: {} })
  assert.deepEqual(another, { port: 5173, hmr: { port: 24_999 } })
})
