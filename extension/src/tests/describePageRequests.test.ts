import assert from 'node:assert/strict'
import test from 'node:test'

import { describePageRequests } from '../utils/describePageRequests'
import type { PageRequest } from '../utils/pageRequestsFact'

const unanswered: PageRequest = {
  method: 'GET',
  path: '/dashboard/invoices',
  type: 'fetch',
  sentAfterMs: 312,
  state: 'unanswered',
}
const answered: PageRequest = {
  method: 'POST',
  path: '/dashboard/invoices',
  type: 'xhr',
  sentAfterMs: 418,
  state: 'answered',
  status: 200,
}

// Value: protects=at a stop before sending, the sentence says that no request was observed between the operation's input and the pause, and never that none was sent; fails_when=the sentence claims none was sent, drops the operation number or the pause; no_claim=that the page really sent nothing
test('a window with no listed request says that none was observed between the operation input and the pause', () => {
  // Arrange
  const fact = {
    available: true as const,
    sinceOperation: 1,
    requests: [],
    omitted: 0,
    settled: true,
  }
  // Act
  const sentence = describePageRequests(fact)
  // Assert
  assert.equal(
    sentence,
    "No request of the page to the application was observed between operation 1's input and this pause.",
  )
})

// Value: protects=the entry load window (window 0) is worded from the start of the entry load, not from an operation that does not exist; fails_when=the sentence reads operation 0's input; no_claim=none beyond protects
test('the entry load window with no listed request counts from the start of the entry load', () => {
  // Arrange
  const fact = {
    available: true as const,
    sinceOperation: 0,
    requests: [],
    omitted: 0,
    settled: true,
  }
  // Act
  const sentence = describePageRequests(fact)
  // Assert
  assert.equal(
    sentence,
    'No request of the page to the application was observed between the start of the entry load and this pause.',
  )
})

// Value: protects=the server stop after the page's request names each observed request with its method, path, delay and end state, and an answered one only as far as Codebook observed it: its status arrived, while its body may still be streaming (Cycle 0166 review, OCR lens 4); fails_when=a request is left out, a state is worded another way (an answered request reads `answered 200`, which the chat relays as a completed request), or the count or separator changes; no_claim=that the paused code sent these requests
test('two listed requests are named with their delay and their no answer yet and status received states', () => {
  // Arrange
  const fact = {
    available: true as const,
    sinceOperation: 1,
    requests: [unanswered, answered],
    omitted: 0,
    settled: true,
  }
  // Act
  const sentence = describePageRequests(fact)
  // Assert
  assert.equal(
    sentence,
    "Between operation 1's input and this pause, Codebook observed the page send 2 requests to the application: GET /dashboard/invoices (312 ms after the input, no answer yet); POST /dashboard/invoices (418 ms after the input, status 200 received).",
  )
})

// Value: protects=one request reads `1 request` and a failed request reads `failed or cancelled`, since a failed load also covers a request the page cancelled (Cycle 0166 review, OCR lens 4); fails_when=the count reads `1 requests`, a failed request is worded as unanswered or answered, or it reads `failed` alone; no_claim=the wording the Issue's examples do not spell out is this module's own choice
test('one failed request reads 1 request and failed or cancelled', () => {
  // Arrange
  const fact = {
    available: true as const,
    sinceOperation: 2,
    requests: [{ ...unanswered, state: 'failed' as const }],
    omitted: 0,
    settled: true,
  }
  // Act
  const sentence = describePageRequests(fact)
  // Assert
  assert.equal(
    sentence,
    "Between operation 2's input and this pause, Codebook observed the page send 1 request to the application: GET /dashboard/invoices (312 ms after the input, failed or cancelled).",
  )
})

// Value: protects=requests of the entry load window are timed from the start of the entry load; fails_when=the delay of an entry load request reads `after the input`; no_claim=the wording the Issue's examples do not spell out is this module's own choice
test('listed requests of the entry load window are timed from the start of the entry load', () => {
  // Arrange
  const fact = {
    available: true as const,
    sinceOperation: 0,
    requests: [{ ...answered, method: 'GET', sentAfterMs: 12 }],
    omitted: 0,
    settled: true,
  }
  // Act
  const sentence = describePageRequests(fact)
  // Assert
  assert.equal(
    sentence,
    'Between the start of the entry load and this pause, Codebook observed the page send 1 request to the application: GET /dashboard/invoices (12 ms after the start of the entry load, status 200 received).',
  )
})

// Value: protects=requests past the first eight are said to be unlisted, with the count, so the list is not read as complete; fails_when=the omitted count is dropped or its plural is wrong; no_claim=which requests were omitted
test('omitted requests end the sentence with how many are not listed', () => {
  // Arrange
  const base = {
    available: true as const,
    sinceOperation: 1,
    requests: [unanswered],
    settled: true,
  }
  // Act
  const several = describePageRequests({ ...base, omitted: 3 })
  const one = describePageRequests({ ...base, omitted: 1 })
  // Assert
  assert.deepEqual(
    [several, one],
    [
      "Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET /dashboard/invoices (312 ms after the input, no answer yet). 3 more requests of this window are not listed.",
      "Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET /dashboard/invoices (312 ms after the input, no answer yet). 1 more request of this window is not listed.",
    ],
  )
})

// Value: protects=a list the page's connection did not confirm in time says that it may be incomplete, whether it holds requests or not, so the agent does not read an empty list as a stop before sending; fails_when=an unsettled fact words as a settled one; no_claim=whether a request is really missing
test('a list that was not confirmed in time says it may be incomplete', () => {
  // Arrange
  const empty = {
    available: true as const,
    sinceOperation: 1,
    requests: [],
    omitted: 0,
    settled: false,
  }
  const listed = { ...empty, requests: [unanswered], omitted: 2 }
  // Act
  const emptySentence = describePageRequests(empty)
  const listedSentence = describePageRequests(listed)
  // Assert
  assert.deepEqual(
    [emptySentence, listedSentence],
    [
      "No request of the page to the application was observed between operation 1's input and this pause. The page's connection did not confirm in time, so this list may be incomplete.",
      "Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET /dashboard/invoices (312 ms after the input, no answer yet). 2 more requests of this window are not listed. The page's connection did not confirm in time, so this list may be incomplete.",
    ],
  )
})

// Value: protects=a page whose requests cannot be observed says so with the refusal's first line and never claims that none was observed; fails_when=the unavailable sentence reads like an empty list; no_claim=the refusal's masking (the caller masks it)
test('an unobservable page says why and that it cannot tell whether a request was sent', () => {
  // Arrange
  const fact = { available: false as const, reason: 'Network domain refused' }
  // Act
  const sentence = describePageRequests(fact)
  // Assert
  assert.equal(
    sentence,
    "Codebook could not observe the page's requests in this editor (Network domain refused), so it cannot tell whether the page sent one.",
  )
})

// Value: protects=an answered request that carries no status still says that a status arrived and never prints `status undefined received`; fails_when=the sentence prints undefined; no_claim=the log always gives an answered request its status
test('an answered request without a status reads status received', () => {
  // Arrange
  const { status: _status, ...withoutStatus } = answered
  const fact = {
    available: true as const,
    sinceOperation: 1,
    requests: [withoutStatus],
    omitted: 0,
    settled: true,
  }
  // Act
  const sentence = describePageRequests(fact)
  // Assert
  assert.equal(
    sentence,
    "Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: POST /dashboard/invoices (418 ms after the input, status received).",
  )
})

// Value: protects=a request the browser's cache or a service worker answered is worded as such, so the chat never relays it as the server's answer (Cycle 0166 ship review, outside voice High, structured P1); fails_when=the sentence reads `status 200 received` alone for either, as for an answer from the network; no_claim=that the source was read right from the browser's events (the log and run tests own that)
test('an answer of the browser’s cache or a service worker reads status received from the browser’s cache or from a service worker', () => {
  // Arrange
  const fact = {
    available: true as const,
    sinceOperation: 1,
    requests: [
      { ...answered, answeredBy: 'browser-cache' as const },
      { ...answered, method: 'GET', answeredBy: 'service-worker' as const },
    ],
    omitted: 0,
    settled: true,
  }
  // Act
  const sentence = describePageRequests(fact)
  // Assert
  assert.equal(
    sentence,
    "Between operation 1's input and this pause, Codebook observed the page send 2 requests to the application: POST /dashboard/invoices (418 ms after the input, status 200 received from the browser's cache); GET /dashboard/invoices (418 ms after the input, status 200 received from a service worker).",
  )
})
