import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import type { NodeOptionsDeclaration } from '../nodeOptionsSchema'
import { describeLibraryObservation } from '../utils/describeLibraryObservation'
import { buildLibraryHookSource } from '../utils/libraryHookScript'
import {
  journaledLaunchOf,
  launchCommandOf,
} from '../utils/nodeServerLaunchCommand'
import { readLibraryObservation } from '../utils/readLibraryObservation'
import { resolveNodeServerLaunch } from '../utils/resolveNodeServerLaunch'

import { removeTestFolder } from './utils/removeTestFolder'

const executeFile = promisify(execFile)

/** Registers a loader that answers the load of every CommonJS file itself, as a compiling loader does, so no hook behind it is asked. */
const ANSWERING_LOADER = `import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.cjs')) return nextLoad(url, context)
    return { format: 'commonjs', shortCircuit: true, source: readFileSync(fileURLToPath(url), 'utf8') }
  },
})
`

/** A script that loads the library through an alias its own resolve hook knows. */
const ALIASING_ENTRY = `const { registerHooks } = require('node:module')
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(specifier === '@alias' ? 'lib' : specifier, context),
})
import('@alias').then((lib) => console.log(lib.default.build))
`

/** A script whose loader loads the installed copy where the packed one was asked for. */
const REDIRECTING_ENTRY = `const { registerHooks } = require('node:module')
const { pathToFileURL } = require('node:url')
const installed = pathToFileURL(__dirname + '/node_modules/lib/index.cjs').href
registerHooks({
  load: (url, context, nextLoad) =>
    nextLoad(url.includes('/private/') ? installed : url, context),
})
console.log(require('lib').build)
`

/** A script that only uses the library. */
const PLAIN_ENTRY = "console.log(require('lib').build)"

/**
 * Runs a script on the packed build of a library `lib` through the command and the hook the product builds, and reads what the hook observed.
 * @param context - The test, which removes the repository.
 * @param files - The text of the script `entry.cjs` and, when the run declares one, of the module `setup.mjs`.
 * @param nodeOptions - The declared Node options, if any.
 * @returns What the script printed, the observation, the sentence of the replay and the journaled arguments.
 * @example (await runOnLibrary(context, { entry: "require('lib')" })).observation.observation // => 'complete'
 */
async function runOnLibrary(
  context: TestContext,
  files: { entry: string; setup?: string },
  nodeOptions?: NodeOptionsDeclaration,
) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-imports-library-')),
  )
  context.after(() => removeTestFolder(root))
  const privateFolder = join(root, 'private')
  const observationFile = join(privateFolder, 'observation.jsonl')
  const manifest = JSON.stringify({ name: 'lib', main: './index.cjs' })
  const repository = {
    'example/setup.mjs': files.setup ?? '',
    'example/entry.cjs': files.entry,
    'example/node_modules/lib/package.json': manifest,
    'example/node_modules/lib/index.cjs': "exports.build = 'installed'",
    'library/package.json': manifest,
    'private/node_modules/lib/package.json': manifest,
    'private/node_modules/lib/index.cjs': "exports.build = 'packed'",
    'private/observation.jsonl': '',
    'private/hook.mjs': buildLibraryHookSource({
      packageName: 'lib',
      packedRoot: join(privateFolder, 'node_modules/lib'),
      privateFolder,
      exampleRoot: join(root, 'example'),
      libraryRoot: join(root, 'library'),
      peers: [],
      observationFile,
      observationLimitBytes: 1_000_000,
      ...(nodeOptions ? { watchesLoaders: true } : {}),
    }),
  }
  for (const [path, text] of Object.entries(repository)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  const node = { executable: process.execPath, version: process.versions.node }
  const launch = {
    ...(await resolveNodeServerLaunch(
      root,
      {
        packageRoot: 'example',
        entry: 'entry.cjs',
        loader: 'node',
        ...(nodeOptions ? { nodeOptions } : {}),
      },
      undefined,
      undefined,
      node.executable,
    )),
    libraryArguments: [
      '--import',
      pathToFileURL(join(privateFolder, 'hook.mjs')).href,
    ],
    workspace: root,
    node,
  }
  const { program, args } = launchCommandOf(launch)
  const { stdout } = await executeFile(
    program,
    args.filter((word) => !word.startsWith('--inspect-brk')),
    { cwd: join(root, 'example') },
  )
  const observation = await readLibraryObservation(observationFile)
  return {
    printed: stdout.trim(),
    observation,
    installedCopy: join(root, 'example/node_modules/lib/index.cjs'),
    sentence: describeLibraryObservation({
      package: 'lib',
      version: '1.0.0',
      revision: '7114787a'.padEnd(40, '0'),
      dirty: false,
      packageManager: 'pnpm',
      observation: observation.observation,
      loaded: observation.loaded,
      publishedCopyLoaded: observation.otherCopyLoaded,
    }),
    args: journaledLaunchOf(launch).args,
  }
}

const NOT_OBSERVED = 'What the script loaded was not fully observed.'
const IMPORTS_SETUP: NodeOptionsDeclaration = { imports: ['./setup.mjs'] }

// Protects from: "only the checked-out library ran" when a declared setup module had already loaded the installed copy.
test('a declared setup module that imports the library gets the checked-out build, as the script does', async (context) => {
  // Arrange / Act
  const run = await runOnLibrary(
    context,
    {
      entry: PLAIN_ENTRY,
      setup: "import lib from 'lib'\nconsole.log(lib.build)",
    },
    IMPORTS_SETUP,
  )

  // Assert
  assert.equal(run.printed, 'packed\npacked')
  assert.equal(
    run.sentence,
    'Ran on the checked-out lib 1.0.0 built from 7114787 (packed by pnpm)',
  )
  assert.deepEqual(run.args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    '<baseline-tier-off>',
    '--import',
    '<library-hook>',
    '--import',
    '<workspace>/example/setup.mjs',
    '<workspace>/example/entry.cjs',
  ])
})

// Protects from: the claim that only the checked-out build ran, made while a loader of the project decides what is loaded: it answers a load itself, loads another file, or replaces a part of Node's module system.
test('a run with nodeOptions claims nothing about the library once a loader of the project is in play', async (context) => {
  // Arrange
  const conditions: NodeOptionsDeclaration = { conditions: ['development'] }
  const runs: Record<string, Parameters<typeof runOnLibrary>[1]> = {
    'a declared module that registers a loader and loads through it': {
      entry: PLAIN_ENTRY,
      setup: `${ANSWERING_LOADER}await import('./node_modules/lib/index.cjs')`,
    },
    'a declared module that registers an asynchronous loader': {
      entry: PLAIN_ENTRY,
      setup: `import { register } from 'node:module'
register('data:text/javascript,export const load = (url, context, next) => next(url, context)')`,
    },
    'a script whose loader loads another file': { entry: REDIRECTING_ENTRY },
    'a script that replaces a file handler of require': {
      entry: `const { readFileSync } = require('node:fs')
require.extensions['.cjs'] = (module, file) => module._compile(readFileSync(file, 'utf8'), file)
${PLAIN_ENTRY}`,
    },
  }

  for (const [name, files] of Object.entries(runs)) {
    // Act
    const run = await runOnLibrary(
      context,
      files,
      files.setup === undefined ? conditions : IMPORTS_SETUP,
    )
    // Assert
    assert.equal(run.observation.observation, 'incomplete', name)
    assert.equal(run.sentence, NOT_OBSERVED, name)
  }
  const mocks = await runOnLibrary(
    context,
    { entry: PLAIN_ENTRY },
    { flags: ['--experimental-test-module-mocks'] },
  )
  assert.equal(mocks.sentence, NOT_OBSERVED)
})

// Protects from: an alias of the project that no longer reaches the redirect, so the script would run on the installed copy, with and without nodeOptions.
test('an alias that the script resolves to the library loads the checked-out build', async (context) => {
  // Arrange
  const files = { entry: ALIASING_ENTRY }

  // Act
  const plain = await runOnLibrary(context, files)
  const withOptions = await runOnLibrary(context, files, {
    conditions: ['development'],
  })

  // Assert
  assert.equal(plain.printed, 'packed')
  assert.equal(withOptions.printed, 'packed')
  assert.equal(withOptions.sentence, NOT_OBSERVED)
})

// Protects from: a run without nodeOptions observed in another way than before the option existed, and from an installed copy that a loader puts in the place of the packed one going unnamed.
test('without nodeOptions the hook reports the file a loader of the script finally loads', async (context) => {
  // Arrange / Act
  const run = await runOnLibrary(context, { entry: REDIRECTING_ENTRY })

  // Assert
  assert.equal(run.printed, 'installed')
  assert.equal(run.observation.observation, 'complete')
  assert.equal(run.observation.otherCopyLoaded, true)
  assert.equal(run.observation.otherCopyPath, run.installedCopy)
})
