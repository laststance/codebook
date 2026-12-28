import type { LARAVEL_SERVER_FAILURE_REASONS } from '../constants'
import { StudyError } from '../errors'

/**
 * Builds the failure of a server of a Laravel page run, from the start of its Vite on.
 * Called by {@link HotFileKeeper}, by both servers of PHP ({@link LaravelServerBase}) and by the request for the entry page.
 * @param reason - What failed, as the recovery of `LARAVEL_SERVER_FAILED` lists it.
 * @param message - The sentence; what it quotes of a server's output is hidden already.
 * @param details - The named fields beside it.
 * @returns The failure, with `sideEffects: 'unknown'`: Vite's plugins and the application did what they do on a start.
 * @example laravelServerFailure('server-exited', "PHP's web server ended during the run (exit code 255).").code // => 'LARAVEL_SERVER_FAILED'
 */
export function laravelServerFailure(
  reason: (typeof LARAVEL_SERVER_FAILURE_REASONS)[number],
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): StudyError {
  return new StudyError(
    'LARAVEL_SERVER_FAILED',
    message,
    undefined,
    undefined,
    undefined,
    { reason, sideEffects: 'unknown', ...details },
  )
}
