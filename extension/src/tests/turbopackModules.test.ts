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
