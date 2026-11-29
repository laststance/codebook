// Imported by Node before a node-server run's entry: `node --inspect-brk=127.0.0.1:0 --import <this file> [--import <the repository's tsx>] <entry>` (`launchCommandOf`, from `resolveNodeServerRunLaunch`).
// It imports only Node's built-in modules and the shared holder: Node loads it into the learner's server process before the server's own code, where no extension module exists.
import { subscribe } from 'node:diagnostics_channel'
import type { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  CODEBOOK_REQUEST_HEADER,
  installRequestContextHolder,
  noteRequestValue,
  requestValueOf,
  type RequestContextHolder,
} from './requestContextHolder'

/** What Node publishes on `http.server.request.start` for each request a `node:http` server receives, right before the server's `request` event. */
type RequestStartMessage = {
  request: IncomingMessage
  response: ServerResponse
}

/**
 * Tells whether a channel message has the request and the response Node publishes at a request's start.
 * @param message - What the channel delivered.
 * @returns `true` for an object that carries both.
 * @example isRequestStart({ request, response, socket, server }) // => true
 */
function isRequestStart(message: unknown): message is RequestStartMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    'request' in message &&
    'response' in message
  )
}

/**
 * Emits every later event of a request's emitter inside that request's context.
 * Why it exists: `enterWith` reaches the server's `request` handler and the work it schedules, but Node 24's AsyncLocalStorage (AsyncContextFrame) runs the request's own later events, such as a body's `data` and `end`, in the connection's context; a handler that reads its body with listeners would otherwise lose the context (measured on Node 24.22.1, Issue 388). Only Codebook's store is set for the listeners; the app's own stores stay as Node gives them.
 * Called by {@link enterRequest} for the request and the response of a Codebook request.
 * @param emitter - The request or the response.
 * @param holder - The process's holder.
 * @param value - The request's `x-codebook-request` value.
 * @example emitInRequestContext(request, holder, 'run-1/declared') // a later request.emit('end') runs its listeners in 'run-1/declared'
 */
function emitInRequestContext(
  emitter: EventEmitter,
  holder: RequestContextHolder,
  value: string,
): void {
  const emit = emitter.emit
  // Not enumerable, so the request's own keys and its serialization stay as the app sees them without Codebook.
  Object.defineProperty(emitter, 'emit', {
    configurable: true,
    enumerable: false,
    writable: true,
    value: function emitInContext(this: unknown, ...args: unknown[]): unknown {
      return holder.store.run(value, () => Reflect.apply(emit, this, args))
    },
  })
}

/**
 * Enters the context of one request a `node:http` server received, for the handling it is about to start.
 * Why it exists: the request's `x-codebook-request` value then follows all work the handler starts (promises, timers and I/O callbacks), so a declared stop tells the declared request's own work from work the sign-in or the server itself started (Issue 388, O1).
 * Called by the `http.server.request.start` subscription, synchronously before the server's `request` event.
 * @param holder - The process's holder.
 * @param message - The channel's message: the request and its response.
 * @example enterRequest(holder, { request, response }) // the handler of a request with x-codebook-request: run-1/declared runs in 'run-1/declared'
 */
function enterRequest(
  holder: RequestContextHolder,
  { request, response }: RequestStartMessage,
): void {
  const value = requestValueOf(request.headers[CODEBOOK_REQUEST_HEADER])
  // A request no Codebook run sent clears a value an earlier request of the same connection left, and only then.
  if (value !== undefined || holder.store.getStore() !== undefined)
    holder.store.enterWith(value)
  if (value === undefined) return
  noteRequestValue(holder, value)
  emitInRequestContext(request, holder, value)
  emitInRequestContext(response, holder, value)
}

/**
 * Keeps the request context of the server process: installs the holder and subscribes to Node's request-start channel.
 * Runs once, when Node imports this file before the server's entry; a process that already holds the name changes nothing.
 */
function keepRequestContext(): void {
  const holder = installRequestContextHolder()
  if (!holder) return
  subscribe('http.server.request.start', (message) => {
    // A throwing subscriber would end the learner's server (Node rethrows it as an uncaught exception), so a failure here leaves the request without a context.
    try {
      if (isRequestStart(message)) enterRequest(holder, message)
    } catch {
      // That request's stops are judged by the request window, as before the context existed.
    }
  })
}

keepRequestContext()
