import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ANSWER_THREADS = fileURLToPath(
  new URL('../../../tools/answer-threads.mjs', import.meta.url),
)
// The stand-in for `gh` is a file that starts by its first line.
const onlyWithScripts = { skip: process.platform === 'win32' }

/** Knows two open threads and a resolved one, and writes down each change it is asked for. */
const GITHUB = `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const { join } = require('node:path')
const text = process.argv.slice(2)
if (text.some((part) => part.startsWith('query=mutation'))) {
  appendFileSync(join(__dirname, 'changes'), text.filter((part) => /^(threadId|body)=/.test(part)).join(' ') + '\\n')
  console.log('{"data":{}}')
} else {
  const thread = (id, databaseId, isResolved) => ({ id, isResolved, comments: { nodes: [{ databaseId, path: 'door.ts', body: '**The door stays open**' }] } })
  console.log(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [thread('A', 11, false), thread('B', 12, true), thread('C', 13, false)],
  } } } } }))
}
`

/** Runs the script on pull request 7 with these answers. */
async function answer(context, answers) {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-answer-'))
  context.after(() => rm(folder, { recursive: true, force: true }))
  await writeFile(join(folder, 'gh'), GITHUB)
  await chmod(join(folder, 'gh'), 0o755)
  await writeFile(join(folder, 'changes'), '')
  await writeFile(join(folder, 'answers.json'), JSON.stringify(answers))
  const code = await new Promise((resolve) => {
    execFile(
      process.execPath,
      [ANSWER_THREADS, '7', join(folder, 'answers.json')],
      {
        env: {
          ...process.env,
          PATH: [folder, dirname(process.execPath), process.env.PATH].join(
            delimiter,
          ),
        },
        timeout: 50_000,
      },
      (error) => resolve(error ? (error.code ?? 1) : 0),
    )
  })
  return { code, changes: await readFile(join(folder, 'changes'), 'utf8') }
}

// Value: protects=the reviewers' threads: each answer goes into its own thread, and a thread that is closed gets none; fails_when=an answer lands in another thread or a resolved one; no_claim=GitHub's own rules
test(
  'every open thread gets its own answer and is resolved',
  onlyWithScripts,
  async (context) => {
    // Act
    const { code, changes } = await answer(context, {
      11: 'Closed now',
      13: 'Left open on purpose',
    })

    // Assert
    assert.equal(code, 0)
    assert.equal(
      changes,
      'threadId=A body=Closed now\nthreadId=A\nthreadId=C body=Left open on purpose\nthreadId=C\n',
    )
  },
)

// Value: protects=a finding from being lost: a forgotten one stops the whole answer; fails_when=the other threads are answered and the forgotten one is not told; no_claim=whether an answer is right
test(
  'an open thread without an answer keeps every answer back',
  onlyWithScripts,
  async (context) => {
    // Act
    const { code, changes } = await answer(context, { 11: 'Closed now' })

    // Assert
    assert.equal(code, 1)
    assert.equal(changes, '')
  },
)
