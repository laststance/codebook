import assert from 'node:assert/strict'
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { openProjectWithoutWiki } from './utils/openProjectWithoutWiki'

const GENERATE_COMMAND = 'codebook.generateDeepWiki'
const PUBLISHER = pathToFileURL(
  join(__dirname, '..', '..', 'skills', 'codebook', 'publish-wiki.mjs'),
).href
const EARLIER_WORK =
  'An earlier generation stopped before it was published; this one goes on with its notes and pages.'

type WikiPlace = { projectRoot: string; outputDirectory: string }

/** The steps of the shipped publisher that begin a draft and publish one. */
type Publisher = {
  prepareWikiStage: (
    place: WikiPlace,
  ) => Promise<{ stage: string; scratch: string; draft: string }>
  publishWikiDraft: (
    place: WikiPlace & { draftDirectory: string; readAgain: string[] },
  ) => Promise<unknown>
}

/** Sets the time at which everything in a folder was written last. */
async function setWrittenAt(folder: string, writtenAt: Date): Promise<void> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })
  for (const entry of entries)
    await utimes(join(entry.parentPath, entry.name), writtenAt, writtenAt)
}

/**
 * Begins a draft with the shipped publisher and writes one of its two pages, as a chat does.
 * @param writtenAt - When the chat wrote last. It prepared an hour earlier, so its candidate no longer holds a start back.
 * @returns The draft's folder.
 */
async function writeHalfADraft(
  project: WikiPlace,
  writtenAt: Date,
): Promise<string> {
  const { prepareWikiStage }: Publisher = await import(PUBLISHER)
  const { stage, scratch, draft } = await prepareWikiStage({
    projectRoot: project.projectRoot,
    outputDirectory: project.outputDirectory,
  })
  await writeFile(
    join(draft, 'wiki.json'),
    JSON.stringify({
      language: 'en',
      pages: [
        { path: 'index.html', section: 'Start', title: 'One' },
        { path: 'more.html', section: 'Start', title: 'Two' },
      ],
    }),
  )
  await writeFile(join(draft, 'index.html'), '<h2>One</h2><p>Text.</p>')
  await setWrittenAt(stage, new Date(writtenAt.getTime() - 3_600_000))
  await setWrittenAt(scratch, writtenAt)
  return draft
}

const minutesAgo = (minutes: number): Date =>
  new Date(Date.now() - minutes * 60_000)

// Value: protects=a chat that still writes a Wiki keeps its draft when somebody presses Generate in the meantime; fails_when=the confirmation calls its generation stopped, or the request names its draft and so tells the publisher to hand it on; no_claim=the publisher's refusal (publishWikiResume.test.mjs); seam=the stubbed editor, a draft begun by the shipped publisher
test('Generate names a draft that a chat wrote to a minute ago neither in its confirmation nor in its request, and leaves the answer to the publisher', async (context) => {
  // Arrange
  const project = await openProjectWithoutWiki()
  context.after(() => project.close())
  await writeHalfADraft(project, minutesAgo(1))

  // Act
  await project.runCommand(GENERATE_COMMAND)

  // Assert
  const request = project.chatRequests[0]?.query
  assert.deepEqual(
    {
      saysStopped: project.confirmationDetails[0]?.includes(EARLIER_WORK),
      namesDraft: request?.includes('--draft'),
      asksToGoOn: request?.includes(
        'Run the installed publisher with --prepare --resume first',
      ),
    },
    { saysStopped: false, namesDraft: false, asksToGoOn: true },
  )
})

// Value: protects=the pages of a generation that stopped; fails_when=the confirmation says nothing of them, or the request begins anew; no_claim=the copy itself (publishWikiResume.test.mjs); seam=the stubbed editor, a draft begun by the shipped publisher
test('Generate goes on with a draft that has rested for 10 minutes, and says so before it starts', async (context) => {
  // Arrange
  const project = await openProjectWithoutWiki()
  context.after(() => project.close())
  const draft = await writeHalfADraft(project, minutesAgo(11))

  // Act
  await project.runCommand(GENERATE_COMMAND)

  // Assert
  assert.deepEqual(
    {
      saysStopped: project.confirmationDetails[0]?.includes(EARLIER_WORK),
      namesDraft: project.chatRequests[0]?.query.includes(
        `--prepare --resume --draft ${JSON.stringify(draft)}`,
      ),
    },
    { saysStopped: true, namesDraft: true },
  )
})

// Value: protects=Try again right after a failure: nobody writes that draft any more, so there is nothing to wait for; fails_when=the second generation begins anew, or the publisher is asked without the draft and refuses for 10 minutes; seam=a Cursor agent that writes half a draft and fails
test('Generate goes on at once with the draft of a generation that failed in this window', async (context) => {
  // Arrange
  const prompts: string[] = []
  let draft = ''
  const project: Awaited<ReturnType<typeof openProjectWithoutWiki>> =
    await openProjectWithoutWiki({
      cursor: true,
      cursorAgent: async (_root, prompt) => {
        prompts.push(prompt)
        if (prompts.length === 1)
          draft = await writeHalfADraft(project, new Date())
        throw Object.assign(new Error('The agent stopped.'), {
          exitCode: 1,
          exitSignal: null,
        })
      },
    })
  context.after(() => project.close())
  await project.runCommand(GENERATE_COMMAND)

  // Act
  await project.runCommand(GENERATE_COMMAND)

  // Assert
  assert.deepEqual(
    {
      saysStopped: project.confirmationDetails.map((detail) =>
        detail.includes(EARLIER_WORK),
      ),
      namesDraft: prompts.map((prompt) =>
        prompt.includes(`--prepare --resume --draft ${JSON.stringify(draft)}`),
      ),
    },
    { saysStopped: [false, true], namesDraft: [false, true] },
  )
})

// Value: protects=Update pressed again right after an update that failed; fails_when=the request does not name the draft, and the publisher then refuses every update for 10 minutes because another chat may still write it; no_claim=the publisher's refusal (publishWikiResume.test.mjs); seam=a Wiki published by the shipped publisher, a Cursor agent that takes notes for an update and fails
test('Update goes on at once with the draft of an update that failed in this window', async (context) => {
  // Arrange
  const { prepareWikiStage, publishWikiDraft }: Publisher = await import(
    PUBLISHER
  )
  const prompts: string[] = []
  let draft = ''
  const project: Awaited<ReturnType<typeof openProjectWithoutWiki>> =
    await openProjectWithoutWiki({
      cursor: true,
      cursorAgent: async (_root, prompt) => {
        prompts.push(prompt)
        if (prompts.length === 1) {
          const prepared = await prepareWikiStage({
            projectRoot: project.projectRoot,
            outputDirectory: project.outputDirectory,
          })
          draft = prepared.draft
          // Without a word of its own the draft holds nothing to go on with.
          await writeFile(
            join(prepared.scratch, 'notes.md'),
            'The limit in src/a.ts is new.\n',
          )
        }
        throw Object.assign(new Error('The agent stopped.'), {
          exitCode: 1,
          exitSignal: null,
        })
      },
    })
  context.after(() => project.close())
  await mkdir(join(project.projectRoot, 'src'))
  await writeFile(join(project.projectRoot, 'src/a.ts'), 'export const a = 1\n')
  const firstDraft = await writeHalfADraft(project, new Date())
  for (const page of ['index.html', 'more.html'])
    await writeFile(
      join(firstDraft, page),
      '<h2>One</h2><p>It <a href="source:src/a.ts#const a">keeps</a> one.</p>',
    )
  await publishWikiDraft({
    projectRoot: project.projectRoot,
    outputDirectory: project.outputDirectory,
    draftDirectory: firstDraft,
    readAgain: [],
  })
  project.setFreshness({
    status: 'changed',
    changedPaths: ['src/a.ts'],
    addedPaths: [],
  })
  await project.runCommand('codebook.updateDeepWiki')

  // Act
  await project.runCommand('codebook.updateDeepWiki')

  // Assert
  assert.deepEqual(
    prompts.map((prompt) => [
      prompt.includes('--draft'),
      prompt.includes(`--prepare --resume --draft ${JSON.stringify(draft)}`),
    ]),
    [
      [false, false],
      [true, true],
    ],
  )
})
