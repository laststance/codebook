import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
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

// Value: protects=the next gate after one that was killed: a process number that belongs to nobody any more, or to another program by now, holds nothing; fails_when=such a file keeps every later gate out; no_claim=a second gate beside a living one (the test below and gateProof.test.mjs)
test(
  'a gate that has ended, and a program that has its number now, hold no lock',
  { skip: isWindows },
  async (context) => {
    // Arrange: this process's parent, the test runner, has the number of a gate that started long ago.
    const folder = await makeFolder(context)
    const ended = spawnSync(process.execPath, ['-e', '0']).pid
    for (const pid of [ended, process.ppid])
      await writeFile(join(folder, `${pid} Wed Jan  1 00:00:00 2025`), '')

    // Act
    const lock = await holdGateLock(folder)
    const whileHeld = await readdir(folder)
    await lock.release()

    // Assert
    assert.equal(lock.holder, undefined)
    assert.equal(whileHeld.length, 1)
    assert.match(whileHeld[0], new RegExp(`^${process.pid} \\w`))
    assert.deepEqual(await readdir(folder), [])
  },
)

// Value: protects=a living gate whatever its command is called, as one started through a link of another name; fails_when=the lock looks for a name in the command, takes the holder for another program and frees its lock; no_claim=the gate's own words to the second one (gateProof.test.mjs)
test(
  'a living process holds its lock under any name, also for a gate in another language and time zone',
  { skip: isWindows },
  async (context) => {
    // Arrange
    const folder = await makeFolder(context)
    const script = new URL('../utils/holdGateLock.mjs', import.meta.url).href
    const holder = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { holdGateLock } from ${JSON.stringify(script)}
await holdGateLock(${JSON.stringify(folder)})
console.log('held')
setInterval(() => {}, 1_000)`,
      ],
      {
        env: { ...process.env, LC_ALL: 'ja_JP.UTF-8', TZ: 'Asia/Tokyo' },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    )
    endProcessesAfter(context, () => [holder.pid], killProcessIds, {
      held: () => [holder.pid],
    })
    await once(holder.stdout, 'data')
    const held = await readdir(folder)

    // Act
    const lock = await holdGateLock(folder)

    // Assert
    assert.deepEqual(lock, { holder: String(holder.pid) })
    assert.deepEqual(await readdir(folder), held)
  },
)
