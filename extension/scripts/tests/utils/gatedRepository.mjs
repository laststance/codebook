import { execFileSync, spawn } from 'node:child_process'
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { killProcessIds } from '../../utils/killProcessIds.mjs'
import { packageGitOptions } from '../../utils/packageGitOptions.mjs'

import {
  endProcessesAfter,
  removeAfterProcessEnds,
} from './endProcessesAfter.mjs'

const SCRIPTS = fileURLToPath(new URL('../../', import.meta.url))

/** The lockfile of a package without dependencies, as pnpm writes it below the part that holds pnpm itself. */
const EMPTY_LOCKFILE = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .: {}
`

/** The fixture's build: each `src/tests/<name>.test.ts` holds plain JavaScript and becomes `dist/tests/<name>.test.js` as it is. */
const BUILD = `const { copyFileSync, mkdirSync, readdirSync } = require('node:fs')
mkdirSync('dist/tests', { recursive: true })
for (const name of readdirSync('src/tests'))
  copyFileSync('src/tests/' + name, 'dist/tests/' + name.replace('.ts', '.js'))
console.log('built')
`

/** A test file with one test that passes. @example passingTest('adds') // => "const { test } = require('node:test')\\ntest('adds', () => {})\\n" */
export function passingTest(name) {
  return `const { test } = require('node:test')\ntest(${JSON.stringify(name)}, () => {})\n`
}

/** The first lines of a test file that stands as a compiled test (CommonJS) and as a script test (an ES module) alike. */
const TEST_FILE_HEAD = `const { test } = process.getBuiltinModule('node:test')
const { existsSync, writeFileSync } = process.getBuiltinModule('node:fs')
`

/**
 * A test file whose test fails the first time it runs and passes after that, as a test does that fails for the load.
 * @param marker - An absolute path outside every checkout; the file there says that the test ran before.
 * @returns The source.
 * @example busyTest('/tmp/x/first-run') // => "const { test } = process.getBuiltinModule('node:test')…"
 */
export function busyTest(marker) {
  return `${TEST_FILE_HEAD}test('answers in time', () => {
  if (existsSync(${JSON.stringify(marker)})) return
  writeFileSync(${JSON.stringify(marker)}, '')
  throw new Error('no answer within 10 s')
})
`
}

/**
 * A test file whose test says that it runs, and passes when another file has said the same: two such tests pass only beside each other.
 * @param own - The absolute path of the file this test writes.
 * @param other - The absolute path of the file it waits for, 30 s at most.
 * @returns The source.
 * @example meetingTest('/tmp/x/suite', '/tmp/x/scripts') // => "const { test } = process.getBuiltinModule('node:test')…"
 */
export function meetingTest(own, other) {
  return `${TEST_FILE_HEAD}test('meets the other test', async () => {
  writeFileSync(${JSON.stringify(own)}, '')
  for (const until = Date.now() + 30_000; !existsSync(${JSON.stringify(other)});) {
    if (Date.now() > until) throw new Error('the other test does not run')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
})
`
}

/** A test file whose test notes its process id and never ends. @example hangingTest('/tmp/x/pid') // => "const { test } = process.getBuiltinModule('node:test')…" */
export function hangingTest(pidFile) {
  return `${TEST_FILE_HEAD}test('hangs', async () => {
  writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
  await new Promise(() => setInterval(() => {}, 1_000))
})
`
}

/**
 * Makes a small repository with a copy of the gate, whose five checks run package scripts of a second or less, and a remote with its `main`.
 * Called by `gateRun.test.mjs`, which starts the copy as a process.
 * @param context - The test context; everything is removed after the test.
 * @param makeFiles - Gets `{ folder }`, a folder of the test outside every checkout, and answers the files of `main` and of the branch, by path from the repository's root; they come on top of the fixture's own.
 * @returns `{ root, folder, head, git }`: the gated checkout on its branch, the folder, the gated commit, and a function that runs Git in the checkout and answers its output.
 * @example
 * const { root, git } = await makeGatedRepository(context, () => ({ main: { 'extension/src/tests/amount.test.ts': passingTest('adds') } }))
 */
export async function makeGatedRepository(context, makeFiles) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'codebook-gate-')))
  removeAfterProcessEnds(context, folder)
  const root = join(folder, 'gated')
  const { main, branch = {} } = makeFiles({ folder })
  const git = (...args) =>
    execFileSync('git', args, packageGitOptions(root)).trim()
  const write = async (files) => {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), text)
    }
  }
  const commit = (message) => {
    git('add', '--all')
    git(
      '-c',
      'user.name=Gate Test',
      '-c',
      'user.email=gate@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '--no-verify',
      '--allow-empty',
      '-m',
      message,
    )
  }

  await mkdir(join(root, 'extension/scripts'), { recursive: true })
  await copyFile(
    join(SCRIPTS, 'gate.mjs'),
    join(root, 'extension/scripts/gate.mjs'),
  )
  await cp(join(SCRIPTS, 'utils'), join(root, 'extension/scripts/utils'), {
    recursive: true,
  })
  const { packageManager } = JSON.parse(
    await readFile(join(SCRIPTS, '../package.json'), 'utf8'),
  )
  // The part of the lockfile that holds the pinned pnpm; without it pnpm writes it into the gated checkout.
  const [pinnedPnpm] = (
    await readFile(join(SCRIPTS, '../pnpm-lock.yaml'), 'utf8')
  ).split('\n---\n')
  await write({
    '.gitignore': 'artifacts/\nnode_modules/\nextension/dist/\n',
    '.node-version': `${process.versions.node}\n`,
    '.bun-version': await readFile(join(SCRIPTS, '../../.bun-version'), 'utf8'),
    'extension/package.json': JSON.stringify({
      name: 'gated',
      private: true,
      packageManager,
      scripts: {
        'format:check': 'node -e 0',
        'health:static': 'node -e 0',
        build: 'node build.cjs',
        'test:package':
          'node --test --test-timeout=60000 scripts/tests/[!p]*.test.mjs && node --test --test-timeout=60000 scripts/tests/package.test.mjs',
      },
    }),
    'extension/pnpm-lock.yaml': `${pinnedPnpm}\n---\n${EMPTY_LOCKFILE}`,
    'extension/build.cjs': BUILD,
    'extension/scripts/tests/slot.test.mjs': `import { test } from 'node:test'\ntest('waits', () => {})\n`,
    'extension/scripts/tests/package.test.mjs': `import { test } from 'node:test'\ntest('packs', () => {})\n`,
    ...main,
  })
  git('init', '--quiet', '--initial-branch=main')
  commit('main')
  execFileSync(
    'git',
    ['clone', '--quiet', '--bare', root, join(folder, 'origin.git')],
    packageGitOptions(folder),
  )
  git('remote', 'add', 'origin', join(folder, 'origin.git'))
  git('switch', '--quiet', '--create', 'codex/work')
  await write(branch)
  commit('branch')
  return { root, folder, head: git('rev-parse', 'HEAD'), git }
}

/**
 * Starts the gate's copy in a repository of {@link makeGatedRepository}.
 * @param context - The test context; the process is ended after the test when it still runs.
 * @param root - The gated checkout.
 * @returns `{ child, printed, ended }`: the process, a function that answers what it has printed so far, and a promise of `{ code, signal, stdout, stderr }` for its end.
 * @example const { code, stdout } = await startGate(context, root).ended
 */
export function startGate(context, root) {
  const child = spawn(
    process.execPath,
    [join(root, 'extension/scripts/gate.mjs')],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  endProcessesAfter(context, () => [child.pid], killProcessIds, {
    held: () => [child.pid],
  })
  let stdout = ''
  let stderr = ''
  const ended = new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.once('error', reject)
    child.once('close', (code, signal) =>
      resolve({ code, signal, stdout, stderr }),
    )
  })
  return { child, printed: () => stdout, ended }
}
