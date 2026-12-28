import type {
  ConfiguredDefinition,
  ConfiguredDescriptor,
} from '../configuredStudySchemas'
import type {
  DevelopmentApp,
  DevelopmentServerAdapter,
} from '../developmentServerAdapter'
import type { RunId, RuntimeId } from '../domainTypes'
import type {
  LaravelPlan,
  LaravelServer,
  LaravelServerEvents,
} from '../laravelRunTypes'
import type { ResolvedPackage } from '../utils/resolveNextPackage'

/**
 * What the run of a Laravel page takes from Laravel's side: the checks, the learner's question, Vite, PHP's web server and the mask of the project's secrets.
 *
 * Why it exists: the run of a page knows a browser and its stops, and nothing of PHP's settings, Xdebug or `public/hot`; it asks for each of them at one place of its preparation. One object serves one run, since the mask learns during it. Given to {@link ConfiguredBrowserRun} by the environment; a run without it refuses the adapter.
 */
export interface LaravelRunParts {
  /** The scripts of a page that Laravel serves, from Vite or from PHP itself, as the plan chose. Its `start` starts everything but PHP and names the page's origin, on a free port that PHP then takes. */
  readonly adapter: DevelopmentServerAdapter
  /** Finds the folder that holds `artisan`. @throws `LARAVEL_REFUSED`, `not-laravel` */
  resolvePackage(
    workspace: string,
    packageRoot: string | undefined,
  ): Promise<ResolvedPackage>
  /**
   * Learns what the question to the learner says and what the start needs. Nothing of the project runs.
   * @returns The plan; its `stops` are the configuration's server stops, each named by its place among all declared stops.
   * @throws The first refusal.
   */
  plan(input: {
    workspace: string
    /** The run's Node, which starts Vite. */
    node: string
    package: ResolvedPackage
    configuration: ConfiguredDefinition['configuration']
    descriptor: ConfiguredDescriptor
    signal: AbortSignal
  }): Promise<LaravelPlan>
  /**
   * Asks the learner once, then looks again at what can have changed while they read: the settings and `public/hot`. The question names the run by `id`, as the chat does.
   * @returns The plan that holds now. The run starts with it, and its notes are the ones the learner reads: a dev server that was started meanwhile serves the scripts of the page.
   * @throws `LARAVEL_NOT_CONFIRMED` without a yes, `LARAVEL_REFUSED` for a change that rules the start out.
   */
  confirm(
    plan: LaravelPlan,
    run: { id: RunId | RuntimeId; signal: AbortSignal },
  ): Promise<LaravelPlan>
  /** Makes PHP's web server for the page's origin: under the debugger when the plan has a stop, alone without one. Nothing is started yet. */
  createServer(input: {
    plan: LaravelPlan
    runId: RuntimeId
    origin: string
    /** The launcher, with or without a Vite in it: it ends PHP's group when the editor is killed. */
    vite: DevelopmentApp
    events: LaravelServerEvents
  }): LaravelServer
  /** Hides what the run knows of the project's secrets, and of what single requests brought. */
  mask(text: string): string
  /** The learner typed this value into the page: PHP's values and output hide it from now on. */
  hide(secret: string): void
}
