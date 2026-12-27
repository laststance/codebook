import type { NodeServerHistoryEntry } from '../nodeServerHistorySchemas'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'

/**
 * Names a request of a saved history by its method and path, with the values of earlier answers in them once it was opened.
 *
 * Why it exists: the declaration of such a request says `/items/{{itemId}}/archive`, and only its entry in the journal says which thing it changed. Called by the summary of {@link nodeServerStorageDescriptor} and by {@link evaluateNodeServerCapture}.
 * @param entries - The journal's entries.
 * @param requestNumber - The request, from 1.
 * @param declared - Its declaration as it was saved.
 * @returns The declared line for a request that takes no value, or that was never opened.
 * @example recordedRequestLine(entries, 2, declared) // => 'POST /items/42/archive'
 */
export function recordedRequestLine(
  entries: readonly NodeServerHistoryEntry[],
  requestNumber: number,
  declared: NodeServerRequestDeclaration,
): string {
  const opened = declared.carries?.values
    ? entries.findLast(
        (entry) =>
          entry.type === 'request' && entry.requestNumber === requestNumber,
      )
    : undefined
  const path = opened?.type === 'request' ? opened.path : declared.path
  return `${declared.method} ${path}`
}
