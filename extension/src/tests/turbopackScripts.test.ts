import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PageStopsHost } from '../configuredBrowserRun/pageStopsHost'
import { TurbopackScripts } from '../configuredBrowserRun/turbopackScripts'

/** A server whose inspector answers a read of a script's text as the test says. */
function scriptsOf(read: () => Promise<{ scriptSource: string }>) {
  let reads = 0
  const host = {
    abort: new AbortController(),
    nextPackageOrRoot: {
      packageRoot: '/no/such/shop',
      buildFolder: '.next/dev',
    },
    participants: {
      browser: { scriptUrls: new Map() },
      server: {
        cdp: {
          requestQuietly: async () => {
            reads += 1
            return read()
          },
        },
        scriptUrls: new Map([
          ['7', 'file:///no/such/shop/.next/dev/server/chunks/_a._.js'],
        ]),
      },
    },
  } as unknown as PageStopsHost
  return { scripts: new TurbopackScripts(host), reads: () => reads }
}

// Value: protects=the learner's turn does not pass while a script is read: the hit goes on with that reason, and the next one finds the script; fails_when=the judgement waits without a bound, or reads the same script again
test('a script that is not read in time is refused for this hit and read on for the next', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let answer!: (text: { scriptSource: string }) => void
  const { scripts, reads } = scriptsOf(
    () =>
      new Promise((resolve) => {
        answer = resolve
      }),
  )

  // Act
  const inTime = scripts.inTime('server', '7')
  context.mock.timers.tick(2_500)
  const first = await inTime
  answer({ scriptSource: 'run()' })
  const second = await scripts.inTime('server', '7')

  // Assert
  assert.equal(first.kind === 'refused' && first.reason, 'script-too-slow')
  // The made-up build folder does not exist: the read went on to the files.
  assert.equal(second.kind === 'refused' && second.reason, 'files-unreadable')
  assert.equal(reads(), 1)
})

// Value: protects=the page's scripts and the server's are told apart, whose runtimes both count from 1; fails_when=a stop in the page is judged by the server's script of the same id
test('a script of the page is read although the server has one of the same id', async () => {
  // Arrange
  const { scripts, reads } = scriptsOf(async () => ({ scriptSource: 'run()' }))

  // Act
  await scripts.scriptOf('server', '7')
  const ofThePage = await scripts.scriptOf('browser', '7')

  // Assert
  assert.equal(reads(), 1)
  // The page of this test announced no script.
  assert.equal(
    ofThePage.kind === 'refused' && ofThePage.reason,
    'address-unknown',
  )
})

// Value: protects=a script whose address the debugger never told is no proof, and a read ahead of the hit that fails ends no run; fails_when=the failure is thrown where nobody waits for it
test('a script that cannot be asked for is refused and throws nothing', async () => {
  // Arrange
  const { scripts } = scriptsOf(async () => {
    throw new Error('No script for id: 7')
  })

  // Act
  const unknown = await scripts.scriptOf('server', '8')
  const gone = await scripts.scriptOf('server', '7')

  // Assert
  assert.equal(unknown.kind === 'refused' && unknown.reason, 'address-unknown')
  assert.deepEqual(gone, {
    kind: 'refused',
    reason: 'files-unreadable',
    detail: 'Error: No script for id: 7',
  })
})
