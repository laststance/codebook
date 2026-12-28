import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { lastWikiRunWriteMs } from '../utils/lastWikiRunWriteMs'
import { wikiRunSilence } from '../utils/wikiRunSilence'

import { removeTestFolder } from './utils/removeTestFolder'

/** Looks at a run every 30 seconds for some minutes; ends at the first limit that passed, with the minute. */
async function looksUntil(
  minutes: number,
  readLastWriteMs?: (nowMs: number) => number,
  noteOutputAt: (minute: number) => boolean = () => false,
): Promise<[limit: string, minute: number]> {
  let nowMs = 0
  const silence = wikiRunSilence({
    silenceMs: 1_200_000,
    now: () => nowMs,
    readLastWriteMs: async () => readLastWriteMs?.(nowMs) ?? 0,
  })
  while (nowMs < minutes * 60_000) {
    nowMs += 30_000
    if (noteOutputAt(nowMs / 60_000)) silence.noteOutput()
    const passed = await silence.passedLimit()
    if (passed) return [passed, nowMs / 60_000]
  }
  return ['none', nowMs / 60_000]
}

test('a run ends 20 minutes after the last thing it wrote, however long it has worked, and in any case after 4 hours', async () => {
  // Act / Assert
  assert.deepEqual(await looksUntil(300), ['silence', 20])
  // Files until minute 90.
  assert.deepEqual(
    await looksUntil(300, (nowMs) => Math.min(nowMs, 90 * 60_000)),
    ['silence', 110],
  )
  // Output of the agent until minute 70, and no file.
  assert.deepEqual(await looksUntil(300, undefined, (minute) => minute <= 70), [
    'silence',
    90,
  ])
  assert.deepEqual(await looksUntil(300, (nowMs) => nowMs), ['total', 240])
  // The clock that dates the files is two minutes ahead.
  assert.deepEqual(
    await looksUntil(300, (nowMs) => Math.min(nowMs + 120_000, 3_600_000)),
    ['silence', 80],
  )
})

test('the time a computer slept ends no run', async () => {
  // Arrange: a look at minute 1, then none for eight hours.
  let nowMs = 0
  const silence = wikiRunSilence({ silenceMs: 1_200_000, now: () => nowMs })
  const lookAt = (atMs: number): Promise<string | undefined> => {
    nowMs = atMs
    return silence.passedLimit()
  }
  await lookAt(60_000)

  // Act
  const onWaking = await lookAt(28_800_000)
  let endedAtMs = 0
  for (let atMs = 28_830_000; !endedAtMs; atMs += 30_000)
    if (await lookAt(atMs)) endedAtMs = atMs

  // Assert
  assert.equal(onWaking, undefined)
  assert.equal(endedAtMs, 28_800_000 + 1_200_000)
})

test('the last write of a run is read from the prepared Wiki and the scratch folders, not from the published Wiki, a backup, the project or a file dated in the future', async (context) => {
  // Arrange: every file with the minute it was written.
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-last-write-')),
  )
  context.after(() => removeTestFolder(root))
  const write = async (path: string, minute: number): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), '')
    await utimes(join(root, path), minute * 60, minute * 60)
  }
  const output = join(root, '.codebook/wiki')
  const nowMs = Date.now()
  const lastWriteMinute = async (): Promise<number> => {
    // The folders themselves were written just now, which is no part of this test.
    for (const folder of [
      '.codebook/scratch/run-1',
      '.codebook/scratch',
      '.codebook/wiki.stage-1/pages',
      '.codebook/wiki.stage-1',
    ])
      await utimes(join(root, folder), 1, 1).catch(() => undefined)
    return (await lastWikiRunWriteMs(root, output, nowMs)) / 60_000
  }
  const beforeAnyRun = await lastWikiRunWriteMs(root, output, nowMs)
  await write('src/a.ts', 90)
  await write('.codebook/wiki/index.html', 80)
  await write('.codebook/wiki.previous-1/codebook-publication.json', 70)
  await write('.codebook/notes/today.md', 60)

  // Act
  const besideTheRun = await lastWikiRunWriteMs(root, output, nowMs)
  await write('.codebook/scratch/run-1/plan.mjs', 10)
  const inScratch = await lastWriteMinute()
  await write('.codebook/wiki.stage-1/codebook-publication.json', 5)
  await write('.codebook/wiki.stage-1/pages/start.html', 20)
  const inPreparedWiki = await lastWriteMinute()
  // A Wiki outside the project whose own scratch folder cannot be used.
  await write('.codebook/wiki.scratch-1/draft/index.html', 25)
  await utimes(join(root, '.codebook/wiki.scratch-1/draft'), 1, 1)
  await utimes(join(root, '.codebook/wiki.scratch-1'), 1, 1)
  const inScratchBesideTheWiki = await lastWriteMinute()
  // Year 2100: a file unpacked with a date of its own.
  await write('.codebook/scratch/run-1/unpacked.mjs', 68_374_080)
  const besideAFileOfTheFuture = await lastWriteMinute()

  // Assert
  assert.equal(beforeAnyRun, 0)
  assert.equal(besideTheRun, 0)
  assert.equal(inScratch, 10)
  assert.equal(inPreparedWiki, 20)
  assert.equal(inScratchBesideTheWiki, 25)
  assert.equal(besideAFileOfTheFuture, 25)
})
