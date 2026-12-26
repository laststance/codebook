import assert from 'node:assert/strict'
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rename,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { NODE_TEST_HISTORY_DIRECTORY } from '../constants'
import { StudyError } from '../errors'
import {
  nodeTestLearningMaterialSchema,
  type NodeTestLearningMaterialContent,
} from '../nodeTestHistorySchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import * as explainersFileModule from '../replayFigures/explainersFile'
import type { SavedRecord } from '../replayFigures/savedExplainers'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { readLearningMaterialResource } from '../utils/readLearningMaterialResource'

import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

// A save takes the storage lock, which names this process's own start; it is read here first, with the tests' own bound.
before(async () => {
  await realProcessStart(process.pid)
})

/** A Trace Table over the two stops of {@link saveTwoStopNodeHistory}, which both hold `nextTheme`. */
const THEMES: SavedRecord = {
  id: 'themes',
  kind: 'trace-table',
  title: 'The next theme at each stop',
  point: 'It is dark both times.',
  columns: [{ label: 'theme', fact: 'nextTheme' }],
  rows: [{ stop: 2 }, { stop: 4 }],
}
const CONTENT: NodeTestLearningMaterialContent = {
  question: 'Which theme comes next?',
  title: 'Theme switch',
  summary: 'The test reads the next theme twice.',
  participants: [{ id: 'test', label: 'Theme test' }],
  steps: [
    {
      id: 'result',
      from: 'test',
      to: 'test',
      label: 'Finish test',
      explanation: 'The test passes.',
      evidence: 'observed',
      reference: { type: 'result', sequence: 5 },
    },
  ],
}

/** Saves a sealed two-stop test history in a folder of its own and gives its store, its folder and what stands in it. */
async function savedHistory(context: TestContext) {
  const learningDirectory = await mkdtemp(join(tmpdir(), 'codebook-figures-'))
  context.after(() => removeTestFolder(learningDirectory))
  const workspaceKey = sha256('replay-figures-workspace')
  const store = new NodeTestHistoryStore(learningDirectory, workspaceKey)
  const { studyId } = await saveTwoStopNodeHistory(store)
  const directory = join(
    learningDirectory,
    NODE_TEST_HISTORY_DIRECTORY,
    studyId,
  )
  return {
    store,
    /** Another window's store, or this one's after a restart. */
    otherStore: () => new NodeTestHistoryStore(learningDirectory, workspaceKey),
    studyId,
    directory,
    figureFiles: async () =>
      (await readdir(directory)).filter((name) =>
        name.startsWith('explainers'),
      ),
  }
}
/** Draws the figures of the explanation that stands there now, as an opening replay does. */
const currentFigures = async (store: NodeTestHistoryStore, studyId: string) =>
  (await store.readFigures(
    studyId,
    (await store.readLearningMaterial(studyId))?.revision ?? 0,
  )) ?? []
/** Lists the ids of the figures a store draws for a study. */
const idsOf = async (store: NodeTestHistoryStore, studyId: string) =>
  (await currentFigures(store, studyId)).map(({ id }) => id)

// Value: protects=a learner who opens the replay after a restart, and one with an older Codebook, which reads the material alone; fails_when=the figures are gone, stand in the learning material (which an older Codebook then refuses), are readable by others, or name no study, revision or material; why_new=Cycle 0199; seam=real filesystem
test('figures are saved in a private file of their own that names study, revision and material, and are drawn again after a restart', async (context) => {
  // Arrange
  const { store, otherStore, studyId, directory, figureFiles } =
    await savedHistory(context)

  // Act
  await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])
  const figures = await currentFigures(otherStore(), studyId)
  const materialBytes = await readFile(
    join(directory, 'learning-material.json'),
  )
  const file = join(directory, 'explainers.r1.json')

  // Assert
  assert.deepEqual(
    figures.map((figure) =>
      figure.kind === 'trace-table'
        ? figure.rows.map(({ moment, cells }) => ({ moment, cells }))
        : figure.kind,
    ),
    [
      [
        {
          moment: 2,
          cells: [{ text: 'dark', scope: 'inspected' }],
        },
        {
          moment: 4,
          cells: [{ text: 'dark', scope: 'inspected' }],
        },
      ],
    ],
  )
  assert.deepEqual(await figureFiles(), ['explainers.r1.json'])
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    version: 1,
    studyId,
    revision: 1,
    materialHash: sha256(materialBytes),
    records: [THEMES],
  })
  if (process.platform !== 'win32')
    assert.equal((await stat(file)).mode & 0o777, 0o600)
  // The strict schema of the material is what an older Codebook reads it with.
  assert.deepEqual(
    nodeTestLearningMaterialSchema.parse(
      JSON.parse(materialBytes.toString('utf8')),
    ).content,
    CONTENT,
  )
})

// Value: protects=a figure the learner had, when the chat corrects one word of the explanation; fails_when=a save that says nothing of figures drops them, [] keeps them, or the files of old revisions pile up; why_new=Cycle 0199, conditions of the outside review; seam=real filesystem
test('a save without figures keeps them for the new revision, an empty list takes them away, and only the current revision’s file stays', async (context) => {
  // Arrange
  const { store, studyId, figureFiles } = await savedHistory(context)
  await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])

  // Act
  await store.saveLearningMaterial(studyId, 1, { ...CONTENT, title: 'Themes' })
  const kept = { ids: await idsOf(store, studyId), files: await figureFiles() }
  await store.saveLearningMaterial(studyId, 2, CONTENT, [])
  const taken = { ids: await idsOf(store, studyId), files: await figureFiles() }

  // Assert
  assert.deepEqual(kept, { ids: ['themes'], files: ['explainers.r2.json'] })
  assert.deepEqual(taken, { ids: [], files: [] })
})

// Value: protects=the explanation and figures that stand there, when a chat sends a wrong record; fails_when=the text is saved without its figures, or the earlier figures go; why_new=Cycle 0199; seam=real filesystem
test('a refused figure saves nothing: explanation, revision and figures stay as they are', async (context) => {
  // Arrange
  const { store, studyId, figureFiles } = await savedHistory(context)
  const saved = await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])

  // Act
  const refused = store.saveLearningMaterial(
    studyId,
    1,
    { ...CONTENT, title: 'Another title' },
    [{ ...THEMES, rows: [{ stop: 2 }, { stop: 5 }] }],
  )

  // Assert
  await assert.rejects(refused, {
    code: 'INVALID_REFERENCE',
    message:
      '1 place in the figures (explainers) must be corrected:\n- “themes” rows[1].stop: 5 is no stop of this recording. Its stops are 2 (src/theme.ts:1), 4 (src/theme.ts:1).',
  })
  assert.deepEqual(await store.readLearningMaterial(studyId), saved)
  assert.deepEqual(await idsOf(store, studyId), ['themes'])
  assert.deepEqual(await figureFiles(), ['explainers.r1.json'])
})

// Value: protects=a chat that sends two saves without waiting: the second, which says nothing of figures, was checked before the first had any; fails_when=the figures of the first save are lost; why_new=Cycle 0199; seam=real filesystem
test('a save queued behind one with figures keeps those figures', async (context) => {
  // Arrange
  const { store, studyId } = await savedHistory(context)

  // Act
  const [, second] = await Promise.all([
    store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES]),
    store.saveLearningMaterial(studyId, 1, { ...CONTENT, title: 'Themes' }),
  ])

  // Assert
  assert.equal(second.revision, 2)
  assert.deepEqual(await idsOf(store, studyId), ['themes'])
})

// Value: protects=the learner whose editor ended between the two writes of a save; fails_when=figures of an explanation that was never saved stand beside the current one, or its file outlives the next save; why_new=Cycle 0199, conditions of the outside review; seam=the interrupted save is made by its file and an unfinished one
test('figures whose explanation was never written are not shown, and the next save clears them away', async (context) => {
  // Arrange
  const { store, studyId, directory, figureFiles } = await savedHistory(context)
  await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])
  await writeFile(
    join(directory, 'explainers.r2.json'),
    JSON.stringify({
      version: 1,
      studyId,
      revision: 2,
      materialHash: sha256('never written'),
      records: [{ ...THEMES, id: 'lost' }],
    }),
  )
  await writeFile(
    join(
      directory,
      'explainers.r2.json.11111111-2222-4333-8444-555555555555.tmp',
    ),
    '{',
  )

  // Act
  const before = await idsOf(store, studyId)
  await store.saveLearningMaterial(studyId, 1, CONTENT, [])
  const after = { ids: await idsOf(store, studyId), files: await figureFiles() }

  // Assert
  assert.deepEqual(before, ['themes'])
  assert.deepEqual(after, { ids: [], files: [] })
})

// Value: protects=the learner from figures of another explanation, as after an older Codebook saved one without knowing of figures; fails_when=a file is read by its name alone; why_new=Cycle 0199; seam=the older Codebook's save is made by writing the material as it does
test('figures of another explanation are not shown beside the current one', async (context) => {
  // Arrange
  const { store, studyId, directory } = await savedHistory(context)
  const saved = await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])
  await writeFile(
    join(directory, 'learning-material.json'),
    JSON.stringify({
      ...saved,
      content: { ...CONTENT, title: 'Same revision, other text' },
    }),
  )
  const sameRevision = await idsOf(store, studyId)
  await writeFile(
    join(directory, 'learning-material.json'),
    JSON.stringify({ ...saved, revision: 2 }),
  )

  // Act
  const nextRevision = await idsOf(store, studyId)

  // Assert
  assert.deepEqual(sameRevision, [])
  assert.deepEqual(nextRevision, [])
})

// Value: protects=the learner from the figures of one explanation beside the text of another, when a chat saves while the replay reads both; fails_when=figures of another revision than the asked one are given, or a file that a save just took away is read as an explanation without figures; why_new=0.2.196 review; seam=the save lands between the store's own reads, by its figures' file reader
test('figures are given for the revision they are shown with only, also when a save lands between the reads', async (context) => {
  // Arrange
  const { store, otherStore, studyId } = await savedHistory(context)
  await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])
  const { readExplainersFile } = explainersFileModule
  const reading = context.mock.method(
    explainersFileModule,
    'readExplainersFile',
    async (...asked: Parameters<typeof readExplainersFile>) => {
      reading.mock.restore()
      await otherStore().saveLearningMaterial(studyId, 1, CONTENT, [
        { ...THEMES, id: 'later' },
      ])
      return readExplainersFile(...asked)
    },
  )

  // Act
  const overtaken = await store.readFigures(studyId, 1)
  const ofEarlier = await store.readFigures(studyId, 1)
  const ofCurrent = await store.readFigures(studyId, 2)

  // Assert
  assert.equal(overtaken, undefined)
  assert.equal(ofEarlier, undefined)
  assert.deepEqual(
    ofCurrent?.map(({ id }) => id),
    ['later'],
  )
})

// Value: protects=a chat that revises an explanation from what it read: the figures it sends back belong to the text it read; fails_when=a save that lands between the two reads puts the new revision's figures beside the old text, or takes the old figures away without a word; why_new=0.2.196 hosted review; seam=the save lands right after the store has read the text
test('the learning material and its figures are answered from one revision, also when a save lands between the reads', async (context) => {
  // Arrange
  const { store, otherStore, studyId } = await savedHistory(context)
  await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])
  let savesToCome = 0
  const { readLearningMaterial } = store
  context.mock.method(
    store,
    'readLearningMaterial',
    async (...asked: Parameters<typeof readLearningMaterial>) => {
      const material = await readLearningMaterial.apply(store, asked)
      const revision = material?.revision ?? 0
      if (savesToCome > 0) {
        savesToCome -= 1
        await otherStore().saveLearningMaterial(studyId, revision, CONTENT, [
          { ...THEMES, id: `of-revision-${revision + 1}` },
        ])
      }
      return material
    },
  )
  const answered = async () => {
    const resource = await readLearningMaterialResource(
      store,
      studyId,
      'learning-material',
    )
    assert.ok('text' in resource)
    const { revision, explainers, explainersUnreadable } = JSON.parse(
      JSON.parse(resource.text).content,
    )
    return {
      revision,
      figures: explainers?.map(({ id }: { id: string }) => id),
      explainersUnreadable,
    }
  }

  // Act
  savesToCome = 1
  const afterOneSave = await answered()
  savesToCome = 2
  const afterTwoSaves = await answered()

  // Assert
  assert.deepEqual(afterOneSave, {
    revision: 2,
    figures: ['of-revision-2'],
    explainersUnreadable: undefined,
  })
  // The text was read at revision 2 and then at 3, and each time another save came.
  assert.deepEqual(afterTwoSaves, {
    revision: 3,
    figures: undefined,
    explainersUnreadable:
      'The figures saved with this explanation cannot be read. Send explainers with the next save: a list of figures takes their place, and [] takes them away.',
  })
})

// Value: protects=the figures a newer Codebook saved, when this one saves the explanation again; fails_when=the file of a newer version is refused, or a save that leaves figures out drops or lowers it; why_new=Cycle 0199; seam=the newer file is written by hand
test('figures of a newer version are kept through a save of this one and say that they need a newer Codebook', async (context) => {
  // Arrange
  const { store, studyId, directory } = await savedHistory(context)
  await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])
  const file = join(directory, 'explainers.r1.json')
  const newer = { id: 'hot', kind: 'flame-graph', title: 'Hot code', depth: 3 }
  await writeFile(
    file,
    JSON.stringify({
      ...JSON.parse(await readFile(file, 'utf8')),
      version: 2,
      palette: 'warm',
      records: [newer, THEMES],
    }),
  )

  // Act
  await store.saveLearningMaterial(studyId, 1, { ...CONTENT, title: 'Themes' })
  const figures = await currentFigures(store, studyId)
  const saved = await store.readSavedExplainers(studyId, 2)

  // Assert
  assert.deepEqual(
    figures.map((figure) =>
      figure.kind === 'notice' ? figure.notice : figure.id,
    ),
    ['Flame Graph: this figure needs a newer Codebook.', 'themes'],
  )
  assert.deepEqual(saved, { version: 2, records: [newer, THEMES] })
})

// Value: protects=the figures a newer Codebook saved within its own, larger limits; fails_when=this version's limits make its file unreadable here, so its figures vanish from the replay and from the next save; why_new=0.2.196 review; seam=the newer file is written by hand
test('a newer version’s file with more figures and more text than this version allows is kept through a save of this one', async (context) => {
  // Arrange: 30 figures and more than 131,072 bytes.
  const { store, studyId, directory } = await savedHistory(context)
  await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])
  const file = join(directory, 'explainers.r1.json')
  const records = Array.from({ length: 30 }, (_, index) => ({
    id: `hot-${index}`,
    kind: 'flame-graph',
    title: 'Hot code',
    frames: 'x'.repeat(5_000),
  }))
  await writeFile(
    file,
    JSON.stringify({
      ...JSON.parse(await readFile(file, 'utf8')),
      version: 2,
      records,
    }),
  )

  // Act
  await store.saveLearningMaterial(studyId, 1, { ...CONTENT, title: 'Themes' })
  const saved = await store.readSavedExplainers(studyId, 2)

  // Assert
  assert.deepEqual(saved, { version: 2, records })
})

for (const { state, spoil } of [
  {
    state: 'damaged',
    spoil: (file: string): Promise<void> => writeFile(file, '{ "version": 1'),
  },
  {
    state: 'above the limits of its version',
    spoil: async (file: string): Promise<void> =>
      writeFile(
        file,
        JSON.stringify({
          ...JSON.parse(await readFile(file, 'utf8')),
          records: Array.from({ length: 25 }, (_, index) => ({
            ...THEMES,
            id: `t${index}`,
          })),
        }),
      ),
  },
  // Windows has no permission bits, and root reads every file.
  ...(process.platform === 'win32' || process.getuid?.() === 0
    ? []
    : [
        {
          state: 'closed to the reader',
          spoil: (file: string): Promise<void> => chmod(file, 0),
        },
      ]),
])
  // Value: protects=the figures of a learner whose file cannot be read for now: they are taken away by a word, not by silence; fails_when=a save that leaves figures out is written without them, the refusal names no way on, or [] is refused as well; why_new=0.2.196 review; seam=real filesystem
  test(`a save that says nothing of figures whose file is ${state} is refused with the way out, and [] takes them away`, async (context) => {
    // Arrange
    const { store, studyId, directory, figureFiles } =
      await savedHistory(context)
    const first = await store.saveLearningMaterial(studyId, 0, CONTENT, [
      THEMES,
    ])
    await spoil(join(directory, 'explainers.r1.json'))

    // Act
    const refusal = await store
      .saveLearningMaterial(studyId, 1, { ...CONTENT, title: 'Themes' })
      .catch((error: unknown) => error)
    const afterRefusal = {
      material: await store.readLearningMaterial(studyId),
      files: await figureFiles(),
    }
    const taken = await store.saveLearningMaterial(studyId, 1, CONTENT, [])

    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.deepEqual(refusal.describe(), {
      code: 'EVIDENCE_UNAVAILABLE',
      message:
        'The figures saved with this explanation cannot be read. A save without explainers would lose them.',
      cause: 'Nothing was saved.',
      recovery:
        'Send the whole save again with explainers: a list of figures takes their place, and [] takes them away. Ask the learner before you take figures away.',
      docs: 'codebook://help/errors/EVIDENCE_UNAVAILABLE',
    })
    assert.deepEqual(afterRefusal, {
      material: first,
      files: ['explainers.r1.json'],
    })
    assert.equal(taken.revision, 2)
    assert.deepEqual(await figureFiles(), [])
  })

// Value: protects=the learner's other files and the editor from a file that is not Codebook's; fails_when=a link in the file's place is followed, or a damaged file ends the save that would replace it; why_new=Cycle 0199; seam=real filesystem
test('a link or a damaged file in the figures’ place is not read, and a save with figures replaces it', async (context) => {
  // Arrange
  const { store, studyId, directory } = await savedHistory(context)
  await store.saveLearningMaterial(studyId, 0, CONTENT, [THEMES])
  const file = join(directory, 'explainers.r1.json')
  await writeFile(file, '{ "version": 1')

  // Act
  const damaged = currentFigures(store, studyId)
  await assert.rejects(damaged)
  await store.saveLearningMaterial(studyId, 1, CONTENT, [THEMES])
  const replaced = await idsOf(store, studyId)
  await rename(join(directory, 'explainers.r2.json'), join(directory, 'moved'))
  if (process.platform !== 'win32')
    await symlink(
      join(directory, 'moved'),
      join(directory, 'explainers.r2.json'),
    )

  // Assert
  assert.deepEqual(replaced, ['themes'])
  if (process.platform !== 'win32')
    await assert.rejects(currentFigures(store, studyId))
})
