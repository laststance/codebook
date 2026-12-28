import assert from 'node:assert/strict'
import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { readOpenWikiDraft } from '../utils/readOpenWikiDraft'

import { removeTestFolder } from './utils/removeTestFolder'

const SKILL_FOLDER = join(__dirname, '..', '..', 'skills', 'codebook')

/** Writes a draft as a stopped chat leaves it: two of three pages of its plan are written. */
async function writeStoppedDraft(
  root: string,
  run: string,
  recordedRoot: string,
  writtenAt: Date,
): Promise<string> {
  const scratch = join(root, '.codebook/scratch', run)
  const draft = join(scratch, 'draft')
  await mkdir(draft, { recursive: true })
  const files: Record<string, string> = {
    'run.json': JSON.stringify({
      repositoryRoot: recordedRoot,
      output: join(recordedRoot, '.codebook/wiki'),
      baseline: null,
      // The record names its own folder, as the publisher writes it.
      folder: String((await lstat(scratch, { bigint: true })).ino),
    }),
    'draft/wiki.json': JSON.stringify({
      pages: ['index', 'queue', 'post'].map((name) => ({
        path: `${name}.html`,
        section: 'Start',
        title: name,
      })),
    }),
    'draft/index.html': '<h2>One</h2>',
    'draft/queue.html': '<h2>Two</h2>',
  }
  for (const [path, text] of Object.entries(files)) {
    await writeFile(join(scratch, path), text)
    await utimes(join(scratch, path), writtenAt, writtenAt)
  }
  return draft
}

// Value: protects=the learner sees how far the stopped generation came, also where the project is opened through a link; fails_when=an older draft, one of another project or none is answered; no_claim=which drafts the publisher takes (publishWikiResume.test.mjs); seam=none (the shipped module of the publisher)
test('the draft that was written last is found with its written and planned pages, and a draft of another project is not', async (context) => {
  // Arrange
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-draft-')))
  context.after(() => removeTestFolder(root))
  const project = join(root, 'project')
  await mkdir(project)
  await symlink(project, join(root, 'link'))
  const writtenAt = new Date('2026-12-28T10:00:00Z')
  await writeStoppedDraft(
    project,
    'run-1',
    project,
    new Date('2026-12-28T09:00:00Z'),
  )
  const newest = await writeStoppedDraft(project, 'run-2', project, writtenAt)
  await writeStoppedDraft(
    project,
    'run-3',
    '/another/project',
    new Date('2026-12-28T11:00:00Z'),
  )

  // Act
  const throughLink = await readOpenWikiDraft(
    SKILL_FOLDER,
    join(root, 'link'),
    join(root, 'link/.codebook/wiki'),
  )
  const withoutDraft = await readOpenWikiDraft(
    SKILL_FOLDER,
    root,
    join(root, '.codebook/wiki'),
  )

  // Assert
  assert.deepEqual(throughLink, {
    folder: newest,
    writtenCount: 2,
    plannedCount: 3,
    lastWriteMs: writtenAt.getTime(),
  })
  assert.equal(withoutDraft, undefined)
})

// Value: protects=the view and the start work where the draft cannot be read; fails_when=a missing module or folder throws into the view; seam=none
test('a draft that cannot be read counts as none', async () => {
  assert.equal(
    await readOpenWikiDraft('/no/skill', '/no/project', '/no/project/wiki'),
    undefined,
  )
})
