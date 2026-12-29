import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { DevelopmentApp } from '../developmentServerAdapter'
import { StudyError } from '../errors'
import { assessViteWorkspace } from '../utils/assessViteWorkspace'
import { isMissingModuleError } from '../utils/isMissingModuleError'
import { launchViteDevelopmentServer } from '../utils/launchViteDevelopmentServer'
import { missingDependencySentenceOf } from '../utils/missingDependencySentenceOf'

import { createViteRepository } from './utils/createViteRepository'
import { freeLoopbackPort } from './utils/freeLoopbackPort'
import { removeTestFolder } from './utils/removeTestFolder'

/** The compiled launcher beside the compiled tests' parent folder. */
const LAUNCHER = join(__dirname, '..', 'viteLauncher.js')

/** Writes one JSON file with its folders. @example await writeJson('/repo/package.json', { name: 'root' }) */
async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value))
}

/**
 * Adds a package of the repository that is linked into `node_modules` and whose build output is missing, as a fresh clone of a workspace has it.
 * @param root - The repository's root.
 * @param scripts - The package's scripts.
 * @returns The package's folder.
 * @example await addUnbuiltPackage(root, { build: 'tsdown' })
 */
async function addUnbuiltPackage(
  root: string,
  scripts: Record<string, string>,
): Promise<string> {
  const folder = join(root, 'packages/react')
  await writeJson(join(folder, 'package.json'), {
    name: '@void/react',
    type: 'module',
    scripts,
    exports: { './plugin': './dist/plugin.mjs' },
  })
  await mkdir(join(root, 'node_modules/@void'), { recursive: true })
  await symlink(folder, join(root, 'node_modules/@void/react'), 'junction')
  return folder
}

/** Makes an empty repository folder that is removed when the test ends. @example const root = await temporaryRepository(context) */
async function temporaryRepository(context: TestContext): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-config-load-')),
  )
  context.after(() => removeTestFolder(root))
  return root
}

/** Starts the product's launcher on a config that imports a module and answers the refusal. @example (await refusalOfConfigThatImports(context, 'not-there', { 'not-there': '1' })).code // => 'VITE_LAUNCHER_FAILED' */
async function refusalOfConfigThatImports(
  context: TestContext,
  module: string,
  devDependencies: Record<string, string>,
  prepare: (root: string) => Promise<unknown> = async () => undefined,
): Promise<StudyError> {
  const repository = await createViteRepository(context)
  await prepare(repository.root)
  await writeJson(join(repository.root, 'package.json'), {
    name: 'app',
    scripts: { dev: 'vite' },
    devDependencies,
  })
  await writeFile(
    join(repository.root, 'vite.config.ts'),
    `import plugin from '${module}'\nexport default { plugins: [plugin()] }\n`,
  )
  await repository.behave({
    port: await freeLoopbackPort(),
    importsModule: module,
  })
  const { signal } = new AbortController()
  let app: DevelopmentApp | undefined
  context.after(() => app?.close())
  const started = launchViteDevelopmentServer(
    {
      workspace: repository.root,
      node: process.execPath,
      record: () => {},
      inspectServer: false,
      signal,
      alive: () => {},
      assertPortFree: async () => {},
      onDeclaredPort: () => {},
      onApp: (value) => {
        app = value
      },
      onStep: () => {},
    },
    await assessViteWorkspace(repository.root, process.execPath, signal),
    LAUNCHER,
  )
  const error: unknown = await started.catch((cause: unknown) => cause)
  assert.ok(error instanceof StudyError, String(error))
  return error
}

/** The start of every refusal below. */
const FAILED =
  "The project's Vite config could not be loaded (Error while resolving the config, vite.config.ts; Vite 8.3.5, mode development): "

// Protects from: a fresh clone whose config loads a package of the same repository that nobody built yet, where the learner hears only that some error stands in a terminal.
test('a config that needs an unbuilt package of the repository is refused with the package and the build to run', async (context) => {
  // Arrange
  const prepare = (root: string): Promise<string> =>
    addUnbuiltPackage(root, { build: 'tsdown' })
  // Act
  const error = await refusalOfConfigThatImports(
    context,
    '@void/react/plugin',
    { '@void/react': 'workspace:*', vite: '8.3.5' },
    prepare,
  )
  // Assert
  assert.equal(error.code, 'VITE_LAUNCHER_FAILED')
  assert.equal(
    error.message,
    `${FAILED}\`@void/react\`, a package of this repository, is not built; run its build script first.`,
  )
})

// Protects from: a project without its install being told to read a terminal.
test('a config that needs a dependency nobody installed is refused with its name and the install to run', async (context) => {
  // Arrange / Act
  const error = await refusalOfConfigThatImports(context, 'not-there', {
    'not-there': '^1.0.0',
    vite: '8.3.5',
  })
  // Assert
  assert.equal(
    error.message,
    `${FAILED}\`not-there\`, a dependency of this app, is not installed; run the repository's install first.`,
  )
  assert.match(
    error.describe().recovery,
    /ask the learner to run what it names \(never run it yourself\)/,
  )
})

// Protects from: a secret of an env folder Codebook does not know yet reaching the chat, in the text, the name or the address of an error.
test('nothing an error holds is shown, not even for a module that is missing', async (context) => {
  // Arrange
  const thrown =
    'data:text/javascript,throw Object.assign(new Error("Cannot find module customdirsecret99"), { code: "ERR_MODULE_NOT_FOUND", name: "customdirsecret99", url: "file:///repo/customdirsecret99.mjs" })'
  // Act
  const error = await refusalOfConfigThatImports(context, thrown, {
    vite: '8.3.5',
  })
  // Assert
  assert.equal(JSON.stringify(error.describe()).includes('customdir'), false)
  assert.equal(
    error.message,
    `${FAILED}the error text is not quoted, because Codebook cannot read the values of the config's envDir before the config resolves; run the project's dev script in a terminal to read the error`,
  )
})

// Protects from: one Vite version, one config format or one bundler whose missing module is not recognized, or an error that only speaks of one.
test('a missing module is known by the code of the error, of a bundled config, rolldown and esbuild alike', () => {
  // Arrange
  const withFields = (fields: object): Error =>
    Object.assign(new Error('Cannot find module'), fields)
  const errors = [
    withFields({ code: 'ERR_MODULE_NOT_FOUND' }),
    withFields({ code: 'MODULE_NOT_FOUND' }),
    withFields({ code: 'ERR_RESOLVE_PACKAGE_ENTRY_FAIL' }),
    withFields({
      errors: [{ pluginCode: 'ERR_RESOLVE_PACKAGE_ENTRY_FAIL' }],
    }),
    withFields({
      errors: [{ detail: { code: 'ERR_RESOLVE_PACKAGE_ENTRY_FAIL' } }],
    }),
    withFields({ errors: [{ code: 'PARSE_ERROR' }] }),
    withFields({}),
    'Cannot find module',
  ]
  // Act
  const answers = errors.map(isMissingModuleError)
  // Assert
  assert.deepEqual(answers, [true, true, true, true, true, false, false, false])
})

// Protects from: a learner sent to build a package that is not theirs or is built, or told a cause the files do not show.
test("the sentence names the app's dependencies that are not installed and the repository's packages that are not built", async (context) => {
  // Arrange
  const root = await temporaryRepository(context)
  const unbuilt = await addUnbuiltPackage(root, {})
  await writeJson(join(root, 'node_modules/broken/package.json'), {
    name: 'broken',
    main: './dist/index.js',
  })
  const sentenceFor = async (
    dependencies: Record<string, string>,
  ): Promise<string | undefined> => {
    await writeJson(join(root, 'apps/web/package.json'), {
      name: 'web',
      dependencies,
    })
    return missingDependencySentenceOf({
      packageRoot: join(root, 'apps/web'),
      repositoryRoot: root,
    })
  }
  // Act
  const sentences = [
    await sentenceFor({ '@void/react': 'workspace:*' }),
    await sentenceFor({ a: '1', b: '1' }),
    await sentenceFor({ a: '1', b: '1', c: '1', d: '1', e: '1' }),
    await sentenceFor({ a: '1', '@void/react': 'workspace:*' }),
    // The package of another project is not the learner's to build.
    await sentenceFor({ broken: '1' }),
  ]
  await writeJson(join(unbuilt, 'dist/plugin.mjs'), {})
  sentences.push(await sentenceFor({ '@void/react': 'workspace:*' }))
  // Assert
  assert.deepEqual(sentences, [
    '`@void/react`, a package of this repository, is not built; build it first.',
    "`a` and `b`, dependencies of this app, are not installed; run the repository's install first.",
    "`a`, `b`, `c` and 2 more, dependencies of this app, are not installed; run the repository's install first.",
    "`a`, a dependency of this app, is not installed; run the repository's install first. `@void/react`, a package of this repository, is not built; build it first.",
    undefined,
    undefined,
  ])
})
