// Shared by the two preloads that follow a request through a Node server (`nodeRequestContext.ts` and `servedRequest.ts`).
// It imports only Node's built-in modules: it runs inside the learner's server process, before the server's own code, where no extension module exists.
import type { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import type { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'

/** What Node publishes on `http.server.request.start` for each request a `node:http` server receives, right before the server's `request` event. */
export type RequestStartMessage = {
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
 * Calls a listener for each request of the process's `node:http` servers, synchronously before the server's `request` event.
 * A throwing subscriber would end the learner's server (Node rethrows it as an uncaught exception), so a failure leaves that request without a context and nothing else.
 * Called once by each preload.
 * @param onStart - What to do with the request and its response.
 * @example onRequestStart(({ request }) => store.enterWith(request.method))
 */
export function onRequestStart(
  onStart: (message: RequestStartMessage) => void,
): void {
  subscribe('http.server.request.start', (message) => {
    try {
      if (isRequestStart(message)) onStart(message)
    } catch {
      // That request goes on as if Codebook were not there.
    }
  })
}

/**
 * Emits every later event of a request's emitter inside that request's context.
 * Why it exists: `enterWith` reaches the server's `request` handler and the work it schedules, but Node 24's AsyncLocalStorage (AsyncContextFrame) runs the request's own later events, such as a body's `data` and `end`, in the connection's context; a handler that reads its body with listeners would otherwise lose the context (measured on Node 24.22.1, Issue 388). Only Codebook's store is set for the listeners; the app's own stores stay as Node gives them.
 * Called by the preloads for the request and the response of a request they follow.
 * @param emitter - The request or the response.
 * @param store - The preload's store.
 * @param value - What the store holds for the request.
 * @example emitInStore(request, holder.store, 'run-1/declared') // a later request.emit('end') runs its listeners in 'run-1/declared'
 */
export function emitInStore<Value>(
  emitter: EventEmitter,
  store: AsyncLocalStorage<Value>,
  value: Value,
): void {
  const emit = emitter.emit
  // Not enumerable, so the request's own keys and its serialization stay as the app sees them without Codebook.
  Object.defineProperty(emitter, 'emit', {
    configurable: true,
    enumerable: false,
    writable: true,
    value: function emitInContext(this: unknown, ...args: unknown[]): unknown {
      return store.run(value, () => Reflect.apply(emit, this, args))
    },
  })
}

/**
 * Reads one header of a request from its raw header lines, so a preload never builds `request.headers`.
 * Why it exists: Node 24 builds `request.headers` from `rawHeaders` on its first read and keeps it; a read here would keep what a later `http.server.request.start` subscriber of the server's own changes in `rawHeaders` out of `request.headers`, on every request (measured on Node 24.22.1).
 * @param rawHeaders - The request's header names and values in turn, each name as the client wrote it.
 * @param name - The header's name in small letters.
 * @returns The value of the one header of that name in any case; `undefined` when there is none or more than one.
 * @example rawHeaderOf(['Host', '127.0.0.1', 'Origin', 'http://localhost:3000'], 'origin') // => 'http://localhost:3000'
 */
export function rawHeaderOf(
  rawHeaders: IncomingMessage['rawHeaders'],
  name: string,
): string | undefined {
  // Each value sits at an odd position, right after its header's name.
  const values = rawHeaders.filter(
    (_entry, index) =>
      index % 2 === 1 && rawHeaders[index - 1]?.toLowerCase() === name,
  )
  return values.length === 1 ? values[0] : undefined
}
