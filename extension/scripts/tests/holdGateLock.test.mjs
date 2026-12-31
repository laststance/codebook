import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { holdGateLock } from '../utils/holdGateLock.mjs'
import { killProcessIds } from '../utils/killProcessIds.mjs'

import { endProcessesAfter } from './utils/endProcessesAfter.mjs'

// The gate stands on POSIX: it needs `sh` and signals, and the lock asks `ps`.
const isWindows = process.platform === 'win32'

/** Makes the folder of a checkout's locks. @example const folder = await makeFolder(context) */
async function makeFolder(context) {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-gate-lock-'))
  context.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}

// Value: protects=the next gate after one that was killed: a process number that belongs to nobody any more, or to another program by now, holds nothing; fails_when=such a file keeps every later gate out; no_claim=a second gate beside a living one (gateProof.test.mjs)
test(
  'a gate that has ended, and a program that has its number now, hold no lock',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const folder = await makeFolder(context)
    const ended = spawnSync(process.execPath, ['-e', '0']).pid
    const program = spawn(process.execPath, [
      '-e',
      'setInterval(() => {}, 1e3)',
    ])
    endProcessesAfter(context, () => [program.pid], killProcessIds, {
      held: () => [program.pid],
    })
    await writeFile(join(folder, String(ended)), '')
    await writeFile(join(folder, String(program.pid)), '')

    // Act
    const lock = await holdGateLock(folder)
    const whileHeld = await readdir(folder)
    await lock.release()

    // Assert
    assert.equal(lock.holder, undefined)
    assert.deepEqual(whileHeld, [String(process.pid)])
    assert.deepEqual(await readdir(folder), [])
  },
)
