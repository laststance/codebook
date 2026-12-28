import { WIKI_FIGURE_FORMS, type WikiFigureForm } from '../explainerFamilies'

import { resolvedFormOf } from './isKnownFigure'

/** The lines of the source that a page cites at one place. The line is `undefined` where what names it holds no number; `endLine` stands where a figure shows several lines. */
export type CitedPlace = {
  path: string
  line: number | undefined
  endLine?: number
}

/** Reads a line number as a manifest holds one. Called by {@link citedPlaceOf}. @example lineNumberOf('3') // => undefined */
const lineNumberOf = (line: unknown): number | undefined =>
  typeof line === 'number' && Number.isSafeInteger(line) && line > 0
    ? line
    : undefined

/** Reads a citation as the records of a manifest hold it. Called by {@link ownPlaceOf} and `figureCitationsOf`. @returns None for a value without a path. @example citedPlaceOf({ path: 'a.ts', line: 3, endLine: 5 }) // => [{ path: 'a.ts', line: 3, endLine: 5 }] */
export function citedPlaceOf(value: unknown): CitedPlace[] {
  if (typeof value !== 'object' || value === null) return []
  const { path, line, endLine } = value as Record<string, unknown>
  if (typeof path !== 'string') return []
  const lastLine = lineNumberOf(endLine)
  return [
    {
      path,
      line: lineNumberOf(line),
      ...(lastLine === undefined ? {} : { endLine: lastLine }),
    },
  ]
}

/** Gives the place an object cites by itself: its `path`, where its form has a line beside it and the object names one. Called by {@link citedPlacesIn}. @example ownPlaceOf({ path: 'a.ts', line: 3 }, { path: {}, line: {} }) // => [{ path: 'a.ts', line: 3 }] */
function ownPlaceOf(
  value: object,
  fields: Readonly<Record<string, WikiFigureForm>>,
): CitedPlace[] {
  return fields.path && fields.line && 'line' in value
    ? citedPlaceOf(value)
    : []
}

/** Tells whether a part of a figure cites lines that are gone: their numbers are those of an earlier commit, not of the file today. The publisher's `citesEarlierCommit` draws the same line. Called by {@link citedPlacesIn}. @example citesEarlierCommit({ change: 'removed' }) // => true */
const citesEarlierCommit = (value: object): boolean =>
  'change' in value && value.change === 'removed'

/** Lists the places a value cites below one place of a record. Called by {@link citedPlacesOfFigure}. @example citedPlacesIn([{ path: 'a.ts', line: 3 }], { fields: { path: {}, line: {} } }) // => [{ path: 'a.ts', line: 3 }] */
function citedPlacesIn(value: unknown, form: WikiFigureForm): CitedPlace[] {
  if (Array.isArray(value))
    return value.flatMap((item) => citedPlacesIn(item, form))
  if (typeof value !== 'object' || value === null || citesEarlierCommit(value))
    return []
  const fields = resolvedFormOf(value, form)?.fields ?? {}
  return [
    ...ownPlaceOf(value, fields),
    ...Object.entries(value).flatMap(([name, nested]) =>
      Object.hasOwn(fields, name) ? citedPlacesIn(nested, fields[name]!) : [],
    ),
  ]
}

/**
 * Lists the lines a figure of a Wiki page cites: the `path` and `line` of every object of its record, however deep, that names both. Where the author chose the names of the fields, one may be `path` and cites nothing.
 *
 * Why it follows the form of the kind: the publisher counts the same places for the coverage of the code, whatever kind a later version adds.
 * Called by {@link figureCitationsOf} for each record that {@link isKnownFigure} knows.
 * @param record - A known record, as published.
 * @returns The places, in the order of the record, repeats included.
 * @example citedPlacesOfFigure({ kind: 'numbered-callouts', code: { path: 'src/a.ts', line: 1, endLine: 4 }, callouts: [] }) // => [{ path: 'src/a.ts', line: 1, endLine: 4 }]
 */
export const citedPlacesOfFigure = (record: {
  readonly kind: string
}): CitedPlace[] => citedPlacesIn(record, WIKI_FIGURE_FORMS[record.kind] ?? {})
