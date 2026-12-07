import assert from 'node:assert/strict'
import { test } from 'node:test'

import { configuredObservationSchema } from '../configuredStudySchemas'

import { createOperationsStudy } from './utils/createOperationsStudy'

/** A request the page sent and the application answered, as a pause's `pageRequests` fact lists it. */
const ANSWERED = {
  method: 'POST',
  path: '/dashboard/invoices',
  type: 'fetch',
  sentAfterMs: 418,
  state: 'answered',
  status: 200,
}

/**
 * Builds an observable `pageRequests` fact of a browser pause with the given requests.
 * @param requests - The listed requests.
 * @returns A fact of the `available: true` shape, with a sentence of plain words.
 * @example listed([]).requests // => []
 */
function listed(requests: unknown[]): Record<string, unknown> {
  return {
    available: true,
    sinceOperation: 1,
    requests,
    omitted: 0,
    settled: true,
    basis: 'observed',
    sentence: 'Between operation 1 and this pause, Codebook observed requests.',
  }
}

/**
 * Parses a saved observation of the shared operations study holding a `pageRequests` fact, with the strict observation schema a saved study is read with.
 * @param fact - The fact to put on the observation.
 * @returns `accepted` when the schema keeps the observation, `refused` when it refuses it.
 * @example verdictOf(listed([])) // => 'accepted'
 */
function verdictOf(fact: unknown): 'accepted' | 'refused' {
  const observation = createOperationsStudy().observations[0]!
  return configuredObservationSchema.safeParse({
    ...observation,
    pageRequests: fact,
  }).success
    ? 'accepted'
    : 'refused'
}

// Value: protects=AC 2 a saved observation keeps the pause's pageRequests fact key for key in both shapes: requests in each of the three states (an answer of the browser's cache with where it came from), an empty list, more requests than listed with an unconfirmed list, and a page whose requests cannot be observed; fails_when=the strict observation schema refuses the key, either shape, or one of the states, or the parsed observation drops or changes a field of the fact; no_claim=which facts a run produces (pageRequestsRun.test.ts) or the study format the fact needs (studyFormat26Rules.test.ts)
test('a saved observation keeps a pageRequests fact of either shape key for key', () => {
  // Arrange
  const facts = [
    {
      ...listed([
        {
          method: 'GET',
          path: '/dashboard/invoices',
          type: 'document',
          sentAfterMs: 0,
          state: 'unanswered',
        },
        { ...ANSWERED, answeredBy: 'browser-cache' },
        {
          method: 'DELETE',
          path: '/api/invoices/7',
          type: 'xhr',
          sentAfterMs: 940,
          state: 'failed',
        },
      ]),
      omitted: 3,
      settled: false,
    },
    listed([]),
    {
      available: false,
      basis: 'observed',
      sentence:
        "Codebook could not observe the page's requests in this editor (Network domain is not available), so it cannot tell whether the page sent one.",
    },
  ]
  const observation = createOperationsStudy().observations[0]!
  // Act
  const saved = facts.map(
    (fact) =>
      configuredObservationSchema.parse({ ...observation, pageRequests: fact })
        .pageRequests,
  )
  // Assert
  assert.deepEqual(saved, facts)
})

// Value: protects=AC 5 a saved fact lists at most the eight requests the page request log keeps for a window; fails_when=the schema accepts a ninth listed request, or refuses eight; no_claim=the log's own bound (pageRequestLog.test.ts)
test('a saved pageRequests fact lists at most eight requests', () => {
  // Arrange
  const eight = Array.from({ length: 8 }, () => ANSWERED)
  const nine = Array.from({ length: 9 }, () => ANSWERED)
  // Act
  const verdicts = [verdictOf(listed(eight)), verdictOf(listed(nine))]
  // Assert
  assert.deepEqual(verdicts, ['accepted', 'refused'])
})

// Value: protects=AC 5 a saved request path is a pathname that starts with "/" within 2,048 characters, never a query, a fragment or a control character, so a saved study cannot carry a search text or a token from a URL, nor a line break; fails_when=the schema accepts a path with "?", "#" or a control character, one without its leading "/", or one longer than 2,048 characters, or refuses one of exactly 2,048; no_claim=where the producer cuts and masks a path (pageRequestLog.test.ts)
test('a saved request path starts with a slash and holds no query, fragment or control character, within 2,048 characters', () => {
  // Arrange
  const paths = [
    `/${'a'.repeat(2_047)}`,
    `/${'a'.repeat(2_048)}`,
    '/search?q=1',
    '/search#results',
    'search',
    '/search\nresults',
  ]
  // Act
  const verdicts = paths.map((path) =>
    verdictOf(listed([{ ...ANSWERED, path }])),
  )
  // Assert
  assert.deepEqual(verdicts, [
    'accepted',
    'refused',
    'refused',
    'refused',
    'refused',
    'refused',
  ])
})

// Value: protects=AC 5 each listed request keeps only the values the log can produce: a status from 100 to 999 and only with an answer, an upper-case method of at most 16 characters, a document, xhr or fetch type, one of three states, one of two answer sources and whole non-negative milliseconds, and no other key in the request or the fact; fails_when=the schema accepts a status with state unanswered or failed, a status outside 100 to 999 or a fraction, a lower-case or 17-character method, another type, state or source, negative or fractional numbers (omitted included), another basis or an extra key; no_claim=the wording of the refusal
test('a saved request names a status only with an answer and keeps every value within the bounds the log produces', () => {
  // Arrange
  const accepted = [
    { ...ANSWERED, status: 100 },
    { ...ANSWERED, status: 999, answeredBy: 'service-worker' },
    { ...ANSWERED, method: 'PROPFINDPROPFIND' },
  ]
  const refused = [
    { ...ANSWERED, state: 'unanswered' },
    { ...ANSWERED, state: 'failed' },
    { ...ANSWERED, status: 99 },
    { ...ANSWERED, status: 1000 },
    { ...ANSWERED, status: 200.5 },
    { ...ANSWERED, method: 'post' },
    { ...ANSWERED, method: 'PROPFINDPROPFINDX' },
    { ...ANSWERED, type: 'script' },
    { ...ANSWERED, state: 'pending' },
    { ...ANSWERED, answeredBy: 'network' },
    { ...ANSWERED, sentAfterMs: -1 },
    { ...ANSWERED, sentAfterMs: 1.5 },
    { ...ANSWERED, query: 'q=1' },
  ]
  const refusedFacts = [
    { ...listed([]), sinceOperation: -1 },
    { ...listed([]), omitted: -1 },
    { ...listed([]), omitted: 0.5 },
    { ...listed([]), basis: 'inferred' },
    { ...listed([]), headers: {} },
    { available: false, basis: 'observed', sentence: 'x', requests: [] },
  ]
  // Act
  const verdicts = [
    ...accepted.map((request) => verdictOf(listed([request]))),
    ...refused.map((request) => verdictOf(listed([request]))),
    ...refusedFacts.map(verdictOf),
  ]
  // Assert
  assert.deepEqual(verdicts, [
    'accepted',
    'accepted',
    'accepted',
    ...refused.map(() => 'refused'),
    ...refusedFacts.map(() => 'refused'),
  ])
})

// Value: protects=AC 5 a saved sentence is at most 20,000 characters, above the 8,192 of other saved texts so eight long paths fit, and never empty; fails_when=the sentence bound is 8,192 (a long-path page fails its save), above 20,000, or an empty sentence is accepted; no_claim=the longest sentence the log can produce (studyFormat26.test.ts)
test('a saved pageRequests sentence holds up to 20,000 characters and is never empty', () => {
  // Arrange
  const sentences = ['x'.repeat(20_000), 'x'.repeat(20_001), '']
  // Act
  const verdicts = sentences.flatMap((sentence) => [
    verdictOf({ ...listed([]), sentence }),
    verdictOf({ available: false, basis: 'observed', sentence }),
  ])
  // Assert
  assert.deepEqual(verdicts, [
    'accepted',
    'accepted',
    'refused',
    'refused',
    'refused',
    'refused',
  ])
})

// Value: protects=a saved pageRequests sentence is one line without control characters, in both shapes of the fact, so a study edited by hand cannot add a line to the Study pane's selected-observation text, which keeps line breaks (Cycle 0167 review); fails_when=the schema accepts a sentence with a line feed, a lone carriage return, a next line U+0085, a line separator U+2028, a paragraph separator U+2029 or a tab; no_claim=that the log never writes one (pageRequestLog.test.ts pins the refusal's first line)
test('a saved pageRequests sentence with a line break or another control character is refused', () => {
  // Arrange
  const sentences = [
    'Between operation 1 and this pause, Codebook observed requests.',
    'x\nRecorded observation · 2.00 s · pause verified',
    'x\rRecorded observation',
    'x\x85Recorded observation',
    'x\u{2028}Recorded observation',
    'x\u{2029}Recorded observation',
    'x\tRecorded observation',
  ]
  // Act
  const verdicts = sentences.map((sentence) => [
    verdictOf({ ...listed([]), sentence }),
    verdictOf({ available: false, basis: 'observed', sentence }),
  ])
  // Assert
  assert.deepEqual(verdicts, [
    ['accepted', 'accepted'],
    ['refused', 'refused'],
    ['refused', 'refused'],
    ['refused', 'refused'],
    ['refused', 'refused'],
    ['refused', 'refused'],
    ['refused', 'refused'],
  ])
})
