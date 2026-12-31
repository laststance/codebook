import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  prepareWikiStage,
  publishWikiDraft,
} from '../../../skills/codebook/publish-wiki.mjs'

import {
  commitAll,
  draftWith,
  projectWith,
  writeFiles,
} from './draftedProject.mjs'

export const QUEUE =
  'export function send(letter) {\n  waiting.push(letter)\n}\n\nexport function flush() {\n  post(waiting)\n}\n'
export const FILES = {
  'README.md': '# Mailer\n\nSends letters.\n',
  'src/queue.ts': QUEUE,
  '.gitignore': '.codebook/scratch/\n.codebook/wiki.*\n',
}
export const DRAFT = {
  'wiki.json': {
    language: 'en',
    pages: [
      { path: 'index.html', section: 'Start', title: 'What it sends' },
      { path: 'queue.html', section: 'Start', title: 'The queue' },
    ],
  },
  'index.html':
    '<h2>Letters</h2><p>It <a href="source:README.md#Sends letters">sends letters</a>.</p>',
  'queue.html':
    '<h2>Waiting</h2><p>A letter <a href="source:src/queue.ts#waiting.push(letter)">waits</a>.</p>',
}
/** What the publisher takes for the project in a folder. */
export const projectAt = (projectRoot) => ({
  projectRoot,
  outputDirectory: join(projectRoot, '.codebook/wiki'),
})
export const sha256Of = (bytes) =>
  createHash('sha256').update(bytes).digest('hex')
export const messageOf = (error) => error.message

/** Publishes the first Wiki of a project whose folder can be moved. @returns The project, in a folder of its own inside `parent`, which the test removes. */
export async function publishedProject(context, name = 'mailer') {
  const { projectRoot: parent } = await projectWith(
    context,
    {},
    { isInGit: false },
  )
  const project = projectAt(join(parent, name))
  await mkdir(project.projectRoot)
  await writeFiles(project.projectRoot, FILES)
  commitAll(project.projectRoot)
  const { draft } = await draftWith(project, DRAFT)
  await publishWikiDraft({ ...project, draftDirectory: draft })
  return { parent, ...project }
}

export const git = (folder, ...command) =>
  execFileSync('git', ['-C', folder, ...command], { stdio: 'pipe' })

/** Reads every file below a folder. @returns Its text by its path. */
export async function filesBelow(folder) {
  const files = {}
  for (const entry of await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name)
      files[path.slice(folder.length + 1)] = await readFile(path, 'utf8')
    }
  return files
}

export const readRecord = async ({ outputDirectory }) =>
  JSON.parse(
    await readFile(join(outputDirectory, 'codebook-publication.json'), 'utf8'),
  )

/**
 * Rewrites the record of a published Wiki, and its manifest with it, each with a digest that fits: what a crafted Wiki or another system's publisher may hold.
 * @param project - The project.
 * @param change - Changes the record and the parsed manifest in place.
 * @example await rewriteRecord(project, (record) => { record.repositoryRoot = 'C:\\work\\mailer' })
 */
export async function rewriteRecord(project, change) {
  const record = await readRecord(project)
  const manifest = JSON.parse(record.manifestText)
  change(record, manifest)
  const manifestText = JSON.stringify(manifest)
  const written = {
    ...record,
    manifestText,
    manifestSha256: sha256Of(manifestText),
  }
  await writeFiles(project.outputDirectory, {
    'codebook-wiki.json': manifestText,
    'codebook-publication.json': JSON.stringify(written),
  })
}

/** Updates a Wiki whose source changed, as a chat does. @returns The preparation's answer. */
export async function updateWiki(project) {
  await writeFiles(project.projectRoot, {
    'src/queue.ts': `const waiting = []\n${QUEUE}`,
  })
  const prepared = await prepareWikiStage({ ...project, resume: true })
  await publishWikiDraft({
    ...project,
    draftDirectory: prepared.draft,
    readAgain: ['src/queue.ts'],
  })
  return prepared
}

/** Commits the published Wiki of a project, as a team does that shares it. */
export function commitWiki(projectRoot) {
  git(projectRoot, 'add', '-A')
  git(
    projectRoot,
    '-c',
    'user.name=T',
    '-c',
    'user.email=t@example.com',
    'commit',
    '-qm',
    'Wiki',
  )
}

/**
 * Stops a publish of a prepared update in a process of its own, as a closed terminal does.
 * @param project - The project.
 * @param draft - The update's draft.
 * @param killAt - Where the publish is killed, by the probe's rules.
 * @returns What the probe printed: nothing for a publish that was killed there.
 */
export function stopPublish(project, draft, killAt) {
  const probe = fileURLToPath(
    new URL('./killedPublisherProbe.mjs', import.meta.url),
  )
  return spawnSync(
    process.execPath,
    [
      probe,
      JSON.stringify({
        operation: 'publishWikiDraft',
        options: { ...project, draftDirectory: draft },
        killAt,
      }),
    ],
    { encoding: 'utf8' },
  ).stdout
}

/**
 * Stops a publish and moves the project then.
 * @param killAtOf - Gives where the publish is killed, from the candidate and the folder that holds the Wiki folder.
 * @returns The moved project, and the journal the stopped publish left.
 */
export async function movedAfterStoppedPublish(context, killAtOf) {
  const { parent, ...original } = await publishedProject(context)
  await writeFiles(original.outputDirectory, { 'my-notes.txt': 'mine\n' })
  const { draft, stage } = await prepareWikiStage({ ...original, resume: true })
  const beside = dirname(original.outputDirectory)
  assert.equal(stopPublish(original, draft, killAtOf({ stage, beside })), '')
  const journal = JSON.parse(await readFile(journalOf(original), 'utf8'))
  const project = projectAt(join(parent, 'moved'))
  await rename(original.projectRoot, project.projectRoot)
  return { project, journal }
}
export const AFTER_ITS_JOURNAL = ({ stage }) => [
  { call: 'renaming', folder: stage, name: '^\\.codebook-publish-' },
]
export const BETWEEN_ITS_MOVES = ({ stage, beside }) => [
  { call: 'renaming', folder: beside, name: `^${basename(stage)}$` },
]
export const journalOf = ({ outputDirectory }) =>
  `${outputDirectory}.publish-journal.json`
