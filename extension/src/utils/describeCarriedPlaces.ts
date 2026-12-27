import { NODE_SERVER_LISTED_HEADER_VALUE_LIMIT_CHARS } from '../constants'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'

import { cutTextToFit } from './cutTextToFit'
import {
  placeholderNameOf,
  placeholdersOf,
  type RequestPlace,
} from './requestPlaces'
import { stripTerminalControls } from './stripTerminalControls'

/** What the learner finds a place by: the query parameter, the property of the body, or the placeholder behind the segment before it, because the dialog may cut the path before it gets there. A name is the chat's own text, so it keeps to its line and its length. */
function placeNameOf({ part, names, text }: RequestPlace): string {
  const shown = cutTextToFit(
    stripTerminalControls(names.join('.')).replace(/\s+/g, ' '),
    (candidate) =>
      candidate.length <= NODE_SERVER_LISTED_HEADER_VALUE_LIMIT_CHARS,
  )
  return part === 'path' ? `${shown}/${text}` : shown
}

/** Words the places of one value, each name once and with how many places it stands for. @example describePlaces([first, second]) // => 'in the path (items/{{id}}) and in the body (items.id, 2 places)' */
function describePlaces(places: readonly RequestPlace[]): string {
  const counts = new Map<string, { place: RequestPlace; count: number }>()
  for (const place of places) {
    const key = `${place.part} ${placeNameOf(place)}`
    counts.set(key, { place, count: (counts.get(key)?.count ?? 0) + 1 })
  }
  return [...counts.values()]
    .map(({ place, count }) => {
      const words = [
        placeNameOf(place),
        count > 1 ? `${count} places` : '',
      ].filter((word) => word !== '')
      return `in the ${place.part}${words.length > 0 ? ` (${words.join(', ')})` : ''}`
    })
    .join(' and ')
}

/**
 * Words every place of a request that a value of an earlier answer goes to, before any value is known.
 *
 * Why it exists: the learner agrees to the whole list before the first request goes out, so each place stands in it with the answer its value will come from. Called by {@link describeRequestList}.
 * @param request - The declared request.
 * @returns One part for each value; none for a request that takes none.
 * @example describeCarriedPlaces({ method: 'POST', path: '/items/{{itemId}}/archive', carries: { values: [{ name: 'itemId', request: 1, field: 'id' }] } }) // => ["with the id of request 1's answer in the path (items/{{itemId}})"]
 */
export function describeCarriedPlaces(
  request: NodeServerRequestDeclaration,
): string[] {
  const values = request.carries?.values
  if (!values) return []
  const places = placeholdersOf(request)
  return values.map(({ name, request: source, field }) => {
    const own = places.filter(({ text }) => placeholderNameOf(text) === name)
    return `with the ${field} of request ${source}'s answer ${describePlaces(own)}`
  })
}
