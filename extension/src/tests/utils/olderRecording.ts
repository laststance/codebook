import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  HISTORY_JOURNAL_FILE,
  HISTORY_SEAL_FILE,
} from '../../nodeHistoryJournalWriter'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'

import { debuggerStateOf, type WrittenVariable } from './recordedStopEntry'

/** What the run inspected below the masked place: no name and no shape says that it is a secret, only its place does. */
export const OPAQUE_ID = 'opaque-runtime-7'

/** The locals of a stop as the debugger's saved state holds them: `entry` names its value a session, so that value was never opened; `card` is an ordinary object. */
export const LOCALS_WITH_MASKED_PLACE: Record<string, WrittenVariable> = {
  entry: {
    value: '{…}',
    type: 'Object',
    members: { key: "'session'", value: '[masked]' },
  },
  card: { value: '{…}', type: 'Object', members: { id: '7' } },
  order: {
    value: '{…}',
    type: 'Object',
    unavailable: 'Historical variable depth limit reached.',
  },
}

/**
 * Gives a recorded stop's debugger state the locals of {@link LOCALS_WITH_MASKED_PLACE} and leaves its frame as it is.
 * @example withMaskedPlace(stop.debuggerSnapshot).variables[0]?.name // => 'entry'
 */
export function withMaskedPlace(
  snapshot: ReplayDebugSnapshot,
): ReplayDebugSnapshot {
  const [top, ...callers] = snapshot.frames
  const { variables, frames } = debuggerStateOf(top!.name, [
    [`Local: ${top!.name}`, LOCALS_WITH_MASKED_PLACE],
  ])
  return {
    ...snapshot,
    frames: [{ ...top!, scopes: frames[0]!.scopes }, ...callers],
    variables,
  }
}

/** A stop as a journal line holds it, whichever profile wrote it. */
type JournalStop = Record<string, unknown> & {
  type: string
  debuggerSnapshot: ReplayDebugSnapshot
}

/**
 * Writes the stops of a sealed history again as an older Codebook left them on the disk, which no writer of today does, and seals the journal anew.
 * Used by the tests of recordings that exist already.
 * @param directory - The history's folder.
 * @param change - Gives each stop its older form.
 * @returns Reads the journal, so a test can say that nothing rewrote it.
 * @example const journal = await leaveStopsAsOlder(directory, (stop) => ({ ...stop, facts }))
 */
export async function leaveStopsAsOlder(
  directory: string,
  change: (stop: JournalStop) => JournalStop,
): Promise<() => Promise<string>> {
  const journalPath = join(directory, HISTORY_JOURNAL_FILE)
  const sealPath = join(directory, HISTORY_SEAL_FILE)
  const lines = (await readFile(journalPath, 'utf8')).trimEnd().split('\n')
  const journal = lines
    .map((line) => {
      const entry = JSON.parse(line) as JournalStop
      return `${JSON.stringify(entry.type === 'stop' ? change(entry) : entry)}\n`
    })
    .join('')
  const seal = JSON.parse(await readFile(sealPath, 'utf8')) as object
  await writeFile(journalPath, journal)
  await writeFile(
    sealPath,
    JSON.stringify({
      ...seal,
      journalHash: sha256(journal),
      journalBytes: Buffer.byteLength(journal),
    }),
  )
  return () => readFile(journalPath, 'utf8')
}
