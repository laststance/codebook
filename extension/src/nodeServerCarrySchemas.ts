import { z } from 'zod'

import {
  RECORDING_STOPS_AND_VALUES_API,
  NODE_SERVER_CARRIED_TOKEN_MIN_CHARS,
  NODE_SERVER_CARRIED_VALUE_LIMIT,
  NODE_SERVER_PLACEHOLDER_NAME_LIMIT_CHARS,
  NODE_SERVER_REQUEST_HEADER_NAME_LIMIT_CHARS,
  NODE_SERVER_REQUEST_LIMIT,
  NODE_SERVER_TOKEN_FIELD_LIMIT_CHARS,
  SERVER_REQUESTS_API,
} from './constants'
import { isSecretNamePath } from './utils/isSecretNamePath'
import { redactSecretText } from './utils/redactSecretText'
import { isConnectionHeader } from './utils/requestHeaderProblem'

// What a request of a node-server run takes from an answer before it: the declaration names where the value stands, never the value. Kept apart from the request's own fields (`nodeServerRequestSchemas.ts`), because the sign-in (`nodeServerConfigSchemas.ts`) names its token in the same words.

/** One to eight property names joined by dots. */
const TOKEN_FIELD = /^[\w$-]+(?:\.[\w$-]+){0,7}$/
const HEADER_NAME = /^[A-Za-z0-9-]+$/
/** An empty text says that the header holds the bare token. */
const SCHEME = /^(?:[A-Za-z][A-Za-z0-9-]{0,31})?$/

const FIELD_TEXT =
  'expected the name of the JSON property that holds the token, such as "token" or "data.accessToken", never the token itself.'

/** Where an answer holds a token and in which header the later requests send it, shared by `signIn.token` and `carries.token`. */
export const answerTokenShape = {
  field: z
    .string(FIELD_TEXT)
    .max(NODE_SERVER_TOKEN_FIELD_LIMIT_CHARS, FIELD_TEXT)
    // A JSON web token is three words joined by dots, as a nested property is.
    .refine(
      (field) => TOKEN_FIELD.test(field) && redactSecretText(field) === field,
      FIELD_TEXT,
    )
    .describe(
      'The JSON property of the answer that holds the token, with dots for a nested one: "token" or "data.accessToken". Its name, never its value.',
    ),
  header: z
    .string()
    .max(NODE_SERVER_REQUEST_HEADER_NAME_LIMIT_CHARS)
    .refine(
      (name) =>
        HEADER_NAME.test(name) &&
        !isConnectionHeader(name) &&
        name.toLowerCase() !== 'cookie',
      'expected the name of a header the server reads the token from, such as "authorization" or "x-csrf-token"; for cookies use carries.cookies.',
    )
    .optional()
    .describe(
      'The request header that carries the token; "authorization" when left out.',
    ),
  scheme: z
    .string()
    .regex(SCHEME, 'expected one word, such as "Bearer", or "" for none.')
    .optional()
    .describe(
      'The word before the token. Left out: "Bearer" for authorization, none for another header.',
    ),
}

/** The number of the earlier request a value comes from, from 1. */
const earlierRequestSchema = z
  .number()
  .int()
  .min(1)
  .max(NODE_SERVER_REQUEST_LIMIT - 1)

const VALUE_FIELD_TEXT =
  'expected the name of the JSON property that holds the value, such as "id" or "item.id", never the value itself.'
const VALUE_NAME_TEXT = `expected a plain name of 1 to ${NODE_SERVER_PLACEHOLDER_NAME_LIMIT_CHARS} letters, digits, "-" and "_" that begins with a letter, such as "itemId".`
const VALUE_NAME = /^[A-Za-z][\w-]*$/

/** One value of an earlier answer, with the name of the places it goes to. No name of a secret is taken: the value stands in the path, in the terminal and in the replay. */
const carriedValueSchema = z.strictObject({
  name: z
    .string(VALUE_NAME_TEXT)
    .max(NODE_SERVER_PLACEHOLDER_NAME_LIMIT_CHARS, VALUE_NAME_TEXT)
    .regex(VALUE_NAME, VALUE_NAME_TEXT)
    .refine(
      (name) => !isSecretNamePath([name]),
      'expected no name of a secret: a token goes along with carries.token, which masks it.',
    )
    .describe(
      'The name this request writes as {{name}} where the value goes: a whole segment of its path ("/items/{{itemId}}/archive"), a whole query value, or a whole text of its JSON body ({"id":"{{itemId}}"}).',
    ),
  request: earlierRequestSchema.describe(
    'The number of the earlier request whose JSON answer holds the value, from 1.',
  ),
  field: z
    .string(VALUE_FIELD_TEXT)
    .max(NODE_SERVER_TOKEN_FIELD_LIMIT_CHARS, VALUE_FIELD_TEXT)
    .refine(
      (field) => TOKEN_FIELD.test(field) && redactSecretText(field) === field,
      VALUE_FIELD_TEXT,
    )
    .refine(
      (field) => !isSecretNamePath(field.split('.')),
      'expected no property named like a secret: a token goes along with carries.token, which masks it.',
    )
    .describe(
      'The JSON property of that answer, text or a number, with dots for a nested one: "id", "item.id", "items.0.id".',
    ),
})

/**
 * What a later request takes from the answers before it: their cookies, a token one of them answered, or plain values such as an id.
 * Parsed as `carries` of {@link nodeServerRequestSchema}; {@link nodeServerConfigSchema} checks that the request it names comes before.
 * @example carriesSchema.parse({ token: { request: 1, field: 'token' } }) // => same object
 * @example carriesSchema.parse({ cookies: 1 }) // => same object
 */
export const carriesSchema = z
  .strictObject({
    cookies: z
      .union(
        [z.literal(true), earlierRequestSchema],
        'expected true, the number of an earlier request, or no cookies.',
      )
      .optional()
      .describe(
        'true: the request carries the cookies the earlier answers of the run set, as the same browser would, and waits for each earlier answer that may still set one. The number of an earlier request: the cookies of the client that request went out as, and it waits for that answer alone, for a later one that itself waits for this request (a long poll).',
      ),
    token: z
      .strictObject({
        request: earlierRequestSchema.describe(
          'The number of the earlier request whose JSON answer holds the token, from 1.',
        ),
        ...answerTokenShape,
      })
      .optional()
      .describe('A token an earlier request answered in its JSON body.'),
    values: z
      .array(carriedValueSchema)
      .min(1, 'expected at least one value, or no values.')
      .max(
        NODE_SERVER_CARRIED_VALUE_LIMIT,
        `expected at most ${NODE_SERVER_CARRIED_VALUE_LIMIT} values in one request.`,
      )
      .optional()
      .describe(
        `Optional (API ${RECORDING_STOPS_AND_VALUES_API}): plain values of earlier answers, such as the id of what an earlier request created. Each goes where this request's path or JSON body says {{name}}; it is shown and saved, so a secret is refused.`,
      ),
  })
  .refine(
    ({ cookies, token, values }) =>
      cookies !== undefined || token !== undefined || values !== undefined,
    'expected cookies, token or values; leave carries out when none is needed.',
  )
  .describe(
    `Optional (API ${SERVER_REQUESTS_API}), only on additionalRequests: a cookie, a token or plain values this request needs from an earlier answer. Codebook takes a cookie or a token from that answer, keeps it in memory and masks it from ${NODE_SERVER_CARRIED_TOKEN_MIN_CHARS} characters on in what the run shows and saves; a shorter cookie value stays readable, a shorter token is not sent. Without carries the request goes out as another client's would, and the cookies of its answer stay that client's.`,
  )

/** What one declared request takes from the answers before it. */
export type NodeServerCarries = z.infer<typeof carriesSchema>
