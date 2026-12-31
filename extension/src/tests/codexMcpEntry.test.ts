import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import type * as CodexMcpEntryModule from '../codexMcpEntry'
import { ensureCodexMcpEntry, removeCodexMcpEntry } from '../codexMcpEntry'
import * as atomicPrivateBytes from '../utils/atomicPrivateBytes'
import type { StdioEntrySpec } from '../utils/stdioEntry'
import { thrownMessage } from '../utils/thrownMessage'

import { createFakeCodex } from './utils/fakeCodexProgram'
import { loadModule } from './utils/loadModule'

// The stand-in is a script with a first line that names Node.
const POSIX_ONLY = { skip: process.platform === 'win32' }
const SPEC: StdioEntrySpec = {
  command: '/usr/bin/node',
  args: ['/storage dir/codex-mcp/launcher.cjs', '/storage dir/agent', 'codex'],
}
const NEXT_NODE_SPEC: StdioEntrySpec = {
  ...SPEC,
  command: '/opt/node/bin/node',
}
/** The entry of {@link SPEC} as Codex writes it. */
const ENTRY = `[mcp_servers.codebook]
command = "/usr/bin/node"
args = ["/storage dir/codex-mcp/launcher.cjs", "/storage dir/agent", "codex"]
`
/** The two ways in which Codex keeps a permission beside the entry: for the whole server, and what "Always allow" writes for one tool. */
const PERMISSION = `default_tools_approval_mode = "approve"

[mcp_servers.codebook.tools.codebook_start]
approval_mode = "approve"
`
/** Settings of the learner's own, with a comment and another server. */
const OWN_SETTINGS = `# my settings
model = "gpt-6.1"

[mcp_servers.docs]
command = "docs-server" # keep
env = { TOKEN = "not-for-any-sentence" }
`

/** A stand-in for Codex's program with the setup and the removal of one entry. @example const codex = await fixture(context); await codex.setUp() // => 'added' */
async function fixture(context: TestContext) {
  const codex = await createFakeCodex(context)
  const setUp = (spec = SPEC) =>
    ensureCodexMcpEntry(codex.program, spec, codex.storageRoot, codex.place)
  const remove = () =>
    removeCodexMcpEntry(codex.program, codex.storageRoot, codex.place)
  return {
    ...codex,
    setUp,
    remove,
    refusedSetUp: (spec = SPEC) =>
      setUp(spec).then(() => 'set up', thrownMessage),
    refusedRemoval: () => remove().then(() => 'removed', thrownMessage),
  }
}

// Value: protects=criterion "Setup" of Issue 559: a learner's comments, order and other servers stay, Codebook's server stands beside them, and Codebook knows it as its own; fails_when=another line of config.toml changes, the entry has other arguments, or no record says that it is Codebook's
test(
  'Codex setup adds one server and keeps every other line of config.toml',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    await codex.setConfig(OWN_SETTINGS)
    // Act
    const change = await codex.setUp()
    // Assert
    assert.equal(change, 'added')
    assert.equal(await codex.config(), `${OWN_SETTINGS}\n${ENTRY}`)
    assert.deepEqual(await codex.record(), {
      [codex.place.configPath]: { table: { ...SPEC } },
    })
  },
)

// Value: protects=a learner who runs Set Up AI Chat again: nothing is written, and the permissions they gave Codebook's tools in Codex survive; fails_when=the second setup runs codex mcp add, which drops the permissions, or takes them for a foreign change
test(
  'a second Codex setup writes nothing and keeps the permissions of the tools',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    await codex.setUp()
    await codex.setConfig(ENTRY + PERMISSION)
    // Act
    const change = await codex.setUp()
    // Assert
    assert.equal(change, 'current')
    assert.equal(await codex.config(), ENTRY + PERMISSION)
    assert.deepEqual(await codex.verbs(), ['add'])
  },
)

// Value: protects=an entry that the learner wrote by hand with Codebook's own command: the setup is done, and the removal leaves it, because Codebook did not write it; fails_when=the setup refuses or writes, or the removal takes the learner's entry away
test(
  'Codex setup accepts the same entry written by hand, and the removal keeps it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    await codex.setConfig(ENTRY)
    // Act
    const change = await codex.setUp()
    const refusal = await codex.refusedRemoval()
    // Assert
    assert.equal(change, 'current')
    assert.equal(
      refusal,
      `Codebook keeps the MCP server named codebook in ${codex.place.configPath}: it is not the one Codebook added, or it was changed since. If you want it gone, remove it in Codex (gear, MCP servers).`,
    )
    assert.equal(await codex.config(), ENTRY)
    assert.deepEqual(await codex.verbs(), [])
  },
)

// Value: protects=a learner who updated Node.js: the setup writes Codebook's own entry anew, and the removal still knows it; fails_when=the old Node stays in the entry, or the new entry is no longer Codebook's
test(
  "Codex setup renews Codebook's own entry when Node.js moved, and the removal takes the new one away",
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    await codex.setConfig(OWN_SETTINGS)
    await codex.setUp()
    // Act
    const change = await codex.setUp(NEXT_NODE_SPEC)
    const renewed = await codex.config()
    const removal = await codex.remove()
    // Assert
    assert.equal(change, 'renewed')
    assert.equal(
      renewed,
      `${OWN_SETTINGS}\n${ENTRY.replace('/usr/bin/node', '/opt/node/bin/node')}`,
    )
    assert.deepEqual(removal, { entry: 'removed', hadPermissions: false })
    assert.equal(await codex.config(), OWN_SETTINGS)
    assert.equal(await codex.record(), undefined)
  },
)

// Value: protects=a learner who allowed Codebook's tools for good and then updated Node.js: a new entry would lose the permissions, so they read the way on instead; the removal, which they asked for, takes the entry with its permissions and says so; fails_when=the setup drops the permissions silently, or the removal calls the entry foreign because of them
test(
  'Codex setup keeps an outdated entry with permissions, and the removal takes both away',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    await codex.setUp()
    await codex.setConfig(ENTRY + PERMISSION)
    // Act
    const refusal = await codex.refusedSetUp(NEXT_NODE_SPEC)
    const kept = await codex.config()
    const removal = await codex.remove()
    // Assert
    assert.equal(
      refusal,
      `Codebook's MCP server named codebook in ${codex.place.configPath} runs another Node.js or another storage than this setup wants, and you allowed some of its tools in Codex. A new entry would lose those permissions, so Codebook keeps the old one. Remove the server in Codex (gear, MCP servers), then run Codebook: Set Up AI Chat again; Codex then asks again for the tools you allowed.`,
    )
    assert.equal(kept, ENTRY + PERMISSION)
    assert.deepEqual(removal, { entry: 'removed', hadPermissions: true })
    assert.deepEqual(await codex.verbs(), ['add', 'remove'])
  },
)

// Value: protects=a learner who turned Codebook's server off in Codex: neither command changes that, and each names the way on; after they turned it on again, which leaves enabled = true in the entry, it is still Codebook's; fails_when=codex mcp add turns the server on without asking, or the entry counts as foreign for good after off and on
test(
  'a server that the learner turned off in Codex stays off, and is Codebook’s again once it is on',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    await codex.setUp()
    await codex.setConfig(`${ENTRY}enabled = false\n`)
    // Act
    const setUp = await codex.refusedSetUp()
    const removal = await codex.refusedRemoval()
    const whileOff = await codex.config()
    await codex.setConfig(`${ENTRY}enabled = true\n`)
    const turnedOn = await codex.setUp()
    const removed = await codex.remove()
    // Assert
    assert.equal(
      setUp,
      `Codebook's MCP server named codebook in ${codex.place.configPath} is turned off, and Codebook does not turn it on for you. Turn it on in Codex (gear, MCP servers), then run Codebook: Set Up AI Chat again.`,
    )
    assert.equal(
      removal,
      `Codebook keeps its MCP server named codebook in ${codex.place.configPath}, because you turned it off after Codebook added it. Remove it in Codex (gear, MCP servers), then run Codebook: Remove Managed Codex Setup again.`,
    )
    assert.equal(whileOff, `${ENTRY}enabled = false\n`)
    assert.equal(turnedOn, 'current')
    assert.deepEqual(removed, { entry: 'removed', hadPermissions: false })
  },
)

for (const { what, entry } of [
  {
    what: 'a server of the learner’s own',
    entry: '[mcp_servers.codebook]\ncommand = "my-server"\nargs = []\n',
  },
  {
    what: 'a server behind an address',
    entry: '[mcp_servers.codebook]\nurl = "https://example.com/mcp"\n',
  },
  {
    what: 'Codebook’s entry with a variable added',
    entry: `${ENTRY}env = { DEBUG = "1" }\n`,
  },
  {
    what: 'Codebook’s entry with one tool switched off',
    entry: `${ENTRY}\n[mcp_servers.codebook.tools.codebook_start]\nenabled = false\n`,
  },
])
  // Value: protects=criterion "Foreign entry" of Issue 559: codex mcp add would overwrite the server and mcp remove would delete it, so Codebook runs neither and says what to do; fails_when=any command runs on an entry that is not exactly Codebook's
  test(
    `Codex setup and removal keep ${what} under the name codebook`,
    POSIX_ONLY,
    async (context) => {
      // Arrange
      const codex = await fixture(context)
      await codex.setUp()
      await codex.setConfig(entry)
      // Act
      const setUp = await codex.refusedSetUp()
      const removal = await codex.refusedRemoval()
      // Assert
      assert.equal(
        setUp,
        `${codex.place.configPath} already has an MCP server named codebook that is not the one Codebook added: it is yours, it was changed since, or the Codebook of another VS Code profile added it. Codebook keeps it. To let Codebook set it up, remove that server in Codex (gear, MCP servers), then run Codebook: Set Up AI Chat again.`,
      )
      assert.equal(
        removal,
        `Codebook keeps the MCP server named codebook in ${codex.place.configPath}: it is not the one Codebook added, or it was changed since. If you want it gone, remove it in Codex (gear, MCP servers).`,
      )
      assert.equal(await codex.config(), entry)
      assert.deepEqual(await codex.verbs(), ['add'])
    },
  )

for (const { what, before, meanwhile } of [
  {
    what: 'overwrite a server that appears while it runs',
    before: '',
    meanwhile: '[mcp_servers.codebook]\ncommand = "their-server"\n',
  },
  {
    what: 'delete a comment that the learner saves while it runs',
    before: ENTRY,
    meanwhile: `# mine\n${ENTRY}`,
  },
])
  // Value: protects=what another program or the learner writes into config.toml while Codebook sets up: the second look finds it, so codex mcp add, which would overwrite the server or delete the comment, never runs; fails_when=Codebook decides by its first look alone; no_claim=the moment between that look and Codex's own write, which the README names; seam=the write of the record, which stands between the two looks
  test(`Codex setup does not ${what}`, POSIX_ONLY, async (context) => {
    // Arrange
    const codex = await fixture(context)
    await codex.setUp()
    await codex.setConfig(before)
    const recordBefore = await codex.record()
    const entry = await loadModule<typeof CodexMcpEntryModule>(
      resolve(__dirname, '../codexMcpEntry.js'),
      {
        './utils/atomicPrivateBytes': {
          atomicPrivateBytes: async (path: string, text: string) => {
            await atomicPrivateBytes.atomicPrivateBytes(path, text)
            await codex.setConfig(meanwhile)
          },
        },
      },
      { TextDecoder },
    )
    // Act
    const refusal = await entry
      .ensureCodexMcpEntry(
        codex.program,
        NEXT_NODE_SPEC,
        codex.storageRoot,
        codex.place,
      )
      .then(() => 'set up', thrownMessage)
    // Assert
    assert.equal(
      refusal,
      `${codex.place.configPath} changed while Codebook set up its MCP server, so Codebook wrote nothing there. Run Codebook: Set Up AI Chat again.`,
    )
    assert.equal(await codex.config(), meanwhile)
    assert.deepEqual(await codex.verbs(), ['add'])
    assert.deepEqual(await codex.record(), before ? recordBefore : undefined)
  })

// Value: protects=a server that another program writes over Codebook's in the moment in which Codex adds it: the learner is not sent to a command that replaces that server without a question; fails_when=the read-back says only that Codebook's entry is missing and names codex mcp add as the way on
test(
  'Codex setup that lost to another server under its name keeps that server and says so',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    const theirs = '[mcp_servers.codebook]\ncommand = "their-server"\n'
    await codex.fail({ overwrittenWith: theirs })
    // Act
    const refusal = await codex.refusedSetUp()
    // Assert
    assert.equal(
      refusal,
      `${codex.place.configPath} already has an MCP server named codebook that is not the one Codebook added: it is yours, it was changed since, or the Codebook of another VS Code profile added it. Codebook keeps it. To let Codebook set it up, remove that server in Codex (gear, MCP servers), then run Codebook: Set Up AI Chat again.`,
    )
    assert.equal(await codex.config(), theirs)
    assert.equal(await codex.record(), undefined)
  },
)

// Value: protects=a learner who turns Codebook's server off in the moment in which Codex adds it: the setup is not told as finished, the server stays off, and once it is on again it is Codebook's; fails_when=the read-back looks at the command and the arguments alone, so a server that is off counts as set up and the next removal deletes it as if nobody had turned it off
test(
  'Codex setup whose server is turned off right after it was added says so and still knows it as Codebook’s',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    await codex.fail({ overwrittenWith: `${ENTRY}enabled = false\n` })
    // Act
    const setUp = await codex.refusedSetUp()
    const removal = await codex.refusedRemoval()
    const whileOff = await codex.config()
    await codex.setConfig(`${ENTRY}enabled = true\n`)
    const turnedOn = await codex.setUp()
    const removed = await codex.remove()
    // Assert
    assert.equal(
      setUp,
      `Codebook's MCP server named codebook in ${codex.place.configPath} is turned off, and Codebook does not turn it on for you. Turn it on in Codex (gear, MCP servers), then run Codebook: Set Up AI Chat again.`,
    )
    assert.equal(
      removal,
      `Codebook keeps its MCP server named codebook in ${codex.place.configPath}, because you turned it off after Codebook added it. Remove it in Codex (gear, MCP servers), then run Codebook: Remove Managed Codex Setup again.`,
    )
    assert.equal(whileOff, `${ENTRY}enabled = false\n`)
    assert.equal(turnedOn, 'current')
    assert.deepEqual(removed, { entry: 'removed', hadPermissions: false })
    assert.deepEqual(await codex.verbs(), ['add', 'remove'])
  },
)

// Value: protects=the file decides what a command did: Codex exits 0 where it wrote nothing, and may exit 1 after it wrote; fails_when=an exit code is taken for the result, a record claims an entry that does not stand, or what the program printed (it can quote a line of config.toml) reaches the learner
test(
  'Codex setup believes the file and not the exit code, and repeats nothing the program printed',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const silent = await fixture(context)
    const loud = await fixture(context)
    const written = await fixture(context)
    await silent.fail({ addNothing: 0 })
    await loud.fail({ failWith: 'TOKEN = "not-for-any-sentence"' })
    await written.fail({ failAfterAdd: true })
    // Act
    const silentRefusal = await silent.refusedSetUp()
    const loudRefusal = await loud.refusedSetUp()
    const change = await written.setUp()
    // Assert
    const command = (program: string): string =>
      `\`${program} mcp add codebook -- /usr/bin/node '/storage dir/codex-mcp/launcher.cjs' '/storage dir/agent' codex\``
    assert.equal(
      silentRefusal,
      `Codebook asked Codex to add its MCP server, and ${silent.place.configPath} does not hold it. To see why, run this command yourself in a terminal: ${command(silent.program)}. Then run Codebook: Set Up AI Chat again.`,
    )
    assert.equal(
      loudRefusal,
      `Codebook asked Codex to add its MCP server, and ${loud.place.configPath} does not hold it. To see why, run this command yourself in a terminal: ${command(loud.program)}. Then run Codebook: Set Up AI Chat again.`,
    )
    assert.equal(await silent.record(), undefined)
    assert.equal(change, 'added')
    assert.deepEqual(await written.remove(), {
      entry: 'removed',
      hadPermissions: false,
    })
  },
)

// Value: protects=a newer Codex that writes a key of its own into each entry: the entry is still Codebook's, for the next setup and for the removal; fails_when=the read-back is compared with the two keys of today, so that every setup after an update of Codex refuses
test(
  'a key that a newer Codex adds to the entry by itself belongs to it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    await codex.fail({ addedLine: 'transport = "stdio"' })
    // Act
    const change = await codex.setUp()
    const again = await codex.setUp()
    const removal = await codex.remove()
    // Assert
    assert.deepEqual([change, again], ['added', 'current'])
    assert.deepEqual(removal, { entry: 'removed', hadPermissions: false })
  },
)

// Value: protects=the removal tells only what happened: a server that the learner took out themselves is gone and Codebook forgets it, one that Codex left standing is no success, and nothing set up is nothing; fails_when=a removal is reported that did not happen, or a record stays for an entry that is gone
test(
  'Codex removal reports an entry as removed only when the file no longer holds it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const never = await fixture(context)
    const byHand = await fixture(context)
    const left = await fixture(context)
    await byHand.setUp()
    await byHand.setConfig(OWN_SETTINGS)
    await left.setUp()
    await left.fail({ removeNothing: true })
    // Act
    const nothing = await never.remove()
    const gone = await byHand.remove()
    const refusal = await left.refusedRemoval()
    // Assert
    assert.deepEqual(nothing, { entry: 'not-installed' })
    assert.deepEqual(gone, { entry: 'gone' })
    assert.equal(await byHand.record(), undefined)
    assert.equal(
      refusal,
      `Codebook asked Codex to remove its MCP server, and ${left.place.configPath} still holds one named codebook. To see why, run this command yourself in a terminal: \`${left.program} mcp remove codebook\`. Then run Codebook: Remove Managed Codex Setup again.`,
    )
    assert.equal(await left.config(), ENTRY)
  },
)

// Value: protects=commands that touch no project's configuration and only the file Codebook read; fails_when=a command runs in the opened project, or with a CODEX_HOME that names another folder
test(
  'Codex commands that change the entry run in the home folder',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await fixture(context)
    // Act
    await codex.setUp()
    await codex.remove()
    // Assert
    assert.deepEqual(
      (await codex.allCalls()).map(({ args, cwd, codexHome }) => ({
        verb: args[1],
        isInHome: cwd.endsWith(join('/', 'home')),
        codexHome,
      })),
      [
        { verb: 'add', isInHome: true, codexHome: undefined },
        { verb: 'remove', isInHome: true, codexHome: undefined },
      ],
    )
  },
)
