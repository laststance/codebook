import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { Cdp } from '../runtimeSupport/cdp'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { launchDevelopmentServer } from '../utils/launchDevelopmentServer'
import { launchNodeServer } from '../utils/launchNodeServer'
import { launchNodeTest } from '../utils/launchNodeTest'
import { listWithTestRunner } from '../utils/listWithTestRunner'
import { withNodeFirst } from '../utils/pathWithNodeFirst'
import { readNextSettings } from '../utils/readNextSettings'
import { rootNextPackage } from '../utils/resolveNextPackage'
import { resolveNodeServerLaunch } from '../utils/resolveNodeServerLaunch'

import { removeTestFolder } from './utils/removeTestFolder'
import { ROOT_MODE_EXECUTION } from './utils/rootModeExecutionPlan'

/** The `PATH` of this test process, which each test gives back. */
const OWN_PATH = process.env.PATH

/**
 * Makes a project whose program starts `node` by its bare name, as Turbopack does for PostCSS, and writes down what it got; the editor's own `PATH` holds no `node` meanwhile.
 * @param context - The test, which gets the `PATH` back.
 * @returns The project's folder, the program's text and file, what the program wrote, and the `PATH` it should have had.
 */
async function projectWithoutNodeOnPath(context: TestContext) {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-node-first-')),
  )
  const withoutNode = join(folder, 'no-node-here')
  await mkdir(withoutNode)
  const answer = join(folder, 'answer.json')
  const text = [
    "const { execFileSync } = require('node:child_process')",
    "const started = execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim()",
    `require('node:fs').writeFileSync(${JSON.stringify(answer)}, JSON.stringify({ path: process.env.PATH, started }))`,
    '',
  ].join('\n')
  const program = join(folder, 'program.cjs')
  await writeFile(program, text)
  process.env.PATH = withoutNode
  context.after(async () => {
    process.env.PATH = OWN_PATH
    await removeTestFolder(folder)
  })
  return {
    folder,
    text,
    program,
    written: () =>
      waitUntil(
        async (): Promise<{ path: string; started: string } | undefined> => {
          const kept = await readFile(answer, 'utf8').catch(() => '')
          return kept.endsWith('}') ? JSON.parse(kept) : undefined
        },
        'what the program wrote',
        20_000,
      ),
    expected: {
      path: `${dirname(process.execPath)}${delimiter}${withoutNode}`,
      started: process.execPath,
    },
  }
}

// Value: protects=an application with PostCSS or a loader draws its first page on Turbopack where the learner's Node is not on the PATH: the server starts `node` by its bare name; fails_when=the server gets the editor's PATH as it is, and the page answers 500 with "spawning node pooled process"; seam=a stand-in for Next's own program (seen with Next 16.1.1, 2027-01-01)
test('what a Next server starts as `node` is the Node that runs it', async (context) => {
  // Arrange
  const project = await projectWithoutNodeOnPath(context)

  // Act
  const app = launchDevelopmentServer(
    project.folder,
    process.execPath,
    () => undefined,
    false,
    4310,
    undefined,
    undefined,
    project.program,
  )
  context.after(() => app.close())

  // Assert
  assert.deepEqual(await project.written(), project.expected)
})

// Value: protects=the same for Vite, Create React App and Expo, which bring an environment of their own; fails_when=only the environment that Codebook builds itself is changed
test('what a development server with its own environment starts as `node` is the Node that runs it', async (context) => {
  // Arrange
  const project = await projectWithoutNodeOnPath(context)

  // Act
  const app = launchDevelopmentServer(
    project.folder,
    process.execPath,
    () => undefined,
    false,
    0,
    {
      arguments: [project.program],
      environment: { PATH: process.env.PATH },
      name: 'Stub',
    },
  )
  context.after(() => app.close())

  // Assert
  assert.deepEqual(await project.written(), project.expected)
})

// Value: protects=the same for a project's own server, an API beside a page and an extension's server; fails_when=the server's children find no Node, or an older one than the server runs on
test('what a node-server starts as `node` is the Node that runs it', async (context) => {
  // Arrange
  const project = await projectWithoutNodeOnPath(context)
  const launch = await resolveNodeServerLaunch(project.folder, {
    packageRoot: '.',
    entry: 'program.cjs',
    loader: 'node',
  })

  // Act
  const server = await launchNodeServer(
    {
      ...launch,
      workspace: project.folder,
      node: { executable: process.execPath, version: process.versions.node },
    },
    () => undefined,
  )
  context.after(() => server.close())
  const inspector = await Cdp.connect(
    await server.inspectorEndpoint(AbortSignal.timeout(10_000)),
    () => undefined,
  )
  context.after(() => inspector.close())
  await inspector.request('Runtime.runIfWaitingForDebugger', undefined)

  // Assert
  assert.deepEqual(await project.written(), project.expected)
})

// Value: protects=the same for a test, and for the listing of the test files before it, which has to see what the test will see; fails_when=one of the two runs with the editor's PATH as it is
test('what a test and its listing start as `node` is the Node that runs them', async (context) => {
  // Arrange
  const ofTheTest = await projectWithoutNodeOnPath(context)
  const ofTheListing = await projectWithoutNodeOnPath(context)

  // Act
  const owned = await launchNodeTest(
    {
      vitestRoot: ofTheTest.folder,
      execution: ROOT_MODE_EXECUTION,
      program: ofTheTest.program,
      args: ['run', 'src/a.test.ts', '--inspect-brk'],
    },
    process.execPath,
    () => undefined,
  )
  context.after(() => owned.close())
  const inTheTest = await ofTheTest.written()
  await listWithTestRunner({
    runner: 'Jest',
    task: 'list the cited test file',
    node: process.execPath,
    arguments: () => [ofTheListing.program],
    folder: ofTheListing.folder,
    answersOnOutput: true,
    read: () => 'read',
    signal: AbortSignal.timeout(20_000),
  })

  // Assert
  // The second project's folder was the editor's PATH for both.
  assert.deepEqual(inTheTest, ofTheListing.expected)
  assert.deepEqual(await ofTheListing.written(), ofTheListing.expected)
})

// Value: protects=a next.config that starts `node` while it is read gives its settings before the start as it does in the start; fails_when=it cannot be read, and the run goes on with Next's defaults
test('what a next.config starts as `node` is the Node that runs Next', async (context) => {
  // Arrange
  const project = await projectWithoutNodeOnPath(context)
  const nextFolder = join(project.folder, 'node_modules/next')
  await mkdir(join(nextFolder, 'dist/server'), { recursive: true })
  await writeFile(
    join(nextFolder, 'dist/server/config.js'),
    `${project.text}\nexports.default = async () => ({ distDir: 'out', pageExtensions: ['tsx'] })\n`,
  )

  // Act
  const settings = await readNextSettings(
    rootNextPackage(project.folder),
    process.execPath,
    AbortSignal.timeout(20_000),
    { bundler: 'turbopack' },
  )

  // Assert
  assert.equal(settings?.buildFolder, 'out')
  assert.deepEqual(await project.written(), project.expected)
})

// Value: protects=the learner's other programs: the folder of a Node can hold an npm, a pnpm or a tool of its own, which would win over the project's; fails_when=the PATH is changed although its first `node` is the one that runs the project
test('a PATH whose first node is the configured one stays as it is', async (context) => {
  // Arrange
  const project = await projectWithoutNodeOnPath(context)
  const linked = join(project.folder, 'linked')
  await mkdir(linked)
  await symlink(process.execPath, join(linked, 'node'))
  const PATH = ['/no/node/here', linked, '/usr/bin'].join(delimiter)

  // Act
  const environment = withNodeFirst({ PATH, HOME: '/home/a' }, process.execPath)

  // Assert
  assert.deepEqual(environment, { PATH, HOME: '/home/a' })
})

// Value: protects=a server on Windows finds the learner's programs, where the variable is written `Path`; fails_when=a second variable `PATH` hides it
test('the PATH of Windows keeps its own name', () => {
  // Act
  const environment = withNodeFirst(
    { Path: '/no/node/here' },
    process.execPath,
    'win32',
  )

  // Assert
  assert.deepEqual(environment, {
    Path: `${dirname(process.execPath)}${delimiter}/no/node/here`,
  })
})

// Value: protects=what a build starts as `node` is the Node that runs the project, also where the PATH looks into the build's own folder first; fails_when=a relative folder is looked up from the editor's folder, which holds no node
test('a PATH with a relative folder first gets the configured node in front', () => {
  // Arrange
  const nodeFolder = dirname(process.execPath)
  const paths = [
    ['tools/bin', nodeFolder, '/usr/bin'].join(delimiter),
    // An empty part is the present folder.
    ['', nodeFolder].join(delimiter),
  ]

  // Act
  const written = paths.map((PATH) => withNodeFirst({ PATH }, process.execPath))

  // Assert
  assert.deepEqual(written, [
    {
      PATH: [nodeFolder, 'tools/bin', nodeFolder, '/usr/bin'].join(delimiter),
    },
    { PATH: [nodeFolder, '', nodeFolder].join(delimiter) },
  ])
})
