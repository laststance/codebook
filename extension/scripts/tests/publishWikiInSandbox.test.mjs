import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  prepareWikiStage,
  publishWikiDraft,
  recoverWikiPublication,
} from '../../skills/codebook/publish-wiki.mjs'

import { draftWith, projectWith } from './utils/draftedProject.mjs'

const PUBLISHER = fileURLToPath(
  new URL('../../skills/codebook/publish-wiki.mjs', import.meta.url),
)

const KILLED_PUBLISHER_PROBE = fileURLToPath(
  new URL('./utils/killedPublisherProbe.mjs', import.meta.url),
)
const FILES = {
  'src/queue.ts': 'export function send(letter) {\n  post(letter)\n}\n',
}
const PAGES = {
  'wiki.json': {
    language: 'en',
    pages: [{ path: 'index.html', section: 'Start', title: 'Letters' }],
  },
  'index.html':
    '<h2>Sending</h2><p>A letter <a href="source:src/queue.ts#post(letter)">goes out</a> at once.</p>',
}

/** What the sandbox of a Codex chat keeps from a command on macOS, as far as the publisher asks for it (seen in the shipped extension, Issue 559): when the computer started, which start that was, and `ps`. */
const NO_QUESTIONS_ABOUT_THE_SYSTEM = `(version 1)
(allow default)
(deny sysctl-read (sysctl-name "kern.boottime") (sysctl-name "kern.bootsessionuuid"))
(deny process-exec (literal "/bin/ps"))`

// Value: protects=the Wiki that a chat publishes from its own sandbox, without a question to the learner whether the command may run outside it; fails_when=the publisher ends with "uv_uptime returned EPERM", or with the refused start of ps, instead of publishing without what the system keeps to itself; no_claim=the sandbox of a chat itself, which refuses more, and Linux and Windows, whose sandboxes are others (the system's own sandbox-exec stands in for the chat's)
test(
  'a Wiki is published where a sandbox tells the publisher neither when the computer started nor when its process began',
  { skip: process.platform !== 'darwin' && 'the sandbox is the one of macOS' },
  async (context) => {
    // Arrange
    const project = await projectWith(context, FILES)
    const { draft } = await draftWith(project, PAGES)

    // Act
    const publishing = spawnSync(
      '/usr/bin/sandbox-exec',
      [
        '-p',
        NO_QUESTIONS_ABOUT_THE_SYSTEM,
        process.execPath,
        PUBLISHER,
        '--project',
        project.projectRoot,
        '--output',
        project.outputDirectory,
        '--draft',
        draft,
      ],
      { encoding: 'utf8', timeout: 60_000 },
    )

    // Assert
    assert.deepEqual(
      { status: publishing.status, errors: publishing.stderr },
      { status: 0, errors: '' },
    )
    assert.match(
      await readFile(join(project.outputDirectory, 'index.html'), 'utf8'),
      /goes out/,
    )
  },
)

for (const { state, pidOf, outcome, recovery, journal } of [
  {
    state: 'may still run',
    pidOf: () => process.pid,
    outcome: 'is refused',
    recovery: `The prior Wiki publisher process ${process.pid} may still be running; inspect it before recovery.`,
    journal: 'kept',
  },
  {
    state: 'has ended',
    // A process that ran and ended: its id is free.
    pidOf: () => spawnSync(process.execPath, ['--eval', '']).pid,
    outcome: 'brings the Wiki back',
    recovery: 'published-or-restored',
    journal: 'gone',
  },
]) {
  // Value: protects=a Wiki whose publish was stopped in the sandbox of a chat, which tells the publisher neither the computer's start nor its own (a Codex chat on macOS, Issue 559); fails_when=a journal that names neither is refused as an invalid owner, so the Wiki stays locked for good, or its owner counts as gone while a process has its id; no_claim=a process id that another process took since, which stays refused until that one ends (the recovery's `system` option stands in for a Mac whose queries print the computer's id alone)
  test(`a recovery of a publish that a sandbox told nothing of the computer’s start ${outcome} while its process ${state}`, async (context) => {
    // Arrange: a published Wiki, whose next publish is killed right after it wrote its journal.
    const project = await projectWith(context, FILES)
    const { projectRoot, outputDirectory } = project
    const first = await draftWith(project, PAGES)
    await publishWikiDraft({ ...project, draftDirectory: first.draft })
    const { stage } = await prepareWikiStage(project)
    const probe = spawnSync(
      process.execPath,
      [
        KILLED_PUBLISHER_PROBE,
        JSON.stringify({
          operation: 'publishWiki',
          options: { projectRoot, outputDirectory, stageDirectory: stage },
          killAt: [
            { call: 'writing', folder: stage, name: 'codebook-wiki\\.json$' },
          ],
        }),
      ],
      { encoding: 'utf8', timeout: 20_000 },
    )
    assert.equal(probe.stdout + probe.stderr, '')
    const journalPath = `${outputDirectory}.publish-journal.json`
    const record = JSON.parse(await readFile(journalPath, 'utf8'))
    record.pid = pidOf()
    record.owner = {
      host: record.owner.host,
      space: 'darwin',
      boot: {},
      machine:
        '9ca377b35bb69c403ea5f67ed7d8ab12f908c060b16e8fcf3b5304a1988fb502',
    }
    await writeFile(journalPath, JSON.stringify(record))
    const run = async (program) =>
      program === '/usr/sbin/ioreg'
        ? '    {\n      "IOPlatformUUID" = "A1B2C3D4-E5F6-4A7B-8C9D-0E1F2A3B4C5D"\n    }'
        : undefined

    // Act
    const answer = await recoverWikiPublication({
      projectRoot,
      outputDirectory,
      system: { platform: 'darwin', environment: {}, run },
    }).then(
      ({ status }) => status,
      (error) => error.message,
    )

    // Assert
    assert.deepEqual(
      {
        answer,
        journal: await access(journalPath).then(
          () => 'kept',
          () => 'gone',
        ),
      },
      { answer: recovery, journal },
    )
  })
}
