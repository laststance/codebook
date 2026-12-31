import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { LIST_FILE, OPEN } from './utils/pageStopsRunHarness'
import { DRAWING, turbopackPageRun } from './utils/turbopackPageRun'

/** What Next 16.5.3 prints for a broken configuration, after the launcher's own words. */
const NEXTS_WORDS =
  'Application exited: 1: ⨯ Failed to load next.config.js\nSyntaxError: Unexpected token'
/** A run whose only stop lies in the server's list page. */
const SERVER_STOP: Parameters<typeof turbopackPageRun>[1] = {
  operations: [OPEN],
  stopOperations: [1],
  stopParticipants: ['server'],
  stopPages: ['/orders'],
}
const LIST = {
  participant: 'server',
  serverRuntime: {},
  entryPath: '/sign-in',
  sourcePath: LIST_FILE,
} satisfies Parameters<typeof turbopackPageRun>[2]

for (const bundler of ['turbopack', 'webpack'] as const)
  // Value: protects=a learner whose next.config is broken reads what Next says of it; fails_when=the request's own "socket hang up" is the reason; seam=the harness's stand-in server (launchDevelopmentServerEnding has the real one)
  test(`a server that ends while its first page is asked for is named by its own words on ${bundler}`, async (context) => {
    // Arrange
    const harness = await configuredRuntimeHarness(context, undefined, [], {
      bundler,
      operations: { operations: [OPEN], stopOperations: [1] },
      launchFailure: 'socket hang up',
      serverEnding: () => NEXTS_WORDS,
    })

    // Act
    const failure = await harness.run.prepare().catch((error: unknown) => error)

    // Assert
    assert.equal(Reflect.get(failure as object, 'message'), NEXTS_WORDS)
  })

// Value: protects=the same words where the debugger is attached before the first request, as on Turbopack; fails_when=the learner reads that the debugger could not be attached
test('a server that ends while its debugger is attached is named by its own words', async (context) => {
  // Arrange
  const attaching = turbopackPageRun(context, SERVER_STOP, {
    ...LIST,
    serverEnding: () => NEXTS_WORDS,
    onServerDebuggingStarted: () => {
      throw new Error('Application stopped before server inspector acquisition')
    },
  })

  // Act
  const failure = await attaching.catch((error: unknown) => error)

  // Assert
  assert.equal(Reflect.get(failure as object, 'message'), NEXTS_WORDS)
})

// Value: protects=an answer of the server is no end of it: a page that fails keeps its own words, and the learner waits for nothing; fails_when=a server that answers is asked whether it ended
test('a server that answers its first page with an error is not asked for its end', async (context) => {
  // Arrange
  let questions = 0
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    bundler: 'turbopack',
    operations: { operations: [OPEN], stopOperations: [1] },
    readyAnswer: 500,
    serverEnding: () => {
      questions += 1
      return undefined
    },
  })

  // Act
  const failure = await harness.run.prepare().catch((error: unknown) => error)

  // Assert
  assert.match(
    String(Reflect.get(failure as object, 'message')),
    /^Application root failed: 500: /,
  )
  assert.equal(questions, 0)
})

/** An answer of the server's launcher that the test gives when it likes. */
function heldAnswer() {
  let resolve!: (ending: string) => void
  const promise = new Promise<string>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

type RunOfShop = Awaited<ReturnType<typeof turbopackPageRun>>
for (const { says, lose, fallback } of [
  {
    says: 'the debug session ends',
    lose: ({ run, server }: RunOfShop): void => run.terminated(server!.session),
    fallback: 'Selected debugger terminated',
  },
  {
    says: 'the debug adapter reports an error',
    lose: ({ run, server }: RunOfShop): void =>
      run.adapterFailed(
        server!.session,
        'Debug adapter error: connection closed',
      ),
    fallback: 'Debug adapter error: connection closed',
  },
  {
    says: 'the inspector channel closes',
    lose: ({ serverProxy }: RunOfShop): void => serverProxy!.close(),
    fallback: 'Selected server CDP closed',
  },
]) {
  // Value: protects=the first reason of a run is why the server ended and not the connection it took with it; fails_when=the loss is told before the server is asked
  test(`when ${says} because the server ended, the run names the end`, async (context) => {
    // Arrange
    let ending: string | undefined
    const shop = await turbopackPageRun(context, SERVER_STOP, {
      ...LIST,
      serverEnding: () => ending,
    })
    ending = NEXTS_WORDS

    // Act
    lose(shop)
    await waitUntil(() => shop.run.view().status === 'failed', 'the failure')

    // Assert
    assert.deepEqual([...shop.run.view().failures], [NEXTS_WORDS])
  })

  // Value: protects=a debugger that is lost while the server runs is told as that; fails_when=an end is invented, or the run never ends
  test(`when ${says} and the server still runs, the run names the loss`, async (context) => {
    // Arrange
    const shop = await turbopackPageRun(context, SERVER_STOP, LIST)

    // Act
    lose(shop)
    await waitUntil(() => shop.run.view().status === 'failed', 'the failure')

    // Assert
    assert.deepEqual([...shop.run.view().failures], [fallback])
  })
}

// Value: protects=a run is never told as finished after it lost its server's debugger: what the server did since then was not seen; fails_when=the result is read to its end while the arbiter still asks what ended, and the failure comes too late; seam=the last picture is held while the channel closes
test('a run that loses its server while its result is read does not complete', async (context) => {
  // Arrange
  const asked = heldAnswer()
  const shop = await turbopackPageRun(context, SERVER_STOP, {
    ...LIST,
    serverEnding: () => asked.promise,
  })
  await shop.operate()
  shop.follow('22', '/orders').answer()
  const chunk = await shop.loadInServer('_orders._.js', [
    await shop.moduleOf(LIST_FILE, 'app-rsc'),
  ])
  await shop.pauseInServer(chunk, LIST_FILE, 'const nextTheme', {
    next: DRAWING('/orders'),
  })
  const { pause } = await shop.pauseOf('server')
  shop.landOn('/orders', 'within-document')
  const picture = shop.holdCapture('after')
  await shop.run.continue('server', pause)
  await picture.started

  // Act
  shop.serverProxy!.close()
  picture.release()
  await sleep(200)
  const whileItIsAsked = shop.run.view().status
  asked.resolve(NEXTS_WORDS)
  await waitUntil(
    () => ['failed', 'completed'].includes(shop.run.view().status),
    'the end',
  )

  // Assert
  assert.notEqual(whileItIsAsked, 'completed')
  assert.equal(shop.run.view().status, 'failed')
  assert.deepEqual([...shop.run.view().failures], [NEXTS_WORDS])
})

// Value: protects=no input is sent into an application whose server may be gone; fails_when=the run takes the next operation until the arbiter has answered
test('a run that loses its server takes no input until it knows what ended', async (context) => {
  // Arrange
  const asked = heldAnswer()
  const shop = await turbopackPageRun(context, SERVER_STOP, {
    ...LIST,
    serverEnding: () => asked.promise,
  })

  // Act
  shop.serverProxy!.close()

  // Assert
  assert.throws(
    () => shop.run.action('op-1', 'repository-operation'),
    /conflict: the connection to the server was lost/,
  )
  asked.resolve(NEXTS_WORDS)
  await waitUntil(() => shop.run.view().status === 'failed', 'the failure')
  assert.deepEqual([...shop.run.view().failures], [NEXTS_WORDS])
})
