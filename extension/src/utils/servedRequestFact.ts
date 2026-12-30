import { z } from 'zod'

import {
  pageRequestsSentenceSchema,
  requestMethodSchema,
  requestPathSchema,
} from '../configuredStudySchemas'
import { EXTENSION_CLICK_LIMIT } from '../constants'

import { extensionRequestSenderSchema } from './extensionRequestsFact'

/** Why a pause of the server names no request of the extension. */
const UNSERVED_REASONS = [
  /** The extension sent the same method and address several times, and more than one of them, or none, was without an answer. */
  'several',
  /** The server answers a request that the extension was not seen to send. */
  'not-seen',
  /** A part of the extension did not say in time what it had sent, or the server did not say which request it answers. */
  'not-observed',
  /** The server names a request that it had answered before, while another one waits: work that kept its first request, as a callback of a kept database connection does. */
  'answered-already',
  /** The browser asks whether a request may be sent; the request itself has not come. */
  'browser-asks-first',
  /** The server's code runs for no request: its start, a timer, or work that lost its request. */
  'outside-a-request',
] as const

/**
 * The request of the extension that the server was answering as it paused, or why none is named, with the sentence that the chat relays and a replay shows.
 *
 * Why it exists: a pause in a server's route proves nothing about who asked. The server itself says which request its code works for ({@link servedRequestAnswerOf}), and the extension's own requests say who sent it. Built by {@link ExtensionRequestLog.servedBy}; saved in a format 6 history.
 * @example
 * servedRequestFactSchema.parse({ state: 'named', sentBy: 'service-worker', operation: 1, method: 'POST', path: '/links', sentence: 'The server is answering POST /links, which the service worker sent.' })
 */
export const servedRequestFactSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('named'),
    sentBy: extensionRequestSenderSchema,
    /** The operation in which it was sent; 0 is the opening. */
    operation: z.number().int().min(0).max(EXTENSION_CLICK_LIMIT),
    method: requestMethodSchema,
    path: requestPathSchema,
    /** Its answer had been sent before the pause: the code goes on with something behind it. */
    isAnswered: z.literal(true).optional(),
    sentence: pageRequestsSentenceSchema,
  }),
  z.strictObject({
    state: z.literal('cannot-tell'),
    reason: z.enum(UNSERVED_REASONS),
    /** What the server is answering, when it answers a request. */
    method: requestMethodSchema.optional(),
    path: requestPathSchema.optional(),
    sentence: pageRequestsSentenceSchema,
  }),
])

export type ServedRequestFact = z.infer<typeof servedRequestFactSchema>
export type UnservedReason = (typeof UNSERVED_REASONS)[number]
