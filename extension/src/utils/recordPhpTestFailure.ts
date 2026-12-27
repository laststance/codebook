import {
  PHP_TEST_END_FAILURE_CODES,
  PHP_TEST_FAILURE_REASONS,
} from '../constants'
import type { PhpTestEndEntry } from '../phpTestHistorySchemas'

import { recordKnownRustFailure } from './rustHistoryShared'

/**
 * Keeps of a `php-test` run's failure only the words the history knows.
 * Called by {@link PhpTestHistorySinkImpl} and {@link PhpTestHistoryWriter}.
 * @param failure - The error's code and reason word.
 * @returns The known words.
 * @example recordPhpTestFailure({ code: 'PHP_TEST_FAILED', reason: 'connection-lost' }) // => { code: 'PHP_TEST_FAILED', reason: 'connection-lost' }
 */
export function recordPhpTestFailure(failure: {
  code: string
  reason?: string
}): NonNullable<PhpTestEndEntry['failure']> {
  return recordKnownRustFailure(
    failure,
    PHP_TEST_END_FAILURE_CODES,
    PHP_TEST_FAILURE_REASONS,
  )
}
