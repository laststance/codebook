import assert from 'node:assert/strict'
import { chmod, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ExpectedLldbLaunch } from '../lldbDebugAdapter'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { createBuildSpawner } from '../utils/createBuildSpawner'
import { watchBuildTree } from '../utils/watchBuildTree'

import { fakeLldbEditor } from './utils/fakeLldbDap'
import { removeTestFolder } from './utils/removeTestFolder'

/** A poll interval no test waits for: after the watcher's first look at its start, only the test's own calls look at the group. */
const NO_LATER_POLL_MS = 3_600_000

/** The real `process.kill`, kept before a test replaces it. */
const realKill = process.kill.bind(process)

/** A launch registration for an adapter the test builds by hand; only its process record matters to the stop path. */
const HAND_BUILT_LAUNCH: ExpectedLldbLaunch = {
  workspace: '/repo',
  sessionName: 'codebook rust test rust-run-1',
  lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
  program: '/repo/target/debug/deps/fallow_types-1a2b3c',
  args: ['--exact', 'levenshtein::tests::closest_match_finds_typo'],
  cwd: '/repo/crates/types',
  env: { PATH: '/usr/bin:/bin' },
  adapterEnv: { PATH: '/usr/bin:/bin' },
  initCommands: [],
  isStopAdmitted: () => false,
  onDapEvent: () => undefined,
  onDapResponse: () => undefined,
  onAdapterExit: () => undefined,
  onProtocolFailure: () => undefined,
}

// protects=once the watcher saw a spawned group gone, a later look never probes that id again and keeps reading gone; fails_when=isTreeGone probes again after the end and reads a reused id as live; no_claim=real process groups (the probe is injected)
test('never probes a group again once a look saw it gone, even when its id names a live group later', async () => {
  // Arrange
  let isIdTakenByAnotherGroup = false
  let probeCalls = 0
  const watch = watchBuildTree({
    hasLeaderExited: () => true,
    probe() {
      probeCalls += 1
      return !isIdTakenByAnotherGroup
    },
    deliver: () => undefined,
    pollMs: 1,
  })
  await watch.treeGone

  // Act
  isIdTakenByAnotherGroup = true
  const readAfterReuse = watch.isTreeGone()

  // Assert
  assert.equal(readAfterReuse, true)
  assert.equal(probeCalls, 1)
})

// protects=an on-demand look that sees the end latches it and settles treeGone at once, so a waiter on treeGone wakes and a later look never probes; fails_when=only the poll settles treeGone or the next look probes again; no_claim=real process groups (the probe is injected)
test('latches the end an on-demand look saw and settles treeGone with it', async () => {
  // Arrange
  let hasLeaderExited = false
  let isIdTakenByAnotherGroup = false
  let probeCalls = 0
  const watch = watchBuildTree({
    hasLeaderExited: () => hasLeaderExited,
    probe() {
      probeCalls += 1
      return !isIdTakenByAnotherGroup
    },
    deliver: () => undefined,
    pollMs: NO_LATER_POLL_MS,
  })
  let hasTreeGoneSettled = false
  void watch.treeGone.then(() => (hasTreeGoneSettled = true))

  // Act
  hasLeaderExited = true
  const firstLook = watch.isTreeGone()
  isIdTakenByAnotherGroup = true
  const lookAfterReuse = watch.isTreeGone()
  await waitUntil(() => hasTreeGoneSettled, 'treeGone settled', 1_000)

  // Assert
  assert.equal(firstLook, true)
  assert.equal(lookAfterReuse, true)
  assert.equal(probeCalls, 1)
})

// protects=a group whose leader exited while members remain is not gone: it is still signalled and probed until a look sees it gone; fails_when=the latch is set at the leader's exit or at a probe that found members; no_claim=real process groups (the probe is injected)
test('keeps signalling and probing a group whose leader exited while members remain', () => {
  // Arrange
  let membersLeft = 2
  const delivered: string[] = []
  const watch = watchBuildTree({
    hasLeaderExited: () => true,
    probe: () => membersLeft === 0,
    deliver(signal) {
      delivered.push(signal)
    },
    pollMs: NO_LATER_POLL_MS,
  })

  // Act
  watch.signalTree('SIGTERM')
  const readWithMembersLeft = watch.isTreeGone()
  membersLeft = 0
  const readAfterLastMember = watch.isTreeGone()

  // Assert
  assert.deepEqual(delivered, ['SIGTERM'])
  assert.equal(readWithMembersLeft, false)
  assert.equal(readAfterLastMember, true)
})

// protects=a signal whose delivery found the last member gone is followed by a look that latches the end, so a later stop neither probes nor signals that id; fails_when=the end is only latched by a later poll or look, after the id may have been reused; no_claim=real process groups (the probe is injected)
test('a signal that finds the group gone latches it, so a later stop neither probes nor signals the id', () => {
  // Arrange
  let membersLeft = 1
  let isIdTakenByAnotherGroup = false
  let probeCalls = 0
  const delivered: string[] = []
  const watch = watchBuildTree({
    hasLeaderExited: () => true,
    probe() {
      probeCalls += 1
      return membersLeft === 0 && !isIdTakenByAnotherGroup
    },
    deliver(signal) {
      delivered.push(signal)
      // The last member ends as the signal arrives.
      membersLeft = 0
    },
    pollMs: NO_LATER_POLL_MS,
  })
  watch.signalTree('SIGTERM')

  // Act
  isIdTakenByAnotherGroup = true
  const readAtStop = watch.isTreeGone()
  watch.signalTree('SIGKILL')

  // Assert
  assert.equal(readAtStop, true)
  assert.deepEqual(delivered, ['SIGTERM'])
  assert.equal(probeCalls, 2)
})

// protects=after a probe failed (observation of the id stopped), every later signal is refused with an error the cleanup paths catch, and a later look that sees the end still confirms it and wakes treeGone; fails_when=a later signal is delivered to an id nobody watched, or the end can never be confirmed; no_claim=real process groups (the probe is injected)
test('refuses every signal once a probe of the group failed and still confirms an end a later look sees', async () => {
  // Arrange
  let probeAnswer: 'fails' | 'gone' = 'fails'
  const delivered: string[] = []
  const watch = watchBuildTree({
    hasLeaderExited: () => true,
    probe() {
      if (probeAnswer === 'fails')
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
      return true
    },
    deliver(signal) {
      delivered.push(signal)
    },
    pollMs: 1,
  })
  let hasTreeGoneSettled = false
  void watch.treeGone.then(() => (hasTreeGoneSettled = true))

  // Act
  let refusal: unknown
  try {
    watch.signalTree('SIGKILL')
  } catch (error) {
    refusal = error
  }
  probeAnswer = 'gone'
  const laterLook = watch.isTreeGone()
  await waitUntil(() => hasTreeGoneSettled, 'treeGone settled', 1_000)

  // Assert
  assert.equal(
    refusal instanceof Error ? refusal.message : refusal,
    'The process group is no longer signalled: a check of it failed, so its id may name another group now.',
  )
  assert.deepEqual(delivered, [])
  assert.equal(laterLook, true)
})

// protects=a Cargo or build tree that ended is never probed or signalled again by its owner, even when the system hands its group id to another group; fails_when=isTreeGone probes the old id again or signalTree sends it SIGKILL (the stop's endRemainingCargoTrees path); no_claim=a real reuse of the id (process.kill answers for it as for a live group)
test(
  'a spawned tree seen gone is never probed or signalled again when its group id names another group',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const tree = createBuildSpawner({
      executable: '/bin/sh',
      arguments: ['-c', 'exit 0'],
      cwd: tmpdir(),
      environment: { PATH: '/usr/bin:/bin' },
      onOutput: () => undefined,
    })
    await tree.treeGone
    const reusedGroup = -(tree.pid ?? 0)
    const sentToReusedGroup: Array<[number, string | number | undefined]> = []
    context.mock.method(
      process,
      'kill',
      (pid: number, signal?: string | number): true => {
        // The old id now leads another group: a probe or a signal would reach it.
        if (pid !== reusedGroup) return realKill(pid, signal)
        sentToReusedGroup.push([pid, signal])
        return true
      },
    )

    // Act
    const readAfterReuse = tree.isTreeGone()
    tree.signalTree('SIGKILL')

    // Assert
    assert.deepEqual(sentToReusedGroup, [])
    assert.equal(readAfterReuse, true)
  },
)

// protects=a spawned tree whose leader exited while a member stays alive is still signalled through its group and seen gone only after that member ended; fails_when=the owner latches the tree at its leader's exit and leaves the member running; no_claim=a group member of another user (Linux EPERM)
test(
  'a spawned tree whose leader exited with a member left is still signalled and then seen gone',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const tree = createBuildSpawner({
      executable: '/bin/sh',
      arguments: ['-c', 'sleep 5 & exit 0'],
      cwd: tmpdir(),
      environment: { PATH: '/usr/bin:/bin' },
      onOutput: () => undefined,
    })
    context.after(() => {
      // A failed assertion must not leave the member behind.
      if (!tree.isTreeGone()) tree.signalTree('SIGKILL')
    })
    await tree.exited
    const readWithMemberLeft = tree.isTreeGone()
    const group = -(tree.pid ?? 0)
    const signalsToGroup: Array<string | number | undefined> = []
    context.mock.method(
      process,
      'kill',
      (pid: number, signal?: string | number): true => {
        if (pid === group && signal !== 0) signalsToGroup.push(signal)
        return realKill(pid, signal)
      },
    )

    // Act
    tree.signalTree('SIGKILL')
    await waitUntil(() => tree.isTreeGone(), 'the member ended', 5_000)

    // Assert
    assert.equal(readWithMemberLeft, false)
    assert.deepEqual(signalsToGroup, ['SIGKILL'])
  },
)

// protects=lldb-dap's group, once its exit was seen with the group gone, gets neither a probe nor a signal from a later stop (terminateOwnedTree, dispose) when its id names another group; fails_when=the adapter record re-probes the old id at the stop and sends it SIGTERM and SIGKILL; no_claim=lldb-dap itself (a shell script stands in) and a real reuse of the id
test(
  "a stop after lldb-dap's group was seen gone sends nothing to its id when it names another group",
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const fake = await fakeLldbEditor()
    const folder = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-lldb-latch-')),
    )
    context.after(() => removeTestFolder(folder))
    const standIn = join(folder, 'lldb-dap')
    await writeFile(standIn, '#!/bin/sh\nexit 0\n')
    await chmod(standIn, 0o755)
    const adapterProcess = fake.adapterModule.spawnLldbDapProcess(standIn, {
      PATH: '/usr/bin:/bin',
    })
    let hasClosed = false
    adapterProcess.onExit(() => (hasClosed = true))
    await waitUntil(() => hasClosed, 'the stand-in closed', 5_000)
    const reusedGroup = -(adapterProcess.pid ?? 0)
    const sentToReusedGroup: Array<[number, string | number | undefined]> = []
    context.mock.method(
      process,
      'kill',
      (pid: number, signal?: string | number): true => {
        // The old id now leads another group: a probe or a signal would reach it.
        if (pid !== reusedGroup) return realKill(pid, signal)
        sentToReusedGroup.push([pid, signal])
        return true
      },
    )
    const adapter = new fake.adapterModule.InlineLldbDebugAdapter(
      adapterProcess,
      HAND_BUILT_LAUNCH,
    )

    // Act
    const isConfirmedGone = await adapter.terminateOwnedTree(1_000)
    adapter.dispose()

    // Assert
    assert.deepEqual(sentToReusedGroup, [])
    assert.equal(isConfirmedGone, true)
  },
)
