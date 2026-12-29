import type {
  ConfiguredObservation,
  ObservedPage,
} from '../configuredStudySchemas'

/** The page of a recorded pause, and whether the pause only served the request for it, before any code of the page ran. */
export type PagePlace = ObservedPage & { isAskedFor?: true }

/**
 * Gives the page of a pause as the places of a replay name it.
 *
 * Why it exists: a pause in the project's proxy serves a request for a page that the visitor may never see. Told like the others it would read as if the visitor had stood there.
 * Called where a replay lists its pauses: the moments, the steps of the summary and the rows of a Trace Table.
 * @param pause - What ran at the pause, and its page.
 * @returns The page; `undefined` in a run that names none.
 * @example pagePlaceOf({ execution: 'proxy', page: { path: '/orders', basis: 'navigation' } }) // => { path: '/orders', basis: 'navigation', isAskedFor: true }
 */
export function pagePlaceOf({
  execution,
  page,
}: Pick<ConfiguredObservation, 'execution' | 'page'>): PagePlace | undefined {
  return page && execution === 'proxy' ? { ...page, isAskedFor: true } : page
}
