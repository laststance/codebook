import { constants as fsConstants } from 'node:fs'
import { open, realpath, type FileHandle } from 'node:fs/promises'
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

import { escapeHtml } from './escapeHtml'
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

/** The title of the page that Codebook makes when the declaration gives none. */
const BUILTIN_HOST_TITLE = 'Codebook content script host'

/** The page without scripts that Codebook serves when the declaration names no file of the repository. @example builtInHostHtml('An article') */
function builtInHostHtml(title = BUILTIN_HOST_TITLE): Buffer {
  const text = escapeHtml(title)
  return Buffer.from(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${text}</title></head><body><main id="codebook-host"><h1>${text}</h1></main></body></html>\n`,
    'utf8',
  )
}
const MAX_EPHEMERAL_BIND_ATTEMPTS = 5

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

/** Sends the host page itself for `GET` or `HEAD`, from memory. */
function sendHostPage(
  request: IncomingMessage,
  response: ServerResponse,
  hostPage: ResolvedExtensionHostPage,
): void {
  const bytes =
    hostPage.kind === 'file' ? hostPage.bytes : builtInHostHtml(hostPage.title)
  response.writeHead(200, {
    // The declared name says what the page is, also for a link to a file of another name.
    'Content-Type': contentTypeOfPath(hostPage.pathname),
    'Content-Length': bytes.byteLength,
    'Cache-Control': STATIC_PAGE_CACHE_CONTROL,
  })
  if (request.method === 'HEAD') {
    response.end()
    return
  }
  response.end(bytes)
}

/** Parses and decodes a request URL pathname once, rejecting malformed encoding or NUL bytes. */
function decodeRequestPathname(url: string | undefined): string | undefined {
  try {
    const raw = new URL(url ?? '/', 'http://127.0.0.1').pathname
    const decoded = decodeURIComponent(raw)
    return decoded.includes('\0') ? undefined : decoded
  } catch {
    return undefined
  }
}

/** Extracts the repository-relative sibling path under `decodedHostPathname`'s folder, or returns an HTTP error status. */
function relativeSiblingPath(
  decodedHostPathname: string,
  pathname: string,
): { kind: 'error'; status: 403 | 404; message: string } | string {
  if (hasDotSegment(pathname))
    return { kind: 'error', status: 403, message: 'Forbidden' }
  const urlDir = posix.dirname(decodedHostPathname)
  const prefix = urlDir === '/' ? '/' : `${urlDir}/`
  if (!pathname.startsWith(prefix))
    return { kind: 'error', status: 404, message: 'Not found' }
  const relRequest = pathname.slice(prefix.length)
  if (relRequest.length === 0 || hasDotSegment(relRequest))
    return { kind: 'error', status: 403, message: 'Forbidden' }
  return relRequest
}

/** Opens a verified real sibling file path with `O_NOFOLLOW` and checks `isFile()` on the open descriptor. */
async function openRegularSiblingFile(
  real: string,
): Promise<
  | { kind: 'error'; status: 404; message: string }
  | { kind: 'file'; path: string; size: number; handle: FileHandle }
> {
  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(real, openFlags).catch(() => undefined)
  if (!handle) return { kind: 'error', status: 404, message: 'Not found' }
  const info = await handle.stat().catch(() => undefined)
  if (!info?.isFile()) {
    await handle.close().catch(() => undefined)
    return { kind: 'error', status: 404, message: 'Not found' }
  }
  return { kind: 'file', path: real, size: info.size, handle }
}

/** Resolves and opens a confined sibling asset under the verified `canonicalPageRoot` (re-verifying root confinement and refusing symlink swaps via `O_NOFOLLOW`), returning either an HTTP error status, a host-page hit, or an open file handle. */
async function resolveSiblingAsset(
  decodedHostPathname: string,
  canonicalPageRoot: string,
  canonicalHostFile: string,
  pathname: string,
): Promise<
  | { kind: 'error'; status: 403 | 404; message: string }
  | { kind: 'host-page' }
  | { kind: 'file'; path: string; size: number; handle: FileHandle }
> {
  const relRequest = relativeSiblingPath(decodedHostPathname, pathname)
  if (typeof relRequest !== 'string') return relRequest
  // Confirm the verified serving root itself was not replaced by a symlink pointing outside the repository.
  const currentRoot = await realpath(canonicalPageRoot).catch(() => undefined)
  if (currentRoot !== canonicalPageRoot)
    return { kind: 'error', status: 403, message: 'Forbidden' }
  const real = await realpath(join(canonicalPageRoot, relRequest)).catch(
    () => undefined,
  )
  if (!real) return { kind: 'error', status: 404, message: 'Not found' }
  if (
    !isInsideFolder(canonicalPageRoot, real) ||
    hasDotSegment(relative(canonicalPageRoot, real))
  )
    return { kind: 'error', status: 403, message: 'Forbidden' }
  // Case variants or symlink target basenames pointing at the host page still serve the pinned bytes rather than live disk contents.
  if (real === canonicalHostFile) return { kind: 'host-page' }
  return openRegularSiblingFile(real)
}

/** Streams a confined sibling static asset for `GET` or `HEAD` from its already-opened handle, serving pinned bytes if the resolved file is the host page itself. */
async function answerSiblingAsset(
  hostPage: Extract<ResolvedExtensionHostPage, { kind: 'file' }>,
  decodedHostPathname: string,
  canonicalPageRoot: string,
  canonicalHostFile: string,
  pathname: string,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const resolved = await resolveSiblingAsset(
    decodedHostPathname,
    canonicalPageRoot,
    canonicalHostFile,
    pathname,
  )
  if (resolved.kind === 'error')
    return sendPlain(response, resolved.status, resolved.message)
  if (resolved.kind === 'host-page')
    return sendHostPage(request, response, hostPage)
  if (request.method === 'HEAD') {
    await resolved.handle.close().catch(() => undefined)
    response.writeHead(200, {
      'Content-Type': contentTypeOfPath(resolved.path),
      'Content-Length': resolved.size,
      'Cache-Control': STATIC_PAGE_CACHE_CONTROL,
    })
    response.end()
    return
  }
  // Omit fixed Content-Length on GET streams so live edits between stat() and streaming never truncate responses.
  response.writeHead(200, {
    'Content-Type': contentTypeOfPath(resolved.path),
    'Cache-Control': STATIC_PAGE_CACHE_CONTROL,
  })
  pipeline(
    resolved.handle.createReadStream({ autoClose: true }),
    response,
    () => {
      void resolved.handle.close().catch(() => undefined)
    },
  )
}

/** Answers one HTTP request for either the built-in host page or a pinned repository host page. */
async function answerHostRequest(
  hostPage: ResolvedExtensionHostPage,
  decodedHostPathname: string,
  canonicalPageRoot: string | undefined,
  canonicalHostFile: string | undefined,
  port: number,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return sendPlain(response, 405, 'Method not allowed')
  if (!isLoopbackHost(request.headers.host, port))
    return sendPlain(response, 403, 'Forbidden')
  const decoded = decodeRequestPathname(request.url)
  if (decoded === undefined) return sendPlain(response, 400, 'Bad request')
  // Exact decoded host pathname serves the exact pinned bytes (built-in or repository file) without double-decoding or disk reads.
  if (decoded === decodedHostPathname) {
    return sendHostPage(request, response, hostPage)
  }
  if (
    hostPage.kind === 'built-in' ||
    canonicalPageRoot === undefined ||
    canonicalHostFile === undefined
  )
    return sendPlain(response, 404, 'Not found')
  return answerSiblingAsset(
    hostPage,
    decodedHostPathname,
    canonicalPageRoot,
    canonicalHostFile,
    decoded,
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

/** True when a localhost IPv6 forwarder failure indicates an ephemeral `[::1]` port collision worth retrying on a fresh port. */
function isPortCollisionError(error: unknown): boolean {
  if (error instanceof StudyError) {
    return /\b(?:EADDRINUSE|is in use|already uses)\b/i.test(
      `${error.message} ${error.causeDetail ?? ''}`,
    )
  }
  const code =
    typeof error === 'object' && error !== null
      ? Reflect.get(error, 'code')
      : undefined
  return code === 'EADDRINUSE'
}

/** Attempts once to bind an IPv4 HTTP listener, verify any bound-URL predicate, and attach an IPv6 forwarder for `localhost`. */
async function bindOnce(
  hostPage: ResolvedExtensionHostPage,
  decodedHostPathname: string,
  canonicalPageRoot: string | undefined,
  canonicalHostFile: string | undefined,
  startForwarder: typeof startIpv6LoopbackForwarder,
): Promise<
  | { retry: true; reason: string }
  | {
      retry: false
      server: Server
      port: number
      ipv6Forwarder: Ipv6LoopbackForwarder | undefined
    }
> {
  let listeningPort = 0
  const server: Server = createServer((request, response) => {
    answerHostRequest(
      hostPage,
      decodedHostPathname,
      canonicalPageRoot,
      canonicalHostFile,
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
  const candidateUrl = new URL(
    `http://${hostPage.hostname}:${port}${hostPage.pathname}`,
  )
  if (hostPage.matchesBoundUrl && !hostPage.matchesBoundUrl(candidateUrl)) {
    await closeHttpServer(server)
    return {
      retry: true,
      reason: `Bound port ${port} was excluded by manifest content_scripts rules.`,
    }
  }
  let ipv6Forwarder: Ipv6LoopbackForwarder | undefined
  if (hostPage.hostname === 'localhost') {
    try {
      ipv6Forwarder = await startForwarder(port)
    } catch (error) {
      await closeHttpServer(server)
      if (isPortCollisionError(error)) {
        return {
          retry: true,
          reason: `IPv6 loopback port ${port} was already in use.`,
        }
      }
      throw new StudyError(
        'RUNTIME_FAILED',
        'The content-script localhost IPv6 forwarder could not start.',
        'Could not bind the localhost IPv6 loopback forwarder on [::1].',
      )
    }
  }
  return { retry: false, server, port, ipv6Forwarder }
}

/**
 * Starts the ephemeral loopback HTTP server serving the host page for a `content-script` chrome-extension run.
 * Why it exists: Chrome only injects `content_scripts` into web URLs matching `manifest.content_scripts[].matches`, never `chrome-extension://` or `about:blank`.
 * Called by {@link OwnedChromeExtensionRun} after configuration resolution and before launch; rolls back the IPv4 listener immediately if the optional `localhost` IPv6 forwarder fails, retries bounded ephemeral collisions, and returns one idempotent `close()` handle owning both listeners.
 * @param hostPage - The resolved built-in or pinned repository host page.
 * @param startForwarder - Optional IPv6 forwarder factory (defaults to {@link startIpv6LoopbackForwarder}; tests inject failures).
 * @returns The running loopback server with its bound `url` and idempotent `close()`.
 * @throws `StudyError` `RUNTIME_FAILED` when the server or its `localhost` IPv6 forwarder cannot bind.
 */
/** Verifies that a file host page's preflight-validated `pageRoot` still resolves to the exact same canonical directory before binding. */
async function verifyCanonicalHostRoot(
  hostPage: Extract<ResolvedExtensionHostPage, { kind: 'file' }>,
): Promise<{ canonicalPageRoot: string; canonicalHostFile: string }> {
  const actualRoot = await realpath(hostPage.pageRoot).catch(() => undefined)
  if (actualRoot !== hostPage.pageRoot) {
    throw new StudyError(
      'RUNTIME_FAILED',
      'The verified custom host page directory changed before the host server started.',
    )
  }
  return {
    canonicalPageRoot: hostPage.pageRoot,
    canonicalHostFile: hostPage.absolutePath,
  }
}

export async function startContentScriptHostServer(
  hostPage: ResolvedExtensionHostPage,
  startForwarder: typeof startIpv6LoopbackForwarder = startIpv6LoopbackForwarder,
): Promise<ContentScriptHostServer> {
  const decodedHostPathname = decodeURIComponent(hostPage.pathname)
  const verified =
    hostPage.kind === 'file'
      ? await verifyCanonicalHostRoot(hostPage)
      : undefined
  const canonicalPageRoot = verified?.canonicalPageRoot
  const canonicalHostFile = verified?.canonicalHostFile
  let lastRetryReason = 'No usable ephemeral loopback port could be bound.'
  for (let attempt = 0; attempt < MAX_EPHEMERAL_BIND_ATTEMPTS; attempt += 1) {
    const bound = await bindOnce(
      hostPage,
      decodedHostPathname,
      canonicalPageRoot,
      canonicalHostFile,
      startForwarder,
    )
    if (bound.retry) {
      lastRetryReason = bound.reason
      continue
    }
    const { server, port, ipv6Forwarder } = bound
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
  throw new StudyError(
    'RUNTIME_FAILED',
    'The content-script host page server could not bind an eligible loopback port.',
    lastRetryReason,
  )
}
