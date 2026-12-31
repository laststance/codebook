import assert from 'node:assert/strict'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  codexConfigPath,
  ensureCodexMcpEntry,
  removeCodexMcpEntry,
} from '../codexMcpEntry'
import { thrownMessage } from '../utils/thrownMessage'

import { createFakeCodex } from './utils/fakeCodexProgram'

const POSIX_ONLY = { skip: process.platform === 'win32' }
const SPEC = {
  command: '/usr/bin/node',
  args: ['/launcher.cjs', '/agent', 'codex'],
}

// Value: protects=Codebook looks at the file that Codex uses, by the same rules: an empty CODEX_HOME is none, and a relative one starts at the home folder, where Codebook runs the commands; fails_when=Codebook reads one file and Codex writes another
test(
  'the configuration of Codex stands where CODEX_HOME says, else in .codex of the home folder',
  POSIX_ONLY,
  () => {
    // Act
    const paths = [undefined, '', '/data/codex', 'my-codex'].map((codexHome) =>
      codexConfigPath(codexHome, '/home/me'),
    )
    // Assert
    assert.deepEqual(paths, [
      '/home/me/.codex/config.toml',
      '/home/me/.codex/config.toml',
      '/data/codex/config.toml',
      '/home/me/my-codex/config.toml',
    ])
  },
)

// Value: protects=a learner who set Codebook up under many CODEX_HOME folders: one more setup keeps what Codebook knows of the others, so the removal still finds each entry; fails_when=the record grows past what Codebook reads back, counts as none, and the next setup writes it anew with its own entry alone
test(
  'one more Codex setup keeps the records of sixty earlier CODEX_HOME folders',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context)
    const earlier = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [
        `/homes/${index}/config.toml`,
        {
          table: {
            command: '/usr/bin/node',
            args: [`/${'long-folder/'.repeat(20)}launcher.cjs`],
          },
        },
      ]),
    )
    await mkdir(dirname(codex.recordPath))
    await writeFile(codex.recordPath, JSON.stringify(earlier))
    // Act
    const change = await ensureCodexMcpEntry(
      codex.program,
      SPEC,
      codex.storageRoot,
      codex.place,
    )
    // Assert
    assert.equal(change, 'added')
    assert.deepEqual(await codex.record(), {
      ...earlier,
      [codex.place.configPath]: {
        table: {
          command: '/usr/bin/node',
          args: ['/launcher.cjs', '/agent', 'codex'],
        },
      },
    })
  },
)

// Value: protects=a learner whose CODEX_HOME names a folder that is not there: Codex makes only its usual folder, so they read what to do instead of a failed command; fails_when=the setup makes the folder, writes to ~/.codex, or runs the command
test(
  'Codex setup refuses a CODEX_HOME without a folder and names it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context, 'no-such-folder')
    // Act
    const refusal = await ensureCodexMcpEntry(
      codex.program,
      SPEC,
      codex.storageRoot,
      codex.place,
    ).then(() => 'set up', thrownMessage)
    // Assert
    assert.equal(
      refusal,
      `CODEX_HOME names ${join(codex.directory, 'no-such-folder')}, which is no folder, so Codex keeps no configuration there. Make that folder or take CODEX_HOME out of the environment of VS Code, restart VS Code, then run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(await codex.verbs(), [])
  },
)

// Value: protects=a learner who changed CODEX_HOME between two setups: Codebook knows both entries, and one removal takes both away, each through its own file; fails_when=the second setup forgets the first entry, which then stays in a file nobody looks at, or a command changes the wrong file
test(
  'Codex removal takes away the entries of both configurations after CODEX_HOME changed',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context, 'second home')
    const usual = {
      ...codex.place,
      configPath: codexConfigPath(undefined, codex.homeRoot),
    }
    await mkdir(dirname(codex.place.configPath))
    const setUp = (place: typeof usual) =>
      ensureCodexMcpEntry(codex.program, SPEC, codex.storageRoot, place)
    await codex.setConfig('model = "first"\n', usual.configPath)
    await codex.setConfig('model = "second"\n')
    // Act
    const changes = [await setUp(usual), await setUp(codex.place)]
    const removal = await removeCodexMcpEntry(
      codex.program,
      codex.storageRoot,
      codex.place,
    )
    // Assert
    assert.deepEqual(changes, ['added', 'added'])
    assert.deepEqual(removal, { entry: 'removed', hadPermissions: false })
    assert.equal(await codex.config(usual.configPath), 'model = "first"\n')
    assert.equal(await codex.config(), 'model = "second"\n')
    assert.equal(await codex.record(), undefined)
    assert.deepEqual(
      (await codex.allCalls()).map(({ codexHome }) => codexHome),
      [
        undefined,
        dirname(codex.place.configPath),
        dirname(codex.place.configPath),
        undefined,
      ],
    )
  },
)

// Value: protects=a learner whose CODEX_HOME is a link to ~/.codex and who runs the removal in a window without it: that is one file with one entry of Codebook's, so the removal takes it away and says so; fails_when=the entry is known by the spelling of the path, so the removal calls it the learner's and then removes it all the same, or a folder that Codex only made with the entry counts as another one afterwards
test(
  'Codex removal knows its entry again when the same folder is reached by another name',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context, 'link to codex')
    const usual = {
      ...codex.place,
      configPath: codexConfigPath(undefined, codex.homeRoot),
    }
    const run = (place: typeof usual) =>
      ensureCodexMcpEntry(codex.program, SPEC, codex.storageRoot, place)
    const remove = () =>
      removeCodexMcpEntry(codex.program, codex.storageRoot, usual)
    // Act: the first setup makes ~/.codex, the second one goes through the link
    const first = await run(usual)
    const madeByCodex = await remove()
    await symlink(dirname(usual.configPath), dirname(codex.place.configPath))
    const throughLink = await run(codex.place)
    const removal = await remove()
    // Assert
    assert.deepEqual([first, throughLink], ['added', 'added'])
    assert.deepEqual(madeByCodex, { entry: 'removed', hadPermissions: false })
    assert.deepEqual(removal, { entry: 'removed', hadPermissions: false })
    assert.doesNotMatch(await codex.config(usual.configPath), /codebook/)
    assert.equal(await codex.record(), undefined)
  },
)

// Value: protects=one configuration that Codebook has to leave alone does not keep the entry of the other: the learner reads both outcomes; fails_when=the first refusal ends the removal, or the removed entry is not told
test(
  'Codex removal goes on after a refusal and says which entry was removed',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context, 'second')
    const usual = {
      ...codex.place,
      configPath: codexConfigPath(undefined, codex.homeRoot),
    }
    await mkdir(dirname(codex.place.configPath))
    for (const place of [usual, codex.place])
      await ensureCodexMcpEntry(codex.program, SPEC, codex.storageRoot, place)
    await codex.setConfig('[mcp_servers.codebook]\ncommand = "mine"\n')
    // Act
    const refusal = await removeCodexMcpEntry(
      codex.program,
      codex.storageRoot,
      codex.place,
    ).then(() => 'removed', thrownMessage)
    // Assert
    assert.equal(
      refusal,
      `Codebook keeps the MCP server named codebook in ${codex.place.configPath}: it is not the one Codebook added, or it was changed since. If you want it gone, remove it in Codex (gear, MCP servers). Codebook removed its MCP server from another configuration of Codex.`,
    )
    assert.equal(
      await codex.config(),
      '[mcp_servers.codebook]\ncommand = "mine"\n',
    )
  },
)
