import { spawnSync } from 'node:child_process'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** What the command line of every gate holds, so that another program with the number of a gate that has ended does not count as one. */
const GATE_COMMAND = 'gate.mjs'

/**
 * Makes this process the one gate of a checkout, or says which process is.
 *
 * Why: two gates in one checkout share `extension/dist`, their logs and the second checkout, which the later one would take away from the earlier.
 * Each gate leaves a file with its process number and only then looks for others: of two that start together at least one sees the other, and none takes the lock of a dead gate away from a living one, as two that share one file can.
 * Called by `gate.mjs` before it reads the checkout.
 * @param folder - The folder of the checkout's locks, an absolute path; only gates write there.
 * @returns `{ release }` when no other gate runs, which gives the lock back; `{ holder }`, the other gate's process number, when one does. A gate that was killed holds nothing.
 * @example
 * const { holder, release } = await holdGateLock('/work/codebook/.git/codebook-gate') // => { release }
 */
export async function holdGateLock(folder) {
  const own = String(process.pid)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, own), '')
  const release = () => rm(join(folder, own), { force: true })
  for (const other of await readdir(folder)) {
    if (other === own) continue
    if (isGate(other)) {
      await release()
      return { holder: other }
    }
    await rm(join(folder, other), { force: true })
  }
  return { release }
}

/** Tells whether a process is a gate that runs. @example isGate('4242') // => false */
function isGate(pid) {
  const { status, stdout } = spawnSync(
    'ps',
    ['-ww', '-o', 'command=', '-p', pid],
    {
      encoding: 'utf8',
    },
  )
  // `ps` exits with 1 when no process has the number; whatever else keeps it from answering must not free the lock.
  return status === 0 ? stdout.includes(GATE_COMMAND) : status !== 1
}
