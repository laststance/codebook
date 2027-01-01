import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type { ChunkStarts } from '../configuredBrowserRun/chunkStarts'
import type { PageStopsHost } from '../configuredBrowserRun/pageStopsHost'
import { TurbopackModules } from '../configuredBrowserRun/turbopackModules'
import type { TurbopackScripts } from '../configuredBrowserRun/turbopackScripts'
import type { HeldPause } from '../utils/configuredBrowserRunHelpers'

const STOPPED: DebugProtocol.Event = { type: 'event', seq: 1, event: 'stopped' }

// Value: protects=the learner's turn: reading the script and asking Next's store share one bound, below the time the run waits for a judgement; fails_when=the store has a second of its own behind a script that took all the time, and a stop at the end of its 20 s ends the run
test("Next's store is waited for only as long as the script has left", async () => {
  // Arrange
  const host = {
    abort: new AbortController(),
    participants: {
      server: {
        scriptUrls: new Map([
          [
            '9',
            'file:///shop/node_modules/next/dist/compiled/next-server/app-page-turbo.runtime.dev.js',
          ],
        ]),
      },
    },
    answerAt: () => new Promise<string>(() => undefined),
  } as unknown as PageStopsHost
  const modules = new TurbopackModules(
    host,
    {} as TurbopackScripts,
    {} as ChunkStarts,
  )
  const held = {
    event: {
      callFrames: [
        {
          functionName: 'renderFunctionComponent',
          location: { scriptId: '9' },
        },
      ],
    },
  } as unknown as HeldPause

  // Act
  const startedMs = performance.now()
  const caller = await modules.callerAt(
    {
      kind: 'module',
      layer: 'rsc',
      isFileNew: false,
      callerLimitMs: 40,
      proven: { bundlerLayer: 'app-rsc' } as never,
    },
    STOPPED,
    held,
    false,
  )
  const waitedMs = performance.now() - startedMs

  // Assert
  assert.deepEqual(caller, {
    kind: 'page',
    route: undefined,
    isAction: false,
    isUnconfirmed: false,
    sender: undefined,
  })
  assert.ok(waitedMs < 1_000, `${waitedMs} ms`)
})

// Protects from: a page that loads for minutes, because the map of a large script is searched again for each item of a list that the server draws.
test('the layer of a line that the server runs for the page is looked up once for each place', async () => {
  // Arrange
  const searched: string[] = []
  const scripts = {
    inTime: async (_name: string, scriptId: string) => {
      searched.push(scriptId)
      return { kind: 'refused', reason: 'map-unreadable', detail: '' }
    },
  } as unknown as TurbopackScripts
  const modules = new TurbopackModules(
    {} as PageStopsHost,
    scripts,
    {} as ChunkStarts,
  )
  const entry = { stop: { participant: 'browser' } } as Parameters<
    TurbopackModules['moduleAt']
  >[0]
  const heldAt = (lineNumber: number): HeldPause =>
    ({
      event: {
        callFrames: [
          { location: { scriptId: '9', lineNumber, columnNumber: 4 } },
        ],
      },
    }) as unknown as HeldPause

  // Act
  const first = await modules.moduleAt(entry, 'server', heldAt(12))
  await modules.moduleAt(entry, 'server', heldAt(12))
  const searchedForOnePlace = searched.length
  await modules.moduleAt(entry, 'server', heldAt(30))

  // Assert
  assert.deepEqual(first, {
    kind: 'module',
    layer: 'unknown',
    isFileNew: false,
  })
  assert.equal(searchedForOnePlace, 1)
  assert.equal(searched.length, 2)
})
