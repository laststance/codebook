import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { NodeServerHistorySink } from '../nodeServerHistorySink'
import { HeldServerHistory } from '../utils/heldServerHistory'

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
  const history = new HeldServerHistory(sink, {
    text: (text) => text,
    data: (value) => value,
  })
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

/** A sink that keeps each report's name with its time and, for output, its text. */
function timedReports() {
  const reports: { name: string; elapsedMs: number; text?: string }[] = []
  const sink = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (elapsedMs: number, _channel: unknown, text: unknown): void => {
        reports.push({
          name: String(name),
          elapsedMs,
          ...(name === 'output' ? { text: String(text) } : {}),
        })
      },
  })
  const history = new HeldServerHistory(sink, {
    text: (text) => text,
    data: (value) => value,
  })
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
test('lines that two channels wrote in turn stay in the order they were printed, and what is too much is said to be left out', () => {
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
  assert.deepEqual(outputs.slice(200), [
    {
      name: 'output',
      elapsedMs: 100_000,
      text: '[Codebook left out more output here: stdout and stderr were written in turn too often while an answer was awaited.]\n',
    },
  ])
  assert.equal(reports.at(-1)?.name, 'markRequestSent')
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
test('an answer whose stop is still being read when the run ends is handed on with its wait', () => {
  // Arrange
  const waits: unknown[] = []
  const sink = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (...input: unknown[]): void => {
        if (name === 'response') waits.push(input[2])
      },
  })
  const history = new HeldServerHistory(sink, {
    text: (text) => text,
    data: (value) => value,
  })
  const stopIsRead = new Promise<void>(() => undefined)
  history.response(
    60,
    { status: 200, body: '', bodyBytes: 0, readCut: false, elapsedMs: 50 },
    stopIsRead,
    1,
  )

  // Act
  history.release()

  // Assert
  assert.deepEqual(waits, [stopIsRead])
})
