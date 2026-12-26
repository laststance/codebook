import assert from 'node:assert/strict'
import {
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { lookForWindow, selectDevinDescriptor } from '../devinMcpBridge'
import { currentStorageOwner } from '../utils/currentStorageOwner'
import { setIdleMark } from '../utils/idleWindowMark'

import {
  createFolders,
  IDS,
  writeDescriptor,
} from './utils/devinMcpBridgeHarness'

/** One scan and no wait: what the bridge finds now. */
const NOW = { timeoutMs: 0, intervalMs: 10 }
/** A process id no process has. */
const GONE_PID = 2_147_483_646

/** Writes a mark's file for this process with other contents. @example await writeMark(agentDir, { workspace, pid: 1 }) */
async function writeMark(agentDir: string, contents: unknown): Promise<void> {
  await writeFile(
    join(agentDir, `${process.pid}.idle.json`),
    typeof contents === 'string' ? contents : JSON.stringify(contents),
    { mode: 0o600 },
  )
}

// protects=the bridge cannot tell a project without a setup from a window that starts slowly.
test('a window that left its mark is known as one without a setup, until it takes the mark away', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)

  // Act
  const before = await lookForWindow(agentDir, workspace, process.pid, NOW)
  await setIdleMark(agentDir, workspace)
  const marked = await lookForWindow(agentDir, workspace, process.pid, NOW)
  await setIdleMark(agentDir)
  const after = await lookForWindow(agentDir, workspace, process.pid, NOW)

  // Assert
  assert.equal(before, undefined)
  assert.equal(marked, 'idle')
  assert.equal(after, undefined)
})

// protects=a mark that a file failure left behind keeps a chat from the server its window runs.
test('a descriptor of the window counts before its mark, also one without the setup', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  await setIdleMark(agentDir, workspace)
  await writeDescriptor(agentDir, 0, workspace, process.pid, {
    devinChat: undefined,
  })

  // Act
  const found = await lookForWindow(agentDir, workspace, process.pid, NOW)

  // Assert
  assert.ok(found && found !== 'idle')
  assert.equal(found.instanceId, IDS[0])
  assert.equal(found.devinChat, false)
})

// protects=a window whose server did not answer the bridge is called one without a setup, for a mark it could not take away.
test('a mark does not count once the bridge gave up a descriptor of the window', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  await setIdleMark(agentDir, workspace)
  const givenUp = await writeDescriptor(agentDir, 0, workspace, process.pid)

  // Act
  const found = await lookForWindow(agentDir, workspace, process.pid, {
    ...NOW,
    excludedPaths: new Set([givenUp]),
  })

  // Assert
  assert.equal(found, undefined)
})

const OTHER_MARKS: {
  name: string
  mark: (window: {
    agentDir: string
    workspace: string
    otherWorkspace: string
  }) => Promise<void>
}[] = [
  {
    name: 'names another folder',
    mark: ({ agentDir, otherWorkspace }): Promise<void> =>
      setIdleMark(agentDir, otherWorkspace),
  },
  {
    name: 'is no JSON',
    mark: ({ agentDir }): Promise<void> => writeMark(agentDir, '{"workspace":'),
  },
  {
    name: 'is larger than a descriptor may be',
    mark: async ({ agentDir, workspace }): Promise<void> =>
      writeMark(agentDir, {
        workspace,
        pid: process.pid,
        ...(await currentStorageOwner()),
        padding: 'x'.repeat(70_000),
      }),
  },
  {
    name: 'names no machine',
    mark: ({ agentDir, workspace }): Promise<void> =>
      writeMark(agentDir, { workspace, pid: process.pid }),
  },
  {
    name: 'was left before the machine started again, by a process with the same id',
    mark: async ({ agentDir, workspace }): Promise<void> =>
      writeMark(agentDir, {
        workspace,
        pid: process.pid,
        ...(await currentStorageOwner()),
        boot: { id: 'an-earlier-boot' },
      }),
  },
  {
    name: 'was left by a window that is gone, whose process id this window got',
    mark: async ({ agentDir, workspace }): Promise<void> => {
      const owner = await currentStorageOwner()
      await writeMark(agentDir, {
        workspace,
        pid: process.pid,
        ...owner,
        // The start of another process, in the form this system names one.
        processStart: owner.processStart?.replace(/\d(?=\D*$)/, (digit) =>
          digit === '1' ? '2' : '1',
        ),
      })
    },
  },
  {
    name: 'is a link',
    mark: async ({ agentDir, workspace }): Promise<void> => {
      const target = join(workspace, 'mark.json')
      await writeFile(
        target,
        JSON.stringify({
          workspace,
          pid: process.pid,
          ...(await currentStorageOwner()),
        }),
      )
      await symlink(target, join(agentDir, `${process.pid}.idle.json`))
    },
  },
]
for (const { name, mark } of OTHER_MARKS)
  // protects=a file that says nothing about this window makes the bridge tell a chat that AI chat is not set up, while the window is only slow to start.
  test(
    `a mark that ${name} counts as none, and the bridge goes on waiting`,
    { skip: process.platform === 'win32' },
    async (context) => {
      // Arrange
      const folders = await createFolders(context)
      await mark(folders)

      // Act
      const found = await lookForWindow(
        folders.agentDir,
        folders.workspace,
        process.pid,
        NOW,
      )

      // Assert
      assert.equal(found, undefined)
    },
  )

// protects=two windows have one folder open, and the bridge of the one that is still starting tells its chat that AI chat is not set up, because the other window has no setup.
test('the mark of another window on the same folder counts as none', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  await setIdleMark(agentDir, workspace)

  // Act
  const found = await lookForWindow(agentDir, workspace, process.ppid, NOW)

  // Assert
  assert.equal(found, undefined)
})

// protects=Codebook makes its private folder in the storage of an editor whose learner never set AI chat up anywhere.
test('a window leaves no mark, and makes no folder, where the agent folder is absent', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  // not cleanup: the storage of an editor in which AI chat was never set up has no agent folder.
  await rm(agentDir, { recursive: true })

  // Act
  await setIdleMark(agentDir, workspace)

  // Assert
  await assert.rejects(stat(agentDir), { code: 'ENOENT' })
})

// protects=each visit to a window takes its mark away for a moment, and a bridge that looks just then takes the window for one that starts slowly.
test('a mark that stands is left as it is, and one of an earlier process with this id is written again', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  const path = join(agentDir, `${process.pid}.idle.json`)
  await setIdleMark(agentDir, workspace)
  const first = await stat(path)

  // Act
  await setIdleMark(agentDir, workspace)
  const second = await stat(path)
  await writeMark(agentDir, {
    ...JSON.parse(await readFile(path, 'utf8')),
    processStart: 'an earlier process',
  })
  await setIdleMark(agentDir, workspace)
  const mark = JSON.parse(await readFile(path, 'utf8'))

  // Assert
  assert.equal(second.ino, first.ino)
  assert.equal(second.mtimeMs, first.mtimeMs)
  assert.equal(mark.processStart, (await currentStorageOwner()).processStart)
})

// protects=the marks of crashed windows gather in the folder every bridge lists.
test('a new mark takes away the mark of a window that is gone, and its own names no token', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  await writeFile(
    join(agentDir, `${GONE_PID}.idle.json`),
    JSON.stringify({
      workspace,
      pid: GONE_PID,
      ...(await currentStorageOwner()),
    }),
  )

  // Act
  await setIdleMark(agentDir, workspace)

  // Assert
  assert.deepEqual(await readdir(agentDir), [`${process.pid}.idle.json`])
  const mark = JSON.parse(
    await readFile(join(agentDir, `${process.pid}.idle.json`), 'utf8'),
  )
  assert.equal(mark.workspace, workspace)
  assert.equal('token' in mark, false)
  assert.equal('url' in mark, false)
})

// protects=a chat that stays open for hours beside a Codebook without the setup starts a `ps` program every second.
test('a look for the setup asks nothing more about a server that has none', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  await writeDescriptor(agentDir, 0, workspace, process.pid, {
    devinChat: undefined,
  })
  const resolved: string[] = []

  // Act
  const found = await selectDevinDescriptor(
    agentDir,
    join(workspace, 'as-devin-names-it'),
    process.pid,
    {
      ...NOW,
      accepts: ({ devinChat }) => devinChat,
      resolveWorkspace: async (path) => {
        resolved.push(path)
        return path
      },
    },
  )

  // Assert
  assert.equal(found, undefined)
  // The folder of the bridge alone: the descriptor's own is resolved last, after its owner was asked for.
  assert.deepEqual(resolved, [join(workspace, 'as-devin-names-it')])
})

// protects=a chat that was open while the computer changed its network never reaches the server the setup starts, because the bridge knows the computer by its earlier host name alone.
test('a look without a time limit finds a server that was started under another host name of the computer', async (context) => {
  // Arrange
  const { agentDir, workspace } = await createFolders(context)
  const identity = await currentStorageOwner()
  let hostname = 'the-earlier-name'

  // Act
  const looking = selectDevinDescriptor(agentDir, workspace, process.pid, {
    timeoutMs: 10_000,
    intervalMs: 10,
    get identity() {
      return { ...identity, hostname }
    },
  })
  await writeDescriptor(agentDir, 0, workspace, process.pid)
  hostname = identity.hostname
  const found = await looking

  // Assert
  assert.equal(found?.instanceId, IDS[0])
})

/** Waits a moment, then ends a selection that has no time limit. */
async function selectionEndedBySignal(context: TestContext) {
  const { agentDir, workspace } = await createFolders(context)
  const ended = new AbortController()
  const selecting = selectDevinDescriptor(agentDir, workspace, process.pid, {
    timeoutMs: Infinity,
    intervalMs: 60_000,
    signal: ended.signal,
  })
  setTimeout(() => ended.abort(), 50)
  return selecting
}

// protects=a bridge whose client is gone looks for its window until the next look, a minute or more.
test('a look without a time limit ends with its signal', async (context) => {
  // Act
  const selection = await selectionEndedBySignal(context)

  // Assert
  assert.equal(selection, undefined)
})
