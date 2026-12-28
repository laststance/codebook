import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  DebuggedLaravelServer,
  type PhpRequestDebuggerParts,
} from './debuggedLaravelServer'
import type { RuntimeId } from './domainTypes'
import type {
  LaravelPlan,
  LaravelServer,
  LaravelServerEvents,
} from './laravelRunTypes'
import type { LaravelServerInput } from './laravelServerBase'
import type { PhpRunSecrets } from './phpRunSecrets'
import { PlainLaravelServer } from './plainLaravelServer'
import { buildLaravelEnvironment } from './utils/buildLaravelEnvironment'
import type { LaravelViteHandle } from './utils/laravelViteHandle'
import { readLaravelEnvFile } from './utils/readLaravelEnvFile'

/** What the server of a page's PHP is made of. */
type LaravelServerRequest = {
  runId: RuntimeId
  /** The plan that holds after the learner's answer ({@link planLaravelRunAgain}). */
  plan: LaravelPlan
  /** Where the page is opened: `page.origin` of the adapter's start. */
  origin: string
  /** The declaration's `phpServer.env`. */
  declaredEnvironment?: Readonly<Record<string, string>>
  /** The editor host environment, from which PHP gets a short list; that of this process unless a test names its own. */
  inherited?: NodeJS.ProcessEnv
  /** The mask the plan filled. */
  secrets: PhpRunSecrets
  /** The Vite that listens already ({@link laravelViteHandleOf}). */
  vite: LaravelViteHandle
  events: LaravelServerEvents
  citedSources: ConfiguredDescriptor['sources']
  /** The debugger of a plan with a PHP stop; a plan without one starts none. */
  debuggerParts?: PhpRequestDebuggerParts
  readyTimeoutMs?: LaravelServerInput['readyTimeoutMs']
  readStart?: LaravelServerInput['readStart']
}

/**
 * Makes the web server of a Laravel page, which nothing starts before {@link LaravelServer.start}: under the debugger when a stop lies in PHP, else alone.
 *
 * Why it exists: whether a page's PHP needs a debugger is the plan's to say, and both servers get the same environment.
 * Called by a `laravel-dev` run once its Vite listens, and by the server of a saved session.
 * @param request - The plan, the address the adapter chose, the run's secrets and events, the Vite beside it, and the debugger's parts.
 * @returns The server; whoever made it stops it, also one that was never started. Its start refuses an `.env` file that cannot be read any more (`settings-unreadable`).
 * @example
 * const server = createLaravelServer({ runId, plan, origin, secrets, vite: laravelViteHandleOf(app), events, citedSources, debuggerParts })
 * await server.start(signal)
 */
export function createLaravelServer(
  request: LaravelServerRequest,
): LaravelServer {
  const { plan, origin, declaredEnvironment, inherited, debuggerParts } =
    request
  const { php, packageRoot } = plan
  const input: LaravelServerInput = {
    plan,
    origin,
    readEnvironment: async () =>
      buildLaravelEnvironment({
        inherited,
        origin,
        project: await readLaravelEnvFile(
          packageRoot,
          declaredEnvironment?.APP_ENV,
        ),
        declared: declaredEnvironment,
      }),
    secrets: request.secrets,
    vite: request.vite,
    onOutput: request.events.onOutput,
    readyTimeoutMs: request.readyTimeoutMs,
    readStart: request.readStart,
  }
  if (!('xdebug' in php)) return new PlainLaravelServer(input)
  if (!debuggerParts)
    throw new Error('A plan with a PHP stop needs the debugger of PHP.')
  return new DebuggedLaravelServer({
    ...input,
    ...debuggerParts,
    runId: request.runId,
    installation: php,
    events: request.events,
    citedSources: request.citedSources,
  })
}
