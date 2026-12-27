import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import {
  captureProcessOutput,
  type ProcessOutputEvent,
} from '../utils/captureProcessOutput'
import { maskLearnerSecretText } from '../utils/maskLearnerSecretText'
import type { CauseRoots } from '../utils/sanitizeCause'

/** Lets every queued stream callback run, so written text reaches the capture before the next step. */
async function flushStreams(): Promise<void> {
  for (let round = 0; round < 3; round++)
    await new Promise<void>((resolve) => setImmediate(resolve))
}

/**
 * Starts the capture of a server whose run hides values, with timers the test fires by hand.
 * @param secrets - The values the run knows; a test adds one when the answer names it.
 * @param privateRoots - The folders the run hides, for a test that prints one.
 * @returns The capture and, in `shown`, what it gave out: each text as `channel: text`, and each report by its name.
 */
function orderedCapture(secrets: Set<string>, privateRoots?: CauseRoots) {
  const streams = { stdout: new PassThrough(), stderr: new PassThrough() }
  const startedAt = process.hrtime.bigint()
  const events: ProcessOutputEvent[] = []
  const shown: string[] = []
  const withheld: number[] = []
  const timers = new Set<() => void>()
  const run = { isAnswerAwaited: false }
  const capture = captureProcessOutput(streams, {
    startedAt,
    ...(privateRoots ? { privateRoots } : {}),
    keepsArrivalOrder: true,
    onOutput: (event) => {
      events.push(event)
      shown.push(`${event.channel}: ${event.text}`)
    },
    pendingLimitBytes: 1_048_576,
    overflowMessage: 'test capture failed: output outpaced its delivery.',
    failurePrefix: 'test capture failed',
    scheduleRootRelease: (callback) => {
      timers.add(callback)
      return () => timers.delete(callback)
    },
    knownValues: {
      mask: (text) => maskLearnerSecretText(text, secrets),
      holdback: () => (run.isAnswerAwaited ? Number.POSITIVE_INFINITY : 40),
      forms: () => [...secrets],
      onWithheld: (bytes) => withheld.push(bytes),
    },
  })
  return {
    capture,
    events,
    shown,
    withheld,
    run,
    elapsedMs: () => Number(process.hrtime.bigint() - startedAt) / 1_000_000,
    /** Writes without a wait, for a server that prints fast; {@link settle} lets all of it arrive. */
    write: (channel: 'stdout' | 'stderr', text: string): void =>
      void streams[channel].write(text),
    settle: flushStreams,
    print: async (
      channel: 'stdout' | 'stderr',
      text: string,
    ): Promise<void> => {
      streams[channel].write(text)
      await flushStreams()
    },
    report: (name: string): void =>
      capture.reportInOrder(() => shown.push(name)),
    /** Ends the second that each text may hold up what came after it. */
    passSecond: async (): Promise<void> => {
      // The next text's timer is set once the one before it has fired.
      while (timers.size > 0) {
        const [fire] = timers
        timers.delete(fire!)
        fire!()
      }
      await flushStreams()
    },
    end: async (): Promise<void> => {
      streams.stdout.end()
      streams.stderr.end()
      await flushStreams()
      await capture.settled()
    },
  }
}

// protects=the order and the times of a server's own log while the run waits for the answer that names a value to mask; fails_when=one channel is given out before the other, or a line takes the time it was let go at; no_claim=the saved history (nodeServerCarriedValues.test.ts)
test('lines printed on both channels in turn before an answer keep their order and the time they arrived at', async () => {
  // Arrange
  const secrets = new Set<string>()
  const server = orderedCapture(secrets)
  server.run.isAnswerAwaited = true
  const arrivals: { from: number; to: number }[] = []
  for (const [channel, text] of [
    ['stdout', '1 opens the cart k7Q2xW9bL4\n'],
    ['stderr', '2 the stock is low\n'],
    ['stdout', '3 saves the cart\n'],
    ['stderr', '4 cannot save k7Q2xW9bL4\n'],
  ] as const) {
    const from = server.elapsedMs()
    await server.print(channel, text)
    arrivals.push({ from, to: server.elapsedMs() })
  }
  server.report('the answer')
  const beforeTheAnswerNamedIt = [...server.shown]

  // Act
  secrets.add('k7Q2xW9bL4')
  server.run.isAnswerAwaited = false
  server.capture.releaseHeld()
  await server.passSecond()

  // Assert
  assert.deepEqual(beforeTheAnswerNamedIt, [])
  assert.deepEqual(server.shown, [
    'stdout: 1 opens the cart [masked]\n',
    'stderr: 2 the stock is low\n',
    'stdout: 3 saves the cart\n',
    'stderr: 4 cannot save [masked]\n',
    'the answer',
  ])
  assert.deepEqual(
    server.events.map(({ sequence }) => sequence),
    [1, 2, 3, 4],
  )
  for (const [index, { from, to }] of arrivals.entries()) {
    const { elapsedMs } = server.events[index]!
    assert.ok(from <= elapsedMs && elapsedMs <= to, `line ${index + 1}`)
  }
})

for (const [channel, other] of [
  ['stdout', 'stderr'],
  ['stderr', 'stdout'],
] as const) {
  // protects=a value the server prints in two writes, whichever channel it uses; fails_when=a part of it is shown, or its mask moves behind the line the other channel printed between the two; no_claim=a value nobody knows yet
  test(`a secret printed on ${channel} in two parts is masked where its first part stood, before the line ${other} printed between them`, async () => {
    // Arrange
    const server = orderedCapture(new Set(['hunter2-secret']))

    // Act
    await server.print(channel, 'signs in with hunter2-')
    await server.print(other, 'the clock is late\n')
    await server.print(channel, 'secret and goes on\n')
    await server.passSecond()

    // Assert
    assert.deepEqual(server.shown, [
      `${channel}: signs in with [masked]`,
      `${other}: the clock is late\n`,
      `${channel}:  and goes on\n`,
    ])
  })
}

// protects=whole lines that wait beside the beginning of a value on their own channel; fails_when=the mask over that beginning pulls the last line in front of what the other channel printed before it; no_claim=a value cut within one line
test('a line that ends in the beginning of a secret keeps its place behind the lines before it', async () => {
  // Arrange
  const server = orderedCapture(new Set(['hunter2-secret']))
  await server.print('stdout', 'saves the cart\n')
  await server.print('stderr', 'the clock is late\n')
  await server.print('stdout', 'signs in with hunter2-')

  // Act
  await server.passSecond()
  await server.end()

  // Assert
  assert.deepEqual(server.shown, [
    'stdout: saves the cart\n',
    'stderr: the clock is late\n',
    'stdout: signs in with ',
    'stdout: [masked]',
  ])
})

// protects=the answer and the lines behind a value that never becomes whole: they wait one second for it, not for ever; fails_when=they stay unsaved, the value's first part is shown, or its late second part is; no_claim=the real timer's second (fired by hand)
test('a secret whose second part does not come within a second is masked, and the answer behind it goes on', async () => {
  // Arrange
  const server = orderedCapture(new Set(['hunter2-secret']))
  await server.print('stdout', 'signs in with hunter2-')
  server.report('the answer')
  const withinTheSecond = [...server.shown]

  // Act
  await server.passSecond()
  const afterTheSecond = [...server.shown]
  await server.print('stdout', 'secret at last\n')
  await server.end()

  // Assert
  assert.deepEqual(withinTheSecond, [])
  assert.deepEqual(afterTheSecond, [
    'stdout: signs in with [masked]',
    'the answer',
  ])
  assert.deepEqual(server.shown, [
    'stdout: signs in with [masked]',
    'the answer',
    'stdout:  at last\n',
  ])
})

// protects=a word that may be the beginning of a key nobody declared: it can neither be shown nor added to the past later; fails_when=the beginning is shown, the rest of the word appears behind the answer, or the withheld bytes are not reported; no_claim=a word that is complete
test('an unfinished word that holds up an answer for a second reads [masked] for good', async () => {
  // Arrange
  const server = orderedCapture(new Set(['hunter2-secret']))
  await server.print('stdout', 'uses ghp_abcd')
  server.report('the answer')

  // Act
  await server.passSecond()
  await server.print('stdout', 'efghijklmnopqrstuvwxyz and goes on\n')
  await server.end()

  // Assert
  assert.deepEqual(server.shown, [
    'stdout: uses [masked]',
    'the answer',
    'stdout:  and goes on\n',
  ])
  assert.deepEqual(server.withheld, [8])
})

// protects=a progress line that a server finishes much later: nothing waits behind it, so nothing has to be withheld; fails_when=the word reads [masked], or takes the time at which it was finished; no_claim=a word something waits behind
test('an unfinished word that holds up nothing is shown whole, at the time it arrived', async () => {
  // Arrange
  const server = orderedCapture(new Set(['hunter2-secret']))
  await server.print('stdout', 'listens on 41')
  const arrivedBy = server.elapsedMs()
  await server.passSecond()

  // Act
  await server.print('stdout', '00\n')
  await server.end()

  // Assert
  assert.deepEqual(server.shown, ['stdout: listens on ', 'stdout: 4100\n'])
  assert.ok(server.events[1]!.elapsedMs <= arrivedBy)
  assert.deepEqual(server.withheld, [])
})

// protects=what a server printed for an answer that never came, which may hold a session nobody named: the learner reads that something is missing, and where; fails_when=any of it is shown, a value that goes on behind the withheld text shows its rest, or the gap is silent; no_claim=which requests drop their output (nodeServerSignInRun.test.ts)
test('output withheld for an answer that never came leaves a mask in each place, and the rest of a cut value stays hidden', async () => {
  // Arrange
  const server = orderedCapture(new Set())
  server.run.isAnswerAwaited = true
  await server.print('stdout', 'made the session\n')
  await server.print('stdout', 'k7Q2xW\n')
  server.report('the stop')
  await server.print('stderr', 'new session k7Q2')

  // Act
  server.run.isAnswerAwaited = false
  server.capture.dropHeld()
  await server.print('stderr', 'xW9bL4 is lost\n')
  await server.end()

  // Assert
  assert.deepEqual(server.shown, [
    'stdout: [masked]\n',
    'the stop',
    'stderr: [masked]',
    'stderr:  is lost\n',
  ])
  assert.deepEqual(server.withheld, [40])
})

// protects=the editor's memory, and the capture itself, while a talkative server waits for a slow answer; fails_when=the text is kept without bound, or the capture fails when all of it is let go at once; no_claim=how a server run words its cut
test('more output than an answer may hold back is withheld on both channels, and what follows is shown', async () => {
  // Arrange
  const server = orderedCapture(new Set())
  server.run.isAnswerAwaited = true
  const line = `${'x'.repeat(1_023)}\n`

  // Act
  for (let round = 0; round < 10; round++) {
    await server.print('stdout', line.repeat(60))
    await server.print('stderr', line.repeat(60))
  }
  server.run.isAnswerAwaited = false
  server.capture.releaseHeld()
  await server.print('stdout', 'after the answer\n')
  await server.end()

  // Assert
  assert.equal(server.capture.failure(), undefined)
  assert.deepEqual(server.withheld, [1_105_920])
  assert.deepEqual(server.shown.slice(0, 2), [
    'stdout: [masked]\n',
    'stderr: [masked]\n',
  ])
  assert.equal(server.shown.at(-1), 'stdout: after the answer\n')
})

// protects=the room a live run has for its events, after a long wait for an answer; fails_when=every write of a talkative server becomes an event of its own, or lines printed apart lose their own times; no_claim=the history's entries (heldServerHistory.test.ts)
test('lines printed together while an answer is awaited become one event at the time of the first', async () => {
  // Arrange
  const server = orderedCapture(new Set())
  server.run.isAnswerAwaited = true
  for (let line = 1; line <= 20; line++)
    await server.print('stdout', `line ${line}\n`)
  const printedBy = server.elapsedMs()
  // Longer than the 50 ms within which texts count as printed together.
  await new Promise((resolve) => setTimeout(resolve, 80))
  await server.print('stdout', 'a line of its own\n')

  // Act
  server.run.isAnswerAwaited = false
  server.capture.releaseHeld()
  await server.passSecond()

  // Assert
  assert.equal(server.shown.at(-1), 'stdout: a line of its own\n')
  assert.equal(
    server.events
      .slice(0, -1)
      .map(({ text }) => text)
      .join(''),
    Array.from({ length: 20 }, (_, index) => `line ${index + 1}\n`).join(''),
  )
  assert.ok(server.events.length < 20, `${server.events.length} events`)
  assert.ok(server.events[0]!.elapsedMs <= printedBy)
  assert.ok(server.events.at(-1)!.elapsedMs > printedBy)
})

// protects=a run whose server prints megabytes on one channel right behind an unfinished word of the other; fails_when=the capture fails because all that waited is let go at once, or a line of it is missing; no_claim=a delivery that itself is slow
test('three megabytes behind an unfinished word of the other channel are all shown and fail no capture', async () => {
  // Arrange
  const server = orderedCapture(new Set(['hunter2-secret']))
  const line = `${'x'.repeat(1_023)}\n`
  await server.print('stdout', 'compiling')

  // Act
  for (let round = 0; round < 48; round++)
    await server.print('stderr', line.repeat(64))
  await server.end()

  // Assert
  assert.equal(server.capture.failure(), undefined)
  assert.equal(server.shown[0], 'stdout: [masked]')
  assert.equal(
    server.events
      .filter(({ channel }) => channel === 'stderr')
      .reduce((bytes, { text }) => bytes + text.length, 0),
    3_145_728,
  )
})

// Value: protects=a word, and a color code, that a pipe hands over in two parts: both stand where they began; fails_when=the line that the other channel printed between the parts stands inside the word, or the terminal shows half a code as letters; why_new=each part went out alone, so a session that a later answer named was saved in two readable halves; seam=manual streams; no_claim=which values are hidden
test('a word that arrives in two parts is shown whole where it began, before the line the other channel printed between them', async () => {
  // Arrange
  const server = orderedCapture(new Set(['hunter2-secret']))

  // Act
  await server.print('stdout', 'made session k7Q2xW')
  await server.print('stderr', 'the clock is late\n')
  await server.print('stdout', '9bL4 for ada \u001b[3')
  await server.print('stderr', 'still late\n')
  await server.print('stdout', '2msaved\u001b[0m\n')
  await server.end()

  // Assert
  assert.deepEqual(server.shown, [
    'stdout: made session k7Q2xW9bL4',
    'stderr: the clock is late\n',
    'stdout:  for ada \u001b[32msaved\u001b[0m',
    'stderr: still late\n',
    'stdout: \n',
  ])
})

// Value: protects=an error the learner has to see: it is shown within the second it may wait, whatever stands unfinished on the other channel; fails_when=it stays unseen until the server prints more, answers or ends; why_new=a line shorter than the longest hidden value waited in its own stage, and only the front of the queue has a time limit; seam=manual timers; no_claim=the real second
test('a short error is shown although the other channel ended in an unfinished word and the server then stays silent', async () => {
  // Arrange
  const server = orderedCapture(new Set(['hunter2-secret']))
  await server.print('stdout', 'bye')
  await server.passSecond()

  // Act
  await server.print('stderr', 'cannot save\n')
  await server.passSecond()

  // Assert
  assert.deepEqual(server.shown, ['stdout: [masked]', 'stderr: cannot save\n'])
})

// Value: protects=the colors of the learner's terminal, and the meaning of a mask; fails_when=a color code behind the line end reads [masked], or it is lost and the terminal goes on in red; why_new=whatever could not be judged within a second was given up as if it were a word; seam=manual timers; no_claim=codes that are no control sequence
test('a color code that ends a line of the server hides nothing: it is shown, and no mask stands for it', async () => {
  // Arrange
  const server = orderedCapture(new Set(['hunter2-secret']))
  await server.print('stderr', '\u001b[31mcannot save\n\u001b[0m')
  server.report('the answer')

  // Act
  await server.passSecond()
  await server.print('stderr', 'goes on\n')
  await server.print('stderr', 'uses \u001b[31mghp_abcd\u001b[0m')
  server.report('the next answer')
  await server.passSecond()
  await server.end()

  // Assert
  assert.deepEqual(server.shown, [
    'stderr: \u001b[31mcannot save\n\u001b[0m',
    'the answer',
    'stderr: goes on\n',
    'stderr: uses [masked]\u001b[31m\u001b[0m',
    'the next answer',
  ])
  assert.deepEqual(server.withheld, [8])
})

// Value: protects=the lines around output that was withheld: what is shown behind it stands on the line it was printed on; fails_when=the rest of a line begins a line of its own, a whole line sticks to the mask before it, or a second mask stands for the same gap; why_new=the mask took its line end from the first text it stands for; seam=none; no_claim=what is withheld
test('a mask over several texts ends its line as the last of them did', async () => {
  // Arrange
  const server = orderedCapture(new Set())
  server.run.isAnswerAwaited = true
  await server.print('stdout', 'made the session\n')
  await server.print('stderr', 'warns')
  await server.print('stdout', 'saves the ')
  await server.print('stderr', ' twice\n')

  // Act
  server.run.isAnswerAwaited = false
  server.capture.dropHeld()
  await server.print('stdout', 'cart\n')
  await server.print('stderr', 'goes on\n')
  await server.end()

  // Assert
  assert.deepEqual(server.shown, [
    'stdout: [masked]',
    'stderr: [masked]\n',
    'stdout: cart\n',
    'stderr: goes on\n',
  ])
})

// Value: protects=the log of a request that prints a line for each query: all of it is shown with its answer; fails_when=lines that are far below the megabyte a run may hold back are withheld for their number; why_new=each write counted as a text of its own, so 10,000 of them dropped everything that waited; seam=none; no_claim=lines the two channels print in turn
test('twenty thousand short lines printed while an answer is awaited are all shown once it is there', async () => {
  // Arrange
  const server = orderedCapture(new Set())
  server.run.isAnswerAwaited = true
  const lines = Array.from({ length: 20_000 }, (_, line) => `query ${line}\n`)
  for (const line of lines) server.write('stdout', line)
  await server.settle()

  // Act
  server.run.isAnswerAwaited = false
  server.capture.releaseHeld()
  await server.end()

  // Assert
  assert.deepEqual(server.withheld, [])
  assert.equal(server.events.map(({ text }) => text).join(''), lines.join(''))
  assert.equal(server.capture.failure(), undefined)
})

// Value: protects=what a server says before it dies, which is what a learner wants to read most; fails_when=its last words read [masked] because its pipes ended before the run learned that no answer comes; why_new=the end of a pipe withheld whatever waited, although the run shows such output (12 of 12 real servers); seam=manual streams; no_claim=a run that signs in, which withholds it
test('the last words of a server that dies during an awaited answer are shown once the run stops waiting for that answer', async () => {
  // Arrange
  const server = orderedCapture(new Set())
  server.run.isAnswerAwaited = true
  await server.print('stderr', 'Error: no database\n')
  await server.print('stderr', '    at handler (app.js:3)')
  await server.end()
  const beforeTheRunKnew = [...server.shown]

  // Act
  server.run.isAnswerAwaited = false
  server.capture.releaseHeld()

  // Assert
  assert.deepEqual(beforeTheRunKnew, [])
  assert.equal(
    server.capture.tail(),
    'Error: no database\n    at handler (app.js:3)',
  )
  assert.deepEqual(server.withheld, [])
})

for (const [joint, before, during, shown] of [
  ['the label before it', 'starting:', 'FAKEvalue123\n', '[masked]\n'],
  [
    'a private folder cut by the wait',
    'in /Users/a',
    'da/FAKEvalue123 and FAKEvalue123\n',
    'in [masked]\n',
  ],
  [
    'a known value cut by the wait',
    'pw hunter2-',
    'secretFAKEvalue123 is FAKEvalue123\n',
    'pw [masked]\n',
  ],
  [
    'a color code cut by the wait',
    'ok \u001b[3',
    '2mFAKEvalue123\u001b[0m\n',
    'ok [masked]\n',
  ],
  [
    'a cookie line that began before it',
    'saved\nCookie: theme=dark;',
    ' made=FAKEvalue123\nand FAKEvalue123\n',
    'saved\n[masked]\n',
  ],
  [
    'a word longer than a stage holds',
    `ready ${'x'.repeat(8_200)}`,
    `FAKEvalue123${'y'.repeat(9_000)} FAKEvalue123\n`,
    'ready [masked]\n',
  ],
] as const)
  // Value: protects=a session that a failed sign-in leaves behind: nobody learned it, so its output is withheld, and no text that is shown takes a part of it along; fails_when=the session stands behind the text printed before the wait; why_new=a word that began before the wait drew the withheld text into the output, and a mask or a folder across the two could too; seam=manual streams; no_claim=output that arrives after the run gave it up
  test(`output withheld for a sign-in that failed does not join what was shown before it: ${joint}`, async () => {
    // Arrange
    const server = orderedCapture(new Set(['hunter2-secret']), {
      storage: [],
      home: ['/Users/ada'],
    })
    await server.print('stdout', before)
    server.run.isAnswerAwaited = true
    await server.print('stdout', during)

    // Act
    server.run.isAnswerAwaited = false
    server.capture.dropHeld()
    await server.passSecond()
    await server.end()

    // Assert
    assert.equal(server.events.map(({ text }) => text).join(''), shown)
  })

// Value: protects=the same session when the run gives its output up in another way: the server dies first, or prints more than a wait may hold; fails_when=either way still joins it to the label before the wait; why_new=both ways end in the same drop, the end of a pipe with stages that give out all they hold; seam=manual streams; no_claim=how much a wait may hold
test('output withheld because the server died, or printed too much, does not join the label before it either', async () => {
  // Arrange
  const died = orderedCapture(new Set())
  const talkative = orderedCapture(new Set())
  for (const server of [died, talkative]) {
    await server.print('stdout', 'starting:')
    server.run.isAnswerAwaited = true
    await server.print('stdout', 'FAKEvalue123\n')
  }

  // Act
  await died.end()
  died.run.isAnswerAwaited = false
  died.capture.dropHeld()
  await talkative.print('stderr', 'z '.repeat(600_000))
  talkative.run.isAnswerAwaited = false
  talkative.capture.releaseHeld()
  await talkative.end()

  // Assert
  assert.deepEqual(died.shown, ['stdout: [masked]\n'])
  assert.deepEqual(talkative.shown, ['stdout: [masked]\n', 'stderr: [masked]'])
})

for (const keepsArrivalOrder of [false, true])
  // protects=every run without a value to hide (servers, scripts, tests, Rust, Swift): its output is shown as before, at once and byte for byte; fails_when=a text waits for the other channel, a word is given up, a timer is set, or the events are cut elsewhere; no_claim=a run that hides values
  test(`a run without values to hide shows each text at once as each channel gets ready${keepsArrivalOrder ? ', also when it asks for the order of arrival' : ''}`, async () => {
    // Arrange
    const streams = { stdout: new PassThrough(), stderr: new PassThrough() }
    const shown: string[] = []
    let timers = 0
    const capture = captureProcessOutput(streams, {
      startedAt: process.hrtime.bigint(),
      keepsArrivalOrder,
      onOutput: ({ channel, text }) => {
        shown.push(`${channel}: ${text}`)
      },
      pendingLimitBytes: 1_048_576,
      overflowMessage: 'unused',
      failurePrefix: 'test capture failed',
      privateRoots: { storage: [], home: ['/Users/ada'] },
      scheduleRootRelease: () => {
        timers++
        return () => undefined
      },
    })
    const print = async (
      channel: 'stdout' | 'stderr',
      text: string,
    ): Promise<string[]> => {
      streams[channel].write(text)
      await flushStreams()
      return shown.splice(0)
    }

    // Act
    const shownByEach = [
      await print('stdout', 'listens on 41'),
      await print('stderr', 'warns\n'),
      await print('stdout', '00 in /Users/ada/app\n'),
      await print('stderr', 'uses ghp_abcdefghij'),
      await print('stdout', 'next '),
      await print('stderr', 'klmnopqrstuvwxyz\n'),
    ]
    let isReported = false
    capture.reportInOrder(() => (isReported = true))

    // Assert
    assert.deepEqual(shownByEach, [
      ['stdout: listens on '],
      ['stderr: warns\n'],
      ['stdout: 4100 in ~/app\n'],
      ['stderr: uses '],
      ['stdout: next '],
      ['stderr: [masked]\n'],
    ])
    assert.equal(timers, 0)
    assert.equal(isReported, true)
  })
