// Shared by Codebook's request-context preload of a node or tsx server (`nodeRequestContext.ts`) and the Bun inspector bootstrap (`../bunInspectorBootstrap.ts`).
// It imports only Node's built-in modules: it runs inside the learner's server process, before the server's own code, where no extension module exists.
import { AsyncLocalStorage } from 'node:async_hooks'

/** The one name the request context adds to the server process: a global symbol, read by the evaluate on a declared stop's paused frame (`NODE_SERVER_REQUEST_CONTEXT_EXPRESSION` in `constants.ts`, which this file cannot import). */
const HOLDER_KEY = Symbol.for('codebook.request')

/** The header each request of a node-server run carries: `<run id>/sign-in`, `<run id>/declared`, or `<run id>/declared-2` to `-8` for the requests declared after it (`codebookRequestHeaderValue` in `utils/`). */
export const CODEBOOK_REQUEST_HEADER = 'x-codebook-request'

/** A header value Codebook sends: a run id of letters, digits, dots, underscores and hyphens, then the request's role. */
const REQUEST_VALUE = /^[\w.-]{1,128}\/(?:sign-in|declared(?:-[2-8])?)$/

/** The most values `seen` keeps; a value past it is not recorded, so a stop of a run it would name is judged by the request window instead. */
const SEEN_LIMIT_COUNT = 16

/** What the server process keeps of Codebook's requests: the async context of the request whose handling runs now, and every request value met so far. */
export type RequestContextHolder = {
  readonly store: AsyncLocalStorage<string | undefined>
  readonly seen: Set<string>
}

/**
 * Creates the process's holder and exposes it as `globalThis[Symbol.for('codebook.request')]`, the only name it adds to the server process.
 * Why it exists: a debugger evaluate on a paused frame reads the holder to tell which request's handling started the stopped work.
 * Called once at preload by the Node preload and by the Bun bootstrap.
 * @returns The new holder; `undefined` when the process already has something under that name, which is then left as it is.
 * @example const holder = installRequestContextHolder() // globalThis[Symbol.for('codebook.request')] === holder
 */
export function installRequestContextHolder():
  RequestContextHolder | undefined {
  if (Reflect.has(globalThis, HOLDER_KEY)) return undefined
  const holder: RequestContextHolder = Object.freeze({
    store: new AsyncLocalStorage<string | undefined>(),
    seen: new Set<string>(),
  })
  Object.defineProperty(globalThis, HOLDER_KEY, {
    value: holder,
    enumerable: false,
    writable: false,
    configurable: false,
  })
  return holder
}

/**
 * Reads the request value of one incoming request's `x-codebook-request` header.
 * @param header - The header's value as the server read it (a string, a list for a repeated header, or nothing).
 * @returns The value when it has the shape Codebook sends; `undefined` for anything else, so a request no Codebook run sent carries no context.
 * @example requestValueOf('run-1/declared') // => 'run-1/declared'
 * @example requestValueOf(['run-1/declared', 'run-1/sign-in']) // => undefined
 */
export function requestValueOf(header: unknown): string | undefined {
  return typeof header === 'string' && REQUEST_VALUE.test(header)
    ? header
    : undefined
}

/**
 * Records that the process met a request with this value, within {@link SEEN_LIMIT_COUNT} values.
 * @param holder - The process's holder.
 * @param value - A request value ({@link requestValueOf}).
 * @example noteRequestValue(holder, 'run-1/sign-in') // holder.seen holds 'run-1/sign-in'
 */
export function noteRequestValue(
  holder: RequestContextHolder,
  value: string,
): void {
  if (holder.seen.size < SEEN_LIMIT_COUNT) holder.seen.add(value)
}
