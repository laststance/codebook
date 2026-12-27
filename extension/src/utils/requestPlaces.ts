import { bodyFamilyOf, effectiveContentTypeOf } from './effectiveContentTypeOf'
import { jsonTextsOf } from './jsonTextsOf'

/** The part of a request a value goes to. */
type RequestPart = 'path' | 'query' | 'body'

/** A place of a request that a value of an earlier answer may take whole: a segment of the path, a query value, or a text of the JSON body. */
export type RequestPlace = {
  part: RequestPart
  /** What the place is called, the outermost name first: the segment before it, the query parameter, or the properties around it. */
  names: readonly string[]
  /** What stands there now. */
  text: string
  /** Whether it is itself a name, of a query parameter or a property: no value goes there. */
  isName: boolean
}

/** What the places are read of. */
export type PlacedRequest = {
  path: string
  headers?: Readonly<Record<string, string>> | undefined
  contentType?: string | undefined
  body?: string | undefined
}

/** Gives what stands at a place instead, as it goes over the wire; `undefined` leaves the place as it was declared. */
type Replace = (place: RequestPlace) => string | undefined

/** What begins a placeholder; a text without it names none. */
export const PLACEHOLDER_START = '{{'

/** A text that is a placeholder and nothing else. */
const PLACEHOLDER = /^\{\{([A-Za-z][\w-]*)\}\}$/

/** Names the placeholder that a text is, whole; `undefined` for any other text. @example placeholderNameOf('{{itemId}}') // => 'itemId' */
export function placeholderNameOf(text: string): string | undefined {
  return PLACEHOLDER.exec(text)?.[1]
}

/** Whatever stands between double braces, also what is no name of a value (`item.id`). */
const BRACED_INSIDE = /\{\{([^{}]+)\}\}/

/** Reads what the first double braces of a text hold, also when it is no name a value can have; `undefined` for a text without them. @example bracedTextIn('{{item.id}}') // => 'item.id' */
export function bracedTextIn(text: string): string | undefined {
  return BRACED_INSIDE.exec(text)?.[1]
}

/** Reads a percent-encoded name; one that cannot be read stays as it is. */
function decodedName(name: string): string {
  try {
    return decodeURIComponent(name.replaceAll('+', ' '))
  } catch {
    return name
  }
}

/** Replaces the places of the part of a path before its query: every segment, called by the one before it. */
function mapSegments(route: string, replace: Replace): string {
  const segments = route.split('/')
  return segments
    .map((text, index) => {
      const before = segments[index - 1]
      const place: RequestPlace = {
        part: 'path',
        names: before ? [decodedName(before)] : [],
        text,
        isName: false,
      }
      return replace(place) ?? text
    })
    .join('/')
}

/** Replaces the places of one `name=value` pair of a query: its value, and its name, which takes none. */
function mapPair(pair: string, replace: Replace): string {
  const separator = pair.indexOf('=')
  const name = separator < 0 ? pair : pair.slice(0, separator)
  const names = [decodedName(name)]
  const shownName =
    replace({ part: 'query', names, text: name, isName: true }) ?? name
  if (separator < 0) return shownName
  const text = pair.slice(separator + 1)
  const value = replace({ part: 'query', names, text, isName: false }) ?? text
  return `${shownName}=${value}`
}

/** Replaces the places of a path and its query. */
function mapPath(path: string, replace: Replace): string {
  const queryStart = path.indexOf('?')
  if (queryStart < 0) return mapSegments(path, replace)
  const pairs = path.slice(queryStart + 1).split('&')
  return `${mapSegments(path.slice(0, queryStart), replace)}?${pairs
    .map((pair) => mapPair(pair, replace))
    .join('&')}`
}

/** Replaces the texts of a JSON body, and leaves every other byte of it as it was declared. */
function mapJson(json: string, replace: Replace): string {
  let mapped = ''
  let end = 0
  for (const { start, end: textEnd, ...place } of jsonTextsOf(json)) {
    const replacement = replace({ part: 'body', ...place })
    mapped +=
      json.slice(end, start) + (replacement ?? json.slice(start, textEnd))
    end = textEnd
  }
  return mapped + json.slice(end)
}

/**
 * Says whether the texts of a request's body can be read as places: it is JSON, by its type and by itself.
 * Called before a value goes into a body, and for the refusal of a placeholder in any other one.
 * @param request - The declared request.
 * @returns `false` also for a request without a body.
 * @example hasJsonBody({ path: '/', contentType: 'text/plain', body: '{}' }) // => false
 */
export function hasJsonBody(request: PlacedRequest): boolean {
  const contentType = effectiveContentTypeOf(request)
  if (
    request.body === undefined ||
    contentType === undefined ||
    bodyFamilyOf(contentType) !== 'application/json'
  )
    return false
  try {
    JSON.parse(request.body)
    return true
  } catch {
    return false
  }
}

/**
 * Replaces the places of a request in one pass, so nothing that was put in is read again.
 *
 * Why it exists: the rules of a declaration, the words of the confirmation and the request that goes out must agree on what a place is. Called by {@link placeholdersOf} and {@link fillCarriedValues}.
 * @param request - The declared request.
 * @param replace - Gives what stands at a place instead.
 * @returns The path and, for a request that has one, the body; a body that is no JSON as it was declared.
 * @example mapRequestPlaces({ path: '/items/{{id}}' }, ({ text }) => (text === '{{id}}' ? '42' : undefined)) // => { path: '/items/42' }
 */
export function mapRequestPlaces(
  request: PlacedRequest,
  replace: Replace,
): { path: string; body?: string } {
  const { body } = request
  const path = mapPath(request.path, replace)
  if (body === undefined) return { path }
  return { path, body: hasJsonBody(request) ? mapJson(body, replace) : body }
}

/**
 * Lists the places of a request that hold a placeholder, also one that stands there wrongly (beside other text, in a name).
 * Called by {@link describeCarriedValueIssues} and {@link describeCarriedPlaces}.
 * @param request - The declared request.
 * @returns The places in the order they are written.
 * @example placeholdersOf({ path: '/items/{{id}}?page=2' }).map(({ text }) => text) // => ['{{id}}']
 */
export function placeholdersOf(request: PlacedRequest): RequestPlace[] {
  const places: RequestPlace[] = []
  mapRequestPlaces(request, (place) => {
    if (place.text.includes(PLACEHOLDER_START)) places.push(place)
    return undefined
  })
  return places
}
