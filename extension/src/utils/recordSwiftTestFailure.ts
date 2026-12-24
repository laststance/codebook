import {
  SWIFT_TEST_END_FAILURE_CODES,
  SWIFT_TEST_FAILURE_REASONS,
} from '../constants'
import type { SwiftTestEndEntry } from '../swiftTestHistorySchemas'

import { recordKnownRustFailure } from './rustHistoryShared'

/**
 * Keeps of a `swift-test` run's failure only the words the history knows.
 * Called by {@link SwiftTestHistorySinkImpl} and {@link SwiftTestHistoryWriter}.
 * @param failure - The error's code and reason word.
 * @returns The known words.
 * @example recordSwiftTestFailure({ code: 'SWIFT_TEST_FAILED', reason: 'run-deadline' }) // => { code: 'SWIFT_TEST_FAILED', reason: 'run-deadline' }
 */
export function recordSwiftTestFailure(failure: {
  code: string
  reason?: string
}): NonNullable<SwiftTestEndEntry['failure']> {
  return recordKnownRustFailure(
    failure,
    SWIFT_TEST_END_FAILURE_CODES,
    SWIFT_TEST_FAILURE_REASONS,
  )
}
