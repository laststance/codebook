import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { z } from 'zod'

import { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import { readLibraryPage } from '../utils/readLibraryPage'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { removeTestFolder } from './utils/removeTestFolder'

const WORKSPACE_KEY = 'a'.repeat(64)
const INSTANCE = '11111111-1111-4111-8111-111111111111'

const pageSchema = z.object({
  total: z.number(),
  entries: z.array(
    z.strictObject({
      studyId: z.string(),
      title: z.string().optional(),
      savedAt: z.string().optional(),
      outcome: z.string().optional(),
      recordingStatus: z.string(),
      reason: z.string().optional(),
      recordingUri: z.string(),
    }),
  ),
  nextUri: z.string().optional(),
  open: z.string(),
  otherReplays: z.string(),
})

/**
 * Saves one study into a library folder.
 * @param directory - The folder.
 * @param savedAt - When it was saved.
 * @param nodeTitle - The title of its article, which names it.
 * @returns Its id.
 * @example await saveStudyAt(directory, '2026-12-26T01:00:00.000Z') // => '0f…_7c…'
 */
async function saveStudyAt(
  directory: string,
  savedAt: string,
  nodeTitle = 'Theme',
): Promise<string> {
  const instanceId = randomUUID(),
    runId = randomUUID(),
    studyId = `${instanceId}_${runId}`,
    study = createConfiguredStudy('const nextTheme = "dark";\n')
  assert.ok(study.descriptor)
  await new LearningLibrary(directory, WORKSPACE_KEY).saveStudy({
    ...study,
    descriptor: { ...study.descriptor, nodeTitle },
    workspaceKey: WORKSPACE_KEY,
    id: studyId,
    instanceId,
    runId,
    savedAt,
    terminal: false,
    finalOutcome: 'pending-teardown',
    observations: study.observations.map((observation) => ({
      ...observation,
      interpretations: [],
      snapshotUri: `codebook://${instanceId}/runs/${runId}/snapshots/${encodeURIComponent(observation.id)}`,
    })),
  })
  return studyId
}

/**
 * Saves studies one minute apart, the first the oldest, as twelve runs of one afternoon would.
 * @param context - The test; its end removes the folder.
 * @param count - How many.
 * @param nodeTitle - The title of their article, which names each study.
 * @returns The store, the folder and the study ids in the order they were saved.
 * @example const { store, studyIds } = await savedStudies(context, 12)
 */
async function savedStudies(
  context: TestContext,
  count: number,
  nodeTitle = 'Theme',
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-library-page-'))
  context.after(() => removeTestFolder(directory))
  const studyIds: string[] = []
  for (let index = 0; index < count; index++)
    studyIds.push(
      await saveStudyAt(
        directory,
        `2026-12-26T01:${String(index).padStart(2, '0')}:00.000Z`,
        nodeTitle,
      ),
    )
  return {
    directory,
    studyIds,
    store: new RecordingStore(directory, WORKSPACE_KEY),
  }
}

/** Reads one page as a chat gets it: the first, or the one a page's `nextUri` names. @example (await pageOf(store)).total // => 12 */
async function pageOf(store: RecordingStore, nextUri?: string) {
  const answer = JSON.parse(
    JSON.stringify(
      await readLibraryPage(store, INSTANCE, nextUri?.split('/').at(-1)),
    ),
  )
  return pageSchema.parse(answer)
}

/** Gives the study ids of a page. @example idsOf(await pageOf(store)) // => ['a_b'] */
function idsOf({ entries }: z.infer<typeof pageSchema>): string[] {
  return entries.map(({ studyId }) => studyId)
}

// protects=a chat gets the whole saved library as a file, searches it with shell commands and picks a study by its id alone.
test('the library answers with the eight newest recordings, each named by its title, and says where the older ones stand', async (context) => {
  // Arrange
  const { store, studyIds } = await savedStudies(context, 12)

  // Act
  const page = await pageOf(store)

  // Assert
  assert.equal(page.total, 12)
  assert.deepEqual(idsOf(page), [...studyIds].reverse().slice(0, 8))
  assert.deepEqual(page.entries[0], {
    studyId: studyIds[11],
    title: 'Theme',
    savedAt: '2026-12-26T01:11:00.000Z',
    outcome: 'pending-teardown',
    recordingStatus: 'none',
    recordingUri: `codebook://${INSTANCE}/studies/${studyIds[11]}/recording`,
  })
  // 01:04 UTC, the time of the last study this page shows, and its id.
  assert.equal(
    page.nextUri,
    `codebook://${INSTANCE}/library/1798247040000_${studyIds[4]}`,
  )
  assert.equal(
    page.open,
    'codebook_playback with this instanceId, the studyId of an entry and action open opens its replay.',
  )
})

// protects=a chat that follows nextUri reads a study twice, misses one, or never learns that the list has ended.
test('the last page of the library holds the oldest recordings and names no further page', async (context) => {
  // Arrange
  const { store, studyIds } = await savedStudies(context, 12)

  // Act
  const page = await pageOf(store, (await pageOf(store)).nextUri)

  // Assert
  assert.deepEqual(idsOf(page), [
    studyIds[3],
    studyIds[2],
    studyIds[1],
    studyIds[0],
  ])
  assert.equal(page.nextUri, undefined)
})

// protects=a chat that pages through the library while a run is saved or the learner deletes a study reads one recording twice and never sees another.
test('the older page goes on after the last recording shown, also when one was saved and others were deleted meanwhile', async (context) => {
  // Arrange
  const { store, directory, studyIds } = await savedStudies(context, 12)
  const { nextUri } = await pageOf(store)
  await saveStudyAt(directory, '2026-12-26T02:00:00.000Z')
  // The last recording the first page showed, which the address names, and one before it.
  const deleted = [studyIds[4]!, studyIds[9]!]
  for (const name of await readdir(directory))
    if (deleted.some((studyId) => name.startsWith(studyId)))
      await rm(join(directory, name))

  // Act
  const page = await pageOf(store, nextUri)

  // Assert
  assert.equal(page.total, 11)
  assert.deepEqual(idsOf(page), [
    studyIds[3],
    studyIds[2],
    studyIds[1],
    studyIds[0],
  ])
})

// protects=two pages order the recordings of one moment differently, so one is shown twice and another never.
test('recordings saved at one moment stand on one page each', async (context) => {
  // Arrange
  const { store, directory } = await savedStudies(context, 0)
  const studyIds: string[] = []
  for (let index = 0; index < 10; index++)
    studyIds.push(await saveStudyAt(directory, '2026-12-26T01:00:00.000Z'))

  // Act
  const first = await pageOf(store)
  const second = await pageOf(store, first.nextUri)

  // Assert
  assert.equal(first.entries.length, 8)
  assert.equal(second.entries.length, 2)
  assert.deepEqual(
    [...idsOf(first), ...idsOf(second)].sort(),
    [...studyIds].sort(),
  )
})

// protects=a chat looks for the replay of a test run in the library of browser recordings and tells the learner that none was saved.
test('the library says where the replays of runs without a page stand and how the learner opens them', async (context) => {
  // Arrange
  const { store } = await savedStudies(context, 0)

  // Act
  const page = await pageOf(store)

  // Assert
  assert.deepEqual(page.entries, [])
  assert.equal(
    page.otherReplays,
    "Only recordings of a page are listed here. Replays of test, script, server, program and extension runs stand at codebook://node-history, and only the learner opens them: name the Learning Library (Codebook's icon in the Activity Bar) or Codebook: Open Saved Replay… (Command Palette).",
  )
})

// protects=one damaged study hides all others from the chat, or its long failure makes the page too long for an answer.
test('a study whose archive is damaged keeps its place in the library, without a title and with a short reason', async (context) => {
  // Arrange
  const { store, directory, studyIds } = await savedStudies(context, 2)
  const files = await readdir(directory)
  for (const name of files.filter((file) => file.startsWith(studyIds[1]!)))
    await writeFile(join(directory, name), '{damaged')

  // Act
  const page = await pageOf(store)

  // Assert
  const damaged = page.entries.find(({ studyId }) => studyId === studyIds[1])
  assert.equal(page.total, 2)
  assert.equal(damaged?.title, undefined)
  assert.ok(damaged?.reason)
  assert.ok(damaged.reason.length <= 120)
  assert.equal(
    page.entries.find(({ studyId }) => studyId === studyIds[0])?.title,
    'Theme',
  )
})

// protects=the editor writes the page of a library with long titles into a file, and the chat searches it with shell commands again.
test('a page of recordings with the longest titles stays within an answer the editors show', async (context) => {
  // Arrange
  const { store } = await savedStudies(context, 9, 'あ'.repeat(160))

  // Act
  const answer = JSON.stringify(await readLibraryPage(store, INSTANCE))

  // Assert
  assert.equal(pageSchema.parse(JSON.parse(answer)).entries.length, 8)
  assert.ok(Buffer.byteLength(answer) <= 8_192, `${Buffer.byteLength(answer)}`)
})

// protects=an address a chat made up answers with some page as if it had been returned.
test('a library page nobody returned is refused', async (context) => {
  // Arrange
  const { store } = await savedStudies(context, 0)

  // Act / Assert
  for (const address of ['8', 'all', '60000_', '_', '-1_a_b', ''])
    await assert.rejects(readLibraryPage(store, INSTANCE, address), {
      code: 'INVALID_REFERENCE',
    })
})
