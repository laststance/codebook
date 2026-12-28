import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ApiRequestFact, ConfiguredStudy } from '../configuredStudySchemas'
import type { LibraryRunFacts } from '../libraryRunFactsSchema'
import { operationsRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { citationContext } from '../utils/citationContext'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import type { PageRequestsFact } from '../utils/pageRequestsFact'
import { studyFormatOfEvidence } from '../utils/studyFormatOfConfiguration'

import { createOperationsStudy } from './utils/createOperationsStudy'

type Observation = ConfiguredStudy['observations'][number]

/** The fact every pause of the format 26 studies below carries. */
const NOTHING_OBSERVED: PageRequestsFact = {
  available: true,
  sinceOperation: 2,
  requests: [],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "No request of the page to the application was observed between operation 2's input and this pause.",
}

/**
 * The facts of a library that was built, packed and completely observed (formats 16 to 18).
 * @param packageRoot - The library's folder, which the configuration's `library.packageRoot` names too.
 * @returns The facts.
 * @example libraryFactsOf('packages/lib').packageRoot // => 'packages/lib'
 */
function libraryFactsOf(packageRoot: string): LibraryRunFacts {
  return {
    package: 'lib',
    packageRoot,
    prepared: true,
    version: '1.0.0',
    revision: '5e1f00daaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    dirty: false,
    packageManager: { name: 'pnpm', version: '11.23.0' },
    buildMs: 7000,
    packMs: 900,
    tarballSha256: 'b'.repeat(64),
    installedVersion: '1.0.0',
    observation: 'complete',
    loaded: true,
    loadCount: 1,
    publishedCopyLoaded: false,
    cleanup: 'removed',
  }
}

/** The files of the shared operations study, moved into the app's and the API's folders (formats 19 and 20). */
const MOVED_PATHS: Record<string, string> = {
  'src/theme.ts': 'apps/mobile/src/theme.ts',
  'src/mode.ts': 'apps/api/src/mode.ts',
}

/** The `apiRequest` of the Expo run's API stop (format 19): the page's POST the API was serving. */
const EXPO_API_REQUEST: ApiRequestFact = {
  state: 'attributed',
  method: 'POST',
  path: '/api/orders',
  operation: 4,
  basis: 'time-window',
  sentence:
    "While the API paused here, the page's POST /api/orders, sent after operation 4, was the only request waiting for it.",
}

/** The `apiRequest` of the Vite run's API stop (format 20): the page's GET, sent through the dev server's proxy. */
const VITE_API_REQUEST: ApiRequestFact = {
  state: 'attributed',
  method: 'GET',
  path: '/api/items',
  operation: 4,
  basis: 'time-window',
  sentence:
    "While the API paused here, the page's GET /api/items, sent to the dev server after operation 4 under /api, was the only request waiting for it.",
  route: 'dev-server-proxy',
  proxyPath: '/api',
}

/**
 * Reseals a study with more configuration keys and another format number, the configuration parsed so its keys sit in the schema's order, as the start seals them.
 * @param study - The study to reseal.
 * @param declared - The configuration keys to add or replace.
 * @param version - The format number to write.
 * @returns The study with its configuration hash recomputed.
 * @example resealed(createOperationsStudy(), { packageRoot: 'apps/web' }, 9).version // => 9
 */
function resealed(
  study: ConfiguredStudy,
  declared: Record<string, unknown>,
  version: number,
): ConfiguredStudy {
  const configuration = operationsRepositoryConfigSchema.parse({
    ...study.configuration,
    ...declared,
  })
  return {
    ...study,
    version,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
  } as ConfiguredStudy
}

/**
 * Builds the shared run without its server stop: browser stops after operations 2 and 4, saved by the format 7 rules (no format 8 field).
 * @returns A decodable format 7 study.
 * @example browserOnlyStudy().observations.length // => 2
 */
function browserOnlyStudy(): ConfiguredStudy {
  const { firstExecutionObserved: _firstExecutionObserved, ...study } =
    createOperationsStudy()
  const base = study.configuration
  if (base.version !== 3) throw new Error('expected a version 3 study')
  const [browser, server, finalBrowser] = study.observations
  const observations = [browser!, finalBrowser!].map(
    ({
      execution: _execution,
      declaredIndex: _declaredIndex,
      executionIndex: _executionIndex,
      ...format7
    }) => format7,
  )
  return resealed(
    {
      ...study,
      observations,
      captures: study.captures.filter(
        (capture) => capture.snapshotId !== server!.id,
      ),
    },
    { additionalStops: [base.additionalStops![1]] },
    7,
  )
}

/**
 * Builds the saved study of a Next run with one server stop that paused once: in a module's evaluation during Codebook's preparation request (an entry-render stop), in an App Router route handler or in a Pages API route (stops after operation 2).
 * @param version - The format number to write.
 * @param kind - What the server pause paused in.
 * @param declared - More configuration keys (`packageRoot`, `library`).
 * @param options - `press` makes operation 3 a press (format 21); `library` adds the saved library facts.
 * @returns A study that validates by the format 8 rules plus the fields of formats 12 to 14.
 * @example nextServerStudy(13, 'route').observations[0]?.execution // => 'route-handler'
 */
function nextServerStudy(
  version: number,
  kind: 'module' | 'route' | 'api',
  declared: Record<string, unknown> = {},
  options: { press?: boolean; library?: LibraryRunFacts } = {},
): ConfiguredStudy {
  const complete = createOperationsStudy('failed-at-3', {
    press: options.press,
  })
  const [, server] = createOperationsStudy().observations
  const base = complete.configuration
  if (base.version !== 3) throw new Error('expected a version 3 study')
  const [serverStop] = base.additionalStops ?? []
  const isEntryStop = kind === 'module'
  const configuration = {
    ...base,
    participant: serverStop!.participant,
    source: serverStop!.source,
    book: { ...base.book, anchorIndex: serverStop!.anchorIndex },
    inspections: serverStop!.inspections,
    afterOperation: isEntryStop ? 0 : 2,
    additionalStops: [],
    ...declared,
  } as ConfiguredStudy['configuration']
  const pauses: Record<typeof kind, Partial<Observation>> = {
    module: {
      execution: 'server-render',
      attribution: 'preparation',
      scope: 'module',
    },
    route: {
      execution: 'route-handler',
      attribution: 'after-operation',
      operationIndex: 2,
      routeHandler: { method: 'POST', route: '/api/todos', path: '/api/todos' },
    },
    api: {
      execution: 'api-route',
      attribution: 'after-operation',
      operationIndex: 2,
      apiRoute: { method: 'GET', route: '/api/items', path: '/api/items' },
    },
  }
  const observation = {
    ...server!,
    // The entry pause is before any input; a handler pause follows operation 2 (sent at 1500 ms).
    elapsedMs: isEntryStop ? 500 : 1600,
    ...pauses[kind],
    declaredIndex: 0,
    executionIndex: 0,
  } as Observation
  const { continuedPause: _continued, ...receipt } = complete.operation!
  return {
    ...complete,
    version,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    finalOutcome: 'not-demonstrated',
    operation: isEntryStop ? undefined : { ...receipt, inputDispatched: true },
    operations: complete.operations!.map(
      (
        { atMs: _atMs, ...record },
        position,
      ): NonNullable<ConfiguredStudy['operations']>[number] =>
        !isEntryStop && position < 2
          ? {
              ...record,
              atMs: position === 0 ? 1000 : 1500,
              state: position === 0 ? 'done' : 'paused',
              ack: 'yes',
              effect: 'dispatched',
            }
          : { ...record, state: 'not-run', ack: 'pending', effect: 'pending' },
    ),
    observations: [observation],
    captures: [],
    ...(options.library === undefined ? {} : { library: options.library }),
  } as ConfiguredStudy
}

/**
 * Builds the saved study of a run that declares `apiServer`: the shared run moved into an app folder (`apps/mobile`) with its server stop in the API's folder (`apps/api`), the API stop holding its `apiRequest`.
 * @param version - The format number to write: 19 for `expo-web-dev`, 20 for `vite-dev`.
 * @param adapter - The app's adapter.
 * @param apiServer - The `apiServer` declaration.
 * @param apiRequest - The API stop's fact.
 * @returns A study that validates by the format 8 rules plus the `apiRequest` rules of its format.
 * @example apiServerStudy(19, 'expo-web-dev', { packageRoot: 'apps/api', entry: 'src/server.ts', port: 4100 }, EXPO_API_REQUEST).version // => 19
 */
function apiServerStudy(
  version: number,
  adapter: 'expo-web-dev' | 'vite-dev',
  apiServer: Record<string, unknown>,
  apiRequest: ApiRequestFact,
): ConfiguredStudy {
  const base = createOperationsStudy()
  if (base.configuration.version !== 3)
    throw new Error('expected a version 3 study')
  const moved = (path: string): string => MOVED_PATHS[path] ?? path
  const anchors = base.descriptor!.anchors.map((anchor) => ({
    ...anchor,
    path: moved(anchor.path),
  }))
  const study = {
    ...base,
    descriptor: {
      ...base.descriptor!,
      anchors,
      citationContext: citationContext(anchors),
      sources: base.descriptor!.sources.map((source) => ({
        ...source,
        path: moved(source.path),
      })),
    },
    observations: base.observations.map((observation) => {
      // The replay's frames name the file the stop lies in, so they move with it.
      const movedObservation = {
        ...observation,
        debugger: observation.debugger && {
          ...observation.debugger,
          frames: observation.debugger.frames.map((frame) => ({
            ...frame,
            source: frame.source && {
              ...frame.source,
              name: moved(frame.source.name),
            },
          })),
        },
      }
      return observation.participant === 'server'
        ? { ...movedObservation, apiRequest }
        : movedObservation
    }),
  }
  return resealed(
    study,
    {
      adapter,
      packageRoot: 'apps/mobile',
      apiServer,
      source: {
        ...base.configuration.source,
        path: moved(base.configuration.source.path),
      },
      additionalStops: base.configuration.additionalStops?.map((stop) => ({
        ...stop,
        source: { ...stop.source, path: moved(stop.source.path) },
      })),
    },
    version,
  )
}

/**
 * Builds the shared run with its first stop, the browser stop, declared at the entry load: its pause is attributed `entry-load` (format 25).
 * @returns A decodable format 25 study.
 * @example entryBrowserStudy().observations[0]?.attribution // => 'entry-load'
 */
function entryBrowserStudy(): ConfiguredStudy {
  const study = createOperationsStudy()
  const [browser, ...later] = study.observations
  const { attribution: _attribution, ...plain } = browser!
  return resealed(
    {
      ...study,
      // The entry-load pause happens before the first operation was sent.
      observations: [
        {
          ...plain,
          elapsedMs: 1,
          execution: 'browser',
          attribution: 'entry-load',
        },
        ...later,
      ],
    },
    { afterOperation: 0 },
    25,
  )
}

/** Each base format a version 3 run can have, and the saved study of a run that takes it without the fact. */
const BASES: readonly { base: number; build: () => ConfiguredStudy }[] = [
  // Browser stops only: the format 7 rules, no format 8 field.
  { base: 7, build: browserOnlyStudy },
  // The shared Next run with a server stop: the format 8 rules.
  { base: 8, build: () => createOperationsStudy() },
  {
    base: 9,
    build: () =>
      resealed(createOperationsStudy(), { packageRoot: 'apps/web' }, 9),
  },
  {
    base: 10,
    build: () =>
      resealed(
        browserOnlyStudy(),
        { adapter: 'vite-dev', packageRoot: 'apps/web' },
        10,
      ),
  },
  {
    base: 11,
    build: () =>
      resealed(browserOnlyStudy(), { adapter: 'react-scripts-dev' }, 11),
  },
  // A module scope in the preparation request, a route handler and a Pages API route each move a Next study.
  { base: 12, build: () => nextServerStudy(12, 'module') },
  { base: 13, build: () => nextServerStudy(13, 'route') },
  { base: 14, build: () => nextServerStudy(14, 'api') },
  {
    base: 15,
    build: () => resealed(browserOnlyStudy(), { adapter: 'expo-web-dev' }, 15),
  },
  // A library run keeps the library's facts on the study.
  {
    base: 16,
    build: () => ({
      ...resealed(
        browserOnlyStudy(),
        {
          adapter: 'vite-dev',
          packageRoot: 'apps/web',
          library: { packageRoot: 'packages/lib' },
        },
        16,
      ),
      library: libraryFactsOf('packages/lib'),
    }),
  },
  {
    base: 17,
    build: () => ({
      ...resealed(
        browserOnlyStudy(),
        {
          adapter: 'react-scripts-dev',
          packageRoot: 'apps/web',
          library: { packageRoot: 'packages/lib' },
        },
        17,
      ),
      library: libraryFactsOf('packages/lib'),
    }),
  },
  // Format 18 holds the route-handler field itself.
  {
    base: 18,
    build: () =>
      nextServerStudy(
        18,
        'route',
        { packageRoot: 'apps/web', library: { packageRoot: '.' } },
        { library: libraryFactsOf('.') },
      ),
  },
  {
    base: 19,
    build: () =>
      apiServerStudy(
        19,
        'expo-web-dev',
        { packageRoot: 'apps/api', entry: 'src/server.ts', port: 4100 },
        EXPO_API_REQUEST,
      ),
  },
  {
    base: 20,
    build: () =>
      apiServerStudy(
        20,
        'vite-dev',
        {
          packageRoot: 'apps/api',
          entry: 'src/server.ts',
          port: 8787,
          proxyPaths: ['/api'],
        },
        VITE_API_REQUEST,
      ),
  },
  // A press keeps the rules of the run without it, here a route-handler pause.
  { base: 21, build: () => nextServerStudy(21, 'route', {}, { press: true }) },
  {
    base: 22,
    build: () => createOperationsStudy('complete', { reverseProxy: true }),
  },
  {
    base: 23,
    build: () => resealed(browserOnlyStudy(), { adapter: 'static-page' }, 23),
  },
  {
    base: 24,
    build: () => resealed(createOperationsStudy(), { hold: 'record' }, 24),
  },
  { base: 25, build: entryBrowserStudy },
]

/**
 * Gives a study's pauses the fact each carried, as format 26.
 * @param study - A study of its base format, without facts.
 * @returns The same study as format 26, every observation holding {@link NOTHING_OBSERVED}.
 * @example withFacts(createOperationsStudy()).version // => 26
 */
function withFacts(study: ConfiguredStudy): ConfiguredStudy {
  return {
    ...study,
    version: 26,
    observations: study.observations.map((observation) => ({
      ...observation,
      pageRequests: NOTHING_OBSERVED,
    })),
  }
}

/**
 * Reads a study as the library does and answers `accepted` with what it read, or the refusal sentence.
 * @param study - The study to decode.
 * @returns The verdict, and the decoded observations when accepted.
 * @example readBack(createOperationsStudy()).verdict // => 'accepted'
 */
function readBack(study: ConfiguredStudy): {
  verdict: string
  observations?: Observation[]
} {
  try {
    const decoded = decodeConfiguredStudy(study, study.workspaceKey)
    return { verdict: 'accepted', observations: decoded.observations }
  } catch (error) {
    return { verdict: error instanceof Error ? error.message : String(error) }
  }
}

// Value: protects=AC 3 a format 26 study over each base format a version 3 run can have (7 to 25: browser-only, server render, package folders, module scope 12, route handler 13, Pages API route 14, Expo, libraries 16 to 18, apiServer 19 and 20, press, reverse proxy, static page, hold, entry-load browser stop) is read by decodeConfiguredStudy with every pause's fact and every observation field its base format keeps, while the same study without facts reads at that base format; fails_when=the reader judges a format 26 study's fields by its number instead of its base format (a route-handler, API-route or module-scope run, alone or under a library or a press, then fails to save and to reopen with "Only a study of format 13 keeps a route-handler observation."), refuses a base, or drops or changes a field or a fact; no_claim=a live run of each adapter (the fixtures are the shared operations study resealed per base format, not captured runs; the file-local builders of studyFormat12 to 25 cannot be imported, so compact copies stand in), the write side (studyFormat26Rules.test.ts)
test('a format 26 study is read with each pause’s fact and every field of its base format, over each base format 7 to 25 of a version 3 run', () => {
  // Arrange
  const studies = BASES.map(({ base, build }) => ({ base, study: build() }))
  // Act
  const reads = studies.map(({ base, study }) => ({
    base,
    formatWithoutFacts: studyFormatOfEvidence(
      study.configuration,
      study.observations,
    ),
    asBase: readBack(study).verdict,
    asTwentySix: readBack(withFacts(study)),
  }))
  // Assert
  assert.deepEqual(
    reads.map(({ base, formatWithoutFacts, asBase, asTwentySix }) => [
      base,
      formatWithoutFacts,
      asBase,
      asTwentySix.verdict,
    ]),
    [
      [7, 7, 'accepted', 'accepted'],
      [8, 8, 'accepted', 'accepted'],
      [9, 9, 'accepted', 'accepted'],
      [10, 10, 'accepted', 'accepted'],
      [11, 11, 'accepted', 'accepted'],
      [12, 12, 'accepted', 'accepted'],
      [13, 13, 'accepted', 'accepted'],
      [14, 14, 'accepted', 'accepted'],
      [15, 15, 'accepted', 'accepted'],
      [16, 16, 'accepted', 'accepted'],
      [17, 17, 'accepted', 'accepted'],
      [18, 18, 'accepted', 'accepted'],
      [19, 19, 'accepted', 'accepted'],
      [20, 20, 'accepted', 'accepted'],
      [21, 21, 'accepted', 'accepted'],
      [22, 22, 'accepted', 'accepted'],
      [23, 23, 'accepted', 'accepted'],
      [24, 24, 'accepted', 'accepted'],
      [25, 25, 'accepted', 'accepted'],
    ],
  )
  assert.deepEqual(
    reads.map(({ asTwentySix }) => asTwentySix.observations),
    studies.map(({ study }) => withFacts(study).observations),
  )
})
