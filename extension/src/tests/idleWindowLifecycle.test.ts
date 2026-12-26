import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { devinWindow } from './utils/devinChatOnboardingHarness'
import { removeTestFolder } from './utils/removeTestFolder'

const MARK = `${process.pid}.idle.json`

/**
 * Makes the storage of an editor in which Set Up AI Chat ran in some project before, so that the agent folder and the chat's bridge exist.
 * @param context - The test; its end removes the folder.
 * @returns The storage folder and `marks`, which lists the marks in it.
 * @example const { storage, marks } = await usedStorage(context)
 */
async function usedStorage(context: TestContext) {
  const storage = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-idle-window-')),
  )
  context.after(() => removeTestFolder(storage))
  await mkdir(join(storage, 'agent'))
  return {
    storage,
    marks: async (): Promise<string[]> =>
      (await readdir(join(storage, 'agent'))).filter((name) =>
        name.endsWith('.idle.json'),
      ),
    markedFolder: async (): Promise<string> =>
      JSON.parse(await readFile(join(storage, 'agent', MARK), 'utf8'))
        .workspace,
  }
}

// protects=the chat of a project without a setup waits, because its window says nothing; or a window that was set up goes on saying that it is not.
test('a window without a setup leaves its mark until Set Up AI Chat ran there', async (context) => {
  // Arrange
  const { storage, marks, markedFolder } = await usedStorage(context)
  const window = await devinWindow(context, { storageDirectory: storage })
  try {
    await waitUntil(async () => (await marks()).length > 0, 'the mark', 10_000)
    const folder = await markedFolder()

    // Act
    await window.commands.get('codebook.setupAiChat')!()

    // Assert
    assert.equal(folder, storage)
    assert.deepEqual(await marks(), [])
  } finally {
    await window.loaded.deactivate()
  }
})

// protects=the chat of a set-up window that is slow to start, or whose learner stopped the server, is told that AI chat is not set up there.
test('a window with a setup never leaves a mark, also after Stop Agent Server', async (context) => {
  // Arrange
  const { storage, marks } = await usedStorage(context)
  const window = await devinWindow(context, {
    storageDirectory: storage,
    savedSetup: true,
  })
  try {
    await waitUntil(
      () => window.steps.includes('start server'),
      'the reconnect at activation',
      10_000,
    )

    // Act
    await window.commands.get('codebook.stopAgentServer')!()

    // Assert
    assert.deepEqual(await marks(), [])
  } finally {
    await window.loaded.deactivate()
  }
})

// protects=a window without a setup that started its server for another use says nothing any more once that server stopped.
test('a window without a setup leaves its mark again after its server stopped', async (context) => {
  // Arrange
  const { storage, marks } = await usedStorage(context)
  const window = await devinWindow(context, { storageDirectory: storage })
  try {
    await waitUntil(async () => (await marks()).length > 0, 'the mark', 10_000)
    await window.commands.get('codebook.startAgentServer')!()
    const whileItRuns = await marks()

    // Act
    await window.commands.get('codebook.stopAgentServer')!()

    // Assert
    assert.deepEqual(whileItRuns, [])
    await waitUntil(async () => (await marks()).includes(MARK), 'the mark')
  } finally {
    await window.loaded.deactivate()
  }
})

// protects=the mark names the folder the window had before, so the chat of the new folder waits.
test('the mark follows a change of the window’s folder', async (context) => {
  // Arrange
  const { storage, marks, markedFolder } = await usedStorage(context)
  const next = join(storage, 'next')
  await mkdir(next)
  const window = await devinWindow(context, { storageDirectory: storage })
  try {
    await waitUntil(async () => (await marks()).length > 0, 'the mark', 10_000)

    // Act
    window.changeFolder(next)

    // Assert
    await waitUntil(
      async () => (await markedFolder().catch(() => '')) === next,
      'the mark of the new folder',
      10_000,
    )
  } finally {
    await window.loaded.deactivate()
  }
})

// protects=every closed window leaves a file behind in the folder that each bridge lists.
test('a window that closes takes its mark away', async (context) => {
  // Arrange
  const { storage, marks } = await usedStorage(context)
  const window = await devinWindow(context, { storageDirectory: storage })
  await waitUntil(async () => (await marks()).length > 0, 'the mark', 10_000)

  // Act
  await window.loaded.deactivate()

  // Assert
  assert.deepEqual(await marks(), [])
})
