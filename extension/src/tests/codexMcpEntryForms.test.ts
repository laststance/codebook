import assert from 'node:assert/strict'
import {
  chmod,
  lstat,
  mkdir,
  rename,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  ensureCodexMcpEntry,
  readCodexEntry,
  removeCodexMcpEntry,
} from '../codexMcpEntry'
import { thrownMessage } from '../utils/thrownMessage'

import { createFakeCodex } from './utils/fakeCodexProgram'

const POSIX_ONLY = { skip: process.platform === 'win32' }
// Root reads a file whose mode is 0o000.
const POSIX_NON_ROOT_ONLY = {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}
const SPEC = {
  command: '/usr/bin/node',
  args: ['/launcher.cjs', '/agent', 'codex'],
}

// Value: protects=a learner whose own server codebook is written in another form of TOML: Codebook finds it there too and keeps it, where codex mcp add would overwrite it; fails_when=only the usual table form is recognised and the server counts as missing
test(
  'Codex setup finds a codebook server in every form that TOML allows and keeps it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context)
    const forms = [
      '[mcp_servers]\ncodebook = { command = "mine", args = ["a"] }\n',
      'mcp_servers.codebook.command = "mine"\nmcp_servers.codebook.args = ["a"]\n',
      '["mcp_servers"."codebook"]\r\ncommand = "mine" # my own\r\n# a comment inside\r\nargs = [\r\n  "a",\r\n]',
    ]
    for (const form of forms) {
      await codex.setConfig(form)
      // Act
      const entry = await readCodexEntry(codex.place.configPath)
      const refusal = await ensureCodexMcpEntry(
        codex.program,
        SPEC,
        codex.storageRoot,
        codex.place,
      ).then(() => 'set up', thrownMessage)
      // Assert
      assert.deepEqual(entry, { command: 'mine', args: ['a'] })
      assert.match(refusal, /already has an MCP server named codebook/)
      assert.equal(await codex.config(), form)
    }
    assert.deepEqual(await codex.verbs(), [])
  },
)

// Value: protects=a comment that the learner wrote into Codebook's entry changes nothing about whose entry it is; fails_when=the entry is compared as text and the removal refuses its own entry
test(
  'a comment inside Codebook’s own entry does not make it foreign',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context)
    await ensureCodexMcpEntry(
      codex.program,
      SPEC,
      codex.storageRoot,
      codex.place,
    )
    await codex.setConfig(
      (await codex.config()).replace('args', '# starts Codebook\nargs'),
    )
    // Act
    const removal = await removeCodexMcpEntry(
      codex.program,
      codex.storageRoot,
      codex.place,
    )
    // Assert
    assert.deepEqual(removal, { entry: 'removed', hadPermissions: false })
  },
)

// Value: protects=a config.toml that is a link into the learner's dotfiles: Codebook reads what it leads to, Codex writes there, and the link stays; fails_when=the link counts as a missing file, or is replaced
test(
  'Codex setup works through a config.toml that is a link into dotfiles',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context)
    const { configPath } = codex.place
    const target = join(codex.homeRoot, 'dotfiles', 'codex.toml')
    await codex.setConfig('model = "gpt-6.1"\n', target)
    await mkdir(dirname(configPath), { recursive: true })
    await symlink(target, configPath)
    const run = () =>
      ensureCodexMcpEntry(codex.program, SPEC, codex.storageRoot, codex.place)
    // Act
    const changes = [await run(), await run()]
    // Assert
    assert.deepEqual(changes, ['added', 'current'])
    assert.equal((await lstat(configPath)).isSymbolicLink(), true)
    assert.equal(
      await codex.config(target),
      'model = "gpt-6.1"\n\n[mcp_servers.codebook]\ncommand = "/usr/bin/node"\nargs = ["/launcher.cjs", "/agent", "codex"]\n',
    )
  },
)

// Value: protects=a learner whose config.toml Codex cannot read reads which file and what is wrong, without a line of it (it can hold a token), and no command runs; fails_when=a broken file counts as one without a server, or its text reaches the sentence
test(
  'a config.toml that gives no answer is named with the case and stays as it is',
  POSIX_NON_ROOT_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context)
    const { configPath } = codex.place
    const refusalAfter = async (prepare: () => Promise<void>) => {
      await prepare()
      return ensureCodexMcpEntry(
        codex.program,
        SPEC,
        codex.storageRoot,
        codex.place,
      ).then(() => 'set up', thrownMessage)
    }
    // Act
    const refusals = [
      await refusalAfter(() =>
        codex.setConfig('TOKEN = "not-for-any-sentence" oops\n'),
      ),
      await refusalAfter(() => codex.setConfig('mcp_servers = 5\n')),
      await refusalAfter(() =>
        codex.setConfig('[mcp_servers]\ncodebook = "mine"\n'),
      ),
      await refusalAfter(() =>
        writeFile(
          configPath,
          Buffer.from([0x61, 0x20, 0x3d, 0x22, 0xff, 0x22]),
        ),
      ),
      await refusalAfter(() => truncate(configPath, 4_194_305)),
      await refusalAfter(() => chmod(configPath, 0o000)),
      await refusalAfter(async () => {
        await rename(configPath, `${configPath}.old`)
        await mkdir(configPath)
      }),
    ]
    // Assert
    assert.deepEqual(
      refusals,
      [
        'it is not valid TOML',
        'its mcp_servers is not a table',
        'its mcp_servers.codebook is not a table',
        'it is not UTF-8 text',
        'it is larger than 4 MiB',
        'your account may not read it',
        'it is not a regular file',
      ].map(
        (reason) =>
          `Codebook could not read the configuration of Codex in ${configPath}: ${reason}. Codebook left the file as it is. Once Codex can read it, run the command again.`,
      ),
    )
    assert.deepEqual(await codex.verbs(), [])
  },
)

// Value: protects=a broken config.toml of a learner for whom Codebook never added anything does not hold up the removal of the skill; fails_when=the removal refuses over a file in which nothing of Codebook's can stand
test(
  'Codex removal finds nothing of Codebook’s in a broken config.toml it never wrote to',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createFakeCodex(context)
    await codex.setConfig('oops\n')
    // Act
    const removal = await removeCodexMcpEntry(
      codex.program,
      codex.storageRoot,
      codex.place,
    )
    // Assert
    assert.deepEqual(removal, { entry: 'not-installed' })
  },
)
