import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { draftWith, projectWith } from './utils/draftedProject.mjs'

const PUBLISHER = fileURLToPath(
  new URL('../../skills/codebook/publish-wiki.mjs', import.meta.url),
)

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
    const project = await projectWith(context, {
      'src/queue.ts': 'export function send(letter) {\n  post(letter)\n}\n',
    })
    const { draft } = await draftWith(project, {
      'wiki.json': {
        language: 'en',
        pages: [{ path: 'index.html', section: 'Start', title: 'Letters' }],
      },
      'index.html':
        '<h2>Sending</h2><p>A letter <a href="source:src/queue.ts#post(letter)">goes out</a> at once.</p>',
    })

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
