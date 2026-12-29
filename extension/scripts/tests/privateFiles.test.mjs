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
const { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } = require('node:fs')
const { basename, join } = require('node:path')
const [group, command, , file] = process.argv.slice(2)
const after = (name) => process.argv[process.argv.indexOf(name) + 1]
const release = join(__dirname, 'release')
if (group === 'repo') console.log(process.env.STAND_IN_PRIVATE ?? 'true')
else if (command === 'list') console.log(existsSync(release) ? 'checkout-files' : '')
else if (command === 'view') console.log(readdirSync(release).join('\\n'))
else if (command === 'create') mkdirSync(release)
else if (command === 'upload') copyFileSync(file, join(release, basename(file)))
else if (command === 'delete-asset') rmSync(join(release, file))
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
            resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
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

// Value: protects=the only copy of notes and evidence: a clone that never restored them cannot replace it by its few files; fails_when=the poorer save goes through without a word; no_claim=a file whose content was emptied
test(
  'a clone that lacks saved files cannot replace the save, unless it is told to',
  onlyWithScripts,
  async (context) => {
    // Arrange
    const { folder, run } = await checkoutsOf(context)
    await mkdir(join(folder, 'old/artifacts/cycle-0001'), { recursive: true })
    await writeFile(join(folder, 'old/artifacts/cycle-0001/録画.mp4'), 'video')
    await mkdir(join(folder, 'new/artifacts/cycle-0002'), { recursive: true })
    await writeFile(join(folder, 'new/artifacts/cycle-0002/still.png'), 'still')
    await run('old', ['save', 'evidence'])
    const before = await readdir(join(folder, 'release'))

    // Act
    const refused = await run('new', ['save', 'evidence'])
    const after = await readdir(join(folder, 'release'))
    const replaced = await run('new', ['save', 'evidence', '--replace'])

    // Assert
    assert.equal(refused.code, 1)
    assert.match(refused.stderr, /1 files of the last save are not in this/)
    assert.deepEqual(after, before)
    assert.equal(replaced.code, 0, replaced.stderr)
  },
)

// Value: protects=the credentials that a tried application or a tool left among the notes; fails_when=a file made for credentials is packed; no_claim=a credential inside another file
test(
  'files made for credentials are not saved',
  onlyWithScripts,
  async (context) => {
    // Arrange
    const { folder, run } = await checkoutsOf(context)
    const notes = join(folder, 'old/.gstack/tmp/c1')
    await mkdir(notes, { recursive: true })
    for (const name of [
      '.env',
      '.env.local',
      '.npmrc',
      'a.connection.json',
      '.env.example',
    ])
      await writeFile(join(notes, name), 'x')

    // Act
    await run('old', ['save', 'notes'])
    await run('new', ['restore', 'notes'])

    // Assert
    assert.deepEqual(await readdir(join(folder, 'new/.gstack/tmp/c1')), [
      '.env.example',
    ])
  },
)

// Value: protects=commits that nobody pushed: whoever saves before a deletion is told of them; fails_when=the save ends as if everything were safe; no_claim=commits that a remote holds
test(
  'a save names the branch that no remote holds',
  onlyWithScripts,
  async (context) => {
    // Arrange
    const { folder, run } = await checkoutsOf(context)
    const git = (...args) =>
      execFileSync('git', ['-C', join(folder, 'old'), ...args])
    git('checkout', '-q', '-b', 'the-door')
    git(
      ...['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid'],
      ...['commit', '-q', '--allow-empty', '-m', 'a door'],
    )

    // Act
    const saved = await run('old', ['save'])

    // Assert
    assert.equal(saved.code, 0, saved.stderr)
    assert.match(saved.stdout, /only here: branch the-door, 1 commits/)
  },
)
