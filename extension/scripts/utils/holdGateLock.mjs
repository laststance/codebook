import { spawnSync } from 'node:child_process'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Makes this process the one gate of a checkout, or says which process is.
 *
 * Why: two gates in one checkout share `extension/dist`, their logs and the second checkout, which the later one would take away from the earlier.
 * Each gate leaves a file named after itself ({@link nameOf}) and only then looks for others: of two that start together at least one sees the other, and none takes the lock of a dead gate away from a living one, as two that share one file can.
 * Called by `gate.mjs` before it reads the checkout.
 * @param folder - The folder of the checkout's locks, an absolute path; only gates write there.
 * @returns `{ release }` when no other gate runs, which gives the lock back; `{ holder }`, the other gate's process number, when one does. A gate that was killed holds nothing.
 * @throws When `ps` cannot answer: nobody knows then whether another gate runs.
 * @example
 * const { holder, release } = await holdGateLock('/work/codebook/.git/codebook-gate') // => { release }
 */
export async function holdGateLock(folder) {
  const own = nameOf(process.pid)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, own), '')
  const release = () => rm(join(folder, own), { force: true })
  for (const other of await readdir(folder)) {
    if (other === own) continue
    const [holder] = other.split(' ')
    if (nameOf(holder) === other) {
      await release()
      return { holder }
    }
    await rm(join(folder, other), { force: true })
  }
  return { release }
}

/** Names a process by its number and its start, which no later process with the same number shares; the number alone when no process has it. @example nameOf(4242) // => '4242 Thu Dec 31 03:12:57 2026' */
function nameOf(pid) {
  const { status, stdout, error } = spawnSync(
    'ps',
    ['-o', 'lstart=', '-p', String(pid)],
    // The start is a text: two gates have to read it in one language and one time zone.
    { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } },
  )
  // `ps` exits with 1 when no process has the number.
  if (status !== 0 && status !== 1)
    throw new Error(
      `ps cannot say when process ${pid} started (${error?.message ?? status}).`,
    )
  return `${pid} ${stdout.trim()}`
}
