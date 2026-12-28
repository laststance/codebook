import type {
  ConfiguredDefinition,
  ConfiguredDescriptor,
} from './configuredStudySchemas'
import { LARAVEL_ADAPTER, REPOSITORY_PAUSE_HOLD_TIMEOUT_MS } from './constants'
import { createLaravelServer } from './createLaravelServer'
import { createPhpRunSecrets } from './createPhpRunSecrets'
import type { PhpRequestDebuggerParts } from './debuggedLaravelServer'
import type { DevelopmentApp } from './developmentServerAdapter'
import type { RunId, RuntimeId } from './domainTypes'
import { StudyError } from './errors'
import { createLaravelAdapter } from './laravelDevAdapter'
import type {
  LaravelPlan,
  LaravelServer,
  LaravelServerEvents,
} from './laravelRunTypes'
import type { ReadPhpCodeLines } from './phpDebugTypes'
import type { LaravelConfiguration } from './repositoryConfigSchemas'
import { buildPhpEnvironment } from './utils/buildPhpEnvironment'
import { confirmLaravelRun } from './utils/confirmLaravelRun'
import type { LaravelRunAsker } from './utils/createLaravelRunAsker'
import { hiddenRunError } from './utils/hiddenRunError'
import { laravelViteHandleOf } from './utils/laravelViteHandle'
import {
  type LaravelPlanInput,
  planLaravelRun,
  planLaravelRunAgain,
} from './utils/planLaravelRun'
import { removeLeftPhpRuns } from './utils/removeLeftPhpRuns'
import { resolveLaravelPackage } from './utils/resolveLaravelPackage'
import type { ResolvedPackage } from './utils/resolveNextPackage'
import type { RunClock } from './utils/runningTimeLimit'
import type { CauseRoots } from './utils/sanitizeCause'

/** What the window gives to one run of a Laravel page. */
type LaravelRunDependencies = {
  /** The window's private folders, which no sentence of the run names. */
  privateRoots?: CauseRoots
  confirmRun: LaravelRunAsker
  /** How long the question stays open; as long as a pause unless a test names its own. */
  confirmTimeoutMs?: number
  runClock: RunClock
  readCodeLines: ReadPhpCodeLines
  /** PHP's debugger of this run; a plan without a PHP stop starts none. */
  debuggerParts: PhpRequestDebuggerParts
  /** The editor host environment; that of this process unless a test names its own. */
  inherited?: NodeJS.ProcessEnv
  /** Hears one line about what an earlier window left behind. */
  logLine?: (line: string) => void
}

/** Narrows a run's configuration to that of its own adapter. */
function laravelConfigurationOf(
  configuration: ConfiguredDefinition['configuration'],
): LaravelConfiguration {
  if (configuration.adapter !== LARAVEL_ADAPTER)
    throw new Error(`A run of "${configuration.adapter}" has no Laravel side.`)
  return configuration
}

/** Hides the run's secrets in a refusal; the end of a run that was stopped stays as it is. */
async function withHiddenRefusal<Value>(
  work: Promise<Value>,
  hide: (text: string) => string,
): Promise<Value> {
  return work.catch((error: unknown) => {
    throw error instanceof StudyError
      ? hiddenRunError(error, hide, error.code)
      : error
  })
}

/**
 * Makes what the run of a Laravel page takes from Laravel's side: the checks, the learner's question, Vite, PHP's web server, and the mask of the project's secrets.
 *
 * Why it exists: the run of a page knows a browser and its stops, and nothing of PHP's settings, Xdebug or `public/hot`. One object serves one run, since its mask learns while the run goes on and the second look after the learner's answer is at what the first one saw.
 * Called by `createEnvironment` for each run with `adapter: "laravel-dev"`.
 * @param dependencies - What the window gives ({@link LaravelRunDependencies}).
 * @returns The parts, in the order a run uses them.
 * @example
 * const parts = createLaravelRunParts(dependencies)
 * const plan = await parts.plan({ workspace, package: await parts.resolvePackage(workspace, '.'), configuration, descriptor, signal })
 * const held = await parts.confirm(plan, { id, signal }) // the plan that the run starts with
 */
export function createLaravelRunParts(dependencies: LaravelRunDependencies) {
  const secrets = createPhpRunSecrets(dependencies.privateRoots)
  /** What the plan was made of, once there is one. */
  let planned:
    | {
        /** The plan the learner was asked about, and once they agreed the one that held then; every part of the run follows it. */
        plan?: LaravelPlan
        input: LaravelPlanInput
        configuration: LaravelConfiguration
        citedSources: ConfiguredDescriptor['sources']
      }
    | undefined
  const requirePlanned = () => {
    if (!planned) throw new Error('The run was not planned yet.')
    return planned
  }
  return {
    /** Vite beside PHP, or PHP alone, as the plan chose. */
    adapter: createLaravelAdapter(() => {
      const { plan } = requirePlanned()
      if (!plan) throw new Error('The run was not planned yet.')
      return plan.scripts
    }),

    /** Finds the folder that holds `artisan`. @throws `LARAVEL_REFUSED`, `not-laravel` */
    resolvePackage: resolveLaravelPackage,

    /** Checks the application and this machine; nothing of the project runs. @throws The first refusal ({@link planLaravelRun}). */
    plan: (input: {
      workspace: string
      node: string
      package: ResolvedPackage
      configuration: ConfiguredDefinition['configuration']
      descriptor: ConfiguredDescriptor
      signal: AbortSignal
    }): Promise<LaravelPlan> => {
      const configuration = laravelConfigurationOf(input.configuration)
      const made: NonNullable<typeof planned> = {
        configuration,
        citedSources: input.descriptor.sources,
        input: {
          workspace: input.workspace,
          package: input.package,
          configuration,
          environment: buildPhpEnvironment(dependencies.inherited),
          secrets,
          readCodeLines: dependencies.readCodeLines,
          node: input.node,
          citations: input.descriptor.anchors,
          signal: input.signal,
        },
      }
      planned = made
      return withHiddenRefusal(
        planLaravelRun(made.input),
        secrets.mask.hide,
      ).then((plan) => {
        made.plan = plan
        return plan
      })
    },

    /** Asks the learner once, ends what a killed editor left, then looks again at everything that can have changed while they read. @returns The plan that holds now, which every part of the run follows from here on. @throws `LARAVEL_NOT_CONFIRMED`, or what {@link planLaravelRunAgain} refuses. */
    confirm: async (
      plan: LaravelPlan,
      { id, signal }: { id: RunId | RuntimeId; signal: AbortSignal },
    ): Promise<LaravelPlan> => {
      const made = requirePlanned()
      const { input, configuration } = made
      await confirmLaravelRun({
        runId: id,
        plan,
        environment: configuration.phpServer?.env ?? {},
        ask: dependencies.confirmRun,
        hide: secrets.mask.hide,
        signal,
        timeoutMs:
          dependencies.confirmTimeoutMs ?? REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
        runClock: dependencies.runClock,
      })
      await removeLeftPhpRuns({ log: dependencies.logLine })
      const held = await withHiddenRefusal(
        planLaravelRunAgain({ ...input, signal }, plan),
        secrets.mask.hide,
      )
      made.plan = held
      return held
    },

    /** Makes PHP's web server beside the started launcher; nothing is started yet. */
    createServer: ({
      plan,
      runId,
      origin,
      vite,
      events,
    }: {
      plan: LaravelPlan
      runId: RuntimeId
      origin: string
      vite: DevelopmentApp
      events: LaravelServerEvents
    }): LaravelServer => {
      const { configuration, citedSources } = requirePlanned()
      return createLaravelServer({
        runId,
        plan,
        origin,
        declaredEnvironment: configuration.phpServer?.env,
        inherited: dependencies.inherited,
        secrets,
        vite: laravelViteHandleOf(vite),
        events,
        citedSources,
        debuggerParts: dependencies.debuggerParts,
      })
    },

    /** Hides what the run knows of the project's secrets, and of what single requests brought. */
    mask: (text: string): string => secrets.mask.hide(text),

    /** The learner typed this value into the page: PHP's values and output hide it from now on. */
    hide: (secret: string): void => secrets.add([secret]),
  }
}
