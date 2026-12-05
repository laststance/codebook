import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import {
  LOCAL_SCOPE,
  USER_SCOPE,
  mergeIntoFakeClaudeConfig,
  readFakeClaudeConfig,
  readFakeClaudeServers,
  readFakeClaudeVerbs,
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
    assert.deepEqual(await readFakeClaudeVerbs(fake.log), ['add', 'get'])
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

// Value: protects=a test that asserts "the claude stand-in ran no command" or "it ran add then get" from its call log: a log that exists but cannot be read must stop the test with that read error, never read as an empty log that answers "no command ran"; fails_when=the log reader turns every read error into an empty log (a folder at the log path, a permission) so an unobservable log passes a no-call assertion; no_claim=the read error code on Windows (the stand-in runs on POSIX only)
test(
  'the claude stand-in call log reader fails when the log exists but cannot be read',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { fake } = await standInFixture(context)
    await mkdir(fake.log)
    // Act
    const reading = readFakeClaudeVerbs(fake.log)
    // Assert
    await assert.rejects(reading, { code: 'EISDIR' })
  },
)

// Value: protects=the no-call assertions of the Claude Code setup tests: a stand-in that never ran has no log file, and that reads as no calls; fails_when=the reader's stricter handling of read errors also rejects a log that was never created; no_claim=a log with a half written last line
test(
  'the claude stand-in call log reader reports no calls when the stand-in never ran',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { fake } = await standInFixture(context)
    // Act
    const verbs = await readFakeClaudeVerbs(fake.log)
    // Assert
    assert.deepEqual(verbs, [])
  },
)

// Value: protects=the stand-in's state as Claude Code's own file: a state file that exists but cannot be read must stop the test with that read error, never read as an empty configuration; fails_when=the config reader turns every read error into {} so a merge that follows writes only its new keys; no_claim=the read error code on Windows
test(
  'the claude stand-in config reader fails when the state file exists but cannot be read',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { fake } = await standInFixture(context)
    await mkdir(fake.state)
    // Act
    const reading = readFakeClaudeConfig(fake.state)
    // Assert
    await assert.rejects(reading, { code: 'EISDIR' })
  },
)

// Value: protects=the setup tests that start from a state file the stand-in never wrote: an absent file reads as an empty configuration; fails_when=the config reader's stricter handling of read errors also rejects a file that does not exist; no_claim=a state file that holds half written JSON
test(
  'the claude stand-in config reader reports an empty configuration when the state file was never written',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { fake } = await standInFixture(context)
    // Act
    const config = await readFakeClaudeConfig(fake.state)
    // Assert
    assert.deepEqual(config, {})
  },
)

// Value: protects=the servers a test put into the stand-in's state before a merge: a state file that is writable but cannot be read is never replaced by a file that holds only the merged keys; fails_when=the merge reads an unreadable file as {} and writes the new keys over the existing servers; no_claim=a runner that is root (it reads any file, so the case is skipped there)
test(
  'merging into the claude stand-in state keeps the existing servers when the file cannot be read',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (context) => {
    // Arrange
    const { fake } = await standInFixture(context)
    const existing = stdioServer('/usr/bin/own-server', ['--own'])
    await writeFakeClaudeConfig(fake.state, {
      mcpServers: { codebook: existing },
    })
    await chmod(fake.state, 0o200)
    // Act
    const merging = mergeIntoFakeClaudeConfig(fake.state, { __failAdd: true })
    const failure = await merging.then(
      () => undefined,
      (error: NodeJS.ErrnoException) => error,
    )
    await chmod(fake.state, 0o600)
    // Assert
    assert.equal(failure?.code, 'EACCES')
    assert.deepEqual(await readFakeClaudeServers(fake.state), {
      codebook: existing,
    })
  },
)
