import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import type { BuildSpawner } from '../utils/buildProcessTypes'
import { buildProjectExtension } from '../utils/buildProjectExtension'

import { removeTestFolder } from './utils/removeTestFolder'

/** The Node these tests run in stands for the learner's external one: the scripts really run. */
const NODE = { executable: process.execPath, version: process.versions.node }

/** A build script of a made-up project: it writes a manifest and the arguments it got into `out/`. */
const BUILD_SCRIPT = `
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('out', { recursive: true })
writeFileSync('out/manifest.json', '{}')
writeFileSync('out/arguments.json', JSON.stringify(process.argv.slice(2)))
appendFileSync('order.txt', 'build ')
`

/** Makes a Git repository with one extension project in `ext/` whose package.json has the given scripts. */
function createProject(
  context: TestContext,
  scripts: Record<string, string>,
): { repositoryRoot: string; projectRoot: string } {
  const repositoryRoot = realpathSync(
    mkdtempSync(join(tmpdir(), 'codebook-project-build-')),
  )
  context.after(() => removeTestFolder(repositoryRoot))
  const projectRoot = join(repositoryRoot, 'ext')
  mkdirSync(projectRoot)
  writeFileSync(join(projectRoot, 'build.mjs'), BUILD_SCRIPT)
  writeFileSync(join(projectRoot, 'package.json'), JSON.stringify({ scripts }))
  writeFileSync(join(repositoryRoot, 'notes.txt'), 'kept\n')
  execFileSync('git', ['init', '-q'], { cwd: repositoryRoot })
  execFileSync('git', ['add', '.'], { cwd: repositoryRoot })
  return { repositoryRoot, projectRoot }
}

/** Runs a build that must be refused and gives its error. */
async function refusalOf(build: Promise<unknown>): Promise<StudyError> {
  const outcome = await build.then(
    () => undefined,
    (error: unknown) => error,
  )
  assert.ok(outcome instanceof StudyError, String(outcome))
  return outcome
}

/** A spawner that must never be reached. */
const spawnsNothing: BuildSpawner = () => {
  throw new Error('a process was started')
}

// protects=the project's own script writes the folder Chrome loads, with its pre and post scripts in order and its arguments unchanged, whatever package manager the project uses; fails_when=a hook is left out, an argument is split at its space, or the script runs in another folder; no_claim=any real bundler
test('runs the declared script with its pre and post scripts and hands over arguments that hold spaces', async (context) => {
  // Arrange
  const project = createProject(context, {
    prebuild: `node -e "fs.appendFileSync('order.txt', 'pre ')"`,
    build: 'node build.mjs',
    postbuild: `node -e "fs.appendFileSync('order.txt', 'post')"`,
  })
  // Act
  const result = await buildProjectExtension({
    ...project,
    build: {
      folder: 'out',
      script: 'build',
      arguments: ['--sourcemap', '--name', 'two words'],
    },
    node: NODE,
    signal: new AbortController().signal,
  })
  // Assert
  assert.equal(result.kind, 'built')
  assert.equal(
    result.kind === 'built' && result.loadRoot,
    join(project.projectRoot, 'out'),
  )
  assert.equal(
    readFileSync(join(project.projectRoot, 'order.txt'), 'utf8'),
    'pre build post',
  )
  assert.equal(
    readFileSync(join(project.projectRoot, 'out/arguments.json'), 'utf8'),
    '["--sourcemap","--name","two words"]',
  )
})

// protects=a manifest filled from npm_package_version has its version, and a script that is stricter in CI builds as on the learner's machine; fails_when=the script runs without a package manager's variables, or with CI set; no_claim=every variable of every package manager
test('gives the script what npm run gives it, and does not say that it runs in CI', async (context) => {
  // Arrange
  const project = createProject(context, {
    build: `node -e "fs.mkdirSync('out'); fs.writeFileSync('out/manifest.json', JSON.stringify(process.env))"`,
  })
  const packageFile = join(project.projectRoot, 'package.json')
  writeFileSync(
    packageFile,
    JSON.stringify({
      ...JSON.parse(readFileSync(packageFile, 'utf8')),
      name: '@shelf/clip',
      version: '2.3.4',
      description: 'Clips pages',
      config: { port: 80 },
      keywords: ['clip'],
    }),
  )
  // Act
  await buildProjectExtension({
    ...project,
    build: { folder: 'out', script: 'build' },
    node: NODE,
    signal: new AbortController().signal,
  })
  // Assert
  const environment = JSON.parse(
    readFileSync(join(project.projectRoot, 'out/manifest.json'), 'utf8'),
  )
  assert.equal(environment.npm_package_name, '@shelf/clip')
  assert.equal(environment.npm_package_version, '2.3.4')
  assert.equal(environment.npm_package_description, 'Clips pages')
  assert.equal(environment.npm_package_config_port, '80')
  assert.equal(environment.npm_package_json, packageFile)
  assert.equal(environment.npm_lifecycle_event, 'build')
  assert.equal('CI' in environment, false)
})

// protects=a folder the learner built before is loaded without running any code of the project; fails_when=a process starts or the folder is refused; no_claim=how old that build is
test('loads the folder as the last build left it when no script is declared', async (context) => {
  // Arrange
  const project = createProject(context, { build: 'node build.mjs' })
  mkdirSync(join(project.projectRoot, 'out'))
  writeFileSync(join(project.projectRoot, 'out/manifest.json'), '{}')
  // Act
  const result = await buildProjectExtension({
    ...project,
    build: { folder: 'out' },
    node: undefined,
    signal: new AbortController().signal,
    spawner: spawnsNothing,
  })
  // Assert
  assert.deepEqual(result, {
    kind: 'built',
    loadRoot: join(project.projectRoot, 'out'),
    durationMs: 0,
  })
})

// protects=a script name the project does not have is refused with the names it has, so the chat corrects it; fails_when=the build starts, or the names are missing; no_claim=which script is the right one
test('refuses a script the package.json does not declare and names those it does', async (context) => {
  // Arrange
  const project = createProject(context, {
    bundle: 'node build.mjs',
    lint: 'x',
  })
  // Act
  const refusal = await refusalOf(
    buildProjectExtension({
      ...project,
      build: { folder: 'out', script: 'build' },
      node: NODE,
      signal: new AbortController().signal,
      spawner: spawnsNothing,
    }),
  )
  // Assert
  assert.equal(refusal.code, 'EXTENSION_BUILD_UNSUPPORTED')
  assert.equal(refusal.details?.reason, 'script-missing')
  assert.deepEqual(refusal.details?.scripts, ['bundle', 'lint'])
  assert.equal(
    refusal.message,
    'The package.json of extensionRoot declares no script "build"; its scripts are bundle, lint.',
  )
})

// protects=a Node that has no --run is refused before anything starts; fails_when=the build fails later with Node's own option error; no_claim=how the external Node is found
test('refuses to run a script with a Node older than 24', async (context) => {
  // Arrange
  const project = createProject(context, { build: 'node build.mjs' })
  // Act
  const refusal = await refusalOf(
    buildProjectExtension({
      ...project,
      build: { folder: 'out', script: 'build' },
      node: { executable: '/usr/bin/node', version: '22.9.0' },
      signal: new AbortController().signal,
      spawner: spawnsNothing,
    }),
  )
  // Assert
  assert.equal(refusal.details?.reason, 'node-version')
  assert.equal(refusal.details?.nodeVersion, '22.9.0')
})

// protects=Chrome loads nothing from outside the opened repository, neither by a path nor by a link the build makes; fails_when=either is loaded; no_claim=links inside the folder (the link walk)
test('refuses a folder outside the repository, also when the build makes it a link', async (context) => {
  // Arrange
  const project = createProject(context, {})
  const outside = realpathSync(
    mkdtempSync(join(tmpdir(), 'codebook-project-build-outside-')),
  )
  context.after(() => removeTestFolder(outside))
  writeFileSync(join(outside, 'manifest.json'), '{}')
  symlinkSync(outside, join(project.projectRoot, 'linked'))
  const refusalFor = (folder: string): Promise<StudyError> =>
    refusalOf(
      buildProjectExtension({
        ...project,
        build: { folder },
        node: NODE,
        signal: new AbortController().signal,
      }),
    )
  // Act
  const byPath = await refusalFor('../../elsewhere')
  const byLink = await refusalFor('linked')
  // Assert
  assert.equal(byPath.details?.reason, 'folder-outside-repository')
  assert.equal(byLink.details?.reason, 'folder-outside-repository')
})

// protects=a build that fails shows its last lines instead of loading what an earlier build left; fails_when=the failure is ignored; no_claim=the masking of secrets in those lines (runBuildProcess)
test('reports a script that fails with its last output', async (context) => {
  // Arrange
  const project = createProject(context, {
    build: `node -e "console.error('cannot find entry'); process.exit(3)"`,
  })
  // Act
  const refusal = await refusalOf(
    buildProjectExtension({
      ...project,
      build: { folder: 'out', script: 'build' },
      node: NODE,
      signal: new AbortController().signal,
    }),
  )
  // Assert
  assert.equal(refusal.code, 'EXTENSION_BUILD_FAILED')
  assert.equal(refusal.details?.reason, 'build-error')
  // Node's --run answers 1 for every failed script.
  assert.equal(refusal.details?.exitCode, 1)
  assert.match(refusal.message, /cannot find entry/)
})

// protects=a wrong folder name is told apart from a failed build; fails_when=Chrome is started on a folder without a manifest; no_claim=finding the right folder
test('reports a finished script whose folder holds no manifest', async (context) => {
  // Arrange
  const project = createProject(context, { build: 'node build.mjs' })
  // Act
  const refusal = await refusalOf(
    buildProjectExtension({
      ...project,
      build: { folder: 'dist', script: 'build' },
      node: NODE,
      signal: new AbortController().signal,
    }),
  )
  // Assert
  assert.equal(refusal.details?.reason, 'no-output')
  assert.equal(refusal.details?.folder, 'dist')
})

// protects=the learner hears of a tracked file the build rewrote, anywhere in the repository, and Codebook neither restores nor hides it; fails_when=only files below the project are compared, or the run goes on; no_claim=files Git does not track
test('reports a tracked file outside the project that the script changed and leaves it as it is', async (context) => {
  // Arrange
  const project = createProject(context, {
    build: `node -e "fs.writeFileSync('../notes.txt', 'rewritten')"`,
  })
  // Act
  const refusal = await refusalOf(
    buildProjectExtension({
      ...project,
      build: { folder: 'out', script: 'build' },
      node: NODE,
      signal: new AbortController().signal,
    }),
  )
  // Assert
  assert.equal(refusal.details?.reason, 'tracked-file-changed')
  assert.equal(refusal.details?.path, 'notes.txt')
  assert.equal(
    readFileSync(join(project.repositoryRoot, 'notes.txt'), 'utf8'),
    'rewritten',
  )
})
