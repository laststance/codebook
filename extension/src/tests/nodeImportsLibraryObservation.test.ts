import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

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

/**
 * Runs a script on the packed build of a library `lib` through the command the product builds, with one declared `--import` module, and reads what the library's hook observed.
 * @param context - The test, which removes the repository.
 * @param setup - The text of the declared module `setup.mjs`.
 * @returns What the script printed, the observation and the journaled arguments.
 * @example (await runWithSetup(context, "import 'lib'")).observation.otherCopyLoaded // => false
 */
async function runWithSetup(context: TestContext, setup: string) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-imports-library-')),
  )
  context.after(() => removeTestFolder(root))
  const privateFolder = join(root, 'private')
  const packedRoot = join(privateFolder, 'node_modules/lib')
  const observationFile = join(privateFolder, 'observation.jsonl')
  const manifest = JSON.stringify({ name: 'lib', main: './index.cjs' })
  const files = {
    'example/setup.mjs': setup,
    'example/entry.cjs': "console.log(require('lib').build)",
    'example/node_modules/lib/package.json': manifest,
    'example/node_modules/lib/index.cjs': "exports.build = 'installed'",
    'library/package.json': manifest,
    'private/node_modules/lib/package.json': manifest,
    'private/node_modules/lib/index.cjs': "exports.build = 'packed'",
    'private/observation.jsonl': '',
    'private/hook.mjs': buildLibraryHookSource({
      packageName: 'lib',
      packedRoot,
      privateFolder,
      exampleRoot: join(root, 'example'),
      libraryRoot: join(root, 'library'),
      peers: [],
      observationFile,
      observationLimitBytes: 1_000_000,
    }),
  }
  for (const [path, text] of Object.entries(files)) {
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
        nodeOptions: { imports: ['./setup.mjs'] },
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
  return {
    printed: stdout.trim(),
    observation: await readLibraryObservation(observationFile),
    args: journaledLaunchOf(launch).args,
  }
}

// Protects from: "only the checked-out library ran" when a declared setup module had already loaded the installed copy.
test('a declared setup module that imports the library gets the checked-out build, as the script does', async (context) => {
  // Arrange / Act
  const run = await runWithSetup(
    context,
    "import lib from 'lib'\nconsole.log(lib.build)",
  )

  // Assert
  assert.equal(run.printed, 'packed\npacked')
  assert.equal(run.observation.otherCopyLoaded, false)
  assert.equal(run.observation.observation, 'complete')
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

// Protects from: a project loader that answers loads itself hiding the installed copy from the observation.
test('an installed copy that a declared module loads behind its own loader is reported', async (context) => {
  // Arrange / Act
  const run = await runWithSetup(
    context,
    `${ANSWERING_LOADER}const installed = await import('./node_modules/lib/index.cjs')
console.log(installed.default.build)`,
  )

  // Assert
  assert.equal(run.printed, 'installed\npacked')
  assert.equal(run.observation.loaded, true)
  assert.equal(run.observation.otherCopyLoaded, true)
  assert.match(
    run.observation.otherCopyPath ?? '',
    /example\/node_modules\/lib\/index\.cjs$/,
  )
  assert.equal(run.observation.observation, 'complete')
})
