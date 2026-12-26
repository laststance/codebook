import { WIKI_FIGURE_FORMS, type WikiFigureForm } from '../explainerFamilies'

import { resolvedFormOf } from './isKnownFigure'

/** Gives the path an object cites by itself: its `path`, where its form has a line beside it and the object names one. Called by {@link citedPathsIn}. @example ownPathOf({ path: 'a.ts', line: 3 }, { path: {}, line: {} }) // => ['a.ts'] */
function ownPathOf(
  value: object,
  fields: Readonly<Record<string, WikiFigureForm>>,
): string[] {
  if (!fields.path || !fields.line || !('line' in value)) return []
  return 'path' in value && typeof value.path === 'string' ? [value.path] : []
}

/** Lists the paths a value cites below one place of a record. Called by {@link citedPathsOfFigure}. @example citedPathsIn([{ path: 'a.ts', line: 3 }], { fields: { path: {}, line: {} } }) // => ['a.ts'] */
function citedPathsIn(value: unknown, form: WikiFigureForm): string[] {
  if (Array.isArray(value))
    return value.flatMap((item) => citedPathsIn(item, form))
  if (typeof value !== 'object' || value === null) return []
  const fields = resolvedFormOf(value, form)?.fields ?? {}
  return [
    ...ownPathOf(value, fields),
    ...Object.entries(value).flatMap(([name, nested]) =>
      Object.hasOwn(fields, name) ? citedPathsIn(nested, fields[name]!) : [],
    ),
  ]
}

/**
 * Lists the files a figure of a Wiki page cites: the `path` of every object of its record, however deep, that names a line as well. Where the author chose the names of the fields, one may be `path` and cites nothing.
 *
 * Why it follows the form of the kind: the publisher counts the same places for the coverage of the code, whatever kind a later version adds.
 * Called by {@link wikiPageGuideOf} for each record that {@link isKnownFigure} knows.
 * @param record - A known record, as published.
 * @returns The paths, in the order of the record, repeats included.
 * @example citedPathsOfFigure({ kind: 'numbered-callouts', code: { path: 'src/a.ts', line: 1, endLine: 4 }, callouts: [] }) // => ['src/a.ts']
 */
export const citedPathsOfFigure = (record: {
  readonly kind: string
}): string[] => citedPathsIn(record, WIKI_FIGURE_FORMS[record.kind] ?? {})
