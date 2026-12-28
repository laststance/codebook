import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { StudyError } from '../errors'
import { sourceRangeOf } from '../utils/sourceRangeOf'

import { createHarness } from './helpers'

// protects=the lines a chat cites and stops at: a range carries the numbers of the file, and its hash binds the whole file; fails_when=a range is numbered from 1, or the hash or the line count is that of the range, so a stop lands on another line or its citation is refused; no_claim=how a chat finds the lines it asks for
test('a range of a long source keeps the line numbers, the hash and the line count of the whole file', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service, directory } = harness
  const path = 'src/prices.ts'
  await writeFile(
    join(directory, path),
    Array.from(
      { length: 3_000 },
      (_, index) => `export const price${index + 1} = ${index + 1}\n`,
    ).join(''),
  )
  await promisify(execFile)('git', ['add', '--', path], { cwd: directory })
  const read = (range: { startLine?: number; endLine?: number }) =>
    service.source({ instanceId: service.instanceId, path, ...range })

  // Act
  const whole = await read({})
  const part = await read({ startLine: 2_998, endLine: 3_000 })

  // Assert
  assert.deepEqual(part, {
    instanceId: service.instanceId,
    path: 'src/prices.ts',
    hash: whole.hash,
    lineCount: 3_001,
    startLine: 2_998,
    endLine: 3_000,
    numberedText:
      '2998\texport const price2998 = 2998\n2999\texport const price2999 = 2999\n3000\texport const price3000 = 3000',
  })
  // Without a range the whole file is answered, as before.
  assert.equal(whole.numberedText.split('\n').length, 3_001)
  assert.equal('startLine' in whole, false)
})

// A chat that gets 600 KB in one answer loses its context; one that gets a range with wrong numbers declares a wrong stop.
test('a long source is answered in ranges of its lines', () => {
  // Arrange
  const source = {
    path: 'scripts/tool',
    text: 'x'.repeat(300_000),
    lineCount: 5_000,
  }
  const asked = (range: { startLine?: number; endLine?: number }): unknown => {
    try {
      return sourceRangeOf(source, range)
    } catch (error) {
      assert.ok(error instanceof StudyError)
      return `${error.code}: ${error.message}`
    }
  }

  // Act
  const answers = [
    asked({}),
    asked({ startLine: 40 }),
    asked({ startLine: 4_900 }),
    asked({ startLine: 10, endLine: 12 }),
    asked({ startLine: 1, endLine: 2_001 }),
    asked({ startLine: 4_999, endLine: 5_001 }),
    asked({ startLine: 5_001, endLine: 5_100 }),
    asked({ startLine: 12, endLine: 10 }),
  ]

  // Assert
  assert.deepEqual(answers, [
    'LIMIT_EXCEEDED: scripts/tool has 300000 bytes in 5000 lines, more than one answer gives. Find the lines you need with your own search, then read them with codebook_source, startLine and endLine (at most 2000 lines).',
    { startLine: 40, endLine: 2_039 },
    { startLine: 4_900, endLine: 5_000 },
    { startLine: 10, endLine: 12 },
    'LIMIT_EXCEEDED: Lines 1 to 2001 are more than the 2000 one answer gives. Read them in parts.',
    // A range that runs over the end gives what is there; a refusal would cost the chat a second call for every file it does not know.
    { startLine: 4_999, endLine: 5_000 },
    'INVALID_REFERENCE: scripts/tool has 5000 lines, so it has no lines 5001 to 5100.',
    'INVALID_REFERENCE: scripts/tool has 5000 lines, so it has no lines 12 to 10.',
  ])
})
