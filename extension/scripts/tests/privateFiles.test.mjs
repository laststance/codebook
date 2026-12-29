import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const PRIVATE_FILES = fileURLToPath(
  new URL('../../../tools/private-files.mjs', import.meta.url),
)
// The stand-in for `gh` is a file that starts by its first line.
const onlyWithScripts = { skip: process.platform === 'win32' }

/** Keeps the assets of one release in a folder, as the private repository does. */
const GITHUB = `#!/usr/bin/env node
const { copyFileSync, existsSync, mkdirSync } = require('node:fs')
const { basename, join } = require('node:path')
const [group, command, ...rest] = process.argv.slice(2)
const after = (name) => rest[rest.indexOf(name) + 1]
const release = join(__dirname, 'release')
if (group === 'repo') console.log(process.env.STAND_IN_PRIVATE ?? 'true')
else if (command === 'list') console.log(existsSync(release) ? 'checkout-files' : '')
else if (command === 'create') mkdirSync(release)
else if (command === 'upload') copyFileSync(rest[1], join(release, basename(rest[1])))
else if (command === 'download') copyFileSync(join(release, after('--pattern')), join(after('--dir'), after('--pattern')))
`

/**
 * Makes a folder with a stand-in for `gh` and two empty checkouts beside it.
 * @param context - The test, which removes the folder.
 * @returns The folder, and `run`, which starts the script in a checkout.
 */
async function checkoutsOf(context) {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-private-'))
  context.after(() => rm(folder, { recursive: true, force: true }))
  await writeFile(join(folder, 'gh'), GITHUB)
  await chmod(join(folder, 'gh'), 0o755)
  for (const name of ['old', 'new'])
    execFileSync('git', ['init', '-q', join(folder, name)])
  return {
    folder,
    run: (checkout, args, environment = {}) =>
      new Promise((resolve) => {
        execFile(
          process.execPath,
          [PRIVATE_FILES, ...args],
          {
            cwd: join(folder, checkout),
            env: {
              ...process.env,
              ...environment,
              PATH: [folder, dirname(process.execPath), process.env.PATH].join(
                delimiter,
              ),
            },
            timeout: 50_000,
          },
          (error, stdout, stderr) =>
            resolve({ code: error?.code ?? 0, stdout, stderr }),
        )
      }),
  }
}

// Value: protects=notes and settings that stand in no commit when a checkout is deleted; fails_when=a new clone lacks them, or a restore writes over what was changed there since; no_claim=GitHub's own transfer
test(
  'a new clone gets the notes of the deleted one and keeps its own',
  onlyWithScripts,
  async (context) => {
    // Arrange
    const { folder, run } = await checkoutsOf(context)
    await mkdir(join(folder, 'old/.gstack/tmp/c1'), { recursive: true })
    await writeFile(join(folder, 'old/.gstack/tmp/c1/design.md'), 'the door')
    await writeFile(join(folder, 'old/.gstack/tmp/state.md'), 'old state')
    await mkdir(join(folder, 'new/.gstack/tmp'), { recursive: true })
    await writeFile(join(folder, 'new/.gstack/tmp/state.md'), 'new state')

    // Act
    const saved = await run('old', ['save'])
    await rm(join(folder, 'old'), { recursive: true })
    const restored = await run('new', ['restore', 'notes'])

    // Assert
    assert.equal(saved.code, 0, saved.stderr)
    assert.equal(restored.code, 0, restored.stderr)
    assert.equal(
      await readFile(join(folder, 'new/.gstack/tmp/c1/design.md'), 'utf8'),
      'the door',
    )
    assert.equal(
      await readFile(join(folder, 'new/.gstack/tmp/state.md'), 'utf8'),
      'new state',
    )
  },
)

// Value: protects=the credentials of the QA machines, to which a folder of the notes links; fails_when=that folder is packed; no_claim=credentials that somebody writes into a note
test(
  'the folder that links to the machines credentials is not saved',
  onlyWithScripts,
  async (context) => {
    // Arrange
    const { folder, run } = await checkoutsOf(context)
    await mkdir(join(folder, 'old/.gstack/tmp/c1/cuahome'), { recursive: true })
    await symlink('/nowhere', join(folder, 'old/.gstack/tmp/c1/cuahome/keys'))
    await writeFile(join(folder, 'old/.gstack/tmp/c1/plan.md'), 'a plan')

    // Act
    await run('old', ['save', 'notes'])
    await run('new', ['restore', 'notes'])

    // Assert
    assert.deepEqual(await readdir(join(folder, 'new/.gstack/tmp/c1')), [
      'plan.md',
    ])
  },
)

// Value: protects=private notes and evidence from a repository that everybody can read; fails_when=anything is uploaded there; no_claim=a repository that is made public later
test(
  'nothing is saved into a repository that is not private',
  onlyWithScripts,
  async (context) => {
    // Arrange
    const { folder, run } = await checkoutsOf(context)
    await mkdir(join(folder, 'old/.gstack/tmp'), { recursive: true })
    await writeFile(join(folder, 'old/.gstack/tmp/state.md'), 'state')

    // Act
    const saved = await run('old', ['save'], { STAND_IN_PRIVATE: 'false' })

    // Assert
    assert.notEqual(saved.code, 0)
    assert.match(saved.stderr, /is not private/)
    assert.deepEqual((await readdir(folder)).sort(), ['gh', 'new', 'old'])
  },
)
