import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ServerReplayModel } from '../utils/buildServerReplayModel'
import { endedWell } from '../utils/endedWell'

type Run = Parameters<typeof endedWell>[0]
type RunEnd = Extract<ServerReplayModel['terminal'], { type: 'end' }>

/** A run without a request that was recorded whole and ended as given. */
const runThatEnded = (end: Partial<RunEnd>): Run => ({
  status: 'complete',
  events: [],
  // Only the fields that say how the run ended are read.
  terminal: { type: 'end', sequence: 9, elapsedMs: 900, ...end } as RunEnd,
  endedBeforeAnswer: false,
})

/** A server that answered its one request with this status. */
const serverThatAnswered = (status: number): Run => ({
  status: 'complete',
  events: [],
  terminal: {
    type: 'response',
    sequence: 4,
    elapsedMs: 400,
    status,
  } as Extract<ServerReplayModel['terminal'], { type: 'response' }>,
  endedBeforeAnswer: false,
})

const rustVerdict = (outcome: 'passed' | 'failed' | 'ignored') =>
  runThatEnded({
    kind: 'exited',
    verdict: { outcome, exitCode: 0 },
  } as Partial<RunEnd>)

// protects=the learner of a run that went as planned, whose summary starts with the explanation; fails_when=a passed test, an expected exit code or an answer the server gave is told as a failure before it.
for (const [name, run] of [
  [
    'a script that exited with code 0',
    runThatEnded({ kind: 'exited', exitCode: 0 }),
  ],
  ['a Rust test that passed', rustVerdict('passed')],
  [
    'a Swift test program that came to its test and exited with code 0',
    runThatEnded({
      kind: 'exited',
      result: { exitCode: 0, testReached: true, testLines: [] },
    }),
  ],
  [
    'a Bash script that ended with the exit code it declares',
    runThatEnded({
      kind: 'exited',
      result: { exitCode: 2, expectedExitCode: 2 },
    }),
  ],
  [
    'a PHP test that was to fail and failed',
    runThatEnded({
      kind: 'exited',
      result: { exitCode: 1, expectedExitCode: 1 },
    }),
  ],
  ['a server that answered 201', serverThatAnswered(201)],
  ['a server that answered 503', serverThatAnswered(503)],
] as const)
  test(`the status of ${name} waits below the explanation`, () => {
    // Act
    const isWell = endedWell(run)

    // Assert
    assert.equal(isWell, true)
  })

// protects=the learner who would read an explanation without knowing that its run failed or was not recorded whole; fails_when=one of these runs counts as one that went as planned.
for (const [name, run] of [
  [
    'a script that exited with code 1',
    runThatEnded({ kind: 'exited', exitCode: 1 }),
  ],
  ['a script whose exit code is unknown', runThatEnded({ kind: 'exited' })],
  ['a script Codebook stopped', runThatEnded({ kind: 'stopped' })],
  ['a Rust test that failed', rustVerdict('failed')],
  ['a Rust test that was ignored', rustVerdict('ignored')],
  [
    'a Swift test program that never came to its test',
    runThatEnded({
      kind: 'exited',
      result: { exitCode: 0, testReached: false, testLines: [] },
    }),
  ],
  [
    'a Bash script that ended with another exit code than it declares',
    runThatEnded({
      kind: 'exited',
      result: { exitCode: 0, expectedExitCode: 2 },
    }),
  ],
  [
    'a PHP test that failed',
    runThatEnded({
      kind: 'exited',
      result: { exitCode: 1, expectedExitCode: 0 },
    }),
  ],
  [
    'a server whose capture is partial',
    { ...serverThatAnswered(200), status: 'partial' },
  ],
  [
    'a run whose history has no end',
    { ...serverThatAnswered(200), terminal: undefined },
  ],
  [
    'a server that ended before it had answered every request',
    { ...serverThatAnswered(200), endedBeforeAnswer: true },
  ],
  [
    'a server that exited by itself',
    { ...serverThatAnswered(200), earlyEnd: 'the server exited (exit code 1)' },
  ],
  [
    'a server one of whose requests failed',
    {
      ...serverThatAnswered(200),
      events: [
        { type: 'request-failed', sequence: 3 },
      ] as unknown as Run['events'],
    },
  ],
] as const)
  test(`the status of ${name} is told before the explanation`, () => {
    // Act
    const isWell = endedWell(run)

    // Assert
    assert.equal(isWell, false)
  })
