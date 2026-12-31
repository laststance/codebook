import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  prepareWikiStage,
  publishWiki,
  publishWikiDraft,
  recoverWikiPublication,
  wikiDraftStatus,
} from '../../skills/codebook/publish-wiki.mjs'

import {
  commitAll,
  draftWith,
  projectWith,
  writeFiles,
} from './utils/draftedProject.mjs'

const QUEUE =
  'export function send(letter) {\n  waiting.push(letter)\n}\n\nexport function flush() {\n  post(waiting)\n}\n'
const FILES = {
  'README.md': '# Mailer\n\nSends letters.\n',
  'src/queue.ts': QUEUE,
  '.gitignore': '.codebook/scratch/\n.codebook/wiki.*\n',
}
const DRAFT = {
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
const CHANGED_PAGE_STEP =
  '. This Wiki came here with its project, so it is taken over only as it was published. Keep a copy of a change you want, bring that file back as it was published (in a cloned project, with git checkout), then run this command again.'
const OTHER_PROJECT_REFUSAL =
  /^The Wiki in \S+ belongs to another project, or to another folder of this one, as its publication record says\. Nothing was changed\./
const MOVED_JOURNAL_REFUSAL =
  /^The Wiki publication journal \S+wiki\.publish-journal\.json was left by a publish in another project folder, so it is not carried out here\. Run --recover: /

/** What the publisher takes for the project in a folder. */
const projectAt = (projectRoot) => ({
  projectRoot,
  outputDirectory: join(projectRoot, '.codebook/wiki'),
})
const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex')
const messageOf = (error) => error.message

/** Publishes the first Wiki of a project whose folder can be moved. @returns The project, in a folder of its own inside `parent`, which the test removes. */
async function publishedProject(context, name = 'mailer') {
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

const git = (folder, ...command) =>
  execFileSync('git', ['-C', folder, ...command], { stdio: 'pipe' })

/** Reads every file below a folder. @returns Its text by its path. */
async function filesBelow(folder) {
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

const readRecord = async ({ outputDirectory }) =>
  JSON.parse(
    await readFile(join(outputDirectory, 'codebook-publication.json'), 'utf8'),
  )

/**
 * Rewrites the record of a published Wiki, and its manifest with it, each with a digest that fits: what a crafted Wiki or another system's publisher may hold.
 * @param project - The project.
 * @param change - Changes the record and the parsed manifest in place.
 * @example await rewriteRecord(project, (record) => { record.repositoryRoot = 'C:\\work\\mailer' })
 */
async function rewriteRecord(project, change) {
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
async function updateWiki(project) {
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

for (const { way, move } of [
  {
    way: 'renamed',
    move: async ({ parent, projectRoot }) => {
      await rename(projectRoot, join(parent, 'mailer-app'))
      return join(parent, 'mailer-app')
    },
  },
  {
    way: 'cloned beside the original, with its Wiki committed',
    move: async ({ parent, projectRoot }) => {
      commitWiki(projectRoot)
      git(parent, 'clone', '-q', projectRoot, 'clone')
      return join(parent, 'clone')
    },
  },
  {
    way: 'checked out as a second worktree',
    move: async ({ parent, projectRoot }) => {
      commitWiki(projectRoot)
      git(projectRoot, 'worktree', 'add', '-q', join(parent, 'second'))
      return join(parent, 'second')
    },
  },
]) {
  // Value: protects=the Wiki of a learner who renames, moves or clones a project (Issue 571); fails_when=the preparation refuses it, its links are lost on the way into the draft, or the published Wiki still names the old folder; why_new=no test moved a project after a publish; seam=none (real Git, real folders)
  test(`the Wiki of a project that was ${way} is updated there, and none of its files names the old folder afterwards`, async (context) => {
    // Arrange
    const original = await publishedProject(context)
    const project = projectAt(await move(original))

    // Act
    const status = await wikiDraftStatus(project)
    const { draft, update } = await updateWiki(project)

    // Assert
    assert.equal(status.published, true)
    assert.deepEqual(update.changed, ['src/queue.ts (cited by queue.html)'])
    assert.match(
      await readFile(join(draft, 'queue.html'), 'utf8'),
      /href="source:src\/queue\.ts:2#waiting\.push\(letter\)"/,
    )
    const { 'codebook-publication.json': recordText, ...files } =
      await filesBelow(project.outputDirectory)
    // The record keeps the manifest before, for a recovery, as it was.
    const { baseline, ...record } = JSON.parse(recordText)
    assert.match(baseline.manifestText, new RegExp(original.projectRoot))
    assert.deepEqual(
      Object.entries({ ...files, record: JSON.stringify(record) })
        .filter(([, text]) =>
          [
            `${original.projectRoot}/`,
            `${original.projectRoot}"`,
            `root=${encodeURIComponent(original.projectRoot)}&`,
            `root=${encodeURIComponent(original.projectRoot)}"`,
          ].some((old) => text.includes(old)),
        )
        .map(([name]) => name),
      [],
    )
    assert.deepEqual(
      {
        repositoryRoot: record.repositoryRoot,
        output: record.output,
        manifestRoot: JSON.parse(files['codebook-wiki.json']).repositoryRoot,
      },
      {
        repositoryRoot: project.projectRoot,
        output: project.outputDirectory,
        manifestRoot: project.projectRoot,
      },
    )
    assert.ok(
      files['queue.html'].includes(
        `/source?root=${encodeURIComponent(project.projectRoot)}&amp;path=src%2Fqueue.ts&amp;line=3&amp;`,
      ),
    )
  })
}

/** Commits the published Wiki of a project, as a team does that shares it. */
function commitWiki(projectRoot) {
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

// Value: protects=two checkouts of one project, each with its Wiki; fails_when=an update of the copy writes into the original, or the original's Wiki counts as another project's afterwards; why_new=Issue 571, criterion 3
test('an update of a copied project changes nothing in the original, whose own Wiki is updated afterwards as before', async (context) => {
  // Arrange
  const original = await publishedProject(context)
  const copy = projectAt(join(original.parent, 'copy'))
  await cp(original.projectRoot, copy.projectRoot, { recursive: true })
  const before = await filesBelow(original.projectRoot)

  // Act
  await updateWiki(copy)

  // Assert
  assert.deepEqual(await filesBelow(original.projectRoot), before)
  await updateWiki(original)
  assert.equal(
    (await readRecord(original)).repositoryRoot,
    original.projectRoot,
  )
  assert.equal((await readRecord(copy)).repositoryRoot, copy.projectRoot)
})

// Value: protects=the Wiki of a checkout nested in this project, and one that somebody copied into a folder of it: neither is this project's; fails_when=the folder alone decides, so an update of this project writes over the other one's Wiki; why_new=Issue 571, the rule (review of the plan)
test('a Wiki of a nested checkout and one copied to another folder of the project are refused as another project’s, and stay as they are', async (context) => {
  // Arrange
  const project = await publishedProject(context)
  const nested = join(project.projectRoot, 'packages/app')
  await cp(project.projectRoot, join(project.parent, 'app'), {
    recursive: true,
  })
  await mkdir(dirname(nested), { recursive: true })
  await rename(join(project.parent, 'app'), nested)
  await updateWiki(projectAt(nested))
  await rename(project.projectRoot, join(project.parent, 'moved'))
  const root = join(project.parent, 'moved')
  await cp(join(root, '.codebook/wiki'), join(root, 'docs/wiki'), {
    recursive: true,
  })
  const before = await filesBelow(root)

  // Act
  const refusals = await Promise.all(
    ['packages/app/.codebook/wiki', 'docs/wiki'].flatMap((folder) =>
      [prepareWikiStage, recoverWikiPublication, wikiDraftStatus].map((step) =>
        step({
          projectRoot: root,
          outputDirectory: join(root, folder),
        }).then(() => 'taken for this project’s', messageOf),
      ),
    ),
  )

  // Assert
  for (const refusal of refusals) assert.match(refusal, OTHER_PROJECT_REFUSAL)
  assert.deepEqual(await filesBelow(root), before)
})

for (const { fault, change, refusal } of [
  {
    fault: 'one page was changed',
    change: ({ outputDirectory }) =>
      writeFile(join(outputDirectory, 'queue.html'), 'Edited page'),
    refusal: `A published Wiki file changed after generation: queue.html${CHANGED_PAGE_STEP}`,
  },
  {
    fault: 'one page is missing, as in a clone whose ignore rules left it out',
    change: ({ outputDirectory }) => rm(join(outputDirectory, 'queue.html')),
    refusal: `A published Wiki file is missing: queue.html${CHANGED_PAGE_STEP}`,
  },
  {
    fault: 'the record names a digest that does not fit its manifest',
    change: async (project) => {
      const record = await readRecord(project)
      record.manifestSha256 = '0'.repeat(64)
      await writeFiles(project.outputDirectory, {
        'codebook-publication.json': JSON.stringify(record),
      })
    },
    refusal:
      'The retained Wiki manifest is invalid: it does not fit its digest in codebook-publication.json; output was preserved. Bring that file back as it was published (in a cloned project, with git checkout), then run this command again.',
  },
  {
    fault: 'the record names a digest that does not fit a page',
    change: (project) =>
      rewriteRecord(project, (_record, manifest) => {
        manifest.ownedFiles['queue.html'] = 'f'.repeat(64)
      }),
    refusal: `A published Wiki file changed after generation: queue.html${CHANGED_PAGE_STEP}`,
  },
  {
    fault: 'the record names a file outside the Wiki folder',
    change: (project) =>
      rewriteRecord(project, (_record, manifest) => {
        manifest.assets.push('../../src/queue.ts')
        manifest.ownedFiles['../../src/queue.ts'] = sha256Of(QUEUE)
      }),
    refusal: 'The Wiki manifest contains an unsafe or reserved owned path.',
  },
  {
    fault: 'the record cannot be read',
    change: ({ outputDirectory }) =>
      writeFiles(outputDirectory, { 'codebook-publication.json': '{not json' }),
    refusal: 'The Wiki publication record is invalid; output was preserved.',
  },
]) {
  // Value: protects=files that are not the publisher's own in a Wiki that came with a project; fails_when=the place alone makes them the publisher's, so an update replaces a change, or the refusal does not say which file it is and what to do; why_new=Issue 571, criterion 4
  test(`the Wiki of a moved project is refused with its reason, and no file is changed, when ${fault}`, async (context) => {
    // Arrange
    const original = await publishedProject(context)
    const project = projectAt(join(original.parent, 'moved'))
    await rename(original.projectRoot, project.projectRoot)
    await change(project)
    const before = await filesBelow(project.projectRoot)

    // Act
    const answer = await prepareWikiStage({ ...project, resume: true }).then(
      () => 'taken over',
      messageOf,
    )

    // Assert
    assert.equal(answer, refusal)
    assert.deepEqual(await filesBelow(project.projectRoot), before)
  })
}

// Value: protects=the Wiki of another project in a folder that several projects share; fails_when=the rule for a moved project reaches a folder outside, so one project's update replaces another's Wiki; why_new=Issue 571, criterion 5
test('a Wiki outside the project that names another project is refused as that project’s', async (context) => {
  // Arrange
  const { parent, projectRoot } = await publishedProject(context)
  const shared = join(await realpath(parent), 'shared/wiki')
  const owner = { projectRoot, outputDirectory: shared }
  const { draft } = await draftWith(owner, DRAFT)
  await publishWikiDraft({ ...owner, draftDirectory: draft })
  await cp(projectRoot, join(parent, 'other'), { recursive: true })
  const before = await filesBelow(shared)

  // Act
  const refusal = await prepareWikiStage({
    projectRoot: join(parent, 'other'),
    outputDirectory: shared,
  }).then(() => 'taken for this project’s', messageOf)

  // Assert
  assert.match(refusal, OTHER_PROJECT_REFUSAL)
  assert.deepEqual(await filesBelow(shared), before)
})

// Value: protects=a Wiki that a colleague published on Windows and committed; fails_when=its record counts as unreadable here because its paths are another system's; why_new=Issue 571 (the same project on another computer)
test('a Wiki whose record names the paths of another system is taken over at the same place of the project', async (context) => {
  // Arrange
  const project = await publishedProject(context)
  await rewriteRecord(project, (record, manifest) => {
    record.repositoryRoot = manifest.repositoryRoot = 'C:\\work\\mailer'
    record.output = 'C:\\work\\mailer\\.codebook\\wiki'
  })

  // Act
  await updateWiki(project)

  // Assert
  assert.equal((await readRecord(project)).repositoryRoot, project.projectRoot)
})

// Value: protects=a Wiki that Codebook 0.2.29 published: its manifest holds no words beside the links and no kinds of file, and its links write a space as a plus; fails_when=an update after the move loses its links or refuses it; why_new=Issue 571, criterion 8; seam=the fields a later version added are taken out of a published Wiki
test('a Wiki of an early version is updated after its project was renamed', async (context) => {
  // Arrange
  const original = await publishedProject(context, 'my mailer')
  await rewriteRecord(original, (_record, manifest) => {
    for (const field of ['citedAt', 'indexedKinds', 'language'])
      delete manifest[field]
    for (const page of manifest.pages) {
      delete page.cited
      page.contentHtml = page.contentHtml.replaceAll('%20', '+')
    }
  })
  const project = projectAt(join(original.parent, 'moved'))
  await rename(original.projectRoot, project.projectRoot)

  // Act
  const { draft } = await updateWiki(project)

  // Assert
  assert.match(
    await readFile(join(draft, 'queue.html'), 'utf8'),
    /href="source:src\/queue\.ts:2#waiting\.push\(letter\)"/,
  )
  assert.equal((await readRecord(project)).repositoryRoot, project.projectRoot)
})

/**
 * Stops a publish of a prepared update in a process of its own, as a closed terminal does.
 * @param project - The project.
 * @param draft - The update's draft.
 * @param killAt - Where the publish is killed, by the probe's rules.
 * @returns What the probe printed: nothing for a publish that was killed there.
 */
function stopPublish(project, draft, killAt) {
  const probe = fileURLToPath(
    new URL('./utils/killedPublisherProbe.mjs', import.meta.url),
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
async function movedAfterStoppedPublish(context, killAtOf) {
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
const AFTER_ITS_JOURNAL = ({ stage }) => [
  { call: 'renaming', folder: stage, name: '^\\.codebook-publish-' },
]
const BETWEEN_ITS_MOVES = ({ stage, beside }) => [
  { call: 'renaming', folder: beside, name: `^${basename(stage)}$` },
]
const journalOf = ({ outputDirectory }) =>
  `${outputDirectory}.publish-journal.json`

// Value: protects=the Wiki of a project that was moved while a stopped publish had left its journal and its lock; fails_when=either blocks this place for good, the journal's steps are carried out here, or the journal is deleted; why_new=Issue 571, criterion 6; seam=a publisher process killed after its journal
test('a journal of the old place is refused by its own sentence, put aside by --recover without being carried out, and the update goes on', async (context) => {
  // Arrange
  const { project } = await movedAfterStoppedPublish(context, AFTER_ITS_JOURNAL)
  const journalText = await readFile(journalOf(project), 'utf8')
  const wikiBefore = await filesBelow(project.outputDirectory)
  await rm(`${project.outputDirectory}.publish-lock.json`)

  // Act
  const refusal = await prepareWikiStage(project).catch(messageOf)
  const recovery = await recoverWikiPublication(project)

  // Assert
  assert.match(refusal, MOVED_JOURNAL_REFUSAL)
  const { journalPutAside, ...result } = recovery
  assert.deepEqual(result, {
    status: 'published-current',
    output: project.outputDirectory,
  })
  assert.equal(dirname(journalPutAside), dirname(project.outputDirectory))
  assert.match(
    basename(journalPutAside),
    /^wiki\.publish-journal\.json\.moved-[0-9a-f-]{36}$/,
  )
  assert.equal(await readFile(journalPutAside, 'utf8'), journalText)
  assert.deepEqual(await filesBelow(project.outputDirectory), wikiBefore)
  await updateWiki(project)
  // A second recovery and the update leave the journal where it was put.
  assert.equal(
    (await recoverWikiPublication(project)).status,
    'published-current',
  )
  assert.equal(await readFile(journalPutAside, 'utf8'), journalText)
})

// Value: protects=the learner whose stopped publish left its lock beside the journal; fails_when=the recovery puts the journal aside and leaves the lock to block every publish, or ends a lock whose publish may still run; why_new=Issue 571 (the lock keeps its own rule)
test('a recovery ends the lock beside a journal of the old place once its publish has exited, and touches neither while it may run', async (context) => {
  // Arrange
  const { project, journal } = await movedAfterStoppedPublish(
    context,
    AFTER_ITS_JOURNAL,
  )
  const lock = `${project.outputDirectory}.publish-lock.json`
  const stopped = JSON.stringify(journal)
  await writeFile(
    journalOf(project),
    JSON.stringify({ ...journal, pid: process.pid, owner: undefined }),
  )

  // Act
  const whileItMayRun = await recoverWikiPublication(project).catch(messageOf)
  const stillThere = await Promise.all(
    [lock, journalOf(project)].map((path) =>
      stat(path).then(
        () => 'kept',
        () => 'gone',
      ),
    ),
  )
  await writeFile(journalOf(project), stopped)
  const { status, journalPutAside } = await recoverWikiPublication(project)

  // Assert
  assert.match(whileItMayRun, /may still be running/)
  assert.deepEqual(stillThere, ['kept', 'kept'])
  assert.equal(status, 'publish-lock-removed')
  assert.equal(await readFile(journalPutAside, 'utf8'), stopped)
  await updateWiki(project)
})

// Value: protects=a changed page beside a journal of the old place; fails_when=the recovery puts the journal aside although the Wiki is not the published one, so nothing says any more that something went wrong here; why_new=Issue 571, decision on the journal
test('a recovery beside a journal of the old place refuses a changed page by name and keeps the journal, and restores an edited manifest', async (context) => {
  // Arrange
  const { project } = await movedAfterStoppedPublish(context, AFTER_ITS_JOURNAL)
  const page = join(project.outputDirectory, 'queue.html')
  const manifestPath = join(project.outputDirectory, 'codebook-wiki.json')
  const [published, manifest] = await Promise.all(
    [page, manifestPath].map((path) => readFile(path, 'utf8')),
  )
  await writeFile(page, 'Edited page')
  await writeFile(manifestPath, '{}')

  // Act
  const refusal = await recoverWikiPublication(project).catch(messageOf)
  const journalAfterRefusal = await readFile(journalOf(project), 'utf8')
  await writeFile(page, published)
  await rm(`${project.outputDirectory}.publish-lock.json`)
  const recovery = await recoverWikiPublication(project)

  // Assert
  assert.equal(
    refusal,
    `A published Wiki file changed after generation: queue.html${CHANGED_PAGE_STEP}`,
  )
  assert.equal(recovery.status, 'manifest-restored')
  assert.equal(await readFile(manifestPath, 'utf8'), manifest)
  assert.equal(await readFile(recovery.modifiedManifestBackup, 'utf8'), '{}')
  assert.equal(
    await readFile(recovery.journalPutAside, 'utf8'),
    journalAfterRefusal,
  )
})

// Value: protects=the learner's Wiki and own files when the publish was stopped between its two moves and the project moved then; fails_when=the recovery puts the journal aside and says that there is no Wiki, while it lies in a folder that nothing names any more; why_new=Issue 571 (found while building it)
test('a recovery beside a journal of the old place names the kept Wiki when the Wiki folder is missing, and goes on once it is back', async (context) => {
  // Arrange
  const { project, journal } = await movedAfterStoppedPublish(
    context,
    BETWEEN_ITS_MOVES,
  )
  const kept = join(dirname(project.outputDirectory), basename(journal.backup))

  // Act
  const refusal = await recoverWikiPublication(project).catch(messageOf)
  await rename(kept, project.outputDirectory)
  const recovery = await recoverWikiPublication(project)

  // Assert
  assert.equal(
    refusal,
    `The Wiki folder ${project.outputDirectory} is missing, and the publication journal beside it was left by a publish in another project folder, so it is not carried out here. That publish kept the prior Wiki and the learner’s files in ${kept}. Nothing was moved. Show this to the learner; once they agree, move that folder back to ${project.outputDirectory}, then run --recover again.`,
  )
  assert.equal(recovery.status, 'publish-lock-removed')
  assert.equal(
    await readFile(join(project.outputDirectory, 'my-notes.txt'), 'utf8'),
    'mine\n',
  )
})

// Value: protects=the learner who deleted the Wiki of a moved project and starts anew; fails_when=a journal of the old place stands in the way for good, because an older version that some publish kept is taken for the one this journal is about; why_new=Issue 571, criterion 6
test('a journal of the old place is put aside when the Wiki was deleted, whatever older version lies beside it', async (context) => {
  // Arrange
  const { project } = await movedAfterStoppedPublish(context, AFTER_ITS_JOURNAL)
  await rename(
    project.outputDirectory,
    `${project.outputDirectory}.previous-6f1c2a7e-0b1d-4c3e-8f5a-9d7b6c5e4f3a`,
  )

  // Act
  const { status, journalPutAside } = await recoverWikiPublication(project)
  const { draft } = await prepareWikiStage(project)

  // Assert
  assert.equal(status, 'publish-lock-removed')
  assert.equal((await stat(journalPutAside)).isFile(), true)
  assert.deepEqual(await readdir(draft), [])
})

// Value: protects=the prior Wiki when the first publish at the new place is stopped between its two moves: that Wiki still names the old place; fails_when=the recovery reads the kept folder as another project's, since its name is no longer the Wiki folder's, and the learner has no Wiki; why_new=Issue 571 (found while building it); seam=a publisher process killed between its moves
test('the recovery of a publish stopped at the new place moves the Wiki of the old place back', async (context) => {
  // Arrange
  const original = await publishedProject(context)
  const project = projectAt(join(original.parent, 'moved'))
  await rename(original.projectRoot, project.projectRoot)
  const before = await filesBelow(project.outputDirectory)
  const { draft, stage } = await prepareWikiStage({ ...project, resume: true })
  const stdout = stopPublish(
    project,
    draft,
    BETWEEN_ITS_MOVES({ stage, beside: dirname(project.outputDirectory) }),
  )
  const isMissing = await stat(project.outputDirectory).then(
    () => false,
    () => true,
  )

  // Act
  const { status } = await recoverWikiPublication(project)

  // Assert
  assert.deepEqual({ stdout, isMissing }, { stdout: '', isMissing: true })
  assert.equal(status, 'previous-restored')
  assert.deepEqual(await filesBelow(project.outputDirectory), before)
})

// Value: protects=the work of a chat that a move left half way: it is of the old place; fails_when=its draft is offered or taken here, its candidate is published here, or any of its files is changed; why_new=Issue 571, criterion 6
test('a draft and a candidate of the old place are neither offered nor published at the new one, and stay as they are', async (context) => {
  // Arrange
  const original = await publishedProject(context)
  const { scratch, stage } = await prepareWikiStage(original)
  await writeFiles(join(scratch, 'draft'), {
    'queue.html': '<h2>Half way</h2>',
  })
  await writeFiles(scratch, { 'notes.md': 'Read src/queue.ts.\n' })
  const project = projectAt(join(original.parent, 'moved'))
  await rename(original.projectRoot, project.projectRoot)
  const [oldScratch, oldStage] = [scratch, stage].map((folder) =>
    folder.replace(original.projectRoot, project.projectRoot),
  )
  const before = await Promise.all([oldScratch, oldStage].map(filesBelow))

  // Act
  const status = await wikiDraftStatus(project)
  const prepared = await prepareWikiStage({ ...project, resume: true })
  const refusals = await Promise.all([
    publishWikiDraft({
      ...project,
      draftDirectory: join(oldScratch, 'draft'),
    }).catch(messageOf),
    publishWiki({ ...project, stageDirectory: oldStage }).catch(messageOf),
  ])

  // Assert
  assert.deepEqual(status.drafts, [])
  assert.deepEqual(
    [prepared.resumed, prepared.openDrafts],
    [undefined, undefined],
  )
  assert.match(refusals[0], /is no draft that --prepare made for this project/)
  assert.match(refusals[1], /The Wiki manifest does not identify this project/)
  assert.deepEqual(
    await Promise.all([oldScratch, oldStage].map(filesBelow)),
    before,
  )
})
