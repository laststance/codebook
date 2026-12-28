import type { TestContext } from 'node:test'

import type { PhpHitVerdict } from '../../laravelRunTypes'
import type {
  PhpRequestDebugTarget,
  PhpServerOutcome,
} from '../../phpDebugTypes'
import { PhpRequestDebugServer } from '../../phpRequestDebugServer'

import { defer } from './defer'
import type { FakePhp } from './fakePhp'
import {
  nothingTold,
  phpTargetOf,
  playPhpServer,
  type PlayedPhpServer,
} from './phpServerHarness'
import { untilTrue } from './untilTrue'

/** The controller of the learner's application. */
export const STORE = '/shop/app/Http/Controllers/OrderController.php'
/** What Codebook's browser put on the requests of the page. */
export const STAMPS = [
  'codebook-request-1111',
  'codebook-request-2222',
  'codebook-request-3333',
] as const

/** A verdict that pauses, for the request of the learner's press. */
export const PAUSE_FOR_POST: PhpHitVerdict = {
  action: 'pause',
  request: {
    state: 'attributed',
    method: 'POST',
    path: '/orders',
    operation: 3,
    basis: 'server-request',
    sentence: 'This PHP code ran for the page’s POST /orders.',
  },
}

/** What the page's run was told and asked. */
type RunTold = {
  /** `followed …`, `secrets …`, `judge 0 …`, `dropped 0 …`, `outcome ended`, `terminated`, in order. */
  order: string[]
  outcomes: PhpServerOutcome[]
  /** The process group that was left at each outcome. */
  leftGroups: Array<number | undefined>
  startedAs: number[]
}

/** A started debugger of a web server, whose workers the test plays. */
export type PhpRequestHarness = PlayedPhpServer & {
  server: PhpRequestDebugServer
  told: RunTold
  /** Connects a worker that serves a request of the page, and waits until it was told to go on. */
  connectRequest(options?: {
    stamp?: string
    processId?: number
    /** A line on which this worker's Xdebug takes no breakpoint. */
    refusedLine?: number
  }): Promise<FakePhp>
  ended(): Promise<PhpServerOutcome>
  /** Ends the server's first process by itself, with 0; the others live on. */
  endLeader(): void
}

/**
 * Starts a {@link PhpRequestDebugServer} whose workers the test plays, with one declared stop in {@link STORE}, line 33.
 * @param context - Its end closes everything.
 * @param options.judgeHit - What the page's run answers; a pause for the learner's press when absent.
 * @param options.breakpoints - What the editor has; the declared stop alone when absent.
 */
export async function startPhpRequestServer(
  context: TestContext,
  options: {
    stops?: PhpRequestDebugTarget['stops']
    breakpoints?: Array<[path: string, line: number]>
    judgeHit?: PhpRequestDebugTarget['judgeHit']
    copies?: PhpRequestDebugTarget['copies']
    args?: string[]
  } = {},
): Promise<PhpRequestHarness> {
  const { stops = [{ index: 0, realPath: STORE, line: 33 }] } = options
  const { order, startedAs } = nothingTold()
  const outcomes: PhpServerOutcome[] = []
  const leftGroups: Array<number | undefined> = []
  const portKnown = defer<number>()
  const shared = phpTargetOf(nothingTold(), {
    async writeSettings(port) {
      portKnown.resolve(port)
      return '/learners/conf.d:/run'
    },
    stops,
  })
  const server = new PhpRequestDebugServer({
    ...shared,
    ...(options.copies ? { copies: options.copies } : {}),
    shownName: 'Laravel',
    onStarted: (processId) => startedAs.push(processId),
    isOfPage: (stamp) => STAMPS.some((given) => given === stamp),
    async judgeHit(hit) {
      order.push(`judge ${hit.stopIndex} ${hit.stamp}`)
      return (await options.judgeHit?.(hit)) ?? PAUSE_FOR_POST
    },
    onHitDropped: ({ stopIndex, stamp }) =>
      order.push(`dropped ${stopIndex} ${stamp}`),
    onSecrets: (values) => order.push(`secrets ${values.join(' ')}`.trim()),
    onFollowed: (stamp) => order.push(`followed ${stamp}`),
    onOutcome(outcome, leftGroup): void {
      outcomes.push(outcome)
      leftGroups.push(leftGroup)
      order.push(`outcome ${outcome.kind}`)
    },
  })
  const played = await playPhpServer(context, server, {
    port: portKnown.promise,
    order,
    breakpoints:
      options.breakpoints ??
      stops.map(({ realPath, line }) => [realPath, line]),
    args: options.args,
  })
  return {
    ...played,
    server,
    told: { order, outcomes, leftGroups, startedAs },
    async connectRequest({ stamp = STAMPS[0], processId, refusedLine } = {}) {
      const php = await played.connect({
        request: { stamp },
        ...(processId === undefined ? {} : { processId }),
      })
      if (refusedLine !== undefined) php.oddLines.set(refusedLine, 'refused')
      await untilTrue(() => php.runsBy, 'the request was told to go on')
      return php
    },
    async ended() {
      await untilTrue(() => order.includes('terminated'), 'the end')
      return outcomes[0]!
    },
    endLeader(): void {
      if (server.pid !== undefined) process.kill(server.pid, 'SIGUSR2')
    },
  }
}
