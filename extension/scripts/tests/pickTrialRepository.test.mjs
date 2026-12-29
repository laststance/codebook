import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  chmod,
  copyFile,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const PICKER = fileURLToPath(
  new URL('../../../tools/trial-repositories/pick.mjs', import.meta.url),
)
// The stand-in for `gh` is a file that starts by its first line.
const onlyWithScripts = { skip: process.platform === 'win32' }

/**
 * Sets up a picker with a ledger of its own and a stand-in for `gh`.
 * @param context - The test, which removes the folder.
 * @param gh - What the stand-in does with the asked address, as JavaScript that may use `address`.
 * @returns `draw`, which runs the picker for one use and further arguments, and `ledger`, which reads what it wrote.
 */
async function pickerOf(context, gh) {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-pick-'))
  context.after(() => rm(folder, { recursive: true, force: true }))
  await copyFile(PICKER, join(folder, 'pick.mjs'))
  await writeFile(
    join(folder, 'used.json'),
    JSON.stringify({ forbidden: ['shop/closed'], used: [] }),
  )
  await writeFile(
    join(folder, 'gh'),
    `#!/usr/bin/env node\nconst address = process.argv[3]\n${gh}\n`,
  )
  await chmod(join(folder, 'gh'), 0o755)
  const environment = {
    ...process.env,
    PATH: [folder, dirname(process.execPath), process.env.PATH].join(delimiter),
  }
  return {
    folder,
    draw: (use, ...further) =>
      new Promise((resolve) => {
        execFile(
          process.execPath,
          [
            join(folder, 'pick.mjs'),
            ...['--language', 'Go', '--cycle', '1', '--use', use, ...further],
          ],
          { env: environment, timeout: 50_000 },
          (error, stdout, stderr) =>
            resolve({ code: error?.code ?? 0, stdout, stderr }),
        )
      }),
    ledger: async () =>
      JSON.parse(await readFile(join(folder, 'used.json'), 'utf8')),
  }
}

/** Answers every search with one of 1,000 repositories by its place, and every other address with a commit. */
const GITHUB = `
const place = /[?&]page=(\\d+)/.exec(address)?.[1]
console.log(JSON.stringify(address.startsWith('search/')
  ? { total_count: 1000, items: [{ full_name: 'shop/door-' + place, license: { key: 'mit' }, default_branch: 'main', stargazers_count: 200 }] }
  : { sha: 'a'.repeat(40) }))`

// Value: protects=each repository serves one trial: what two agents draw at the same moment both stands in the ledger; fails_when=the draw that writes last overwrites the other's entry, or leaves its lock behind; no_claim=GitHub's own answers
test(
  'three draws at once all stand in the ledger',
  onlyWithScripts,
  async (context) => {
    // Arrange
    const picker = await pickerOf(context, GITHUB)

    // Act
    const draws = await Promise.all(
      ['one', 'two', 'three'].map((use) => picker.draw(use)),
    )

    // Assert
    const { used } = await picker.ledger()
    assert.deepEqual(
      draws.map(({ code }) => code),
      [0, 0, 0],
    )
    assert.deepEqual(used.map(({ use }) => use).sort(), ['one', 'three', 'two'])
    assert.deepEqual((await readdir(picker.folder)).sort(), [
      'gh',
      'pick.mjs',
      'used.json',
    ])
  },
)

// Value: protects=an agent that is signed out or over the rate limit: it learns that, and does not take the filters for the cause; fails_when=the failure of gh reads as nothing found; no_claim=the wording of gh
test(
  'a draw for which gh fails says what gh said',
  onlyWithScripts,
  async (context) => {
    // Arrange
    const picker = await pickerOf(
      context,
      "console.error('gh: API rate limit exceeded (HTTP 403)'); process.exit(1)",
    )

    // Act
    const { code, stderr } = await picker.draw('one')

    // Assert
    assert.equal(code, 3)
    assert.match(stderr, /API rate limit exceeded/)
    assert.doesNotMatch(stderr, /finds no repository/)
    assert.deepEqual((await picker.ledger()).used, [])
  },
)

// Value: protects=a trial on a large repository: only one with enough files is drawn; fails_when=a small repository passes, or the number is read as 1; no_claim=how many files GitHub lists of a very large one
test(
  'a draw that asks for many files passes over a repository with fewer',
  onlyWithScripts,
  async (context) => {
    // Arrange: every repository but one holds two files of code, and a folder with such a name.
    const picker = await pickerOf(
      context,
      `const place = /[?&]page=(\\d+)/.exec(address)?.[1]
const isLarge = /door-[12]\\//.test(address)
console.log(JSON.stringify(address.startsWith('search/')
  ? { total_count: 2, items: [{ full_name: 'shop/' + (place === '1' ? 'small' : 'door-2'), license: { key: 'mit' }, default_branch: 'main', stargazers_count: 200 }] }
  : address.includes('/git/trees/')
    ? { tree: [{ path: 'README.md', type: 'blob' }, { path: 'folder.go', type: 'tree' }, ...Array.from({ length: isLarge ? 3 : 2 }, (_, index) => ({ path: index + '.go', type: 'blob' }))] }
    : { sha: 'a'.repeat(40) }))`,
    )

    // Act
    const { code, stdout } = await picker.draw(
      'large',
      '--path',
      '\\.go$',
      '--files',
      '3',
    )

    // Assert
    assert.equal(code, 0)
    assert.equal(JSON.parse(stdout).repository, 'shop/door-2')
  },
)

// Value: protects=a draw is used up only on a repository of the kind that is tried; fails_when=an application on an older version of its framework passes, or one without the package does; no_claim=which version its lockfile installs
test(
  'a draw that asks for a package passes over a repository on an older version or without it',
  onlyWithScripts,
  async (context) => {
    // Arrange: only the last of three repositories names a version late enough.
    const picker = await pickerOf(
      context,
      `const place = /[?&]page=(\\d+)/.exec(address)?.[1]
const manifests = { 1: { dependencies: { next: '^12.1.0' } }, 2: { dependencies: { react: '19' } }, 3: { dependencies: { next: '~13.5.2' } } }
const own = /door-(\\d)\\/contents/.exec(address)?.[1]
console.log(JSON.stringify(address.startsWith('search/')
  ? { total_count: 3, items: [{ full_name: 'shop/door-' + place, license: { key: 'mit' }, default_branch: 'main', stargazers_count: 200 }] }
  : own
    ? { content: Buffer.from(JSON.stringify(manifests[own])).toString('base64') }
    : { sha: 'a'.repeat(40) }))`,
    )

    // Act
    const { code } = await picker.draw('one', '--package', 'next>=13.5')

    // Assert
    assert.equal(code, 0)
    assert.deepEqual(
      (await picker.ledger()).used.map(({ repository }) => repository),
      ['shop/door-3'],
    )
  },
)
