import assert from 'node:assert/strict'
import test from 'node:test'

import { configuredObservationSchema } from '../configuredStudySchemas'
import { ApiRequestTracker } from '../utils/attributeApiRequest'
import type { TextMasker } from '../utils/keptRequestPathOf'
import { maskEnvValues, maskKnownValues } from '../utils/maskKnownValues'
import { maskLearnerSecretText } from '../utils/maskLearnerSecretText'

import { createOperationsStudy } from './utils/createOperationsStudy'

const PORT = 4100
// Wall time (s) and monotonic base: window 1000 s .. 1010 s.
const WINDOW_START_MS = 1_000_000
const CUTOFF_MS = 1_010_000
const judge = (
  tracker: ApiRequestTracker,
  maskers: readonly TextMasker[] = [],
  learnerSecrets: readonly string[] = [],
) =>
  tracker.attribute({
    windowStartWallMs: WINDOW_START_MS,
    cutoffWallMs: CUTOFF_MS,
    operation: 2,
    title: 'Press',
    maskers,
    learnerSecrets,
  })
const start = (
  tracker: ApiRequestTracker,
  requestId: string,
  wallSeconds: number,
  url = `http://localhost:${PORT}/api/rpc/switch?page=1#x`,
  method = 'POST',
  redirectResponse?: unknown,
): void =>
  tracker.requestWillBeSent({
    requestId,
    timestamp: wallSeconds - 900,
    wallTime: wallSeconds,
    request: { method, url },
    redirectResponse,
  })

test('exactly one open request in the window is attributed by time with its sentence', () => {
  // protects=AC4 attributed row; fails_when=a lone candidate is not attributed or the path keeps its query; no_claim=request body
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1005)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.deepEqual(fact, {
    state: 'attributed',
    method: 'POST',
    path: '/api/rpc/switch',
    operation: 2,
    basis: 'time-window',
    sentence:
      'While the API paused here, the page\'s POST /api/rpc/switch, sent after operation 2 "Press", was the only request waiting for it; Codebook matched it by time and did not read it inside the API.',
  })
})

test('no candidate gives the none fact without claiming a cause', () => {
  // protects=OV-2 none row; fails_when=none names a cause; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.deepEqual(fact, {
    state: 'unattributed',
    reason: 'none',
    count: 0,
    sentence:
      "Codebook observed no request from the page that started in this operation's window and was still open when the API paused, so it cannot say what made the API reach this line.",
  })
})

test('two candidates give the several fact with their count', () => {
  // protects=several row; fails_when=one of two is named; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1005)
  start(tracker, 'b', 1006)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.deepEqual(fact, {
    state: 'unattributed',
    reason: 'several',
    count: 2,
    sentence:
      '2 requests from the page were waiting when the API paused here, so Codebook does not say which one reached this line.',
  })
})

test('an OPTIONS preflight is never a candidate', () => {
  // protects=preflight exclusion; fails_when=OPTIONS makes several; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'p', 1005, undefined, 'OPTIONS')
  start(tracker, 'a', 1005.1)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state, 'attributed')
})

test('requests to another origin or port are ignored', () => {
  // protects=origin filter; fails_when=a foreign request counts; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1005, 'http://example.test:4100/x')
  start(tracker, 'b', 1005, 'http://localhost:4101/x')
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'unattributed' && fact.reason, 'none')
})

test('a request that started before the window or after the cutoff never counts, and the window start is inclusive', () => {
  // protects=window bounds; fails_when=an in-flight session read or a post-pause request counts, or the start is exclusive; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'before', 999.999)
  start(tracker, 'after', 1010.001)
  start(tracker, 'edge', 1000)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state, 'attributed')
})

test('a request that ended before the cutoff is excluded, and a failed one ends too', () => {
  // protects=lifetimes by own timestamps; fails_when=a finished or failed request still waits; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'done', 1002)
  tracker.requestEnded({ requestId: 'done', timestamp: 1003 - 900 })
  start(tracker, 'failed', 1002)
  tracker.requestEnded({ requestId: 'failed', timestamp: 1004 - 900 })
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'unattributed' && fact.reason, 'none')
})

test('a request with no end or an end after the cutoff is counted', () => {
  // protects=open requests wait; fails_when=a later end drops the candidate; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'open', 1002)
  start(tracker, 'late', 1003)
  tracker.requestEnded({ requestId: 'late', timestamp: 1011 - 900 })
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'unattributed' && fact.count, 2)
})

test('an end delivered before its start still excludes a request that ended before the cutoff', () => {
  // protects=OV-1 order independence; fails_when=early end is lost; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  tracker.requestEnded({ requestId: 'a', timestamp: 1003 - 900 })
  start(tracker, 'a', 1002)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'unattributed' && fact.reason, 'none')
})

test('an end delivered after the cutoff but stamped earlier still excludes the request', () => {
  // protects=OV-1 late delivery; fails_when=receipt order keeps a finished request a candidate; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1002)
  judge(tracker) // the pause is judged once before the late end arrives
  tracker.requestEnded({ requestId: 'a', timestamp: 1005 - 900 })
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'unattributed' && fact.reason, 'none')
})

test('a redirected request counts once with its last URL', () => {
  // protects=redirect rule; fails_when=a redirect counts twice or keeps the first URL; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1005, `http://localhost:${PORT}/old`)
  start(tracker, 'a', 1005.01, `http://localhost:${PORT}/new?x=1`, 'GET', {})
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'attributed' && fact.path, '/new')
  assert.equal(fact.state === 'attributed' && fact.method, 'GET')
})

test('127.0.0.1 and [::1] origins are tracked', () => {
  // protects=D29 loopback spellings; fails_when=either spelling is ignored; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1005, `http://127.0.0.1:${PORT}/a`)
  start(tracker, 'b', 1006, `http://[::1]:${PORT}/b`)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'unattributed' && fact.count, 2)
})

test('a path the mask touches leaves nothing of it in the fact and the sentence', () => {
  // protects=redaction (Cycle 0167 ship review pass 3, D19: a path any mask touches reads `/[masked]` whole); fails_when=a raw path leaks, or a part of it is kept as before D19 (`/users/[masked]`); no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1005, `http://localhost:${PORT}/users/secret-id`)
  // Act
  const fact = judge(tracker, [(text) => text.replace('secret-id', '[masked]')])
  // Assert
  assert.equal(fact.state === 'attributed' && fact.path, '/[masked]')
  assert.match(fact.sentence, /POST \/\[masked\],/)
  assert.equal(fact.sentence.includes('users'), false)
})

test('a learner secret the page spelled with lower-case escapes leaves nothing of the path in the fact and the sentence', () => {
  // protects=the saved apiRequest fact never keeps a learner secret that the page put into an API path in a spelling the run's text mask does not know (Cycle 0166 ship review pass 3; Cycle 0167 ship review pass 2 redesign): a path holding an escape is kept as `/[masked]`, in the fact and in its sentence; fails_when=the escaped path is kept, cut at the secret's segment as before the redesign (`/users/[masked]`) or whole, so a part of it reaches the fact that is saved with the study; no_claim=the run passing its live secrets (apiServerRunPauses owns that), a secret a page encodes twice
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1005, `http://localhost:${PORT}/users/caf%c3%a9/rename`)
  // Act
  const fact = judge(tracker, [], ['café'])
  // Assert
  assert.equal(fact.state === 'attributed' && fact.path, '/[masked]')
  assert.match(fact.sentence, /POST \/\[masked\],/)
  assert.equal(fact.sentence.includes('caf'), false)
})

test('an env value the page sends to the API through encodeURIComponent leaves nothing of the path in the fact or its sentence', () => {
  // protects=the saved apiRequest fact hides an env-file value the run's mask knows when the page sends it to the API through `encodeURIComponent` (Cycle 0167 ship review pass 1, outside voice and structured P0; pass 2 redesign): a path holding an escape is kept as `/[masked]`, in the fact and in its sentence; fails_when=the path is judged in a spelling the comparison chose, so `/api/keys/plain%2Fwords%2Bvalue%3D%3D/rename` or a part of it is saved with the study and decodes to the value; why_new=pass 1 kept `/api/keys/[masked]/rename` after decoding the segment; no_claim=which values a launcher loads into the run's mask (the test's mask knows one) and a value the page transforms otherwise than by an encoding
  // Arrange
  const envValue = 'plain/words+value=='
  const tracker = new ApiRequestTracker(PORT)
  start(
    tracker,
    'a',
    1005,
    `http://localhost:${PORT}/api/keys/${encodeURIComponent(envValue)}/rename`,
  )
  // Act
  const fact = judge(tracker, [(text) => maskKnownValues(text, [envValue])])
  // Assert
  assert.equal(fact.state === 'attributed' && fact.path, '/[masked]')
  assert.equal(
    fact.sentence,
    'While the API paused here, the page\'s POST /[masked], sent after operation 2 "Press", was the only request waiting for it; Codebook matched it by time and did not read it inside the API.',
  )
})

/** One API request of the table below: the env-file values the run's mask knows, the secrets the learner typed in an earlier run of the service, the path the page sent and the path the fact keeps. */
type HiddenValueApiPathRow = {
  name: string
  envValues: readonly string[]
  earlierRunSecrets: readonly string[]
  path: string
  keptPath: string
}

test('a hidden value the page sent to the API in a spelling of its own leaves nothing of the path in the fact', () => {
  // protects=the saved apiRequest fact keeps nothing of an API path that holds a value the run hides in a spelling of the page's own (Cycle 0167 ship review pass 2, the confirmed leaks): a form `+` with a lower-case escape, an env value that holds an escape of its own, the legacy `%u` escape, an HTML entity, a shorter value masked inside a longer one that spans segments, and a whole URL sent encoded with its host hidden too each read `/[masked]`; fails_when=the path is compared in the spellings the comparison thought of, so any of the paths reaches the fact, partly or whole; why_new=every row was kept with its value at 835583fbc; no_claim=a value the application rewrites before it sends it, a real API (the tracker is fed by hand)
  // Arrange
  const rows: HiddenValueApiPathRow[] = [
    {
      name: 'an env value sent with a form plus and a lower-case escape',
      envValues: ['blue sky+7'],
      earlierRunSecrets: [],
      path: '/q/blue+sky%2b7',
      keptPath: '/[masked]',
    },
    {
      name: 'an earlier run’s secret sent with a form plus and a lower-case escape',
      envValues: [],
      earlierRunSecrets: ['blue sky+7'],
      path: '/q/blue+sky%2b7',
      keptPath: '/[masked]',
    },
    {
      name: 'an env value that holds an escape of its own',
      envValues: ['alpha%20beta/gamma'],
      earlierRunSecrets: [],
      path: '/q/alpha%20beta%2Fgamma',
      keptPath: '/[masked]',
    },
    {
      name: 'an env value sent with the legacy %u escape',
      envValues: ['ticket-✓x'],
      earlierRunSecrets: [],
      path: '/q/ticket-%u2713x',
      keptPath: '/[masked]',
    },
    {
      name: 'an earlier run’s secret sent with an HTML entity',
      envValues: [],
      earlierRunSecrets: ['rock&roll'],
      path: '/q/rock&amp;roll',
      keptPath: '/[masked]',
    },
    {
      name: 'a shorter env value masked inside a longer one that spans two segments',
      envValues: ['tenant id', 'tenant id/private-token'],
      earlierRunSecrets: [],
      path: '/api/tenant%20id/private-token',
      keptPath: '/[masked]',
    },
    {
      name: 'a whole URL sent encoded, its host and the URL both hidden',
      envValues: ['host.example', 'https://host.example/t/plain-words'],
      earlierRunSecrets: [],
      path: `/go/${encodeURIComponent('https://host.example/t/plain-words')}`,
      keptPath: '/[masked]',
    },
  ]
  // Act
  const kept = rows.map((row) => {
    const tracker = new ApiRequestTracker(PORT)
    start(tracker, 'a', 1005, `http://localhost:${PORT}${row.path}`)
    // Wired as the run wires it: the env-value mask and the learner-secret mask apart, the secrets also read by the cut.
    const fact = judge(
      tracker,
      [
        (text) => maskKnownValues(text, row.envValues),
        (text) => maskLearnerSecretText(text, new Set(row.earlierRunSecrets)),
      ],
      row.earlierRunSecrets,
    )
    return [row.name, fact.state === 'attributed' && fact.path]
  })
  // Assert
  assert.deepEqual(
    kept,
    rows.map((row) => [row.name, row.keptPath]),
  )
})

/** One API request of the table below: the run's masks, each shown the request's original text on its own, the path the page sent and the path the fact keeps. */
type MaskersApiPathRow = {
  name: string
  maskers: readonly TextMasker[]
  path: string
  keptPath: string
}

test('a value one mask hides leaves nothing of the API path in the fact, whatever another mask hides and whether only the whole URL holds it', () => {
  // protects=the saved apiRequest fact keeps nothing of an API path that holds a value the run hides however the run's masks overlap (Cycle 0167 ship review pass 3, the confirmed leaks of the outside voice and the structured review, D19): an env value that is the whole same-origin URL of the request, two masks of which the first hides a value inside a longer value of the second, and two overlapping values in one mask whose longer one is replaced first each read `/[masked]`, in the fact and its sentence; fails_when=the masks are composed one after another so one replacement eats text another hidden value needed, or no mask is shown the absolute URL, so `/hooks/plainvalue`, `/[masked]/invite/ticket-words` or `/abc/[masked]` is saved with the study; why_new=the three rows read those paths at 964be98df; no_claim=a value the application rewrites before it sends it, a real API (the tracker is fed by hand)
  // Arrange
  const rows: MaskersApiPathRow[] = [
    {
      name: 'an env value that is the whole same-origin URL of the request',
      maskers: [
        (text) =>
          maskEnvValues(text, [`http://localhost:${PORT}/hooks/plainvalue`]),
      ],
      path: '/hooks/plainvalue',
      keptPath: '/[masked]',
    },
    {
      name: 'two masks of which the first hides a value inside a longer value of the second',
      maskers: [
        (text) => maskEnvValues(text, ['/api/v1']),
        (text) => maskEnvValues(text, ['/api/v1/invite/ticket-words']),
      ],
      path: '/api/v1/invite/ticket-words',
      keptPath: '/[masked]',
    },
    {
      name: 'two overlapping values in one mask, the longer one replaced first',
      maskers: [
        (text) => maskEnvValues(text, ['abc/tenant', 'tenant/private-words']),
      ],
      path: '/abc/tenant/private-words',
      keptPath: '/[masked]',
    },
  ]
  // Act
  const facts = rows.map((row) => {
    const tracker = new ApiRequestTracker(PORT)
    start(tracker, 'a', 1005, `http://localhost:${PORT}${row.path}`)
    return judge(tracker, row.maskers)
  })
  // Assert
  assert.deepEqual(
    facts.map((fact, index) => [
      rows[index]!.name,
      fact.state === 'attributed' && fact.path,
      fact.sentence.includes('POST /[masked],'),
    ]),
    rows.map((row) => [row.name, row.keptPath, true]),
  )
})

test('any change a mask makes after the API origin leaves nothing of the API path in the fact, and a query no mask changes keeps it', () => {
  // protects=the saved apiRequest fact keeps an API path only when no mask changes anything after the origin (Cycle 0167 final-range check, D21): a query no mask changes keeps the path, while a mask that changes only the query, a value from the path into the query that a longer value lying only in the query is replaced before, and a value from the origin into the path that the longer origin value is replaced before each read `/[masked]`, in the fact and its sentence; fails_when=a change wholly in the query or wholly in the origin keeps the path, so `/dashboard/invoices` is saved with the study although a hidden value ran from it into the query, or from the origin into it; why_new=the rows `a mask that changes only the query`, `a value from the path into the query that a longer value in the query eats` and `a value from the origin into the path that the longer origin value eats` read `/dashboard/invoices` at 5118f9a84; the row `a query no mask changes` pins behavior that already held there and is shown red by a mutant that answers `/[masked]` for every path; no_claim=a value the application rewrites before it sends it, a real API (the tracker is fed by hand)
  // Arrange
  const rows: MaskersApiPathRow[] = [
    {
      name: 'a query no mask changes',
      maskers: [(text) => maskEnvValues(text, ['unrelated-value'])],
      path: '/dashboard/invoices?query=Lee&page=1',
      keptPath: '/dashboard/invoices',
    },
    {
      name: 'a mask that changes only the query',
      maskers: [(text) => maskEnvValues(text, ['page=2&view=full'])],
      path: '/dashboard/invoices?page=2&view=full',
      keptPath: '/[masked]',
    },
    {
      name: 'a value from the path into the query that a longer value in the query eats',
      maskers: [
        (text) =>
          maskEnvValues(text, ['invoices?page=2', 'page=2&view=full-detail']),
      ],
      path: '/dashboard/invoices?page=2&view=full-detail',
      keptPath: '/[masked]',
    },
    {
      name: 'a value from the origin into the path that the longer origin value eats',
      maskers: [
        (text) =>
          maskEnvValues(text, [
            `http://localhost:${PORT}`,
            `host:${PORT}/dashboard`,
          ]),
      ],
      path: '/dashboard/invoices',
      keptPath: '/[masked]',
    },
  ]
  // Act
  const facts = rows.map((row) => {
    const tracker = new ApiRequestTracker(PORT)
    start(tracker, 'a', 1005, `http://localhost:${PORT}${row.path}`)
    return judge(tracker, row.maskers)
  })
  // Assert
  assert.deepEqual(
    facts.map((fact, index) => [
      rows[index]!.name,
      fact.state === 'attributed' && fact.path,
      fact.sentence.includes(`POST ${rows[index]!.keptPath},`),
    ]),
    rows.map((row) => [row.name, row.keptPath, true]),
  )
})

test('the tracker keeps at most its limit, dropping the oldest finished request first', () => {
  // protects=bounded memory; fails_when=an open request is dropped before a finished one; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT, 2)
  start(tracker, 'finished', 1001)
  tracker.requestEnded({ requestId: 'finished', timestamp: 1011 - 900 })
  start(tracker, 'open1', 1002)
  start(tracker, 'open2', 1003)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'unattributed' && fact.count, 2)
})

test('a 2048-character API path is kept whole and a 3000-character one keeps nothing of it, in the fact and the sentence', () => {
  // protects=R2 a long API path keeps the saved study valid, and a path over the bound is never shown to a mask (Cycle 0167 ship review pass 2 redesign): a path of exactly 2048 characters is kept whole, a longer one reads `/[masked]`; fails_when=the path is longer than 2048, a longer path is cut to its first characters and an ellipsis as before the redesign, or the sentence names another path; no_claim=masking
  // Arrange
  const atTheBound = new ApiRequestTracker(PORT)
  start(atTheBound, 'a', 1005, `http://localhost:${PORT}/${'a'.repeat(2047)}`)
  const pastTheBound = new ApiRequestTracker(PORT)
  start(pastTheBound, 'b', 1005, `http://localhost:${PORT}/${'a'.repeat(2999)}`)
  // Act
  const facts = [judge(atTheBound), judge(pastTheBound)]
  // Assert
  assert.deepEqual(
    facts.map((fact) => fact.state === 'attributed' && fact.path),
    [`/${'a'.repeat(2047)}`, '/[masked]'],
  )
  assert.match(facts[1]!.sentence, /POST \/\[masked\],/)
})

test('an API path that starts with a masked value reads /[masked] with its leading slash, so the saved apiRequest fact parses', () => {
  // protects=the saved apiRequest fact of an apiServer run never loses its path's leading "/" to the run's mask (an `.env` value `VITE_API_BASE=/api/v1` of the API or the app, or a whole path such as `/graphql`), so the study of that run still saves (Cycle 0167 review: the same failure as pageRequests, older than that cycle; ship review pass 3, D19: a path any mask touches reads `/[masked]` whole); fails_when=the fact keeps `[masked]/invoices` or `[masked]`, which the saved observation schema refuses, keeps a part of the path as before D19 (`/[masked]/invoices`), or the sentence names another path than the fact; no_claim=which values a launcher loads into the run's mask (the test's mask knows two values) and the format rules of a saved apiRequest (studyFormat19.test.ts)
  // Arrange
  const mask = (text: string) =>
    text.replaceAll('/api/v1', '[masked]').replaceAll('/graphql', '[masked]')
  const invoices = new ApiRequestTracker(PORT)
  start(invoices, 'a', 1005, `http://localhost:${PORT}/api/v1/invoices`)
  const graphql = new ApiRequestTracker(PORT)
  start(graphql, 'b', 1005, `http://localhost:${PORT}/graphql`)
  const observation = createOperationsStudy().observations[0]!
  // Act
  const facts = [judge(invoices, [mask]), judge(graphql, [mask])]
  // Assert
  assert.deepEqual(
    facts.map((fact) => fact.state === 'attributed' && fact.path),
    ['/[masked]', '/[masked]'],
  )
  assert.match(facts[0]!.sentence, /POST \/\[masked\],/)
  assert.match(facts[1]!.sentence, /POST \/\[masked\],/)
  assert.deepEqual(
    facts.map(
      (fact) =>
        configuredObservationSchema.safeParse({
          ...observation,
          apiRequest: fact,
        }).success,
    ),
    [true, true],
  )
})

test('a request redirected away from the API origin stops being a candidate', () => {
  // protects=C1 redirect away; fails_when=a request that left the API origin still waits for the API; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1005)
  start(tracker, 'a', 1005.5, 'http://example.test/login', 'GET', {})
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'unattributed' && fact.reason, 'none')
})

test('a request redirected within the API origin is judged by the hop time, URL and method current at the cutoff', () => {
  // protects=C1 redirect hop; fails_when=the first hop time, URL or method is used for the cutoff; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 999, `http://localhost:${PORT}/first`, 'POST')
  start(tracker, 'a', 1005, `http://localhost:${PORT}/second`, 'GET', {})
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'attributed' && fact.path, '/second')
  assert.equal(fact.state === 'attributed' && fact.method, 'GET')
})

test('a request redirected into the API origin from another origin is an API request from that hop', () => {
  // protects=C1 redirect into the API from elsewhere; fails_when=the entering hop is dropped; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 999, 'http://example.test/start', 'GET')
  start(tracker, 'a', 1005, `http://localhost:${PORT}/api/in`, 'GET', {})
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'attributed' && fact.path, '/api/in')
})

test('a method that is a valid HTTP token keeps the fact, upper-cased', () => {
  // protects=C2 method grammar; fails_when=a token with a dot is refused or kept lower-case; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  start(tracker, 'a', 1005, undefined, 'm.search')
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'attributed' && fact.method, 'M.SEARCH')
})

test('an over-long method is counted but never named: alone it gives none, with another request it gives several', () => {
  // protects=C2 unkeepable method; fails_when=an unsavable method is written in an attributed fact or not counted; no_claim=none
  // Arrange
  const alone = new ApiRequestTracker(PORT)
  start(alone, 'a', 1005, undefined, 'X'.repeat(17))
  const withOther = new ApiRequestTracker(PORT)
  start(withOther, 'a', 1005, undefined, 'X'.repeat(17))
  start(withOther, 'b', 1006)
  // Act
  const lone = judge(alone)
  const pair = judge(withOther)
  // Assert
  assert.deepEqual(lone.state === 'unattributed' && [lone.reason, lone.count], [
    'none',
    0,
  ])
  assert.deepEqual(pair.state === 'unattributed' && [pair.reason, pair.count], [
    'several',
    2,
  ])
})

test('an in-window request dropped at the limit makes a lone remaining candidate several', () => {
  // protects=C3 eviction; fails_when=a dropped in-window request leaves a false attributed fact; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT, 1)
  start(tracker, 'dropped', 1002)
  start(tracker, 'kept', 1003)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.deepEqual(fact.state === 'unattributed' && [fact.reason, fact.count], [
    'several',
    2,
  ])
})

test('a request dropped at the limit that ended before the cutoff does not block attribution', () => {
  // protects=C3 eviction precision; fails_when=any dropped request refuses uniqueness; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT, 1)
  start(tracker, 'done', 1002)
  tracker.requestEnded({ requestId: 'done', timestamp: 1003 - 900 })
  start(tracker, 'kept', 1004)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state, 'attributed')
})

test('ends of requests that started outside the API origin do not push out an early end of an API request', () => {
  // protects=C3 early-end bound; fails_when=other requests evict a needed early end; no_claim=none
  // Arrange
  const tracker = new ApiRequestTracker(PORT)
  tracker.requestEnded({ requestId: 'api', timestamp: 1003 - 900 })
  for (let index = 0; index < 400; index += 1) {
    start(tracker, `other${index}`, 1001, 'http://example.test/x')
    tracker.requestEnded({ requestId: `other${index}`, timestamp: 1002 - 900 })
  }
  start(tracker, 'api', 1002)
  // Act
  const fact = judge(tracker)
  // Assert
  assert.equal(fact.state === 'unattributed' && fact.reason, 'none')
})
