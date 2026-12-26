import {
  copyFile,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import {
  nodeServerConfigSchema,
  type NodeServerConfiguration,
} from '../../nodeServerConfigSchemas'
import type { NodeServerHistorySink } from '../../nodeServerHistorySink'
import { NodeServerHistorySinkImpl } from '../../nodeServerHistorySink'
import { createOwnedNodeServerRun } from '../../ownedNodeServerRun'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { maskNodeServerConfiguration } from '../../utils/maskNodeServerConfiguration'

import { freeLoopbackPort } from './freeLoopbackPort'
import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './nodeServerHistoryFixture'
import { realNodeServerDependencies } from './realNodeServerDependencies'
import { removeTestFolder } from './removeTestFolder'

/** The value each marked line of the fixtures is read for. */
const STOP_VALUES = {
  language: 'header',
  stream: 'openCount',
  message: 'message',
  late: 'note',
  cart: 'cartId',
  register: 'made',
  enroll: 'repeated',
  renew: 'made',
  token: 'made',
  who: 'brought',
} as const

/** A stop of the fixture by its `// stop: <name>` mark, with the request it belongs to. */
type FixtureStop = { at: keyof typeof STOP_VALUES; afterRequest?: number }

/**
 * Starts the several-requests fixture server in a new folder as a real node-server run that records its history, the way the service does; the server and its folder are ended after the test, also when it fails.
 * @param t - The test.
 * @param options - The declared requests and variables, and the stops by their mark.
 * @returns The run (not prepared yet), the folders of the server and of its saved history, the events it journaled, and `sealAndRead`, which stops the run (or tells that the server was killed) and gives the saved history with its summary.
 * @example const { run } = await severalRequestsRun(t, { request: { method: 'GET', path: '/language' }, stops: [{ at: 'language' }] })
 */
export async function severalRequestsRun(
  t: TestContext,
  options: Pick<
    NodeServerConfiguration,
    'request' | 'additionalRequests' | 'env' | 'signIn'
  > & {
    stops: [FixtureStop, ...FixtureStop[]]
    /** The fixture server that is started; the one with streams when left out. */
    server?: 'severalRequestsServer' | 'carriedValuesServer'
    /** Registers the values the run learns, as the service does, before anything of an answer is shown. */
    registerLearnerSecrets?: (values: Iterable<string>) => Promise<number>
  },
) {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-several-requests-')),
  )
  const port = await freeLoopbackPort()
  // The test-only server as compiled beside the tests; it never ships.
  await copyFile(
    join(
      __dirname,
      `../fixtures/node-server/${options.server ?? 'severalRequestsServer'}.js`,
    ),
    join(workspace, 'server.cjs'),
  )
  await writeFile(
    join(workspace, 'fixture-server.json'),
    JSON.stringify({ port }),
  )
  const text = await readFile(join(workspace, 'server.cjs'), 'utf8')
  const rows = text.split('\n')
  const declaredStops = options.stops.map(({ at, afterRequest }) => ({
    path: 'server.cjs',
    hash: sha256(text),
    line: rows.findIndex((row) => row.includes(`// stop: ${at}`)) + 1,
    column: 1,
    ...(afterRequest === undefined ? {} : { afterRequest }),
    inspections: [
      { path: STOP_VALUES[at], mode: 'value' as const, required: true },
    ],
  }))
  const [first, ...others] = declaredStops
  if (!first) throw new Error('The run needs a stop.')
  const { inspections, ...source } = first
  const {
    stops: _stops,
    server: _server,
    registerLearnerSecrets,
    ...declared
  } = options
  const configuration = nodeServerConfigSchema.parse({
    version: 1,
    adapter: 'node-server',
    book: {
      bookId: 'fixture-api',
      revision: 1,
      nodeId: 'handler',
      anchorIndex: 0,
    },
    entry: 'server.cjs',
    port,
    ...declared,
    source,
    inspections,
    ...(others.length === 0
      ? {}
      : {
          additionalStops: others.map((stop) => ({ ...stop, anchorIndex: 0 })),
        }),
  })
  const { repository, learningDirectory } = await openServerRepository(t)
  const header = {
    ...nodeServerHistoryHeader(SERVER_WORKSPACE_KEY),
    configuration: maskNodeServerConfiguration(configuration),
    declaredRequest: {
      method: configuration.request.method,
      path: configuration.request.path,
    },
    declaredStops: declaredStops.map(({ path, line }) => ({ path, line })),
  }
  const writer = await repository.serverHistories.start(header)
  const sink = new NodeServerHistorySinkImpl({
    writer,
    sanitize: (value) => value,
  })
  const events: { type: string; detail: unknown }[] = []
  const run = createOwnedNodeServerRun({
    workspace,
    configuration,
    record: (type, detail) => events.push({ type, detail }),
    citedSources: [],
    runId: 'several-run',
    ...(registerLearnerSecrets ? { registerLearnerSecrets } : {}),
    history: withPresentableStops(sink, text),
    dependencies: realNodeServerDependencies(
      { executable: process.execPath, version: process.versions.node },
      20_000,
      new Map(),
    ),
  })
  // A failed test still ends the server it started, before its folder is removed.
  t.after(async () => {
    await run.stop().catch(() => undefined)
    await removeTestFolder(workspace)
  })
  const sealAndRead = async (reason: 'stopped' | 'closed' = 'stopped') => {
    await run.stop()
    sink.flush()
    await writer.seal({
      elapsedMs: run.elapsedSinceLaunchMs(),
      reason,
      // The fixture's only way to end by itself: it is killed from outside.
      ...(reason === 'closed' ? { exitCode: null, signal: 'SIGKILL' } : {}),
    })
    // Read as a reloaded window does: by a new store over the same folder.
    const reopened = await openServerRepository(t, { learningDirectory })
    const { serverHistories } = reopened.repository
    return {
      studyId: header.studyId,
      serverHistories,
      history: await serverHistories.read(header.studyId),
      summary: await serverHistories.summarize(header.studyId),
    }
  }
  return {
    run,
    port,
    workspace,
    savedDirectory: learningDirectory,
    events,
    sealAndRead,
  }
}

/**
 * Wraps a history sink so every stop has a snapshot a replay can show: the test debugger reads no frames, a native session does.
 * @param sink - The product's sink.
 * @param text - The fixture server's source.
 * @returns A sink that hands every other report on unchanged.
 */
function withPresentableStops(
  sink: NodeServerHistorySinkImpl,
  text: string,
): NodeServerHistorySink {
  return new Proxy(sink, {
    get(target, name) {
      if (name === 'stop') {
        const stop: NodeServerHistorySink['stop'] = (
          at,
          pause,
          generation,
          read,
          cause,
        ) =>
          target.stop(
            at,
            pause,
            generation,
            {
              ...read,
              column: 1,
              frameName: 'handler',
              snapshot: {
                version: 1,
                frames: [
                  {
                    name: 'handler',
                    line: read.line,
                    column: 1,
                    source: {
                      name: 'server.cjs',
                      text,
                      hash: sha256(text),
                      line: read.line,
                    },
                    scopes: [{ name: 'Local', variables: [0] }],
                  },
                ],
                variables: [
                  { name: 'value', value: '1', type: 'number', children: [] },
                ],
                limitations: [],
              },
            },
            cause,
          )
        return stop
      }
      const member: unknown = Reflect.get(target, name, target)
      return typeof member === 'function' ? member.bind(target) : member
    },
  })
}
