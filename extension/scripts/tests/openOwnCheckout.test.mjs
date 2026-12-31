import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { openOwnCheckout } from '../utils/openOwnCheckout.mjs'
import { packageGitOptions } from '../utils/packageGitOptions.mjs'

/**
 * Makes a repository with one commit, and says where its second checkout goes.
 * @param context - The test context; the folder is removed after the test.
 * @returns `{ input, checkout, git, listed }`: what `openOwnCheckout` gets, the second checkout's path, a function that runs Git, and one that answers the checkouts Git lists besides the first.
 * @example const { input, listed } = await makeRepository(context)
 */
async function makeRepository(context) {
  const repository = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-own-checkout-')),
  )
  context.after(() => rm(repository, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync('git', args, {
      ...packageGitOptions(repository),
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  await writeFile(join(repository, 'note.txt'), 'committed\n')
  git('init', '--quiet')
  git('add', 'note.txt')
  git(
    '-c',
    'user.name=Gate Test',
    '-c',
    'user.email=gate@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--quiet',
    '--no-verify',
    '-m',
    'note',
  )
  const checkout = join(repository, 'artifacts/package-checkout')
  return {
    checkout,
    git,
    input: {
      repository,
      checkout,
      head: git('rev-parse', 'HEAD'),
      runStep: async ({ file, args, cwd }) =>
        spawnSync(file, args, { cwd, stdio: 'ignore' }).status,
    },
    listed: () =>
      git('worktree', 'list', '--porcelain')
        .split('\n')
        .filter((line) => line.startsWith('worktree '))
        .slice(1),
  }
}

for (const [situation, leave] of [
  [
    'a whole one',
    async ({ git, checkout }) => {
      git('worktree', 'add', '--detach', checkout, 'HEAD')
      await writeFile(join(checkout, 'note.txt'), 'changed\n')
    },
  ],
  [
    'one that Git was still making, whose entry is locked',
    async ({ git, checkout, input }) => {
      git('worktree', 'add', '--detach', checkout, 'HEAD')
      await writeFile(
        join(input.repository, '.git/worktrees/package-checkout/locked'),
        'initializing',
      )
      await rm(join(checkout, 'note.txt'))
      await rm(join(checkout, '.git'))
    },
  ],
  [
    'a folder that Git does not know',
    async ({ checkout }) => {
      await mkdir(checkout, { recursive: true })
      await writeFile(join(checkout, 'note.txt'), 'foreign\n')
    },
  ],
])
  // Value: protects=the next gate on a commit whose gate was killed: what stands at the place of its checkout is taken away and the commit is checked out anew; fails_when=`git worktree add` meets the old folder or its entry and fails, or old files are tried; no_claim=a checkout left at another place
  test(`a checkout left by a killed run is replaced: ${situation}`, async (context) => {
    // Arrange
    const repository = await makeRepository(context)
    await leave(repository)

    // Act
    const own = await openOwnCheckout(repository.input)
    const note = await readFile(join(repository.checkout, 'note.txt'), 'utf8')
    const listedWhileOpen = repository.listed()
    await own.close()

    // Assert
    assert.equal(own.code, 0)
    assert.equal(note, 'committed\n')
    assert.deepEqual(listedWhileOpen, [`worktree ${repository.checkout}`])
    assert.equal(existsSync(repository.checkout), false)
    assert.deepEqual(repository.listed(), [])
  })

// Value: protects=a step that still runs when the checkout is closed: its folder stays until it has ended; fails_when=the folder goes under a running step; no_claim=the end of the step's processes at a signal (gateRun.test.mjs)
test('a checkout that is closed while a step runs goes only after the step has ended', async (context) => {
  // Arrange
  const { input, checkout } = await makeRepository(context)
  const step = Promise.withResolvers()
  const own = await openOwnCheckout({
    ...input,
    runStep: (command) =>
      command.file === 'git' ? input.runStep(command) : step.promise,
  })
  const running = own.run({ file: 'build', args: [], cwd: checkout })

  // Act
  const closed = own.close()
  // A removal that does not wait is over within this time; one that waits cannot end before the step, however long it takes.
  const first = await Promise.race([
    closed.then(() => 'the checkout is gone'),
    delay(300, 'the step still runs'),
  ])
  const stoodWhileTheStepRan = existsSync(checkout)
  step.resolve(0)
  await running
  await closed

  // Assert
  assert.equal(first, 'the step still runs')
  assert.equal(stoodWhileTheStepRan, true)
  assert.equal(existsSync(checkout), false)
})

// Value: protects=a commit that cannot be checked out fails its check with Git's code; fails_when=the steps would run in a missing folder as if it were there, or an entry stays in Git's list; no_claim=Git's words (they are in the check's log)
test('a commit that Git does not have answers Git’s exit code and leaves nothing', async (context) => {
  // Arrange
  const { input, checkout, listed } = await makeRepository(context)

  // Act
  const own = await openOwnCheckout({ ...input, head: '0'.repeat(40) })
  await own.close()

  // Assert
  assert.equal(own.code, 128)
  assert.equal(existsSync(checkout), false)
  assert.deepEqual(listed(), [])
})
