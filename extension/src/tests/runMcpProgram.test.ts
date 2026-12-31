import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

import { runMcpProgram } from '../utils/runMcpProgram'

const OPTIONS = { cwd: tmpdir(), timeoutMs: 20_000, env: process.env }

// Value: protects=a setup that decides by the file tells a command that answered with a failure from one that never ran, and never sees what the program wrote to stderr (a chat's program prints the line of a broken configuration file there); fails_when=an exit code other than 0 throws, or the answer carries stderr
test('a command that exits with a failure still gives its output, without what it wrote to stderr', async () => {
  // Arrange
  const script =
    "process.stdout.write('no such server'); process.stderr.write('token = 1'); process.exitCode = 1"
  // Act
  const answer = await runMcpProgram(process.execPath, ['-e', script], OPTIONS)
  // Assert
  assert.deepEqual(answer, { stdout: 'no such server', failed: true })
})

// Value: protects=a program that is gone, or that hangs, is no answer: the setup says that it could not run instead of reading a failure of the command into it; fails_when=either ends as a command that failed, or the hanging one holds the setup
test('a program that is not there, and one that does not end in time, give no answer', async () => {
  // Arrange
  const hanging = ['-e', 'setInterval(() => undefined, 1_000)']
  // Act
  const outcomes = await Promise.allSettled([
    runMcpProgram('/no/such/folder/codex', ['--version'], OPTIONS),
    runMcpProgram(process.execPath, hanging, { ...OPTIONS, timeoutMs: 500 }),
  ])
  // Assert
  assert.deepEqual(
    outcomes.map(({ status }) => status),
    ['rejected', 'rejected'],
  )
})
