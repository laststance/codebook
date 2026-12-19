import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import { join, posix, relative } from 'node:path'
import { pipeline } from 'node:stream'

import type { ResolvedExtensionHostPage } from '../chromeExtensionContracts'
import { STATIC_PAGE_CACHE_CONTROL } from '../constants'
import { StudyError } from '../errors'

import { isInsideFolder } from './isInsideFolder'
import {
  startIpv6LoopbackForwarder,
  type Ipv6LoopbackForwarder,
} from './startIpv6LoopbackForwarder'
import {
  contentTypeOfPath,
  hasDotSegment,
  isLoopbackHost,
  listenLoopbackServer,
} from './startStaticPageServer'

/** Built-in zero-script HTML served when a `content-script` surface omits `pagePath`. */
const BUILTIN_HOST_HTML = Buffer.from(
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Codebook content script host</title></head><body><main id="codebook-host"><h1>Codebook content script host</h1></main></body></html>\n',
  'utf8',
)

/** Handle of a running loopback host page server for a `content-script` run. */
export interface ContentScriptHostServer {
  /** Bound loopback origin, e.g. `http://127.0.0.1:51234` or `http://localhost:51234`. */
  origin: string
  /** Bound full host page URL, e.g. `http://127.0.0.1:51234/index.html`. */
  url: string
  port: number
  isRunning(): boolean
  /** Idempotently closes both the IPv4 HTTP server and any IPv6 forwarder. */
  close(): Promise<void>
}

/** Sends a plain-text status response with `Cache-Control: no-store`. */
function sendPlain(
  response: ServerResponse,
  status: number,
  text: string,
): void {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': STATIC_PAGE_CACHE_CONTROL,
  })
  response.end(text)
}

/** Sends an in-memory HTML buffer for `GET` or `HEAD`. */
function sendBufferHtml(
  request: IncomingMessage,
  response: ServerResponse,
  bytes: Buffer,
): void {
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': bytes.byteLength,
    'Cache-Control': STATIC_PAGE_CACHE_CONTROL,
  })
  if (request.method === 'HEAD') {
    response.end()
    return
  }
  response.end(bytes)
}

/** Parses and decodes a request URL pathname, rejecting malformed encoding or NUL bytes. */
function decodeRequestPaths(
  url: string | undefined,
): { raw: string; decoded: string } | undefined {
  try {
    const raw = new URL(url ?? '/', 'http://127.0.0.1').pathname
    const decoded = decodeURIComponent(raw)
    return decoded.includes('\0') ? undefined : { raw, decoded }
  } catch {
    return undefined
  }
}

/** Resolves a sibling asset path confined within `canonicalPageRoot`, returning an HTTP status on refusal. */
async function resolveSiblingAsset(
  hostPage: Extract<ResolvedExtensionHostPage, { kind: 'file' }>,
  canonicalPageRoot: string,
  pathname: string,
): Promise<
  { status: 403 | 404; message: string } | { path: string; size: number }
> {
  if (hasDotSegment(pathname)) return { status: 403, message: 'Forbidden' }
  const urlDir = posix.dirname(decodeURIComponent(hostPage.pathname))
  const prefix = urlDir === '/' ? '/' : `${urlDir}/`
  if (!pathname.startsWith(prefix)) return { status: 404, message: 'Not found' }
  const relRequest = pathname.slice(prefix.length)
  if (relRequest.length === 0 || hasDotSegment(relRequest))
    return { status: 403, message: 'Forbidden' }
  const real = await realpath(join(canonicalPageRoot, relRequest)).catch(
    () => undefined,
  )
  if (!real) return { status: 404, message: 'Not found' }
  if (
    !isInsideFolder(canonicalPageRoot, real) ||
    hasDotSegment(relative(canonicalPageRoot, real))
  )
    return { status: 403, message: 'Forbidden' }
  const info = await stat(real).catch(() => undefined)
  if (!info?.isFile()) return { status: 404, message: 'Not found' }
  return { path: real, size: info.size }
}

/** Streams a confined sibling static asset for `GET` or `HEAD`. */
async function answerSiblingAsset(
  hostPage: Extract<ResolvedExtensionHostPage, { kind: 'file' }>,
  canonicalPageRoot: string,
  pathname: string,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const resolved = await resolveSiblingAsset(
    hostPage,
    canonicalPageRoot,
    pathname,
  )
  if ('status' in resolved)
    return sendPlain(response, resolved.status, resolved.message)
  response.writeHead(200, {
    'Content-Type': contentTypeOfPath(resolved.path),
    'Content-Length': resolved.size,
    'Cache-Control': STATIC_PAGE_CACHE_CONTROL,
  })
  if (request.method === 'HEAD') {
    response.end()
    return
  }
  pipeline(createReadStream(resolved.path), response, () => undefined)
}

/** Answers one HTTP request for either the built-in host page or a pinned repository host page. */
async function answerHostRequest(
  hostPage: ResolvedExtensionHostPage,
  canonicalPageRoot: string | undefined,
  port: number,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return sendPlain(response, 405, 'Method not allowed')
  if (!isLoopbackHost(request.headers.host, port))
    return sendPlain(response, 403, 'Forbidden')
  const paths = decodeRequestPaths(request.url)
  if (!paths) return sendPlain(response, 400, 'Bad request')
  // Exact host pathname always serves the exact pinned bytes (built-in or repository file) so symlink/alias basenames cannot diverge from ER20 hashes.
  if (paths.raw === hostPage.pathname || paths.decoded === hostPage.pathname) {
    return sendBufferHtml(
      request,
      response,
      hostPage.kind === 'built-in' ? BUILTIN_HOST_HTML : hostPage.bytes,
    )
  }
  if (hostPage.kind === 'built-in' || canonicalPageRoot === undefined)
    return sendPlain(response, 404, 'Not found')
  return answerSiblingAsset(
    hostPage,
    canonicalPageRoot,
    paths.decoded,
    request,
    response,
  )
}

/** Closes a Node HTTP server and all its keep-alive sockets. */
function closeHttpServer(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}

/**
 * Starts the ephemeral loopback HTTP server serving the host page for a `content-script` chrome-extension run.
 * Why it exists: Chrome only injects `content_scripts` into web URLs matching `manifest.content_scripts[].matches`, never `chrome-extension://` or `about:blank`.
 * Called by {@link OwnedChromeExtensionRun} after configuration resolution and before launch; rolls back the IPv4 listener immediately if the optional `localhost` IPv6 forwarder fails, and returns one idempotent `close()` handle owning both listeners.
 * @param hostPage - The resolved built-in or pinned repository host page.
 * @param startForwarder - Optional IPv6 forwarder factory (defaults to {@link startIpv6LoopbackForwarder}; tests inject failures).
 * @returns The running loopback server with its bound `url` and idempotent `close()`.
 * @throws `StudyError` `RUNTIME_FAILED` when the server or its `localhost` IPv6 forwarder cannot bind.
 */
export async function startContentScriptHostServer(
  hostPage: ResolvedExtensionHostPage,
  startForwarder: typeof startIpv6LoopbackForwarder = startIpv6LoopbackForwarder,
): Promise<ContentScriptHostServer> {
  const canonicalPageRoot =
    hostPage.kind === 'file'
      ? await realpath(hostPage.pageRoot).catch(() => hostPage.pageRoot)
      : undefined
  let listeningPort = 0
  const server: Server = createServer((request, response) => {
    answerHostRequest(
      hostPage,
      canonicalPageRoot,
      listeningPort,
      request,
      response,
    ).catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  try {
    await listenLoopbackServer(server)
  } catch (error) {
    throw new StudyError(
      'RUNTIME_FAILED',
      'The content-script host page server could not start.',
      error instanceof Error ? error.message : String(error),
    )
  }
  const address = server.address()
  if (address === null || typeof address === 'string') {
    await closeHttpServer(server)
    throw new StudyError(
      'RUNTIME_FAILED',
      'The content-script host page server bound no port.',
    )
  }
  const { port } = address
  listeningPort = port
  let ipv6Forwarder: Ipv6LoopbackForwarder | undefined
  if (hostPage.hostname === 'localhost') {
    try {
      ipv6Forwarder = await startForwarder(port)
    } catch (error) {
      // Roll back the IPv4 listener immediately so partial startup leaks no socket.
      await closeHttpServer(server)
      throw new StudyError(
        'RUNTIME_FAILED',
        'The content-script localhost IPv6 forwarder could not start.',
        error instanceof Error ? error.message : String(error),
      )
    }
  }
  let closed = false
  let closing: Promise<void> | undefined
  const origin = `http://${hostPage.hostname}:${port}`
  return {
    origin,
    url: `${origin}${hostPage.pathname}`,
    port,
    isRunning: () => !closed && server.listening,
    close(): Promise<void> {
      closing ??= (async () => {
        closed = true
        await Promise.allSettled([
          closeHttpServer(server),
          ipv6Forwarder?.close() ?? Promise.resolve(),
        ])
      })()
      return closing
    },
  }
}
