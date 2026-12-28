import { StudyError } from '../errors'

import {
  canonicalInspectionKey,
  parseInspectionIndexRef,
  type DeclaredInspectionSpec,
} from './format28Fields'

/** A path an agent sent as a bare path or `inspection:<index>` alias, and the captured key it was saved under. */
interface RewrittenFactPath {
  from: string
  to: string
}

/**
 * Finds the one captured key a bare path stands for; called by {@link resolveCapturedFactPaths} for each path sent without a prefix.
 * @param path - The path as the agent sent it, without `value:` or `type:`.
 * @param index - The path's place among the sent paths, named in the refusal.
 * @param capturedFacts - The snapshot's captured facts by key.
 * @returns The captured key (`value:<path>` or `type:<path>`), or `undefined` when no captured fact has the path.
 * @throws An `INVALID_REFERENCE` {@link StudyError} naming both keys when a `value:` fact and a `type:` fact were captured for the path: what the agent meant cannot be told.
 * @example
 * capturedKeyOfBarePath('nextTheme', 0, { 'value:nextTheme': 'dark' }) // => 'value:nextTheme'
 * capturedKeyOfBarePath('missing', 1, { 'value:nextTheme': 'dark' })   // => undefined
 */
function capturedKeyOfBarePath(
  path: string,
  index: number,
  capturedFacts: Readonly<Record<string, unknown>>,
): string | undefined {
  const keys = [`value:${path}`, `type:${path}`].filter((key) =>
    Object.hasOwn(capturedFacts, key),
  )
  const [key, otherKey] = keys
  // What the agent meant cannot be told when both kinds of fact were captured for the path.
  if (key && otherKey)
    throw new StudyError(
      'INVALID_REFERENCE',
      `valuePaths[${index}] "${path}" is the path of two captured facts of this snapshot, ${key} and ${otherKey}. Send the one you mean with its prefix; the same key is free.`,
    )
  return key
}

/**
 * Turns the value paths of a `codebook_explain` call into the captured keys of its snapshot, resolving bare paths and snapshot-scoped `inspection:<index>` references before validation and idempotency checks; called by {@link StudyService.explain}.
 * A path that already carries a `value:` or `type:` prefix, an out-of-range `inspection:<index>`, and a bare path no captured fact has are left as they are so the caller refuses uncaptured paths cleanly.
 * @param valuePaths - The paths as the agent sent them.
 * @param capturedFacts - The snapshot's captured facts by key (`value:<path>` or `type:<path>`).
 * @param stopInspections - Declared inspections of the snapshot's stop, used to resolve `inspection:<index>` aliases.
 * @returns The keys to save under, in the order sent, and every path that was rewritten.
 * @throws An `INVALID_REFERENCE` {@link StudyError} naming both keys when a bare path is the path of a captured `value:` fact and of a captured `type:` fact.
 * @example
 * resolveCapturedFactPaths(['nextTheme'], { 'value:nextTheme': 'dark' })
 * // => { paths: ['value:nextTheme'], rewritten: [{ from: 'nextTheme', to: 'value:nextTheme' }] }
 * resolveCapturedFactPaths(['inspection:0'], { 'value:debugLabel': 'ok' }, [{ mode: 'value', path: 'debugLabel' }])
 * // => { paths: ['value:debugLabel'], rewritten: [{ from: 'inspection:0', to: 'value:debugLabel' }] }
 */
export function resolveCapturedFactPaths(
  valuePaths: readonly string[],
  capturedFacts: Readonly<Record<string, unknown>>,
  stopInspections?: readonly DeclaredInspectionSpec[],
): { paths: string[]; rewritten: RewrittenFactPath[] } {
  const rewritten: RewrittenFactPath[] = []
  const paths = valuePaths.map((path, index) => {
    const inspectionIndex = parseInspectionIndexRef(path)
    if (inspectionIndex !== undefined) {
      const inspection = stopInspections?.[inspectionIndex]
      if (!inspection) return path
      const key = canonicalInspectionKey(inspection)
      // Leave uncaptured `inspection:<index>` aliases as sent so refusal errors never echo a secret-bearing canonical key.
      if (!Object.hasOwn(capturedFacts, key)) return path
      rewritten.push({ from: path, to: key })
      return key
    }
    // A path with a prefix is a key already; a `:` further on can stand in an array key of PHP.
    if (/^(?:value|type):/.test(path)) return path
    const key = capturedKeyOfBarePath(path, index, capturedFacts)
    if (!key) return path
    rewritten.push({ from: path, to: key })
    return key
  })
  return { paths, rewritten }
}
