import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { test } from 'node:test'

import { programPathOf } from '../utils/programPathOf'

import { ID_OF_NO_PROCESS } from './utils/idOfNoProcess'

const POSIX_ONLY = { skip: process.platform === 'win32' }

// Value: protects=the bridge tells a chat of the Codex extension from a session of the Codex CLI by the program above it, so each gets its own time and sentence; fails_when=the whole path of a running program is not found, so that every chat of the extension counts as a session outside VS Code
test(
  'the program of a running process is named by its whole path',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const child = spawn(
      process.execPath,
      ['-e', "process.stdout.write('up'); setInterval(() => undefined, 1_000)"],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
    context.after(() => {
      child.kill('SIGKILL')
    })
    // The child runs its own program, not the fork's, once it has written.
    await new Promise((resolve) => child.stdout.once('data', resolve))
    // Act
    const program = await programPathOf(child.pid!)
    // Assert
    assert.equal(await realpath(program!), await realpath(process.execPath))
  },
)

// Value: protects=a bridge whose parent ended meanwhile goes on to its refusal instead of failing; fails_when=the lookup throws for a process that is gone
test('a process that is gone names no program', POSIX_ONLY, async () => {
  // Act
  const program = await programPathOf(ID_OF_NO_PROCESS)
  // Assert
  assert.equal(program, undefined)
})
