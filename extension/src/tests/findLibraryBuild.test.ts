import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'

import { findLibraryBuild } from '../utils/findLibraryBuild'
import { libraryBuildCommand } from '../utils/libraryBuildCommand'

const folders: string[] = []
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

/**
 * Makes a Git repository whose tracked files are exactly these.
 * @example repositoryOf({ 'packages/lib/index.js': '' }) // => '/tmp/codebook-library-build-x'
 */
function repositoryOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'codebook-library-build-'))
  folders.push(root)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '-A'], { cwd: root })
  return root
}

/** Finds the build of `packages/lib` with this manifest in a repository with this root manifest, in the words the learner reads. */
async function commandFor(
  manifest: Record<string, unknown>,
  options: {
    root?: Record<string, unknown>
    sources?: string[]
    packsWithScripts?: boolean
  } = {},
): Promise<string | undefined> {
  const repositoryRoot = repositoryOf({
    'package.json': JSON.stringify(options.root ?? {}),
    ...Object.fromEntries(
      (options.sources ?? []).map((path) => [`packages/lib/${path}`, '']),
    ),
    'packages/lib/package.json': JSON.stringify(manifest),
  })
  const build = await findLibraryBuild({
    libraryRoot: join(repositoryRoot, 'packages/lib'),
    manifest,
    repositoryRoot,
    packsWithScripts: options.packsWithScripts ?? false,
  })
  return build === undefined
    ? 'refused'
    : libraryBuildCommand('pnpm', build, 'packages/lib')
}

// Value: protects=a library is built by the script its own project names for it, the plainest name first; fails_when=a library whose script has another name than build is refused, or the wrong one of its scripts runs; no_claim=what the script writes
test('finds the script that builds a library by the names projects give it', async () => {
  // Arrange
  const main = 'out/index.js'
  // Act
  const commands = await Promise.all([
    commandFor({ main, scripts: { compile: 'tsc', build: 'rollup -c' } }),
    commandFor({ main, scripts: { 'build:js': 'tsc', test: 'node --test' } }),
    commandFor({ main, scripts: { compile: 'tsc' } }),
    commandFor(
      { main, scripts: { prepack: 'cp ../../README.md .' } },
      { root: { scripts: { build: 'tsc -b' } } },
    ),
    commandFor({ main, scripts: { prepack: 'tsc', prepare: 'husky' } }),
    commandFor({ main, scripts: { prepare: 'tsc' } }),
  ])
  // Assert
  assert.deepEqual(commands, [
    'pnpm run build in packages/lib',
    'pnpm run build:js in packages/lib',
    'pnpm run compile in packages/lib',
    'pnpm run build in the repository root',
    'pnpm run prepack in packages/lib',
    'pnpm run prepare in packages/lib',
  ])
})

// Value: protects=a library whose package.json names files that are kept in Git is packed as it is, by a pattern too; fails_when=it is refused for having no build script, or an unrelated script runs; no_claim=a library that ships source and builds something beside it under the name build
test('builds nothing for a library that ships its source', async () => {
  // Arrange / Act
  const commands = await Promise.all([
    commandFor({ main: './index' }, { sources: ['index.js'] }),
    commandFor(
      { exports: { './*': './src/*.tsx' }, scripts: { prepare: 'husky' } },
      { sources: ['src/button.tsx'] },
    ),
    // The pack replaces `main` by the built file, which nothing here writes.
    commandFor(
      { main: 'src/index.ts', publishConfig: { main: 'out/index.js' } },
      { sources: ['src/index.ts'] },
    ),
  ])
  // Assert
  assert.deepEqual(commands, [undefined, undefined, 'refused'])
})

// Value: protects=a package manager that runs prepack when it packs is not asked to run it before; fails_when=the build runs twice, or the question says that nothing is built; no_claim=which managers do so
test('leaves the prepack script to a package manager that runs it when it packs', async () => {
  // Arrange / Act
  const command = await commandFor(
    { main: 'out/index.js', scripts: { prepack: 'tsc' } },
    { packsWithScripts: true },
  )
  // Assert
  assert.equal(command, 'pnpm pack in packages/lib')
})
