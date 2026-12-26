import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { IncomingMessage, type Server, type ServerResponse } from 'node:http'

import {
  VITE_REQUEST_STAMP_HEADER,
  VITE_SERVER_REQUEST_READER,
} from '../constants'

/** The page's request a piece of server code serves: its stamp, and the response that ends it. */
type ServedRequest = { stamp: string; response: ServerResponse }

/** The two halves of one request, whose events code of the app may listen to. */
type RequestHalf = Pick<IncomingMessage | ServerResponse, 'emit'>

/** A request's stamp, and where its header stood in the raw list. */
type TakenStamp = { stamp: string; at: number }

/**
 * Takes the stamp the page's browser put on a request off it again, so no code of the app ever sees the header.
 * Called by {@link ViteRequestTracker} before anything else handles the request. Node still scans the raw list by its first length until it hands the request over, so the pair is blanked here and cut out then.
 * @returns The stamp and its place; `undefined` for a request without one, which is left as it is.
 * @example takeStamp(request) // => { stamp: '7f0c…', at: 4 }, and request.headers['x-codebook-request'] is gone
 */
function takeStamp(request: IncomingMessage): TakenStamp | undefined {
  // Node builds both objects from the raw list at their first read, which is this one.
  const { headers, headersDistinct, rawHeaders } = request
  const stamp = headers[VITE_REQUEST_STAMP_HEADER]
  if (typeof stamp !== 'string') return undefined
  delete headers[VITE_REQUEST_STAMP_HEADER]
  delete headersDistinct[VITE_REQUEST_STAMP_HEADER]
  // Names and values take turns in the list.
  const at = rawHeaders.findIndex(
    (name, index) =>
      index % 2 === 0 && name.toLowerCase() === VITE_REQUEST_STAMP_HEADER,
  )
  rawHeaders.fill('', at, at + 2)
  return { stamp, at }
}

/**
 * Runs everything that listens to an event of a request or its response as code of that request.
 * Why it exists: Node carries an `AsyncLocalStorage` through `await`, not into an event listener, and most body parsers go on in the request's `end` event. Called by {@link ViteRequestTracker} for each stamped request.
 * @example keepRequestInEvents(request, (listen) => served.run(note, listen))
 */
function keepRequestInEvents(
  half: RequestHalf,
  asRequest: (listen: () => boolean) => boolean,
): void {
  const emit: (event: string, ...details: unknown[]) => boolean =
    half.emit.bind(half)
  half.emit = (event: string, ...details: unknown[]): boolean =>
    asRequest(() => emit(event, ...details))
}

/** Node's own channel that names each request a server of the process receives, before the server's handlers do. */
const REQUEST_START_CHANNEL = 'http.server.request.start'

/**
 * Makes the Vite dev server's process able to say which request of the page the code that asks is serving.
 *
 * Why it exists: at a pause in server code nothing in the paused frame names the page's request, and a method and a path are the same for a poll, another tab and the click. The page's browser stamps each request ({@link PageRequestStamps}); every stamped request is handled inside an `AsyncLocalStorage`, which Node carries through `await` and {@link keepRequestInEvents} into the request's own events, so the paused frame can ask {@link VITE_SERVER_REQUEST_READER} for the stamp of its own request. Work that goes on once the response began or was cut off gets no answer: it may serve another request, or nobody. Created by the Vite launcher (`viteLauncher.ts`) before it loads any code of the project, only in a run with a server stop; the app's handlers get the same calls in the same order.
 * @example
 * const tracker = new ViteRequestTracker() // before Vite and the project's config load
 * tracker.track(server.httpServer) // before the server listens
 * // in code that serves a stamped request: globalThis.__codebookViteRequest() // => '7f0c…'
 */
export class ViteRequestTracker {
  private readonly served = new AsyncLocalStorage<ServedRequest>()
  private readonly stamps = new WeakMap<IncomingMessage, TakenStamp>()
  private server?: Pick<Server, 'emit'>

  /**
   * Puts the reader on the process and takes the first place on Node's request channel, so no tracing code of the app that listens there later sees a stamp.
   * @param globalScope - Where the reader is put; the process's global object unless a test names its own.
   */
  constructor(globalScope: object = globalThis) {
    Object.defineProperty(globalScope, VITE_SERVER_REQUEST_READER, {
      value: () => this.stampOfRunningCode(),
      enumerable: false,
    })
    subscribe(REQUEST_START_CHANNEL, (message) => {
      if (typeof message !== 'object' || message === null) return
      const isOfTrackedServer =
        'server' in message && message.server === this.server
      if (
        isOfTrackedServer &&
        'request' in message &&
        message.request instanceof IncomingMessage
      )
        this.noteStamp(message.request)
    })
  }

  /**
   * Handles every stamped request of a server as that request.
   * @param httpServer - The dev server's HTTP server, not listening yet.
   * @example tracker.track(server.httpServer)
   */
  track(httpServer: Pick<Server, 'emit'>): void {
    this.server = httpServer
    const emit = httpServer.emit.bind(httpServer)
    httpServer.emit = (event: string, ...details: unknown[]): boolean => {
      if (event !== 'request') return emit(event, ...details)
      const [request, response] = details as [IncomingMessage, ServerResponse]
      const taken = this.stamps.get(request)
      if (!taken) return emit(event, ...details)
      const { stamp, at } = taken
      request.rawHeaders.splice(at, 2)
      const asRequest = (listen: () => boolean): boolean =>
        this.served.run({ stamp, response }, listen)
      for (const half of [request, response])
        keepRequestInEvents(half, asRequest)
      return asRequest(() => emit(event, ...details))
    }
  }

  /** Takes a request's stamp off it and keeps it for the handlers' turn. @example this.noteStamp(request) */
  private noteStamp(request: IncomingMessage): void {
    const taken = takeStamp(request)
    if (taken) this.stamps.set(request, taken)
  }

  /** Gives the stamp of the request the calling code works for, as long as that request has no answer yet. Behind the first byte of an answer nothing is certain: an event stream stays open for as long as the page does, and what Node opened for it, such as the connection to a database, carries its request into the callbacks of every later one. @example this.stampOfRunningCode() // => '7f0c…' */
  private stampOfRunningCode(): string | undefined {
    const request = this.served.getStore()
    if (!request) return undefined
    const { stamp, response } = request
    return response.headersSent || response.destroyed ? undefined : stamp
  }
}
