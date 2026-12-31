import assert from 'node:assert/strict'
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  prepareWikiStage,
  publishWikiDraft,
  recoverWikiPublication,
} from '../../skills/codebook/publish-wiki.mjs'

import { draftWith, writeFiles } from './utils/draftedProject.mjs'
import {
  AFTER_ITS_JOURNAL,
  BETWEEN_ITS_MOVES,
  DRAFT,
  FILES,
  filesBelow,
  journalOf,
  messageOf,
  movedAfterStoppedPublish,
  projectAt,
  publishedProject,
  sha256Of,
  stopPublish,
  updateWiki,
} from './utils/movedProject.mjs'

const lockOf = ({ outputDirectory }) => `${outputDirectory}.publish-lock.json`

/** An owner of another computer, in the form that the publisher writes. */
const OWNER_ELSEWHERE = {
  host: 'devbox',
  space: 'linux@1',
  boot: { id: 'boot-1' },
  start: 'linux:42',
  machine: 'd'.repeat(64),
}

for (const { stop, killAtOf, isUpdate, recovered } of [
  {
    stop: 'its first publish',
    killAtOf: AFTER_ITS_JOURNAL,
    isUpdate: false,
    recovered: 'no-prior-wiki',
  },
  {
    stop: 'an update between its two moves',
    killAtOf: BETWEEN_ITS_MOVES,
    isUpdate: true,
    recovered: 'previous-restored',
  },
])
  // Value: protects=the learner with two projects that write their Wikis into one folder outside both; fails_when=the recovery of one takes the journal of the other for one that came with a move, puts it aside and deletes the lock and the kept bytes, so the other cannot recover its stopped publish; why_new=review round of Cycle 0230; seam=a publisher process killed after its journal
  test(`the recovery of one project leaves ${stop} of its neighbour in a shared folder alone, which then recovers`, async (context) => {
    // Arrange
    const { parent, projectRoot } = await publishedProject(context, 'a')
    const shared = join(await realpath(parent), 'shared/wiki')
    const owner = { projectRoot, outputDirectory: shared }
    const neighbour = {
      projectRoot: join(parent, 'b'),
      outputDirectory: shared,
    }
    await mkdir(neighbour.projectRoot)
    await writeFiles(neighbour.projectRoot, FILES)
    const first = await draftWith(owner, DRAFT)
    if (isUpdate)
      await publishWikiDraft({ ...owner, draftDirectory: first.draft })
    const { draft, stage } = isUpdate
      ? await prepareWikiStage({ ...owner, resume: true })
      : first
    stopPublish(owner, draft, killAtOf({ stage, beside: dirname(shared) }))
    const before = await filesBelow(dirname(shared))

    // Act
    const answers = await Promise.all(
      [recoverWikiPublication, prepareWikiStage].map((step) =>
        step(neighbour).then(() => 'done', messageOf),
      ),
    )

    // Assert
    assert.equal(
      answers[0],
      'The Wiki publication journal does not identify this output; inspect it without moving files.',
    )
    assert.match(answers[1], /holds its publish lock/)
    assert.deepEqual(await filesBelow(dirname(shared)), before)
    assert.equal((await recoverWikiPublication(owner)).status, recovered)
  })

// Value: protects=the learner who asks the shared folder's neighbour for an update once only the journal stands; fails_when=the refusal sends the chat to a recovery that would take the neighbour's journal; why_new=review round of Cycle 0230
test('a neighbour’s journal in a shared folder is told as an earlier publication, not as one of another place', async (context) => {
  // Arrange
  const { parent, projectRoot } = await publishedProject(context, 'a')
  const outputDirectory = join(await realpath(parent), 'shared/wiki')
  await mkdir(dirname(outputDirectory))
  const project = { projectRoot, outputDirectory }
  await writeFile(
    journalOf(project),
    JSON.stringify({
      projectRoot: join(parent, 'b'),
      output: outputDirectory,
      operation: 'publish',
      pid: process.pid,
    }),
  )

  // Act
  const refusal = await prepareWikiStage(project).catch(messageOf)

  // Assert
  assert.equal(
    refusal,
    `An earlier Wiki publication needs inspection. Run --recover after its process exits: ${journalOf(project)}`,
  )
})

/** Moves a project whose recovery of an edited manifest was stopped, with the staging file that it had written into the Wiki folder. */
async function movedAfterStoppedRecovery(context) {
  const { parent, ...original } = await publishedProject(context)
  const id = '6f1c2a7e-0b1d-4c3e-8f5a-9d7b6c5e4f3a'
  const manifest = await readFile(
    join(original.outputDirectory, 'codebook-wiki.json'),
    'utf8',
  )
  const staging = join(original.outputDirectory, `.codebook-restore-${id}.json`)
  await writeFile(staging, manifest)
  await writeFile(
    journalOf(original),
    JSON.stringify({
      projectRoot: original.projectRoot,
      output: original.outputDirectory,
      operation: 'restore-manifest',
      pid: 99_999_999,
      id,
      manifestSha256: sha256Of(manifest),
      modifiedManifestSha256: null,
      modifiedManifestBackup: `${original.outputDirectory}.modified-manifest-${id}.json`,
      temporaryManifest: staging,
    }),
  )
  const project = projectAt(join(parent, 'moved'))
  await rename(original.projectRoot, project.projectRoot)
  return {
    project,
    staging: staging.replace(original.projectRoot, project.projectRoot),
  }
}

// Value: protects=the Wiki folder after a recovery that was stopped at the old place; fails_when=its staging file stays there for good, counts as the learner's and carries the old path into every later Wiki; why_new=review round of Cycle 0230
test('the staging file of a recovery that stopped at the old place goes with its journal, and one that somebody wrote in stays', async (context) => {
  // Arrange
  const [untouched, written] = await Promise.all([
    movedAfterStoppedRecovery(context),
    movedAfterStoppedRecovery(context),
  ])
  await writeFile(written.staging, 'My own text')

  // Act
  await recoverWikiPublication(untouched.project)
  await recoverWikiPublication(written.project)

  // Assert
  assert.equal(
    (await readdir(untouched.project.outputDirectory)).includes(
      basename(untouched.staging),
    ),
    false,
  )
  assert.equal(await readFile(written.staging, 'utf8'), 'My own text')
})

/** Writes the journal of another place anew with another owner. */
const rewriteOwner = async (project, change) => {
  const journal = JSON.parse(await readFile(journalOf(project), 'utf8'))
  const text = JSON.stringify({ ...journal, ...change })
  await writeFile(journalOf(project), text)
  return text
}

for (const { run, change, answer } of [
  {
    run: 'may still run here',
    change: { pid: process.pid, owner: undefined },
    answer: /may still be running/,
  },
  {
    run: 'ran on another computer',
    change: { owner: OWNER_ELSEWHERE },
    answer: /^published-current$/,
  },
  {
    run: 'is named in no form that the publisher writes',
    change: { pid: 'none', owner: 'nobody' },
    answer: /^published-current$/,
  },
])
  // Value: protects=a recovery that runs in a container, which sees this project under another path: it writes a journal and no lock; fails_when=its journal is put aside under its hands, or the journal that a clone brought from another computer stops every recovery; why_new=review round of Cycle 0230
  test(`a journal of the old place without a lock whose run ${run} is ${String(answer).includes('running') ? 'kept' : 'put aside'}`, async (context) => {
    // Arrange
    const { project } = await movedAfterStoppedPublish(
      context,
      AFTER_ITS_JOURNAL,
    )
    await rm(lockOf(project))
    const text = await rewriteOwner(project, change)

    // Act
    const { status, journalPutAside } = await recoverWikiPublication(
      project,
    ).catch((error) => ({ status: error.message }))

    // Assert
    assert.match(status, answer)
    assert.equal(
      await readFile(journalPutAside ?? journalOf(project), 'utf8'),
      text,
    )
  })

for (const { beside, hasLock } of [
  { beside: 'beside a lock', hasLock: true },
  { beside: 'without a lock', hasLock: false },
])
  // Value: protects=the learner who confirmed a place gone that the journal does not name; fails_when=the journal is moved before that is noticed, and the refusal then says that nothing was moved; why_new=review round of Cycle 0230 (no test failed without this check)
  test(`a place confirmed gone that a journal of the old place ${beside} does not name is refused before anything is moved`, async (context) => {
    // Arrange
    const { project } = await movedAfterStoppedPublish(
      context,
      AFTER_ITS_JOURNAL,
    )
    if (!hasLock) await rm(lockOf(project))
    const folder = dirname(project.outputDirectory)
    const before = await filesBelow(folder)

    // Act
    const refusal = await recoverWikiPublication({
      ...project,
      goneOwners: [{ host: 'devbox', space: 'linux@1' }],
    }).catch(messageOf)

    // Assert
    assert.match(
      refusal,
      /^--gone-host and --gone-space name "devbox" \(linux@1\), but the Wiki publication journal names .* Nothing was moved\./,
    )
    assert.deepEqual(await filesBelow(folder), before)
  })

for (const { left, hasLock, ended } of [
  { left: 'a journal', hasLock: false, ended: 'published-current' },
  {
    left: 'a journal and its lock',
    hasLock: true,
    ended: 'publish-lock-removed',
  },
])
  // Value: protects=the learner whose project came from a computer that is gone, with a stopped publish; fails_when=the pair they confirmed ends the journal and is then refused for what stands after it, with the words that nothing was moved; why_new=review round of Cycle 0230
  test(`a place confirmed gone that left ${left} at the old place is ended in one recovery`, async (context) => {
    // Arrange
    const { project } = await movedAfterStoppedPublish(
      context,
      AFTER_ITS_JOURNAL,
    )
    const text = await rewriteOwner(project, { owner: OWNER_ELSEWHERE })
    const lock = JSON.parse(await readFile(lockOf(project), 'utf8'))
    await writeFile(
      lockOf(project),
      JSON.stringify({ ...lock, owner: OWNER_ELSEWHERE }),
    )
    if (!hasLock) await rm(lockOf(project))

    // Act
    const { status, journalPutAside } = await recoverWikiPublication({
      ...project,
      goneOwners: [{ host: 'devbox', space: 'linux@1' }],
    })

    // Assert
    assert.equal(status, ended)
    assert.equal(await readFile(journalPutAside, 'utf8'), text)
    await updateWiki(project)
  })

// Value: protects=the way back to a journal when the recovery after it is refused; fails_when=the refusal does not say where the journal is now; why_new=review round of Cycle 0230; seam=a lock that is no record the publisher writes
test('a recovery that is refused after it put a journal aside says where the journal is', async (context) => {
  // Arrange
  const { project } = await movedAfterStoppedPublish(context, AFTER_ITS_JOURNAL)
  await writeFile(lockOf(project), '{"note":"not a lock"}')

  // Act
  const refusal = await recoverWikiPublication(project).catch(messageOf)

  // Assert
  const [, aside] =
    /^The Wiki publish lock is invalid; it was preserved\. Before that, the journal of a publish in another project folder was put aside: (\S+)$/.exec(
      refusal,
    ) ?? []
  assert.equal(JSON.parse(await readFile(aside, 'utf8')).operation, 'publish')
})

// Value: protects=the text of a journal that a cloned repository carries: a refusal repeats none of it; fails_when=the folder that a journal names as the kept Wiki is told to the chat although the publisher never gives such a name; why_new=review round of Cycle 0230 (no test failed without this check)
test('a journal of another place that names no folder of the publisher’s own is put aside, whatever stands at that name', async (context) => {
  // Arrange
  const { project } = await movedAfterStoppedPublish(context, AFTER_ITS_JOURNAL)
  await rm(lockOf(project))
  await rewriteOwner(project, { backup: '/old/.codebook/ask me $(id)' })
  await rename(
    project.outputDirectory,
    join(dirname(project.outputDirectory), 'ask me $(id)'),
  )

  // Act
  const { status } = await recoverWikiPublication(project)

  // Assert
  assert.equal(status, 'no-prior-wiki')
})
