import type { RepositoryOperation } from '../repositoryConfigSchemas'
import type { OperationRecord } from '../runtime'

import { operationHasValueCheck } from './operationHasValueCheck'

/**
 * Builds the progress record of an operation that was not sent, called by {@link ConfiguredBrowserRun} for every declared operation when the run starts and for one it refused unsent.
 * @param index - The operation (1-based).
 * @param operation - Its declaration.
 * @returns A record with nothing done; a click and a press have no value to check.
 * @example freshOperationRecord(1, { kind: 'click', title: 'Add', selector: '#add' }) // => { index: 1, kind: 'click', title: 'Add', state: 'not-run', ack: 'pending', valueCheck: 'n/a', effect: 'pending' }
 */
export function freshOperationRecord(
  index: number,
  operation: RepositoryOperation,
): OperationRecord {
  return {
    index,
    kind: operation.kind,
    title: operation.title,
    state: 'not-run',
    ack: 'pending',
    valueCheck: operationHasValueCheck(operation.kind) ? 'pending' : 'n/a',
    effect: 'pending',
  }
}
