import type { TestContext } from 'node:test'

import type { LaravelRunParts } from '../../configuredBrowserRun/laravelRunParts'
import { REPOSITORY_RUN_TIMEOUT_MS } from '../../constants'
import type { DevelopmentServerAdapter } from '../../developmentServerAdapter'
import type { LaravelEntryAnswer, LaravelPlan } from '../../laravelRunTypes'
import type {
  RepositoryConfiguration,
  RepositoryOperation,
} from '../../repositoryConfigSchemas'
import type { RuntimeControl } from '../../runtime'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { declaredPhpStopsOf } from '../../utils/declaredPhpStopsOf'
import { rootVitePackage } from '../../utils/resolveVitePackage'

import { configuredRuntimeHarness } from './configuredRuntimeHarness'
import { ADD } from './routeHandlerRunHarness'
import { StandInLaravelServer } from './standInLaravelServer'
import { sendPageRequest } from './viteServerRunHarness'

/** Where PHP serves the page; Vite's modules come from `http://127.0.0.1:4321`. */
export const LARAVEL_ORIGIN = 'http://localhost:52011'
/** The file of the stops in PHP. */
export const PHP_FILE = 'app/Http/Controllers/OrderController.php'
/** Its text: one statement on each line a stop may lie on ({@link PHP_LINES}). */
export const PHP_TEXT = `<?php

class OrderController
{
    public function store(array $data): string
    {
        $title = trim($data['title']);
        $title = ucfirst($title);

        return $this->show($title);
    }

    private function show(string $title): string
    {
        return "<h1>{$title}</h1>";
    }
}
`
/** The lines of the stops in PHP, in the order a test declares them. */
export const PHP_LINES = [7, 8, 10] as const
/** The page's file. */
export const PAGE_FILE = 'resources/js/pages/orders/form.tsx'

/** A stop beside the first one, which lies in the page's file. */
export type LaravelStop = {
  participant: 'browser' | 'server'
  /** The operation it follows; 1 by default. */
  after?: number
  hold?: 'explain' | 'record'
}

/** What a test changes of the run ({@link laravelRunHarness}). */
type LaravelRunOptions = {
  /** The stops after the first one, which is the page's after operation 1; one stop in PHP by default. */
  stops?: LaravelStop[]
  operations?: RepositoryOperation[]
  /** Extra fields of the harness's `operations`. */
  operationOptions?: Partial<
    NonNullable<
      NonNullable<Parameters<typeof configuredRuntimeHarness>[3]>['operations']
    >
  >
  extra?: Partial<Parameters<typeof configuredRuntimeHarness>[3]>
  /** What the entry page answers to a request without a session. */
  answer?: LaravelEntryAnswer
  /** The status with which it answers the browser of the run; 200 by default. */
  pageStatus?: number
  /** An address without an answer that it sends the browser of the run to. */
  pageLeadsTo?: string
  /** The value of the cookie its browser sends with that load; none by default. */
  pageCookie?: string
  /** Where PHP serves the page ({@link LARAVEL_ORIGIN} by default); a test with a real PHP names a free port. */
  origin?: string
  /** Where the page's scripts come from, by the plan; a Vite unless the test says otherwise. */
  scriptsFrom?: LaravelPlan['scripts']['from']
  /** Changes one of Laravel's parts. */
  parts?: (parts: LaravelRunParts, steps: string[]) => LaravelRunParts
}

/** The harness of a run on a Laravel page ({@link laravelRunHarness}). */
export type LaravelRunHarness = Awaited<ReturnType<typeof laravelRunHarness>>

/** The control the service gives a run; the whole-run deadline is far away, so a test moves only the clock it means to. */
function controlOf(context: TestContext): RuntimeControl {
  const abort = new AbortController()
  context.after(() => abort.abort())
  return {
    signal: abort.signal,
    deadlineAt: Date.now() + REPOSITORY_RUN_TIMEOUT_MS,
    preparationDeadlineAt: Date.now() + 300_000,
    runId: 'service-run-224',
  }
}

/** The inspections of a stop, in the grammar of its language. */
const inspectionsOf = (
  participant: LaravelStop['participant'],
): RepositoryConfiguration['inspections'] => [
  participant === 'server'
    ? { path: "$data['title']", mode: 'value', required: true }
    : { path: 'nextTheme', mode: 'value', required: true },
]

/** What the plan of a stand-in project holds: the declared server stops, each on a line with code. */
function planOf(
  input: Parameters<LaravelRunParts['plan']>[0],
  scriptsFrom: LaravelPlan['scripts']['from'] = 'dev-server',
): LaravelPlan {
  return {
    workspace: input.workspace,
    packageRoot: input.package.packageRoot,
    packageRootRelative: input.package.packageRootRelative,
    laravelVersion: '13.41.0',
    serverScript: `${input.package.packageRoot}/server.php`,
    php: { php: '/usr/bin/php', version: '8.5.13' },
    // Numbered by the very function the real plan numbers with.
    stops: declaredPhpStopsOf(input.configuration).map(
      ({ declaredIndex, source, inspections }) => ({
        index: declaredIndex,
        declaredPath: source.path,
        citedPath: source.path,
        realPath: `${input.workspace}/${source.path}`,
        hash: source.hash,
        line: source.line,
        column: source.column,
        inspections,
      }),
    ),
    scripts: { from: scriptsFrom, publicStopFiles: [] },
    compiledViews: [],
    hotFile: { kind: 'absent' },
    notes: ['The page request of this run takes longer than usual.'],
  }
}

/**
 * Builds a version 3 `laravel-dev` run: a page whose modules a stand-in Vite serves at one origin and PHP at another, and Laravel's side with a {@link StandInLaravelServer}.
 * Why it exists: every run-level test of a Laravel page starts the same way. The page's file holds the first stop, after operation 1, the click "Add".
 * @param context - The test, whose end stops the run.
 * @param options - What the test changes.
 * @returns The harness, not prepared yet, with `php` (the server, once the run made it), `steps` (what happened to Laravel's side, in order) and `sent` (sends a request of the page and gives its stamp).
 * @example const harness = await laravelRunHarness(context); await harness.run.prepare()
 */
export async function laravelRunHarness(
  context: TestContext,
  options: LaravelRunOptions = {},
) {
  const { origin: pageOrigin = LARAVEL_ORIGIN } = options
  const steps: string[] = []
  const hidden: string[] = []
  let made: StandInLaravelServer | undefined
  // What the whole run let go, in order; PHP's end stands among it once the harness exists.
  let releases: string[] | undefined
  const stops = options.stops ?? [{ participant: 'server' }]
  const partsOf = (vite: DevelopmentServerAdapter): LaravelRunParts => {
    const parts: LaravelRunParts = {
      adapter: {
        ...vite,
        name: 'laravel-dev',
        start: async (request) => {
          steps.push('vite started')
          return {
            ...(await vite.start(request)),
            page: { origin: pageOrigin },
          }
        },
      },
      resolvePackage: async (workspace) => rootVitePackage(workspace),
      plan: async (input) => {
        steps.push('planned')
        return planOf(input, options.scriptsFrom)
      },
      confirm: async (plan, { id }) => {
        steps.push(`confirmed ${id}`)
        return plan
      },
      createServer: ({ origin, events, plan }) => {
        made = new StandInLaravelServer(origin, plan.stops, events, (step) => {
          steps.push(step)
          releases?.push(step)
        })
        made.answer = options.answer ?? made.answer
        return made
      },
      mask: (text) =>
        ['made-up-app-key', ...hidden].reduce(
          (shown, secret) => shown.replaceAll(secret, '[masked]'),
          text,
        ),
      hide: (secret) => hidden.push(secret),
    }
    return options.parts?.(parts, steps) ?? parts
  }
  let phpStopsSoFar = 0
  let pageStopsSoFar = 0
  const control = controlOf(context)
  const harness = await configuredRuntimeHarness(
    context,
    control,
    stops.map(({ participant }) => {
      const inspections = inspectionsOf(participant)
      if (participant === 'server')
        return { line: PHP_LINES[phpStopsSoFar++]!, column: 9, inspections }
      // The page's file has one line; the second place its script maps is column 7 ({@link pageReachesItsSecondStop}).
      return { line: 1, column: 7 + pageStopsSoFar++, inspections }
    }),
    {
      participant: 'browser',
      adapter: 'laravel-dev',
      entryPath: '/orders/create',
      sourcePath: PAGE_FILE,
      inspections: inspectionsOf('browser'),
      additionalStopFile: PHP_FILE,
      additionalStopFileText: PHP_TEXT,
      additionalStopFileStops: stops.flatMap(({ participant }, index) =>
        participant === 'server' ? [index] : [],
      ),
      laravel: {
        pageOrigin,
        partsOf,
        pageStatus: options.pageStatus,
        pageLeadsTo: options.pageLeadsTo,
        pageCookie: options.pageCookie,
      },
      operations: {
        operations: options.operations ?? [ADD],
        stopOperations: [1, ...stops.map(({ after }) => after ?? 1)],
        stopParticipants: [
          'browser',
          ...stops.map(({ participant }) => participant),
        ],
        stopHolds: [undefined, ...stops.map(({ hold }) => hold)],
        ...options.operationOptions,
      },
      ...options.extra,
    },
  )
  releases = harness.releases
  return {
    ...harness,
    /** What the run was made with; a test that hosts it in a service adds the service's own functions. */
    control,
    steps,
    /** The values Laravel's side was told to hide, in order. */
    hidden,
    /** The stand-in web server; it throws before the run made one. */
    get php(): StandInLaravelServer {
      if (!made) throw new Error('The run made no web server yet')
      return made
    },
    /** Sends one request of the page to PHP. @returns The stamp the run gave it. */
    sent: (
      requestId: string,
      method: string,
      path: string,
      request: Parameters<typeof sendPageRequest>[4] = {},
    ) =>
      sendPageRequest(harness, requestId, method, path, {
        origin: pageOrigin,
        ...request,
      }),
  }
}

/** Sends the press, operation 1 unless another one stands before it, and continues the page stop behind it, so the page may send its request. */
export async function pressAndLeavePageStop(
  harness: LaravelRunHarness,
  press = 1,
): Promise<void> {
  harness.run.action(`op-${press}`, 'repository-operation')
  const { pause } = await pausedAt(harness, 'browser')
  await harness.run.continue('browser', pause)
}

/** The page's script reaches its second stop, whatever stops of PHP are declared before it. @example pageReachesItsSecondStop(harness) */
export function pageReachesItsSecondStop(harness: LaravelRunHarness): void {
  harness.emitPause(7, 1)
}

/** Waits until a participant stands at a committed stop, the run's `count`th one when it is given. @returns Its snapshot. */
export function pausedAt(
  harness: LaravelRunHarness,
  participant: 'browser' | 'server',
  count?: number,
) {
  return waitUntil(() => {
    const { status, participants, snapshots } = harness.run.view()
    return status === `paused-${participant}` &&
      (count ?? snapshots.length) === snapshots.length
      ? participants[participant]?.snapshot
      : undefined
  }, `the ${participant} paused`)
}
