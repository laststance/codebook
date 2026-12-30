import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The package whose suite is guarded, `extension/`; a test hands a folder of its own. */
const EXTENSION = fileURLToPath(new URL('../../', import.meta.url))
/** How many names a refusal lists before "and N more". */
const SHOWN_NAME_LIMIT = 5

/** Lists at most {@link SHOWN_NAME_LIMIT} names for a refusal. @example shown(['a', 'b']) // => 'a, b' */
export function shown(names) {
  const hidden = names.length - SHOWN_NAME_LIMIT
  const more = hidden > 0 ? ` and ${hidden} more` : ''
  return `${names.slice(0, SHOWN_NAME_LIMIT).join(', ')}${more}`
}

/** Refuses a test runner option in `NODE_OPTIONS`, which could filter, shard or force-exit the suite; called by `checkHealth.mjs` and by `gate.mjs` before anything is built. @example assertUnfilteredSuite({ NODE_OPTIONS: '--test-name-pattern=focus' }) // throws */
export function assertUnfilteredSuite(environment) {
  const options = environment.NODE_OPTIONS ?? ''
  if (/(?:^|\s)--test\b/.test(options))
    throw new Error(
      `NODE_OPTIONS holds a test runner option (${options}); the suite runs every test, unfiltered.`,
    )
}

/** Names the files of one directory that end with a suffix, without it. @example await testNames('/repo/extension/src/tests', '.test.ts') // => ['amount', 'service'] */
async function testNames(directory, suffix) {
  return (await readdir(directory))
    .filter((name) => name.endsWith(suffix))
    .map((name) => name.slice(0, -suffix.length))
    .sort()
}

/**
 * Lists the compiled test files of the suite and refuses an inventory that is not exactly one compiled file for each test source.
 * Called by `checkHealth.mjs` and `gate.mjs` after the build, for the files they hand to the test runner.
 * @param extension - The package's folder.
 * @returns The compiled test files relative to the package, such as `dist/tests/service.test.js`.
 * @throws When there is no test source, a source has no compiled file, or a compiled file has no source (a stale output of a removed test).
 * @example
 * await listCompiledTests() // => ['dist/tests/aiChatReadyMessage.test.js', …]
 */
export async function listCompiledTests(extension = EXTENSION) {
  const sources = await testNames(join(extension, 'src', 'tests'), '.test.ts')
  const compiled = await testNames(join(extension, 'dist', 'tests'), '.test.js')
  if (sources.length === 0) throw new Error('src/tests holds no test file.')
  const uncompiled = sources.filter((name) => !compiled.includes(name))
  const stale = compiled.filter((name) => !sources.includes(name))
  if (uncompiled.length + stale.length > 0)
    throw new Error(
      `The compiled tests are not the test sources: not compiled [${shown(uncompiled)}], without a source [${shown(stale)}].`,
    )
  return compiled.map((name) => `dist/tests/${name}.test.js`)
}

/**
 * Hashes every file the build wrote to `dist`, so a rebuild while the suite runs is seen.
 * Called by `checkHealth.mjs` and `gate.mjs` before and after the suite; {@link changedNames} compares the two.
 * @param extension - The package's folder.
 * @returns The SHA-256 of each file by its path from the repository's root.
 * @example await hashCompiled() // => { 'extension/dist/extension.js': '9b1e…', … }
 */
export async function hashCompiled(extension = EXTENSION) {
  const hashes = {}
  const files = (
    await readdir(join(extension, 'dist'), {
      recursive: true,
      withFileTypes: true,
    })
  ).filter((entry) => entry.isFile())
  // One file at a time: thousands of files opened together exceed a small descriptor limit.
  for (const file of files) {
    const path = join(file.parentPath, file.name)
    const name = relative(join(extension, '..'), path).split(sep).join('/')
    hashes[name] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
  }
  return hashes
}

/** Names the entries that differ between two readings of the same map. @example changedNames({ a: '1', b: '2' }, { a: '1', b: '3', c: '4' }) // => ['b', 'c'] */
export function changedNames(before, after) {
  const names = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...names].filter((name) => before[name] !== after[name]).sort()
}
