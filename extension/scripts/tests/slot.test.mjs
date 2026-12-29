import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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
      (error, stdout) =>
        resolve({ code: error ? (error.code ?? 1) : 0, stdout }),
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

// Value: protects=the machine while a killed wrapper's build still runs, and an agent from waiting forever after it; fails_when=the place is free although the build goes on, or stays taken although it ended; no_claim=a build that starts a process of its own session
test(
  'a place is taken as long as something of its command runs',
  onlyWithBash,
  async (context) => {
    // Arrange
    const folder = await mkdtemp(join(tmpdir(), 'codebook-slot-'))
    context.after(() => rm(folder, { recursive: true, force: true }))
    const log = join(folder, 'log')

    // Act
    await inPlace(
      folder,
      1,
      `(sleep 1; echo child >> '${log}') >/dev/null 2>&1 & kill -9 $$`,
    )
    await inPlace(folder, 1, `echo next >> '${log}'`)

    // Assert
    assert.equal(await readFile(log, 'utf8'), 'child\nnext\n')
  },
)

// Value: protects=an agent from a wait without end; fails_when=a number of places that cannot be is taken; no_claim=a number the machine cannot bear
test('no place at all is refused at once', onlyWithBash, async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-slot-'))
  context.after(() => rm(folder, { recursive: true, force: true }))

  // Act
  const { code } = await inPlace(folder, 0, 'echo built')

  // Assert
  assert.equal(code, 2)
})
