import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { register } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  prepareWikiStage,
  publishWikiDraft,
  wikiDraftStatus,
} from '../../skills/codebook/publish-wiki.mjs'

import {
  draftWith,
  projectWith,
  restFor,
  writeFiles,
} from './utils/draftedProject.mjs'
import { swapBeforeWriting } from './utils/swappedFolderFileSystem.mjs'

const FILES = {
  'src/queue.ts': 'export function send(letter) {\n  waiting.push(letter)\n}\n',
  '.gitignore': '.codebook/\n',
}
const PLAN = {
  language: 'en',
  pages: [
    { path: 'index.html', section: 'Start', title: 'What it sends' },
    { path: 'queue.html', section: 'Start', title: 'The queue' },
  ],
}
const FIRST_PAGE =
  '<h2>Letters</h2><p>It <a href="source:src/queue.ts#waiting.push(letter)">keeps letters</a>.</p>'

/** The message with which a promise is refused. @example await refusalOf(prepareWikiStage(project)) */
const refusalOf = (promise) =>
  promise.then(
    () => assert.fail('Nothing was refused.'),
    (error) => error.message,
  )

// Value: protects=the work of a chat that stopped half way; fails_when=a finished page or the notes are lost, the new chat writes into the old folder, or the answer does not say what is missing
test('a new chat gets a copy of the draft that was written last, with its notes and the names of the missing pages', async (context) => {
  // Arrange: two chats stopped; the second one came further.
  const project = await projectWith(context, FILES)
  const older = await draftWith(project, { 'wiki.json': PLAN })
  const newer = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': FIRST_PAGE,
  })
  await writeFile(join(newer.scratch, 'notes.md'), 'The queue is a list.\n')
  await restFor(older.scratch, 40)
  await restFor(newer.scratch, 20)

  // Act
  const resumed = await prepareWikiStage({ ...project, resume: true })

  // Assert
  assert.deepEqual(resumed.resumed, {
    from: newer.scratch,
    written: ['index.html'],
    notWritten: ['queue.html'],
    changedSources: [],
  })
  assert.notEqual(resumed.scratch, newer.scratch)
  assert.equal(
    await readFile(join(resumed.scratch, 'notes.md'), 'utf8'),
    'The queue is a list.\n',
  )
  // The new chat finishes and publishes; the old draft stays as its chat left it.
  await writeFiles(resumed.draft, {
    'queue.html':
      '<h2>Queue</h2><p><a href="source:src/queue.ts#function send">One function</a> fills it.</p>',
  })
  await publishWikiDraft({ ...project, draftDirectory: resumed.draft })
  assert.deepEqual(await readdir(newer.draft), ['index.html', 'wiki.json'])
  assert.equal(
    (await stat(join(project.outputDirectory, 'queue.html'))).isFile(),
    true,
  )
})

// Value: protects=a chat that is still thinking: two chats never work from one draft at once without somebody saying that the first has stopped; fails_when=a draft written to a moment ago is taken over silently, or cannot be taken over by name
test('a draft that was written to a moment ago is refused with its name, and is taken over when it is named', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const running = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': FIRST_PAGE,
  })

  // Act
  const refusal = await refusalOf(
    prepareWikiStage({ ...project, resume: true }),
  )
  const named = await prepareWikiStage({
    ...project,
    resume: true,
    draftDirectory: running.draft,
  })

  // Assert
  assert.equal(
    refusal,
    `Another chat wrote to the draft ${running.draft} less than 10 minutes ago, so it may still be at work. If you are that chat, go on in that folder. When that chat has stopped, run this again with --draft ${running.draft}.`,
  )
  assert.deepEqual(named.resumed.written, ['index.html'])
})

// Value: protects=reading is the longer part of the work, so notes alone are worth going on with; fails_when=a chat that stopped before its plan leaves nothing to the next one
test('notes without a plan go on too', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { scratch } = await draftWith(project, {})
  await writeFile(join(scratch, 'notes.md'), 'Read src/queue.ts whole.\n')
  await restFor(scratch, 20)

  // Act
  const resumed = await prepareWikiStage({ ...project, resume: true })

  // Assert
  assert.deepEqual(resumed.resumed, {
    from: scratch,
    written: [],
    notWritten: [],
    changedSources: [],
  })
  assert.equal(
    await readFile(join(resumed.scratch, 'notes.md'), 'utf8'),
    'Read src/queue.ts whole.\n',
  )
})

// Value: protects=a cloned repository cannot hand its own pages to a chat as work already done, and the learner's own draft goes on also after a `git add`; fails_when=a copy of a draft's folder is offered, or the one that was made here is not
test('a draft that came as a copy is no work in progress, and the one that was made here is, whatever Git tracks', async (context) => {
  // Arrange: a clone brings the files of a draft in a folder of its own.
  const project = await projectWith(context, {
    'src/queue.ts': FILES['src/queue.ts'],
  })
  const { scratch, draft } = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': FIRST_PAGE,
  })
  await cp(scratch, join(project.projectRoot, '.codebook/scratch/run-copied'), {
    recursive: true,
  })
  execFileSync('git', ['add', '-A'], { cwd: project.projectRoot })
  await restFor(join(project.projectRoot, '.codebook/scratch'), 20)

  // Act
  const status = await wikiDraftStatus(project)
  const prepared = await prepareWikiStage({ ...project, resume: true })

  // Assert
  assert.deepEqual(
    status.drafts.map((state) => state.draft),
    [draft],
  )
  assert.equal(prepared.resumed.from, scratch)
})

// Value: protects=a Wiki is never published from pages whose files nobody compared; fails_when=a preparation that ended half way leaves a draft that can go on
test('a preparation that ended before it was through leaves no draft', async (context) => {
  // Arrange: the preparation ends where it notes what the source files are known by.
  const project = await projectWith(context, FILES)
  register(new URL('./utils/markedCopyHooks.mjs', import.meta.url))
  const interrupted =
    await import('../../skills/codebook/publish-wiki.mjs?swapped-folder')
  swapBeforeWriting(
    (path) => path.endsWith('sources.json'),
    () => {
      throw new Error('The terminal was closed.')
    },
  )

  // Act
  const ended = await refusalOf(interrupted.prepareWikiStage(project))
  const [run] = await readdir(join(project.projectRoot, '.codebook/scratch'))
  const draft = join(project.projectRoot, '.codebook/scratch', run, 'draft')
  await writeFiles(draft, {
    'wiki.json': JSON.stringify(PLAN),
    'index.html': FIRST_PAGE,
  })
  const status = await wikiDraftStatus(project)
  const refusal = await refusalOf(
    publishWikiDraft({ ...project, draftDirectory: draft }),
  )

  // Assert
  assert.equal(ended, 'The terminal was closed.')
  assert.deepEqual(status.drafts, [])
  assert.match(refusal, /is no draft that --prepare made/)
})

// Value: protects=finished pages while the plan holds a mistake; fails_when=the draft counts as empty, so its pages are written again
test('pages under a plan that cannot be read are named with what is wrong, and go on', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { scratch } = await draftWith(project, {
    'wiki.json': '{ "pages": [, ] }',
    'index.html': FIRST_PAGE,
  })
  await restFor(scratch, 20)

  // Act
  const [state] = (await wikiDraftStatus(project)).drafts
  const { resumed } = await prepareWikiStage({ ...project, resume: true })

  // Assert
  assert.deepEqual(state.written, ['index.html'])
  assert.match(state.planProblem, /^wiki\.json: is no valid JSON/)
  assert.deepEqual(resumed.written, ['index.html'])
  assert.match(resumed.planProblem, /^wiki\.json: is no valid JSON/)
})

// Value: protects=the difference an update has to work through, and what a stopped chat did of it; fails_when=a stopped update reads as complete, forgets the added file, or its untouched copy hides the draft that holds work
test('a stopped update tells again what changed and which files its chat has rewritten', async (context) => {
  // Arrange: a published Wiki, a new file, and a chat that stopped after its first page.
  const project = await projectWith(context, FILES)
  const first = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': FIRST_PAGE,
    'queue.html': FIRST_PAGE,
  })
  await publishWikiDraft({ ...project, draftDirectory: first.draft })
  await writeFiles(project.projectRoot, { 'src/post.ts': 'export {}\n' })
  const stopped = await draftWith(project, {
    'index.html': `${FIRST_PAGE}<h2>Post</h2><p>New.</p>`,
  })
  await restFor(stopped.scratch, 20)

  // Act
  const next = await prepareWikiStage(project)
  const { drafts } = await wikiDraftStatus(project)
  const resumed = await prepareWikiStage({ ...project, resume: true })

  // Assert: the copy that nobody touched is no work in progress.
  assert.deepEqual(
    next.openDrafts.map(({ lastWrite, ...draft }) => draft),
    [
      {
        draft: stopped.draft,
        written: 2,
        notWritten: 0,
        goOnWith: `--prepare --resume --draft ${stopped.draft}`,
      },
    ],
  )
  assert.deepEqual(
    drafts.map(({ draft, rewritten, update }) => ({
      draft,
      rewritten,
      update,
    })),
    [
      {
        draft: stopped.draft,
        rewritten: ['index.html'],
        update: { added: ['src/post.ts'], changed: [], removed: [] },
      },
    ],
  )
  assert.deepEqual(resumed.resumed.rewritten, ['index.html'])
  assert.deepEqual(resumed.update.added, ['src/post.ts'])
})

// Value: protects=a chat that names a draft goes on there; fails_when=the name is passed over and an empty draft begins
test('a draft that is named without --resume is refused, and a project where nothing was prepared has no draft', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)

  // Act
  const status = await wikiDraftStatus(project)
  const refusal = await refusalOf(
    prepareWikiStage({ ...project, draftDirectory: '/somewhere/draft' }),
  )

  // Assert
  assert.deepEqual(status, {
    output: project.outputDirectory,
    published: false,
    drafts: [],
  })
  assert.match(refusal, /needs --resume beside it/)
})

// Value: protects=the published Wiki: a draft begun from an older one would bring back old text; fails_when=a draft is offered after it, or another one, was published
test('no draft is open any more once a Wiki was published', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const left = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': FIRST_PAGE,
  })
  const done = await draftWith(project, {
    'wiki.json': { language: 'en', pages: [PLAN.pages[0]] },
    'index.html': FIRST_PAGE,
  })
  const before = await wikiDraftStatus(project)
  await publishWikiDraft({ ...project, draftDirectory: done.draft })

  // Act
  const after = await wikiDraftStatus(project)
  const refusal = await refusalOf(
    prepareWikiStage({ ...project, resume: true, draftDirectory: left.draft }),
  )

  // Assert
  assert.equal(before.drafts.length, 2)
  assert.deepEqual(after, {
    output: project.outputDirectory,
    published: true,
    drafts: [],
  })
  assert.match(refusal, /is no open draft of this Wiki, and there is none/)
})

// Value: protects=a chat that lost its place finds it without reading everything again; fails_when=the state names no missing page or no changed source, or asking for it changes a file
test('the state of a draft names its written and missing pages and the cited files that changed, and changes nothing', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { scratch, draft } = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': FIRST_PAGE,
  })
  await restFor(scratch, 20)
  await writeFiles(project.projectRoot, { 'src/queue.ts': 'export {}\n' })
  const filesBefore = await readdir(project.projectRoot, { recursive: true })

  // Act
  const status = await wikiDraftStatus(project)

  // Assert
  const [{ lastWrite, ...state }] = status.drafts
  assert.deepEqual(state, {
    draft,
    written: ['index.html'],
    notWritten: ['queue.html'],
    changedSources: ['src/queue.ts (cited by index.html)'],
  })
  assert.equal(Date.now() - Date.parse(lastWrite) > 19 * 60_000, true)
  assert.deepEqual(
    await readdir(project.projectRoot, { recursive: true }),
    filesBefore,
  )
})

// Value: protects=every other Wiki and draft of the project; fails_when=one draft whose page is a folder ends the preparation of a new one or the state of all
test('a draft that holds a folder in place of a page stops neither the state nor a new preparation', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const broken = await draftWith(project, { 'wiki.json': PLAN })
  await mkdir(join(broken.draft, 'index.html'))
  const sound = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': FIRST_PAGE,
  })

  // Act
  const { drafts } = await wikiDraftStatus(project)
  const prepared = await prepareWikiStage(project)
  const refusal = await refusalOf(
    publishWikiDraft({ ...project, draftDirectory: broken.draft }),
  )

  // Assert
  assert.equal(
    drafts.some(
      ({ draft, written }) => draft === sound.draft && written.length === 1,
    ),
    true,
  )
  assert.equal((await stat(prepared.draft)).isDirectory(), true)
  assert.match(refusal, /index\.html: cannot be read \(EISDIR\)/)
})

// Value: protects=the next preparation into the same candidate folder; fails_when=a preparation that could not write its draft (a full disk) leaves its candidate, so the same command is refused from then on
test('a preparation that cannot write its draft takes its candidate away again', async (context) => {
  // Arrange: the disk is full when the list of the source files is written.
  const project = await projectWith(context, FILES)
  const stageDirectory = join(project.projectRoot, '.codebook/candidate')
  register(new URL('./utils/markedCopyHooks.mjs', import.meta.url))
  const interrupted =
    await import('../../skills/codebook/publish-wiki.mjs?swapped-folder')
  let isDiskFull = true
  swapBeforeWriting(
    (path) => path.endsWith('sources.json'),
    () => {
      if (isDiskFull) throw new Error('No space left on device.')
    },
  )

  // Act
  const ended = await refusalOf(
    interrupted.prepareWikiStage({ ...project, stageDirectory }),
  )
  isDiskFull = false
  const prepared = await prepareWikiStage({ ...project, stageDirectory })

  // Assert
  assert.equal(ended, 'No space left on device.')
  assert.equal(prepared.stage, stageDirectory)
})

// Value: protects=the pages of every other chat; fails_when=one draft whose list of source files is gone ends the state of all
test('the state names a damaged draft with what is wrong, and the others with their pages', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const damaged = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': FIRST_PAGE,
  })
  await rm(join(damaged.scratch, 'sources.json'))
  const sound = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': FIRST_PAGE,
  })

  // Act
  const { drafts } = await wikiDraftStatus(project)

  // Assert
  const stateOf = ({ draft }) => drafts.find((state) => state.draft === draft)
  assert.deepEqual(stateOf(sound).notWritten, ['queue.html'])
  assert.equal(stateOf(sound).problem, undefined)
  assert.deepEqual(stateOf(damaged).written, ['index.html'])
  assert.match(stateOf(damaged).problem, /cannot be read .*Prepare again/)
})
