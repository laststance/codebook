import type { ConfiguredRuntimeSnapshot } from '../runtime'

/** The fields that say what a pause is (API 1.16), as the snapshot carries them. */
type PauseLabel = Pick<
  ConfiguredRuntimeSnapshot,
  | 'execution'
  | 'routeHandler'
  | 'apiRoute'
  | 'attribution'
  | 'scope'
  | 'preparationRequest'
  | 'operationIndex'
  | 'declaredIndex'
  | 'executionIndex'
  | 'pageRequests'
  | 'pageDrawn'
  | 'reportedByProxy'
  | 'typedCharacters'
  | 'page'
>

/**
 * Picks the pause-label fields a snapshot carries, so the run resource's observations and the inspection resource report them like the snapshot resource does; the `pageRequests` fact and a server stop's `pageDrawn: false` ride with them.
 * Absent fields stay absent (no `undefined` keys), so versions 1 and 2 serialize exactly as before, and a format 7 or browser-only run of version 3 gains only its `pageRequests`.
 * @param snapshot - A runtime snapshot of the run.
 * @returns An object holding only the label fields present on the snapshot.
 * @example
 * pauseLabelOf({ execution: 'server-render', attribution: 'entry-load', declaredIndex: 0, executionIndex: 0 }) // => same four fields
 * pauseLabelOf({ pageDrawn: false }) // => { pageDrawn: false }
 * pauseLabelOf({}) // => {}
 */
export function pauseLabelOf(snapshot: PauseLabel): PauseLabel {
  const label: PauseLabel = {}
  // Copy key by key: a plain read would add `undefined` keys, a spread of the snapshot would leak every other field.
  if (snapshot.execution !== undefined) label.execution = snapshot.execution
  if (snapshot.routeHandler !== undefined)
    label.routeHandler = snapshot.routeHandler
  if (snapshot.apiRoute !== undefined) label.apiRoute = snapshot.apiRoute
  if (snapshot.attribution !== undefined)
    label.attribution = snapshot.attribution
  if (snapshot.scope !== undefined) label.scope = snapshot.scope
  // Live only: the saved study keeps no preparation request.
  if (snapshot.preparationRequest !== undefined)
    label.preparationRequest = snapshot.preparationRequest
  if (snapshot.operationIndex !== undefined)
    label.operationIndex = snapshot.operationIndex
  if (snapshot.declaredIndex !== undefined)
    label.declaredIndex = snapshot.declaredIndex
  if (snapshot.executionIndex !== undefined)
    label.executionIndex = snapshot.executionIndex
  // The same fact a format 26 study saves with this pause's observation.
  if (snapshot.pageRequests !== undefined)
    label.pageRequests = snapshot.pageRequests
  // The server stop paused before the browser drew anything of the page, so it owes no image (a format 27 study saves the same field).
  if (snapshot.pageDrawn !== undefined) label.pageDrawn = snapshot.pageDrawn
  // Which declared values are the property a proxy reported (a format 31 study saves the same field).
  if (snapshot.reportedByProxy !== undefined)
    label.reportedByProxy = snapshot.reportedByProxy
  // How much of a text typed key by key the page had received (a format 32 study saves the same field).
  if (snapshot.typedCharacters !== undefined)
    label.typedCharacters = snapshot.typedCharacters
  // Which page of the application the pause belongs to, in a run that names pages (a format 34 study saves the same field).
  if (snapshot.page !== undefined) label.page = snapshot.page
  return label
}
