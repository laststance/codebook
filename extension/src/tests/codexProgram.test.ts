import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { locateCodexProgram } from '../codexMcpEntry'

import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }

/** Makes the folder of a Codex extension with a program for each of the given systems. @example await extensionWith(context, ['macos-aarch64'], 'exit 0') */
async function extensionWith(
  context: TestContext,
  systems: string[],
  script: string,
  mode = 0o755,
): Promise<string> {
  const extension = await mkdtemp(join(tmpdir(), 'openai.chatgpt-'))
  context.after(() => removeTestFolder(extension))
  for (const system of systems) {
    await mkdir(join(extension, 'bin', system), { recursive: true })
    await writeFile(
      join(extension, 'bin', system, 'codex'),
      `#!/bin/sh\n${script}\n`,
      { mode },
    )
  }
  return extension
}

// Value: protects=the setup runs the program that the Codex extension ships for this computer; fails_when=a system or a processor gets another one's folder, or a system without a program gets a path
test(
  'the program of the Codex extension is found for each system and processor it ships',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const extension = await extensionWith(
      context,
      ['macos-aarch64', 'macos-x86_64', 'linux-aarch64', 'linux-x86_64'],
      'exit 0',
    )
    // Act
    const programs = await Promise.all([
      locateCodexProgram(extension, 'darwin', 'arm64'),
      locateCodexProgram(extension, 'darwin', 'x64'),
      locateCodexProgram(extension, 'linux', 'arm64'),
      locateCodexProgram(extension, 'linux', 'x64'),
      locateCodexProgram(extension, 'win32', 'x64'),
      locateCodexProgram(extension, 'linux', 'riscv64'),
    ])
    // Assert
    assert.deepEqual(programs, [
      join(extension, 'bin', 'macos-aarch64', 'codex'),
      join(extension, 'bin', 'macos-x86_64', 'codex'),
      join(extension, 'bin', 'linux-aarch64', 'codex'),
      join(extension, 'bin', 'linux-x86_64', 'codex'),
      undefined,
      undefined,
    ])
  },
)

// Value: protects=a Codex extension without a working program is refused before anything is placed, instead of failing halfway; fails_when=a file that is missing, may not run or fails counts as the program
test(
  'a program that is missing, not executable or failing counts as none',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const system = 'macos-aarch64'
    const missing = await extensionWith(context, [], '')
    const notExecutable = await extensionWith(
      context,
      [system],
      'exit 0',
      0o644,
    )
    const failing = await extensionWith(context, [system], 'exit 3')
    const killed = await extensionWith(context, [system], 'kill -9 $$')
    // Act
    const programs = await Promise.all(
      [missing, notExecutable, failing, killed].map((extension) =>
        locateCodexProgram(extension, 'darwin', 'arm64'),
      ),
    )
    // Assert
    assert.deepEqual(programs, [undefined, undefined, undefined, undefined])
  },
)
