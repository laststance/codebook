import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { NodeServerHistorySink } from '../nodeServerHistorySink'
import { HeldServerHistory } from '../utils/heldServerHistory'

import { defer } from './utils/defer'
import { runMasks } from './utils/runMasks'

// protects=a server that prints without end while the run waits for the answer that gives a token: the editor's memory stays bounded and the request, its failure and their order are still saved; fails_when=every line waits, or a report behind the bound is lost with the output; no_claim=how the saved history words its cut
test('a chatty server fills no memory while an answer is awaited, and what else the run recorded is still saved', () => {
  // Arrange
  const saved: string[] = []
  let savedOutputChars = 0
  const sink = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (...input: unknown[]): void => {
        if (name === 'output') savedOutputChars += String(input[2]).length
        if (saved.at(-1) !== name) saved.push(String(name))
      },
  })
  const history = new HeldServerHistory(sink, runMasks())
  const oneMebibyte = 'x'.repeat(1_048_576)

  // Act
  history.markRequestSent(1, 1)
  for (let line = 0; line < 64; line += 1)
    history.output(2 + line, 'stdout', oneMebibyte)
  history.failRequest(80, 'REQUEST_FAILED', 'The connection broke.')
  const savedBeforeTheAnswer = [...saved]
  history.release()
  history.output(90, 'stdout', 'after the answer')

  // Assert
  assert.deepEqual(savedBeforeTheAnswer, [])
  assert.deepEqual(saved, [
    'markRequestSent',
    'output',
    'failRequest',
    'output',
  ])
  // Five of the 64 lines: more than a history keeps, so it says that it was cut.
  assert.equal(savedOutputChars, 5 * 1_048_576 + 'after the answer'.length)
})

/** A history in front of a sink that keeps each report's name with its time and, for output, its text. */
function timedReports(
  secrets: ReadonlySet<string> = new Set(),
  whenWritten: () => Promise<void> = () => Promise.resolve(),
) {
  const reports: { name: string; elapsedMs: number; text?: string }[] = []
  const sink = new Proxy({} as NodeServerHistorySink, {
    get: (_target, name) => {
      if (name === 'whenWritten') return whenWritten
      return (elapsedMs: number, _channel: unknown, text: unknown): void => {
        reports.push({
          name: String(name),
          elapsedMs,
          ...(name === 'output' ? { text: String(text) } : {}),
        })
      }
    },
  })
  const history = new HeldServerHistory(sink, runMasks(secrets))
  return { history, reports }
}

// protects=the save of a run that logged a line each half second while it waited for an answer: a history is sealed within 10 s, and every entry takes about 10 ms; fails_when=a thousand lines become a thousand entries, a line is lost or moves to the other side of a request, or a line stands at a time before the first of its neighbours; no_claim=the seal's own time on a given disk
test('a thousand log lines that waited are saved as few entries, in their order and near their own time', () => {
  // Arrange
  const { history, reports } = timedReports()
  for (let line = 0; line < 1_000; line += 1)
    history.output(line * 500, 'stdout', `line ${line}\n`)
  history.markRequestSent(500_000, 1)
  history.output(500_100, 'stdout', 'after the request\n')

  // Act
  history.release()

  // Assert
  const outputs = reports.filter(({ name }) => name === 'output')
  assert.ok(outputs.length <= 201, `${outputs.length} entries`)
  assert.deepEqual(
    outputs.flatMap(({ text }) => text?.match(/\d+/g) ?? []).map(Number),
    Array.from({ length: 1_000 }, (_, line) => line),
  )
  assert.equal(reports.at(-2)?.name, 'markRequestSent')
  assert.equal(reports.at(-1)?.text, 'after the request\n')
  // Each entry stands at the time of its first line, and its last one is at most 10 s later.
  for (const { elapsedMs, text } of outputs.slice(0, -1)) {
    const lines = (text?.match(/\d+/g) ?? []).map(Number)
    assert.equal(lines[0]! * 500, elapsedMs)
    assert.ok(lines.at(-1)! * 500 - elapsedMs <= 12_800)
  }
})

// protects=the order in which a server printed an error and what came after it; fails_when=lines of the two channels stand in another order than they were printed, a run that prints on both in turn writes more entries than the seal has time for, or lines are left out without a word; no_claim=lines the two channels print in one moment
test('lines that two channels wrote in turn stay in the order they were printed, and what is too much is cut as at the output budget', () => {
  // Arrange
  const { history, reports } = timedReports()
  for (let line = 0; line < 1_000; line += 1)
    history.output(
      line * 500,
      line % 2 === 0 ? 'stdout' : 'stderr',
      `line ${line}\n`,
    )
  history.markRequestSent(500_000, 1)

  // Act
  history.release()

  // Assert
  const outputs = reports.filter(({ name }) => name === 'output')
  assert.deepEqual(
    outputs.slice(0, 200).map(({ text }) => text),
    Array.from({ length: 200 }, (_, line) => `line ${line}\n`),
  )
  assert.equal(outputs.length, 200)
  // The history's own cut, so its replay reads partial.
  assert.deepEqual(reports.slice(200), [
    { name: 'cutOutput', elapsedMs: 100_000 },
    { name: 'markRequestSent', elapsedMs: 500_000 },
  ])
})

// protects=the times of an ordinary server's few log lines; fails_when=lines that were printed a second apart are saved as one; no_claim=lines printed within 50 ms, which every history joins
test('a few log lines that waited keep their own times', () => {
  // Arrange
  const { history, reports } = timedReports()
  history.output(10, 'stdout', 'listening\n')
  history.output(1_010, 'stdout', 'request\n')
  history.output(1_015, 'stderr', 'warning\n')

  // Act
  history.release()

  // Assert
  assert.deepEqual(reports, [
    { name: 'output', elapsedMs: 10, text: 'listening\n' },
    { name: 'output', elapsedMs: 1_010, text: 'request\n' },
    { name: 'output', elapsedMs: 1_015, text: 'warning\n' },
  ])
})

// protects=an answer whose stop is still being read when the run ends: the sink waits for that stop and writes the answer in any case; fails_when=the answer is written ahead of the stop, or stays behind with the held history; no_claim=how the sink orders the two
test('an answer whose stop is still being read when the run ends is handed on with its wait', async () => {
  // Arrange
  const waits: (Promise<void> | undefined)[] = []
  const sink = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (_elapsedMs: number, _response: unknown, after?: Promise<void>): void => {
        if (name === 'response') waits.push(after)
      },
  })
  const history = new HeldServerHistory(sink, runMasks())
  let isStopRead = false
  let endRead = (): void => undefined
  const stopIsRead = new Promise<void>((resolve) => {
    endRead = resolve
  }).then(() => {
    isStopRead = true
  })
  history.response(
    60,
    { status: 200, body: '', bodyBytes: 0, readCut: false, elapsedMs: 50 },
    stopIsRead,
    1,
  )

  // Act
  history.release()
  const handedOn = waits.length
  const readOnceWritten = waits[0]?.then(() => isStopRead)
  endRead()

  // Assert
  assert.equal(handedOn, 1)
  assert.equal(await readOnceWritten, true)
})

// Value: protects=a session that a request printed before the answer that names it: no part of it stands in the saved replay; fails_when=one half of it is saved because a chunk, an event of 4,096 characters, a stop or the other channel's line stands between the two; why_new=each saved chunk was masked for itself, so neither half was recognized; seam=none; no_claim=a value that no answer names
test('a value that a later answer names is hidden in the saved output, also when it lies across two chunks', () => {
  // Arrange
  const secrets = new Set<string>()
  const { history, reports } = timedReports(secrets)
  const longLine = 'x'.repeat(4_089)
  history.output(10, 'stdout', 'made session k7Q2xW')
  history.output(12, 'stderr', 'the clock is late\n')
  history.markRequestSent(14, 1)
  history.output(16, 'stdout', '9bL4 for ada\n')
  history.output(200, 'stdout', `${longLine} k7Q2xW`)
  history.output(201, 'stdout', '9bL4 again\n')

  // Act
  secrets.add('k7Q2xW9bL4')
  history.release()

  // Assert
  assert.deepEqual(reports, [
    { name: 'output', elapsedMs: 10, text: 'made session [masked]' },
    { name: 'output', elapsedMs: 12, text: 'the clock is late\n' },
    { name: 'markRequestSent', elapsedMs: 14 },
    { name: 'output', elapsedMs: 16, text: ' for ada\n' },
    { name: 'output', elapsedMs: 200, text: `${longLine} [masked]` },
    { name: 'output', elapsedMs: 201, text: ' again\n' },
  ])
})

// Value: protects=the replay of a server that writes to both channels in turn, and its seal: while the run goes on all of its lines are saved, a few at a time, and a stop in that moment leaves the seal no more than it has time for; fails_when=lines are cut although the run went on, a report overtakes them, or all of them are handed over at once; why_new=each line keeps its place now, so a hundred lines on each channel were already more than was ever written; seam=a disk the test lets go on; no_claim=the seal's own time on a given disk
test('six hundred lines that two channels wrote in turn are all saved while the run goes on, and never more at once than a seal has time for', async () => {
  // Arrange
  let disk = defer<void>()
  const { history, reports } = timedReports(new Set(), () => disk.promise)
  for (let line = 0; line < 600; line += 1)
    history.output(
      line * 500,
      line % 2 === 0 ? 'stdout' : 'stderr',
      `line ${line}\n`,
    )
  const handedOver: number[] = []

  // Act
  history.startWriting()
  history.markRequestSent(300_000, 2)
  while (reports.at(-1)?.name !== 'markRequestSent') {
    handedOver.push(reports.length)
    assert.ok(handedOver.length < 50, 'the history never comes to its end')
    const written = disk
    disk = defer<void>()
    written.resolve()
    await new Promise((resolve) => setImmediate(resolve))
  }

  // Assert
  assert.deepEqual(
    reports.map(({ name, text }) => text ?? name),
    [
      ...Array.from({ length: 600 }, (_, line) => `line ${line}\n`),
      'markRequestSent',
    ],
  )
  assert.deepEqual(handedOver, [50, 100, 150, 200, 250, 300, 350, 400])
})
