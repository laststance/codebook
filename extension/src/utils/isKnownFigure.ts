import { WIKI_FIGURE_COMMON_FIELDS, WIKI_FIGURE_FIELDS } from '../constants'

/** Whether a value is an object with no other fields than the known ones. Called by {@link isKnownFigure}. @example hasOnlyFields({ line: 1, colour: 'red' }, ['line']) // => false */
const hasOnlyFields = (value: unknown, known: readonly string[]): boolean =>
  typeof value === 'object' &&
  value !== null &&
  Object.keys(value).every((name) => known.includes(name))

/**
 * Tells whether a record of a page's figures is one this version can draw: its kind and every field of it, nested ones too, are known.
 *
 * Why: the publisher prints a record with anything newer as a notice that names no source, so what it cites counts for nothing in the question guide either.
 * Called by {@link wikiPageGuideOf} for each record of a page's `explainers`.
 * @param record - The record, as published.
 * @returns `false` also for a value that is no record.
 * @example
 * isKnownFigure({ id: 'a', kind: 'numbered-callouts', code: { path: 'src/a.ts' }, callouts: [] }) // => true
 * isKnownFigure({ id: 'a', kind: 'numbered-callouts', code: { path: 'src/a.ts' }, zoom: 2 })      // => false
 */
export function isKnownFigure(record: unknown): record is object {
  if (typeof record !== 'object' || record === null || !('kind' in record))
    return false
  const fields = WIKI_FIGURE_FIELDS.get(record.kind)
  if (!fields) return false
  return Object.entries(record).every(([name, value]) => {
    const known = Object.hasOwn(fields, name) ? fields[name] : undefined
    return known
      ? [value].flat().every((cited) => hasOnlyFields(cited, known))
      : WIKI_FIGURE_COMMON_FIELDS.includes(name)
  })
}
