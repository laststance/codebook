import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { mkdir, readFile, realpath, rename, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  prepareWikiStage,
  publishWiki,
  publishWikiDraft,
  recoverWikiPublication,
  wikiDraftStatus,
} from '../../skills/codebook/publish-wiki.mjs'

import { draftWith, projectWith, writeFiles } from './utils/draftedProject.mjs'
import {
  commitWiki,
  DRAFT,
  FILES,
  filesBelow,
  git,
  messageOf,
  projectAt,
  publishedProject,
  readRecord,
  rewriteRecord,
  sha256Of,
  updateWiki,
} from './utils/movedProject.mjs'

/** Records every path that the publisher looks up by `statSync` until the test ends. */
function recordLooks(context) {
  const looks = []
  const { statSync } = fs
  context.mock.method(fs, 'statSync', (path, options) => {
    looks.push(String(path))
    return statSync(path, options)
  })
  syncBuiltinESMExports()
  context.after(() => {
    context.mock.restoreAll()
    syncBuiltinESMExports()
  })
  return looks
}

// Value: protects=the learner who asks a chat for the Wiki of a cloned repository: on Windows a look at a path such as \\host\share opens a connection to that host; fails_when=the project that its manifest names and the one that its record names are compared through the disk; why_new=review round of Cycle 0230; no_claim=what Windows does with such a look
test('no step looks up a path that only the Wiki of a cloned repository names', async (context) => {
  // Arrange: manifest and record name one folder in two Unicode forms.
  const project = await publishedProject(context)
  await rewriteRecord(project, (record, manifest) => {
    manifest.repositoryRoot = '\\\\evil.example\\share\\caf\u00e9'
    record.repositoryRoot = '\\\\evil.example\\share\\cafe\u0301'
    record.output = `${record.repositoryRoot}\\.codebook\\wiki`
  })
  const looks = recordLooks(context)

  // Act
  const status = await wikiDraftStatus(project)
  const { status: recovery } = await recoverWikiPublication(project)
  await prepareWikiStage({ ...project, resume: true })

  // Assert
  assert.deepEqual(
    { published: status.published, recovery },
    { published: true, recovery: 'published-current' },
  )
  assert.deepEqual(
    looks.filter((path) => path.includes('evil')),
    [],
  )
})

for (const { fault, change } of [
  {
    fault: 'has no source index',
    change: (manifest) => delete manifest.includedSources,
  },
  {
    fault: 'has a source index that is no list',
    change: (manifest) => (manifest.includedSources = { path: 'README.md' }),
  },
  {
    fault: 'names one source file by a second spelling',
    change: ({ includedSources: [first], includedSources }) =>
      includedSources.push({ ...first, path: `./${first.path}` }),
  },
  {
    fault: 'names one source file twice',
    change: ({ includedSources }) => includedSources.push(includedSources[0]),
  },
  {
    fault: 'names a source file outside the project',
    change: ({ includedSources }) => (includedSources[0].path = '../a.ts'),
  },
])
  // Value: protects=the chat that updates the Wiki of a cloned repository; fails_when=a crafted index ends in an error of the program, or one file is read as often as the index finds names for it; why_new=review round of Cycle 0230
  test(`a published Wiki whose manifest ${fault} is refused with its reason, and nothing is changed`, async (context) => {
    // Arrange
    const project = await publishedProject(context)
    await rewriteRecord(project, (_record, manifest) => change(manifest))
    const before = await filesBelow(project.projectRoot)

    // Act
    const refusals = await Promise.all(
      [wikiDraftStatus, prepareWikiStage].map((step) =>
        step(project).then(() => 'taken over', messageOf),
      ),
    )

    // Assert
    for (const refusal of refusals)
      assert.match(
        refusal,
        /^The manifest of the published Wiki lists its source files in a form that cannot be read: .* Move the Wiki folder aside, then prepare again, which begins a new Wiki\.$/,
      )
    assert.deepEqual(await filesBelow(project.projectRoot), before)
  })

// Value: protects=a file of the learner that Git ignores, in a clone whose Wiki names it as a source: nothing of it may get into a Wiki that is committed later; fails_when=the update names it to the chat, or the published manifest holds its hash; why_new=review round of Cycle 0230
test('an ignored file that only the Wiki of another place names is neither told to the chat nor indexed', async (context) => {
  // Arrange
  const original = await publishedProject(context)
  await rewriteRecord(original, (_record, { includedSources }) => {
    for (const path of ['local/settings.txt', 'notes.txt'])
      includedSources.push({ path, sha256: 'a'.repeat(64) })
  })
  const project = projectAt(join(original.parent, 'clone'))
  await rename(original.projectRoot, project.projectRoot)
  await writeFiles(project.projectRoot, {
    '.gitignore': `${FILES['.gitignore']}local/\nnotes.txt\n`,
    'local/settings.txt': 'mine\n',
    'notes.txt': 'mine too\n',
  })

  // Act
  const { update } = await updateWiki(project)

  // Assert
  assert.deepEqual(update.changed, ['src/queue.ts (cited by queue.html)'])
  assert.deepEqual(update.removed, ['local/settings.txt', 'notes.txt'])
  const manifest = JSON.parse((await readRecord(project)).manifestText)
  assert.deepEqual(manifest.includedSources.map(({ path }) => path).sort(), [
    'README.md',
    'src/queue.ts',
  ])
})

// Value: protects=a Wiki in a folder with an accent or a dakuten in its name, cloned on a Mac: Git writes the name in one character where macOS kept two; fails_when=the clone's Wiki is refused as another project's; why_new=review round of Cycle 0230
test('a Wiki in a folder whose name has another Unicode form in the clone is taken over', async (context) => {
  // Arrange
  const { projectRoot } = await publishedProject(context)
  const project = {
    projectRoot,
    outputDirectory: join(projectRoot, 'docs/cafe\u0301/wiki'),
  }
  await mkdir(dirname(project.outputDirectory), { recursive: true })
  await rename(join(projectRoot, '.codebook/wiki'), project.outputDirectory)
  await rewriteRecord(project, (record, manifest) => {
    record.repositoryRoot = manifest.repositoryRoot = '/work/original'
    record.output = '/work/original/docs/caf\u00e9/wiki'
  })

  // Act
  const { published } = await wikiDraftStatus(project)

  // Assert
  assert.equal(published, true)
})

// Value: protects=a Wiki outside the project whose project folder's name changed its Unicode form alone, as a copy through another file system does; fails_when=it is refused with the untrue sentence that it belongs to another project; why_new=review round of Cycle 0230
test('a Wiki outside the project stays this project’s when the project folder’s name changed only its Unicode form', async (context) => {
  // Arrange
  const { parent, projectRoot } = await publishedProject(context, 'cafe\u0301')
  const project = {
    projectRoot,
    outputDirectory: join(await realpath(parent), 'shared/wiki'),
  }
  const { draft } = await draftWith(project, DRAFT)
  await publishWikiDraft({ ...project, draftDirectory: draft })
  await rewriteRecord(project, (record, manifest) => {
    record.repositoryRoot = manifest.repositoryRoot =
      projectRoot.normalize('NFC')
  })

  // Act
  const { published } = await wikiDraftStatus(project)

  // Assert
  assert.equal(published, true)
})

// Value: protects=two checkouts that both updated a committed Wiki and then merged: every file of the Wiki is in conflict; fails_when=each step only says that the record is invalid, or the way that it names leaves the Wiki in conflict or with pages of the other side; why_new=review round of Cycle 0230; seam=none (real Git)
test('after a merge of two updates each step names the way out, and an update goes on from the side that was taken', async (context) => {
  // Arrange
  const original = await publishedProject(context)
  commitWiki(original.projectRoot)
  const clone = projectAt(join(original.parent, 'clone'))
  git(original.parent, 'clone', '-q', original.projectRoot, 'clone')
  await updateWiki(original)
  commitWiki(original.projectRoot)
  await updateWiki(clone)
  commitWiki(clone.projectRoot)
  assert.throws(() =>
    git(
      clone.projectRoot,
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@example.com',
      'pull',
      '-q',
      '--no-rebase',
    ),
  )

  // Act
  const refusals = await Promise.all(
    [wikiDraftStatus, prepareWikiStage, recoverWikiPublication].map((step) =>
      step(clone).then(() => 'taken over', messageOf),
    ),
  )
  const command = `git restore --source=HEAD --staged --worktree -- ".codebook/wiki"`
  execSync(command, { cwd: clone.projectRoot })

  // Assert
  for (const refusal of refusals)
    assert.equal(
      refusal,
      `The Wiki publication record holds the conflict marks of a Git merge: two updates of this Wiki met, and each had written all of its files. Nothing was changed. Settle no mark by hand. Take the whole Wiki folder of one side: run ${command} in ${clone.projectRoot}. Then update the Wiki, which brings it to the merged source.`,
    )
  assert.equal(String(git(clone.projectRoot, 'status', '--porcelain')), '')
  await writeFiles(clone.projectRoot, {
    'src/queue.ts': 'waiting.push(letter)\n',
  })
  const { draft } = await prepareWikiStage({ ...clone, resume: true })
  await publishWikiDraft({
    ...clone,
    draftDirectory: draft,
    readAgain: ['src/queue.ts'],
  })
  assert.equal((await readRecord(clone)).repositoryRoot, clone.projectRoot)
})

// Value: protects=the learner whose Wiki came here without its publication record, as from a tool that leaves out what it does not know; fails_when=the preparation sends the chat to --adopt-existing, which refuses it as well, so nothing goes on; why_new=review round of Cycle 0230
test('a Wiki of a moved project without its publication record is refused with the way out, also for an adoption', async (context) => {
  // Arrange
  const original = await publishedProject(context)
  const project = projectAt(join(original.parent, 'moved'))
  await rename(original.projectRoot, project.projectRoot)
  await rm(join(project.outputDirectory, 'codebook-publication.json'))

  // Act
  const refusals = await Promise.all(
    [
      () => prepareWikiStage(project),
      () => prepareWikiStage({ ...project, adoptExisting: true }),
      () => wikiDraftStatus(project),
    ].map((step) => step().then(() => 'taken over', messageOf)),
  )

  // Assert
  for (const refusal of refusals)
    assert.equal(
      refusal,
      `The Wiki in ${project.outputDirectory} has no publication record (codebook-publication.json), and its manifest names another project folder, so nobody can tell whether it is this project’s as it was published. Nothing was changed. If it came here with the project, bring that file back into the Wiki folder as it was published, from Git or from where the project came. If nobody has it, move the whole Wiki folder aside and prepare again, which begins a new Wiki. --adopt-existing does not take it.`,
    )
})

// Value: protects=a page whose name a shell would read as a command, in the Wiki of a cloned repository; fails_when=the refusal writes that name into a command that the chat runs; why_new=review round of Cycle 0230
test('the command that brings a page back never holds a name that a shell reads otherwise', async (context) => {
  // Arrange
  const project = await publishedProject(context)
  await rewriteRecord(project, (record, manifest) => {
    record.repositoryRoot = manifest.repositoryRoot = '/old'
    record.output = '/old/.codebook/wiki'
    manifest.assets.push('$(touch owned).png')
    manifest.ownedFiles['$(touch owned).png'] = sha256Of('')
  })

  // Act
  const refusal = await prepareWikiStage(project).catch(messageOf)

  // Assert
  assert.match(
    refusal,
    /^A published Wiki file is missing: \.codebook\/wiki\/\$\(touch owned\)\.png\. /,
  )
  assert.match(
    refusal,
    /run git checkout HEAD -- "<that file’s path>" in \S+ \(/,
  )
})

for (const { place, change, refusal } of [
  {
    place: 'the project’s folder before a move',
    change: (record) => (record.repositoryRoot = '/work/old'),
    refusal:
      'This Wiki candidate was prepared in another project folder, as one that was renamed or moved since, so it is not used here. Nothing was changed. Run --prepare again; the pages in that candidate stay there to read.',
  },
  {
    place: 'another Wiki folder of this project',
    change: (record) => (record.output = '/work/docs/wiki'),
    refusal: 'Use --prepare before editing a Wiki candidate for this output.',
  },
])
  // Value: protects=the published Wiki from a candidate of another place, also one whose manifest a chat rewrote for this place; fails_when=it is published here, or its refusal calls a record invalid that is not; why_new=review round of Cycle 0230 (no test failed without this check)
  test(`a candidate whose record names ${place} is not published, and the refusal says why`, async (context) => {
    // Arrange
    const project = await publishedProject(context)
    const { stage } = await prepareWikiStage(project)
    const [record, manifest] = await Promise.all(
      ['codebook-publication.json', 'codebook-wiki.json'].map(async (name) =>
        JSON.parse(await readFile(join(stage, name), 'utf8')),
      ),
    )
    // An update is newer than the Wiki that it replaces.
    manifest.generated.at = '2099-01-01T00:00:00Z'
    change(record)
    await writeFiles(stage, {
      'codebook-publication.json': JSON.stringify(record),
      'codebook-wiki.json': JSON.stringify(manifest),
    })
    const before = await filesBelow(project.outputDirectory)

    // Act
    const answer = await publishWiki({
      ...project,
      stageDirectory: stage,
    }).then(() => 'published', messageOf)

    // Assert
    assert.equal(answer, refusal)
    assert.deepEqual(await filesBelow(project.outputDirectory), before)
  })

for (const { form, excluded, named } of [
  { form: 'a shell’s extended glob', excluded: '+(a|aa)b', named: '+(a|aa)b' },
  { form: 'a range in braces', excluded: 'src/{1..3}', named: 'src/{1..3}' },
  { form: 'braces that do not pair', excluded: 'src/{a,b', named: 'src/{a,b' },
  {
    form: 'more characters than a path has',
    excluded: `src/${'*a'.repeat(500)}`,
    named: `src/${'*a'.repeat(57)}*…`,
  },
])
  // Value: protects=the learner whose Wiki leaves files out: the reader can only leave out what it can read; fails_when=an exclusion that no reader understands is published, or the chat is not told how to write it; why_new=review round of Cycle 0230
  test(`a draft whose plan leaves files out by ${form} is refused with the forms that are read`, async (context) => {
    // Arrange
    const project = await projectWith(context, FILES)
    const { draft } = await draftWith(project, {
      ...DRAFT,
      'wiki.json': { ...DRAFT['wiki.json'], excludedPaths: [excluded] },
    })

    // Act
    const refusal = await publishWikiDraft({
      ...project,
      draftDirectory: draft,
    }).then(() => 'published', messageOf)

    // Assert
    assert.ok(
      refusal.includes(
        `excludedPaths has “${named}”, which Codebook does not read. Write a file, a folder, or a pattern with *, **, ?, {a,b} and [a-z], each of at most 1000 characters.`,
      ),
      refusal,
    )
  })
