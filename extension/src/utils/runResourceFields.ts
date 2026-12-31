import { REPOSITORY_BROWSER_PROFILE } from '../constants'
import type { ConfiguredRuntimeView } from '../runtime'

import { presentFieldsOf } from './presentFieldsOf'

/** What the run resource tells an agent beside a browser profile folder that the run's cleanup could not remove: the run is released, and nobody is asked to delete anything. */
const BROWSER_PROFILE_LEFT_ADVICE =
  'The run is released and its outcome is unchanged; only the folder of its own browser profile could not be removed. Do nothing: Codebook removes the folder at the start of a later run, after this editor window was closed or reloaded.'

/** The run resource's `message` while a declared reverse-proxy origin is being checked (API 1.40); the agent reads the resource again and starts no other run. */
const REVERSE_PROXY_CHECKING_MESSAGE =
  'Codebook is checking that the declared origin reaches the development server it started; read this run resource again in a few seconds and start no other run.'

/**
 * Gives the run resource's reverse-proxy fields: the declaration's state and, while the check is under way, the message that tells the agent to read the resource again.
 *
 * Called by {@link applicationFieldsOf}; a run without `reverseProxy` adds nothing.
 * @param runtime - The run's view, when it has one.
 * @param isPreparing - Whether the run resource still reads `preparing`; a run that ended for any other reason while its check was `resolving` or `proving` keeps that last state but carries no message.
 * @returns `{ reverseProxy }` for a declaring run, plus `message` while its state is `resolving` or `proving` and the run is still preparing; an empty object otherwise.
 * @example
 * reverseProxyFieldsOf(undefined, true) // => {}
 * reverseProxyFieldsOf({ reverseProxy: { origin: 'https://app.example.test', upstreamPort: 4310, state: 'proving' } }, false) // => { reverseProxy: { … } } (no message: the run ended)
 */
function reverseProxyFieldsOf(
  runtime: { reverseProxy?: ConfiguredRuntimeView['reverseProxy'] } | undefined,
  isPreparing: boolean,
): {
  reverseProxy?: ConfiguredRuntimeView['reverseProxy']
  message?: string
} {
  const reverseProxy = runtime?.reverseProxy
  if (!reverseProxy) return {}
  // Only the two checking states hold the message; a proved or refused origin needs none.
  const isChecking =
    isPreparing &&
    (reverseProxy.state === 'resolving' || reverseProxy.state === 'proving')
  return isChecking
    ? { reverseProxy, message: REVERSE_PROXY_CHECKING_MESSAGE }
    : { reverseProxy }
}

/**
 * Gives the resource's fields about the profile a version 3 run used: the saved session or a fresh one, whether it kept the app's data, and the saved-session status it read at its start; called by {@link StudyService.state}.
 * @param runtime - The run's view, when it has one.
 * @returns The fields; none for a run of versions 1 and 2, and until the run planned its session.
 * @example sessionFieldsOf(runtime) // => { session: 'saved', appState: 'kept', savedSession: { … } }
 */
export function sessionFieldsOf(
  runtime: ConfiguredRuntimeView | undefined,
): Partial<
  Pick<
    ConfiguredRuntimeView,
    'session' | 'appState' | 'savedSessionSkipped' | 'savedSession'
  >
> {
  if (!runtime?.session) return {}
  return presentFieldsOf(
    runtime,
    'session',
    'appState',
    'savedSessionSkipped',
    'savedSession',
  )
}

/**
 * Gives the resource's fields about the application a browser run started or attached to: the operation under way, its address, versions, library and API server; called by {@link StudyService.state}.
 * @param runtime - The run's view, when it has one.
 * @param isPreparing - Whether the resource still reads `preparing` ({@link reverseProxyFieldsOf}).
 * @returns The fields; one that only some runs have stays out of the others.
 * @example applicationFieldsOf(runtime, false).applicationOrigin // => 'http://127.0.0.1:3000'
 */
export function applicationFieldsOf(
  runtime: ConfiguredRuntimeView | undefined,
  isPreparing: boolean,
) {
  const operation =
    runtime?.profile === REPOSITORY_BROWSER_PROFILE
      ? runtime.operation
      : undefined
  return {
    // Dispatch and ACK change recoverable evidence even while the runtime remains in the same acting state.
    operationProgress: operation && {
      ...operation,
      continuedPause: operation.continuedPause && {
        ...operation.continuedPause,
      },
    },
    applicationOrigin: runtime?.applicationOrigin,
    applicationPortSource: runtime?.applicationPortSource,
    ...presentFieldsOf(runtime, 'startNotes', 'conditionNotes'),
    ...reverseProxyFieldsOf(runtime, isPreparing),
    viteVersion: runtime?.viteVersion,
    expoVersion: runtime?.expoVersion,
    // A Vite library run states the library facts (API 1.34) and, while it waits or builds, its phase.
    ...presentFieldsOf(runtime, 'library', 'libraryPhase'),
    nextRoute: runtime?.nextRoute,
    ...presentFieldsOf(
      runtime,
      // The bundler a Next run starts with, and why.
      'nextBundler',
      // A Pages run that declares a server stop names its Next version and what became of its hits, and every run that sent Codebook's readiness request records it.
      'nextVersion',
      'attributionSummary',
      'readinessRequest',
      // The run's own API block (port, pid, steps, and the masked output tail only after a failure), which the view already sanitized.
      'apiServer',
      // The application of a run on a Laravel page: its state, versions, addresses and PHP's last lines after a failure, with its secrets hidden by the run.
      'laravel',
    ),
  }
}

/**
 * Gives the resource's fields about what a run still holds after its end; called by {@link StudyService.endFieldsOf}.
 * @param runtime - The run's view, when it has one.
 * @param isStopped - Whether the service released the run.
 * @returns The fields; `browserProfileLeft` only when the run's own browser profile folder could not be removed: the run is released all the same.
 * @example releaseFieldsOf(undefined, true).resourcesReleased // => true
 */
export function releaseFieldsOf(
  runtime: ConfiguredRuntimeView | undefined,
  isStopped: boolean,
) {
  return {
    resourcesReleased: runtime?.resourcesReleased ?? isStopped,
    browserProfileLeft: runtime?.browserProfileLeft && {
      ...runtime.browserProfileLeft,
      advice: BROWSER_PROFILE_LEFT_ADVICE,
    },
    activeSessionIds: runtime?.activeSessionIds ?? [],
  }
}
