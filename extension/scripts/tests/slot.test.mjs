import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SLOT = fileURLToPath(new URL('../../../tools/slot.sh', import.meta.url))
const onlyWithBash = { skip: process.platform === 'win32' }

/** Starts a command through slot.sh with places of the test's own. */
const inPlace = (folder, places, command) =>
  new Promise((resolve) => {
    execFile(
      'bash',
      [SLOT, 'bash', '-c', command],
      {
        env: { ...process.env, XDG_STATE_HOME: folder, SLOTS: String(places) },
        timeout: 50_000,
      },
      (error, stdout) => resolve({ code: error?.code ?? 0, stdout }),
    )
  })

// Value: protects=tests from failing by load: with one place two builds never run at once, and a failed command is told; fails_when=both run together, or the exit code is lost; no_claim=how many places a machine bears
test(
  'with one place the second command waits for the first',
  onlyWithBash,
  async (context) => {
    // Arrange
    const folder = await mkdtemp(join(tmpdir(), 'codebook-slot-'))
    context.after(() => rm(folder, { recursive: true, force: true }))
    const log = join(folder, 'log')
    const command = `echo in >> '${log}'; sleep 0.5; echo out >> '${log}'; exit 3`

    // Act
    const ends = await Promise.all([
      inPlace(folder, 1, command),
      inPlace(folder, 1, command),
    ])

    // Assert
    assert.deepEqual(
      ends.map(({ code }) => code),
      [3, 3],
    )
    assert.equal(await readFile(log, 'utf8'), 'in\nout\nin\nout\n')
  },
)

// Value: protects=an agent from waiting forever for a build that was killed; fails_when=the place of a process that has ended stays taken; no_claim=a process id that the system gave to another process since
test(
  'the place of a command that was killed is free again',
  onlyWithBash,
  async (context) => {
    // Arrange
    const folder = await mkdtemp(join(tmpdir(), 'codebook-slot-'))
    context.after(() => rm(folder, { recursive: true, force: true }))
    const place = join(folder, 'codebook/slots/1')
    await mkdir(place, { recursive: true })
    // Above the largest process id of macOS and Linux.
    await writeFile(join(place, 'pid'), '99999999')

    // Act
    const { code, stdout } = await inPlace(folder, 1, 'echo built')

    // Assert
    assert.equal(code, 0)
    assert.equal(stdout, 'built\n')
  },
)
