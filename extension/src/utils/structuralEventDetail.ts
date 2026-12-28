/** The exact journal event types that internal archive/context/replay builders correlate on. */
const STRUCTURAL_EVENT_TYPES: ReadonlySet<string> = new Set([
  'snapshot.committed',
  'input.dispatched',
  'capture.requested',
  'capture.response-received',
  'capture.received',
  'capture.failed',
  'capture.unavailable',
  'agent.explanation-saved',
  'continue.accepted',
  'cdp.resumed',
  'php.resumed',
  'session.terminated',
  'run.failed',
  'cleanup.started',
])

/** Clones a plain pause identity object so later mutations cannot alter a recorded structural receipt. */
function clonePauseIdentity(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined
  const pause = value as Record<string, unknown>
  if (
    typeof pause.sessionId !== 'string' ||
    typeof pause.threadId !== 'number' ||
    typeof pause.generation !== 'number'
  )
    return undefined
  return {
    sessionId: pause.sessionId,
    threadId: pause.threadId,
    generation: pause.generation,
  }
}

/** Extracts the string `hash` inside a `capture.received` `renderer` object, if present. */
function rendererHashOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const hash = (value as Record<string, unknown>).hash
  return typeof hash === 'string' ? hash : undefined
}

/** Copies the minimal capture-event fields read by recording-context correlation without leaking extra detail keys. */
function captureStructuralDetail(
  type: string,
  record: Record<string, unknown>,
): Record<string, unknown> {
  const detail: Record<string, unknown> = pickFields(record, {
    phase: 'string',
  })
  const pause = clonePauseIdentity(record.pause)
  if (pause !== undefined) detail.pause = pause
  if (type === 'capture.response-received' && typeof record.hash === 'string')
    detail.hash = record.hash
  if (type === 'capture.received') {
    const hash = rendererHashOf(record.renderer)
    if (hash !== undefined) detail.renderer = { hash }
  }
  const hasReasonEvent =
    type === 'capture.failed' || type === 'capture.unavailable'
  if (hasReasonEvent && typeof record.reason === 'string')
    detail.reason = record.reason
  return detail
}

/** Picks string or number properties matching the given keys from a raw detail object. */
function pickFields(
  record: Record<string, unknown>,
  schema: Readonly<Record<string, 'string' | 'number'>>,
): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  for (const [key, kind] of Object.entries(schema))
    if (typeof record[key] === kind) picked[key] = record[key]
  return picked
}

/** Per-event field extractors for the non-capture structural correlation events. */
const NON_CAPTURE_SCHEMAS: Readonly<
  Record<string, Readonly<Record<string, 'string' | 'number'>>>
> = {
  'snapshot.committed': { snapshotId: 'string' },
  'input.dispatched': { operationIndex: 'number' },
  'agent.explanation-saved': { id: 'string', snapshotId: 'string' },
  'cdp.resumed': { participant: 'string', generation: 'number' },
  'php.resumed': { participant: 'string', generation: 'number' },
  'session.terminated': { sessionId: 'string' },
  'continue.accepted': {},
  'run.failed': {},
  'cleanup.started': {},
}

/**
 * Extracts only the unmasked structural correlation fields for the 14 event types consumed by archive and recording-context builders.
 * Why it exists: the on-disk journal (`events.jsonl`) masks learner secrets via {@link maskJournalDetail}, which can rewrite `snapshotId`, `sessionId`, `participant` or `operationIndex` when a learner secret collides with them; keeping an in-memory-only structural stream lets internal builders correlate stops, pauses, operations and captures while `events.jsonl` stays masked. Called by {@link Evidence.receiptOf}.
 * @param type - The journal event type.
 * @param detail - The raw unmasked event detail passed to {@link Evidence.record}.
 * @returns
 * - The minimal structural detail object when `type` is one of the 14 consumer event types
 * - `undefined` for every other event type
 * @example
 * structuralEventDetail('cdp.resumed', { participant: 'browser', generation: 2, pausedForMs: 50 }) // => { participant: 'browser', generation: 2 }
 * structuralEventDetail('console.message', { text: 'hi' }) // => undefined
 */
export function structuralEventDetail(
  type: string,
  detail: unknown,
): Record<string, unknown> | undefined {
  if (!STRUCTURAL_EVENT_TYPES.has(type)) return undefined
  const record =
    typeof detail === 'object' && detail !== null
      ? (detail as Record<string, unknown>)
      : {}
  if (type.startsWith('capture.')) return captureStructuralDetail(type, record)
  const schema = NON_CAPTURE_SCHEMAS[type]
  return schema ? pickFields(record, schema) : {}
}
