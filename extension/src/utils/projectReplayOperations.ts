import type { ConfiguredOperationRecord } from '../configuredStudySchemas'
import type { OperationKind } from '../constants'
import type { RecordingContext } from '../recordingSchemas'
import type { RepositoryOperation } from '../repositoryConfigSchemas'

import { redirectWordsOf } from './redirectWordsOf'
import { typedCharactersOf } from './typedKeys'

/** How a replay draws one operation: filled number (done), number with a cross (failed), outlined question mark (not finished or not run, or sent without what its `after` declares). */
type ReplayOperationState = 'done' | 'failed' | 'pending' | 'unseen'

/** One mark of the replay's operation row, with the moment a seek to it selects. */
type ReplayOperationMark = {
  /** 1-based. */
  index: number
  /** How many operations the run declared. */
  total: number
  kind: OperationKind
  title: string
  /** The canonical key of a `press` operation (for example `Control+k`), read from the sealed configuration; absent for every other kind. */
  key?: string
  /** The address an `open` operation asked for, read from the sealed configuration; absent for every other kind. */
  path?: string
  /** How a text was typed key by key, with what the page received when that was not all of it; absent for every other operation. */
  typing?: string
  /** Where the application's answers sent the visit that the operation led to; absent when it was answered where it went. */
  redirected?: string
  /** The moment on the recording clock the operation's input was sent, kept inside the recording's range; absent for an operation that was never sent. */
  atMs: number | undefined
  state: ReplayOperationState
}

/** One mark of the operation row of a replay that moves by events: as a page's, with the event that a press selects. Two marks can bear one number, where a failed operation was tried again. */
export type ReplayHistoryOperation = Omit<ReplayOperationMark, 'kind'> & {
  kind: string
  sequence: number
}

/**
 * Projects the operations of a saved version 3 run into the marks of the replay's operation row.
 * Called by {@link PlaybackController} for every state it reports, so the Study page draws the row from the same place as the history-coverage strip. A replay without operations (versions 1 and 2, or one saved by 0.2.70.0) yields none, and the page shows no row.
 * @param context - The recording's saved context, if it loaded.
 * @param range - The recording's range; a time outside it is clamped into it, so a seek to the mark stays inside the returned range.
 * @returns The marks in declared order, or an empty list.
 * @example
 * projectReplayOperations(context, { startMs: 0, endMs: 9000 })[0] // => { index: 1, total: 4, kind: 'choose', title: 'Choose customer', atMs: 1250, state: 'done' }
 */
export function projectReplayOperations(
  context: RecordingContext | undefined,
  range: { startMs: number; endMs: number } | undefined,
): ReplayOperationMark[] {
  const records = context?.study.operations
  if (!records || !range) return []
  // Older configuration versions declare no operations, so the field is read only where it exists.
  const configuration = context?.study.configuration
  const declared =
    configuration && 'operations' in configuration
      ? configuration.operations
      : undefined
  return records.map((record) => ({
    index: record.index,
    total: records.length,
    kind: record.kind,
    title: record.title,
    ...redirectedOf(record),
    ...pressKeyOf(record, declared),
    ...openedPathOf(record, declared),
    ...typingOf(record, declared),
    atMs:
      record.atMs === undefined
        ? undefined
        : Math.min(range.endMs, Math.max(range.startMs, record.atMs)),
    state: replayStateOf(record),
  }))
}

/**
 * Says how the replay marks one saved operation, for {@link projectReplayOperations}.
 * @param record - The saved record.
 * @returns `unseen` for an operation that was sent and whose declared effect or result was not seen (`afterNotMet`), so the row never shows it like a proven one; else the record's own end, or `pending`.
 * @example replayStateOf({ ...record, state: 'done', afterNotMet: '…' }) // => 'unseen'
 */
function replayStateOf(record: {
  state: string
  afterNotMet?: string
}): ReplayOperationState {
  if (record.state === 'failed') return 'failed'
  if (record.state !== 'done') return 'pending'
  return record.afterNotMet === undefined ? 'done' : 'unseen'
}

/**
 * Reads the canonical key a `press` record declared, as the one-field object {@link projectReplayOperations} spreads into its mark.
 * Called once per record; the key is not a saved fact of the record, so it comes from the sealed configuration the recording context carries.
 * @param record - The saved operation record.
 * @param declared - The configuration's declared operations, in order.
 * @returns `{ key }` for a press whose declared operation is a press, else an empty object.
 * @example
 * pressKeyOf({ index: 2, kind: 'press' }, [click, { kind: 'press', key: 'Control+k' }]) // => { key: 'Control+k' }
 */
function pressKeyOf(
  record: { index: number; kind: OperationKind },
  declared: readonly RepositoryOperation[] | undefined,
): { key?: string } {
  // Only a press has a key; the record's index is 1-based into the declared list.
  if (record.kind !== 'press') return {}
  const operation = declared?.[record.index - 1]
  return operation?.kind === 'press' ? { key: operation.key } : {}
}

/** Words the redirects of a record's visit. Called by {@link projectReplayOperations}. @example redirectedOf({ redirects: [{ status: 307, from: '/orders', to: '/sign-in' }] }) // => { redirected: '/orders answered with status 307 and sent the browser to /sign-in' } */
function redirectedOf({
  redirects,
}: Pick<ConfiguredOperationRecord, 'redirects'>): { redirected?: string } {
  const redirected = redirectWordsOf(redirects)
  return redirected === undefined ? {} : { redirected }
}

/**
 * Gives the address an `open` operation asked for.
 * Called by {@link projectReplayOperations}.
 * @example openedPathOf({ index: 1 }, [{ kind: 'open', path: '/orders', … }]) // => { path: '/orders' }
 */
function openedPathOf(
  record: { index: number },
  declared: readonly RepositoryOperation[] | undefined,
): { path?: string } {
  const operation = declared?.[record.index - 1]
  return operation?.kind === 'open' ? { path: operation.path } : {}
}

/**
 * Words the pace of a text that was typed key by key, for {@link projectReplayOperations}.
 * @param record - The saved operation record.
 * @param declared - The configuration's declared operations, in order.
 * @returns `{ typing }` for a text with a declared pace; an empty object for every other operation.
 * @example
 * typingOf({ index: 1, typedCharacters: 2 }, [{ kind: 'text', text: 'cats', typing: { everyMs: 120 }, … }]) // => { typing: 'one key every 120 ms, 2 of 4 characters typed' }
 */
function typingOf(
  record: { index: number; typedCharacters?: number },
  declared: readonly RepositoryOperation[] | undefined,
): { typing?: string } {
  const operation = declared?.[record.index - 1]
  if (operation?.kind !== 'text' || !operation.typing) return {}
  const total = typedCharactersOf(operation.text ?? '').length
  const typed = record.typedCharacters ?? 0
  const part = typed < total ? `, ${typed} of ${total} characters typed` : ''
  return { typing: `one key every ${operation.typing.everyMs} ms${part}` }
}
