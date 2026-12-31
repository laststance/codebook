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

/** A server that the learner turned off by comments, as it stands above Codebook's entry after the setup. */
const COMMENTED_OUT_SERVER = `# [mcp_servers.docs]
# command = "docs"
# env = { TOKEN = "not-for-any-sentence" }
`
const ENTRY = `[mcp_servers.codebook]
command = "/usr/bin/node"
args = ["/launcher.cjs", "/agent", "codex"]
`

/** A permission that the learner gave one of the server's tools in Codex. */
const PERMISSION = `[mcp_servers.codebook.tools.codebook_start]
approval_mode = "approve"
`

for (const { what, config, where, them, moved, hadPermissions, left } of [
  {
    what: 'a server commented out directly above Codebook’s',
    config: `model = "gpt-6.1"\n\n${COMMENTED_OUT_SERVER}\n${ENTRY}`,
    where: 'comments (lines 3 to 5)',
    them: 'them',
    moved: `model = "gpt-6.1"\n\n${ENTRY}${COMMENTED_OUT_SERVER}`,
    hadPermissions: false,
    left: `model = "gpt-6.1"\n${COMMENTED_OUT_SERVER}`,
  },
  {
    what: 'a note inside Codebook’s',
    config: ENTRY.replace('args', '# starts Codebook\nargs'),
    where: 'a comment (line 3)',
    them: 'it',
    moved: `${ENTRY}# starts Codebook\n`,
    hadPermissions: false,
    left: '# starts Codebook\n',
  },
  {
    // The sentence about permissions would send the learner to Codex's own removal, which deletes the comment as well.
    what: 'a note above a permission inside Codebook’s',
    config: `${ENTRY}\n# never ask\n${PERMISSION}`,
    where: 'a comment (line 5)',
    them: 'it',
    moved: `${ENTRY}\n${PERMISSION}# never ask\n`,
    hadPermissions: true,
    left: '# never ask\n',
  },
])
  // Value: protects=a learner's comment lines in config.toml: Codex deletes those directly above a server and inside it when it replaces or removes the server, so Codebook runs no command and says which lines and what to do, and what it says works: once the comments alone were moved, a renewal goes on (or names the permissions it would lose, and then nothing is written), and the removal takes the server with them; the comments are still there after both; fails_when=either command runs while such a comment stands (a server that was commented out is gone with its env line), a comment is quoted in the sentence (it can hold a token), or the way out leads to the same refusal
  test(
    `Codex setup and removal keep ${what}, and go on once it stands at the end of the file`,
    POSIX_ONLY,
    async (context) => {
      // Arrange
      const codex = await createFakeCodex(context)
      const { configPath } = codex.place
      const nextNode = { ...SPEC, command: '/opt/node/bin/node' }
      const setUp = (spec: typeof SPEC) =>
        ensureCodexMcpEntry(codex.program, spec, codex.storageRoot, codex.place)
      const remove = () =>
        removeCodexMcpEntry(codex.program, codex.storageRoot, codex.place)
      await setUp(SPEC)
      await codex.setConfig(config)
      // Act
      const again = await setUp(SPEC)
      const renewal = await setUp(nextNode).then(() => 'renewed', thrownMessage)
      const removal = await remove().then(() => 'removed', thrownMessage)
      // Assert
      const sentence = (command: string): string =>
        `${configPath} has ${where} directly above Codebook's MCP server or inside it, and Codex can delete ${them} when it changes or removes the server, so Codebook changed nothing there. Move ${them} to the end of the file, then run ${command} again.`
      assert.equal(again, 'current')
      assert.equal(renewal, sentence('Codebook: Set Up AI Chat'))
      assert.equal(removal, sentence('Codebook: Remove Managed Codex Setup'))
      assert.equal(await codex.config(), config)
      assert.deepEqual(await codex.verbs(), ['add'])
      // Act: do what the sentences say, and move nothing but the comments
      await codex.setConfig(moved)
      const renewed = await setUp(nextNode).then(() => 'renewed', thrownMessage)
      const removed = await remove()
      // Assert
      assert.equal(
        renewed,
        hadPermissions
          ? `Codebook's MCP server named codebook in ${configPath} runs another Node.js or another storage than this setup wants, and you allowed some of its tools in Codex. A new entry would lose those permissions, so Codebook keeps the old one. Remove the server in Codex (gear, MCP servers), then run Codebook: Set Up AI Chat again; Codex then asks again for the tools you allowed.`
          : 'renewed',
      )
      assert.deepEqual(removed, { entry: 'removed', hadPermissions })
      assert.equal(await codex.config(), left)
      assert.deepEqual(
        await codex.verbs(),
        hadPermissions ? ['add', 'remove'] : ['add', 'add', 'remove'],
      )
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
