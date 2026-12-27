import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ExplainerRecord } from './utils/explainerRecords'
import { removeTestFolder } from './utils/removeTestFolder'

/** The skill folder of this checkout; tests run from `dist/tests`. */
const SKILL_FOLDER = join(__dirname, '..', '..', 'skills', 'codebook')

/** The part of the publisher the tests call. */
type Publisher = {
  prepareWikiStage: (paths: {
    projectRoot: string
    outputDirectory: string
  }) => Promise<{ stage: string }>
  publishWiki: (options: {
    projectRoot: string
    outputDirectory: string
    stageDirectory: string
    renderOnly: boolean
  }) => Promise<unknown>
}

/** Runs Git in a folder with a fixed author and time, at which it is another day in UTC, and nothing of the machine's own settings. @returns What it printed, trimmed. */
const git = (folder: string, ...args: string[]): string =>
  execFileSync('git', ['-C', folder, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Sample',
      GIT_AUTHOR_EMAIL: 'sample@example.com',
      GIT_AUTHOR_DATE: '2026-11-02T03:30:00+09:00',
      GIT_COMMITTER_NAME: 'Sample',
      GIT_COMMITTER_EMAIL: 'sample@example.com',
      GIT_COMMITTER_DATE: '2026-11-02T03:30:00+09:00',
    },
  }).trim()

/** Writes files into a folder and commits all of it. @returns The commit's hash. */
async function commitFiles(
  folder: string,
  files: Record<string, string>,
): Promise<string> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), text)
  }
  git(folder, 'add', '--all')
  git(folder, 'commit', '--quiet', '--message', 'Sample')
  return git(folder, 'rev-parse', 'HEAD')
}

/** Makes an empty repository that is removed when the test ends. @returns Its folder. */
async function newRepository(context: TestContext): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-earlier-versions-')),
  )
  context.after(() => removeTestFolder(folder))
  git(folder, 'init', '--quiet', '--initial-branch=main')
  return folder
}

/** A Before / After Toggle of the first lines of a file. */
const toggleOf = (
  commit: string,
  path: string,
  more: Record<string, unknown> = {},
): ExplainerRecord => ({
  id: 'change',
  kind: 'before-after-toggle',
  title: 'What the limit was',
  point: 'The limit doubled.',
  commit,
  code: { path, line: 1, endLine: 2 },
  before: 'Ten at most.',
  after: 'Twenty at most.',
  ...more,
})

/**
 * Renders the preview of a Wiki of one page with the real publisher, which reads earlier versions from the project's Git.
 * Called by the tests of this file.
 * @param projectRoot - The project; every named file of it is indexed.
 * @param paths - The files to index.
 * @param record - The page's figure.
 * @param excludedPaths - What the Wiki leaves out.
 * @returns The page, or the refusal's sentence.
 */
async function previewOf(
  projectRoot: string,
  paths: readonly string[],
  record: ExplainerRecord,
  excludedPaths: readonly string[] = [],
): Promise<string> {
  const { prepareWikiStage, publishWiki } = (await import(
    pathToFileURL(join(SKILL_FOLDER, 'publish-wiki.mjs')).href
  )) as Publisher
  const outputDirectory = join(projectRoot, '.codebook', 'wiki')
  const { stage } = await prepareWikiStage({ projectRoot, outputDirectory })
  const includedSources = await Promise.all(
    paths.map(async (path) => ({
      path,
      sha256: createHash('sha256')
        .update(await readFile(join(projectRoot, path)))
        .digest('hex'),
    })),
  )
  const manifest = {
    schemaVersion: 1,
    readerVersion: 2,
    repositoryRoot: projectRoot,
    generated: { at: '2026-12-26T00:00:00Z' },
    excludedPaths,
    assets: [],
    includedSources,
    pages: [
      {
        path: 'index.html',
        title: 'The limit',
        section: 'Guide',
        sources: paths.map((path) => ({ path, line: 1 })),
        outline: [],
        contentHtml: `<p>About the limit.</p><figure data-codebook-explainer="${record.id}"></figure>`,
        explainers: { version: 3, records: [record] },
      },
    ],
  }
  await writeFile(join(stage, 'codebook-wiki.json'), JSON.stringify(manifest))
  try {
    await publishWiki({
      projectRoot,
      outputDirectory,
      stageDirectory: stage,
      renderOnly: true,
    })
    return await readFile(join(stage, 'index.html'), 'utf8')
  } catch (error) {
    return (error as Error).message
  }
}

const BEFORE = 'export const LIMIT = 10\nexport const NAME = 1\n'
const NOW = 'export const LIMIT = 20\nexport const NAME = 1\n'

// Value: protects=the reader who sees what a line was: it comes from the repository's own history; fails_when=the earlier text is not that of the commit, or the commit's day is not the one it was made on; why_new=Cycle 0211 (the publisher reads history for the first time); seam=none (a real repository and the real publisher)
test('a figure shows a file as it stood in the named commit, also below the repository’s root and with a change that is not committed yet', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const commit = await commitFiles(repository, { 'app/src/limit.ts': BEFORE })
  await writeFile(join(repository, 'app/src/limit.ts'), NOW)

  // Act
  const page = await previewOf(
    join(repository, 'app'),
    ['src/limit.ts'],
    toggleOf(commit.slice(0, 8), 'src/limit.ts'),
  )

  // Assert
  assert.match(page, /<del [^>]*>export const LIMIT = 10\n<\/del>/)
  assert.match(page, /<ins [^>]*>export const LIMIT = 20\n<\/ins>/)
  assert.ok(page.includes(` at ${commit.slice(0, 10)}, 2026-11-02<`))
  assert.doesNotMatch(page, /on another branch/)
})

// Value: protects=the reader from a “before” that never came before, and the chat, which learns what is wrong; fails_when=a hash nobody has, an ambiguous one, a commit that is later than the checkout, or a file that is new is drawn or refused without its reason; why_new=Cycle 0211; seam=none
test('a commit that is not there, one that is later than the checkout and a file that is new are refused with their reason', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const first = await commitFiles(repository, { 'src/limit.ts': BEFORE })
  const second = await commitFiles(repository, { 'src/limit.ts': NOW })
  await commitFiles(repository, { 'src/new.ts': NOW })

  // Act
  const unknown = await previewOf(
    repository,
    ['src/limit.ts'],
    toggleOf('0123456789abcdef', 'src/limit.ts'),
  )
  const isNew = await previewOf(
    repository,
    ['src/new.ts'],
    toggleOf(second, 'src/new.ts'),
  )
  git(repository, 'checkout', '--quiet', first)
  await writeFile(join(repository, 'src/limit.ts'), `${NOW}// more\n`)
  const later = await previewOf(
    repository,
    ['src/limit.ts'],
    toggleOf(second, 'src/limit.ts'),
  )

  // Assert
  assert.match(
    unknown,
    /commit: this repository holds no commit “0123456789abcdef”\. An earlier version is only shown from a commit that is here\./,
  )
  assert.ok(
    isNew.includes(
      `“src/new.ts” does not stand in ${second.slice(0, 10)}. Where the file had another path then, name it in oldPath; a file that is new since then has no earlier version.`,
    ),
    isNew,
  )
  assert.match(
    later,
    /commit: “[0-9a-f]{40}” is later than the checked-out version, so it shows no earlier text\./,
  )
})

// Value: protects=the reader of a library's Wiki who asks what a new major version changed: the last release of the old one stands on a branch of its own; fails_when=such a version is refused, or shown as if today's code came from it; why_new=Cycle 0211 (Redux 4.2.1 is no ancestor of its main branch); seam=none
test('a version of another branch is drawn and named as that, and a renamed file is read at its earlier path', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  await commitFiles(repository, { 'src/limit.js': 'export {}\n' })
  git(repository, 'checkout', '--quiet', '-b', 'old-release')
  const release = await commitFiles(repository, { 'src/limit.js': BEFORE })
  git(repository, 'checkout', '--quiet', 'main')
  await rename(
    join(repository, 'src/limit.js'),
    join(repository, 'src/limit.ts'),
  )
  await commitFiles(repository, { 'src/limit.ts': NOW })

  // Act
  const page = await previewOf(
    repository,
    ['src/limit.ts'],
    toggleOf(release, 'src/limit.ts', { oldPath: 'src/limit.js' }),
  )

  // Assert
  assert.match(page, /<del [^>]*>export const LIMIT = 10\n<\/del>/)
  assert.ok(
    page.includes(
      ` at ${release.slice(0, 10)}, 2026-11-02, on another branch<`,
    ),
  )
})

// Value: protects=the chat that names a release by its tag, as the refusal of a tag tells it; fails_when=the hash that Git gives for the tag is called unknown; why_new=review of Cycle 0211 (every release with a tag of its own ended there); seam=none
test('a release is found by the hash of its tag as by that of its commit, and a branch named like a hash is no commit', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const release = await commitFiles(repository, { 'src/limit.ts': BEFORE })
  git(repository, 'tag', '--annotate', '--message', 'One', 'v1.0.0')
  await commitFiles(repository, { 'src/limit.ts': NOW })
  git(repository, 'branch', 'abcdef1')

  // Act
  const byTag = await previewOf(
    repository,
    ['src/limit.ts'],
    toggleOf(git(repository, 'rev-parse', 'v1.0.0'), 'src/limit.ts'),
  )
  const asAdvised = await previewOf(
    repository,
    ['src/limit.ts'],
    toggleOf(git(repository, 'rev-list', '-n', '1', 'v1.0.0'), 'src/limit.ts'),
  )
  const byBranch = await previewOf(
    repository,
    ['src/limit.ts'],
    toggleOf('abcdef1', 'src/limit.ts'),
  )

  // Assert
  assert.ok(byTag.includes(` at ${release.slice(0, 10)}, 2026-11-02<`), byTag)
  assert.ok(asAdvised.includes(` at ${release.slice(0, 10)}, 2026-11-02<`))
  assert.match(byBranch, /this repository holds no commit “abcdef1”/)
})

// Value: protects=the reader from a later text that is called “Before”, and from a guess about a commit whose place nobody knows; fails_when=a cut history is read as a whole one; why_new=review of Cycle 0211; seam=none (clones made with --depth)
test('in a shallow clone a later commit is refused, and one whose place the cut history does not show is drawn with a word on that', async (context) => {
  // Arrange: main has three commits, a branch of its own holds the old release.
  const repository = await newRepository(context)
  await commitFiles(repository, { 'src/limit.ts': BEFORE })
  git(repository, 'checkout', '--quiet', '-b', 'old-release')
  const release = await commitFiles(repository, {
    'src/limit.ts': BEFORE.replace('10', '11'),
  })
  git(repository, 'checkout', '--quiet', 'main')
  await commitFiles(repository, { 'src/limit.ts': NOW })
  const newest = await commitFiles(repository, {
    'src/limit.ts': NOW.replace('20', '30'),
  })
  const clone = join(await newRepository(context), 'clone')
  git(
    repository,
    'clone',
    '--quiet',
    '--depth=2',
    '--no-single-branch',
    pathToFileURL(repository).href,
    clone,
  )
  git(clone, 'checkout', '--quiet', 'HEAD~1')

  // Act
  const later = await previewOf(
    clone,
    ['src/limit.ts'],
    toggleOf(newest, 'src/limit.ts'),
  )
  const unplaced = await previewOf(
    clone,
    ['src/limit.ts'],
    toggleOf(release, 'src/limit.ts'),
  )

  // Assert
  assert.match(later, /is later than the checked-out version, so it shows no/)
  assert.ok(
    unplaced.includes(
      ` at ${release.slice(0, 10)}, 2026-11-02, not known to come before the indexed version<`,
    ),
    unplaced,
  )
})

// Value: protects=the chat in a clone that leaves texts out, as large projects are cloned; fails_when=it is told that the file did not stand in the commit, so it looks for an earlier path that never was; why_new=review of Cycle 0211; seam=none (a clone made with --filter)
test('a text that a partial clone leaves out, one that Git LFS keeps and one of a submodule are refused as that and not as missing', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  git(repository, 'config', 'uploadpack.allowFilter', 'true')
  const pointer = await commitFiles(repository, {
    'src/limit.ts':
      'version https://git-lfs.github.com/spec/v1\noid sha256:4d7a\nsize 12\n',
  })
  const commit = await commitFiles(repository, { 'src/limit.ts': BEFORE })
  const inner = await newRepository(context)
  await commitFiles(inner, { 'limit.ts': BEFORE })
  git(
    repository,
    '-c',
    'protocol.file.allow=always',
    'submodule',
    '--quiet',
    'add',
    pathToFileURL(inner).href,
    'inner',
  )
  const withInner = await commitFiles(repository, { 'src/limit.ts': NOW })
  const clone = join(await newRepository(context), 'clone')
  git(
    repository,
    'clone',
    '--quiet',
    '--filter=blob:none',
    pathToFileURL(repository).href,
    clone,
  )

  // Act
  const leftOut = await previewOf(
    clone,
    ['src/limit.ts'],
    toggleOf(commit, 'src/limit.ts'),
  )
  const kept = await previewOf(
    repository,
    ['src/limit.ts'],
    toggleOf(pointer, 'src/limit.ts'),
  )
  const below = await previewOf(
    repository,
    ['inner/limit.ts'],
    toggleOf(withInner, 'inner/limit.ts'),
  )

  // Assert
  assert.ok(
    leftOut.includes(
      `Git does not hold the text of “src/limit.ts” in ${commit.slice(0, 10)} here; a partial clone leaves such texts out.`,
    ),
    leftOut,
  )
  assert.match(
    kept,
    /“src\/limit\.ts” is kept in Git LFS, so [0-9a-f]{10} holds/,
  )
  assert.match(
    below,
    /“inner” is a submodule or a link in [0-9a-f]{10}, so the/,
  )
})

// Value: protects=the reader from “gone” about a file that still stands, and the chat whose file changed only the capital letters of its name; fails_when=what the Wiki does not index counts as deleted, or a disk that ignores capital letters makes a renamed file two; why_new=review of Cycle 0211; seam=none (this machine's own disk)
test('a part about a deleted file is drawn, one about a file that is only not indexed is refused, and a new spelling of a name is a rename', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const commit = await commitFiles(repository, {
    'src/old.ts': BEFORE,
    'src/other.ts': BEFORE,
    'src/Limit.ts': BEFORE,
  })
  await rm(join(repository, 'src/old.ts'))
  await rename(
    join(repository, 'src/Limit.ts'),
    join(repository, 'src/limit.ts'),
  )
  await writeFile(join(repository, 'src/limit.ts'), NOW)
  const partOf = (change: string, path: string, more: object = {}) => ({
    title: 'A part',
    text: 'Why.',
    change,
    path,
    line: 1,
    has: 'export const LIMIT',
    ...more,
  })
  const diffWith = (path: string): ExplainerRecord => ({
    id: 'change',
    kind: 'literate-diff',
    title: 'What the limit was',
    point: 'The limit doubled.',
    commit,
    parts: [
      partOf('added', 'src/limit.ts', { oldPath: 'src/Limit.ts' }),
      partOf('removed', path),
    ],
  })

  // Act
  const gone = await previewOf(
    repository,
    ['src/limit.ts'],
    diffWith('src/old.ts'),
  )
  const notIndexed = await previewOf(
    repository,
    ['src/limit.ts'],
    diffWith('src/other.ts'),
  )

  // Assert
  assert.ok(
    gone.includes(` at ${commit.slice(0, 10)}, gone with its file<`),
    gone,
  )
  assert.match(gone, /<del [^>]*>export const LIMIT = 10\n<\/del>/)
  assert.match(
    notIndexed,
    /parts\[1\]\.path: “src\/other\.ts” still stands in the project but is no file of the source index/,
  )
})

// Value: protects=what the owner keeps out of the Wiki, also as it stood in the past; fails_when=an earlier path that the Wiki excludes, that can hold credentials or that leaves the project is read from the history; why_new=Cycle 0211; seam=none
test('an earlier path that the Wiki leaves out is refused before its text is read', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const commit = await commitFiles(repository, {
    '.env': 'LIMIT=10\n',
    'private/limit.ts': BEFORE,
    'Internal/limit.ts': BEFORE,
    'src/limit.ts': NOW,
  })

  // Act
  const refusals = []
  for (const oldPath of [
    '.env',
    'private/limit.ts',
    '../limit.ts',
    'Internal/limit.ts',
  ])
    refusals.push(
      await previewOf(
        repository,
        ['src/limit.ts'],
        toggleOf(commit, 'src/limit.ts', { oldPath }),
        ['private/', '.env', 'internal/'],
      ),
    )

  // Assert
  assert.match(refusals[0]!, /“\.env” is left out of this Wiki/)
  assert.match(refusals[1]!, /“private\/limit\.ts” is left out of this Wiki/)
  assert.match(
    refusals[2]!,
    /“change” oldPath: the earlier path must be one below the project/,
  )
  // The folder had a capital letter then.
  assert.match(refusals[3]!, /“Internal\/limit\.ts” is left out of this Wiki/)
})

// Value: protects=the learner whose project has no history, and one whose publisher runs inside a Git hook, which names another repository; fails_when=a folder without a repository gives an unclear refusal, or the variables of a hook lead to another repository's history; why_new=Cycle 0211; seam=none (the publisher's own environment is changed for the test)
test('a project without a repository says so, and a Git hook’s variables lead to no other repository', async (context) => {
  // Arrange
  const other = await newRepository(context)
  const commit = await commitFiles(other, { 'src/limit.ts': BEFORE })
  const plain = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-no-history-')),
  )
  const before = process.env.GIT_DIR
  context.after(async () => {
    if (before === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = before
    await removeTestFolder(plain)
  })
  await mkdir(join(plain, 'src'))
  await writeFile(join(plain, 'src/limit.ts'), NOW)
  process.env.GIT_DIR = join(other, '.git')

  // Act
  const refusal = await previewOf(
    plain,
    ['src/limit.ts'],
    toggleOf(commit, 'src/limit.ts'),
  )

  // Assert
  assert.match(
    refusal,
    /commit: this project is in no Git repository, so no earlier version can be shown\. Explain the code as it is with another pattern\./,
  )
})
