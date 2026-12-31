import assert from 'node:assert/strict'
import { test } from 'node:test'

import { startStandInNext } from './utils/startStandInNext'

/** A server whose page answers after a moment, whose root leads there by the name `localhost`, and that listens as Next does. */
const SERVER = `require('node:http').createServer((request, response) => {
  if (request.url === '/') return response.writeHead(307, { location: 'http://localhost:' + port + '/en' }).end()
  if (request.url === '/en') return setTimeout(() => process.stdout.write('answered /en\\n', () => response.end('page')), 50)
  if (request.url === '/headers') return response.writeHead(request.headers.accept === '*/*' && request.headers['user-agent'] === 'node (Codebook)' && request.headers.host === '127.0.0.1:' + port ? 200 : 406).end()
}).listen(port, () => console.log('Local: http://localhost:' + port))`

// Value: protects=a page whose first compile takes longer than 300 s, after which the global fetch gives up whatever limit it is given; fails_when=a request that proves the server ready goes through that fetch; seam=a real server and the real launcher, the fetch made to fail at once as it does after 300 s; no_claim=300 real seconds
for (const [entryPath, words] of [
  ['/en', 'an entry page'],
  ['/', 'the page that the root leads to'],
] as const)
  test(`${words} is waited for without the fetch that gives up after 300 s`, async (context) => {
    // Arrange
    context.mock.method(globalThis, 'fetch', () =>
      Promise.reject(new TypeError('fetch failed')),
    )
    const { app } = await startStandInNext(context, SERVER)
    const endings: unknown[] = []

    // Act
    const origin = await app.ready(new AbortController().signal, entryPath, {
      sent: () => undefined,
      closed: (ending) => endings.push(ending),
    })

    // Assert
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.match(app.outputTail(), /answered \/en/)
    assert.equal(endings.length, 1)
  })

// Value: protects=an application that answers by the request's headers, for which this request must look like a plain one, and the name by which its rest is told from the page; fails_when=the server is asked without them; no_claim=headers of a browser
test('the application is asked with the headers of a plain request', async (context) => {
  // Arrange
  const { app } = await startStandInNext(context, SERVER)

  // Act
  const ready = app.ready(new AbortController().signal, '/headers')

  // Assert
  await assert.doesNotReject(ready)
})

// Value: protects=Stop while a page compiles; fails_when=the request goes on, or its end reads as a broken connection; no_claim=none
test('a run that is stopped while the server works ends the request with the reason of the stop', async (context) => {
  // Arrange
  const { app } = await startStandInNext(context, SERVER)
  const stop = new AbortController()
  const endings: unknown[] = []

  // Act
  const ready = app.ready(stop.signal, '/never-answered', {
    sent: () => setImmediate(() => stop.abort(new Error('stopped'))),
    closed: (ending) => endings.push(ending),
  })

  // Assert
  await assert.rejects(ready, /stopped/)
  assert.deepEqual(endings, [{ outcome: 'aborted' }])
})
