import assert from 'node:assert/strict'
import { test } from 'node:test'

import { assertGuardStopsNamePages } from '../utils/assertGuardStopsNamePages'
import {
  serverRequestOf,
  type ModuleStop,
} from '../utils/configuredBrowserRunHelpers'
import type { ConfiguredStop } from '../utils/configuredStops'
import { describeOperationStatus } from '../utils/describeOperationStatus'
import { describePauseName } from '../utils/describePauseName'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'

/** A stop at the first line of a file, as a configuration declares it. */
const stopIn = (
  path: string,
  rest: {
    page?: string
    afterOperation?: number
    participant?: 'browser'
    runsIn?: 'proxy'
  } = {},
): ConfiguredStop => ({
  participant: 'server',
  afterOperation: 1,
  source: { path, line: 1, column: 1, hash: 'a'.repeat(64) },
  anchorIndex: 0,
  inspections: [],
  ...rest,
})

/** An application at the repository's root. */
const NEXT = {
  packageRootRelative: '',
  pageExtensions: ['tsx', 'ts', 'jsx', 'js'],
}

for (const { says, stop, nextVersion, refused, bundler = 'webpack' } of [
  {
    says: 'a stop in proxy.ts without a page',
    stop: stopIn('proxy.ts'),
    nextVersion: '16.4.3',
    refused: true,
  },
  {
    says: 'a stop in middleware.ts at the entry load on webpack',
    stop: stopIn('src/middleware.ts', { runsIn: 'proxy', afterOperation: 0 }),
    nextVersion: '15.5.9',
    refused: true,
  },
  {
    says: 'a stop in middleware.ts at the entry load on Turbopack that says so',
    stop: stopIn('src/middleware.ts', { runsIn: 'proxy', afterOperation: 0 }),
    nextVersion: '15.5.9',
    refused: false,
    bundler: 'turbopack',
  },
  {
    says: 'a stop in middleware.ts at the entry load on Turbopack that says nothing of it',
    stop: stopIn('src/middleware.ts', { afterOperation: 0 }),
    nextVersion: '15.5.9',
    refused: true,
    bundler: 'turbopack',
  },
  {
    says: 'a stop at the entry load in a file that the proxy imports, on webpack',
    stop: stopIn('lib/session.ts', { runsIn: 'proxy', afterOperation: 0 }),
    nextVersion: '16.4.3',
    refused: true,
  },
  {
    says: 'a stop in proxy.ts of the browser',
    stop: stopIn('proxy.ts', { page: '/orders', participant: 'browser' }),
    nextVersion: '16.4.3',
    refused: true,
  },
  {
    says: 'a stop in proxy.ts that names the visit',
    stop: stopIn('proxy.ts', { page: '/orders' }),
    nextVersion: '16.4.3',
    refused: false,
  },
  {
    says: 'a stop in a file named proxy.ts before Next 16, an ordinary one',
    stop: stopIn('src/proxy.ts'),
    nextVersion: '15.5.9',
    refused: false,
  },
] satisfies {
  says: string
  stop: ConfiguredStop
  nextVersion: string
  refused: boolean
  bundler?: 'turbopack'
}[])
  // Value: protects=a chat hears before anything starts what a stop in the proxy needs; fails_when=the server starts first and the refusal speaks of the entry page's code
  test(`${says} is ${refused ? 'refused before the start' : 'accepted'}`, () => {
    // Act
    const check = (): void =>
      assertGuardStopsNamePages([stop], { ...NEXT, nextVersion }, bundler)

    // Assert
    if (refused)
      assert.throws(check, /which runs on the server for every address/)
    else assert.doesNotThrow(check)
  })

for (const { bundler, advice } of [
  {
    bundler: 'webpack',
    advice:
      'At the load of the first page it takes none in this run: Next runs with webpack here.',
  },
  {
    bundler: 'turbopack',
    advice:
      'For the load of the first page declare runsIn "proxy" with afterOperation 0, and no page.',
  },
] as const)
  // Value: protects=a chat that asks who is let in to the first page reads what this run can do; fails_when=the advice of the other bundler is given, and the next start is refused or misses the stop
  test(`the refusal of a stop in the proxy says what the first page allows on ${bundler}`, () => {
    // Act
    const check = (): void =>
      assertGuardStopsNamePages(
        [stopIn('proxy.ts')],
        { ...NEXT, nextVersion: '16.4.3' },
        bundler,
      )

    // Assert
    assert.throws(check, (error: unknown) => String(error).includes(advice))
  })

// Value: protects=the same question in a run that has to use webpack: nothing starts that could only miss the stop; fails_when=the run asks by the rules of Turbopack, starts Next, and tells the miss with the words of a page's render
test('a stop in the proxy at the first page is refused before Next starts on webpack', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    participant: 'server',
    entryPath: '/orders',
    sourcePath: 'proxy.ts',
    serverRuntime: { route: '/orders' },
    operations: {
      operations: [],
      stopOperations: [0],
      stopParticipants: ['server'],
      stopRunsIn: ['proxy'],
    },
  })

  // Act
  const failure = await harness.run.prepare().catch((error: unknown) => error)

  // Assert
  assert.match(String(failure), /Next runs with webpack here/)
  assert.equal(harness.developmentServerLaunches(), 0)
})

for (const { says, fields, text } of [
  {
    says: 'a visit of the first page',
    fields: { attribution: 'entry-load' },
    text: 'Page load · Proxy · proxy.ts:7',
  },
  {
    says: 'its file being loaded for the first page',
    fields: { attribution: 'entry-load', scope: 'module' },
    text: 'Page load · Module evaluation · proxy.ts:7',
  },
  {
    says: 'its file being loaded for Codebook’s own request',
    fields: { attribution: 'preparation', scope: 'module' },
    text: 'Preparation · Module evaluation · proxy.ts:7',
  },
] as const)
  // Value: protects=the timeline of a learner who looks at who is let in: each pause of the proxy says when it was and what ran; fails_when=the proxy's pause has no moment, or the one of its file reads as a visit
  test(`a pause of the proxy for ${says} is named so`, () => {
    // Act
    const name = describePauseName({
      execution: 'proxy',
      participant: 'server',
      path: 'proxy.ts',
      line: 7,
      ...fields,
    })

    // Assert
    assert.equal(name?.text, text)
  })

for (const { path, text } of [
  { path: 'proxy.ts', text: 'Proxy' },
  { path: 'src/middleware.page.ts', text: 'Middleware' },
  { path: 'app/proxy.config.ts', text: 'Proxy or middleware' },
])
  // Value: protects=a pause is told by the name the project gives the file; fails_when=a settings file beside it takes the name
  test(`a pause of the proxy in ${path} reads ${text}`, () => {
    // Act
    const name = describePauseName({
      execution: 'proxy',
      participant: 'server',
      path,
      line: 7,
    })

    // Assert
    assert.equal(name?.kind, text)
  })

// Value: protects=the learner reads why the run stopped; fails_when=an address without a page reads "run failed"
test('a run that stopped at an address without a page says so in the status', () => {
  // Act
  const status = describeOperationStatus(
    [
      {
        index: 1,
        kind: 'open',
        title: 'Open the orders',
        state: 'failed',
        ack: 'pending',
        valueCheck: 'n/a',
        effect: 'pending',
      },
    ],
    'failed',
    {
      code: 'OPERATION_ADDRESS_NOT_OPENED',
      operationIndex: 1,
    },
  )

  // Assert
  assert.match(JSON.stringify(status), /address showed no page/)
})

for (const { says, stop, execution, request } of [
  {
    says: 'code that draws a page',
    stop: {},
    execution: 'server-render',
    request: {},
  },
  {
    says: 'an action, which runs for the page whose form sent it',
    stop: {},
    execution: 'server-action',
    request: undefined,
  },
  {
    says: 'code of a Vite app whose request is known',
    stop: {
      apiRequest: {
        state: 'attributed',
        method: 'GET',
        path: '/notes',
        operation: 1,
        basis: 'server-request',
        sentence: "This server code ran for the page's GET /notes.",
      },
    },
    execution: 'server-action',
    request: { servedPath: '/notes' },
  },
] as const)
  // Value: protects=a pause of the server is told by the page it serves; fails_when=a page that is fetched beside an action gives the action its name; Codex check of Cycle 0204 part 2
  test(`the request that a paused server serves is known for ${says}`, () => {
    // Arrange
    const paused: Pick<ModuleStop, 'participant'> & Partial<ModuleStop> = {
      participant: 'server',
      ...stop,
    }

    // Act
    const served = serverRequestOf(paused, execution)

    // Assert
    assert.deepEqual(served, request)
  })
