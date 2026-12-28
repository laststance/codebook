import type { TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { PhpDebugServer } from '../../phpDebugServer'
import type {
  PhpDebugTarget,
  PhpRunOutcome,
  PhpStopReader,
} from '../../phpDebugTypes'
import type { PhpRequestDebugServer } from '../../phpRequestDebugServer'
import type { PhpPassedStop } from '../../phpTestRuntimeTypes'

import { type DapClient, dapClientOf } from './dapClientOf'
import { defer } from './defer'
import { FakePhp, type FakePhpFrame } from './fakePhp'
import { untilTrue } from './untilTrue'

export const TOKEN = 'a1b2c3d4'
export const CART = '/shop/src/Cart.php'
/** The test the learner asked for. */
export const CHOSEN = { testClass: 'Tests\\CartTest', testName: 'testTotal' }
/** What stands below the paused frame in PHPUnit's isolated test. */
export const ISOLATED: FakePhpFrame[] = [
  {
    where: '__phpunit_run_isolated_test',
    path: '/shop/vendor/phpunit/isolated.php',
    line: 9,
  },
  { where: '{main}', path: '/shop/vendor/phpunit/isolated.php', line: 30 },
]

/** The process Codebook starts in place of PHP: it runs until it is told to end, beside two others of its group whose ids it prints. SIGUSR2 ends it with 0; with `politely`, SIGTERM does so too, and what follows `says` it prints. */
const STAND_IN_PROGRAM = `
const { spawn } = require('node:child_process')
const others = [1, 2].map(() => spawn('sleep', ['120'], { stdio: 'ignore' }).pid)
process.on('SIGUSR2', () => process.exit(0))
if (process.argv.includes('politely')) process.on('SIGTERM', () => process.exit(0))
setInterval(() => {}, 1000)
// The dots stand where the masked output waits for its next piece.
process.stdout.write('ready ' + others.join(' ') + ' .......\\n')
const said = process.argv.indexOf('says')
// In pieces that divide a line anywhere.
if (said !== -1) for (const piece of (process.argv.slice(said + 1).join('\\n') + '\\n').match(/[^]{1,4}/g)) process.stdout.write(piece)
`

/** What the run was told, in order. */
type Told = {
  /** `contact`, `passed 0 × 1`, `outcome ended`, among the editor's `exited` and `terminated`. */
  order: string[]
  outcomes: PhpRunOutcome[]
  passed: PhpPassedStop[]
  startedAs: number[]
}

/** A started PHP debugger, whose PHP processes the test plays. */
export type PhpServerHarness = {
  server: PhpDebugServer
  dap: DapClient
  told: Told
  port: number
  /** The ids of two other processes of the run's group. */
  otherProcesses: number[]
  /** Connects a process of the run; the started one unless another id is given. */
  connect(
    identity?: Partial<Parameters<typeof FakePhp.connect>[1]>,
  ): Promise<FakePhp>
  /** Connects the started process as PHPUnit's own, running the chosen test, and waits until it was told to go on. */
  connectRunner(): Promise<FakePhp>
  /** Settles once the server has handled what happened on its other connections before. */
  serverHasHeard(): Promise<void>
  /** Waits for the next `stopped` event of the editor. */
  stopped(count: number): Promise<DebugProtocol.StoppedEvent['body']>
  /** Waits until the run is over, the group of processes with it. */
  ended(): Promise<PhpRunOutcome>
  /** Ends the started process as PHP does after its last statement, with 0. */
  endProgram(): void
}

/** The reader's stand-in: the test comes from the played PHP, through the evaluator as the real reader's does. */
export const standInReader: PhpDebugTarget['createReader'] = (
  evaluator,
): PhpStopReader => ({
  async runningTest() {
    return JSON.parse(await evaluator.evaluate('test')) ?? undefined
  },
  async scopes(level) {
    return [
      {
        name: level === 0 ? 'Locals' : 'Arguments',
        async read() {
          await evaluator.evaluate('variables')
          return [
            {
              name: '$items',
              value: 'array(1)',
              type: 'array',
              open: async () => [
                { name: '[0]', value: "'tea'", type: 'string' },
              ],
            },
            { name: '$level', value: String(level), type: 'int' },
          ]
        },
      },
    ]
  },
  async at() {
    return { missing: 'was not set at this stop' }
  },
  async keptSecrets() {
    return JSON.parse(await evaluator.evaluate('kept secrets'))
  },
})

/**
 * What a run hands to its debugger, with a stand-in for the reader, `hunter2` for a secret and Node for PHP.
 * @param told - Gets what the debugger tells the run.
 * @param differs - What a test needs otherwise.
 */
export function phpTargetOf(
  told: Told,
  differs: Partial<PhpDebugTarget> = {},
): PhpDebugTarget {
  return {
    php: process.execPath,
    connectionToken: TOKEN,
    writeSettings: async () => '/run',
    onStarted: (processId) => told.startedAs.push(processId),
    shownName: 'CartTest::testTotal',
    projectRoot: '/shop',
    stops: [],
    hasChanged: () => false,
    test: CHOSEN,
    createReader: standInReader,
    mask: {
      hide: (text) => text.replaceAll('hunter2', '[masked]'),
      hidePath: (text) => text,
      knownOutput: {
        mask: (text) => text.replaceAll('hunter2', '[masked]'),
        holdback: () => 7,
        onWithheld: () => undefined,
      },
    },
    onContact: () => told.order.push('contact'),
    onPassed(passed): void {
      told.passed.push(passed)
      told.order.push(`passed ${passed.stopIndex} × ${passed.count}`)
    },
    onOutcome(outcome): void {
      told.outcomes.push(outcome)
      told.order.push(`outcome ${outcome.kind}`)
    },
    ...differs,
  }
}

/** Nothing told yet. */
export function nothingTold(): Told {
  return { order: [], outcomes: [], passed: [], startedAs: [] }
}

/** A started debugger of PHP, whichever of them, whose PHP processes the test plays. */
export type PlayedPhpServer = Pick<
  PhpServerHarness,
  'dap' | 'port' | 'otherProcesses' | 'connect' | 'serverHasHeard' | 'stopped'
>

/**
 * Starts a debugger of PHP as the editor does, with a stand-in for PHP whose DBGp the test speaks ({@link FakePhp}).
 * Called by {@link startPhpServer} and {@link startPhpRequestServer}.
 * @param context - Its end closes everything.
 * @param server - The debugger, not launched yet.
 * @param options.port - Settles with the debugger's port, once it writes PHP's settings.
 * @param options.order - Gets the editor's `exited` and `terminated`.
 * @param options.breakpoints - What the editor sends before the start.
 * @param options.args - What the program does ({@link STAND_IN_PROGRAM}).
 */
export async function playPhpServer(
  context: TestContext,
  server: PhpDebugServer | PhpRequestDebugServer,
  options: {
    port: Promise<number>
    order: string[]
    breakpoints: Array<[path: string, line: number]>
    args?: string[] | undefined
  },
): Promise<PlayedPhpServer> {
  const dap = dapClientOf(server)
  server.onStdout((frame) => {
    const event = /"event":"(exited|terminated)"/.exec(frame.toString())?.[1]
    if (event) options.order.push(event)
  })
  const played: FakePhp[] = []
  context.after(async () => {
    context.mock.timers.reset()
    for (const php of played) php.die()
    server.signalTree('SIGKILL')
    await untilTrue(() => server.isTreeGone(), 'the end of the group')
  })
  await dap.request('initialize')
  await dap.request('launch', {
    args: ['-e', STAND_IN_PROGRAM, ...(options.args ?? [])],
    cwd: '/',
    env: { PATH: '/usr/bin:/bin' },
  })
  const { breakpoints } = options
  for (const path of new Set(breakpoints.map(([file]) => file)))
    await dap.request('setBreakpoints', {
      source: { path },
      breakpoints: breakpoints
        .filter(([file]) => file === path)
        .map(([, line]) => ({ line })),
    })
  await dap.request('configurationDone')
  const port = await options.port
  const readyLine = await untilTrue(
    () =>
      /ready (\d+) (\d+) /.exec(
        dap
          .bodiesOf<DebugProtocol.OutputEvent['body']>('output')
          .map(({ output }) => output)
          .join(''),
      ),
    'the started program',
  )
  const connect: PhpServerHarness['connect'] = async (identity = {}) => {
    const php = await FakePhp.connect(port, {
      processId: server.pid ?? 0,
      session: TOKEN,
      ...identity,
    })
    played.push(php)
    return php
  }
  return {
    dap,
    port,
    otherProcesses: readyLine.slice(1).map(Number),
    connect,
    async serverHasHeard(): Promise<void> {
      // A connection after the others is taken, judged and closed behind them.
      const nobody = await connect({ session: undefined })
      await untilTrue(() => nobody.isClosed, 'the server’s turn')
    },
    async stopped(count) {
      return untilTrue(
        () =>
          dap.bodiesOf<DebugProtocol.StoppedEvent['body']>('stopped')[
            count - 1
          ],
        `pause ${count}`,
      )
    },
  }
}

/**
 * Starts a {@link PhpDebugServer} whose PHP processes the test plays ({@link playPhpServer}).
 * @param context - Its end closes everything.
 * @param options.breakpoints - The breakpoints the editor sends before the start; the declared stops when absent.
 * @param options.stops - The declared stops.
 * @param options.args - What the program does ({@link STAND_IN_PROGRAM}).
 * @param options.target - What differs from the usual target.
 */
export async function startPhpServer(
  context: TestContext,
  options: {
    stops?: PhpDebugTarget['stops']
    breakpoints?: Array<[path: string, line: number]>
    args?: string[]
    target?: Partial<PhpDebugTarget>
  } = {},
): Promise<PhpServerHarness> {
  const { stops = [{ index: 0, realPath: CART, line: 12 }] } = options
  const told = nothingTold()
  const portKnown = defer<number>()
  const server = new PhpDebugServer(
    phpTargetOf(told, {
      async writeSettings(port) {
        portKnown.resolve(port)
        return '/learners/conf.d:/run'
      },
      stops,
      ...options.target,
    }),
  )
  const played = await playPhpServer(context, server, {
    port: portKnown.promise,
    order: told.order,
    breakpoints:
      options.breakpoints ??
      stops.map(({ realPath, line }) => [realPath, line]),
    args: options.args,
  })
  return {
    ...played,
    server,
    told,
    async connectRunner() {
      const php = await played.connect()
      php.test = CHOSEN
      await untilTrue(() => php.runsBy, 'the runner was told to go on')
      return php
    },
    async ended() {
      await untilTrue(() => told.order.includes('terminated'), 'the end')
      return told.outcomes[0]!
    },
    endProgram(): void {
      if (server.pid !== undefined) process.kill(server.pid, 'SIGUSR2')
    },
  }
}
