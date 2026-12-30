// Imported by Node before the entry of an extension's own server: `node --inspect-brk=127.0.0.1:0 --require <Codebook's baseline switch> --import <this file> [--import <the repository's tsx>] <entry>`.
// It imports only Node's built-in modules and the shared parts beside it: Node loads it into the learner's server process before the server's own code, where no extension module exists.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'

import { emitInStore, onRequestStart, rawHeaderOf } from './requestStart'

/** The one name this file adds to the server process: a global symbol, read by the evaluate on a declared stop's paused frame (`SERVED_REQUEST_EXPRESSION` in `constants.ts`, which this file cannot import). */
const HOLDER_KEY = Symbol.for('codebook.served-request')

/** How much of an address and of an origin the answer names; the hash is over the whole address. */
const NAMED_LIMIT_CHARS = 2_048

/** A request as the server received it, before a router of the application rewrites its `url`. */
type ServedRequest = {
  method: string
  /** The path and the query, as they were sent. */
  target: string
  origin: string | undefined
  /** Whether it is the browser's question before a request to another origin. */
  asksFirst: boolean
  /** Whether its answer has been sent: code that still runs for it then is work left over, or lost its own request. */
  isAnswered(): boolean
}

/**
 * Says which request the paused code works for, as one line of JSON; `none` for code that runs for no request.
 * Called by the debugger while the server stands at a declared stop.
 * @example describeServed(store) // => '{"method":"POST","path":"/links","hash":"9f…","origin":"chrome-extension://…","asksFirst":false,"isAnswered":false}'
 */
function describeServed(store: AsyncLocalStorage<ServedRequest>): string {
  const served = store.getStore()
  if (served === undefined) return 'none'
  const { method, target, origin, asksFirst, isAnswered } = served
  return JSON.stringify({
    method,
    // The query can hold what nobody should read, so only its hash leaves the process.
    path: target.replace(/[?#].*$/s, '').slice(0, NAMED_LIMIT_CHARS),
    hash: createHash('sha256').update(target).digest('hex'),
    origin: origin?.slice(0, NAMED_LIMIT_CHARS),
    asksFirst,
    isAnswered: isAnswered(),
  })
}

/**
 * Follows each request through the server, so that a stop in a route can name the request it answers.
 * Runs once, when Node imports this file before the server's entry; a process that already holds the name changes nothing.
 */
function followRequests(): void {
  if (Reflect.has(globalThis, HOLDER_KEY)) return
  const store = new AsyncLocalStorage<ServedRequest>()
  Object.defineProperty(globalThis, HOLDER_KEY, {
    value: Object.freeze({ describe: () => describeServed(store) }),
    enumerable: false,
    writable: false,
    configurable: false,
  })
  onRequestStart(({ request, response }) => {
    const { method = '', url = '', rawHeaders } = request
    const served: ServedRequest = {
      method,
      target: url,
      origin: rawHeaderOf(rawHeaders, 'origin'),
      asksFirst:
        method === 'OPTIONS' &&
        rawHeaderOf(rawHeaders, 'access-control-request-method') !== undefined,
      isAnswered: () => response.writableEnded,
    }
    store.enterWith(served)
    emitInStore(request, store, served)
    emitInStore(response, store, served)
  })
}

followRequests()
