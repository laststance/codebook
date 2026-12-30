// Imported by Node before a node-server run's entry: `node --inspect-brk=127.0.0.1:0 --require <Codebook's baseline switch> --import <this file> [--import <the repository's tsx>] <entry>` (`launchCommandOf`, from `resolveNodeServerRunLaunch`).
// It imports only Node's built-in modules and the shared parts beside it: Node loads it into the learner's server process before the server's own code, where no extension module exists.
import {
  CODEBOOK_REQUEST_HEADER,
  installRequestContextHolder,
  noteRequestValue,
  requestValueOf,
  type RequestContextHolder,
} from './requestContextHolder'
import {
  emitInStore,
  onRequestStart,
  rawHeaderOf,
  type RequestStartMessage,
} from './requestStart'

/**
 * Enters the context of one request a `node:http` server received, for the handling it is about to start.
 * Why it exists: the request's `x-codebook-request` value then follows all work the handler starts (promises, timers and I/O callbacks), so a declared stop tells the declared request's own work from work the sign-in or the server itself started (Issue 388, O1).
 * Called by the request-start subscription, synchronously before the server's `request` event.
 * @param holder - The process's holder.
 * @param message - The channel's message: the request and its response.
 * @example enterRequest(holder, { request, response }) // the handler of a request with x-codebook-request: run-1/declared runs in 'run-1/declared'
 */
function enterRequest(
  holder: RequestContextHolder,
  { request, response }: RequestStartMessage,
): void {
  // A repeated header is none of Codebook's: `request.headers` would join it into one value.
  const value = requestValueOf(
    rawHeaderOf(request.rawHeaders, CODEBOOK_REQUEST_HEADER),
  )
  // A request no Codebook run sent clears a value an earlier request of the same connection left, and only then.
  if (value !== undefined || holder.store.getStore() !== undefined)
    holder.store.enterWith(value)
  if (value === undefined) return
  noteRequestValue(holder, value)
  emitInStore(request, holder.store, value)
  emitInStore(response, holder.store, value)
}

/**
 * Keeps the request context of the server process: installs the holder and subscribes to Node's request-start channel.
 * Runs once, when Node imports this file before the server's entry; a process that already holds the name changes nothing. A request whose start fails here is judged by the request window, as before the context existed.
 */
function keepRequestContext(): void {
  const holder = installRequestContextHolder()
  if (holder) onRequestStart((message) => enterRequest(holder, message))
}

keepRequestContext()
