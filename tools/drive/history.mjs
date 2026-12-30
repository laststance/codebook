/**
 * What the kept history of a chrome-extension run says, in the short form in which a scenario writes it. drive-extension.mjs reads it once
 * a run has ended; nothing here needs an editor.
 */

/**
 * Reads a long resource to its end: its first answer holds only what fits one page.
 * @param read - The client's `read`.
 * @param uri - The resource's address.
 * @returns The whole content, parsed.
 * @example await readWhole(read, `${historyUri}/events`) // => [{ sequence: 1, type: 'frame', … }, …]
 */
export async function readWhole(read, uri) {
  let text = ''
  for (let next = uri; next;) {
    const page = await read(next)
    text += page.content
    next = page.nextUri
  }
  return JSON.parse(text)
}

/**
 * Lists the operations that stand on the timeline, each with the stops that paused between its start and the start of the next one. A stop
 * belongs to its operation only when the operation was written down first, so a wrong order shows here.
 * @param events - The history's events in their order.
 * @returns One line for each operation; its outcome reads `did not end` when no end was written for it.
 * @example operationsOf(events) // => [{ kind: 'contextmenu', title: 'Open the menu', outcome: 'done', stops: [1] }]
 */
export function operationsOf(events) {
  const operations = []
  // The latest attempt of each operation: one that failed may be tried again under its number.
  const attempts = new Map()
  for (const { type, index, kind, title, outcome, stopIndex } of events) {
    if (type === 'operation') {
      const attempt = { kind, title, outcome: 'did not end', stops: [] }
      operations.push(attempt)
      attempts.set(index, attempt)
    }
    // The end's title counts, as in the replay: at the start a typed text is still hidden in it, since nobody has looked at its field yet.
    if (type === 'operation-end' && attempts.has(index))
      Object.assign(attempts.get(index), {
        outcome,
        title: title ?? attempts.get(index).title,
      })
    // A stop of the opening pauses before there is an operation.
    if (type === 'pause-open') operations.at(-1)?.stops.push(stopIndex)
  }
  return operations
}

/**
 * Opens the kept history of a run and says in short what is in it.
 * @param read - The client's `read`.
 * @param historyUri - The address that the ended run names; a run without one kept nothing.
 * @returns
 * - `missing`: what the history says it lacks
 * - `events`: the kinds of what an explanation may cite, in order; the replay opens on the first stop among them, else on the first operation
 * - `operations`: {@link operationsOf}
 * - `notes`: the sentences kept with the result
 * @example (await readKept(read, end.historyUri)).events // => ['operation', 'operation', 'result']
 */
export async function readKept(read, historyUri) {
  if (historyUri === undefined) return undefined
  const { captureMissing, citableEvents } = await readWhole(read, historyUri)
  const events = await readWhole(read, `${historyUri}/events`)
  return {
    missing: captureMissing,
    events: citableEvents.map(({ type }) => type),
    operations: operationsOf(events),
    notes: events.find(({ type }) => type === 'result')?.valueNotes ?? [],
  }
}
