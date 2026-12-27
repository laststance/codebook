import { z } from 'zod'

import {
  ASK_LEARNER_SECRET,
  CONFIGURED_OBSERVATION_LIMIT,
  DEV_SERVER_ENV_LIMIT,
  NODE_SERVER_REQUEST_LIMIT,
  NODE_SERVER_SIGN_IN_FIELD_LIMIT_CHARS,
  NODE_SERVER_SIGN_IN_FIELDS_MAX,
  NODE_SERVER_SIGN_IN_SECRET_FIELD_LIMIT_CHARS,
  RECORDING_STOPS_AND_VALUES_API,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  SERVER_REQUESTS_API,
} from './constants'
import { environmentSchema } from './devServerDeclarationSchema'
import {
  addNodeOptionsLoaderIssue,
  nodeEntrySchema,
  nodePackageRootSchema,
  nodeServerLoaderSchema,
  nodeServerPortSchema,
  withDefaultNodeLoader,
} from './nodeLaunchSchemas'
import { nodeOptionsSchema } from './nodeOptionsSchema'
import { answerTokenShape } from './nodeServerCarrySchemas'
import {
  nodeServerRequestSchema,
  serverPathSchema,
  type NodeServerRequestDeclaration,
} from './nodeServerRequestSchemas'
import { nodeTestStopSchema } from './nodeTestConfigSchemas'
import {
  nodeTestStopInspectionsSchema,
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
  stopHoldSchema,
} from './repositoryConfigSchemas'
import { addEnvironmentIssues } from './utils/addEnvironmentIssues'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'
import { devServerEnvProblem } from './utils/devServerEnvProblem'
import { isSecretName } from './utils/isSecretName'
import { redactSecretText } from './utils/redactSecretText'
import { tokenHeaderOf } from './utils/tokenHeaderOf'

/** The extra stops of a Node profile run, capped at the configured observation limit; shared with the node-script configuration. */
export const nodeAdditionalStopsSchema = z
  .array(nodeTestStopSchema)
  .max(
    CONFIGURED_OBSERVATION_LIMIT - 1,
    `expected at most ${CONFIGURED_OBSERVATION_LIMIT - 1} additional stops.`,
  )
  .optional()

/**
 * Adds the issues every Node profile declaration shares: Node options with the bun loader, a stop without a required value inspection, and a declaration over the byte limit.
 *
 * Called as the `superRefine` of {@link nodeServerConfigSchema} and the node-script configuration schema, so both profiles keep one rule set.
 *
 * @param configuration - The parsed declaration (entry, loader, stops and inspections).
 * @param context - The refinement context that receives the issues.
 */
function addNodeRunConfigurationIssues(
  configuration: Parameters<typeof addStopInspectionIssues>[0] &
    Parameters<typeof addNodeOptionsLoaderIssue>[0] & {
      additionalRequests?: unknown
    },
  context: z.RefinementCtx,
): void {
  addNodeOptionsLoaderIssue(configuration, context)
  // Every requested stop needs a concrete value; type-only output cannot prove the process's runtime state.
  addStopInspectionIssues(configuration, context)
  if (
    Buffer.byteLength(JSON.stringify(configuration)) >
    REPOSITORY_CONFIG_LIMIT_BYTES
  )
    context.addIssue({
      code: 'custom',
      message: `expected a configuration of at most ${REPOSITORY_CONFIG_LIMIT_BYTES} bytes${configuration.additionalRequests === undefined ? '' : ': shorten the bodies and headers of its requests, or send some of them in another run'}.`,
    })
}

// The launch fields moved to nodeLaunchSchemas (shared with the `apiServer` declaration); the node-script configuration still imports them from here.
export { nodeEntrySchema, nodePackageRootSchema, withDefaultNodeLoader }

const SIGN_IN_FIELD_TEXT = `expected a non-empty string of at most ${NODE_SERVER_SIGN_IN_FIELD_LIMIT_CHARS} characters.`

/**
 * The one sign-in request a node-server run sends before its declared request: POST JSON of `fields` plus the learner's typed secret under `secretField`.
 * Why: an authenticated route answers 401 before its handler runs; the learner types the password into the editor's masked box, so it is never in the configuration or the chat. Each refusal names its field path and never quotes the refused value.
 * Parsed as the optional `signIn` of {@link nodeServerConfigSchema}.
 * @example
 * signInSchema.parse({ path: '/api/auth/sign-in/email', fields: { email: 'learner@example.test' }, secretField: 'password', secret: 'ask-learner' })
 */
const signInSchema = z
  .strictObject({
    path: serverPathSchema.describe(
      'The sign-in route, from the server root (for example "/api/auth/sign-in/email"); always sent as POST with content-type application/json.',
    ),
    fields: z
      .record(
        z
          .string(SIGN_IN_FIELD_TEXT)
          .min(1, SIGN_IN_FIELD_TEXT)
          .max(NODE_SERVER_SIGN_IN_FIELD_LIMIT_CHARS, SIGN_IN_FIELD_TEXT),
        z
          .string(SIGN_IN_FIELD_TEXT)
          .min(1, SIGN_IN_FIELD_TEXT)
          .max(NODE_SERVER_SIGN_IN_FIELD_LIMIT_CHARS, SIGN_IN_FIELD_TEXT),
      )
      .describe(
        "The account's non-secret fields, such as its email; ask the learner which account to use. Never a password: name that field in secretField.",
      ),
    secretField: z
      .string()
      .min(1, 'expected the body key the password is sent under.')
      .max(
        NODE_SERVER_SIGN_IN_SECRET_FIELD_LIMIT_CHARS,
        `expected a key of at most ${NODE_SERVER_SIGN_IN_SECRET_FIELD_LIMIT_CHARS} characters.`,
      )
      .describe(
        'The body key the learner\'s typed secret is sent under (for example "password").',
      ),
    secret: z
      .literal(ASK_LEARNER_SECRET, {
        error: `expected "${ASK_LEARNER_SECRET}": the learner types the secret into the editor's box.`,
      })
      .describe(
        'The literal "ask-learner": Codebook asks the learner for the secret in the editor\'s masked box.',
      ),
    token: z
      .strictObject(answerTokenShape)
      .optional()
      .describe(
        `Optional (API ${SERVER_REQUESTS_API}): only when the sign-in answers a token in its JSON body instead of a session cookie. Codebook sends it with every declared request, masks it and never saves it. No declared header may have the same name.`,
      ),
  })
  .superRefine((signIn, context) => {
    const keys = Object.keys(signIn.fields)
    // One to eight fields: the account needs an identifier, and the bound keeps the body small.
    if (keys.length < 1 || keys.length > NODE_SERVER_SIGN_IN_FIELDS_MAX)
      context.addIssue({
        code: 'custom',
        path: ['fields'],
        message: `expected 1 to ${NODE_SERVER_SIGN_IN_FIELDS_MAX} non-secret fields.`,
      })
    for (const key of keys) {
      // The secret goes under secretField only, so the same key in fields would be sent twice.
      if (key === signIn.secretField)
        context.addIssue({
          code: 'custom',
          path: ['fields', key],
          message: 'expected no field named like secretField.',
        })
      // A secret-named key would put a password in the configuration and the chat.
      else if (isSecretName(key))
        context.addIssue({
          code: 'custom',
          path: ['fields', key],
          message:
            'expected a non-secret field: name a password or token field in secretField, so the learner types it.',
        })
      // A credential-shaped value is refused without quoting it.
      else if (redactSecretText(signIn.fields[key]!) !== signIn.fields[key])
        context.addIssue({
          code: 'custom',
          path: ['fields', key],
          message:
            'expected a non-secret value: this one has the shape of a credential.',
        })
    }
  })

/** The requests of a declaration, as its rules read them. */
type DeclaredRequests<Request> = {
  request: Request
  additionalRequests?: readonly Request[]
}

/** Lists the declared requests in the order they are sent, each with its place in the declaration. Called by the rules that hold for every one. @example placedRequestsOf({ request })[0]?.path // => ['request'] */
function placedRequestsOf<Request>({
  request,
  additionalRequests = [],
}: DeclaredRequests<Request>): {
  path: (string | number)[]
  request: Request
}[] {
  return [
    { path: ['request'], request },
    ...additionalRequests.map((additional, index) => ({
      path: ['additionalRequests', index],
      request: additional,
    })),
  ]
}

/**
 * Refuses a declared request that is itself the sign-in (its path, without the query, equals `signIn.path`): it would sign in a second time.
 * Called by the superRefine of {@link nodeServerConfigSchema}.
 * @param configuration - The parsed declaration, before defaults.
 * @param context - Zod's refinement context.
 * @example addSignInRequestIssues({ request: { method: 'POST', path: '/login' }, signIn: { path: '/login', … } }, context) // adds an issue at request.path
 */
function addSignInRequestIssues(
  configuration: DeclaredRequests<{ path: string }> & {
    signIn?: { path: string }
  },
  context: z.RefinementCtx,
): void {
  if (!configuration.signIn) return
  const signInPath = configuration.signIn.path.split('?')[0]
  for (const { path, request } of placedRequestsOf(configuration))
    if (request.path.split('?')[0] === signInPath)
      context.addIssue({
        code: 'custom',
        path: [...path, 'path'],
        message:
          'expected a request other than the signIn route: Codebook sends the sign-in first, then this request.',
      })
}

/**
 * Refuses a declared header that carries the sign-in's token: the declared text would go out in its place, and the replay would say that the token went along.
 * Called by the superRefine of {@link nodeServerConfigSchema}.
 * @param configuration - The parsed declaration.
 * @param context - The refinement context that receives the issues at `request.headers.<name>` and `additionalRequests[n].headers.<name>`.
 * @example addSignInHeaderIssues({ request: { headers: { 'x-key': 'a' } }, signIn: { token: { field: 'token', header: 'x-key' } } }, context) // adds an issue at ['request', 'headers', 'x-key']
 */
function addSignInHeaderIssues(
  configuration: CarryingDeclaration,
  context: z.RefinementCtx,
): void {
  const signInHeader = signInTokenHeaderOf(configuration)
  if (signInHeader === undefined) return
  for (const { path, request } of placedRequestsOf(configuration))
    for (const name of Object.keys(request.headers ?? {}))
      if (name.toLowerCase() === signInHeader)
        context.addIssue({
          code: 'custom',
          path: [...path, 'headers', name],
          message: `expected another header than ${signInHeader}, which carries the token of the sign-in.`,
        })
}

/** Which request of the run a stop belongs to, on the stop itself; only beside `additionalRequests`. */
const afterRequestSchema = z
  .number()
  .int()
  .min(1)
  .max(NODE_SERVER_REQUEST_LIMIT)
  .optional()
  .describe(
    `Optional (API ${SERVER_REQUESTS_API}), only beside additionalRequests: the number of the request this stop belongs to, from 1 (request) on. Work of another request passes it without a pause. Without it the stop pauses for every request.`,
  )

/** Whether a stop holds the server until the chat has explained it, or Codebook lets it go on once the stop is recorded; the field of the same name on a stop of a page's run. */
const holdSchema = stopHoldSchema
  .optional()
  .describe(
    `Optional (API ${RECORDING_STOPS_AND_VALUES_API}): "record" records the stop's values, stack and line and lets the server go on at once, without a pause to explain. For a line inside work that the application itself limits in time (setTimeout, AbortSignal.timeout, statement_timeout, a transaction); read nodeServer.recordedStops once the request is answered. Without it, or with "explain", the stop holds until codebook_continue.`,
  )

/** The extra stops of a node-server run: a node run's ({@link nodeAdditionalStopsSchema}), each with its optional request and whether it goes on by itself. */
const serverAdditionalStopsSchema = z
  .array(
    nodeTestStopSchema.extend({
      afterRequest: afterRequestSchema,
      hold: holdSchema,
    }),
  )
  .max(
    CONFIGURED_OBSERVATION_LIMIT - 1,
    `expected at most ${CONFIGURED_OBSERVATION_LIMIT - 1} additional stops.`,
  )
  .optional()

/**
 * Says why one variable of a node-server run's `env` is refused: the rules of a dev server's ({@link devServerEnvProblem}), and a `PORT` that contradicts the declared port.
 * Called for each variable by the refinement of {@link nodeServerConfigSchema}.
 * @param port - The declared port, which Codebook checks and sends to.
 * @returns A function from the variable to its refusal sentence, or `undefined`.
 * @example serverEnvProblem(4100)('PORT', '4200') // => 'expected 4100, the declared port: Codebook sends its requests there.'
 */
function serverEnvProblem(
  port: number,
): (name: string, value: string) => string | undefined {
  return (name, value) =>
    name === 'PORT' && value !== String(port)
      ? `expected ${port}, the declared port: Codebook sends its requests there.`
      : devServerEnvProblem(name, value, 'keeps')
}

/** The stops of a declaration, with the request each may name. */
type StopRequests = {
  additionalRequests?: readonly unknown[]
  source: { afterRequest?: number }
  additionalStops?: readonly { afterRequest?: number }[]
}

/** What the rules of carried values read of a declaration. */
type CarryingDeclaration = {
  request: NodeServerRequestDeclaration
  additionalRequests?: readonly NodeServerRequestDeclaration[]
  signIn?: { token?: { header?: string | undefined } | undefined }
}

/** The header the token of the declared sign-in goes in; `undefined` for a declaration without one. */
function signInTokenHeaderOf({
  signIn,
}: Pick<CarryingDeclaration, 'signIn'>): string | undefined {
  return signIn?.token && tokenHeaderOf(signIn.token).header
}

/**
 * Adds an issue for each carried value that no earlier answer can give: `carries` on the first request, or cookies, a token or a value of the request itself or a later one; and for a token that goes in the same header as the sign-in's.
 * Called by the refinement of {@link nodeServerConfigSchema}.
 * @param configuration - The parsed declaration.
 * @param context - The refinement context that receives the issues at `request.carries` and `additionalRequests[n].carries`.
 * @example addCarriesIssues({ request: { method: 'GET', path: '/', carries: { cookies: true } } }, context) // adds an issue at ['request', 'carries']
 */
function addCarriesIssues(
  configuration: CarryingDeclaration,
  context: z.RefinementCtx,
): void {
  const { request, additionalRequests } = configuration
  if (request.carries !== undefined)
    context.addIssue({
      code: 'custom',
      path: ['request', 'carries'],
      message:
        'expected no carries on the first request: no answer comes before it. For a session declare signIn, whose cookie or token goes with every request.',
    })
  const signInHeader = signInTokenHeaderOf(configuration)
  for (const [index, { carries }] of (additionalRequests ?? []).entries())
    if (carries) addOneCarriesIssues(carries, index, signInHeader, context)
}

/**
 * Adds the issues of what one request carries: cookies, a token or a value that no request before it answers.
 * Called by {@link addCarriesIssues} for each additional request that carries something.
 * @param carries - What it declares.
 * @param index - The request's place in `additionalRequests`.
 * @param signInHeader - The header of the sign-in's token, when it has one.
 * @param context - The refinement context that receives the issues.
 * @example addOneCarriesIssues({ cookies: 2 }, 0, undefined, context) // adds an issue at ['additionalRequests', 0, 'carries', 'cookies']
 */
function addOneCarriesIssues(
  carries: NonNullable<NodeServerRequestDeclaration['carries']>,
  index: number,
  signInHeader: string | undefined,
  context: z.RefinementCtx,
): void {
  if (typeof carries.cookies === 'number')
    addEarlierRequestIssue(carries.cookies, index, ['cookies'], context)
  if (carries.token) addTokenIssues(carries.token, index, signInHeader, context)
  for (const [place, { request }] of (carries.values ?? []).entries())
    addEarlierRequestIssue(
      request,
      index,
      ['values', place, 'request'],
      context,
    )
}

/** Adds an issue for a carried value of a request that does not come before its own. @example addEarlierRequestIssue(2, 0, ['cookies'], context) // adds an issue at ['additionalRequests', 0, 'carries', 'cookies'] */
function addEarlierRequestIssue(
  carriedFrom: number,
  index: number,
  place: readonly (string | number)[],
  context: z.RefinementCtx,
): void {
  // The first of them is request 2, so request 1 to its own index + 1 come before it.
  if (carriedFrom > index + 1)
    context.addIssue({
      code: 'custom',
      path: ['additionalRequests', index, 'carries', ...place],
      message: `expected an earlier request, from 1 to ${index + 1}.`,
    })
}

/**
 * Adds the issues of one request's token: it comes from no earlier request, or goes in the header of the sign-in's.
 * Called by {@link addCarriesIssues} for each additional request that carries one.
 * @param carried - The declared token.
 * @param index - The request's place in `additionalRequests`.
 * @param signInHeader - The header of the sign-in's token, when it has one.
 * @param context - The refinement context that receives the issues.
 * @example addTokenIssues({ request: 2 }, 0, undefined, context) // adds an issue at ['additionalRequests', 0, 'carries', 'token', 'request']
 */
function addTokenIssues(
  carried: Parameters<typeof tokenHeaderOf>[0] & { request: number },
  index: number,
  signInHeader: string | undefined,
  context: z.RefinementCtx,
): void {
  addEarlierRequestIssue(carried.request, index, ['token', 'request'], context)
  if (tokenHeaderOf(carried).header === signInHeader)
    context.addIssue({
      code: 'custom',
      path: ['additionalRequests', index, 'carries', 'token', 'header'],
      message: `expected another header than ${signInHeader}, which carries the token of the sign-in.`,
    })
}

/**
 * Adds an issue for each stop that names a request the run does not declare; the stop of a run with one request belongs to that request already.
 * Called by the refinement of {@link nodeServerConfigSchema}.
 * @param configuration - The parsed declaration.
 * @param context - The refinement context that receives the issues at `source.afterRequest` and `additionalStops[n].afterRequest`.
 * @example addAfterRequestIssues({ source: { afterRequest: 3 }, additionalRequests: [second] }, context) // adds an issue at ['source', 'afterRequest']
 */
function addAfterRequestIssues(
  configuration: StopRequests,
  context: z.RefinementCtx,
): void {
  const requestCount = 1 + (configuration.additionalRequests?.length ?? 0)
  const message =
    requestCount === 1
      ? 'expected afterRequest only beside additionalRequests.'
      : `expected a request from 1 to ${requestCount}.`
  for (const { path, afterRequest } of namedRequestsOf(configuration))
    if (requestCount === 1 || afterRequest > requestCount)
      context.addIssue({
        code: 'custom',
        path: [...path, 'afterRequest'],
        message,
      })
}

/** Lists the stops that name a request, each with its place in the declaration. Called by {@link addAfterRequestIssues}. */
function namedRequestsOf(
  configuration: StopRequests,
): { path: (string | number)[]; afterRequest: number }[] {
  const stops = [
    { path: ['source'], stop: configuration.source },
    ...(configuration.additionalStops ?? []).map((stop, index) => ({
      path: ['additionalStops', index],
      stop,
    })),
  ]
  return stops.flatMap(({ path, stop }) =>
    stop.afterRequest === undefined
      ? []
      : [{ path, afterRequest: stop.afterRequest }],
  )
}

/**
 * Bounds one node-server run before anything is spawned: the repository's own server entry (run by node, optionally through the repository's tsx, or by the learner's Bun when declared), the port the server's own code listens on, the declared HTTP requests (one, or up to eight), and the stops with their inspections.
 * No command, port assignment or free node option can be declared, and of the environment only plain variables (`env`, API 1.70): Codebook starts only `node --require <Codebook's baseline switch> [declared flags and conditions] --import <Codebook's request-context preload> [--import <the repository's tsx>] [--import <declared module>...] <entry>` ({@link nodeOptionsSchema}), or `bun --no-install --preload <Codebook's inspector bootstrap> <entry>` for `loader: "bun"`, in `packageRoot` and checks the declared port.
 * The loader defaults from the entry's extension (TypeScript → `tsx`, JavaScript → `node`); a TypeScript entry declared with `node` runs on Node's own type stripping or a declared import, and `bun` is used only when declared.
 * Parsed by the node-server start; its issues are worded by {@link describeNodeServerConfigurationIssues}.
 * @example
 * nodeServerConfigSchema.parse({ version: 1, adapter: 'node-server', book, entry: 'src/server.ts', port: 4100, request: { method: 'GET', path: '/api/healthz' }, source, inspections })
 * // => { ..., packageRoot: '.', loader: 'tsx', ... }
 */
export const nodeServerConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z.literal('node-server'),
    book: repositoryBookSelectionSchema,
    packageRoot: nodePackageRootSchema,
    entry: nodeEntrySchema.describe(
      'The server entry file, relative to packageRoot, as its package runs it (for example "src/server.ts").',
    ),
    loader: nodeServerLoaderSchema,
    nodeOptions: nodeOptionsSchema.optional(),
    env: environmentSchema
      .optional()
      .describe(
        `Optional (API ${SERVER_REQUESTS_API}): environment variables for the server, as the learner would write them before its command (LIMIT=1 node server.js): 1 to ${DEV_SERVER_ENV_LIMIT} plain names and values, for a state the question needs. No secret (this configuration is saved), and none that Codebook keeps itself (HOST, PATH, HOME) or that loads code (NODE_OPTIONS). PORT only with the declared port.`,
      ),
    port: nodeServerPortSchema,
    request: nodeServerRequestSchema,
    additionalRequests: z
      .array(nodeServerRequestSchema)
      .min(1, 'expected at least one more request, or no additionalRequests.')
      .max(
        NODE_SERVER_REQUEST_LIMIT - 1,
        `expected at most ${NODE_SERVER_REQUEST_LIMIT - 1} additional requests; send the rest in another run.`,
      )
      .optional()
      .describe(
        `Optional (API ${SERVER_REQUESTS_API}): the requests after request, at most ${NODE_SERVER_REQUEST_LIMIT - 1}, for a question that needs a second one (a full server, a repeated key, a message to an open stream). Each is sent by its own codebook_action, in this order; the next may be sent while an earlier one is still open.`,
      ),
    signIn: signInSchema
      .optional()
      .describe(
        `Optional (API 1.31; beside additionalRequests API ${SERVER_REQUESTS_API}): one sign-in request sent before the declared requests; its session cookie is kept in memory and sent with each of them.`,
      ),
    source: repositorySourceStopSchema.extend({
      afterRequest: afterRequestSchema,
      hold: holdSchema,
    }),
    inspections: nodeTestStopInspectionsSchema,
    additionalStops: serverAdditionalStopsSchema,
  })
  .superRefine((configuration, context) => {
    addNodeRunConfigurationIssues(configuration, context)
    addSignInRequestIssues(configuration, context)
    addSignInHeaderIssues(configuration, context)
    addEnvironmentIssues(
      configuration.env,
      serverEnvProblem(configuration.port),
      context,
    )
    addCarriesIssues(configuration, context)
    addAfterRequestIssues(configuration, context)
  })
  .transform(withDefaultNodeLoader)

export type NodeServerConfiguration = z.infer<typeof nodeServerConfigSchema>
