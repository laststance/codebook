import { z } from 'zod'

import {
  NODE_SERVER_REQUEST_HEADER_LIMIT,
  SERVER_REQUESTS_API,
} from './constants'
import { carriesSchema } from './nodeServerCarrySchemas'
import { describeCarriedValueIssues } from './utils/describeCarriedValueIssues'
import { describeNodeServerRequestBodyIssues } from './utils/describeNodeServerRequestBodyIssues'
import { effectiveContentTypeOf } from './utils/effectiveContentTypeOf'
import { nodeServerRequestPathProblem } from './utils/nodeServerRequestPathProblem'
import { requestHeaderProblem } from './utils/requestHeaderProblem'
import { tokenHeaderOf } from './utils/tokenHeaderOf'

// What one declared request of a node-server run may say, kept apart from the run's own configuration (`nodeServerConfigSchemas.ts`), which takes one or more of them.

/** A path on the server, refused with the same words for a declared request and for `signIn`. */
export const serverPathSchema = z.string().superRefine((path, context) => {
  const problem = nodeServerRequestPathProblem(path)
  if (problem)
    context.addIssue({
      code: 'custom',
      message: `expected a path on the server starting with "/", ${problem}.`,
    })
})

const CONTENT_TYPES = [
  'application/json',
  'text/plain',
  'application/x-www-form-urlencoded',
] as const

/**
 * Adds an issue for each declared header that is refused, for a header named twice in another case, and for a content type declared both ways.
 * Called by the refinement of {@link nodeServerRequestSchema}.
 * @param request - The parsed request.
 * @param context - The refinement context that receives the issues at `headers` and `headers.<name>`.
 * @example addHeaderIssues({ headers: { Cookie: 'a=b' } }, context) // adds an issue at ['headers', 'Cookie']
 */
function addHeaderIssues(
  request: { contentType?: string; headers?: Record<string, string> },
  context: z.RefinementCtx,
): void {
  if (request.headers === undefined) return
  const entries = Object.entries(request.headers)
  if (entries.length < 1 || entries.length > NODE_SERVER_REQUEST_HEADER_LIMIT)
    context.addIssue({
      code: 'custom',
      path: ['headers'],
      message: `expected 1 to ${NODE_SERVER_REQUEST_HEADER_LIMIT} headers.`,
    })
  const seen = new Set<string>()
  for (const [name, value] of entries) {
    const lowerName = name.toLowerCase()
    const problem = seen.has(lowerName)
      ? 'expected every header once; the case of a name makes no difference.'
      : requestHeaderProblem(name, value)
    seen.add(lowerName)
    if (problem)
      context.addIssue({
        code: 'custom',
        path: ['headers', name],
        message: problem,
      })
  }
  if (request.contentType !== undefined && seen.has('content-type'))
    context.addIssue({
      code: 'custom',
      path: ['contentType'],
      message: 'expected the content type once: contentType or the header.',
    })
}

/**
 * Adds an issue for a carried token whose header the request also declares.
 * Called by the refinement of {@link nodeServerRequestSchema}.
 * @param request - The parsed request.
 * @param context - The refinement context that receives the issue at `carries.token.header`.
 * @example addCarriedHeaderIssue({ headers: { 'x-tenant': 'b' }, carries: { token: { request: 1, field: 'token', header: 'x-tenant' } } }, context) // adds an issue
 */
function addCarriedHeaderIssue(
  request: {
    headers?: Record<string, string>
    carries?: { token?: { header?: string; scheme?: string } }
  },
  context: z.RefinementCtx,
): void {
  const { token } = request.carries ?? {}
  if (!token) return
  const { header } = tokenHeaderOf(token)
  if (
    Object.keys(request.headers ?? {}).some(
      (name) => name.toLowerCase() === header,
    )
  )
    context.addIssue({
      code: 'custom',
      path: ['carries', 'token', 'header'],
      message: `expected ${header} once: in headers or for the carried token.`,
    })
}

/**
 * One request a node-server run sends: its method, its path, its plain headers and, for POST, PUT or PATCH, its body.
 * Parsed as `request` and as each of `additionalRequests` of {@link nodeServerConfigSchema}, and by {@link fillCarriedValues} for a request whose values of earlier answers stand in it.
 * @example nodeServerRequestSchema.parse({ method: 'GET', path: '/', headers: { 'accept-language': 'xx' } }) // => same object
 */
export const nodeServerRequestSchema = z
  .strictObject({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], {
      error: 'expected GET, POST, PUT, PATCH or DELETE.',
    }),
    path: serverPathSchema,
    headers: z
      .record(z.string(), z.string('expected text.'))
      .optional()
      .describe(
        `Optional (API ${SERVER_REQUESTS_API}): 1 to ${NODE_SERVER_REQUEST_HEADER_LIMIT} plain headers the question turns on, such as { "accept-language": "xx, yy" }, "if-none-match" or "origin". Never a credential (authorization, cookie, a token): it is refused.`,
      ),
    contentType: z
      .enum(CONTENT_TYPES, {
        error: `expected ${CONTENT_TYPES.join(', ')}.`,
      })
      .optional(),
    body: z.string().optional(),
    carries: carriesSchema.optional(),
  })
  .superRefine((request, context) => {
    addHeaderIssues(request, context)
    addCarriedHeaderIssue(request, context)
    for (const { field, message } of describeNodeServerRequestBodyIssues(
      request,
      effectiveContentTypeOf(request),
      CONTENT_TYPES,
    ))
      context.addIssue({ code: 'custom', path: [field], message })
    for (const { path, message } of describeCarriedValueIssues(request))
      context.addIssue({ code: 'custom', path, message })
  })

/** One declared request of a node-server run. */
export type NodeServerRequestDeclaration = z.infer<
  typeof nodeServerRequestSchema
>
