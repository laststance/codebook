import {
  WIKI_FIGURE_COMMON_FIELDS,
  WIKI_FIGURE_FIELDS,
  type WikiFigureForm,
} from '../constants'

/** A form that says which names an object has: every {@link WikiFigureForm} but the one that `type` chooses. */
type ResolvedForm = Exclude<WikiFigureForm, { readonly byType: unknown }>

/** Gives the form of a value, chosen by its `type` where the form asks for one. Called by {@link holdsOnlyKnown}. @returns The form, or `undefined` for a type this version does not have. @example resolvedFormOf({ type: 'map' }, { byType: { bars: ['size'] } }) // => undefined */
function resolvedFormOf(
  value: unknown,
  form: WikiFigureForm,
): ResolvedForm | undefined {
  if (!('byType' in form)) return form
  if (typeof value !== 'object' || value === null || !('type' in value))
    return undefined
  const type = String(value.type)
  return Object.hasOwn(form.byType, type)
    ? resolvedFormOf(value, form.byType[type]!)
    : undefined
}

/** Gives the form of one field. Called by {@link holdsOnlyKnown}. @returns The form, `null` for a field that is not looked into, or `undefined` for one this version does not have. @example fieldFormOf('size', ['size']) // => null */
function fieldFormOf(
  name: string,
  form: ResolvedForm,
): WikiFigureForm | null | undefined {
  if ('named' in form) return form.named
  if ('fields' in form)
    return Object.hasOwn(form.fields, name) ? form.fields[name] : undefined
  return form.includes(name) ? null : undefined
}

/** Whether nothing in a value, however deep, is a field or a type this version does not have. A value that is no object holds no field. Called by {@link isKnownFigure}. @example holdsOnlyKnown([{ line: 1, colour: 'red' }], ['line']) // => false */
function holdsOnlyKnown(
  value: unknown,
  form: WikiFigureForm | null | undefined,
): boolean {
  if (!form) return form === null
  if (Array.isArray(value))
    return value.every((item) => holdsOnlyKnown(item, form))
  const resolved = resolvedFormOf(value, form)
  if (!resolved) return false
  if (typeof value !== 'object' || value === null) return true
  return Object.entries(value).every(([name, nested]) =>
    holdsOnlyKnown(nested, fieldFormOf(name, resolved)),
  )
}

/** The fields every figure has, in the form of {@link WIKI_FIGURE_FIELDS}. */
const COMMON_FIELDS = Object.fromEntries(
  WIKI_FIGURE_COMMON_FIELDS.map((name) => [name, null]),
)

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
  return (
    fields !== undefined &&
    holdsOnlyKnown(record, { fields: { ...COMMON_FIELDS, ...fields } })
  )
}
