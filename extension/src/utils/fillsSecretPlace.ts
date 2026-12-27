import { holdsSecretRecord, isSecretPlace } from './describeCarriedValueIssues'
import {
  mapRequestPlaces,
  placeholderNameOf,
  type PlacedRequest,
  type RequestPlace,
} from './requestPlaces'

/** The member of a record that its `name` or `key` beside it names, as in `{ "name": "api_token", "value": "…" }`. */
const RECORD_VALUE_MEMBER = 'value'

/** Lists every place of a request's path and query, in the order they are written. */
function pathPlacesOf({ path }: PlacedRequest): RequestPlace[] {
  const places: RequestPlace[] = []
  mapRequestPlaces({ path }, (place) => {
    places.push(place)
    return undefined
  })
  return places
}

/**
 * Says whether a value of an earlier answer stands in a place named like a secret only since another value named that place.
 *
 * Why it exists: the start refuses `/token/{{id}}`, but in `/{{kind}}/{{id}}` the server's own answer writes the word, and the path is shown to the learner, the chat and the replay. Called by {@link fillCarriedValues} before anything of the request is shown or sent.
 * A record of the body is judged with its names filled in and its value still a placeholder: a `value` the chat wrote itself is no value of an answer, whatever an answer names it.
 * @param declared - The request with its placeholders.
 * @param replace - Gives the value that goes to a place, as it is written there; `undefined` for a place that takes none.
 * @returns `true` when the request must not go out.
 * @example fillsSecretPlace({ path: '/{{kind}}/{{id}}' }, ({ text }) => (text === '{{kind}}' ? 'token' : '42')) // => true
 */
export function fillsSecretPlace(
  declared: PlacedRequest,
  replace: (place: RequestPlace) => string | undefined,
): boolean {
  const declaredPlaces = pathPlacesOf(declared)
  const isNamedInPath = pathPlacesOf(mapRequestPlaces(declared, replace)).some(
    (place, index) =>
      placeholderNameOf(declaredPlaces[index]?.text ?? '') !== undefined &&
      isSecretPlace(place),
  )
  const named = mapRequestPlaces(declared, (place) =>
    place.names.at(-1) === RECORD_VALUE_MEMBER ? undefined : replace(place),
  )
  return isNamedInPath || holdsSecretRecord({ ...declared, ...named })
}
