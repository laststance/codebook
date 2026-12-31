import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ConfiguredRuntimeView } from '../runtime'
import { describePreparationStep } from '../utils/describePreparationStep'
import { waitOfRun } from '../utils/waitOfRun'

// Value: protects=the learner reads what a start waits for, and "it compiles" only while the server owes an answer and says so; fails_when=a step gets the words of another one, a compile is named that nobody saw, or a plain page is said to wait for a server; no_claim=when each step is reached (the tests of each run hold that)
test('each step of a start says what it waits for', () => {
  // Arrange
  const server = 'waiting for the server to answer the entry page'
  const page = 'loading the entry page'

  // Act
  const words = [
    describePreparationStep(server, '/shop'),
    describePreparationStep(server, '/shop', { isCompiling: false }),
    describePreparationStep(server, '/shop', { isCompiling: true }),
    describePreparationStep(server, '/shop', undefined, true),
    describePreparationStep(page, '/shop'),
    describePreparationStep(page, '/shop', { isCompiling: true }),
    describePreparationStep('starting react-scripts', '/', {
      isCompiling: true,
    }),
    describePreparationStep('starting react-scripts', '/'),
    describePreparationStep('reading the route manifests', '/', {
      isCompiling: true,
    }),
  ]

  // Assert
  assert.deepEqual(words, [
    'The development server is starting.',
    'The development server has not answered /shop yet.',
    'The development server has not answered /shop yet; its output says that it compiles.',
    'Codebook is serving the page.',
    'The browser is loading /shop.',
    'The development server has not answered /shop yet; its output says that it compiles.',
    'The development server is compiling the application.',
    'The development server is starting.',
    'Codebook is reading which file of the project serves the page.',
  ])
})

/** A run on its way to its page, with what a test adds to it. */
const runWith = (facts: Partial<ConfiguredRuntimeView>) =>
  ({
    preparationWait: {
      text: 'The development server is starting.',
      startedAtMs: 1_000,
    },
    ...facts,
  }) as ConfiguredRuntimeView

// Value: protects=a learner whose editor asks them something, or whose window stands behind another one, reads that and not that a server starts; fails_when=the words of the server stand there while the run waits for the learner; no_claim=that the editor asks
test('a run that waits for the learner, a build or the window says so in place of the server', () => {
  // Act
  const words = [
    runWith({}),
    runWith({ libraryPhase: 'confirming' }),
    runWith({
      libraryPhase: 'building',
      library: { package: 'tiny-store' },
    } as Partial<ConfiguredRuntimeView>),
    runWith({ awaitsWindow: true }),
  ].map((run) => waitOfRun(500, true, run))

  // Assert
  assert.deepEqual(words, [
    { text: 'The development server is starting.', startedAtMs: 1_000 },
    {
      text: 'The editor asks whether this run may start; it goes on after the answer.',
      startedAtMs: 1_000,
    },
    { text: 'Building tiny-store for the Example…', startedAtMs: 1_000 },
    {
      text: 'Waiting for the editor window of this project to come to the front, because the editor shows the application only there.',
      startedAtMs: 1_000,
    },
  ])
})

// Value: protects=the first seconds of a start, before its declaration was read, and a run that is over: the first says what is done, the second nothing; fails_when=an ended run still waits; no_claim=none
test('a start whose declaration is not read yet is checked, and an ended one waits for nothing', () => {
  // Act
  const waits = [
    waitOfRun(500, true, undefined),
    waitOfRun(500, false, undefined),
    waitOfRun(
      500,
      false,
      runWith({ preparationWait: undefined, awaitsWindow: true }),
    ),
  ]

  // Assert
  assert.deepEqual(waits, [
    { text: 'Codebook is checking the project.', startedAtMs: 500 },
    undefined,
    undefined,
  ])
})
