import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SLOT = fileURLToPath(new URL('../../../tools/slot.sh', import.meta.url))
const onlyWithBash = { skip: process.platform === 'win32' }

/** Starts a command through slot.sh with places of the test's own. */
const inPlace = (folder, places, command, more = {}) =>
  new Promise((resolve) => {
    execFile(
      'bash',
      [SLOT, 'bash', '-c', command],
      {
        env: {
          ...process.env,
          XDG_STATE_HOME: folder,
          SLOTS: String(places),
          // Not the one with which these tests themselves were put first.
          SLOT_FIRST: '',
          ...more,
        },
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

/** Waits until something is so, and fails with its name when that does not come. */
const until = async (isSo, what) => {
  for (let tries = 0; tries < 400; tries++) {
    if (await isSo()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`never ${what}`)
}

/** Waits until as many callers wait for a place as the test needs. */
const untilWaiting = (folder, count) =>
  until(async () => {
    const names = await readdir(join(folder, 'codebook/slots')).catch(() => [])
    return names.filter((name) => name.startsWith('ticket-')).length === count
  }, `${count} callers in the queue`)

// Value: protects=an agent that waited longest from being passed over by each later one, and the work that others wait for from standing behind them; fails_when=a later caller gets the place first, or an urgent one stands at the end; no_claim=that a short command goes before a long one
test(
  'a place goes to the urgent caller, then to the one that came first',
  onlyWithBash,
  async (context) => {
    // Arrange: one holds the place until the others stand in line.
    const folder = await mkdtemp(join(tmpdir(), 'codebook-slot-'))
    context.after(() => rm(folder, { recursive: true, force: true }))
    const log = join(folder, 'log')
    const go = join(folder, 'go')
    const holder = inPlace(
      folder,
      1,
      `touch '${go}.held'; until [ -e '${go}' ]; do sleep 0.05; done`,
    )
    await until(
      async () => (await readdir(folder)).includes('go.held'),
      'the first caller in its place',
    )

    // Act
    const waiting = []
    for (const [index, name] of ['first', 'second', 'urgent'].entries()) {
      const more = name === 'urgent' ? { SLOT_FIRST: '1' } : {}
      waiting.push(inPlace(folder, 1, `echo ${name} >> '${log}'`, more))
      await untilWaiting(folder, index + 1)
    }
    await writeFile(go, '')
    await Promise.all([holder, ...waiting])

    // Assert
    assert.equal(await readFile(log, 'utf8'), 'urgent\nfirst\nsecond\n')
  },
)

// Value: protects=everyone behind a caller that was killed while it waited; fails_when=its ticket holds the line for good; no_claim=nothing beyond protects
test(
  'a caller that ended while it waited holds nobody up',
  onlyWithBash,
  async (context) => {
    // Arrange: a ticket older than any, which no process holds.
    const folder = await mkdtemp(join(tmpdir(), 'codebook-slot-'))
    context.after(() => rm(folder, { recursive: true, force: true }))
    await inPlace(folder, 1, 'true')
    const slots = join(folder, 'codebook/slots')
    await writeFile(join(slots, 'ticket-0000000001.000000-1-1'), '')

    // Act
    const { stdout } = await inPlace(folder, 1, 'echo built')

    // Assert
    assert.equal(stdout, 'built\n')
    assert.deepEqual(await readdir(slots), ['place-1'])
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
