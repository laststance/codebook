import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import {
  LOCAL_SCOPE,
  USER_SCOPE,
  stdioServer,
  writeFakeClaude,
  writeFakeClaudeConfig,
} from './utils/fakeClaudeProgram'
import { removeTestFolder } from './utils/removeTestFolder'

const runProgram = promisify(execFile)
const POSIX_ONLY = { skip: process.platform === 'win32' }

/**
 * Makes a private folder with the stand-in program in it.
 * @param context - The test context, whose `after` hook removes the folder.
 * @returns The stand-in's files and the folder with its links resolved (a temporary folder is reached through `/var` and `/private/var` on macOS, and the stand-in's working folder is the resolved one).
 * @example const { fake } = await standInFixture(context)
 */
async function standInFixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-fake-claude-'))
  context.after(() => removeTestFolder(directory))
  const fake = await writeFakeClaude(directory)
  return { fake, realDirectory: await realpath(directory) }
}

/**
 * Reads the verbs the stand-in logged, in the order of the calls.
 * @param log - The path of the stand-in's call log ({@link writeFakeClaude}'s `log`).
 * @returns The verbs; none when the stand-in never ran.
 * @example await loggedVerbs(fake.log) // => ['add', 'get']
 */
async function loggedVerbs(log: string): Promise<string[]> {
  const text = await readFile(log, 'utf8').catch(() => '')
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line).verb)
}

// Value: protects=the stand-in's call log as the evidence that a later claude command ran: a get that follows an add which left the file half written (a killed process) is logged although it cannot read the file, so a test that reads the log tells "Codebook ran no later command" from "it ran one that could not read the file"; fails_when=the stand-in ignores __garbleConfigAfterAdd (the file is whole JSON after the add and the get reads it), the get does not fail on the half file, or the stand-in parses its file before it logs the call, so the get leaves no line; no_claim=what the real program does with a half-written file
test(
  'the claude stand-in logs a get that follows an add which left its file half written',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { fake } = await standInFixture(context)
    await writeFakeClaudeConfig(fake.state, {
      __addThenFail: true,
      __garbleConfigAfterAdd: true,
    })
    // Act
    await runProgram(fake.program, [
      'mcp',
      'add',
      '--scope',
      'user',
      'codebook',
      '--',
      '/usr/bin/node',
      '/a',
    ]).catch(() => undefined)
    const textAfterAdd = await readFile(fake.state, 'utf8')
    const getFailure = await runProgram(fake.program, [
      'mcp',
      'get',
      'codebook',
    ]).then(
      () => undefined,
      (error: { code: number; stderr: string }) => error,
    )
    // Assert
    assert.throws(() => JSON.parse(textAfterAdd), SyntaxError)
    assert.equal(getFailure?.code, 1)
    assert.match(getFailure?.stderr ?? '', /SyntaxError/)
    assert.deepEqual(await loggedVerbs(fake.log), ['add', 'get'])
  },
)

// Value: protects=the stand-in's local scope as Claude Code's: a server in the local scope of project A is never shown to a get that runs in project B, which falls back to the user scope, and is shown to a get that runs in project A; fails_when=the stand-in returns the first project's local server whatever its working folder; no_claim=a parent folder of the project (the stand-in looks at its working folder only)
test(
  'the claude stand-in shows a local-scope server only to a get that runs in the project that holds it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { fake, realDirectory } = await standInFixture(context)
    const projectA = join(realDirectory, 'project-a')
    const projectB = join(realDirectory, 'project-b')
    await mkdir(projectA)
    await mkdir(projectB)
    await writeFakeClaudeConfig(fake.state, {
      mcpServers: { codebook: stdioServer('/usr/bin/user-server', ['--user']) },
      projects: {
        [projectA]: {
          mcpServers: {
            codebook: stdioServer('/usr/bin/local-server', ['--local']),
          },
        },
      },
    })
    // Act
    const fromProjectB = await runProgram(
      fake.program,
      ['mcp', 'get', 'codebook'],
      { cwd: projectB },
    )
    const fromProjectA = await runProgram(
      fake.program,
      ['mcp', 'get', 'codebook'],
      { cwd: projectA },
    )
    // Assert
    assert.ok(fromProjectB.stdout.includes(`Scope: ${USER_SCOPE}`))
    assert.ok(fromProjectB.stdout.includes('Command: /usr/bin/user-server'))
    assert.ok(!fromProjectB.stdout.includes('/usr/bin/local-server'))
    assert.ok(fromProjectA.stdout.includes(`Scope: ${LOCAL_SCOPE}`))
    assert.ok(fromProjectA.stdout.includes('Command: /usr/bin/local-server'))
  },
)
