import assert from 'node:assert/strict'
import { mkdir, writeFile, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { prepareExtensionSource } from '../extensionSource'
import { resolveChromeExtensionRun } from '../resolveChromeExtensionRun'
import { parseChromeExtensionConfiguration } from '../utils/parseChromeExtensionConfiguration'
import { resolveExtensionServer } from '../utils/resolveExtensionServer'

import {
  BASELINE_MANIFEST,
  baselineConfiguration,
  baselineExtensionFiles,
  createRepositoryFixture,
  parsedBaseline,
} from './utils/chromeExtensionFixture'

const PAGE_STOP = { path: 'popup/popup.js', line: 2, context: 'page' }
const SERVER = { packageRoot: 'server', entry: 'index.js', port: 4100 }

/** A server whose route stands on line 3, after an empty line. */
const SERVER_FILES = {
  'server/index.js':
    "const { answer } = require('./routes')\n\nmodule.exports = answer\n",
  'server/routes.js': 'exports.answer = () => {\n  return 1\n}\n',
  'server/node_modules/router/index.js': 'module.exports = 1\n',
  'shared/names.js': 'export const name = 1\n',
}

/** Parses a raw configuration and returns the code and the sentence it is refused with. */
function refusalOf(overrides: Record<string, unknown>): string {
  try {
    parseChromeExtensionConfiguration(baselineConfiguration(overrides))
  } catch (error) {
    assert.ok(error instanceof StudyError)
    return `${error.code}: ${error.message}`
  }
  throw new assert.AssertionError({ message: 'the configuration was accepted' })
}

/** Makes a repository that holds the baseline extension and the server. */
async function repositoryWithServer(
  context: TestContext,
  changes: Record<string, string> = {},
): Promise<string> {
  return createRepositoryFixture(context, {
    ...baselineExtensionFiles(),
    ...SERVER_FILES,
    ...changes,
  })
}

// Value: protects=a chat that names a stop in a server, without the server, is told what is missing before anything starts; fails_when=the stop is looked for among the files of the extension, whose refusal names another cause; seam=the public parser; no_claim=the words of the help
test('a stop in a server is refused while the declaration names no server', () => {
  // Arrange
  const stops = [
    PAGE_STOP,
    { path: 'server/routes.js', line: 2, context: 'api-server' },
  ]
  // Act
  const sentence = refusalOf({ stops })
  // Assert
  assert.match(
    sentence,
    /^INVALID_CONFIGURATION: .*stops\[1\]\.context.*needs apiServer, the server that Codebook starts/,
  )
})

// Value: protects=a run on a website's page keeps its own rules, and a server beside it is refused by name; fails_when=such a run starts a server whose requests nobody follows; seam=the public parser; no_claim=what a content script's page sends
test('a server beside the page of a content script is refused', () => {
  // Arrange
  const overrides = {
    surface: { kind: 'content-script' },
    clicks: [{ title: 'Press', selector: '#go' }],
    observe: { kind: 'text', selector: 'h1' },
    stops: [{ path: 'content.js', line: 1, context: 'content-script' }],
    apiServer: SERVER,
  }
  // Act
  const sentence = refusalOf(overrides)
  // Assert
  assert.match(
    sentence,
    /^INVALID_CONFIGURATION: .*apiServer.*use a popup or a page/,
  )
})

for (const { label, seed } of [
  {
    label: 'prepared by the chat as well',
    seed: { storage: { token: 'public' }, secrets: ['token'] },
  },
  {
    label: 'named twice',
    seed: { secrets: ['token', 'token'] },
  },
])
  // Value: protects=one key has one source, so nobody types a value that the seed then replaces; fails_when=both are accepted and the order of the seed decides; seam=the public parser; no_claim=how a typed value is stored
  test(`a storage key that the learner types is refused when it is ${label}`, () => {
    // Act
    const sentence = refusalOf({ seed })
    // Assert
    assert.match(
      sentence,
      /^SEED_INVALID: this key is prepared already; name it once, .*configuration\.seed\.secrets\[\d\]/,
    )
  })

// Value: protects=a server has the launch rules of every other server that Codebook starts; fails_when=a TypeScript entry with plain node, a privileged port or a field nobody reads is accepted and fails later, after a build; seam=the public parser; no_claim=the launch itself
test('a server is refused with a TypeScript entry for plain node, a port that nobody may take, and a field of a page run', () => {
  // Act
  const loader = refusalOf({
    apiServer: { ...SERVER, entry: 'index.ts', loader: 'node' },
  })
  const port = refusalOf({ apiServer: { ...SERVER, port: 80 } })
  const proxyPaths = refusalOf({
    apiServer: { ...SERVER, proxyPaths: ['/api'] },
  })
  // Assert
  assert.match(loader, /apiServer\.loader.*expected "tsx" for a TypeScript/)
  assert.match(port, /apiServer\.port.*expected an integer from 1024 to 65535/)
  assert.match(proxyPaths, /apiServer.*proxyPaths/)
})

for (const { label, stop, sentence } of [
  {
    label: 'outside the server’s folder',
    stop: { path: 'shared/names.js', line: 1 },
    sentence:
      'configuration.stops[1].path must be a file of the server: inside apiServer.packageRoot (server), relative to the repository, and in no installed package.',
  },
  {
    label: 'in an installed package of the server',
    stop: { path: 'server/node_modules/router/index.js', line: 1 },
    sentence:
      'configuration.stops[1].path must be a file of the server: inside apiServer.packageRoot (server), relative to the repository, and in no installed package.',
  },
  {
    label: 'on an empty line',
    stop: { path: 'server/index.js', line: 2 },
    sentence:
      'configuration.stops[1].line is an empty line of server/index.js.',
  },
  {
    label: 'past the end of its file',
    stop: { path: 'server/index.js', line: 40 },
    sentence: 'configuration.stops[1].line is past the end of server/index.js.',
  },
  {
    label: 'in a file that is not there',
    stop: { path: 'server/gone.js', line: 1 },
    sentence: 'configuration.stops[1].path does not exist: server/gone.js.',
  },
  {
    label: 'in a file outside the repository',
    stop: { path: '../elsewhere.js', line: 1 },
    sentence: 'configuration.stops[1].path must stay inside the repository.',
  },
])
  // Value: protects=a wrong stop of the server costs no build and names its own field; fails_when=the stop is accepted and the run ends without it, or the refusal counts the stops of the server alone; seam=the real files; no_claim=whether the debugger can pause on the line
  test(`a stop of the server ${label} is refused by its place in the declaration`, async (context) => {
    // Arrange
    const repositoryRoot = await repositoryWithServer(context)
    const configuration = parsedBaseline({ apiServer: SERVER })
    // Act
    const resolving = resolveExtensionServer(repositoryRoot, {
      ...configuration,
      stops: [
        ...configuration.stops.slice(0, 1),
        { ...stop, context: 'api-server' },
      ],
    })
    // Assert
    await assert.rejects(resolving, (error: unknown) => {
      assert.ok(error instanceof StudyError)
      assert.deepEqual(
        [error.code, error.message],
        ['INVALID_CONFIGURATION', sentence],
      )
      return true
    })
  })

// Value: protects=an ordinary repository, whose manifest stands at the root and whose server stands below it, can be asked about; fails_when=the server's folder is refused for lying in the extension's, or its stop is looked for among the scripts that Chrome loads; seam=the real files and the resolver of the run; no_claim=that Chrome loads the folder
test('a server below a manifest at the root of the repository is accepted, with its stop beside those of the extension', async (context) => {
  // Arrange
  const repositoryRoot = await createRepositoryFixture(context, {
    'manifest.json': JSON.stringify(BASELINE_MANIFEST),
    'popup/popup.html': '<!doctype html><script src="popup.js"></script>\n',
    'popup/popup.js': 'const first = 1\nconsole.log(first)\n',
    'background/worker.js': 'self.second = 2\n',
    ...SERVER_FILES,
  })
  const configuration = parsedBaseline({
    extensionRoot: '.',
    apiServer: SERVER,
    stops: [
      { path: 'server/routes.js', line: 2, context: 'api-server' },
      { ...PAGE_STOP, afterClick: 1 },
    ],
  })
  // Act
  const server = await resolveExtensionServer(repositoryRoot, configuration)
  const run = await resolveChromeExtensionRun({
    repositoryRoot,
    configuration,
    ...(server === undefined ? {} : { server }),
  })
  // Assert
  assert.deepEqual(run.server?.declaration, {
    packageRoot: 'server',
    entry: 'index.js',
    port: 4100,
  })
  assert.deepEqual(run.server?.stops, [
    {
      index: 1,
      path: 'server/routes.js',
      absolutePath: join(repositoryRoot, 'server/routes.js'),
      line: 2,
      context: 'api-server',
      sha256:
        '4c3a8c6899b44588b1fe957ef6b81dae837b02ae297bbef6c8ef629adad003f5',
      text: 'exports.answer = () => {\n  return 1\n}\n',
    },
  ])
  assert.deepEqual(
    run.stops.map(({ index, path, context: side }) => [index, path, side]),
    [[2, 'popup/popup.js', 'page']],
  )
  // The run ends when a file of the server changes, as it does for one of the extension.
  assert.equal(
    run.pinnedHashes[join(repositoryRoot, 'server/routes.js')],
    '4c3a8c6899b44588b1fe957ef6b81dae837b02ae297bbef6c8ef629adad003f5',
  )
})

// Value: protects=a line of a file that both sides load has one breakpoint, so the learner is told that a second run shows the other side; fails_when=one of the two stops silently never pauses; seam=the real files, one of them reached by another spelling; no_claim=two different lines of one file (tools/drive, extension-server-shared)
test('one line that is declared for the extension and for its server is refused', async (context) => {
  // Arrange
  const repositoryRoot = await repositoryWithServer(context, {
    'ext/popup/popup.js': "import '../names.js'\nconst first = 1\n",
    'ext/names.js': 'export const name = 1\n',
  })
  const configuration = parsedBaseline({
    apiServer: { ...SERVER, packageRoot: '.', entry: 'server/index.js' },
    stops: [
      { path: 'names.js', line: 1, context: 'page' },
      { path: 'ext/names.js', line: 1, context: 'api-server' },
    ],
  })
  const server = await resolveExtensionServer(repositoryRoot, configuration)
  // Act
  const resolving = resolveChromeExtensionRun({
    repositoryRoot,
    configuration,
    ...(server === undefined ? {} : { server }),
  })
  // Assert
  await assert.rejects(resolving, (error: unknown) => {
    assert.ok(error instanceof StudyError)
    assert.deepEqual(
      [error.code, error.message],
      [
        'STOP_DUPLICATE',
        'Stops 1 and 2 are one line that the extension and its server both run; a second run shows the other side.',
      ],
    )
    return true
  })
})

// Value: protects=a chat with an earlier skill, and every saved declaration, reads as it did; fails_when=the parsed value gains a member for the server or for typed values, which the start's hash and the history then hold; seam=the public parser; no_claim=the saved formats
test('a declaration without a server parses to the value it had before servers could be declared', async (context) => {
  // Arrange
  const repositoryRoot = await repositoryWithServer(context)
  // Act
  const configuration = parsedBaseline({
    seed: { storage: { theme: 'dark' } },
  })
  const server = await resolveExtensionServer(repositoryRoot, configuration)
  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(configuration)), {
    version: 1,
    adapter: 'chrome-mv3-unpacked',
    book: { bookId: 'interface', revision: 1, nodeId: 'theme', anchorIndex: 0 },
    extensionRoot: 'ext',
    surface: { kind: 'popup' },
    clicks: [{ title: 'Press the button', selector: '#go', kind: 'click' }],
    seed: { storage: { theme: 'dark' } },
    stops: [
      { path: 'popup/popup.js', line: 2, context: 'page' },
      { path: 'background/lib.js', line: 2, context: 'service-worker' },
    ],
    observe: { kind: 'popup' },
  })
  assert.equal(server, undefined)
})

// Value: protects=a folder whose name only begins like the server's is none of it; fails_when=the paths are compared as text, and the stop is set in a file that the server never loads; seam=the real files; no_claim=a link out of the folder
test('a stop in a folder whose name begins like the server’s is refused', async (context) => {
  // Arrange
  const repositoryRoot = await repositoryWithServer(context)
  await mkdir(join(repositoryRoot, 'server-tools'))
  await writeFile(join(repositoryRoot, 'server-tools/run.js'), 'run()\n')
  const configuration = parsedBaseline({
    apiServer: SERVER,
    stops: [{ path: 'server-tools/run.js', line: 1, context: 'api-server' }],
  })
  // Act
  const resolving = resolveExtensionServer(repositoryRoot, configuration)
  // Assert
  await assert.rejects(resolving, { code: 'INVALID_CONFIGURATION' })
})

// Value: protects=a stop in the plain service worker beside the manifest is accepted when the popup alone is built, from a folder of its own; fails_when=the worker is refused for lying above the built folder, as in every extension whose popup has its own package.json; seam=real files and the run's resolver, with the folder as the last build left it; no_claim=the build itself
test('a stop in a plain worker above the folder that is built is accepted', async (context) => {
  // Arrange
  const repositoryRoot = await createRepositoryFixture(context, {
    'manifest.json': JSON.stringify(BASELINE_MANIFEST),
    'popup/popup.html': '<!doctype html><script src="popup.js"></script>\n',
    'popup/popup.js': 'const first = 1\nconsole.log(first)\n',
    'popup/package.json': '{"name":"popup"}',
    'background/worker.js': 'const second = 2\nself.second = second\n',
  })
  const configuration = parsedBaseline({
    adapter: 'project-build',
    extensionRoot: 'popup',
    build: { folder: '..' },
    stops: [
      {
        path: '../background/worker.js',
        line: 2,
        context: 'service-worker',
      },
    ],
  })
  const source = await prepareExtensionSource({ repositoryRoot, configuration })
  // Act
  const run = await resolveChromeExtensionRun({
    repositoryRoot,
    configuration,
    source,
  })
  // Assert
  assert.deepEqual(
    run.stops.map(({ path, line }) => [path, line]),
    [['background/worker.js', 2]],
  )
})

// Value: protects=one line of the server that is declared twice is refused as that, also through a link; fails_when=both are accepted and one of them can never be shown; seam=real files with a link; no_claim=nothing
test('one line of the server that is declared by two paths is refused', async (context) => {
  // Arrange
  const repositoryRoot = await createRepositoryFixture(context, {
    ...baselineExtensionFiles(),
    ...SERVER_FILES,
  })
  await symlink('routes.js', join(repositoryRoot, 'server/link.js'))
  const configuration = parsedBaseline({
    apiServer: SERVER,
    stops: [
      { path: 'server/routes.js', line: 2, context: 'api-server' },
      { path: 'server/link.js', line: 2, context: 'api-server' },
    ],
  })
  // Act
  const resolving = resolveExtensionServer(repositoryRoot, configuration)
  // Assert
  await assert.rejects(resolving, {
    code: 'STOP_DUPLICATE',
    message: 'Stops 1 and 2 are the same.',
  })
})
