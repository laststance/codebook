import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  claudeLauncherPath,
  placeClaudeLauncher,
  type LauncherHost,
} from '../claudeMcpLauncher'
import { CODEX_LAUNCHER_HOST } from '../codexMcpLauncherHost'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { startBridgeClient } from './utils/bridgeClient'
import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32', timeout: 50_000 }
/** The Codex launcher with a short wait for its pointer, for a Codebook that never comes back. */
const IMPATIENT_CODEX_HOST: LauncherHost = {
  ...CODEX_LAUNCHER_HOST,
  pointerWaitMs: 100,
}

/** Makes a storage folder and two installation folders of Codebook, each with a stand-in bridge that says its name to the chat. */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-codex-launcher-'))
  context.after(() => removeTestFolder(directory))
  const storageRoot = join(directory, 'storage')
  await mkdir(storageRoot)
  const bridgeOf = async (version: string): Promise<string> => {
    const path = join(directory, version, 'claudeMcpBridge.js')
    await mkdir(join(directory, version))
    await writeFile(
      path,
      `process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '${version} started with ' + process.argv[3] }) + '\\n')\n`,
    )
    return path
  }
  return {
    directory,
    storageRoot,
    oldBridge: await bridgeOf('old'),
    newBridge: await bridgeOf('new'),
  }
}

/**
 * Starts the Codex launcher of a storage as Codex starts the entry.
 * @param context - The test.
 * @param storageRoot - Codebook's private storage.
 * @param nodeOptions - What Node gets before the launcher; none, as Codex starts it, when left out.
 * @example startLauncher(context, storageRoot).ask('initialize')
 */
const startLauncher = (
  context: { after: (callback: () => void) => void },
  storageRoot: string,
  nodeOptions: string[] = [],
) =>
  startBridgeClient(
    context,
    [
      ...nodeOptions,
      claudeLauncherPath(storageRoot, CODEX_LAUNCHER_HOST),
      join(storageRoot, 'agent'),
      'codex',
    ],
    { cwd: storageRoot, env: { PATH: process.env.PATH } },
  )

/**
 * Makes the calls of a Codex chat that asks why Codebook does not work, and closes the chat.
 * @returns What the handshake says of the server, its tools, the answer of the one tool, and how the process ended.
 * @example (await askWhy(startLauncher(context, storageRoot))).answer // => { isError: true, content: [{ type: 'text', text: 'Codebook is …' }] }
 */
async function askWhy(codex: ReturnType<typeof startBridgeClient>) {
  const probe = await codex.ask('server/discover')
  const handshake = await codex.initialize()
  const tools = await codex.ask('tools/list')
  const answer = await codex.ask('tools/call', {
    name: 'codebook_status',
    arguments: {},
  })
  codex.closeInput()
  return {
    probeCode: probe.error?.code,
    capabilities: handshake.result?.capabilities,
    tools: tools.result?.tools,
    answer: answer.result,
    exitCode: await codex.exited,
  }
}

// Value: protects=a learner who uninstalled Codebook while its entry stands in Codex's config.toml: Codex shows nobody why a server did not start, so the chat gets one tool whose answer is the sentence with both ways out; fails_when=the launcher ends with a line on stderr that nobody reads, prints a path of this machine, lets Codex keep the one tool for later chats, or stays running after the chat; no_claim=that the chat calls the tool
test(
  'the launcher of a removed Codebook gives a Codex chat one tool that names both ways out, and ends with the chat',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { storageRoot, oldBridge } = await fixture(context)
    await placeClaudeLauncher(storageRoot, oldBridge, IMPATIENT_CODEX_HOST)
    await rm(oldBridge)
    const codex = startLauncher(context, storageRoot)
    // Act
    const heard = await askWhy(codex)
    // Assert
    const sentence =
      'Codebook is no longer installed where this MCP server points; nothing ran. Run Codebook: Set Up AI Chat in VS Code, or remove the server codebook in Codex (gear, MCP servers).'
    assert.deepEqual(heard, {
      // The answer after which Codex goes on with initialize.
      probeCode: -32601,
      capabilities: {
        tools: {},
        experimental: { 'codex/tool-catalog-cache': { cacheable: false } },
      },
      tools: [
        {
          name: 'codebook_status',
          description: `Codebook cannot serve this chat, so this is the only tool for now. ${sentence}`,
          inputSchema: { type: 'object', properties: {} },
          // Without them Codex asks the learner to allow a call that only reads one sentence.
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            openWorldHint: false,
          },
        },
      ],
      answer: { isError: true, content: [{ type: 'text', text: sentence }] },
      exitCode: 0,
    })
    assert.equal(codex.readStderr(), `${sentence}\n`)
  },
)

/** Source of a preload that writes a file once the launcher looked for a bridge that is gone. */
const markMissingBridge = (bridge: string, mark: string): string =>
  `const fs = require('node:fs')
const look = fs.statSync
fs.statSync = (path, ...rest) => {
  try {
    return look(path, ...rest)
  } catch (error) {
    if (path === ${JSON.stringify(bridge)}) fs.writeFileSync(${JSON.stringify(mark)}, '')
    throw error
  }
}
`

// Value: protects=a Codex chat that VS Code restores right after an update of Codebook: the pointer still names the removed version for a moment, and the chat gets the new version's bridge with the entry's arguments; fails_when=the launcher says that Codebook is gone at its first look
test(
  'the launcher waits for the bridge of an updated Codebook while the window loads',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { directory, storageRoot, oldBridge, newBridge } =
      await fixture(context)
    const preload = join(directory, 'mark-missing-bridge.cjs')
    const mark = join(directory, 'looked')
    await writeFile(preload, markMissingBridge(oldBridge, mark))
    await placeClaudeLauncher(storageRoot, oldBridge, CODEX_LAUNCHER_HOST)
    await rm(oldBridge)
    const codex = startLauncher(context, storageRoot, ['--require', preload])
    // Only a launcher that found nothing at its first look has to wait.
    await waitUntil(
      () =>
        access(mark).then(
          () => true,
          () => false,
        ),
      'the launcher to look for the removed bridge',
      20_000,
    )
    // Act
    await placeClaudeLauncher(storageRoot, newBridge, CODEX_LAUNCHER_HOST)
    // A launcher that gave up serves its sentence until the chat closes its side.
    codex.closeInput()
    const exitCode = await codex.exited
    // Assert
    assert.deepEqual(
      codex.messages().map(({ method }) => method),
      ['new started with codex'],
    )
    assert.equal(exitCode, 0)
  },
)

// Value: protects=a Codex learner whose Codebook installation is broken reads where to reinstall it: in VS Code, not "in Codex"; fails_when=Node's own report with this machine's folders goes out, the chat gets no answer, or the sentence names the wrong program
test(
  'a bridge that cannot load is told to a Codex chat with the way to reinstall Codebook in VS Code',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const { storageRoot, oldBridge } = await fixture(context)
    await writeFile(oldBridge, "require('./a-module-that-is-gone')\n")
    await placeClaudeLauncher(storageRoot, oldBridge, CODEX_LAUNCHER_HOST)
    // Act
    const heard = await askWhy(startLauncher(context, storageRoot))
    // Assert
    assert.deepEqual(heard.answer, {
      isError: true,
      content: [
        {
          type: 'text',
          text: "Codebook's Codex bridge could not load; nothing ran. Reinstall or update Codebook in VS Code, then reload the window.",
        },
      ],
    })
    assert.equal(heard.exitCode, 0)
  },
)
