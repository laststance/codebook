import { StudyError } from '../errors'
import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'

import {
  bracedTextIn,
  placeholderNameOf,
  placeholdersOf,
} from './requestPlaces'

/** A `{{name}}` that nothing fills in: the field of the request it stands in, and what was expected there. */
type UndeclaredPlaceholder = { field: string; expected: string }

/** Says where the value of a name would have to be declared; a place of an answer between the braces (`item.id`) is no name. @example declarationOf('itemId') // => 'expected itemId among the names of carries.values, which says where an earlier answer holds it' */
function declarationOf(name: string): string {
  return placeholderNameOf(`{{${name}}}`) === undefined
    ? `expected a name of carries.values between the braces, such as {{itemId}}; ${name} belongs in its field`
    : `expected ${name} among the names of carries.values, which says where an earlier answer holds it`
}

/** Finds double braces anywhere in the path or its query, whatever they hold: no route has braces of its own. Called by {@link undeclaredPlaceholderOf}. */
function inPath({
  path,
}: NodeServerRequestDeclaration): UndeclaredPlaceholder | undefined {
  const [place] = placeholdersOf({ path }).filter(
    ({ text }) => bracedTextIn(text) !== undefined,
  )
  if (!place) return undefined
  const name = bracedTextIn(place.text) ?? ''
  // A place of an answer between the braces has its own sentence, which says what goes there.
  const alone =
    placeholderNameOf(`{{${name}}}`) !== undefined &&
    place.text !== `{{${name}}}`
      ? `, and {{${name}}} alone, as a whole segment of the path or a whole query value`
      : ''
  return { field: 'path', expected: `${declarationOf(name)}${alone}` }
}

/** Finds a text of the JSON body that is a `{{name}}` and nothing else; inside a longer text, or as a property's name, the braces may be the application's own. Called by {@link undeclaredPlaceholderOf}. */
function inBody(
  request: NodeServerRequestDeclaration,
): UndeclaredPlaceholder | undefined {
  const name = placeholdersOf(request)
    .filter(({ part, isName }) => part === 'body' && !isName)
    .map(({ text }) => placeholderNameOf(text))
    .find((found) => found !== undefined)
  return name === undefined
    ? undefined
    : {
        field: 'body',
        expected: `${declarationOf(name)}: a text of the JSON body that is {{${name}}} and nothing else stands for a value`,
      }
}

/** Finds a header whose whole value is a `{{name}}`. Called by {@link undeclaredPlaceholderOf}. */
function inHeaders({
  headers = {},
}: NodeServerRequestDeclaration): UndeclaredPlaceholder | undefined {
  const header = Object.entries(headers).find(
    ([, value]) => placeholderNameOf(value) !== undefined,
  )
  return (
    header && {
      field: `headers.${header[0]}`,
      expected: 'expected no placeholder in a header',
    }
  )
}

/** Finds the first placeholder of a request that declares no value. Called by {@link assertPlaceholdersDeclared} for each request. */
function undeclaredPlaceholderOf(
  request: NodeServerRequestDeclaration,
): UndeclaredPlaceholder | undefined {
  return request.carries?.values
    ? undefined
    : (inPath(request) ?? inBody(request) ?? inHeaders(request))
}

/**
 * Refuses the start of a node-server run whose request holds a `{{name}}` that nothing fills in: anywhere in its path or query, as a whole text of its JSON body, or as a whole header.
 *
 * Why it exists: such a request would go out with its braces, after the learner confirmed it and an earlier request changed data. The schema does not refuse it, because it also reads the declarations of saved replays, and a run of an earlier Codebook sent its braces as they were. Braces inside a longer text of a body or a header stay: a template language writes them so. Called by {@link StudyService.start} once the declaration was parsed; a request that does declare values is judged by the schema ({@link describeCarriedValueIssues}).
 * @param configuration - The parsed declaration.
 * @throws `INVALID_CONFIGURATION` that names the request, its field and what to change.
 * @example assertPlaceholdersDeclared({ …, additionalRequests: [{ method: 'GET', path: '/items/{{id}}' }] }) // throws 'configuration.additionalRequests[0].path: …'
 */
export function assertPlaceholdersDeclared({
  request,
  additionalRequests = [],
}: Pick<NodeServerConfiguration, 'request' | 'additionalRequests'>): void {
  for (const [index, declared] of [request, ...additionalRequests].entries()) {
    const undeclared = undeclaredPlaceholderOf(declared)
    if (undeclared === undefined) continue
    const place =
      index === 0 ? 'request' : `additionalRequests[${String(index - 1)}]`
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `configuration.${place}.${undeclared.field}: ${undeclared.expected}${index === 0 ? '; the first request has no answer before it' : ''}. See codebook://help/node-server.`,
    )
  }
}
