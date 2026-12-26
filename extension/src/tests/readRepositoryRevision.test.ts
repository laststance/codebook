import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { gitEnvironmentWithoutInherited } from '../utils/gitEnvironmentWithoutInherited'
import { readRepositoryRevision } from '../utils/readRepositoryRevision'

import { removeTestFolder } from './utils/removeTestFolder'

/** Why the tests with a stand-in Git do not run on Windows: the stand-in is a shell script, and Windows starts no file by its `#!` line. */
const NEEDS_SHELL_SCRIPT = {
  skip:
    process.platform === 'win32'
      ? 'The stand-in Git is a shell script, which Windows does not start.'
      : false,
}

/** Writes a stand-in `git` script that logs its arguments and the lock setting, then runs `body`. */
async function fakeGit(directory: string, body: string): Promise<string> {
  const path = join(directory, 'fake-git.sh')
  await writeFile(
    path,
    `#!/bin/sh\necho "$GIT_OPTIONAL_LOCKS $*" >> "${directory}/calls.log"\n${body}\n`,
  )
  await chmod(path, 0o755)
  return path
}

/**
 * The bound that the tests of what Git is asked give the read, so that their verdict never depends on how fast a loaded machine starts Git.
 * Why: under the gate's coverage run, Git (the stand-in script too) took longer than the production 500 ms bound to start, so the read gave up before Git wrote its call and the test read no call (102 of 300 stressed runs at 48 processes); the bound itself is the first test's subject, with its own 150 ms.
 * Read by the optional-locks and fsmonitor tests below.
 */
const LOAD_PROOF_READ_BOUND_MS = 10_000

// protects=a slow Git costs a server history its revision (read as unknown and dirty), never the history's start; fails_when=the read waits for Git past its own bound; no_claim=the 2 s start bound
test(
  'a revision read that Git answers too slowly returns an unknown dirty revision within its bound',
  NEEDS_SHELL_SCRIPT,
  async () => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'codebook-revision-'))
    try {
      const command = await fakeGit(directory, 'sleep 5')
      const startedAt = Date.now()

      // Act
      const revision = await readRepositoryRevision(directory, {
        boundMs: 150,
        command,
      })

      // Assert
      assert.deepEqual(revision, { revision: 'unknown', dirty: true })
      // gstack-timing-ok: the bound is the contract (the fake Git sleeps 5 s; the read must give up at its own 150 ms bound, not wait for Git)
      assert.ok(Date.now() - startedAt < 3_000)
    } finally {
      await removeTestFolder(directory)
    }
  },
)

// protects=the revision read never takes Git's optional index lock, so a concurrent commit is not broken by the status; fails_when=status runs without --no-optional-locks or GIT_OPTIONAL_LOCKS=0; no_claim=a real Git, or the read's production bound (the first test's subject)
test(
  'the revision read runs Git without optional locks',
  NEEDS_SHELL_SCRIPT,
  async () => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'codebook-revision-'))
    try {
      const command = await fakeGit(directory, 'echo abc123')

      // Act
      const revision = await readRepositoryRevision(directory, {
        boundMs: LOAD_PROOF_READ_BOUND_MS,
        command,
      })
      const calls = (await readFile(join(directory, 'calls.log'), 'utf8'))
        .trim()
        .split('\n')
        .sort()

      // Assert
      assert.deepEqual(revision, { revision: 'abc123', dirty: true })
      assert.deepEqual(calls, [
        '0 -c core.fsmonitor=false -c core.longpaths=true --no-optional-locks rev-parse HEAD',
        '0 -c core.fsmonitor=false -c core.longpaths=true --no-optional-locks status --porcelain --untracked-files=no',
      ])
    } finally {
      await removeTestFolder(directory)
    }
  },
)

// protects=a repository's own core.fsmonitor hook never runs when the header's revision is read; fails_when=the status runs without core.fsmonitor=false; no_claim=other Git subcommands elsewhere in the product, or the read's production bound (the first test's subject)
test('the revision read does not start the repository fsmonitor hook and still returns the commit', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-revision-'))
  try {
    // The setup Git sees no inherited GIT_* variable, so a test run inside a Git hook (GIT_DIR, GIT_INDEX_FILE) still builds this temporary repository and never touches the caller's.
    const run = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: directory,
        encoding: 'utf8',
        env: gitEnvironmentWithoutInherited(),
      }).trim()
    run('init', '-q')
    await writeFile(join(directory, 'tracked.txt'), 'one\n')
    run('add', 'tracked.txt')
    run(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      // The developer's global config (signing, a hooks directory) must not fail this setup commit; a hooks path that does not exist runs no hook on any OS.
      '-c',
      'commit.gpgsign=false',
      '-c',
      `core.hooksPath=${join(directory, 'no-hooks')}`,
      'commit',
      '-q',
      '-m',
      'first',
    )
    const commit = run('rev-parse', 'HEAD')
    const marker = join(directory, 'fsmonitor-ran.marker')
    const hook = join(directory, 'hook.sh')
    await writeFile(hook, `#!/bin/sh\necho ran > "${marker}"\n`)
    await chmod(hook, 0o755)
    run('config', 'core.fsmonitor', hook)

    // Act
    const revision = await readRepositoryRevision(directory, {
      boundMs: LOAD_PROOF_READ_BOUND_MS,
    })

    // Assert
    assert.deepEqual(revision, { revision: commit, dirty: false })
    await assert.rejects(access(marker))
  } finally {
    await removeTestFolder(directory)
  }
})

// protects=a study of a changed checkout never claims a clean revision because a file lies deep; fails_when=Git for Windows runs without core.longpaths, passes over a file whose path is longer than 260 characters and answers "clean" (seen with Git 2.56.1); no_claim=an opened folder that is itself longer, in which Windows starts no program
test('a change in a file whose path is longer than 260 characters makes the revision dirty', async () => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-revision-'))
  try {
    const folder = join(
      directory,
      ...['one', 'two', 'three', 'four', 'five'].map((name) =>
        name.padEnd(60, '-'),
      ),
    )
    const file = join(folder, 'price.mjs')
    const run = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'core.longpaths=true',
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          '-c',
          'commit.gpgsign=false',
          '-c',
          `core.hooksPath=${join(directory, 'no-hooks')}`,
          ...args,
        ],
        {
          cwd: directory,
          encoding: 'utf8',
          env: gitEnvironmentWithoutInherited(),
        },
      ).trim()
    await mkdir(folder, { recursive: true })
    await writeFile(file, 'export const tax = 1.1\n')
    run('init', '-q')
    run('add', '--all')
    run('commit', '-q', '-m', 'first')
    const commit = run('rev-parse', 'HEAD')
    await writeFile(file, 'export const tax = 1.2\n')

    // Act
    const revision = await readRepositoryRevision(directory, {
      boundMs: LOAD_PROOF_READ_BOUND_MS,
    })

    // Assert
    assert.ok(file.length > 260)
    assert.deepEqual(revision, { revision: commit, dirty: true })
  } finally {
    await removeTestFolder(directory)
  }
})
