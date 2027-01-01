import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { openedProjectAt } from '../projectLibrary/openedProject'
import { citesFilesOf } from '../projectLibrary/savedTraces'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { nodeServerHistoryHeader } from './utils/nodeServerHistoryFixture'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { removeTestFolder } from './utils/removeTestFolder'

/** The opened project with one source file in a repository of its own, and a library to put saved files into. */
async function projectAndLibrary(context: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-traces-')))
  context.after(() => removeTestFolder(root))
  const shop = join(root, 'shop'),
    library = join(root, 'library')
  const git = (...gitArguments: string[]): string =>
    execFileSync('git', gitArguments, {
      cwd: shop,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: root,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Ada',
        GIT_AUTHOR_EMAIL: 'ada@example.invalid',
        GIT_COMMITTER_NAME: 'Ada',
        GIT_COMMITTER_EMAIL: 'ada@example.invalid',
      },
    }).trim()
  await mkdir(join(shop, 'src'), { recursive: true })
  await writeFile(join(shop, 'src', 'cart.js'), 'the text of today\n')
  git('init', '--quiet')
  git('add', '.')
  git('commit', '--quiet', '-m', 'the shop')
  /** Writes a saved file that was last changed on a day of 2026. */
  const save = async (
    name: string,
    content: unknown,
    day = '01',
  ): Promise<void> => {
    const path = join(library, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify(content))
    const at = new Date(`2026-06-${day}T00:00:00.000Z`)
    await utimes(path, at, at)
  }
  return {
    save,
    head: git('rev-parse', 'HEAD'),
    isCited: async () => citesFilesOf(library, await openedProjectAt(shop)),
  }
}

/** An article that cites a file with a text. */
const articleOn = (path: string, text: string): unknown => ({
  nodes: [{ anchors: [{ path, hash: sha256(text) }] }],
})

/** The header of a server's replay that ran at a commit and cites `src/cart.js` with a text that was changed since. */
const serverHeaderAt = (revision: string, path = 'src/cart.js'): unknown => ({
  formatVersion: 1,
  ...nodeServerHistoryHeader('a'.repeat(64)),
  repositoryRevision: { revision, dirty: false },
  sourceHashes: [{ path, hash: sha256('the text that ran\n') }],
})

// Protects: the replays of a server, a script or a program of a project that was worked on since: no cited file has the text that ran any more.
test('a replay that ran at a commit of this repository leads to it while a file it cites still stands there', async (context) => {
  // Arrange
  const { save, head, isCited } = await projectAndLibrary(context)
  await save('node-servers.v1/a_b/header.json', serverHeaderAt(head))

  // Act and Assert
  assert.equal(await isCited(), true)
})

// Protects: a question about another application of the same repository, which has the commit but not the file.
test('a commit alone does not lead to a project that has none of the cited files', async (context) => {
  // Arrange
  const { save, head, isCited } = await projectAndLibrary(context)
  await save(
    'node-servers.v1/a_b/header.json',
    serverHeaderAt(head, 'src/another-application.js'),
  )

  // Act and Assert
  assert.equal(await isCited(), false)
})

// Protects: a question about every project with a file of that name, from a repository that is another one.
test('a file of the same name alone does not lead to a project', async (context) => {
  // Arrange
  const { save, isCited } = await projectAndLibrary(context)
  await save('node-servers.v1/a_b/header.json', serverHeaderAt('b'.repeat(40)))

  // Act and Assert
  assert.equal(await isCited(), false)
})

// Protects: the build of Codebook in the header of a JavaScript test being taken for a commit of the learner's project.
test('the replay of a JavaScript test leads to a project by the text that ran, not by the build in its header', async (context) => {
  // Arrange: whoever builds Codebook opens its repository, which has that commit.
  const { save, head, isCited } = await projectAndLibrary(context)
  const header = nodeTestHistoryHeader('a'.repeat(64))
  const headerCiting = (text: string): unknown => ({
    formatVersion: 1,
    ...header,
    sourceBuild: { ...header.sourceBuild, revision: head },
    configuration: {
      ...header.configuration,
      source: {
        ...header.configuration.source,
        path: 'src/cart.js',
        hash: sha256(text),
      },
    },
  })

  // Act
  await save('node-tests.v1/a_b/header.json', headerCiting('another text\n'))
  const byBuild = await isCited()
  await save(
    'node-tests.v1/a_b/header.json',
    headerCiting('the text of today\n'),
  )
  const byText = await isCited()

  // Assert
  assert.equal(byBuild, false)
  assert.equal(byText, true)
})

// Protects: a library of hundreds of articles being read as a whole, or its oldest articles deciding.
test('the five newest articles are compared, those in the folder for later ones too', async (context) => {
  // Arrange: five articles on a text that is gone, and an older one and a newer one on the text of today.
  const { save, isCited } = await projectAndLibrary(context)
  for (const day of ['11', '12', '13', '14', '15'])
    await save(
      `gone-${day}.book.v2.json`,
      articleOn('src/cart.js', 'the text that ran\n'),
      day,
    )
  const today = articleOn('src/cart.js', 'the text of today\n')

  // Act
  await save('older.book.v2.json', today, '10')
  const byTheOldest = await isCited()
  await save('books/later.book.v2.json', today, '20')
  const byTheNewest = await isCited()

  // Assert
  assert.equal(byTheOldest, false)
  assert.equal(byTheNewest, true)
})
