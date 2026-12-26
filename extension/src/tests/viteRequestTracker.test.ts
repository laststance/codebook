import assert from 'node:assert/strict'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import {
  createServer,
  type RequestListener,
  type ServerResponse,
} from 'node:http'
import {
  connect,
  createServer as createSocketServer,
  type AddressInfo,
  type Socket,
} from 'node:net'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { ViteRequestTracker } from '../utils/viteRequestTracker'

/** The reader the paused frame calls, as the tracker leaves it on the scope a test hands in. */
type Scope = { __codebookViteRequest?: () => unknown }

/**
 * Starts a server whose requests are tracked, as the launcher tracks the dev server's.
 * @param context - The test, whose end closes the server.
 * @param listen - The app's own handler.
 * @returns The reader's scope and a way to send a request with a stamp, or without one.
 * @example const { send } = await trackedServer(context, handler)
 */
async function trackedServer(
  context: TestContext,
  handlerOf: (scope: Scope) => RequestListener,
) {
  const scope: Scope = {}
  const tracker = new ViteRequestTracker(scope)
  const server = createServer(handlerOf(scope))
  tracker.track(server)
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  )
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  return {
    scope,
    send: (path: string, stamp?: string, body?: string): Promise<Response> =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: stamp === undefined ? {} : { 'X-Codebook-Request': stamp },
        body,
      }),
  }
}

// Protects from: two requests in flight at once, where the server code of one click is shown as the other's.
test('code that goes on after an await still names the stamp of its own request', async (context) => {
  // Arrange
  const seen = new Map<string | undefined, unknown>()
  let releaseBoth = (): void => {}
  const bothArrived = new Promise<void>((resolve) => {
    releaseBoth = resolve
  })
  let arrived = 0
  const { send } = await trackedServer(
    context,
    (scope) =>
      async (request, response): Promise<void> => {
        arrived++
        if (arrived === 2) releaseBoth()
        await bothArrived
        seen.set(request.url, scope.__codebookViteRequest?.())
        response.end()
      },
  )
  // Act
  await Promise.all([send('/api/notes', 'click'), send('/new', 'poll')])
  // Assert
  assert.deepEqual(
    [seen.get('/api/notes'), seen.get('/new')],
    ['click', 'poll'],
  )
})

// Protects from: an app that sees a header it never had, logs it or forwards it to another server.
test("the app's own code never sees the stamp among the request's headers", async (context) => {
  // Arrange
  const headers: unknown[] = []
  const { send } = await trackedServer(
    context,
    () =>
      (request, response): void => {
        headers.push(
          request.rawHeaders.some((name) => /x-codebook/i.test(name)),
          'x-codebook-request' in request.headers,
          'x-codebook-request' in request.headersDistinct,
          request.headers.host !== undefined,
        )
        response.end()
      },
  )
  // Act
  await send('/api/notes', 'click')
  // Assert
  assert.deepEqual(headers, [false, false, false, true])
})

// Protects from: tracing code of the app that listens to Node's own request channel, logs the stamp and sends it to another server.
test('code of the app that listens to the start of every request never sees the stamp', async (context) => {
  // Arrange
  const { send } = await trackedServer(
    context,
    () =>
      (_request, response): void => {
        response.end()
      },
  )
  const seen: unknown[] = []
  const listen = (message: unknown): void => {
    const { request } = Object(message)
    if (request.url === '/traced')
      seen.push(
        'x-codebook-request' in request.headers,
        request.rawHeaders.some((name: string) => /x-codebook/i.test(name)),
      )
  }
  subscribe('http.server.request.start', listen)
  context.after(() => unsubscribe('http.server.request.start', listen))
  // Act
  await send('/traced', 'click')
  // Assert
  assert.deepEqual(seen, [false, false])
})

// Protects from: a framework whose body parser listens to the request's events: its server functions would serve nobody, so no pause in them would ever be the click's.
test('code that runs when the body has arrived names the request it belongs to', async (context) => {
  // Arrange
  const seen: unknown[] = []
  const { send } = await trackedServer(
    context,
    (scope) =>
      (request, response): void => {
        request.resume()
        request.on('end', () => {
          seen.push(scope.__codebookViteRequest?.())
          response.end()
        })
      },
  )
  // Act
  await send('/api/notes', 'click', 'Buy milk')
  // Assert
  assert.deepEqual(seen, ['click'])
})

// Protects from: work a handler left behind, such as a mail sent by a timer, being told as the request the page still waits for.
test('code that goes on after the response ended names no request', async (context) => {
  // Arrange
  const seen: unknown[] = []
  let goOn = (): void => {}
  const answered = new Promise<void>((resolve) => {
    goOn = resolve
  })
  const { send } = await trackedServer(
    context,
    (scope) =>
      async (_request, response): Promise<void> => {
        seen.push(scope.__codebookViteRequest?.())
        response.end('done')
        await answered
        seen.push(scope.__codebookViteRequest?.())
      },
  )
  // Act
  await (await send('/api/notes', 'click')).text()
  goOn()
  await waitUntil(() => seen.length === 2, 'the work after the response')
  // Assert
  assert.deepEqual(seen, ['click', undefined])
})

// Protects from: an event stream the page opened while it loaded taking the click's place: its handler opened the connection to the database, so what every later query calls back ran as code of the stream, and the click's own hit was passed over as one from before the click.
test('code called back on what an open event stream has opened names no request, and the stream itself is named only until its answer begins', async (context) => {
  // Arrange
  const database = createSocketServer((socket) => socket.pipe(socket))
  await new Promise<void>((resolve) =>
    database.listen(0, '127.0.0.1', () => resolve()),
  )
  const { port } = database.address() as AddressInfo
  const seen: Record<string, unknown> = {}
  const answers: (() => void)[] = []
  let connection: Socket | undefined
  /** Asks through one connection for all requests and calls back, as callback drivers do. */
  const query = (then: () => void): void => {
    connection ??= connect(port, '127.0.0.1').on('data', () =>
      answers.shift()?.(),
    )
    answers.push(then)
    connection.write('?')
  }
  let stream: ServerResponse | undefined
  const { send } = await trackedServer(
    context,
    (scope) =>
      (request, response): void => {
        const name = (place: string): void => {
          seen[place] = scope.__codebookViteRequest?.()
        }
        if (request.url === '/events') {
          stream = response
          name('the stream before its answer')
          query(() => {
            response.writeHead(200, { 'content-type': 'text/event-stream' })
            response.write('data: open\n\n')
            name('the stream after its answer began')
          })
          return
        }
        query(() => {
          name('the callback of the click')
          response.end()
        })
      },
  )
  context.after(() => {
    stream?.destroy()
    connection?.destroy()
    database.close()
  })
  // Act
  const events = await send('/events', 'stream')
  await send('/api/notes', 'click')
  await events.body?.cancel()
  // Assert
  assert.deepEqual(seen, {
    'the stream before its answer': 'stream',
    'the stream after its answer began': undefined,
    'the callback of the click': undefined,
  })
})

// Protects from: a request of another tab, or a timer, taking the name of the page's.
test('code that serves a request without a stamp, or none, names none', async (context) => {
  // Arrange
  const seen: unknown[] = []
  const { scope, send } = await trackedServer(
    context,
    (reader) =>
      (_request, response): void => {
        seen.push(reader.__codebookViteRequest?.())
        response.end()
      },
  )
  // Act
  await send('/api/notes')
  seen.push(scope.__codebookViteRequest?.())
  // Assert
  assert.deepEqual(seen, [undefined, undefined])
})
