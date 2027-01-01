import assert from 'node:assert/strict'
import { test } from 'node:test'

import { missedTurbopackStopWords } from '../utils/missedTurbopackStopWords'
import { unprovenHitWords } from '../utils/unprovenHitWords'

const PAGE = [
  'export async function generateStaticParams() {',
  "  return [{ name: 'tea' }]",
  '}',
  '',
  'export default async function Guide({ params }) {',
  '  const { name } = await params',
  '  return name',
  '}',
].join('\n')

/** What a run knows of a server stop at line 6 of the page above that nothing reached. */
const MISSED: Parameters<typeof missedTurbopackStopWords>[0] = {
  stop: {
    participant: 'server',
    source: {
      path: 'app/guide/[name]/page.tsx',
      hash: '0'.repeat(64),
      line: 6,
      column: 1,
    },
  },
  sourceText: PAGE,
  operationIndex: 2,
  isPlaced: false,
  isLoaded: false,
  wentOnBefore: false,
  hits: 0,
  unproven: new Map(),
}

// Value: protects=the learner reads which of the causes the run has seen, and none that it has not; fails_when=a stop that was placed reads as one whose file never came, or the other way round
test('a missed stop says whether its file was loaded and its line placed', () => {
  // Act
  const words = [
    missedTurbopackStopWords({ ...MISSED, isPlaced: true, isLoaded: true }),
    missedTurbopackStopWords({ ...MISSED, isLoaded: true }),
    missedTurbopackStopWords(MISSED),
    missedTurbopackStopWords({ ...MISSED, isLoaded: undefined }),
    missedTurbopackStopWords({
      ...MISSED,
      stop: { ...MISSED.stop, participant: 'browser' },
    }),
  ]

  // Assert
  assert.deepEqual(words, [
    [
      'The debugger had placed the stop in what Next built, and no run of its line was seen.',
    ],
    ['The server loaded the file, and the debugger found no code at the line.'],
    [
      'The server loaded no script with this file after operation 2, and the debugger found no code of the line in those from before.',
    ],
    [
      'The debugger found no code of the line in the scripts that the server loaded.',
    ],
    [
      'The debugger found no code of the line in the scripts that the page loaded.',
    ],
  ])
})

// Value: protects=the learner is not told that a line did not run when the run itself let the server go on without the breakpoint; fails_when=the words of a stop that stood there in time are used
test('a stop that was placed after the server had gone on says that its line may have run', () => {
  // Act
  const words = missedTurbopackStopWords({
    ...MISSED,
    isPlaced: true,
    isLoaded: true,
    wentOnBefore: true,
  })

  // Assert
  assert.deepEqual(words, [
    'The server went on from a script with this file before the debugger had placed the stop there, so the line may have run unseen: start the run once more.',
  ])
})

// Value: protects=a question about generateStaticParams is not answered with a guess: Next runs it in a process that nobody watches; fails_when=the learner reads that nothing ran the line; seam=measured with Next 16.5.3, 2026-12-31
test('a missed stop in generateStaticParams says that Next runs it in a process of its own', () => {
  // Act
  const inside = missedTurbopackStopWords({
    ...MISSED,
    stop: {
      ...MISSED.stop,
      source: { ...MISSED.stop.source, line: 2 },
    },
  })

  // Assert
  assert.deepEqual(inside, [
    'Next runs generateStaticParams in a process of its own, which a run does not watch: declare the stop in the page, which gets the values as params.',
  ])
})

// Value: protects=the same question in the Pages Router, where the values arrive in another function; fails_when=the learner is sent from one declaration to the next, each of which misses the line; seam=measured with Next 16.5.3, 2027-01-01
test('a missed stop in getStaticPaths names getStaticProps, which gets the values', () => {
  // Act
  const inside = missedTurbopackStopWords({
    ...MISSED,
    sourceText:
      'export async function getStaticPaths() {\n  return { paths: [], fallback: true }\n}\n',
    stop: {
      ...MISSED.stop,
      source: { ...MISSED.stop.source, line: 2 },
    },
  })

  // Assert
  assert.deepEqual(inside, [
    'Next runs getStaticPaths in a process of its own, which a run does not watch: declare the stop in getStaticProps, which gets the values as params.',
  ])
})

// Value: protects=a stop whose breakpoint paused and did not count says so with the reason, not that its line never ran; fails_when=the hits are told as other pages', or two reasons of one meaning are told twice
test('hits without a proof are told once for each meaning, with their number', () => {
  // Act
  const words = missedTurbopackStopWords({
    ...MISSED,
    isPlaced: true,
    hits: 6,
    unproven: new Map([
      ['hot-update', 2],
      ['source-changed', 1],
      ['caller-unknown', 1],
    ]),
  })

  // Assert
  assert.deepEqual(words, [
    'Codebook let its breakpoint go on 3 times (hot-update, source-changed). The file changed during the run, and a new run shows the new code.',
    'Codebook let its breakpoint go on 1 time (caller-unknown). Nothing that Next keeps beside a request tells that the line ran for the drawing of a page, a Server Action or a route handler.',
  ])
})

// Value: protects=a stop that was let go on for another page alone is told by the sentence for that; fails_when=the learner reads beside it that nothing ran the line
test('a stop with hits for another page alone gets no sentence about its proof', () => {
  // Act
  const words = missedTurbopackStopWords({ ...MISSED, hits: 1 })

  // Assert
  assert.deepEqual(words, [])
  assert.deepEqual(unprovenHitWords(new Map()), [])
})

// Value: protects=a stop of the page load is told by that load; fails_when=the learner reads of an operation 0 that nobody sent
test('a missed stop of the page load speaks of the load, not of an operation', () => {
  // Act
  const words = missedTurbopackStopWords({ ...MISSED, operationIndex: 0 })

  // Assert
  assert.deepEqual(words, [
    'The server loaded no script with this file while the page loaded, and the debugger found no code of the line in those from before.',
  ])
})

// Value: protects=code that ran only as a file was loaded, or in a timer it started: the learner reads why it did not count and where the stop pauses; fails_when=the sentence names no way out, or says of five runs that the line ran once
test('a line that ran only as a file was loaded is told with where to declare the stop', () => {
  // Act
  const words = unprovenHitWords(new Map([['module-loading', 5]]))

  // Assert
  assert.deepEqual(words, [
    'Codebook let its breakpoint go on 5 times (module-loading). The line ran as a file was loaded, or in a timer or callback that a file started then, and not for a page or a Server Action: declare the stop inside the component or function that runs on every render.',
  ])
})
