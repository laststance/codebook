import assert from 'node:assert/strict'
import test from 'node:test'

import { pageRequestsFactSchema } from '../configuredStudySchemas'
import type { TextMasker } from '../utils/keptRequestPathOf'
import { maskEnvValues, maskKnownValues } from '../utils/maskKnownValues'
import { maskLearnerSecretText } from '../utils/maskLearnerSecretText'
import { PageRequestLog } from '../utils/pageRequestLog'
import { withParsedUrlSpellings } from '../utils/withParsedUrlSpellings'

type PageRequestEvent = Parameters<PageRequestLog['start']>[0]

const APPLICATION_ORIGIN = 'http://app.test:4321'

// Wall times in this file: the entry load is requested at 1000 s, operation 1's input is sent at 1002 s and operation 2's at 1010 s.
const ENTRY_REQUESTED_MS = 1_000_000
const OPERATION_1_DISPATCHED_MS = 1_002_000
const OPERATION_2_DISPATCHED_MS = 1_010_000

/** Makes a log of the application at `http://app.test:4321` with no mask, and which knows no learner secret, unless a test passes them. */
function newLog(
  maskers: readonly TextMasker[] = [],
  learnerSecrets: readonly string[] = [],
) {
  return new PageRequestLog({
    isApplicationOrigin: (origin) => origin === APPLICATION_ORIGIN,
    maskers,
    learnerSecrets: () => learnerSecrets,
  })
}

/** Makes the `Network.requestWillBeSent` fields of a fetch of `/dashboard/invoices` sent 1.5 s after operation 1's input, changed by `overrides`. */
function requestEvent(
  overrides: Partial<PageRequestEvent> = {},
): PageRequestEvent {
  return {
    requestId: 'r1',
    method: 'GET',
    url: `${APPLICATION_ORIGIN}/dashboard/invoices`,
    type: 'Fetch',
    wallTime: 1_003.5,
    ...overrides,
  }
}

/** Makes a log whose entry load and operation 1 were requested at the times above. */
function logAfterOperation1() {
  const log = newLog()
  log.noteEntryRequested(ENTRY_REQUESTED_MS)
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  return log
}

// Value: protects=AC2 a document, an XHR and a fetch request to the application are accepted with their method upper-cased, their path, their type in lower case, their window and their delay, and handed back to be journaled; fails_when=a type is refused, the method keeps its case, the window or the delay is wrong; no_claim=requests from a real browser (the events are built by hand)
test('a document, an XHR and a fetch request to the application are accepted and journaled with method, path, type, window and delay', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  const results = [
    log.start(
      requestEvent({
        requestId: 'a',
        method: 'get',
        type: 'Document',
        wallTime: 1_002.5,
      }),
    ),
    log.start(
      requestEvent({
        requestId: 'b',
        method: 'POST',
        type: 'XHR',
        wallTime: 1_003,
      }),
    ),
    log.start(
      requestEvent({
        requestId: 'c',
        method: 'GET',
        type: 'Fetch',
        wallTime: 1_003.25,
      }),
    ),
  ]
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(results, [
    {
      accepted: true,
      journal: {
        method: 'GET',
        path: '/dashboard/invoices',
        type: 'document',
        window: 1,
        sentAfterMs: 500,
      },
    },
    {
      accepted: true,
      journal: {
        method: 'POST',
        path: '/dashboard/invoices',
        type: 'xhr',
        window: 1,
        sentAfterMs: 1_000,
      },
    },
    {
      accepted: true,
      journal: {
        method: 'GET',
        path: '/dashboard/invoices',
        type: 'fetch',
        window: 1,
        sentAfterMs: 1_250,
      },
    },
  ])
  assert.deepEqual(fact.available && fact.requests, [
    {
      method: 'GET',
      path: '/dashboard/invoices',
      type: 'document',
      sentAfterMs: 500,
      state: 'unanswered',
    },
    {
      method: 'POST',
      path: '/dashboard/invoices',
      type: 'xhr',
      sentAfterMs: 1_000,
      state: 'unanswered',
    },
    {
      method: 'GET',
      path: '/dashboard/invoices',
      type: 'fetch',
      sentAfterMs: 1_250,
      state: 'unanswered',
    },
  ])
})

// Value: protects=AC2 a request to another origin, to another port or to a non-http scheme is never kept, also a `blob:` URL of the application's own page, which carries the page's origin but never leaves the browser (Cycle 0166 review, OCR lens 2); fails_when=the origin test is skipped so the page's calls to third parties appear as requests to the application, or a `blob:` read (`fetch(URL.createObjectURL(file))`) is listed as a request to the application with its whole inner URL as its path; no_claim=redirects that move a request to another origin
test('a request to another origin, or of a data or blob URL of the page, is not accepted', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  const results = [
    log.start(requestEvent({ url: 'http://example.test/dashboard/invoices' })),
    log.start(requestEvent({ url: 'http://app.test:9999/dashboard/invoices' })),
    log.start(requestEvent({ url: 'data:text/plain,hello' })),
    log.start(
      requestEvent({ url: `blob:${APPLICATION_ORIGIN}/6f0c-avatar-crop` }),
    ),
  ]
  // Assert
  assert.deepEqual(results, [
    { accepted: false },
    { accepted: false },
    { accepted: false },
    { accepted: false },
  ])
  assert.deepEqual(log.summary(), { accepted: 0, journaled: 0 })
})

// Value: protects=AC2 a request to an https application origin, as a reverse-proxy run declares one (https://app.example.test), is a request of the application and is kept with its path, so the pause of such a run lists what its page sent; fails_when=only the http scheme is accepted, so every pause of a reverse-proxy run says that no request was observed although the page sent one over https; why_new=every accepted request in this file and in the run tests goes to an http origin, and the blob and data refusals pin the rejecting side of the scheme rule only; seam=none; no_claim=a real reverse proxy and its certificate (the origin test is a stand-in that knows one origin)
test('a request to an https application origin is accepted with its path', () => {
  // Arrange
  const log = new PageRequestLog({
    isApplicationOrigin: (origin) => origin === 'https://app.example.test',
    maskers: [],
    learnerSecrets: () => [],
  })
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  // Act
  const result = log.start(
    requestEvent({ url: 'https://app.example.test/api/todos?page=2' }),
  )
  // Assert
  assert.deepEqual(result, {
    accepted: true,
    journal: {
      method: 'GET',
      path: '/api/todos',
      type: 'fetch',
      window: 1,
      sentAfterMs: 1_500,
    },
  })
})

// Value: protects=AC2 only Document, XHR and Fetch requests count, so the page's scripts, images, styles and sockets are never listed as requests; fails_when=another resource type, or an event without a type, is accepted; no_claim=none beyond protects
test('a request of any other resource type is not accepted', () => {
  // Arrange
  const log = logAfterOperation1()
  const types = [
    'Script',
    'Stylesheet',
    'Image',
    'Font',
    'Media',
    'WebSocket',
    'EventSource',
    'Ping',
    'Other',
  ]
  // Act
  const results = [
    ...types.map((type) => log.start(requestEvent({ type }))),
    log.start(requestEvent({ type: undefined })),
  ]
  // Assert
  assert.deepEqual(
    results.filter((result) => result.accepted),
    [],
  )
  assert.deepEqual(log.summary(), { accepted: 0, journaled: 0 })
})

// Value: protects=AC2 the development tooling's own requests (each ignored prefix and the hot-update rule) are never kept, whatever their type, Metro's and Expo's development endpoints included (Cycle 0166 review, OCR lenses 1 and 4); fails_when=a prefix is missing from the filter or the hot-update rule is dropped, so the dev server's chatter fills the fact, or Expo's error toast's POST /symbolicate is listed as a request of the page to the application; no_claim=requests of a dev server this list does not know, and that a real Expo page sends these paths (read from @expo/log-box's source)
test('each development tooling path prefix and a hot-update download is not accepted', () => {
  // Arrange
  const log = logAfterOperation1()
  const paths = [
    '/_next/static/chunks/main.js',
    '/_next/webpack-hmr?id=abc',
    '/__nextjs_original-stack-frames',
    '/@vite/client',
    '/@fs/Users/learner/app/src/main.ts',
    '/@react-refresh',
    '/node_modules/.vite/deps/react.js',
    '/main.4f2a.hot-update.js',
    '/static/webpack/abc.webpack.hot-update.json',
    '/_expo/error-overlay-meta',
    '/symbolicate',
    '/open-stack-frame',
  ]
  // Act
  const results = paths.map((path, index) =>
    log.start(
      requestEvent({
        requestId: `dev${index}`,
        url: `${APPLICATION_ORIGIN}${path}`,
      }),
    ),
  )
  // Assert
  assert.deepEqual(
    results.filter((result) => result.accepted),
    [],
  )
  assert.deepEqual(log.summary(), { accepted: 0, journaled: 0 })
})

// Value: protects=AC2 a prefix is tested at the start of the path only, and Next's own page data is the application's request; fails_when=a path that merely holds an ignored prefix further in, or `/_next/data/`, is refused; no_claim=none beyond protects
test('a path that holds an ignored prefix further in, and Next page data, are accepted', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  const results = [
    log.start(
      requestEvent({
        requestId: 'a',
        url: `${APPLICATION_ORIGIN}/dashboard/_next/static/a.js`,
      }),
    ),
    log.start(
      requestEvent({
        requestId: 'b',
        url: `${APPLICATION_ORIGIN}/_next/data/build/dashboard.json`,
      }),
    ),
  ]
  // Assert
  assert.deepEqual(
    results.map((result) => result.accepted),
    [true, true],
  )
})

// Value: protects=Metro's development endpoints are left out as whole path segments only (Cycle 0166 ship review, outside voice Medium): `/symbolicate`, `/open-stack-frame` and their sub-paths are not accepted, while an application route that only starts with the same letters is; fails_when=the two endpoints are matched as prefixes, so the page's request to `/symbolicated-reports` or `/open-stack-frames-panel` disappears from the list and from the count; no_claim=which paths Metro serves below them
test('an application route that only starts with a Metro endpoint name is accepted, while the endpoint and its sub-paths are not', () => {
  // Arrange
  const log = logAfterOperation1()
  const paths = [
    '/symbolicated-reports',
    '/open-stack-frames-panel',
    '/symbolicate',
    '/symbolicate/frames',
    '/open-stack-frame',
    '/open-stack-frame/0',
  ]
  // Act
  const results = paths.map((path, index) =>
    log.start(
      requestEvent({
        requestId: `metro${index}`,
        url: `${APPLICATION_ORIGIN}${path}`,
      }),
    ),
  )
  // Assert
  assert.deepEqual(
    results.map((result) => result.accepted),
    [true, true, false, false, false, false],
  )
})

// Value: protects=AC2 a method that is no HTTP token, or is longer than the bound, is not kept, and a custom token is; fails_when=the token pattern or the length bound is skipped; no_claim=none beyond protects
test('a method that is no HTTP token or is too long is not accepted', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  const results = [
    log.start(requestEvent({ requestId: 'a', method: 'GE T' })),
    log.start(requestEvent({ requestId: 'b', method: 'BAD,METHOD' })),
    log.start(requestEvent({ requestId: 'c', method: 'ABCDEFGHIJKLMNOPQ' })),
    log.start(requestEvent({ requestId: 'd', method: 'propfind' })),
  ]
  // Assert
  assert.deepEqual(
    results.map((result) => result.accepted),
    [false, false, false, true],
  )
})

// Value: protects=AC2 a URL that does not parse names no request; fails_when=a malformed URL throws out of the event handler; no_claim=none beyond protects
test('a URL that does not parse is not accepted', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  const result = log.start(requestEvent({ url: 'not a url' }))
  // Assert
  assert.deepEqual(result, { accepted: false })
})

// Value: protects=AC2 a URL's query and fragment never reach the kept path, the journal record or the sentence; fails_when=the path keeps its query or fragment, so what the learner typed into a search box is relayed; no_claim=a secret in the path itself (the mask test covers it)
test('a URL with a query and a fragment keeps only its path', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  const result = log.start(
    requestEvent({
      url: `${APPLICATION_ORIGIN}/dashboard/invoices?query=lee&page=2#top`,
    }),
  )
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(result.journal?.path, '/dashboard/invoices')
  assert.deepEqual(
    fact.available && fact.requests.map((request) => request.path),
    ['/dashboard/invoices'],
  )
  assert.equal(
    fact.sentence,
    "Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET /dashboard/invoices (1500 ms after the input, no answer yet).",
  )
})

// Value: protects=AC2 a learner secret in a path that the mask the run passes hides leaves nothing of the path in the journal record and in the fact with its sentence (Cycle 0167 ship review pass 3, D19: a path any mask touches reads `/[masked]` whole); fails_when=the path is kept as the browser sent it, or partly masked as before D19 (`/users/[masked]/settings`); no_claim=that the run's own mask knows every secret (the test passes a mask that knows one word)
test('a learner secret in a path leaves nothing of the path in the journal record, the fact and the sentence', () => {
  // Arrange
  const log = newLog([(text) => text.replaceAll('hunter2', '[masked]')])
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  // Act
  const result = log.start(
    requestEvent({ url: `${APPLICATION_ORIGIN}/users/hunter2/settings` }),
  )
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.equal(result.journal?.path, '/[masked]')
  assert.deepEqual(
    fact.available && fact.requests.map((request) => request.path),
    ['/[masked]'],
  )
  assert.equal(fact.sentence.includes('hunter2'), false)
})

// Value: protects=AC2 a request path is bounded before anything reads it (Cycle 0167 ship review pass 2, redesign of the kept path): a path of exactly 2048 characters is kept whole, and a path one character longer keeps nothing of it, so a hostile page cannot make the fact or the journal grow and no mask is shown a text beyond the bound; fails_when=the bound is checked after masking, or a longer path is cut to its first 2047 characters and an ellipsis as before the redesign, which keeps a part of a path no mask was shown whole; why_new=the earlier test cut a 3001-character path to `/aaa…` (2048 characters), and no test pinned the path of exactly the bound; seam=none; no_claim=none beyond protects
test('a path of exactly the bound is kept whole and a path one character longer keeps nothing of it', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  const atTheBound = log.start(
    requestEvent({
      requestId: 'at',
      url: `${APPLICATION_ORIGIN}/${'a'.repeat(2_047)}`,
    }),
  )
  const pastTheBound = log.start(
    requestEvent({
      requestId: 'past',
      url: `${APPLICATION_ORIGIN}/${'a'.repeat(2_048)}`,
    }),
  )
  // Assert
  assert.equal(atTheBound.journal?.path, `/${'a'.repeat(2_047)}`)
  assert.equal(pastTheBound.journal?.path, '/[masked]')
})

// Value: protects=AC2 a path of exactly the bound whose last segment a mask hides keeps nothing of it, so no part of the path and no fragment of the hidden value reaches the journal record or the fact (Cycle 0167 ship review pass 3, D19: a path any mask touches reads `/[masked]` whole); fails_when=the path is kept partly masked and cut to the bound, as before D19 (`/aaa…a/[maske…`), or kept whole; seam=none; no_claim=a secret the run's mask does not know (the test's mask knows one word)
test('a path of exactly the bound whose last segment a mask hides keeps nothing of it', () => {
  // Arrange: a 2048-character path whose last segment is the 7-character secret
  const log = newLog([(text) => text.replaceAll('hunter2', '[masked]')])
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  // Act
  const result = log.start(
    requestEvent({
      url: `${APPLICATION_ORIGIN}/${'a'.repeat(2_039)}/hunter2`,
    }),
  )
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.equal(result.journal?.path, '/[masked]')
  assert.deepEqual(
    fact.available && fact.requests.map((request) => request.path),
    ['/[masked]'],
  )
})

// Value: protects=a request is shown to the run's masks only when its text after the origin (path, query and fragment as sent) is at most 16,384 characters long: at exactly that length the path is still judged and kept when no mask touches it, and one character longer keeps nothing of the path, so a page cannot make every mask run over a text as long as it likes (Cycle 0167 ship review pass 3, D19's second bound); fails_when=the second bound is missing, so a plain path with a 16,385-character sent text is kept, or the bound is off by one, so the path of a 16,384-character sent text reads `/[masked]`; why_new=no bound limited the query and the fragment before D19; seam=none; no_claim=how long the masks take on such a text
test('a request whose text after the origin is one character over the bound keeps nothing of its path, and one of exactly the bound is still judged', () => {
  // Arrange: `/dashboard/invoices?q=` is 22 characters, so the query value makes the sent text exactly 16,384 or 16,385 characters long
  const log = logAfterOperation1()
  // Act
  const atTheBound = log.start(
    requestEvent({
      requestId: 'at',
      url: `${APPLICATION_ORIGIN}/dashboard/invoices?q=${'a'.repeat(16_362)}`,
    }),
  )
  const pastTheBound = log.start(
    requestEvent({
      requestId: 'past',
      url: `${APPLICATION_ORIGIN}/dashboard/invoices?q=${'a'.repeat(16_363)}`,
    }),
  )
  // Assert
  assert.deepEqual(
    [atTheBound.journal?.path, pastTheBound.journal?.path],
    ['/dashboard/invoices', '/[masked]'],
  )
})

// Value: protects=a request path that starts with a value the run's mask hides (a Vite `.env` value `VITE_API_BASE=/api/v1`, or a whole path such as `/graphql`) reads `/[masked]` with its leading "/", so the pause's fact parses with the saved schema and a study of that run still saves (Cycle 0167 review: every checkpoint of such a run failed with "History not saved"; ship review pass 3, D19: a path any mask touches reads `/[masked]` whole, the accepted cost of an env value at a path's start); fails_when=the mask takes the path's leading "/" with the value, so the kept path reads `[masked]/invoices` or `[masked]` and pageRequestsFactSchema refuses the fact, or the path is kept partly masked as before D19 (`/[masked]/invoices`); seam=none; no_claim=which values a launcher loads into the run's mask (the test's mask knows two values)
test('a request path that starts with a masked value reads /[masked] with its leading slash, so the fact parses with the saved schema', () => {
  // Arrange
  const log = newLog([
    (text) =>
      text.replaceAll('/api/v1', '[masked]').replaceAll('/graphql', '[masked]'),
  ])
  log.noteEntryRequested(ENTRY_REQUESTED_MS)
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  // Act
  const journaledPaths = [
    log.start(
      requestEvent({
        requestId: 'invoices',
        url: `${APPLICATION_ORIGIN}/api/v1/invoices`,
      }),
    ).journal?.path,
    log.start(
      requestEvent({
        requestId: 'graphql',
        method: 'POST',
        url: `${APPLICATION_ORIGIN}/graphql`,
        wallTime: 1_003.75,
      }),
    ).journal?.path,
  ]
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(journaledPaths, ['/[masked]', '/[masked]'])
  assert.deepEqual(
    fact.available &&
      fact.requests.map((request) => [request.method, request.path]),
    [
      ['GET', '/[masked]'],
      ['POST', '/[masked]'],
    ],
  )
  assert.equal(
    fact.sentence,
    "Between operation 1's input and this pause, Codebook observed the page send 2 requests to the application: GET /[masked] (1500 ms after the input, no answer yet); POST /[masked] (1750 ms after the input, no answer yet).",
  )
  assert.equal(pageRequestsFactSchema.safeParse(fact).success, true)
})

// Value: protects=whatever a run's mask writes into a request path, the log keeps only a path the saved schema accepts and a one-line sentence can name: the mask's answer is read only for where it differs from the path, never kept, so a path the mask gave a "?", a "#", a control character or a line separator reads `/[masked]` (Cycle 0167 ship review pass 3, D19: a path any mask touches reads `/[masked]` whole); fails_when=the log keeps any text of the mask's answer, so the fact fails the saved schema (and with it the save) or its sentence breaks a line in the Study pane, or the path is kept partly masked as before D19 (`/dashboard/[masked]`); seam=none; no_claim=that the run's own masks write such characters (they write `[masked]`), so this pins the reading with a mask the test writes
test('a request path a mask gives a query mark, a fragment mark, a control character or a line separator reads /[masked], and the fact parses', () => {
  // Arrange
  const log = newLog([
    (text) =>
      text
        .replace('invoices', 'in?voices')
        .replace('customers', 'cus#tomers')
        .replace('orders', 'or\x07ders')
        .replace('items', 'it\u{2028}ems'),
  ])
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  // Act
  const journaledPaths = ['invoices', 'customers', 'orders', 'items'].map(
    (name, index) =>
      log.start(
        requestEvent({
          requestId: name,
          url: `${APPLICATION_ORIGIN}/dashboard/${name}`,
          wallTime: 1_003 + index / 10,
        }),
      ).journal?.path,
  )
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(journaledPaths, [
    '/[masked]',
    '/[masked]',
    '/[masked]',
    '/[masked]',
  ])
  assert.deepEqual(
    fact.available && fact.requests.map((request) => request.path),
    ['/[masked]', '/[masked]', '/[masked]', '/[masked]'],
  )
  assert.equal(pageRequestsFactSchema.safeParse(fact).success, true)
})

/** An env-file value holding the three characters `encodeURIComponent` escapes in it: `/`, `+` and `=`. */
const ENV_VALUE = 'plain/words+value=='

// Value: protects=an env-file value the run's mask hides stays hidden when the page sends it through `encodeURIComponent` (Cycle 0167 ship review pass 1, outside voice and structured P0; pass 2 redesign): a path holding an escape is never kept, so the path, the fact's sentence and the journal read `/[masked]` and hold the value neither encoded nor decoded; fails_when=a path with an escape is judged by its spelling, so `/api/keys/plain%2Fwords%2Bvalue%3D%3D/edit` keeps a part a reader decodes, or is kept and saved with the study; why_new=pass 1 kept `/api/keys/[masked]/edit` after decoding the segment, a reading every later review found another spelling to miss; seam=none; no_claim=which values a launcher loads into the run's mask (the test's mask knows one, as a Vite run's does) and a value the page transforms otherwise than by an encoding
test('an env value the page sends through encodeURIComponent leaves nothing of the path in the fact or its sentence', () => {
  // Arrange
  const log = newLog([(text) => maskKnownValues(text, [ENV_VALUE])])
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  // Act
  const result = log.start(
    requestEvent({
      url: `${APPLICATION_ORIGIN}/api/keys/${encodeURIComponent(ENV_VALUE)}/edit`,
    }),
  )
  const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
  // Assert
  assert.equal(result.journal?.path, '/[masked]')
  assert.deepEqual(
    fact.available && fact.requests.map((request) => request.path),
    ['/[masked]'],
  )
  assert.equal(
    fact.sentence,
    "Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET /[masked] (1500 ms after the input, no answer yet).",
  )
})

/** One request of the table below: the env-file value the run's mask knows, the URL the page sent and the path the log keeps. */
type EnvValuePathRow = {
  name: string
  envValue: string
  url: string
  keptPath: string
}

// Value: protects=a request path is kept only in plain characters, its one spelling (Cycle 0167 ship review pass 2, redesign of the kept path): a path with any segment holding a character outside the plain set (`%`, `+`, `;` among them) reads `/[masked]` whole, whatever the mask knows, and is never decoded; fails_when=a path with an escape, a form `+` or an entity mark is kept, in part or whole, so a value encoded twice, sent in the legacy `escape()` spelling, split by an encoded slash or written as an ordinary escape reaches the fact a reader decodes; why_new=pass 1 decoded each segment and kept `/files/caf%C3%A9/100%25/a%2Fb` and the segments around a masked one, and the rows `/files/caf%C3%A9`, `/a+b`, `/x;y` and `/a/b%2Fc` were kept as sent at 835583fbc; the row `spanning two segments once decoded` already read `/[masked]` there; seam=none; no_claim=a value the page transforms otherwise than by an encoding
test('a request path with any character outside the plain set keeps nothing of it, whatever the mask knows', () => {
  // Arrange
  const rows: EnvValuePathRow[] = [
    {
      name: 'sent through encodeURIComponent twice',
      envValue: ENV_VALUE,
      url: `${APPLICATION_ORIGIN}/api/keys/${encodeURIComponent(encodeURIComponent(ENV_VALUE))}/edit`,
      keptPath: '/[masked]',
    },
    {
      name: 'sent with the Latin-1 escapes of the legacy escape(), which are no UTF-8',
      envValue: 'café-noir',
      url: `${APPLICATION_ORIGIN}/menu/caf%E9-noir/edit`,
      keptPath: '/[masked]',
    },
    {
      name: 'a segment that cannot be decoded and hides nothing the mask knows',
      envValue: ENV_VALUE,
      url: `${APPLICATION_ORIGIN}/x/%c0%80/edit`,
      keptPath: '/[masked]',
    },
    {
      name: 'spanning two segments once decoded',
      envValue: 'two words/more',
      url: `${APPLICATION_ORIGIN}/api/two%20words/more/edit`,
      keptPath: '/[masked]',
    },
    {
      name: 'ordinary escapes that decode to text the mask leaves',
      envValue: ENV_VALUE,
      url: `${APPLICATION_ORIGIN}/files/caf%C3%A9/100%25/a%2Fb`,
      keptPath: '/[masked]',
    },
    {
      name: 'one escaped segment at the end',
      envValue: ENV_VALUE,
      url: `${APPLICATION_ORIGIN}/files/caf%C3%A9`,
      keptPath: '/[masked]',
    },
    {
      name: 'a form plus',
      envValue: ENV_VALUE,
      url: `${APPLICATION_ORIGIN}/a+b`,
      keptPath: '/[masked]',
    },
    {
      name: 'a semicolon',
      envValue: ENV_VALUE,
      url: `${APPLICATION_ORIGIN}/x;y`,
      keptPath: '/[masked]',
    },
    {
      name: 'an encoded slash in the last segment',
      envValue: ENV_VALUE,
      url: `${APPLICATION_ORIGIN}/a/b%2Fc`,
      keptPath: '/[masked]',
    },
  ]
  // Act
  const kept = rows.map((row) => {
    const log = newLog([(text) => maskKnownValues(text, [row.envValue])])
    log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
    const result = log.start(requestEvent({ url: row.url }))
    const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
    return [
      row.name,
      result.journal?.path,
      fact.available && fact.requests.map((request) => request.path),
    ]
  })
  // Assert
  assert.deepEqual(
    kept,
    rows.map((row) => [row.name, row.keptPath, [row.keptPath]]),
  )
})

/** One request of the tables below: the env-file values the run's mask knows, the secrets the learner typed in an earlier run of the service (the run's own mask does not know them), the URL the page sent and the path the log keeps. */
type HiddenValuePathRow = {
  name: string
  envValues: readonly string[]
  earlierRunSecrets: readonly string[]
  url: string
  keptPath: string
}

/**
 * Starts each row's request in a log wired as a run wires it (an env-value mask and a mask of the learner's secrets as separate masks, the secrets also read by the cut), and reads the path from the journal record and from the fact.
 * @param rows - The requests.
 * @returns Per row its name, the journaled path and the fact's paths, to compare with the rows' expectations.
 * @example keptPathsOf([{ name: 'plain', envValues: [], earlierRunSecrets: [], url, keptPath: '/a' }]) // => [['plain', '/a', ['/a']]]
 */
function keptPathsOf(rows: readonly HiddenValuePathRow[]) {
  return rows.map((row) => {
    const log = newLog(
      [
        (text) => maskKnownValues(text, row.envValues),
        (text) => maskLearnerSecretText(text, new Set(row.earlierRunSecrets)),
      ],
      row.earlierRunSecrets,
    )
    log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
    const result = log.start(requestEvent({ url: row.url }))
    const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
    return [
      row.name,
      result.journal?.path,
      fact.available && fact.requests.map((request) => request.path),
    ]
  })
}

// Value: protects=a value the run hides leaves nothing of a request path the page sent in a spelling of its own (Cycle 0167 ship review pass 2, the confirmed leaks of the outside voice and the structured review): a form `+` with a lower-case escape, an env value that holds an escape of its own, the legacy `%u` escape, an HTML entity, a shorter value masked inside a longer one that spans segments, and a whole URL sent encoded with its host hidden too each read `/[masked]`, for an env value and for a secret typed in an earlier run alike; fails_when=a path is compared in the spellings the comparison thought of, so `/q/blue+sky%2b7`, `/q/alpha%20beta%2Fgamma`, `/q/ticket-%u2713x`, `/q/rock&amp;roll`, `/api/[masked]/private-token` or `/go/https%3A%2F%2F[masked]%2Ft%2Fplain-words` reaches the journal and the fact saved with the study; why_new=every row was kept with its value at 835583fbc; seam=none; no_claim=a value the application rewrites before it sends it (re-cased, hashed, cut into pieces), and a real page (the URLs are built by hand)
test('a hidden value the page sent in a spelling of its own leaves nothing of the request path, for an env value and an earlier run’s secret alike', () => {
  // Arrange
  const rows: HiddenValuePathRow[] = [
    {
      name: 'an env value sent with a form plus and a lower-case escape',
      envValues: ['blue sky+7'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/q/blue+sky%2b7`,
      keptPath: '/[masked]',
    },
    {
      name: 'an earlier run’s secret sent with a form plus and a lower-case escape',
      envValues: [],
      earlierRunSecrets: ['blue sky+7'],
      url: `${APPLICATION_ORIGIN}/q/blue+sky%2b7`,
      keptPath: '/[masked]',
    },
    {
      name: 'an env value that holds an escape of its own',
      envValues: ['alpha%20beta/gamma'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/q/alpha%20beta%2Fgamma`,
      keptPath: '/[masked]',
    },
    {
      name: 'an env value sent with the legacy %u escape',
      envValues: ['ticket-✓x'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/q/ticket-%u2713x`,
      keptPath: '/[masked]',
    },
    {
      name: 'an earlier run’s secret sent with an HTML entity',
      envValues: [],
      earlierRunSecrets: ['rock&roll'],
      url: `${APPLICATION_ORIGIN}/q/rock&amp;roll`,
      keptPath: '/[masked]',
    },
    {
      name: 'a shorter env value masked inside a longer one that spans two segments',
      envValues: ['tenant id', 'tenant id/private-token'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/api/tenant%20id/private-token`,
      keptPath: '/[masked]',
    },
    {
      name: 'a whole URL sent encoded, its host and the URL both hidden',
      envValues: ['host.example', 'https://host.example/t/plain-words'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/go/${encodeURIComponent('https://host.example/t/plain-words')}`,
      keptPath: '/[masked]',
    },
  ]
  // Act
  const kept = keptPathsOf(rows)
  // Assert
  assert.deepEqual(
    kept,
    rows.map((row) => [row.name, row.keptPath, [row.keptPath]]),
  )
})

// Value: protects=a plain request path is compared once, on its original text, and is kept exactly as sent or not at all (Cycle 0167 ship review pass 3, D19): a plain path no mask touches is kept as sent, and a hidden value that starts the path, sits in the middle of a segment, appears twice, spans two segments, runs on raw into the query, or is a secret typed in an earlier run that runs into the query in its HTML-escaped form makes the whole path read `/[masked]`; fails_when=any part of such a path is kept, as the segment masking before D19 kept `/[masked]/invoices`, `/users/[masked]/settings`, `/a/[masked]/c`, `/api/[masked]/edit`, `/api/[masked]` and `/x/[masked]`, or a value continuing into the query is looked for in the path alone, so `/api/plain/words` or `/x/ab` is kept; why_new=D19 replaced the segment masking, so every row but `plain characters only` was red at 964be98df; seam=none; no_claim=a value the application rewrites before it sends it (the stated boundary)
test('a plain request path is kept as sent when no mask touches it, and a hidden value anywhere in it leaves nothing of it', () => {
  // Arrange
  const rows: HiddenValuePathRow[] = [
    {
      name: 'plain characters only: kept as sent',
      envValues: [ENV_VALUE],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices_2024-01.v2~x,y@z:w=1`,
      keptPath: '/dashboard/invoices_2024-01.v2~x,y@z:w=1',
    },
    {
      name: 'a hidden value that starts the path',
      envValues: ['/api/v1'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/api/v1/invoices`,
      keptPath: '/[masked]',
    },
    {
      name: 'a hidden value in the middle of a segment',
      envValues: ['hiddenvalue'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/users/id-hiddenvalue-x/settings`,
      keptPath: '/[masked]',
    },
    {
      name: 'two hidden values',
      envValues: ['first-value', 'second-value'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/a/first-value/b/second-value/c`,
      keptPath: '/[masked]',
    },
    {
      name: 'a hidden value that spans two segments',
      envValues: ['plain/words'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/api/plain/words/edit`,
      keptPath: '/[masked]',
    },
    {
      name: 'a hidden value that runs on raw into the query',
      envValues: ['plain/words?page=7'],
      earlierRunSecrets: [],
      url: `${APPLICATION_ORIGIN}/api/plain/words?page=7&view=full`,
      keptPath: '/[masked]',
    },
    {
      name: 'an earlier run’s secret HTML-escaped into the query',
      envValues: [],
      earlierRunSecrets: ['ab?x&y'],
      url: `${APPLICATION_ORIGIN}/x/ab?x&amp;y`,
      keptPath: '/[masked]',
    },
  ]
  // Act
  const kept = keptPathsOf(rows)
  // Assert
  assert.deepEqual(
    kept,
    rows.map((row) => [row.name, row.keptPath, [row.keptPath]]),
  )
})

/** One request of the tables below: the run's masks, each shown the request's original text on its own, the URL the page sent and the path the log keeps. */
type MaskersPathRow = {
  name: string
  maskers: readonly TextMasker[]
  url: string
  keptPath: string
}

// Value: protects=a value the run hides leaves nothing of a request path however the run's masks overlap (Cycle 0167 ship review pass 3, the confirmed leaks of the outside voice and the structured review, D19): an env value that is the whole same-origin URL of the request, two masks of which the first hides a value inside a longer value of the second, and two overlapping values in one mask whose longer one is replaced first each read `/[masked]`, in the journal record and the fact; fails_when=the masks are composed one after another so one replacement eats text another hidden value needed, or no mask is shown the absolute URL, so `/hooks/plainvalue`, `/[masked]/invite/ticket-words` or `/abc/[masked]` reaches the fact saved with the study; why_new=the three rows read those paths at 964be98df; seam=none; no_claim=a value the application rewrites before it sends it, and a real page (the URLs are built by hand)
test('a value one mask hides leaves nothing of the request path, whatever another mask hides and whether only the whole URL holds it', () => {
  // Arrange
  const rows: MaskersPathRow[] = [
    {
      name: 'an env value that is the whole same-origin URL of the request',
      maskers: [
        (text) =>
          maskEnvValues(text, [`${APPLICATION_ORIGIN}/hooks/plainvalue`]),
      ],
      url: `${APPLICATION_ORIGIN}/hooks/plainvalue`,
      keptPath: '/[masked]',
    },
    {
      name: 'two masks of which the first hides a value inside a longer value of the second',
      maskers: [
        (text) => maskEnvValues(text, ['/api/v1']),
        (text) => maskEnvValues(text, ['/api/v1/invite/ticket-words']),
      ],
      url: `${APPLICATION_ORIGIN}/api/v1/invite/ticket-words`,
      keptPath: '/[masked]',
    },
    {
      name: 'two overlapping values in one mask, the longer one replaced first',
      maskers: [
        (text) => maskEnvValues(text, ['abc/tenant', 'tenant/private-words']),
      ],
      url: `${APPLICATION_ORIGIN}/abc/tenant/private-words`,
      keptPath: '/[masked]',
    },
  ]
  // Act
  const kept = rows.map((row) => {
    const log = newLog(row.maskers)
    log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
    const result = log.start(requestEvent({ url: row.url }))
    const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
    return [
      row.name,
      result.journal?.path,
      fact.available && fact.requests.map((request) => request.path),
    ]
  })
  // Assert
  assert.deepEqual(
    kept,
    rows.map((row) => [row.name, row.keptPath, [row.keptPath]]),
  )
})

// Value: protects=only a change wholly inside the origin keeps the request path (Cycle 0167 ship review pass 3, D19; Cycle 0167 final-range check, D21): a plain path no mask touches is kept as sent, a query no mask changes is no reason to hide it, a mask that changes only the origin (an env value that is the application's origin, with or without its closing slash, alone or both in one list) keeps the path as sent, and any change after the origin makes it read `/[masked]`: the origin and the path's first segment, only the query, a value from the path into the query, the same value when a longer value that lies only in the query is replaced before it, and a value from the origin into the path when the longer origin value is replaced before it; fails_when=a change wholly in the query keeps the path, so a value that runs from the path into the query and is eaten by a longer query value leaves `/dashboard/invoices` holding its start, or a change wholly in the origin keeps the path although a value from the origin into the path was eaten by it (`test:4321/dashboard`), or a change wholly in the origin hides the path, so every request of a run whose env file names its own origin reads `/[masked]`; why_new=the rows `a mask that changes only the query` (changed from `/dashboard/invoices`), `a value from the path into the query that a longer value in the query eats` and `a value from the origin into the path that the longer origin value eats` read `/dashboard/invoices` at 5118f9a84; the row `a change that starts in the path and runs on into the query` read `/dashboard/[masked]` at 964be98df; the row `a longer value from the origin into the path beside the origin` already read `/[masked]` at 5118f9a84 (the longer value is replaced first); the other rows pin behavior that already held there and are shown red by a mutant that answers `/[masked]` for every path; seam=none; no_claim=a value the application rewrites before it sends it
test('a mask that changes only the origin keeps the request path, and any change after the origin hides it', () => {
  // Arrange
  const rows: MaskersPathRow[] = [
    {
      name: 'a plain path no mask touches',
      maskers: [(text) => maskEnvValues(text, ['unrelated-value'])],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices`,
      keptPath: '/dashboard/invoices',
    },
    {
      name: 'a query no mask changes',
      maskers: [(text) => maskEnvValues(text, ['unrelated-value'])],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices?query=Lee&page=1`,
      keptPath: '/dashboard/invoices',
    },
    {
      name: 'a mask that changes only the origin',
      maskers: [(text) => maskEnvValues(text, [APPLICATION_ORIGIN])],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices`,
      keptPath: '/dashboard/invoices',
    },
    {
      name: 'a mask that changes the origin with its closing slash',
      maskers: [(text) => maskEnvValues(text, [`${APPLICATION_ORIGIN}/`])],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices`,
      keptPath: '/dashboard/invoices',
    },
    {
      name: 'the origin with and without its closing slash in one list',
      maskers: [
        (text) =>
          maskEnvValues(text, [APPLICATION_ORIGIN, `${APPLICATION_ORIGIN}/`]),
      ],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices`,
      keptPath: '/dashboard/invoices',
    },
    {
      name: 'a mask that changes the origin and the first segment',
      maskers: [
        (text) => maskEnvValues(text, [`${APPLICATION_ORIGIN}/dashboard`]),
      ],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices`,
      keptPath: '/[masked]',
    },
    {
      name: 'a mask that changes only the query',
      maskers: [(text) => maskEnvValues(text, ['page=2&view=full'])],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices?page=2&view=full`,
      keptPath: '/[masked]',
    },
    {
      name: 'a change that starts in the path and runs on into the query',
      maskers: [(text) => maskEnvValues(text, ['invoices?page=2'])],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices?page=2`,
      keptPath: '/[masked]',
    },
    {
      name: 'a value from the path into the query that a longer value in the query eats',
      maskers: [
        (text) =>
          maskEnvValues(text, ['invoices?page=2', 'page=2&view=full-detail']),
      ],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices?page=2&view=full-detail`,
      keptPath: '/[masked]',
    },
    {
      name: 'a longer value from the origin into the path beside the origin',
      maskers: [
        (text) =>
          maskEnvValues(text, [APPLICATION_ORIGIN, 'app.test:4321/dashboard']),
      ],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices`,
      keptPath: '/[masked]',
    },
    {
      name: 'a value from the origin into the path that the longer origin value eats',
      maskers: [
        (text) =>
          maskEnvValues(text, [APPLICATION_ORIGIN, 'test:4321/dashboard']),
      ],
      url: `${APPLICATION_ORIGIN}/dashboard/invoices`,
      keptPath: '/[masked]',
    },
  ]
  // Act
  const kept = rows.map((row) => {
    const log = newLog(row.maskers)
    log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
    return [row.name, log.start(requestEvent({ url: row.url })).journal?.path]
  })
  // Assert
  assert.deepEqual(
    kept,
    rows.map((row) => [row.name, row.keptPath]),
  )
})

// Value: protects=an env value that is a URL written in a spelling of its own (an upper-case scheme and host, an explicit default port) hides the path of the request the page sends to it, once the mask's values carry the URL parser's spelling too (Cycle 0167 final-range check, D21); a request to another path of the same host keeps its path; fails_when=the mask compares the value only as written in the env file, so `/hooks/plain-words` reaches the journal record and the fact saved with the study; why_new=the path read `/hooks/plain-words` with a stand-in helper that answers the values unchanged; seam=none; no_claim=which launcher loads the value (each source of the run's masked values passes its values through the helper)
test('an env value that is a URL in a spelling of its own hides the path of the request the page sends to it', () => {
  // Arrange
  const log = new PageRequestLog({
    isApplicationOrigin: (origin) => origin === 'http://app.test',
    maskers: [
      (text) =>
        maskEnvValues(
          text,
          withParsedUrlSpellings(['HTTP://APP.TEST:80/hooks/plain-words']),
        ),
    ],
    learnerSecrets: () => [],
  })
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  // Act
  const results = [
    log.start(
      requestEvent({
        requestId: 'r1',
        url: 'http://app.test/hooks/plain-words',
      }),
    ),
    log.start(
      requestEvent({
        requestId: 'r2',
        url: 'http://app.test/hooks/other-words',
      }),
    ),
  ]
  const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
  // Assert
  assert.deepEqual(
    results.map((result) => result.journal?.path),
    ['/[masked]', '/hooks/other-words'],
  )
  assert.deepEqual(
    fact.available && fact.requests.map((request) => request.path),
    ['/[masked]', '/hooks/other-words'],
  )
})

/** One request of the table below: the learner's secrets, the URL the page sent and the path the log keeps. */
type SecretPathRow = {
  name: string
  secrets: readonly string[]
  url: string
  keptPath: string
}

/**
 * Builds a request URL with a user name and a password in front of the application's host, from parts, so no such literal stands in this file.
 * @param path - The path, query and fragment after the origin.
 * @returns The URL as a page's XHR with credentials would send it.
 * @example urlWithUserInfo('/api/x?q=1') // => a URL of the host app.test:4321 with a user name and a password before it
 */
function urlWithUserInfo(path: string): string {
  const userInfo = ['reporter', 'plain-word'].join(':')
  return `http://${userInfo}@app.test:4321${path}`
}

// Value: protects=a learner secret the page puts raw into a request path is found in decoded text, once, and leaves nothing of the path, whatever the spelling the URL parser or the page gave it (Cycle 0166 ship fixing cycle 2, replacing the encoded-spelling search that every review round found a spelling to miss; Cycle 0167 ship review pass 3, D19: any cut hides the whole path); fails_when=a secret spelled with upper- or lower-case escapes, holding `?`, `#`, a space, a tab, a backslash or a literal escape, overlapping another secret, with a trailing space at the URL's end or after a user name reaches the journal record or the fact as text, a segment before or after it, a query or a fragment is kept, a secret made of `.` segments goes unmasked, or a path with no secret is rewritten; why_new=14 of the 21 rows were red at 295e5db38, and the 7 that pin behavior that already held there are `raw in the last segment`, `holding ?`, `holding #`, `with a space before the ?`, `ending with ?`, `wholly in the query` and `wholly in the fragment`; the third fixing cycle added 3 rows: `holding a literal %2F, encoded by the page with lower-case escapes` and `holding a /. before a ? of its own` were red at f17498029 (the kept paths read `/x/caf%c3%a9%252Fhome/more` and `/p/abcd/`), and `after an escape that is no valid UTF-8` is red when the decoder's refusal is not caught; since the Cycle 0167 ship review pass 2 redesign, a row whose parsed path holds an escape (the escape rows, the space the parser escapes, the escape that is no UTF-8) keeps nothing of the path, `/[masked]`, by the plain rule of the tests above; since D19 the rows that kept the segments before the secret (`/users/[masked]`, `/search/[masked]`, `/x/[masked]` at 964be98df) read `/[masked]`; since D21 (Cycle 0167 final-range check: any change after the origin hides the path) the rows `wholly in the query` and `wholly in the fragment` read `/[masked]`, for the run's mask, which knows the learner's secrets, changes the query or the fragment (they read `/search/results` at 5118f9a84); no_claim=a secret of no known spelling, a secret a page encodes twice, a Bearer-prefixed token (the credential redaction owns it), a real page (the URLs are built by hand)
test('a learner secret in a request path leaves nothing of the path, and no query, fragment or user name is kept', () => {
  // Arrange
  const rows: SecretPathRow[] = [
    {
      name: 'raw in the last segment',
      secrets: ['hunter2'],
      url: `${APPLICATION_ORIGIN}/users/hunter2`,
      keptPath: '/[masked]',
    },
    {
      name: 'in a middle segment',
      secrets: ['hunter2'],
      url: `${APPLICATION_ORIGIN}/users/hunter2/settings/edit`,
      keptPath: '/[masked]',
    },
    {
      name: 'inside a segment',
      secrets: ['hunter2'],
      url: `${APPLICATION_ORIGIN}/users/id-hunter2-x/settings`,
      keptPath: '/[masked]',
    },
    {
      name: 'sent with upper-case escapes: a path with an escape keeps nothing',
      secrets: ['café'],
      url: `${APPLICATION_ORIGIN}/search/caf%C3%A9/more`,
      keptPath: '/[masked]',
    },
    {
      name: 'sent with lower-case escapes: a path with an escape keeps nothing',
      secrets: ['café'],
      url: `${APPLICATION_ORIGIN}/search/caf%c3%a9/more`,
      keptPath: '/[masked]',
    },
    {
      name: 'holding ? before a query',
      secrets: ['correct?staple'],
      url: `${APPLICATION_ORIGIN}/search/correct?staple&page=2`,
      keptPath: '/[masked]',
    },
    {
      name: 'holding # before a fragment',
      secrets: ['correct#horse'],
      url: `${APPLICATION_ORIGIN}/search/correct#horse`,
      keptPath: '/[masked]',
    },
    {
      name: 'with a space before the ?, which the parser escapes: a path with an escape keeps nothing',
      secrets: ['two words?more'],
      url: `${APPLICATION_ORIGIN}/search/two words?more&page=2`,
      keptPath: '/[masked]',
    },
    {
      name: 'ending with ? (an empty query)',
      secrets: ['ends?'],
      url: `${APPLICATION_ORIGIN}/search/ends?`,
      keptPath: '/[masked]',
    },
    {
      name: 'with a trailing space at the end of the URL, which the parser trims',
      secrets: ['correct?horse '],
      url: `${APPLICATION_ORIGIN}/search/correct?horse `,
      keptPath: '/[masked]',
    },
    {
      name: 'holding a tab, which the parser drops',
      secrets: ['pass\tword'],
      url: `${APPLICATION_ORIGIN}/x/pass\tword/more`,
      keptPath: '/[masked]',
    },
    {
      name: 'holding a backslash, which the parser reads as a slash',
      secrets: ['back\\slash'],
      url: `${APPLICATION_ORIGIN}/x/back\\slash/more`,
      keptPath: '/[masked]',
    },
    {
      name: 'holding a literal %2f, sent with lower-case escapes: a path with an escape keeps nothing',
      secrets: ['café%2fhome'],
      url: `${APPLICATION_ORIGIN}/x/caf%c3%a9%2fhome/more`,
      keptPath: '/[masked]',
    },
    {
      name: 'holding a literal %2f, sent with upper-case escapes: a path with an escape keeps nothing',
      secrets: ['café%2fhome'],
      url: `${APPLICATION_ORIGIN}/x/caf%C3%A9%2Fhome/more`,
      keptPath: '/[masked]',
    },
    {
      name: 'holding a literal %2F, encoded by the page with lower-case escapes: a path with an escape keeps nothing',
      secrets: ['café%2Fhome'],
      url: `${APPLICATION_ORIGIN}/x/caf%c3%a9%252Fhome/more`,
      keptPath: '/[masked]',
    },
    {
      name: 'holding a /. before a ? of its own: every path reads /[masked]',
      secrets: ['abcd/.?x'],
      url: `${APPLICATION_ORIGIN}/p/abcd/.?x`,
      keptPath: '/[masked]',
    },
    {
      name: 'after an escape that is no valid UTF-8: a path with an escape keeps nothing',
      secrets: ['hunter2'],
      url: `${APPLICATION_ORIGIN}/x/%c0%80/hunter2/more`,
      keptPath: '/[masked]',
    },
    {
      name: 'two secrets where one is the start of the other, and a query after them',
      secrets: ['alpha', 'alpha?beta'],
      url: `${APPLICATION_ORIGIN}/search/alpha?beta&view=private`,
      keptPath: '/[masked]',
    },
    {
      name: 'after a user name and a password, which are not kept',
      secrets: ['hunter2'],
      url: urlWithUserInfo('/users/hunter2/edit'),
      keptPath: '/[masked]',
    },
    {
      name: 'no secret, after a user name and a password',
      secrets: [],
      url: urlWithUserInfo('/api/x?q=1'),
      keptPath: '/api/x',
    },
    {
      name: 'wholly in the query: the run’s mask changes the query, so the path reads /[masked]',
      secrets: ['hunter2'],
      url: `${APPLICATION_ORIGIN}/search/results?q=hunter2`,
      keptPath: '/[masked]',
    },
    {
      name: 'wholly in the fragment: the run’s mask changes the fragment, so the path reads /[masked]',
      secrets: ['hunter2'],
      url: `${APPLICATION_ORIGIN}/search/results#hunter2`,
      keptPath: '/[masked]',
    },
    {
      name: 'made of a .. segment: every path reads /[masked]',
      secrets: ['x/../y'],
      url: `${APPLICATION_ORIGIN}/dashboard/yearly`,
      keptPath: '/[masked]',
    },
    {
      name: 'no secret, a path with escapes: nothing of it is kept, and no query or fragment',
      secrets: [],
      url: `${APPLICATION_ORIGIN}/files/%e2%9c%93/caf%c3%a9?page=2#top`,
      keptPath: '/[masked]',
    },
  ]
  // Act
  const kept = rows.map((row) => {
    // The mask is the run's: it knows the learner's secrets too.
    const log = newLog(
      [(text) => maskLearnerSecretText(text, new Set(row.secrets))],
      row.secrets,
    )
    log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
    const result = log.start(requestEvent({ url: row.url }))
    const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
    return [
      row.name,
      result.journal?.path,
      fact.available && fact.requests.map((request) => request.path),
    ]
  })
  // Assert
  assert.deepEqual(
    kept,
    rows.map((row) => [row.name, row.keptPath, [row.keptPath]]),
  )
})

// Value: protects=a learner secret that is one character long once the URL parser's dropped tabs are removed cuts only the request path, and no other text the run serves is rewritten (Cycle 0166 ship fixing cycle 2, outside voice and structured P1: `a` and three tabs made `p[masked]used` of `paused-browser`); fails_when=the run's general masker learns the parser's spelling of a secret, so that one character is masked in every text the run serves, or the path rule widens beyond the path of the request; no_claim=that a secret this short is a good secret
test('a secret that is one character long without its tabs cuts the request path and masks no other text', () => {
  // Arrange
  const secrets = new Set(['a\t\t\t'])
  const log = newLog(
    [(text) => maskLearnerSecretText(text, secrets)],
    [...secrets],
  )
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  // Act
  const result = log.start(
    requestEvent({ url: `${APPLICATION_ORIGIN}/dashboard/yearly` }),
  )
  const otherText = maskLearnerSecretText('paused-browser', secrets)
  // Assert
  assert.equal(result.journal?.path, '/[masked]')
  assert.equal(otherText, 'paused-browser')
})

// Value: protects=the log reads the learner's secrets when a request starts, not when the log was made, because the learner types a secret during the run; fails_when=the log copies the secrets at its construction, so a secret typed for operation 1 reaches the journal record and the fact of a request the page sends afterwards; no_claim=how the run keeps its secrets (the run test drives them)
test('a secret the learner types after the log was made hides the path of a later request', () => {
  // Arrange
  const learnerSecrets: string[] = []
  const log = new PageRequestLog({
    isApplicationOrigin: (origin) => origin === APPLICATION_ORIGIN,
    maskers: [],
    learnerSecrets: () => learnerSecrets,
  })
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  // Act
  const before = log.start(
    requestEvent({
      requestId: 'a',
      url: `${APPLICATION_ORIGIN}/users/hunter2/edit`,
    }),
  )
  learnerSecrets.push('hunter2')
  const after = log.start(
    requestEvent({
      requestId: 'b',
      url: `${APPLICATION_ORIGIN}/users/hunter2/edit`,
    }),
  )
  // Assert
  assert.deepEqual(
    [before.journal?.path, after.journal?.path],
    ['/users/hunter2/edit', '/[masked]'],
  )
})

// Value: protects=AC2 a request is placed in the window of the last operation whose input was sent at or before the page sent it: 0 before the first operation, the operation's own number between two inputs and exactly at an input; fails_when=a request exactly at a dispatch time lands in the earlier window, or a request before the first operation is given a number; no_claim=the shared window function's own rows (operationWindowOf.test.ts)
test('a request before the first operation, between two operations and exactly at an input is placed in the right window', () => {
  // Arrange
  const log = logAfterOperation1()
  log.noteDispatch(2, OPERATION_2_DISPATCHED_MS)
  // Act
  const windows = [1_001.5, 1_002, 1_009.5, 1_010, 1_500].map(
    (wallTime, index) =>
      log.start(requestEvent({ requestId: `r${index}`, wallTime })).journal
        ?.window,
  )
  // Assert
  assert.deepEqual(windows, [0, 1, 1, 2, 2])
})

// Value: protects=AC2 the delay counts from the window's own start: the entry navigation for window 0, the operation's input for a later one; a window whose start was never noted, or a request before the noted start, reads 0; fails_when=a delay counts from the wrong start or reads negative; no_claim=none beyond protects
test('the delay of a request counts from its window start and never reads below 0', () => {
  // Arrange
  const log = logAfterOperation1()
  log.noteDispatch(2, OPERATION_2_DISPATCHED_MS)
  const withoutEntry = newLog()
  const lateEntry = newLog()
  lateEntry.noteEntryRequested(1_001_600)
  // Act
  const delays = [
    log.start(requestEvent({ requestId: 'a', wallTime: 1_001.5 })).journal
      ?.sentAfterMs,
    log.start(requestEvent({ requestId: 'b', wallTime: 1_002 })).journal
      ?.sentAfterMs,
    log.start(requestEvent({ requestId: 'c', wallTime: 1_003.1234 })).journal
      ?.sentAfterMs,
    log.start(requestEvent({ requestId: 'd', wallTime: 1_010.75 })).journal
      ?.sentAfterMs,
    withoutEntry.start(requestEvent({ wallTime: 1_001.5 })).journal
      ?.sentAfterMs,
    lateEntry.start(requestEvent({ wallTime: 1_001.5 })).journal?.sentAfterMs,
  ]
  // Assert
  assert.deepEqual(delays, [1_500, 0, 1_123, 750, 0, 0])
})

// Value: protects=a second entry request starts window 0 afresh: the saved-session warm-up load's requests (Codebook loads the entry once before the real load) are neither listed nor counted as omitted at a pause of the real entry load, while the summary still counts them, as the journal does (Cycle 0166 review, OCR lens 1 High); fails_when=the second entry request only moves the time base, so the warm-up's answered requests are listed as this load's or take its eight slots and the real load's request falls into omitted, or the summary drops the warm-up's requests the journal holds; no_claim=the run's own warm-up order (pageRequestsRun tests drive it)
test('a second entry request starts window 0 afresh, so the earlier load’s requests are neither listed nor counted as omitted', () => {
  // Arrange: the warm-up load sends nine requests, the second load one
  const log = newLog()
  log.noteEntryRequested(ENTRY_REQUESTED_MS)
  for (let index = 0; index < 9; index++)
    log.start(
      requestEvent({
        requestId: `warm${index}`,
        url: `${APPLICATION_ORIGIN}/warm/${index}`,
        type: 'Document',
        wallTime: 1_000.1,
      }),
    )
  log.answered('warm0', 200)
  // Act
  log.noteEntryRequested(1_001_000)
  log.start(
    requestEvent({
      requestId: 'entry',
      url: `${APPLICATION_ORIGIN}/dashboard`,
      type: 'Document',
      wallTime: 1_001.25,
    }),
  )
  const fact = log.factAt({
    pausedAtWallMs: 1_001_500,
    settled: true,
  })
  // Assert
  assert.deepEqual(fact, {
    available: true,
    sinceOperation: 0,
    requests: [
      {
        method: 'GET',
        path: '/dashboard',
        type: 'document',
        sentAfterMs: 250,
        state: 'unanswered',
      },
    ],
    omitted: 0,
    settled: true,
    basis: 'observed',
    sentence:
      'Between the start of the entry load and this pause, Codebook observed the page send 1 request to the application: GET /dashboard (250 ms after the start of the entry load, no answer yet).',
  })
  assert.deepEqual(log.summary(), { accepted: 10, journaled: 10 })
})

// Value: protects=a request of an earlier document load is told by its loader id, not by a clock (Cycle 0166 ship fixing cycle 2, red team): a warm-up request whose event arrives after the real entry request is neither listed nor counted as omitted, also when its send time reads later than the entry request's time, while the summary counts it and it is journaled; fails_when=the earlier load is told by comparing Chrome's send time with the extension host's clock, so a warm-up request stamped after the entry request's time lands in the fresh window 0 and the real entry load's pause lists it as its own; no_claim=a request of the earlier document that has no loader id (it is kept as before), and a request the old document sends before its first event reached the log
test('a late request of the warm-up load is neither listed nor counted as omitted, but is journaled and summarised, whatever its send time reads', () => {
  // Arrange: the warm-up load, loader "warm", sent its document request, then the real load was requested at 1001 s
  const log = newLog()
  log.noteEntryRequested(ENTRY_REQUESTED_MS)
  log.start(
    requestEvent({
      requestId: 'warm',
      url: `${APPLICATION_ORIGIN}/dashboard`,
      type: 'Document',
      loaderId: 'warm',
      wallTime: 1_000.1,
    }),
  )
  log.noteEntryRequested(1_001_000)
  // Act: a fetch of the warm-up document arrives late, stamped 20 ms after the real entry request, then the real entry document
  const late = log.start(
    requestEvent({
      requestId: 'warm-late',
      url: `${APPLICATION_ORIGIN}/api/warm`,
      loaderId: 'warm',
      wallTime: 1_001.02,
    }),
  )
  log.start(
    requestEvent({
      requestId: 'entry',
      url: `${APPLICATION_ORIGIN}/dashboard`,
      type: 'Document',
      loaderId: 'entry',
      wallTime: 1_001.25,
    }),
  )
  const fact = log.factAt({ pausedAtWallMs: 1_001_500, settled: true })
  // Assert
  assert.deepEqual(late, {
    accepted: true,
    journal: {
      method: 'GET',
      path: '/api/warm',
      type: 'fetch',
      window: 0,
      sentAfterMs: 20,
    },
  })
  assert.deepEqual(
    fact.available && [
      fact.requests.map(({ path, sentAfterMs }) => [path, sentAfterMs]),
      fact.omitted,
    ],
    [[['/dashboard', 250]], 0],
  )
  assert.deepEqual(log.summary(), { accepted: 3, journaled: 3 })
})

// Value: protects=a request with an empty loader id (the protocol's value for a request no document load owns, as a worker's fetch) is listed in the real entry load although a request with an empty loader id was seen before the entry request; fails_when=the empty loader id is remembered as an earlier document load, so every later request without a document load is dropped from window 0 and the entry load's pause says that no request was observed although one was sent; no_claim=which requests a real Chrome reports with an empty loader id on the page's own connection
test('a request with an empty loader id is listed although an earlier load sent one with an empty loader id too', () => {
  // Arrange: the warm-up load saw a fetch with an empty loader id, then the real load was requested at 1001 s
  const log = newLog()
  log.noteEntryRequested(ENTRY_REQUESTED_MS)
  log.start(
    requestEvent({
      requestId: 'warm-worker',
      url: `${APPLICATION_ORIGIN}/api/warm`,
      loaderId: '',
      wallTime: 1_000.1,
    }),
  )
  log.noteEntryRequested(1_001_000)
  // Act: the real load sends a fetch with an empty loader id
  log.start(
    requestEvent({
      requestId: 'entry-worker',
      url: `${APPLICATION_ORIGIN}/api/items`,
      loaderId: '',
      wallTime: 1_001.3,
    }),
  )
  const fact = log.factAt({ pausedAtWallMs: 1_001_500, settled: true })
  // Assert
  assert.deepEqual(
    fact.available && [
      fact.requests.map(({ path, sentAfterMs }) => [path, sentAfterMs]),
      fact.omitted,
    ],
    [[['/api/items', 300]], 0],
  )
})

// Value: protects=the real entry document is listed even when its send time reads a few milliseconds before the entry request's time, as two clocks that differ by their resolution give (Cycle 0166 ship fixing cycle 2, red team); fails_when=a request is dropped from window 0 because its send time is earlier than the time Codebook noted for the entry request, so the pause of a coarse-clock host says that no request was observed although the entry document was sent; no_claim=how far two real clocks differ
test('the real entry document stamped a few milliseconds before the entry request time is still listed', () => {
  // Arrange: the entry load is requested at 1000.000 s
  const log = newLog()
  log.noteEntryRequested(ENTRY_REQUESTED_MS)
  // Act: Chrome stamps the document request 5 ms earlier
  log.start(
    requestEvent({
      requestId: 'entry',
      url: `${APPLICATION_ORIGIN}/dashboard`,
      type: 'Document',
      loaderId: 'entry',
      wallTime: 999.995,
    }),
  )
  const fact = log.factAt({ pausedAtWallMs: 1_001_000, settled: true })
  // Assert
  assert.deepEqual(
    fact.available && [
      fact.requests.map(({ path, sentAfterMs }) => [path, sentAfterMs]),
      fact.omitted,
    ],
    [[['/dashboard', 0]], 0],
  )
})

// Value: protects=AC2 the three end states: a request with no end is unanswered, a response gives answered with its status, a failed load gives failed with no status; fails_when=a state or status is lost, or a failed request carries a status; no_claim=Network events from a real browser
test('a request ends unanswered, answered with its status or failed', () => {
  // Arrange
  const log = logAfterOperation1()
  log.start(requestEvent({ requestId: 'a' }))
  log.start(requestEvent({ requestId: 'b', method: 'POST' }))
  log.start(requestEvent({ requestId: 'c', method: 'PUT' }))
  // Act
  log.answered('a', 200)
  log.failed('b')
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(
    fact.available &&
      fact.requests.map(({ method, state, status }) => [method, state, status]),
    [
      ['GET', 'answered', 200],
      ['POST', 'failed', undefined],
      ['PUT', 'unanswered', undefined],
    ],
  )
  assert.equal(fact.available && 'status' in fact.requests[1]!, false)
})

// Value: protects=an answer that did not come from the network says where it came from (Cycle 0166 ship review, outside voice High, structured P1): the browser's cache, announced before the response, or a service worker named with the response give answeredBy, and the sentence says so, while a network answer and a failed load carry none; fails_when=the log drops the source, so a cached 200 reads `status 200 received` among the requests sent to the application, as if the server had answered it; no_claim=the run's reading of the response's fields (the run test owns it)
test('an answer of the browser’s cache or a service worker is listed with answeredBy and its sentence says so', () => {
  // Arrange
  const log = logAfterOperation1()
  for (const requestId of ['memory', 'worker', 'network', 'cached-then-failed'])
    log.start(
      requestEvent({ requestId, url: `${APPLICATION_ORIGIN}/${requestId}` }),
    )
  // Act
  log.servedFromCache('memory')
  log.answered('memory', 200)
  log.answered('worker', 200, 'service-worker')
  log.answered('network', 200)
  log.servedFromCache('cached-then-failed')
  log.failed('cached-then-failed')
  const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
  // Assert
  assert.deepEqual(
    fact.available &&
      fact.requests.map(({ path, state, answeredBy }) => [
        path,
        state,
        answeredBy,
      ]),
    [
      ['/memory', 'answered', 'browser-cache'],
      ['/worker', 'answered', 'service-worker'],
      ['/network', 'answered', undefined],
      ['/cached-then-failed', 'failed', undefined],
    ],
  )
  assert.equal(
    fact.sentence,
    "Between operation 1's input and this pause, Codebook observed the page send 4 requests to the application: GET /memory (1500 ms after the input, status 200 received from the browser's cache); GET /worker (1500 ms after the input, status 200 received from a service worker); GET /network (1500 ms after the input, status 200 received); GET /cached-then-failed (1500 ms after the input, failed or cancelled).",
  )
})

// Value: protects=AC2 the first end of a request stands: a failure notice after a response does not erase the answer, and an end event of a request the log never kept changes nothing; fails_when=a later end overwrites the first, or an unknown id throws; no_claim=none beyond protects
test('the first end of a request stands and an end of an unknown request is ignored', () => {
  // Arrange
  const log = logAfterOperation1()
  log.start(requestEvent({ requestId: 'a' }))
  log.start(requestEvent({ requestId: 'b', method: 'POST' }))
  // Act
  log.answered('a', 200)
  log.failed('a')
  log.failed('b')
  log.answered('b', 500)
  log.answered('unknown', 404)
  log.failed('unknown')
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(
    fact.available && fact.requests.map(({ state, status }) => [state, status]),
    [
      ['answered', 200],
      ['failed', undefined],
    ],
  )
})

// Value: protects=AC4 a fact shows a request as it stands when the fact is built: read before the response it says unanswered, read after it says answered with the status; fails_when=the fact holds the live record, so an earlier pause's fact changes later; no_claim=none beyond protects
test('a fact built before the response keeps the request unanswered while a later fact shows the answer', () => {
  // Arrange
  const log = logAfterOperation1()
  log.start(requestEvent())
  const pause = { pausedAtWallMs: 1_004_000, settled: true }
  // Act
  const before = log.factAt(pause)
  log.answered('r1', 201)
  const after = log.factAt(pause)
  // Assert
  assert.deepEqual(
    before.available && before.requests.map((request) => request.state),
    ['unanswered'],
  )
  assert.deepEqual(
    after.available &&
      after.requests.map(({ state, status }) => [state, status]),
    [['answered', 201]],
  )
})

// Value: protects=a redirect hop is a request of its own and the redirect's response ends the hop before it with its status; the later end event reaches the new hop; fails_when=a redirected request stays unanswered forever, or the final response is credited to the first URL; no_claim=a real redirect (the events are built by hand)
test('a redirect hop is listed as its own request and ends the hop before it with the redirect status', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  log.start(
    requestEvent({
      requestId: 'r',
      url: `${APPLICATION_ORIGIN}/old`,
      type: 'Document',
      wallTime: 1_003,
    }),
  )
  log.start(
    requestEvent({
      requestId: 'r',
      url: `${APPLICATION_ORIGIN}/new`,
      type: 'Document',
      wallTime: 1_003.25,
      redirectStatus: 302,
    }),
  )
  log.answered('r', 200)
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(
    fact.available &&
      fact.requests.map(({ path, state, status }) => [path, state, status]),
    [
      ['/old', 'answered', 302],
      ['/new', 'answered', 200],
    ],
  )
})

// Value: protects=AC9 a window with 300 accepted requests lists its first 8 in the order they were sent and counts the other 292 as omitted, and a later window starts its own list; fails_when=the list holds more or fewer than 8, is out of order, evicts the first requests, or the window count leaks into the next window; no_claim=that real pages send 300 requests
test('300 accepted requests in a window give the first 8 in order and omitted 292, and the next window lists its own', () => {
  // Arrange
  const log = logAfterOperation1()
  log.noteDispatch(2, OPERATION_2_DISPATCHED_MS)
  // Act
  for (let index = 0; index < 300; index++)
    log.start(
      requestEvent({
        requestId: `r${index}`,
        url: `${APPLICATION_ORIGIN}/items/${index}`,
        wallTime: 1_003 + index * 0.01,
      }),
    )
  log.start(
    requestEvent({
      requestId: 'later',
      url: `${APPLICATION_ORIGIN}/later`,
      wallTime: 1_011,
    }),
  )
  const window1 = log.factAt({
    pausedAtWallMs: 1_009_000,
    settled: true,
  })
  const window2 = log.factAt({
    pausedAtWallMs: 1_012_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(
    window1.available && [
      window1.requests.map((request) => request.path),
      window1.omitted,
    ],
    [
      [
        '/items/0',
        '/items/1',
        '/items/2',
        '/items/3',
        '/items/4',
        '/items/5',
        '/items/6',
        '/items/7',
      ],
      292,
    ],
  )
  assert.deepEqual(
    window2.available && [
      window2.requests.map((request) => request.path),
      window2.omitted,
    ],
    [['/later'], 0],
  )
})

// Value: protects=a redirect hop keeps where its redirect response came from (Cycle 0166 ship fixing cycle 2, outside voice and structured review): a redirect the browser's cache or a service worker gave reads answeredBy on the hop it ended, and one the network gave reads none; fails_when=the log takes only the redirect's status code, so a cached permanent redirect reads `status 301 received` as if the server had answered it; no_claim=the run's reading of redirectResponse (the run test owns it)
test('a redirect hop ended by a cached or service worker redirect is listed with where its answer came from', () => {
  // Arrange
  const log = logAfterOperation1()
  for (const [requestId, firstPath] of [
    ['cached', '/old-cached'],
    ['worker', '/old-worker'],
    ['network', '/old-network'],
  ] as const)
    log.start(
      requestEvent({
        requestId,
        url: `${APPLICATION_ORIGIN}${firstPath}`,
        type: 'Document',
      }),
    )
  // Act: each request continues at its redirect's target
  for (const [requestId, redirectAnsweredBy] of [
    ['cached', 'browser-cache'],
    ['worker', 'service-worker'],
    ['network', undefined],
  ] as const)
    log.start(
      requestEvent({
        requestId,
        url: `${APPLICATION_ORIGIN}/new-${requestId}`,
        type: 'Document',
        redirectStatus: 301,
        redirectAnsweredBy,
      }),
    )
  const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
  // Assert
  assert.deepEqual(
    fact.available &&
      fact.requests.map(({ path, state, status, answeredBy }) => [
        path,
        state,
        status,
        answeredBy,
      ]),
    [
      ['/old-cached', 'answered', 301, 'browser-cache'],
      ['/old-worker', 'answered', 301, 'service-worker'],
      ['/old-network', 'answered', 301, undefined],
      ['/new-cached', 'unanswered', undefined, undefined],
      ['/new-worker', 'unanswered', undefined, undefined],
      ['/new-network', 'unanswered', undefined, undefined],
    ],
  )
  assert.equal(
    fact.sentence.includes(
      "GET /old-cached (1500 ms after the input, status 301 received from the browser's cache); GET /old-worker (1500 ms after the input, status 301 received from a service worker); GET /old-network (1500 ms after the input, status 301 received);",
    ),
    true,
  )
})

// Value: protects=the cut-off at a pause compares whole milliseconds (Cycle 0166 ship fixing cycle 2, outside voice Medium and structured P1): a request sent in the pause's own millisecond, with a fraction of it, is listed, and one sent in the next millisecond is not; fails_when=the request's fractional send time is compared with the pause's whole Date.now(), so a request sent 0.5 ms into the pause's own millisecond drops out of the list and the fact says that none was observed; no_claim=a real page's clock (the wall times are built by hand)
test('a request sent a fraction of a millisecond into the pause’s own millisecond is listed, and one sent in the next millisecond is not', () => {
  // Arrange
  const log = logAfterOperation1()
  log.start(
    requestEvent({
      requestId: 'same-millisecond',
      url: `${APPLICATION_ORIGIN}/same`,
      wallTime: 1_004.0005,
    }),
  )
  log.start(
    requestEvent({
      requestId: 'next-millisecond',
      url: `${APPLICATION_ORIGIN}/next`,
      wallTime: 1_004.0015,
    }),
  )
  // Act
  const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
  // Assert
  assert.deepEqual(
    fact.available && [
      fact.requests.map((request) => request.path),
      fact.omitted,
    ],
    [['/same'], 0],
  )
})

// Value: protects=AC2 the end of a request is followed for the kept requests only: the end of a ninth request, past the window's bound, changes no listed request, and each listed request keeps the status of its own end; fails_when=an end event of an unkept request is credited to a kept one (the oldest unanswered one then reads answered 200 instead of its own 204); no_claim=none beyond protects
test('the end of a request past the eighth of its window changes no listed request', () => {
  // Arrange
  const log = logAfterOperation1()
  for (let index = 0; index < 9; index++)
    log.start(
      requestEvent({
        requestId: `r${index}`,
        url: `${APPLICATION_ORIGIN}/items/${index}`,
      }),
    )
  // Act
  log.answered('r8', 200)
  log.answered('r0', 204)
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert: the first request keeps its own 204, so the ninth's 200 reached no listed request
  assert.deepEqual(
    fact.available && [
      fact.requests.map(({ path, state, status }) => [path, state, status]),
      fact.omitted,
    ],
    [
      [
        ['/items/0', 'answered', 204],
        ['/items/1', 'unanswered', undefined],
        ['/items/2', 'unanswered', undefined],
        ['/items/3', 'unanswered', undefined],
        ['/items/4', 'unanswered', undefined],
        ['/items/5', 'unanswered', undefined],
        ['/items/6', 'unanswered', undefined],
        ['/items/7', 'unanswered', undefined],
      ],
      1,
    ],
  )
})

// Value: protects=AC3 a request the page sends after the pause's own time is not listed in that pause's fact, one at the pause's time is, and the next pause's fact lists them all; fails_when=a request sent while the pause was being read appears in the earlier pause's fact, or the boundary is exclusive; no_claim=how long the pause takes to be read
test('a request sent after the pause time is not listed, and a request exactly at it is', () => {
  // Arrange
  const log = logAfterOperation1()
  log.start(
    requestEvent({
      requestId: 'a',
      url: `${APPLICATION_ORIGIN}/a`,
      wallTime: 1_003,
    }),
  )
  log.start(
    requestEvent({
      requestId: 'b',
      url: `${APPLICATION_ORIGIN}/b`,
      wallTime: 1_004,
    }),
  )
  log.start(
    requestEvent({
      requestId: 'c',
      url: `${APPLICATION_ORIGIN}/c`,
      wallTime: 1_005,
    }),
  )
  // Act
  const atPause = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  const nextPause = log.factAt({
    pausedAtWallMs: 1_006_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(
    atPause.available && atPause.requests.map((request) => request.path),
    ['/a', '/b'],
  )
  assert.deepEqual(
    nextPause.available && nextPause.requests.map((request) => request.path),
    ['/a', '/b', '/c'],
  )
})

// Value: protects=the fact's window follows the pause's own time, not the operations sent by the time the fact is built (Cycle 0166 ship review, red team and adversarial): an operation whose input was sent after the pause leaves the fact in the pause's own window with that window's request; fails_when=the window is the last operation sent when the fact is read, so the fact names operation 2's window, lists nothing and hides the request of the pause's own window; no_claim=how the run reaches such a pause (the run test drives it)
test('an operation sent after the pause time leaves the fact in the pause’s own window with its request', () => {
  // Arrange: a request of operation 1's window, then operation 2's input at 1010 s
  const log = logAfterOperation1()
  log.start(requestEvent({ requestId: 'a', wallTime: 1_003.5 }))
  log.noteDispatch(2, OPERATION_2_DISPATCHED_MS)
  // Act: the pause's own time, 1004 s, is before operation 2's input
  const fact = log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
  // Assert
  assert.deepEqual(
    fact.available && [
      fact.sinceOperation,
      fact.requests.map((request) => request.path),
    ],
    [1, ['/dashboard/invoices']],
  )
})

// Value: protects=omitted claims only requests that could have been sent before the pause (Cycle 0166 ship review, outside voice Medium, structured P1): a page's requests arrive in the order they were sent, so when the pause's own time leaves out one of the window's first eight, every request past them was sent after the pause too and omitted reads 0; fails_when=omitted counts the requests past the eighth however the cut-off fell, so the fact says 2 more requests of this window are not listed although all of them were sent after the pause; no_claim=a page whose requests arrive out of their send order (the cap keeps the first eight delivered)
test('omitted reads 0 when the pause time leaves out one of the first eight, since every later request was sent after the pause too', () => {
  // Arrange
  const log = logAfterOperation1()
  for (let index = 0; index < 10; index++)
    log.start(
      requestEvent({
        requestId: `r${index}`,
        url: `${APPLICATION_ORIGIN}/items/${index}`,
        wallTime: 1_003 + index,
      }),
    )
  // Act
  const fact = log.factAt({
    pausedAtWallMs: 1_005_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(
    fact.available && [
      fact.requests.map((request) => request.path),
      fact.omitted,
    ],
    [['/items/0', '/items/1', '/items/2'], 0],
  )
})

// Value: protects=an empty list never comes with omitted requests (Cycle 0166 ship review, outside voice Medium, structured P1): when nine requests of the window were all sent after the pause, the fact lists none, reads omitted 0 and gives the plain none observed sentence; fails_when=omitted counts the ninth request, so the sentence says that no request was observed and that 1 more request of this window is not listed; no_claim=none beyond protects
test('a window whose requests were all sent after the pause lists none, reads omitted 0 and says only that none was observed', () => {
  // Arrange: nine requests of operation 1's window, all sent after the pause at 1003 s
  const log = logAfterOperation1()
  for (let index = 0; index < 9; index++)
    log.start(
      requestEvent({
        requestId: `r${index}`,
        url: `${APPLICATION_ORIGIN}/items/${index}`,
        wallTime: 1_004 + index,
      }),
    )
  // Act
  const fact = log.factAt({ pausedAtWallMs: 1_003_000, settled: true })
  // Assert
  assert.deepEqual(fact, {
    available: true,
    sinceOperation: 1,
    requests: [],
    omitted: 0,
    settled: true,
    basis: 'observed',
    sentence:
      "No request of the page to the application was observed between operation 1's input and this pause.",
  })
})

// Value: protects=a window whose first eight requests are all listed at the pause still counts the requests past them as omitted, so the chat says that more requests of the window are not listed; fails_when=omitted reads 0 whenever the window holds more than its kept requests, so a request the chat looks for is said to be not observed while it may be among the unlisted ones; why_new=pins the other side of the omitted rule beside the empty-list case (a mutant that always reads 0 turns it red); seam=none; no_claim=when the omitted requests were sent (some may have been sent after the pause)
test('a window whose eight kept requests are all listed still reads how many are omitted', () => {
  // Arrange: eleven requests of operation 1's window, all sent before the pause at 1009 s
  const log = logAfterOperation1()
  for (let index = 0; index < 11; index++)
    log.start(
      requestEvent({
        requestId: `r${index}`,
        url: `${APPLICATION_ORIGIN}/items/${index}`,
        wallTime: 1_003 + index * 0.5,
      }),
    )
  // Act
  const fact = log.factAt({ pausedAtWallMs: 1_009_000, settled: true })
  // Assert
  assert.deepEqual(
    fact.available && [fact.requests.length, fact.omitted],
    [8, 3],
  )
  assert.equal(
    fact.sentence.endsWith(' 3 more requests of this window are not listed.'),
    true,
  )
})

// Value: protects=AC9 the journal bound is one per run, across windows: 60 accepted requests, 30 in operation 1's window and 30 in operation 2's, give 40 journal records in all and a summary of accepted 60, journaled 40, while each window lists its own first 8; fails_when=the journal bound is missing or off by one, is counted per window (60 records, 30 of each window), or summary counts only the journaled; no_claim=that the run journals what it is handed
test('60 accepted requests over two windows are handed back for the journal 40 times in all and summarised as accepted 60, journaled 40', () => {
  // Arrange
  const log = logAfterOperation1()
  log.noteDispatch(2, OPERATION_2_DISPATCHED_MS)
  // Act: the first 30 are sent after operation 1's input, the last 30 after operation 2's
  const results = Array.from({ length: 60 }, (_, index) =>
    log.start(
      requestEvent({
        requestId: `r${index}`,
        url: `${APPLICATION_ORIGIN}/items/${index}`,
        wallTime: index < 30 ? 1_003.5 : 1_010.5,
      }),
    ),
  )
  const window1 = log.factAt({
    pausedAtWallMs: 1_009_000,
    settled: true,
  })
  const window2 = log.factAt({
    pausedAtWallMs: 1_011_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(
    [
      results.filter((result) => result.journal).length,
      results[39]!.journal,
      results[40],
    ],
    [
      40,
      {
        method: 'GET',
        path: '/items/39',
        type: 'fetch',
        window: 2,
        sentAfterMs: 500,
      },
      { accepted: true },
    ],
  )
  assert.deepEqual(log.summary(), { accepted: 60, journaled: 40 })
  assert.deepEqual(
    [
      window1.available && [window1.requests.length, window1.omitted],
      window2.available && [window2.requests.length, window2.omitted],
    ],
    [
      [8, 22],
      [8, 22],
    ],
  )
})

// Value: protects=AC3 a window with no accepted request gives an available fact with an empty list, settled true and the no request observed sentence; fails_when=an empty window is reported unavailable, drops sinceOperation, or claims none was sent; no_claim=that the page sent nothing
test('a window with no request gives an available fact with an empty list and the none observed sentence', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(fact, {
    available: true,
    sinceOperation: 1,
    requests: [],
    omitted: 0,
    settled: true,
    basis: 'observed',
    sentence:
      "No request of the page to the application was observed between operation 1's input and this pause.",
  })
})

// Value: protects=AC5 a flush that did not answer in time reaches the fact as settled false with the may be incomplete sentence; fails_when=settled is ignored, so an empty list is read as a stop before sending; no_claim=the flush itself (the run owns it)
test('an unsettled window says its list may be incomplete', () => {
  // Arrange
  const log = logAfterOperation1()
  // Act
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: false,
  })
  // Assert
  assert.deepEqual(fact, {
    available: true,
    sinceOperation: 1,
    requests: [],
    omitted: 0,
    settled: false,
    basis: 'observed',
    sentence:
      "No request of the page to the application was observed between operation 1's input and this pause. The page's connection did not confirm in time, so this list may be incomplete.",
  })
})

// Value: protects=AC6 after the page's requests were marked unobservable, every fact is unavailable with the masked first line of the refusal, however many requests it holds; fails_when=a fact claims that none was observed, shows a later line of the refusal, or leaks an unmasked word; no_claim=the refusal's real text (the test writes one)
test('an unobservable page gives an unavailable fact with the masked first line of the refusal', () => {
  // Arrange
  const log = newLog([(text) => text.replaceAll('hunter2', '[masked]')])
  log.noteDispatch(1, OPERATION_1_DISPATCHED_MS)
  log.start(requestEvent())
  // Act
  log.markUnavailable(
    'Network.enable was refused for hunter2\n    at Cdp.request (cdp.ts:1)',
  )
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(fact, {
    available: false,
    basis: 'observed',
    sentence:
      "Codebook could not observe the page's requests in this editor (Network.enable was refused for [masked]), so it cannot tell whether the page sent one.",
  })
})

// Value: protects=AC6 a refusal with no text still gives a sentence that names a reason; fails_when=the sentence holds empty parentheses; no_claim=none beyond protects
test('a refusal with an empty message still gives a readable unavailable sentence', () => {
  // Arrange
  const log = newLog()
  // Act
  log.markUnavailable('')
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.equal(
    fact.sentence,
    "Codebook could not observe the page's requests in this editor (no reason was given), so it cannot tell whether the page sent one.",
  )
})

// Value: protects=an unavailable fact names at most 300 characters of the editor's refusal, cut after masking, so its sentence stays within what a saved study accepts whatever the message holds; fails_when=a long refusal makes a sentence the saved observation schema refuses, which would fail the save; no_claim=which refusals real editors give
test('a long refusal is cut to 300 characters in the unavailable sentence, which a saved study accepts', () => {
  // Arrange
  const log = newLog()
  // Act
  log.markUnavailable('x'.repeat(30_000))
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.equal(
    fact.sentence,
    `Codebook could not observe the page's requests in this editor (${'x'.repeat(299)}…), so it cannot tell whether the page sent one.`,
  )
  assert.equal(pageRequestsFactSchema.safeParse(fact).success, true)
})

// Value: protects=the bound the served help states for an unavailable fact ("at most its first 300 characters: a longer line is cut and ends with …"): a refusal line of exactly 300 characters is named whole, and one of 301 is cut to 299 characters and "…", 300 in all; fails_when=the cut is off by one at the bound: a refusal that fits loses its last character to an ellipsis, or a 301-character refusal keeps 301 characters; why_new=the long-refusal test above cuts a 30,000-character refusal, which an off-by-one in the length comparison does not change (Cycle 0167 review named the boundary as untested); seam=none; no_claim=which refusals real editors give
test('a refusal of exactly 300 characters is named whole, and one of 301 characters is cut to 299 and an ellipsis', () => {
  // Arrange
  const fittingLog = newLog()
  const overByOneLog = newLog()
  // Act
  fittingLog.markUnavailable('x'.repeat(300))
  overByOneLog.markUnavailable('x'.repeat(301))
  const sentences = [fittingLog, overByOneLog].map(
    (log) => log.factAt({ pausedAtWallMs: 1_004_000, settled: true }).sentence,
  )
  // Assert
  assert.deepEqual(sentences, [
    `Codebook could not observe the page's requests in this editor (${'x'.repeat(300)}), so it cannot tell whether the page sent one.`,
    `Codebook could not observe the page's requests in this editor (${'x'.repeat(299)}…), so it cannot tell whether the page sent one.`,
  ])
})

// Value: protects=an unavailable fact masks the editor's refusal before it cuts it to 300 characters, so a learner secret that straddles the cut is hidden whole and no fragment of it reaches the saved sentence; fails_when=the refusal is cut first and masked after, so the cut leaves `hun`, a fragment the mask no longer recognizes, in the sentence the study saves; why_new=the long-refusal test above uses no secret, so it cannot tell the two orders apart (Cycle 0167 tests review); seam=none; no_claim=new behavior (it pins the order that held, shown red with a mutant that cuts before it masks) and which refusals real editors give
test('a learner secret that straddles the 300-character cut of a refusal is masked before the cut', () => {
  // Arrange: the secret starts 4 characters before the 299th, so a refusal cut first would end in "hun"
  const log = newLog([(text) => text.replaceAll('hunter2', '[masked]')])
  // Act
  log.markUnavailable(`${'x'.repeat(296)}hunter2 refused Network.enable`)
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.equal(
    fact.sentence,
    `Codebook could not observe the page's requests in this editor (${'x'.repeat(296)}[ma…), so it cannot tell whether the page sent one.`,
  )
  assert.equal(fact.sentence.includes('hun'), false)
})

// Value: protects=an unavailable fact names only the refusal's first line, whatever ends it (a lone carriage return, a next line U+0085, a line separator U+2028, a paragraph separator U+2029, or another control character such as a tab), so its sentence stays on one line in the Study pane, whose selected-observation text keeps line breaks, and the saved schema accepts it; fails_when=the refusal is cut only at "\n", so the rest of the message after one of them reaches the sentence and a study cannot save it; why_new=Cycle 0167 review: a lone "\r" or U+2028 in an editor's refusal reached the saved sentence; seam=none; no_claim=which refusals real editors give
test('a refusal whose first line ends with a carriage return, a Unicode line break or a tab names only that first line', () => {
  // Arrange
  const refusals = [
    'Network.enable was refused\rat Cdp.request (cdp.ts:1)',
    'Network.enable was refused\x85at Cdp.request (cdp.ts:1)',
    'Network.enable was refused\u{2028}at Cdp.request (cdp.ts:1)',
    'Network.enable was refused\u{2029}at Cdp.request (cdp.ts:1)',
    'Network.enable was refused\tat Cdp.request (cdp.ts:1)',
  ]
  // Act
  const facts = refusals.map((refusal) => {
    const log = newLog()
    log.markUnavailable(refusal)
    return log.factAt({ pausedAtWallMs: 1_004_000, settled: true })
  })
  // Assert
  assert.deepEqual(
    facts.map((fact) => fact.sentence),
    refusals.map(
      () =>
        "Codebook could not observe the page's requests in this editor (Network.enable was refused), so it cannot tell whether the page sent one.",
    ),
  )
  assert.deepEqual(
    facts.map((fact) => pageRequestsFactSchema.safeParse(fact).success),
    [true, true, true, true, true],
  )
})

// Value: protects=a listed request names only a status a saved study accepts (a whole number from 100 to 999), so a server's unusual answer never fails a save: 100 and 999 are named, and 1000, 99 or a fraction leaves the request answered without a status; fails_when=the log keeps a status the saved observation schema refuses, or drops a status at either bound (100 or 999) that the schema accepts; no_claim=which statuses real servers send
test('a response status is named from 100 to 999, and any other value leaves the request answered without a status', () => {
  // Arrange
  const log = logAfterOperation1()
  for (const requestId of ['low', 'high', 'over', 'under', 'fraction'])
    log.start(requestEvent({ requestId }))
  // Act
  log.answered('low', 100)
  log.answered('high', 999)
  log.answered('over', 1000)
  log.answered('under', 99)
  log.answered('fraction', 200.5)
  const fact = log.factAt({
    pausedAtWallMs: 1_004_000,
    settled: true,
  })
  // Assert
  assert.deepEqual(
    fact.available && fact.requests.map(({ state, status }) => [state, status]),
    [
      ['answered', 100],
      ['answered', 999],
      ['answered', undefined],
      ['answered', undefined],
      ['answered', undefined],
    ],
  )
  assert.equal(pageRequestsFactSchema.safeParse(fact).success, true)
})
