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
import { NodeServerHistorySinkImpl } from '../../nodeServerHistorySink'
import { createOwnedNodeServerRun } from '../../ownedNodeServerRun'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { maskNodeServerConfiguration } from '../../utils/maskNodeServerConfiguration'

import type { createWrittenTerminal } from './createWrittenTerminal'
import { freeLoopbackPort } from './freeLoopbackPort'
import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './nodeServerHistoryFixture'
import { realNodeServerDependencies } from './realNodeServerDependencies'
import { removeTestFolder } from './removeTestFolder'
import { withPresentableStops } from './withPresentableStops'

/** The value each marked line of the fixtures is read for. */
const STOP_VALUES = {
  language: 'header',
  stream: 'openCount',
  message: 'message',
  late: 'note',
  cart: 'cartId',
  steps: 'cartId',
  register: 'made',
  enroll: 'repeated',
  renew: 'made',
  token: 'made',
  who: 'brought',
  create: 'itemId',
  archive: 'archivedId',
  rename: 'renamedId',
  pen: 'pen',
  paper: 'paper',
  total: 'total',
} as const

/** A stop of the fixture by its `// stop: <name>` mark, with the request it belongs to and whether it goes on by itself. */
type FixtureStop = {
  at: keyof typeof STOP_VALUES
  afterRequest?: number
  hold?: 'explain' | 'record'
}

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
    server?: 'severalRequestsServer' | 'carriedValuesServer' | 'limitedServer'
    /** How long the limited server's request may last. */
    limitMs?: number
    /** Reads what the run writes into the server's output terminal; a run without it opens none. */
    terminal?: ReturnType<typeof createWrittenTerminal>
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
    JSON.stringify({ port, limitMs: options.limitMs }),
  )
  const text = await readFile(join(workspace, 'server.cjs'), 'utf8')
  const rows = text.split('\n')
  const declaredStops = options.stops.map(({ at, afterRequest, hold }) => ({
    path: 'server.cjs',
    hash: sha256(text),
    line: rows.findIndex((row) => row.includes(`// stop: ${at}`)) + 1,
    column: 1,
    ...(afterRequest === undefined ? {} : { afterRequest }),
    ...(hold === undefined ? {} : { hold }),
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
    limitMs: _limitMs,
    terminal,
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
    ...(terminal
      ? {
          outputTerminalEditor: terminal.editor,
          prepareOutputTerminalPlace: terminal.preparePlace,
        }
      : {}),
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
