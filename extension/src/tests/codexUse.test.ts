import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { setUpCodex } from '../codexSetup'

import { createCodexSetup } from './utils/createCodexSetup'

const POSIX_ONLY = { skip: process.platform === 'win32' }

// Value: protects=a learner whose project or organization puts another server in the place of Codebook's, or turns it off, reads that in the setup of that project; the setup itself is done; fails_when=they are told that Codex is ready while its chat finds no Codebook, a value of the other server's env is shown, or a project without its own server gets a notice
test(
  'Codex setup names the opened projects in which Codex does not use Codebook’s server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    const projectWith = async (name: string, config?: string) => {
      const folder = join(codex.directory, name)
      await mkdir(folder)
      if (config !== undefined)
        await codex.setConfig(config, join(folder, '.codex', 'config.toml'))
      return folder
    }
    const workspaceFolders = [
      await projectWith('plain'),
      await projectWith(
        'other',
        '[mcp_servers.codebook]\ncommand = "theirs"\nenv = { TOKEN = "not-for-any-sentence" }\n',
      ),
      await projectWith('off', '[mcp_servers.codebook]\nenabled = false\n'),
    ]
    // Act
    const { useNotices } = await setUpCodex({
      ...codex.input,
      workspaceFolders,
    })
    // Assert
    assert.deepEqual(useNotices, [
      "In other, Codex uses another MCP server named codebook than Codebook's: the project's .codex/config.toml or settings of your organization name one. Rename or remove that server to let Codex use Codebook's there.",
      "In off, Codebook's MCP server is turned off for Codex by the project's .codex/config.toml or by settings of your organization, so a Codex chat has no Codebook there.",
    ])
  },
)

// Value: protects=a finished setup stays finished when Codex cannot say what it uses; fails_when=a failed question fails the setup, passes for a good answer, or repeats what the program printed
test(
  'Codex setup is done, with a notice, when Codex does not answer which server it uses',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    await codex.fail({ failGet: 'TOKEN = "not-for-any-sentence"' })
    // Act
    const { useNotices } = await setUpCodex({
      ...codex.input,
      workspaceFolders: [codex.directory],
    })
    // Assert
    assert.equal(useNotices.length, 1)
    assert.match(
      useNotices[0]!,
      /^Codebook could not ask Codex whether it uses Codebook's MCP server in codebook-codex-\w+\. If a Codex chat there has no Codebook, look at the servers in Codex \(gear, MCP servers\)\.$/,
    )
    assert.match(await codex.config(), /mcp_servers\.codebook/)
  },
)
