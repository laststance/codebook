import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, lstatSync, readdirSync, symlinkSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { isProcessGone } from '../utils/isProcessGone'
import { readProcessStart } from '../utils/readProcessStart'
import { removeLeftPhpRuns } from '../utils/removeLeftPhpRuns'

import { endProcessesAfter } from './utils/endProcessesAfter'
import { folderWith } from './utils/folderWith'

/** Starts a process that leads its own group, as a test does, and waits until it runs. */
async function startLeader(
  context: TestContext,
  code = '',
): Promise<ChildProcess & { pid: number }> {
  const child = spawn(
    process.execPath,
    [
      '-e',
      `(async () => { ${code}; process.stdout.write("ready"); setInterval(() => {}, 1000) })()`,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], detached: true },
  )
  endProcessesAfter(context, () => [child.pid!], {
    group: true,
    held: () => [child.pid!],
  })
  await once(child.stdout, 'data')
  return child as ChildProcess & { pid: number }
}

/** A process that has ended, with the start it had. */
async function endedProcess(context: TestContext) {
  const child = await startLeader(context)
  const startedAt = await readProcessStart(child.pid)
  child.kill('SIGKILL')
  await once(child, 'exit')
  return { processId: child.pid, startedAt }
}

/** A temporary folder with one run's folder in it, whose `owner.json` says what is given. */
async function leftFolder(context: TestContext, owner: unknown) {
  const parent = await folderWith({})
  context.after(() => parent.dispose())
  const folder = parent.at('codebook-php-1-abc')
  await mkdir(folder)
  await writeFile(
    join(folder, 'owner.json'),
    typeof owner === 'string' ? owner : JSON.stringify(owner),
  )
  const log: string[] = []
  const signals: Array<[number, string]> = []
  return {
    parent: parent.folder,
    folder,
    log,
    signals,
    inputs: {
      parent: parent.folder,
      log: (line: string) => log.push(line),
      signalGroup: (group: number, signal: NodeJS.Signals): void => {
        signals.push([group, signal])
        process.kill(-group, signal)
      },
    },
  }
}

const here = async (processId: number) => ({
  processId,
  startedAt: await readProcessStart(processId),
})

// Value: protects=the run of another open window goes on; fails_when=its folder is removed or its test signalled; no_claim=none
test('a run whose editor window still lives is left alone', async (context) => {
  // Arrange
  const child = await startLeader(context)
  const left = await leftFolder(context, {
    host: await here(process.pid),
    test: await here(child.pid),
  })

  // Act
  await removeLeftPhpRuns(left.inputs)

  // Assert
  assert.equal(existsSync(left.folder), true)
  assert.deepEqual(left.signals, [])
  assert.equal(isProcessGone(child.pid), false)
})

// Value: protects=a test that a killed editor left behind ends before the next one starts, with what it started and also when it ignores the first signal, and its folder goes; fails_when=it still runs beside the next test and writes into the same database; no_claim=a process that left its group
test('a test that a killed editor left running is ended with its group, and its folder goes', async (context) => {
  // Arrange
  const stubborn = await startLeader(context, "process.on('SIGTERM', () => {})")
  const gone = once(stubborn, 'exit')
  const left = await leftFolder(context, {
    host: await endedProcess(context),
    test: await here(stubborn.pid),
  })

  // Act
  await removeLeftPhpRuns({ ...left.inputs, graceMs: 100 })
  await gone

  // Assert
  assert.deepEqual(left.signals, [
    [stubborn.pid, 'SIGTERM'],
    [stubborn.pid, 'SIGKILL'],
  ])
  assert.equal(existsSync(left.folder), false)
  assert.deepEqual(left.log, [
    `Ended a PHP test that an editor window left running when it was closed by force (process ${stubborn.pid}).`,
  ])
})

// Value: protects=what the test started ends with it, although the test itself has gone at the first signal; fails_when=a program that ignores SIGTERM writes on into the project while the next test runs; no_claim=a process that left its group
test('a program that outlives the first signal is ended also when the test itself is gone', async (context) => {
  // Arrange
  const leader = await startLeader(
    context,
    `const { spawn } = require('node:child_process');
    const own = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.send('up'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    await new Promise((up) => own.once('message', up))`,
  )
  const left = await leftFolder(context, {
    host: await endedProcess(context),
    test: await here(leader.pid),
  })

  // Act
  await removeLeftPhpRuns({ ...left.inputs, graceMs: 200 })

  // Assert
  assert.equal(isProcessGone(leader.pid), true)
  assert.deepEqual(left.signals, [
    [leader.pid, 'SIGTERM'],
    [leader.pid, 'SIGKILL'],
  ])
  assert.equal(existsSync(left.folder), false)
})

// Value: protects=a program of the learner that gets the number of the left test while Codebook waits for its end is not killed; fails_when=the second signal goes out on the first answer, or the folder that names the test goes although nobody knows whether it ended; no_claim=how soon a system gives a number again
test('a left test whose number nobody can vouch for after the first signal gets no second one', async (context) => {
  // Arrange
  const after = async (later: (startedAt: string) => string | undefined) => {
    const child = await startLeader(context, "process.on('SIGTERM', () => {})")
    const test = await here(child.pid)
    const left = await leftFolder(context, {
      host: await endedProcess(context),
      test,
    })
    // Act
    await removeLeftPhpRuns({
      ...left.inputs,
      graceMs: 100,
      readStart: async (processId) =>
        processId === child.pid && left.signals.length > 0
          ? later(test.startedAt!)
          : readProcessStart(processId),
    })
    return { ...left, pid: child.pid }
  }
  const runs = [
    await after((startedAt) => `${startedAt} later`),
    await after(() => undefined),
  ]

  // Assert
  for (const { signals, folder, log, pid } of runs) {
    assert.deepEqual(signals, [[pid, 'SIGTERM']])
    assert.equal(isProcessGone(pid), false)
    assert.equal(existsSync(folder), true)
    assert.deepEqual(log, [
      `Asked a PHP test that an editor window left running to end (process ${pid}). Codebook cannot tell any more whether that process is the test, so it did not kill it. The next PHP test run looks again.`,
    ])
  }
})

// Value: protects=a program of the learner that got the id of an ended test is never signalled; fails_when=the id alone decides; no_claim=none
test('a process that has the id of a left test and another start is not signalled', async (context) => {
  // Arrange
  const learners = await startLeader(context)
  const { startedAt } = await endedProcess(context)
  assert.ok(startedAt)
  const earlier = startedAt.replace(/^([^:]+:).*$/s, '$1an earlier time')
  const left = await leftFolder(context, {
    host: await endedProcess(context),
    test: { processId: learners.pid, startedAt: earlier },
  })

  // Act
  await removeLeftPhpRuns(left.inputs)

  // Assert
  assert.deepEqual(left.signals, [])
  assert.equal(isProcessGone(learners.pid), false)
  assert.equal(existsSync(left.folder), false)
  assert.deepEqual(left.log, [])
})

// Value: protects=programs that outlived a left test are named and not ended, since nobody can tell whose they are; fails_when=they are killed by the group's id alone, or nobody hears of them; no_claim=none
test('programs left in the group of an ended test are named and stay', async (context) => {
  // Arrange
  const leader = await startLeader(
    context,
    "const { spawn } = require('node:child_process'); const own = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.error(own.pid)",
  )
  const test = await here(leader.pid)
  leader.kill('SIGKILL')
  await once(leader, 'exit')
  const left = await leftFolder(context, {
    host: await endedProcess(context),
    test,
  })

  // Act
  await removeLeftPhpRuns(left.inputs)

  // Assert
  assert.deepEqual(left.signals, [])
  assert.equal(existsSync(left.folder), true)
  assert.deepEqual(left.log, [
    `A PHP test of a closed editor window has ended, but programs of its process group ${leader.pid} still run. Codebook cannot tell whose they are, so it ended none of them. List them with "pgrep -l -g ${leader.pid}".`,
  ])
})

// Value: protects=what cannot be judged stays, and one such folder does not keep the next one from being cleared; fails_when=a folder is removed or a process ended on a guess; no_claim=none
test('a folder that does not say for certain whose it is stays as it is', async (context) => {
  // Arrange
  const child = await startLeader(context)
  const host = await endedProcess(context)
  const unjudged = await Promise.all(
    [
      '{"host":',
      { host: { processId: host.processId } },
      { host, test: { processId: child.pid } },
      // Read in a container that shares the temporary folder: its ids name other processes here.
      { host: { ...host, startedAt: 'linux@4026532999:100' } },
    ].map((owner) => leftFolder(context, owner)),
  )
  const unreadable = await leftFolder(context, {
    host,
    test: await here(child.pid),
  })
  const cleared = await leftFolder(context, { host })
  // Another user of the machine can lay anything into a shared temporary folder, a link to a folder of the learner's too.
  const link = join(unjudged[0]!.parent, 'codebook-php-2-link')
  symlinkSync(cleared.folder, link)

  // Act
  for (const { inputs } of unjudged) await removeLeftPhpRuns(inputs)
  await removeLeftPhpRuns({
    ...unreadable.inputs,
    readStart: async (processId) =>
      processId === child.pid ? undefined : readProcessStart(processId),
  })
  const isLinkThere = lstatSync(link).isSymbolicLink()
  await removeLeftPhpRuns(cleared.inputs)

  // Assert
  assert.deepEqual(
    [...unjudged, unreadable].map(({ folder, signals, log }) => [
      existsSync(folder),
      signals,
      // Nobody may be told that a test has ended which may still run.
      log,
    ]),
    Array.from({ length: 5 }, () => [true, [], []]),
  )
  assert.equal(isLinkThere, true)
  assert.equal(isProcessGone(child.pid), false)
  assert.deepEqual(readdirSync(cleared.parent), [])
})
