import type { SavedRecord } from './savedExplainers'

/** The fields of a record that name a value of a stop. */
const NAME_FIELDS: ReadonlySet<string> = new Set(['fact', 'gaps'])

/**
 * Puts the names of inspected values back into figure records whose texts were masked with what the learner typed in secret.
 *
 * Why it exists: a password can be an ordinary word (`customers`), and the recording holds the inspected `customers.length` by its name: a figure that asks for `[masked].length` would be refused as if the stop had no such value.
 * Called by {@link StudyService} before it saves the figures of a server's or an extension's replay.
 * @param masked - The records after the mask.
 * @param offered - The same records as the chat sent them.
 * @param isRecorded - Says whether the recording holds a value by a name.
 * @returns The masked records; only a field that names a value has its own word again, and only one the recording has.
 * @example keepInspectedNames([{ id: 'a', steps: [{ fact: '[masked].id' }] }], [{ id: 'a', steps: [{ fact: 'user.id' }] }], (name) => name === 'user.id') // => [{ id: 'a', steps: [{ fact: 'user.id' }] }]
 */
export function keepInspectedNames(
  masked: readonly SavedRecord[],
  offered: readonly SavedRecord[],
  isRecorded: (name: string) => boolean,
): SavedRecord[] {
  const kept = (shown: unknown, sent: unknown, field = ''): unknown => {
    if (typeof sent === 'string')
      return NAME_FIELDS.has(field) && isRecorded(sent) ? sent : shown
    if (Array.isArray(sent) && Array.isArray(shown))
      return sent.map((entry, index) => kept(shown[index], entry, field))
    if (!isFields(sent) || !isFields(shown)) return shown
    return fieldsOf(shown, sent)
  }
  const fieldsOf = (shown: SavedRecord, sent: SavedRecord): SavedRecord =>
    Object.fromEntries(
      Object.entries(shown).map(([name, value]) => [
        name,
        kept(value, sent[name], name),
      ]),
    )
  return masked.map((record, index) => fieldsOf(record, offered[index] ?? {}))
}

/** Says whether a value is an object with fields. @example isFields({ fact: 'id' }) // => true */
const isFields = (value: unknown): value is SavedRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
