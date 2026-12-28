import { basename } from 'node:path'

import type { RunId, RuntimeId } from '../domainTypes'
import { StudyError } from '../errors'
import type { LaravelPlan } from '../laravelRunTypes'

import { awaitRunConfirmation } from './awaitRunConfirmation'
import type {
  LaravelRunAsker,
  LaravelRunQuestion,
} from './createLaravelRunAsker'
import type { RunClock } from './runningTimeLimit'

/**
 * Makes the question of a plan.
 * Called by {@link confirmLaravelRun}.
 * @example questionOf('run-1', plan, {}, (text) => text).folderName // => 'shop'
 */
function questionOf(
  runId: RunId | RuntimeId,
  plan: LaravelPlan,
  environment: Readonly<Record<string, string>>,
  hide: (text: string) => string,
): LaravelRunQuestion {
  const { php, packageRoot, packageRootRelative, laravelVersion } = plan
  return {
    runId,
    folderName: hide(basename(packageRoot)),
    packageRoot: packageRootRelative,
    laravelVersion,
    phpVersion: php.version,
    phpPath: hide(php.php),
    startsVite: plan.scripts.from === 'dev-server',
    ...('xdebug' in php
      ? {
          debugger: {
            xdebugVersion: php.xdebug.version,
            stops: plan.stops.length,
          },
        }
      : {}),
    environment: Object.fromEntries(
      Object.entries(environment).map(([name, value]) => [name, hide(value)]),
    ),
  }
}

/**
 * Asks the learner once whether the application may be started; nothing of the project has run before the answer.
 *
 * Why it exists: the page of a Laravel application writes into the learner's own database. A question that was not answered in time is closed for the run, so that a late **Start** starts nothing.
 * Called by a `laravel-dev` run after {@link planLaravelRun}; the plan is checked again after the answer ({@link planLaravelRunAgain}).
 * @param input - The run's id as the chat reads it, the plan, what the declaration adds for PHP, the asker, the run's mask, its signal and clock, and how long the question stays open.
 * @throws `LARAVEL_NOT_CONFIRMED` with `declined` or `timeout`, and the signal's reason when the run was stopped.
 * @example await confirmLaravelRun({ runId, plan, environment: {}, ask, hide, signal, timeoutMs: 300_000, runClock })
 */
export async function confirmLaravelRun({
  runId,
  plan,
  environment,
  ask,
  hide,
  signal,
  timeoutMs,
  runClock,
}: {
  runId: RunId | RuntimeId
  plan: LaravelPlan
  environment: Readonly<Record<string, string>>
  ask: LaravelRunAsker
  hide: (text: string) => string
  signal: AbortSignal
  timeoutMs: number
  runClock: RunClock
}): Promise<void> {
  signal.throwIfAborted()
  const closed = new AbortController()
  const question = questionOf(runId, plan, environment, hide)
  const outcome = await awaitRunConfirmation(
    (stopped) => ask(question, AbortSignal.any([stopped, closed.signal])),
    signal,
    timeoutMs,
    runClock,
  )
  closed.abort()
  signal.throwIfAborted()
  if (outcome === 'confirmed') return
  const isLate = outcome === 'timeout'
  throw new StudyError(
    'LARAVEL_NOT_CONFIRMED',
    isLate
      ? 'The learner did not answer the question about starting the Laravel application in time, so nothing was run.'
      : 'The learner declined starting the Laravel application, so nothing was run.',
    undefined,
    undefined,
    undefined,
    { reason: isLate ? 'timeout' : 'declined', sideEffects: 'none' },
  )
}
