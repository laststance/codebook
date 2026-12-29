import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { startContentScriptHostServer } from '../utils/startContentScriptHostServer'

import { removeTestFolder } from './utils/removeTestFolder'

/** Sends one raw HTTP request with a controlled Host header so host-header checks can be tested directly. */
function rawGet(
  port: number,
  path: string,
  hostHeader: string,
  method = 'GET',
): Promise<{
  status: number
  body: string
  contentType: string | undefined
  contentLength: string | undefined
}> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { Host: hostHeader },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            contentType: res.headers['content-type'],
            contentLength: res.headers['content-length'],
          })
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}

// protects=built-in content-script host page serves minimal zero-script HTML, rejects mismatched Host headers and unknown paths, and closes idempotently; fails_when=arbitrary hosts are accepted or close fails on repeat calls; no_claim=Chrome injection
test('startContentScriptHostServer serves built-in HTML, enforces Host header, and closes idempotently', async (context) => {
  // Arrange
  const server = await startContentScriptHostServer({
    kind: 'built-in',
    hostname: '127.0.0.1',
    pathname: '/index.html',
  })
  context.after(() => server.close())

  // Act
  const ok = await rawGet(
    server.port,
    '/index.html',
    `127.0.0.1:${server.port}`,
  )
  const head = await rawGet(
    server.port,
    '/index.html',
    `127.0.0.1:${server.port}`,
    'HEAD',
  )
  const wrongHost = await rawGet(server.port, '/index.html', 'evil.example:80')
  const postMethod = await rawGet(
    server.port,
    '/index.html',
    `127.0.0.1:${server.port}`,
    'POST',
  )
  const missing = await rawGet(
    server.port,
    '/other.js',
    `127.0.0.1:${server.port}`,
  )

  // Assert
  assert.equal(server.isRunning(), true)
  assert.equal(server.url, `http://127.0.0.1:${server.port}/index.html`)
  assert.equal(ok.status, 200)
  assert.match(ok.body, /Codebook content script host/)
  assert.equal(ok.body.includes('<script'), false)
  assert.equal(head.status, 200)
  assert.equal(head.body, '')
  assert.equal(wrongHost.status, 403)
  assert.equal(postMethod.status, 405)
  assert.equal(missing.status, 404)

  await server.close()
  await server.close()
  assert.equal(server.isRunning(), false)
})

// protects=a page reaches the browser as what its declared name says: a PDF opens in the viewer, and a page that is a link to a file without an ending opens as a page; fails_when=either is sent as a stream of bytes, which Chrome loads down; no_claim=Chrome's viewer (chromeExtensionOpeningRealChrome.test.ts)
test('the host page is served as what its declared name says', async (context) => {
  // Arrange
  const pageRoot = await realpath(tmpdir())
  const serve = async (pathname: string, absolutePath: string) => {
    const server = await startContentScriptHostServer({
      kind: 'file',
      hostname: '127.0.0.1',
      pathname,
      pageRoot,
      absolutePath,
      bytes: Buffer.from('bytes'),
    })
    context.after(() => server.close())
    return (await rawGet(server.port, pathname, `127.0.0.1:${server.port}`))
      .contentType
  }
  // Act
  const types = [
    await serve('/paper.pdf', '/repo/paper.pdf'),
    await serve('/host.html', '/repo/generated/host-without-ending'),
  ]
  // Assert
  assert.deepEqual(types, ['application/pdf', 'text/html; charset=utf-8'])
})

// protects=custom pagePath serves exact pinned bytes even if the disk file changes later, serves confined sibling assets under the page directory, and blocks dotfiles and parent/symlink escapes; fails_when=unpinned disk bytes leak, sibling assets 404, or dotfiles/escaped files are served; no_claim=Chrome CSS loading
test('startContentScriptHostServer serves pinned custom HTML bytes and confines sibling assets', async (context) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-cs-host-')),
  )
  let server:
    Awaited<ReturnType<typeof startContentScriptHostServer>> | undefined
  context.after(async () => {
    if (server !== undefined) await server.close()
    await removeTestFolder(root)
  })
  const fixturesDir = join(root, 'fixtures')
  await mkdir(fixturesDir, { recursive: true })
  const pageFile = join(fixturesDir, 'host.html')
  const pinnedBytes = Buffer.from(
    '<!doctype html><html><body><button id="go">Pinned</button></body></html>',
    'utf8',
  )
  await writeFile(pageFile, pinnedBytes)
  await symlink(pageFile, join(fixturesDir, 'alias-host.html'))
  await writeFile(join(fixturesDir, 'style.css'), 'body { color: green; }')
  await writeFile(join(fixturesDir, '.env'), 'SECRET=1')
  await writeFile(join(root, 'secret.txt'), 'OUTSIDE')
  await symlink(join(root, 'secret.txt'), join(fixturesDir, 'escape.txt'))

  server = await startContentScriptHostServer({
    kind: 'file',
    hostname: '127.0.0.1',
    pathname: '/fixtures/alias%20host.html',
    pageRoot: fixturesDir,
    absolutePath: pageFile,
    bytes: pinnedBytes,
  })

  // Mutate the file on disk after startup to prove pinned bytes are served verbatim (even via alias).
  await writeFile(pageFile, '<!doctype html><html><body>Mutated</body></html>')

  // Act
  const pageRes = await rawGet(
    server.port,
    '/fixtures/alias%20host.html',
    `127.0.0.1:${server.port}`,
  )
  const symlinkAliasRes = await rawGet(
    server.port,
    '/fixtures/alias-host.html',
    `127.0.0.1:${server.port}`,
  )
  const cssRes = await rawGet(
    server.port,
    '/fixtures/style.css',
    `127.0.0.1:${server.port}`,
  )
  const cssHeadRes = await rawGet(
    server.port,
    '/fixtures/style.css',
    `127.0.0.1:${server.port}`,
    'HEAD',
  )
  const badPercentRes = await rawGet(
    server.port,
    '/fixtures/%ZZ',
    `127.0.0.1:${server.port}`,
  )
  const nulByteRes = await rawGet(
    server.port,
    '/fixtures/style.css%00.html',
    `127.0.0.1:${server.port}`,
  )
  const dotfileRes = await rawGet(
    server.port,
    '/fixtures/.env',
    `127.0.0.1:${server.port}`,
  )
  const traversalRes = await rawGet(
    server.port,
    '/fixtures/..%2Fsecret.txt',
    `127.0.0.1:${server.port}`,
  )
  const symlinkEscapeRes = await rawGet(
    server.port,
    '/fixtures/escape.txt',
    `127.0.0.1:${server.port}`,
  )
  const outsidePrefixRes = await rawGet(
    server.port,
    '/secret.txt',
    `127.0.0.1:${server.port}`,
  )

  // Assert
  assert.equal(pageRes.status, 200)
  assert.match(pageRes.contentType ?? '', /text\/html/)
  assert.equal(pageRes.body, pinnedBytes.toString('utf8'))
  assert.equal(symlinkAliasRes.status, 200)
  assert.equal(symlinkAliasRes.body, pinnedBytes.toString('utf8'))
  assert.equal(cssRes.status, 200)
  assert.match(cssRes.contentType ?? '', /text\/css/)
  assert.equal(cssRes.body, 'body { color: green; }')
  assert.equal(cssHeadRes.status, 200)
  assert.equal(cssHeadRes.body, '')
  assert.equal(badPercentRes.status, 400)
  assert.equal(nulByteRes.status, 400)
  assert.equal(dotfileRes.status, 403)
  assert.equal(traversalRes.status, 403)
  assert.equal(symlinkEscapeRes.status, 403)
  assert.equal(outsidePrefixRes.status, 404)
})

// protects=partial startup rollback: when localhost IPv6 forwarder startup fails after IPv4 binds, the IPv4 listener closes immediately without leaking a socket; fails_when=the IPv4 port stays bound after startContentScriptHostServer rejects; no_claim=real OS IPv6 interface state
test('startContentScriptHostServer rolls back the IPv4 listener when the localhost IPv6 forwarder fails', async () => {
  // Arrange
  let boundPort = 0
  const failingForwarder = async (port: number): Promise<never> => {
    boundPort = port
    throw new Error('simulated ::1 bind failure')
  }

  // Act
  await assert.rejects(
    () =>
      startContentScriptHostServer(
        {
          kind: 'built-in',
          hostname: 'localhost',
          pathname: '/index.html',
        },
        failingForwarder,
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUNTIME_FAILED' &&
      /IPv6 forwarder/.test(error.message),
  )

  // Assert: the previously bound IPv4 port is no longer accepting connections.
  assert.ok(boundPort > 0)
  await assert.rejects(
    () => rawGet(boundPort, '/index.html', `127.0.0.1:${boundPort}`),
    /ECONNREFUSED/,
  )
})

// protects=closing a localhost host server closes both IPv4 and IPv6 forwarder handles; fails_when=the forwarder close hook is skipped; no_claim=real ::1 forwarding
test('startContentScriptHostServer closes the localhost IPv6 forwarder alongside the IPv4 server', async (context) => {
  // Arrange
  let forwarderClosed = 0
  let forwardedPort = 0
  const server = await startContentScriptHostServer(
    {
      kind: 'built-in',
      hostname: 'localhost',
      pathname: '/index.html',
    },
    async (port) => {
      forwardedPort = port
      return {
        close: async (): Promise<void> => {
          forwarderClosed += 1
        },
      }
    },
  )
  context.after(() => server.close())

  // Act
  const res = await rawGet(
    server.port,
    '/index.html',
    `localhost:${server.port}`,
  )
  await server.close()
  await server.close()

  // Assert
  assert.equal(forwardedPort, server.port)
  assert.equal(server.url, `http://localhost:${server.port}/index.html`)
  assert.equal(res.status, 200)
  assert.equal(forwarderClosed, 1)
  assert.equal(server.isRunning(), false)
})

// protects=bounded ephemeral port retry recovers from transient ::1 EADDRINUSE collisions and bound-URL mismatches without leaking previous IPv4 ports, and emits non-Next.js cause wording on final failure; fails_when=a single ::1 collision fails start or an earlier port stays open; no_claim=real OS IPv6 collision timing
test('startContentScriptHostServer retries bounded ephemeral ports on ::1 EADDRINUSE and matchesBoundUrl exclusion', async (context) => {
  // Arrange
  const triedPorts: number[] = []
  let boundChecks = 0
  let attempts = 0
  const server = await startContentScriptHostServer(
    {
      kind: 'built-in',
      hostname: 'localhost',
      pathname: '/index.html',
      matchesBoundUrl: () => {
        boundChecks += 1
        // Reject the first bound port to verify matchesBoundUrl retry before forwarder starts
        return boundChecks > 1
      },
    },
    async (port) => {
      attempts += 1
      triedPorts.push(port)
      if (attempts === 1) {
        // Match the exact StudyError shape startIpv6LoopbackForwarder throws on ::1 EADDRINUSE.
        throw new StudyError(
          'PREREQUISITE_MISSING',
          `Port ${port} is in use on this machine at [::1]; another process already uses it.`,
          `listen EADDRINUSE on [::1]:${port}`,
        )
      }
      return { close: async () => undefined }
    },
  )
  context.after(() => server.close())

  // Assert: boundChecks ran 3 times (1 matchesBoundUrl reject + 1 ::1 EADDRINUSE + 1 success)
  assert.equal(boundChecks, 3)
  assert.equal(attempts, 2)
  assert.equal(server.isRunning(), true)
  await assert.rejects(
    () => rawGet(triedPorts[0]!, '/index.html', `127.0.0.1:${triedPorts[0]}`),
    /ECONNREFUSED/,
  )

  // Persistent matchesBoundUrl rejection refuses cleanly without Next.js wording
  await assert.rejects(
    () =>
      startContentScriptHostServer({
        kind: 'built-in',
        hostname: '127.0.0.1',
        pathname: '/index.html',
        matchesBoundUrl: () => false,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUNTIME_FAILED' &&
      !/Next\.js/i.test(error.message) &&
      !/Next\.js/i.test(error.causeDetail ?? ''),
  )
})

// protects=sibling GET streams omit fixed Content-Length while HEAD and pinned HTML keep it, and replacing pageRoot with an outside symlink aborts startup and blocks live sibling reads; fails_when=sibling GET declares stale Content-Length or swapped pageRoot serves outside files; no_claim=kernel openat2
test('startContentScriptHostServer streams sibling GET without fixed Content-Length and rejects swapped pageRoot symlinks', async (context) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-cs-root-guard-')),
  )
  const outside = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-cs-outside-')),
  )
  let server:
    Awaited<ReturnType<typeof startContentScriptHostServer>> | undefined
  context.after(async () => {
    if (server !== undefined) await server.close()
    await removeTestFolder(root)
    await removeTestFolder(outside)
  })
  const fixturesDir = join(root, 'fixtures')
  await mkdir(fixturesDir, { recursive: true })
  const pageFile = join(fixturesDir, 'host.html')
  const pinnedBytes = Buffer.from('<!doctype html><body>Pinned</body>', 'utf8')
  await writeFile(pageFile, pinnedBytes)
  await writeFile(join(fixturesDir, 'style.css'), 'body { color: red; }\n')
  await writeFile(join(outside, 'secret.txt'), 'OUTSIDE_SECRET')

  // Act 1: Startup with live sibling GET vs HEAD headers
  server = await startContentScriptHostServer({
    kind: 'file',
    hostname: '127.0.0.1',
    pathname: '/fixtures/host.html',
    pageRoot: fixturesDir,
    absolutePath: pageFile,
    bytes: pinnedBytes,
  })
  const hostGet = await rawGet(
    server.port,
    '/fixtures/host.html',
    `127.0.0.1:${server.port}`,
  )
  const cssGet = await rawGet(
    server.port,
    '/fixtures/style.css',
    `127.0.0.1:${server.port}`,
  )
  const cssHead = await rawGet(
    server.port,
    '/fixtures/style.css',
    `127.0.0.1:${server.port}`,
    'HEAD',
  )

  // Assert 1: Pinned HTML and sibling HEAD keep Content-Length; sibling GET streams without fixed Content-Length
  assert.equal(hostGet.contentLength, String(pinnedBytes.byteLength))
  assert.equal(cssGet.status, 200)
  assert.equal(cssGet.body, 'body { color: red; }\n')
  assert.equal(cssGet.contentLength, undefined)
  assert.equal(cssHead.status, 200)
  assert.equal(
    cssHead.contentLength,
    String(Buffer.byteLength('body { color: red; }\n')),
  )

  // Act 2: Replace fixturesDir with a symlink pointing outside the repository -> live request returns 403 and new startup aborts
  const movedDir = join(root, 'fixtures-moved')
  await rename(fixturesDir, movedDir)
  await symlink(outside, fixturesDir)
  const escaped = await rawGet(
    server.port,
    '/fixtures/secret.txt',
    `127.0.0.1:${server.port}`,
  )
  assert.equal(escaped.status, 403)
  await assert.rejects(
    () =>
      startContentScriptHostServer({
        kind: 'file',
        hostname: '127.0.0.1',
        pathname: '/fixtures/host.html',
        pageRoot: fixturesDir,
        absolutePath: pageFile,
        bytes: pinnedBytes,
      }),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'RUNTIME_FAILED',
  )
  await rm(fixturesDir, { force: true })
  await rename(movedDir, fixturesDir)
})
