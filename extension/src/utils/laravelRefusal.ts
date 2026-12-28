import type { LARAVEL_REFUSAL_REASONS } from '../constants'
import type { StudyError } from '../errors'

import { refusalBeforeRun } from './refusalBeforeRun'

/**
 * Builds the refusal of a `laravel-dev` declaration, or of an application it cannot run in; nothing of the project ran.
 * Called by {@link planLaravelRun} and by what it plans with: {@link resolveLaravelPackage}, {@link readHotFile} and the adapter's check of Vite.
 * @param reason - Why, as the recovery of `LARAVEL_REFUSED` lists it.
 * @param message - The sentence, with what to do.
 * @param details - The named fields beside it.
 * @returns The refusal.
 * @example laravelRefusal('not-laravel', '"apps/web" has no `artisan` file, so it is no Laravel application.').details // => { reason: 'not-laravel', sideEffects: 'none' }
 */
export function laravelRefusal(
  reason: (typeof LARAVEL_REFUSAL_REASONS)[number],
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): StudyError {
  return refusalBeforeRun('LARAVEL_REFUSED', reason, message, details)
}
