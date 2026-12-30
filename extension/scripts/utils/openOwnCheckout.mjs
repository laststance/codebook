import { spawnSync } from 'node:child_process'
import { rm } from 'node:fs/promises'

import {
  endChildrenOnSignal,
  isEndingForSignal,
} from './endChildrenOnSignal.mjs'

/** How often the removal tries again when a file appears in a folder it is emptying, and how long it waits before that (ms): a process that was ended a moment ago can still be writing. */
const REMOVAL_RETRIES = 5
const REMOVAL_RETRY_DELAY_MS = 200

/**
 * Takes a checkout away: its folder first, then its entry in Git's list of worktrees.
 *
 * Why in this order: Git takes the entry of a missing folder out as well, so the same two steps clear a whole checkout, one that `git worktree add` left half made (its entry is locked, hence `--force` twice), a folder without an entry, and nothing at all.
 * Called by {@link openOwnCheckout} before it makes the checkout and when it is closed.
 * @param repository - A checkout of the repository the worktree belongs to.
 * @param checkout - The absolute path the checkout was made with.
 * @example await removeCheckout('/work/codebook', '/work/codebook/artifacts/gate/9f2c1a7b/package-checkout')
 */
async function removeCheckout(repository, checkout) {
  await rm(checkout, {
    recursive: true,
    force: true,
    maxRetries: REMOVAL_RETRIES,
    retryDelay: REMOVAL_RETRY_DELAY_MS,
  })
  // Git refuses a path it does not list, which is the state wanted here.
  spawnSync('git', ['worktree', 'remove', '--force', '--force', checkout], {
    cwd: repository,
    stdio: 'ignore',
  })
}

/**
 * Makes a second checkout of one commit, for steps that would disturb the first one, and takes it away when it is closed or when a signal ends this process.
 *
 * Why: one of the script tests empties `extension/dist` and builds it anew, while the suite of the gated checkout reads it.
 * Called by `gate.mjs` for a check marked `ownCheckout`, which closes it at every end of its own.
 * @param input.repository - The checkout the commit is in; its files are not written to.
 * @param input.checkout - Where the second checkout goes, an absolute path. One that a killed run left there is taken away first.
 * @param input.head - The commit to check out.
 * @param input.runStep - Runs one step, `{ file, args, cwd }`, to its end and answers its exit code; it ends the step's process tree itself at a signal (`runCommand` of `gate.mjs`). What {@link openOwnCheckout}'s `run` gets besides the step is handed on to it.
 * @returns `{ code, run, close }`: the exit code of `git worktree add`; `run`, which runs one step after the other and answers 1 without starting it when a signal is ending this process; and `close`, which takes the checkout away once the running step has ended.
 * @example
 * const own = await openOwnCheckout({ repository, checkout: join(out, 'package-checkout'), head, runStep })
 * try { await own.run({ file: 'pnpm', args: ['install'], cwd }) } finally { await own.close() }
 */
export async function openOwnCheckout({ repository, checkout, head, runStep }) {
  let lastStep = removeCheckout(repository, checkout)
  let closing
  const close = () => {
    closing ??= Promise.allSettled([lastStep])
      .then(() => removeCheckout(repository, checkout))
      .finally(() => release())
    return closing
  }
  // At a signal the running step's own end kills its process tree; this end waits for that and takes the checkout away, and the exit waits for this one.
  const release = endChildrenOnSignal(close)
  const run = (step, ...rest) => {
    lastStep = isEndingForSignal() ? Promise.resolve(1) : runStep(step, ...rest)
    return lastStep
  }
  try {
    await lastStep
    const code = await run({
      file: 'git',
      args: ['worktree', 'add', '--detach', checkout, head],
      cwd: repository,
    })
    return { code, run, close }
  } catch (error) {
    // Nobody holds the checkout yet, so nobody else can close it.
    await close()
    throw error
  }
}
