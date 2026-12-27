import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { test } from 'node:test'

import { isInProcessGroup } from '../utils/isInProcessGroup'

// Value: protects=a PHP that connects is told for one of the run's group or of another one, and a system that says nothing is no "another one"; fails_when=a process of the group reads as a stranger, a stranger as one of the group, or a missing answer as either; no_claim=what the run makes of it (phpProcesses.test.ts).
test('a process stands in its own group, in no other one, and a silent system says neither', async (context) => {
  // Arrange: the leader of a group of its own.
  const leader = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' })
  context.after(() => leader.kill('SIGKILL'))
  const { pid = 0 } = leader
  const silent = async (): Promise<undefined> => undefined

  // Act
  const answers = [
    await isInProcessGroup(pid, pid),
    await isInProcessGroup(process.pid, pid),
    await isInProcessGroup(2 ** 22 + 7, pid),
    await isInProcessGroup(pid, pid, silent),
    await isInProcessGroup(2 ** 22 + 7, pid, silent),
  ]

  // Assert
  assert.deepEqual(answers, [true, false, false, undefined, false])
})
