import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants as openFlags, type StatOptions } from 'node:fs'
import * as fileSystem from 'node:fs/promises'
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import * as constants from '../constants'
import { CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES } from '../constants'
import { declaresProjectMcpServer } from '../utils/declaresProjectMcpServer'
import type * as DeclaresProjectMcpServerModule from '../utils/declaresProjectMcpServer'

import { answeredAtOnce } from './utils/answeredAtOnce'
import { loadModule } from './utils/loadModule'
import { loadOpenWithoutFollowing } from './utils/loadOpenWithoutFollowing'
import { removeTestFolder } from './utils/removeTestFolder'

const executeFile = promisify(execFile)
const NO_NAMED_PIPE_ON_WINDOWS =
  'Windows has no named pipe in a folder, and no mkfifo to create one'
/** A `.mcp.json` that declares one server, `codebook`; 30 bytes. */
const DECLARATION = '{"mcpServers":{"codebook":{}}}'

/**
 * Makes a project folder in a temporary folder that the test's end removes, with a `.mcp.json` when a text is given.
 * A check that waits on a named pipe at `.mcp.json` would keep the test process alive, so the end of the test first gives the path a writer, which lets such a wait end.
 * @param context - The test, whose end removes the folder.
 * @param mcpJson - The text of `.mcp.json`; none writes no file.
 * @returns The project folder.
 * @example const project = await projectFolderWith(context, DECLARATION)
 */
async function projectFolderWith(
  context: TestContext,
  mcpJson?: string,
): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-project-mcp-'))
  const mcpPath = join(folder, '.mcp.json')
  context.after(async () => {
    // Opening for write never creates or truncates here: a missing file or a folder only fails, which is ignored.
    await open(mcpPath, openFlags.O_WRONLY | openFlags.O_NONBLOCK).then(
      (writer) => writer.close(),
      () => undefined,
    )
    await removeTestFolder(folder)
  })
  if (mcpJson !== undefined) await writeFile(mcpPath, mcpJson)
  return folder
}

/**
 * Loads the check with a file system that, right after the first status it answers (of the path in an earlier version of the check, of the opened file in this one), lets the test change what is on disk: the moment between the size check and the read.
 * @param changeFile - Changes the `.mcp.json` on disk; runs once, right after that status.
 * @param limitBytes - The size limit the loaded check applies.
 * @returns The loaded `declaresProjectMcpServer`.
 * @example const check = await loadCheckWhoseFileChangesAfterItsFirstStatus(() => appendFile(mcpPath, '  '), 32)
 */
async function loadCheckWhoseFileChangesAfterItsFirstStatus(
  changeFile: () => Promise<void>,
  limitBytes: number,
): Promise<typeof DeclaresProjectMcpServerModule.declaresProjectMcpServer> {
  let didChange = false
  const changeOnce = async (): Promise<void> => {
    if (didChange) return
    didChange = true
    await changeFile()
  }
  const changingFileSystem = {
    ...fileSystem,
    stat: (async (path: string, options?: StatOptions) => {
      const statBeforeChange = await fileSystem.stat(path, options)
      await changeOnce()
      return statBeforeChange
    }) as typeof fileSystem.stat,
    open: async (...openArguments: Parameters<typeof fileSystem.open>) => {
      const file = await fileSystem.open(...openArguments)
      const statOfOpenedFile = file.stat.bind(file)
      file.stat = (async (options?: StatOptions) => {
        const statBeforeChange = await statOfOpenedFile(options)
        await changeOnce()
        return statBeforeChange
      }) as typeof file.stat
      return file
    },
  }
  const loaded = await loadModule<typeof DeclaresProjectMcpServerModule>(
    resolve(__dirname, '../utils/declaresProjectMcpServer.js'),
    {
      '../constants': {
        ...constants,
        CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES: limitBytes,
      },
      'node:fs/promises': changingFileSystem,
      './openWithoutFollowing': await loadOpenWithoutFollowing({
        fileSystem: changingFileSystem,
      }),
    },
  )
  return loaded.declaresProjectMcpServer
}

// Value: protects=the notice that tells a learner their project's own codebook server hides Codebook's; fails_when=a .mcp.json that declares codebook is not found, so the learner is never told
test('finds the codebook server that a regular .mcp.json declares', async (context) => {
  // Arrange
  const project = await projectFolderWith(
    context,
    '{"mcpServers":{"other":{"command":"x"},"codebook":{"command":"node"}}}',
  )

  // Act
  const declares = await declaresProjectMcpServer(project, 'codebook')

  // Assert
  assert.equal(declares, true)
})

// Value: protects=a learner whose project declares other servers only from a false notice; fails_when=any declared server counts as codebook
test('finds no codebook server in a .mcp.json that declares another server only', async (context) => {
  // Arrange
  const project = await projectFolderWith(
    context,
    '{"mcpServers":{"other":{"command":"x"}}}',
  )

  // Act
  const declares = await declaresProjectMcpServer(project, 'codebook')

  // Assert
  assert.equal(declares, false)
})

// Value: protects=a project without a .mcp.json from a notice and from a failure; fails_when=the missing file throws or counts as a declaration
test('finds no codebook server when the project has no .mcp.json', async (context) => {
  // Arrange
  const project = await projectFolderWith(context)

  // Act
  const declares = await declaresProjectMcpServer(project, 'codebook')

  // Assert
  assert.equal(declares, false)
})

// Value: protects=a project whose .mcp.json is a folder from a notice and from a failure; fails_when=the folder is read as a file, or its refusal throws
test('finds no codebook server when .mcp.json is a folder', async (context) => {
  // Arrange
  const project = await projectFolderWith(context)
  await mkdir(join(project, '.mcp.json'))

  // Act
  const declares = await declaresProjectMcpServer(project, 'codebook')

  // Assert
  assert.equal(declares, false)
})

// Value: protects=the 1 MiB limit as a line that includes its last byte; fails_when=a .mcp.json of exactly the limit is refused, so a learner with a large but allowed file is never told
test('finds the codebook server in a .mcp.json of exactly the size limit', async (context) => {
  // Arrange
  // 1_048_576 bytes (1 MiB) as a literal: the boundary stays fixed even when the production constant changes.
  const project = await projectFolderWith(
    context,
    DECLARATION.padEnd(1_048_576, ' '),
  )

  // Act
  const declares = await declaresProjectMcpServer(project, 'codebook')

  // Assert
  assert.equal(declares, true)
})

// Value: protects=the memory a check of a project's file can take; fails_when=a .mcp.json one byte over the limit is read and its declaration counts
test('finds no codebook server in a .mcp.json one byte over the size limit', async (context) => {
  // Arrange
  // 1_048_577 bytes as a literal: one byte over 1 MiB, whatever the production constant says.
  const project = await projectFolderWith(
    context,
    DECLARATION.padEnd(1_048_577, ' '),
  )

  // Act
  const declares = await declaresProjectMcpServer(project, 'codebook')

  // Assert
  assert.equal(declares, false)
})

// Value: protects=the Claude Code setup of a window, and the queue of steps behind it, from a project whose .mcp.json is a named pipe; fails_when=the open waits for a writer that never comes, so the setup and every step queued behind it hang; no_claim=a pipe that took the path after the check's first look (the next test but one); the check before the fix also answered false here, because its stat refused the pipe
test(
  'finds no codebook server when .mcp.json is a named pipe, and answers at once',
  {
    timeout: 30_000,
    skip: process.platform === 'win32' ? NO_NAMED_PIPE_ON_WINDOWS : false,
  },
  async (context) => {
    // Arrange
    const project = await projectFolderWith(context)
    await executeFile('mkfifo', [join(project, '.mcp.json')])

    // Act
    const declares = await answeredAtOnce(
      declaresProjectMcpServer(project, 'codebook'),
      'the check of .mcp.json',
    )

    // Assert
    assert.equal(declares, false)
  },
)

// Value: protects=a learner whose project holds no regular file at .mcp.json from a notice made of what such a file would say; fails_when=the check reads an opened file whose status is no regular file, so the bytes it yields declare codebook; seam=./openWithoutFollowing of the loaded check, whose opened file holds a declaration but answers the status of a folder, because no real file reads like a device or a pipe that a positional read refuses
test('finds no codebook server in an opened file whose status is no regular file, although its bytes declare one', async (context) => {
  // Arrange
  const project = await projectFolderWith(context, DECLARATION)
  const loaded = await loadModule<typeof DeclaresProjectMcpServerModule>(
    resolve(__dirname, '../utils/declaresProjectMcpServer.js'),
    {
      './openWithoutFollowing': {
        openWithoutFollowing: async (path: string) => {
          const file = await open(path, openFlags.O_RDONLY)
          file.stat = (() => fileSystem.stat(project)) as typeof file.stat
          return file
        },
      },
    },
  )

  // Act
  const declares = await loaded.declaresProjectMcpServer(project, 'codebook')

  // Assert
  assert.equal(declares, false)
})

// Value: protects=the Claude Code setup of a window, and the queue of steps behind it, from a .mcp.json that is replaced by a named pipe after the check looked at its size; fails_when=the check looks at the path and then reads the path again, so the read opens the pipe and waits for a writer that never comes; seam=node:fs/promises of the loaded check, whose file is replaced by a pipe right after its first status
test(
  'reads the .mcp.json it opened, never a named pipe that took its path after the first look',
  {
    timeout: 30_000,
    skip: process.platform === 'win32' ? NO_NAMED_PIPE_ON_WINDOWS : false,
  },
  async (context) => {
    // Arrange
    const project = await projectFolderWith(context, DECLARATION)
    const mcpPath = join(project, '.mcp.json')
    const check = await loadCheckWhoseFileChangesAfterItsFirstStatus(
      async () => {
        await unlink(mcpPath)
        await executeFile('mkfifo', [mcpPath])
      },
      CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES,
    )

    // Act
    const declares = await answeredAtOnce(
      check(project, 'codebook'),
      'the check of .mcp.json',
    )

    // Assert: the file that was opened declares codebook; the pipe that took its path is not read.
    assert.equal(declares, true)
  },
)

// Value: protects=the bound on the memory the check of a project's file can take; fails_when=the size is checked at stat only and the read goes to the end of the file, so a .mcp.json that grows after the check is read past CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES and its declaration counts; seam=node:fs/promises of the loaded check, whose file grows after its first status, with a limit of 32 bytes
test('finds no codebook server in a .mcp.json that grows past the size limit while it is read', async (context) => {
  // Arrange: a file of 30 bytes, within the limit of 32 when its size is checked, grows to 50 bytes before it is read.
  const project = await projectFolderWith(context, DECLARATION)
  const check = await loadCheckWhoseFileChangesAfterItsFirstStatus(
    () => appendFile(join(project, '.mcp.json'), ' '.repeat(20)),
    32,
  )

  // Act
  const declares = await check(project, 'codebook')

  // Assert
  assert.equal(declares, false)
})
