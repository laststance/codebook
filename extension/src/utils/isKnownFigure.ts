import { WIKI_FIGURE_FORMS, type WikiFigureForm } from '../explainerFamilies'

/** Gives the form of a value, chosen by its `type` where the form asks for one. Called by {@link holdsOnlyKnown} and {@link citedPlacesOfFigure}. @returns The form, or `undefined` for a type this version does not have. @example resolvedFormOf({ type: 'map' }, { byType: { bars: {} } }) // => undefined */
export function resolvedFormOf(
  value: unknown,
  form: WikiFigureForm,
): WikiFigureForm | undefined {
  if (!form.byType) return form
  if (typeof value !== 'object' || value === null || !('type' in value))
    return undefined
  const type = String(value.type)
  return Object.hasOwn(form.byType, type) ? form.byType[type] : undefined
}

/** Whether nothing in a value, however deep, is a field or a type this version does not have. A value that is no object holds no field. Called by {@link isKnownFigure}. @example holdsOnlyKnown([{ line: 1, colour: 'red' }], { fields: { line: {} } }) // => false */
function holdsOnlyKnown(value: unknown, form: WikiFigureForm): boolean {
  if (Array.isArray(value))
    return value.every((item) => holdsOnlyKnown(item, form))
  const resolved = resolvedFormOf(value, form)
  if (!resolved) return false
  if (typeof value !== 'object' || value === null) return true
  const { fields, named = {} } = resolved
  return Object.entries(value).every(
    ([name, nested]) =>
      (!fields || Object.hasOwn(fields, name)) &&
      holdsOnlyKnown(nested, fields?.[name] ?? named),
  )
}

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
export function isKnownFigure(
  record: unknown,
): record is { readonly kind: string } {
  if (typeof record !== 'object' || record === null || !('kind' in record))
    return false
  const { kind } = record
  return (
    typeof kind === 'string' &&
    Object.hasOwn(WIKI_FIGURE_FORMS, kind) &&
    holdsOnlyKnown(record, WIKI_FIGURE_FORMS[kind]!)
  )
}
