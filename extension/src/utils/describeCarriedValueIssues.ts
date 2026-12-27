import {
  NODE_SERVER_CARRIED_VALUE_PLACE_LIMIT,
  NODE_SERVER_REQUEST_BODY_LIMIT_BYTES,
  NODE_SERVER_REQUEST_PATH_LIMIT_CHARS,
  REDACTION_MASK,
} from '../constants'

import { hasDotSegment } from './hasDotSegment'
import { isCredentialSegment } from './isCredentialSegment'
import { isSecretNamePath } from './isSecretNamePath'
import { maskNodeServerRequestBody } from './maskNodeServerRequestBody'
import { maskSecretQueryValues } from './maskSecretQueryValues'
import { maskSecretRecordValues } from './maskSecretRecordValues'
import {
  hasJsonBody,
  mapRequestPlaces,
  PLACEHOLDER_START,
  placeholderNameOf,
  placeholdersOf,
  type PlacedRequest,
  type RequestPlace,
} from './requestPlaces'

/** One rule a declared request breaks with the values it takes from earlier answers: the field it names and what was expected. */
type CarriedValueIssue = { path: (string | number)[]; message: string }

/** What a chat does with a secret instead; it ends every refusal of one. */
const TOKEN_ADVICE = 'a token goes along with carries.token, which masks it.'

/** The one-time value of an OAuth callback, whose query value every shown path hides. */
const CALLBACK_CODE = 'code'

/** Says whether a place is one for a secret: a parameter or a property hides its value wherever Codebook shows a request, and a word of a path may announce a credential behind it. */
export function isSecretPlace({ part, names }: RequestPlace): boolean {
  if (part === 'path') return names.some(isCredentialSegment)
  return (
    isSecretNamePath(names) ||
    (part === 'query' && names[0]?.toLowerCase() === CALLBACK_CODE)
  )
}

/** Says what is wrong with one placeholder where it stands; `undefined` for a good one. */
function placeProblem(
  place: RequestPlace,
  declared: ReadonlySet<string>,
): string | undefined {
  const name = placeholderNameOf(place.text)
  if (place.isName)
    return 'expected a placeholder only for a value, never in a name.'
  if (name === undefined)
    return 'expected each {{name}} alone: as a whole segment of the path, a whole query value or a whole text of the JSON body.'
  if (!declared.has(name))
    return `expected ${name} among the names of carries.values.`
  return isSecretPlace(place)
    ? `expected {{${name}}} in no place named like a secret: ${TOKEN_ADVICE}`
    : undefined
}

/** Lists the issues of the names: each stands once in the list, and somewhere in the request. */
function nameIssues(
  names: readonly string[],
  places: readonly RequestPlace[],
): CarriedValueIssue[] {
  const used = new Set(places.map(({ text }) => placeholderNameOf(text)))
  return names.flatMap((name, index) => {
    const path = ['carries', 'values', index, 'name']
    if (names.indexOf(name) !== index)
      return [{ path, message: 'expected every name once.' }]
    return used.has(name)
      ? []
      : [
          {
            path,
            message: `expected {{${name}}} in the path or in the JSON body of this request.`,
          },
        ]
  })
}

/** Lists the issues of placeholders where none is read: in a header, or in a body that is no JSON. */
function unreadPlaceIssues(request: PlacedRequest): CarriedValueIssue[] {
  const headers = Object.entries(request.headers ?? {})
    .filter(([, value]) => value.includes(PLACEHOLDER_START))
    .map(([name]) => ({
      path: ['headers', name],
      message: 'expected no placeholder in a header.',
    }))
  const isUnread =
    request.body?.includes(PLACEHOLDER_START) === true && !hasJsonBody(request)
  return [
    ...headers,
    ...(isUnread
      ? [
          {
            path: ['body'],
            message:
              'expected valid JSON with a JSON content type: a value of an earlier answer goes into the path or into a JSON body.',
          },
        ]
      : []),
  ]
}

/** Says whether a record of the body names its `value` as a secret beside it, as `{ "name": "api_token", "value": "{{id}}" }` does, and a placeholder stands there. Read for a declaration, and by {@link fillsSecretPlace} once answers wrote its names. */
export function holdsSecretRecord(request: PlacedRequest): boolean {
  // Written without escapes, so each placeholder can be counted.
  const { body = '' } = mapRequestPlaces(request, ({ part, text, isName }) =>
    part === 'body' && !isName && placeholderNameOf(text) !== undefined
      ? JSON.stringify(text)
      : undefined,
  )
  const count = (text: string): number => text.split(PLACEHOLDER_START).length
  return count(maskSecretRecordValues(body, REDACTION_MASK)) < count(body)
}

/** Lists what is too long once the saved declaration hides its secrets: cut there, a placeholder would be lost and the replay could not be read. */
function savedLengthIssues(request: PlacedRequest): CarriedValueIssue[] {
  const path = maskSecretQueryValues(request.path)
  const body = hasJsonBody(request)
    ? maskNodeServerRequestBody(request.body ?? '', 'application/json')
    : ''
  return [
    ...(path.length > NODE_SERVER_REQUEST_PATH_LIMIT_CHARS
      ? [
          {
            path: ['path'],
            message: `expected at most ${NODE_SERVER_REQUEST_PATH_LIMIT_CHARS} characters with its secret query values masked.`,
          },
        ]
      : []),
    ...(Buffer.byteLength(body) > NODE_SERVER_REQUEST_BODY_LIMIT_BYTES
      ? [
          {
            path: ['body'],
            message: `expected at most ${NODE_SERVER_REQUEST_BODY_LIMIT_BYTES} bytes with its secret values masked.`,
          },
        ]
      : []),
  ]
}

/**
 * Lists what a declared request breaks of the rules for values of earlier answers: each `{{name}}` stands alone in a place of its own, is declared once and used, and no place is one for a secret.
 *
 * Why it exists: such a request goes out with a value nobody has seen yet, so everything that can be judged is judged before the first request of the run. Called by the refinement of {@link nodeServerRequestSchema}.
 * @param request - The parsed request.
 * @returns The issues; none for a request without `carries.values`, whose braces are plain text.
 * @example describeCarriedValueIssues({ path: '/items/a{{id}}', carries: { values: [{ name: 'id' }] } })[0]?.path // => ['carries', 'values', 0, 'name']
 */
export function describeCarriedValueIssues(
  request: PlacedRequest & {
    carries?: { values?: readonly { name: string }[] | undefined } | undefined
  },
): CarriedValueIssue[] {
  const names = request.carries?.values?.map(({ name }) => name)
  if (!names) return []
  const declared = new Set(names)
  const places = placeholdersOf(request)
  const placeIssues = places.flatMap((place) => {
    const message = placeProblem(place, declared)
    const path = [place.part === 'body' ? 'body' : 'path']
    return message === undefined ? [] : [{ path, message }]
  })
  return [
    ...nameIssues(names, places),
    ...unreadPlaceIssues(request),
    ...placeIssues,
    ...savedLengthIssues(request),
    ...[
      {
        isBroken: places.length > NODE_SERVER_CARRIED_VALUE_PLACE_LIMIT,
        path: ['carries', 'values'],
        message: `expected at most ${NODE_SERVER_CARRIED_VALUE_PLACE_LIMIT} places for them in one request: the learner confirms every one.`,
      },
      {
        isBroken: hasDotSegment(request.path),
        path: ['path'],
        message:
          'expected no "." segment in a path that takes a value of an earlier answer.',
      },
      {
        isBroken: holdsSecretRecord(request),
        path: ['body'],
        message: `expected no placeholder as the value of a record named like a secret: ${TOKEN_ADVICE}`,
      },
    ].flatMap(({ isBroken, path, message }) =>
      isBroken ? [{ path, message }] : [],
    ),
  ]
}
