import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { test } from 'node:test'

import { ensureCodexMcpEntry, removeCodexMcpEntry } from '../codexMcpEntry'

import { createFakeCodex } from './utils/fakeCodexProgram'

const POSIX_ONLY = { skip: process.platform === 'win32' }
const OLD_ENTRY = {
  command: '/old/node',
  args: ['/launcher.cjs', '/agent', 'codex'],
}
const SPEC = {
  command: '/usr/bin/node',
  args: ['/launcher.cjs', '/agent', 'codex'],
}
const OLD_TEXT =
  '[mcp_servers.codebook]\ncommand = "/old/node"\nargs = ["/launcher.cjs", "/agent", "codex"]\n'
const NEW_TEXT =
  '[mcp_servers.codebook]\ncommand = "/usr/bin/node"\nargs = ["/launcher.cjs", "/agent", "codex"]\n'

for (const { when, record, config, change, verbs } of [
  {
    when: 'before Codex wrote the first entry',
    record: { pending: SPEC },
    config: 'model = "gpt-6.1"\n',
    change: 'added',
    verbs: ['add'],
  },
  {
    when: 'after Codex wrote the first entry',
    record: { pending: SPEC },
    config: NEW_TEXT,
    change: 'current',
    verbs: [],
  },
  {
    when: 'before Codex wrote the renewed entry',
    record: { table: OLD_ENTRY, pending: SPEC },
    config: OLD_TEXT,
    change: 'renewed',
    verbs: ['add'],
  },
  {
    when: 'after Codex wrote the renewed entry',
    record: { table: OLD_ENTRY, pending: SPEC },
    config: NEW_TEXT,
    change: 'current',
    verbs: [],
  },
])
  // Value: protects=a learner whose window closed in the middle of a setup: the next run finishes it, and the entry is Codebook's, so the removal takes it away; fails_when=the entry that Codebook had written counts as the learner's own and stays for good, or an entry of the old Node counts as foreign; seam=the record as the stopped setup left it
  test(
    `a Codex setup that stopped ${when} is finished by the next one, which owns the entry`,
    POSIX_ONLY,
    async (context) => {
      // Arrange
      const codex = await createFakeCodex(context)
      await codex.setConfig(config)
      await mkdir(dirname(codex.recordPath))
      await writeFile(
        codex.recordPath,
        JSON.stringify({ [codex.place.configPath]: record }),
      )
      // Act
      const finished = await ensureCodexMcpEntry(
        codex.program,
        SPEC,
        codex.storageRoot,
        codex.place,
      )
      const verbsOfSetUp = await codex.verbs()
      const written = await codex.record()
      const removal = await removeCodexMcpEntry(
        codex.program,
        codex.storageRoot,
        codex.place,
      )
      // Assert
      assert.equal(finished, change)
      assert.deepEqual(verbsOfSetUp, verbs)
      assert.deepEqual(written, {
        [codex.place.configPath]: { table: SPEC },
      })
      assert.deepEqual(removal, { entry: 'removed', hadPermissions: false })
      assert.doesNotMatch(await codex.config(), /codebook/)
    },
  )
