import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { CONFIGURED_PROFILE } from '../configuredProfile'
import {
  VITE_APP_SELECTION_RULE,
  VITE_PLUS_CORE_PACKAGE_NAME,
  VITE_PLUS_MINIMUM_API,
  VITE_SUPPORTED_MAJOR,
  VITE_SUPPORTED_MAJORS,
} from '../constants'
import { ERROR_RECOVERY, StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { nodeTestNativeHelp } from '../nodeTestNativeHelp'
import { readResource } from '../resources'
import { assertTestFileFitsAdapter } from '../utils/assertTestFileFitsAdapter'
import {
  assessViteWorkspace,
  refuseViteMisroute,
} from '../utils/assessViteWorkspace'
import {
  hasViteOrVpDevCommand,
  isVitePlusDevCommand,
  isVitePlusTestCommand,
  parseViteDevScript,
} from '../utils/parseViteDevScript'
import { planNodeTestExecution } from '../utils/planNodeTestExecution'
import { prepareNodeTestLaunch } from '../utils/prepareNodeTestLaunch'
import { readRepositoryAdapterReadiness } from '../utils/readRepositoryAdapterReadiness'
import { readRootClaimBasis } from '../utils/readRootClaimBasis'
import {
  judgeStaticPage,
  otherAdapterOfManifest,
} from '../utils/readStaticPageReadiness'
import { readStatusAdapterReadiness } from '../utils/readStatusAdapterReadiness'
import {
  readVitestPrerequisite,
  readVitestViaVitePlusPrerequisite,
} from '../utils/readVitestPrerequisite'
import { readViteWorkspaceGaps } from '../utils/readViteWorkspaceGaps'
import { requireOwnedVitest } from '../utils/requireOwnedVitest'
import { resolveViteInstallation } from '../utils/resolveViteInstallation'
import { resolveVitePackage } from '../utils/resolveVitePackage'
import { searchRepositoryVitest } from '../utils/searchRepositoryVitest'
import { isViteAppManifest } from '../utils/viteAppManifest'
import { viteHelp } from '../viteHelp'

import { createHarness } from './helpers'
import { readBundledSkillFile } from './utils/readBundledSkillFile'
import { removeTestFolder } from './utils/removeTestFolder'

const SIGNAL = new AbortController().signal
const README_PATH = join(__dirname, '../../README.md')
const PROTOCOL_SOURCE_PATH = join(__dirname, '../../src/protocol.ts')

/** Makes a temporary folder (real path) removed when the test ends. */
async function makeFolder(context: TestContext): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-vite-plus-')),
  )
  context.after(() => removeTestFolder(folder))
  return folder
}

/** Writes a file, creating parent directories as needed. */
async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

/** Computes a SHA-256 hex digest matching Codebook's source/test hash contract. */
function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** Installs a mock `vite` package at `folder`. */
async function installVitePackage(
  folder: string,
  options: {
    name?: string
    version: string
    bundledVersions?: unknown
    bundledViteVersion?: string
    enginesNode?: string
    entryAsDirectory?: boolean
    exportTarget?: string
  },
): Promise<void> {
  const manifest: Record<string, unknown> = {
    name: options.name ?? 'vite',
    version: options.version,
    type: 'module',
    exports: {
      '.': { import: options.exportTarget ?? './index.mjs' },
      './package.json': './package.json',
    },
  }
  if (options.bundledVersions !== undefined)
    manifest.bundledVersions = options.bundledVersions
  else if (options.bundledViteVersion !== undefined)
    manifest.bundledVersions = { vite: options.bundledViteVersion }
  if (options.enginesNode !== undefined)
    manifest.engines = { node: options.enginesNode }
  await put(join(folder, 'package.json'), JSON.stringify(manifest))
  if (options.entryAsDirectory)
    await mkdir(join(folder, 'index.mjs'), { recursive: true })
  else await put(join(folder, 'index.mjs'), 'export const version = "mock"\n')
}

/** Installs a mock `vitest` package at `folder`. */
async function installVitestPackage(
  folder: string,
  options: {
    name?: string
    version: string
    missingProgram?: boolean
    programAsDirectory?: boolean
  },
): Promise<void> {
  await put(
    join(folder, 'package.json'),
    JSON.stringify({
      name: options.name ?? 'vitest',
      version: options.version,
    }),
  )
  if (options.missingProgram) return
  if (options.programAsDirectory)
    await mkdir(join(folder, 'vitest.mjs'), { recursive: true })
  else await put(join(folder, 'vitest.mjs'), 'export {}\n')
}

/** Installs a pnpm-style `vite-plus` virtual-store layout under `root` and symlinks `linkHost/node_modules/vite-plus` to it. */
async function installPnpmVitePlus(
  root: string,
  linkHost: string,
  options: {
    vitePlusName?: string
    coreVersion?: string
    bundledVersions?: unknown
    bundledViteVersion?: string
    vitestVersion?: string
    omitCore?: boolean
    omitVitest?: boolean
    vitestProgramMissing?: boolean
    coreEntryAsDirectory?: boolean
    coreExportTarget?: string
  } = {},
): Promise<{
  vitePlusReal: string
  coreReal: string
  vitestReal: string
}> {
  const storeNodeModules = join(
    root,
    'node_modules/.pnpm/vite-plus@1.11.0/node_modules',
  )
  const vitePlusReal = join(storeNodeModules, 'vite-plus')
  const coreReal = join(
    root,
    `node_modules/.pnpm/@voidzero-dev+vite-plus-core@${options.coreVersion ?? '8.4.4000'}/node_modules/@voidzero-dev/vite-plus-core`,
  )
  const vitestReal = join(
    root,
    `node_modules/.pnpm/vitest@${options.vitestVersion ?? '5.1.2'}/node_modules/vitest`,
  )
  await put(
    join(vitePlusReal, 'package.json'),
    JSON.stringify({
      name: options.vitePlusName ?? 'vite-plus',
      version: '1.11.0',
      exports: { '.': './index.mjs', './package.json': './package.json' },
    }),
  )
  await put(join(vitePlusReal, 'index.mjs'), 'export {}\n')
  if (!options.omitCore) {
    await installVitePackage(coreReal, {
      name: VITE_PLUS_CORE_PACKAGE_NAME,
      version: options.coreVersion ?? '8.4.4000',
      bundledVersions: options.bundledVersions,
      bundledViteVersion:
        options.bundledVersions === undefined
          ? (options.bundledViteVersion ?? '8.4.4')
          : undefined,
      enginesNode: '^20.19.0 || >=22.12.0',
      entryAsDirectory: options.coreEntryAsDirectory,
      exportTarget: options.coreExportTarget,
    })
    await symlink(coreReal, join(storeNodeModules, 'vite'))
  }
  if (!options.omitVitest) {
    await installVitestPackage(vitestReal, {
      version: options.vitestVersion ?? '5.1.2',
      missingProgram: options.vitestProgramMissing,
    })
    await symlink(vitestReal, join(storeNodeModules, 'vitest'))
  }
  await mkdir(join(linkHost, 'node_modules'), { recursive: true })
  await symlink(vitePlusReal, join(linkHost, 'node_modules/vite-plus'))
  return { vitePlusReal, coreReal, vitestReal }
}

/** Captures an expected StudyError rejection. */
async function expectStudyError(
  promise: Promise<unknown>,
): Promise<StudyError> {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof StudyError, `Expected StudyError, got ${error}`)
    return error
  }
  assert.fail('Expected StudyError refusal, but promise resolved')
}

// Value: protects=an app on an older Vite that works (4 to 7) is accepted by vite-dev, while one whose maps cannot be tied to the file (3) and one nobody tried (9) are refused with that reason; fails_when=Vite 4 to 7 is rejected, or Vite 3 or 9 passes; no_claim=running Vite itself
test('vite-dev accepts Vite 4 to 7 apps and refuses Vite 3 and Vite 9 with the reason', async (context) => {
  // Arrange
  const vite3Root = await makeFolder(context)
  await put(
    join(vite3Root, 'package.json'),
    JSON.stringify({
      name: 'vite3-app',
      devDependencies: { vite: '^3.2.11' },
      scripts: { dev: 'vite' },
    }),
  )
  await installVitePackage(join(vite3Root, 'node_modules/vite'), {
    version: '3.2.11',
  })

  // Arrange: the two majors before environments existed
  const olderRoots = await Promise.all(
    ['4.5.14', '5.4.21'].map(async (version) => {
      const root = await makeFolder(context)
      await put(
        join(root, 'package.json'),
        JSON.stringify({
          name: 'older-app',
          devDependencies: { vite: version },
          scripts: { dev: 'vite' },
        }),
      )
      await installVitePackage(join(root, 'node_modules/vite'), { version })
      return root
    }),
  )

  const vite6Root = await makeFolder(context)
  await put(
    join(vite6Root, 'package.json'),
    JSON.stringify({
      name: 'vite6-app',
      devDependencies: { vite: '^6.4.6' },
      scripts: { dev: 'vite --port 4173' },
    }),
  )
  await installVitePackage(join(vite6Root, 'node_modules/vite'), {
    version: '6.4.6',
    enginesNode: '^18.0.0 || ^20.0.0 || >=22.0.0',
  })

  const vite7Root = await makeFolder(context)
  await put(
    join(vite7Root, 'package.json'),
    JSON.stringify({
      name: 'sandbox',
      devDependencies: { vite: '^7.3.8' },
      scripts: { dev: 'SVELTE_INSPECTOR_OPTIONS=false vite --host' },
    }),
  )
  await installVitePackage(join(vite7Root, 'node_modules/vite'), {
    version: '7.3.8',
    enginesNode: '^20.19.0 || >=22.12.0',
  })

  const vite9Root = await makeFolder(context)
  await put(
    join(vite9Root, 'package.json'),
    JSON.stringify({
      name: 'vite9-app',
      devDependencies: { vite: '^9.0.0' },
      scripts: { dev: 'vite' },
    }),
  )
  await installVitePackage(join(vite9Root, 'node_modules/vite'), {
    version: '9.0.0',
  })

  // Act
  const refusal3 = await expectStudyError(
    assessViteWorkspace(vite3Root, process.execPath, SIGNAL),
  )
  const assessedOlder = await Promise.all(
    olderRoots.map((root) =>
      assessViteWorkspace(root, process.execPath, SIGNAL),
    ),
  )
  const assessed6 = await assessViteWorkspace(
    vite6Root,
    process.execPath,
    SIGNAL,
  )
  const readiness6 = await readRepositoryAdapterReadiness(
    vite6Root,
    process.execPath,
    SIGNAL,
  )
  const assessed7 = await assessViteWorkspace(
    vite7Root,
    process.execPath,
    SIGNAL,
  )
  const readiness7 = await readRepositoryAdapterReadiness(
    vite7Root,
    process.execPath,
    SIGNAL,
  )
  const refusal9 = await expectStudyError(
    assessViteWorkspace(vite9Root, process.execPath, SIGNAL),
  )

  // Assert
  assert.equal(refusal3.code, 'VITE_UNSUPPORTED')
  assert.equal(
    refusal3.message,
    'Vite 3.2.11 is installed; Codebook supports Vite 4 to 8: the source maps of Vite 3 and older name a file in a form that Codebook cannot tie to the module the page loaded; a newer major than these has not been tried with Codebook.',
  )
  assert.deepEqual(
    assessedOlder.map(({ installation }) => installation.major),
    [4, 5],
  )
  assert.equal(assessed6.installation.major, 6)
  assert.equal(assessed6.installation.version, '6.4.6')
  assert.equal(readiness6['vite-dev'].ready, true)
  assert.equal(readiness6['vite-dev'].supported, true)
  assert.deepEqual(readiness6['vite-dev'].supportedMajors, [4, 5, 6, 7, 8])
  assert.equal(assessed7.installation.major, 7)
  assert.equal(assessed7.installation.version, '7.3.8')
  assert.deepEqual(assessed7.script.assignments, {
    SVELTE_INSPECTOR_OPTIONS: 'false',
  })
  assert.equal(readiness7['vite-dev'].ready, true)
  assert.equal(readiness7['vite-dev'].supported, true)
  assert.equal(readiness7['vite-dev'].supportedMajor, 8)
  assert.deepEqual(readiness7['vite-dev'].supportedMajors, [4, 5, 6, 7, 8])
  assert.equal(refusal9.code, 'VITE_UNSUPPORTED')
  assert.equal(
    refusal9.message,
    'Vite 9.0.0 is installed; Codebook supports Vite 4 to 8: the source maps of Vite 3 and older name a file in a form that Codebook cannot tie to the module the page loaded; a newer major than these has not been tried with Codebook.',
  )
})

// Value: protects=parseViteDevScript accepts vp dev with allowed flags, refuses bare vp, vp serve, and line breaks, and exposes command-header helpers for precedence and discovery; fails_when=vp dev is rejected or bare vp / vp serve / line breaks pass; no_claim=running vp
test('parseViteDevScript accepts vp dev and refuses bare vp, vp serve, and line breaks', () => {
  // Arrange / Act
  const plainVpDev = parseViteDevScript('vp dev')
  const fullVpDev = parseViteDevScript(
    'FOO=1 vp dev --host --open --port 5175 --mode staging --config vite.app.ts',
    '/repo/playground/spa',
  )
  const plainVite = parseViteDevScript('vite dev')
  const bareVp = parseViteDevScript('vp')
  const vpServe = parseViteDevScript('vp serve')
  const vpTest = parseViteDevScript('vp test')
  const vpMultiline = parseViteDevScript('vp\ndev')
  const vpChained = parseViteDevScript('vp dev && echo hi')
  const vpOutsideConfig = parseViteDevScript(
    'vp dev --config ../outside.ts',
    '/repo/playground/spa',
  )

  // Assert
  assert.deepEqual(plainVpDev, {
    accepted: true,
    script: {
      assignments: {},
      subcommand: 'dev',
      port: undefined,
      mode: undefined,
      configFile: undefined,
      viaVitePlus: true,
    },
  })
  assert.deepEqual(fullVpDev, {
    accepted: true,
    script: {
      assignments: { FOO: '1' },
      subcommand: 'dev',
      port: 5175,
      mode: 'staging',
      configFile: 'vite.app.ts',
      viaVitePlus: true,
    },
  })
  assert.equal(plainVite.accepted && plainVite.script.viaVitePlus, undefined)
  assert.deepEqual(bareVp, {
    accepted: false,
    refused: ['the command word vp without dev (use vp dev)'],
  })
  assert.deepEqual(vpServe, {
    accepted: false,
    refused: ['the subcommand serve is not supported by vp (use vp dev)'],
  })
  assert.deepEqual(vpTest, {
    accepted: false,
    refused: ['the command word vp without dev (use vp dev)'],
  })
  assert.deepEqual(vpMultiline, {
    accepted: false,
    refused: ['a line break'],
  })
  assert.equal(vpChained.accepted, false)
  assert.equal(vpOutsideConfig.accepted, false)
  assert.equal(isVitePlusDevCommand('FOO=1 vp dev --strictPort'), true)
  assert.equal(
    isVitePlusDevCommand('cross-env FOO=1 vp dev --strictPort'),
    true,
  )
  assert.equal(isVitePlusDevCommand('env FOO=1 vp dev'), true)
  assert.equal(isVitePlusDevCommand('vp serve'), true)
  assert.equal(isVitePlusDevCommand('vp --port 3000'), true)
  assert.equal(isVitePlusDevCommand('vp\ndev'), true)
  assert.equal(isVitePlusDevCommand('LABEL=two\u00a0words vp dev'), true)
  assert.equal(isVitePlusDevCommand('vp -C packages/ui test watch'), false)
  assert.equal(isVitePlusDevCommand('vp test run'), false)
  assert.equal(isVitePlusDevCommand('vite --port 4173'), false)
  assert.equal(isVitePlusTestCommand('NODE_ENV=test vp test run'), true)
  assert.equal(isVitePlusTestCommand('cross-env CI=1 vp test'), true)
  assert.equal(isVitePlusTestCommand('vitest run'), false)
  assert.equal(
    hasViteOrVpDevCommand('cross-env FOO=1 vp dev --strictPort'),
    true,
  )
  assert.equal(hasViteOrVpDevCommand('vp --port 3000'), true)
  assert.equal(hasViteOrVpDevCommand('vp -C packages/ui test watch'), false)
  assert.equal(hasViteOrVpDevCommand('vp serve'), true)
  assert.equal(hasViteOrVpDevCommand('vp test run'), false)
  assert.equal(hasViteOrVpDevCommand('node server.js'), false)
  const nulAssignment = parseViteDevScript('APP_LABEL=plainvalue\u0000x vp dev')
  assert.deepEqual(nulAssignment, {
    accepted: false,
    refused: ['a control character'],
  })
  assert.equal(JSON.stringify(nulAssignment).includes('plainvalue'), false)
  const ansiOption = parseViteDevScript('vp dev --\u001b[31mfoo')
  assert.deepEqual(ansiOption, {
    accepted: false,
    refused: ['a control character'],
  })
})

// Value: protects=@voidzero-dev/vite-plus-core uses bundledVersions.vite for effective Vite version/major and refuses malformed bundledVersions with coded VITE_UNSUPPORTED rather than raw ZodError; fails_when=core version is misread as Vite major or malformed bundledVersions crashes uncaught; no_claim=running Vite+
test('@voidzero-dev/vite-plus-core uses bundledVersions.vite and refuses malformed bundledVersions with VITE_UNSUPPORTED', async (context) => {
  // Arrange: core 1.6.0 bundling Vite 8.3.7 at repository root
  const root16 = await makeFolder(context)
  await put(
    join(root16, 'package.json'),
    JSON.stringify({
      name: 'vp-app',
      devDependencies: { 'vite-plus': '1.6.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await put(join(root16, 'index.html'), '<!doctype html><h1>VP16</h1>')
  await installPnpmVitePlus(root16, root16, {
    coreVersion: '1.6.0',
    bundledViteVersion: '8.3.7',
  })

  // Arrange: core bundling unsupported Vite 3.2.0
  const rootOld = await makeFolder(context)
  await put(
    join(rootOld, 'package.json'),
    JSON.stringify({
      name: 'vp-old',
      devDependencies: { 'vite-plus': '0.9.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await put(join(rootOld, 'index.html'), '<!doctype html><h1>VPOld</h1>')
  await installPnpmVitePlus(rootOld, rootOld, {
    coreVersion: '8.0.0',
    bundledViteVersion: '3.2.0',
  })

  // Arrange: malformed bundledVersions (null and non-string vite)
  const rootMalformed = await makeFolder(context)
  await put(
    join(rootMalformed, 'package.json'),
    JSON.stringify({
      name: 'vp-bad',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await put(join(rootMalformed, 'index.html'), '<!doctype html><h1>VPBad</h1>')
  await installPnpmVitePlus(rootMalformed, rootMalformed, {
    coreVersion: '8.4.4000',
    bundledVersions: { vite: 8 },
  })

  // Act
  const assessed16 = await assessViteWorkspace(root16, process.execPath, SIGNAL)
  const refusalOld = await expectStudyError(
    assessViteWorkspace(rootOld, process.execPath, SIGNAL),
  )
  const refusalMalformed = await expectStudyError(
    assessViteWorkspace(rootMalformed, process.execPath, SIGNAL),
  )

  // Assert
  assert.equal(assessed16.installation.version, '8.3.7')
  assert.equal(assessed16.installation.packageVersion, '1.6.0')
  assert.equal(assessed16.installation.major, 8)
  assert.equal(refusalOld.code, 'VITE_UNSUPPORTED')
  assert.equal(
    refusalOld.message,
    'Vite 3.2.0 is installed; Codebook supports Vite 4 to 8: the source maps of Vite 3 and older name a file in a form that Codebook cannot tie to the module the page loaded; a newer major than these has not been tried with Codebook.',
  )
  assert.equal(refusalMalformed.code, 'VITE_UNSUPPORTED')
  assert.ok(refusalMalformed.message.includes('bundledVersions.vite'))
})

// Value: protects=command-aware Vite resolution prevents an unrelated local or hoisted vite from shadowing vite-plus for vp dev (including refused vp scripts and root apps) and keeps plain vite on direct node_modules/vite; fails_when=wrong source wins or refused vp script surfaces unrelated Vite 3 error; no_claim=Vite launcher startup
test('vp dev prefers vite-plus (even on refused vp flags and at root) while plain vite resolves direct vite only', async (context) => {
  // Arrange: monorepo with hoisted vite-plus (8.4.4) at root AND unrelated vite@3.2.0 inside nested spa
  const root = await makeFolder(context)
  await installPnpmVitePlus(root, root, {
    coreVersion: '8.4.4000',
    bundledViteVersion: '8.4.4',
  })
  const spa = join(root, 'playground/spa')
  await put(
    join(spa, 'package.json'),
    JSON.stringify({
      name: 'spa',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await installVitePackage(join(spa, 'node_modules/vite'), {
    version: '3.2.0',
  })

  // Arrange: refused vp script (`vp dev --strictPort`) alongside unrelated vite@3.2.0 must report --strictPort, not Vite 3
  const refusedVpSpa = join(root, 'playground/strict')
  await put(
    join(refusedVpSpa, 'package.json'),
    JSON.stringify({
      name: 'strict-spa',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev --strictPort' },
    }),
  )
  await installVitePackage(join(refusedVpSpa, 'node_modules/vite'), {
    version: '3.2.0',
  })

  // Arrange: root vp dev app with BOTH node_modules/vite@3.2.0 and node_modules/vite-plus (8.4.4)
  const rootVp = await makeFolder(context)
  await put(
    join(rootVp, 'package.json'),
    JSON.stringify({
      name: 'root-vp',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await put(join(rootVp, 'index.html'), '<!doctype html><h1>RootVP</h1>')
  await installVitePackage(join(rootVp, 'node_modules/vite'), {
    version: '3.2.0',
  })
  await installPnpmVitePlus(rootVp, rootVp, {
    coreVersion: '8.4.4000',
    bundledViteVersion: '8.4.4',
  })

  // Arrange: root vp dev app with NO vite-plus and only unrelated plain vite@7.3.8 must not treat plain vite as Vite+
  const rootVpMissing = await makeFolder(context)
  await put(
    join(rootVpMissing, 'package.json'),
    JSON.stringify({
      name: 'root-vp-missing',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await installVitePackage(join(rootVpMissing, 'node_modules/vite'), {
    version: '7.3.8',
  })

  // Arrange: nested plain-vite app with hoisted vite@7.3.8 at root AND local vite-plus (8.4.4)
  const rootPlain = await makeFolder(context)
  await installVitePackage(join(rootPlain, 'node_modules/vite'), {
    version: '7.3.8',
    enginesNode: '^20.19.0 || >=22.12.0',
  })
  const plainApp = join(rootPlain, 'apps/web')
  await put(
    join(plainApp, 'package.json'),
    JSON.stringify({
      name: 'web',
      devDependencies: { vite: '^7.3.8' },
      scripts: { dev: 'vite' },
    }),
  )
  await installPnpmVitePlus(rootPlain, plainApp, {
    coreVersion: '8.4.4000',
    bundledViteVersion: '8.4.4',
  })

  // Act
  const spaAssessed = await assessViteWorkspace(
    spa,
    process.execPath,
    SIGNAL,
    root,
  )
  const refusedVpError = await expectStudyError(
    assessViteWorkspace(refusedVpSpa, process.execPath, SIGNAL, root),
  )
  const rootVpAssessed = await assessViteWorkspace(
    rootVp,
    process.execPath,
    SIGNAL,
  )
  const rootVpMissingLookup = await resolveViteInstallation(
    rootVpMissing,
    undefined,
    true,
  )
  const plainAssessed = await assessViteWorkspace(
    plainApp,
    process.execPath,
    SIGNAL,
    rootPlain,
  )

  // Assert
  assert.equal(spaAssessed.installation.version, '8.4.4')
  assert.equal(spaAssessed.installation.packageVersion, '8.4.4000')
  assert.equal(refusedVpError.code, 'VITE_UNSUPPORTED')
  assert.ok(refusedVpError.message.includes('--strictPort'))
  assert.ok(!refusedVpError.message.includes('3.2.0'))
  assert.equal(rootVpAssessed.installation.version, '8.4.4')
  assert.deepEqual(rootVpMissingLookup, {
    found: false,
    reason: 'not-installed',
  })
  assert.equal(plainAssessed.installation.version, '7.3.8')
})

// Value: protects=both root and nested vite-plus resolution enforce containment, manifest identity, and regular-file entries without silently falling back to direct vite; fails_when=outside symlink, spoofed manifest, or escaping entry passes or falls back to direct vite; no_claim=direct root vite resolution
test('root and nested vite-plus resolution reject outside symlinks, spoofed manifests, and escaping entries without falling back to direct vite', async (context) => {
  // Arrange: outside symlink for vite-plus (at root, beside direct vite@8.3.5 to prove no silent fallback)
  const outside = await makeFolder(context)
  await put(
    join(outside, 'vite-plus/package.json'),
    JSON.stringify({ name: 'vite-plus', version: '1.11.0' }),
  )
  await put(join(outside, 'evil.mjs'), 'export const version = "8.3.5"\n')
  const repoOutside = await makeFolder(context)
  await installVitePackage(join(repoOutside, 'node_modules/vite'), {
    version: '8.3.5',
  })
  await symlink(
    join(outside, 'vite-plus'),
    join(repoOutside, 'node_modules/vite-plus'),
  )

  // Arrange: nested outside symlink
  const repoNestedOutside = await makeFolder(context)
  const appOutside = join(repoNestedOutside, 'apps/spa')
  await mkdir(join(appOutside, 'node_modules'), { recursive: true })
  await symlink(
    join(outside, 'vite-plus'),
    join(appOutside, 'node_modules/vite-plus'),
  )

  // Arrange: spoofed vite-plus manifest (wrong package name) at root with direct vite present
  const repoSpoof = await makeFolder(context)
  await installVitePackage(join(repoSpoof, 'node_modules/vite'), {
    version: '8.3.5',
  })
  await installPnpmVitePlus(repoSpoof, repoSpoof, {
    vitePlusName: 'not-vite-plus',
  })

  // Arrange: core entry is a directory instead of a regular file (nested)
  const repoDirEntry = await makeFolder(context)
  const appDirEntry = join(repoDirEntry, 'apps/spa')
  await installPnpmVitePlus(repoDirEntry, appDirEntry, {
    coreEntryAsDirectory: true,
  })

  // Arrange: root vite-plus core whose ESM entry symlinks outside the repository
  const repoEscapeEntry = await makeFolder(context)
  const { coreReal } = await installPnpmVitePlus(
    repoEscapeEntry,
    repoEscapeEntry,
  )
  await rm(join(coreReal, 'index.mjs'))
  await symlink(join(outside, 'evil.mjs'), join(coreReal, 'index.mjs'))

  // Act
  const rootOutsideLookup = await resolveViteInstallation(
    repoOutside,
    undefined,
    true,
  )
  const nestedOutsideLookup = await resolveViteInstallation(
    appOutside,
    repoNestedOutside,
    true,
  )
  const rootSpoofLookup = await resolveViteInstallation(
    repoSpoof,
    undefined,
    true,
  )
  const dirEntryLookup = await resolveViteInstallation(
    appDirEntry,
    repoDirEntry,
    true,
  )
  const rootEscapeEntryLookup = await resolveViteInstallation(
    repoEscapeEntry,
    undefined,
    true,
  )

  // Assert
  assert.deepEqual(rootOutsideLookup, {
    found: false,
    reason: 'outside-repository',
  })
  assert.deepEqual(nestedOutsideLookup, {
    found: false,
    reason: 'outside-repository',
  })
  assert.deepEqual(rootSpoofLookup, { found: false, reason: 'not-vite' })
  assert.deepEqual(dirEntryLookup, { found: false, reason: 'not-vite' })
  assert.deepEqual(rootEscapeEntryLookup, {
    found: false,
    reason: 'outside-repository',
  })
})

// Value: protects=Next.js + tooling-only vite-plus repos keep ADAPTER_MISROUTE and refuseViteMisroute never steers tooling-only vite-plus repos to vite-dev while still catching real vp dev root apps; fails_when=tooling-only vite-plus triggers ADAPTER_MISROUTE or hides Next misroute; no_claim=running Next or Vite
test('tooling-only vite-plus keeps Next ADAPTER_MISROUTE and does not trigger refuseViteMisroute, while real vp dev root apps do', async (context) => {
  // Arrange: Next.js app that also installs vite-plus only for vp fmt/test
  const nextWithVitePlus = await makeFolder(context)
  await put(
    join(nextWithVitePlus, 'package.json'),
    JSON.stringify({
      name: 'next-with-vp',
      dependencies: { next: '16.0.1' },
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'next dev', test: 'vp test run' },
    }),
  )
  await put(
    join(nextWithVitePlus, 'node_modules/next/dist/bin/next'),
    '#!/usr/bin/env node\n',
  )
  await installPnpmVitePlus(nextWithVitePlus, nextWithVitePlus)

  // Arrange: tooling-only vite-plus repo (no Next, no vp dev, no index.html)
  const toolingOnly = await makeFolder(context)
  await put(
    join(toolingOnly, 'package.json'),
    JSON.stringify({
      name: 'tooling-only',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { fmt: 'vp fmt', test: 'vp test run' },
    }),
  )
  await installPnpmVitePlus(toolingOnly, toolingOnly)

  // Arrange: real root vp dev web app (no Next)
  const vpApp = await makeFolder(context)
  await put(
    join(vpApp, 'package.json'),
    JSON.stringify({
      name: 'vp-web',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await put(join(vpApp, 'index.html'), '<!doctype html><h1>VP</h1>')
  await installPnpmVitePlus(vpApp, vpApp, {
    coreVersion: '8.4.4000',
    bundledViteVersion: '8.4.4',
  })

  // Act
  const nextMisroute = await expectStudyError(
    assessViteWorkspace(nextWithVitePlus, process.execPath, SIGNAL),
  )
  await assert.doesNotReject(() => refuseViteMisroute(toolingOnly))
  const vpMisroute = await expectStudyError(refuseViteMisroute(vpApp))

  // Assert
  assert.equal(nextMisroute.code, 'ADAPTER_MISROUTE')
  assert.ok(nextMisroute.message.includes('next-dev-webpack'))
  assert.equal(vpMisroute.code, 'ADAPTER_MISROUTE')
  assert.ok(vpMisroute.message.includes('Vite 8.4.4'))
  assert.ok(vpMisroute.message.includes('vite-dev'))
})

// Value: protects=vite-plus-only app detection aligns vite-dev and static-page so tooling-only repos stay static-page eligible, monorepo roots without index.html avoid circular refusals, and vite-plus SPAs with refused vp flags stay under vite-dev instead of leaking into static-page; fails_when=either adapter disagrees or leaks; no_claim=vite-dev start itself
test('vite-plus-only app detection keeps vite-dev and static-page aligned across SPAs, monorepo roots, tooling-only repos, and refused vp scripts', async (context) => {
  // Arrange: real vite-plus SPA with vp dev + index.html
  const spaDir = await makeFolder(context)
  const spaManifest = {
    name: 'spa',
    devDependencies: { 'vite-plus': '1.11.0' },
    scripts: { dev: 'vp dev' },
  }
  await put(join(spaDir, 'package.json'), JSON.stringify(spaManifest))
  await put(join(spaDir, 'index.html'), '<!doctype html><h1>SPA</h1>')

  // Arrange: monorepo root declaring vite-plus with vp dev, NO index.html, and a plain demo.html
  const monorepoRoot = await makeFolder(context)
  const monorepoManifest = {
    name: 'monorepo',
    devDependencies: { 'vite-plus': '1.11.0' },
    scripts: { dev: 'vp dev' },
  }
  await put(
    join(monorepoRoot, 'package.json'),
    JSON.stringify(monorepoManifest),
  )
  await put(
    join(monorepoRoot, 'demo.html'),
    '<!doctype html><script>console.log(1)</script>',
  )

  // Arrange: plain static HTML page using vite-plus only for vp fmt/lint/test
  const staticDir = await makeFolder(context)
  const staticManifest = {
    name: 'plain-site',
    devDependencies: { 'vite-plus': '1.11.0' },
    scripts: { test: 'vp test run', fmt: 'vp fmt' },
  }
  await put(join(staticDir, 'package.json'), JSON.stringify(staticManifest))
  await put(
    join(staticDir, 'index.html'),
    '<!doctype html><script>console.log(1)</script>',
  )

  // Arrange: vite-plus SPA with refused vp dev flag (`--strictPort` or escaping `--config`) must stay vite-dev (not ready) and NEVER leak into static-page
  const strictSpaDir = await makeFolder(context)
  const strictSpaManifest = {
    name: 'strict-spa',
    devDependencies: { 'vite-plus': '1.11.0' },
    scripts: { dev: 'vp dev --strictPort' },
  }
  await put(
    join(strictSpaDir, 'package.json'),
    JSON.stringify(strictSpaManifest),
  )
  await put(join(strictSpaDir, 'index.html'), '<!doctype html><h1>Strict</h1>')

  // Arrange: nested tooling-only package for resolveVitePackage not-a-vite-app wording check
  const nestedRepo = await makeFolder(context)
  await put(
    join(nestedRepo, 'tools/pkg/package.json'),
    JSON.stringify(staticManifest),
  )

  // Act
  const spaIsVite = await isViteAppManifest(spaManifest, spaDir)
  const monorepoIsVite = await isViteAppManifest(monorepoManifest, monorepoRoot)
  const staticIsVite = await isViteAppManifest(staticManifest, staticDir)
  const strictSpaIsVite = await isViteAppManifest(
    strictSpaManifest,
    strictSpaDir,
  )
  const spaOtherAdapter = await otherAdapterOfManifest(spaManifest, spaDir)
  const monorepoOtherAdapter = await otherAdapterOfManifest(
    monorepoManifest,
    monorepoRoot,
  )
  const staticOtherAdapter = await otherAdapterOfManifest(
    staticManifest,
    staticDir,
  )
  const strictSpaOtherAdapter = await otherAdapterOfManifest(
    strictSpaManifest,
    strictSpaDir,
  )
  const { problem: monorepoDemoProblem } = await judgeStaticPage(
    monorepoRoot,
    '/demo.html',
  )
  const { problem: staticProblem } = await judgeStaticPage(staticDir, '/')
  const notAViteAppError = await expectStudyError(
    resolveVitePackage(nestedRepo, 'tools/pkg'),
  )

  // Assert
  assert.equal(spaIsVite, true)
  assert.equal(monorepoIsVite, false)
  assert.equal(staticIsVite, false)
  assert.equal(strictSpaIsVite, true)
  assert.equal(spaOtherAdapter, 'vite-dev')
  assert.equal(monorepoOtherAdapter, undefined)
  assert.equal(staticOtherAdapter, undefined)
  assert.equal(strictSpaOtherAdapter, 'vite-dev')
  assert.equal(monorepoDemoProblem, undefined)
  assert.equal(staticProblem, undefined)
  assert.equal(notAViteAppError.code, 'INVALID_CONFIGURATION')
  assert.ok(notAViteAppError.message.includes('vite-plus'))
})

// Value: protects=node-test resolves repository-owned Vitest bundled through vite-plus (pnpm virtual store and npm/yarn layouts) while stopping at pnpm's .pnpm boundary and distinguishing broken in-repo links from outside escapes; fails_when=broken link reports links-outside, .pnpm climbs into top-level node_modules, or valid vite-plus Vitest is missed; no_claim=running Vitest itself
test('readVitestPrerequisite and readVitestViaVitePlusPrerequisite enforce manifest identity, regular-file entry, .pnpm boundary, and truthful broken-link states', async (context) => {
  // Arrange: valid pnpm vite-plus layout with vitest 5.1.2
  const repoValid = await makeFolder(context)
  const { vitestReal } = await installPnpmVitePlus(repoValid, repoValid, {
    vitestVersion: '5.1.2',
  })

  // Arrange: incomplete pnpm vite-plus (missing sibling vitest in .pnpm) beside unrelated top-level node_modules/vitest@3.2.4 must NOT climb out of .pnpm
  const repoPnpmIncomplete = await makeFolder(context)
  await installPnpmVitePlus(repoPnpmIncomplete, repoPnpmIncomplete, {
    omitVitest: true,
  })
  await installVitestPackage(join(repoPnpmIncomplete, 'node_modules/vitest'), {
    version: '3.2.4',
  })

  // Arrange: npm/yarn hoisted layout where vite-plus is in packages/app/node_modules and vitest is hoisted to root/node_modules
  const repoHoisted = await makeFolder(context)
  const hoistedApp = join(repoHoisted, 'packages/app')
  await put(
    join(hoistedApp, 'node_modules/vite-plus/package.json'),
    JSON.stringify({ name: 'vite-plus', version: '1.11.0' }),
  )
  await installVitestPackage(join(repoHoisted, 'node_modules/vitest'), {
    version: '5.0.8',
  })

  // Arrange: broken in-repo vite-plus symlink must report unreadable-version, NOT links-outside
  const repoBroken = await makeFolder(context)
  await mkdir(join(repoBroken, 'node_modules'), { recursive: true })
  await symlink(
    join(repoBroken, 'node_modules/.pnpm/missing-target'),
    join(repoBroken, 'node_modules/vite-plus'),
  )

  // Arrange: direct vitest with wrong package name and directory vitest.mjs
  const repoSpoof = await makeFolder(context)
  await installVitestPackage(join(repoSpoof, 'node_modules/vitest'), {
    name: 'not-vitest',
    version: '5.0.0',
  })
  const repoDirProgram = await makeFolder(context)
  await installVitestPackage(join(repoDirProgram, 'node_modules/vitest'), {
    version: '5.0.0',
    programAsDirectory: true,
  })

  // Arrange: vite-plus whose bundled vitest symlinks outside repository
  const outside = await makeFolder(context)
  await installVitestPackage(join(outside, 'vitest'), { version: '5.1.2' })
  const repoEscape = await makeFolder(context)
  await put(
    join(repoEscape, 'node_modules/vite-plus/package.json'),
    JSON.stringify({ name: 'vite-plus', version: '1.11.0' }),
  )
  await mkdir(join(repoEscape, 'node_modules/vite-plus/node_modules'), {
    recursive: true,
  })
  await symlink(
    join(outside, 'vitest'),
    join(repoEscape, 'node_modules/vite-plus/node_modules/vitest'),
  )

  // Act
  const validResult = await readVitestViaVitePlusPrerequisite(
    repoValid,
    repoValid,
  )
  const pnpmIncompleteResult = await readVitestViaVitePlusPrerequisite(
    repoPnpmIncomplete,
    repoPnpmIncomplete,
  )
  const hoistedResult = await readVitestViaVitePlusPrerequisite(
    repoHoisted,
    hoistedApp,
  )
  const brokenResult = await readVitestViaVitePlusPrerequisite(
    repoBroken,
    repoBroken,
  )
  const spoofResult = await readVitestPrerequisite(repoSpoof, repoSpoof)
  const dirProgramResult = await readVitestPrerequisite(
    repoDirProgram,
    repoDirProgram,
  )
  const escapeResult = await readVitestViaVitePlusPrerequisite(
    repoEscape,
    repoEscape,
  )

  // Assert
  assert.deepEqual(validResult, {
    state: 'usable',
    version: '5.1.2',
    major: 5,
    program: join(vitestReal, 'vitest.mjs'),
    packageDirectory: vitestReal,
  })
  assert.deepEqual(pnpmIncompleteResult, { state: 'program-missing' })
  assert.equal(hoistedResult.state, 'usable')
  assert.equal(
    hoistedResult.state === 'usable' && hoistedResult.version,
    '5.0.8',
  )
  assert.deepEqual(brokenResult, { state: 'unreadable-version' })
  assert.deepEqual(spoofResult, { state: 'unreadable-version' })
  assert.deepEqual(dirProgramResult, { state: 'program-missing' })
  assert.deepEqual(escapeResult, { state: 'links-outside' })
})

// Value: protects=configless nested workspace regression, vite-plus Vitest preference over unrelated hoisted vitest@2, containment of prefersVitePlusAt package.json reads, and truthful refusal/search wording; fails_when=configless nested workspace fails, outside package.json influences preference, or fabricated vitest.mjs path appears; no_claim=running Vitest itself
test('node-test resolves vite-plus bundled Vitest in a configless nested workspace, ignores outside-symlinked package.json, and words refusals truthfully', async (context) => {
  // Arrange: a monorepo whose root declares vite-plus (without vitest), has an unrelated old hoisted vitest@2, and packages/core has no config file
  const root = await makeFolder(context)
  await put(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'void-like',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { test: 'vp test run' },
    }),
  )
  const { vitestReal } = await installPnpmVitePlus(root, root, {
    vitestVersion: '5.1.2',
  })
  await installVitestPackage(join(root, 'node_modules/vitest'), {
    version: '2.1.8',
  })
  const testFile = join(root, 'packages/core/src/sum.test.ts')
  await put(
    join(root, 'packages/core/package.json'),
    JSON.stringify({ name: '@void/core' }),
  )
  await put(testFile, "import { describe, it, expect } from 'vite-plus/test'\n")

  // Arrange: outside-symlinked package.json declaring vite-plus must NOT override direct vitest@5.0.5
  const outside = await makeFolder(context)
  await put(
    join(outside, 'external-package.json'),
    JSON.stringify({
      name: 'external',
      devDependencies: { 'vite-plus': '1.11.0' },
    }),
  )
  const symlinkManifestRepo = await makeFolder(context)
  await symlink(
    join(outside, 'external-package.json'),
    join(symlinkManifestRepo, 'package.json'),
  )
  await installVitestPackage(join(symlinkManifestRepo, 'node_modules/vitest'), {
    version: '5.0.5',
  })
  await installPnpmVitePlus(symlinkManifestRepo, symlinkManifestRepo, {
    vitestVersion: '5.1.2',
  })
  const symlinkManifestTest = join(symlinkManifestRepo, 'src/a.test.ts')
  await put(symlinkManifestTest, 'export {}\n')

  // Arrange: broken vite-plus missing vitest.mjs to check truthful refusal wording
  const brokenRoot = await makeFolder(context)
  await put(
    join(brokenRoot, 'package.json'),
    JSON.stringify({
      name: 'broken-vp',
      devDependencies: { 'vite-plus': '1.11.0' },
    }),
  )
  await installPnpmVitePlus(brokenRoot, brokenRoot, {
    vitestVersion: '5.1.2',
    vitestProgramMissing: true,
  })
  const brokenTest = join(brokenRoot, 'src/a.test.ts')
  await put(brokenTest, 'export {}\n')

  // Arrange: root with only old vite-plus bundled vitest@2.1.8 for searchRepositoryVitest
  const oldRoot = await makeFolder(context)
  await installPnpmVitePlus(oldRoot, oldRoot, { vitestVersion: '2.1.8' })

  // Act
  const plan = await planNodeTestExecution({
    root,
    testFile,
    declaredTestFile: 'packages/core/src/sum.test.ts',
    listRootClaim: async () => {
      throw new Error('configless workspace must not invoke listRootClaim')
    },
  })
  const symlinkOwned = await requireOwnedVitest(
    symlinkManifestRepo,
    symlinkManifestRepo,
    symlinkManifestTest,
  )
  const searchUsable = await searchRepositoryVitest(root)
  const searchOld = await searchRepositoryVitest(oldRoot)
  const brokenRefusal = await expectStudyError(
    requireOwnedVitest(brokenRoot, brokenRoot, brokenTest),
  )

  // Assert
  assert.equal(plan.vitestRoot, root)
  assert.equal(plan.summary.vitestRoot, '.')
  assert.equal(plan.summary.vitestRootReason, 'no-config')
  assert.equal(plan.vitest.source, 'vite-plus')
  assert.equal(plan.vitest.version, '5.1.2')
  assert.equal(plan.vitest.program, join(vitestReal, 'vitest.mjs'))
  assert.equal(symlinkOwned.source, 'vitest')
  assert.equal(symlinkOwned.version, '5.0.5')
  assert.deepEqual(searchUsable, { vitestSearch: 'usable' })
  assert.equal(searchOld.vitestSearch, 'unusable')
  assert.ok(
    searchOld.vitestSearch === 'unusable' &&
      searchOld.missing.includes(
        './node_modules/vite-plus, bundles Vitest 2.1.8',
      ),
  )
  assert.equal(brokenRefusal.code, 'PREREQUISITE_MISSING')
  assert.ok(
    brokenRefusal.message.includes(
      "Vitest's vitest.mjs program bundled with ./node_modules/vite-plus",
    ),
  )
  assert.ok(
    !brokenRefusal.message.includes('node_modules/vite-plus/vitest.mjs'),
  )
})

// Value: protects=prepareNodeTestLaunch launches a vite-plus plan and refuses both source/version drift and vitest.mjs program symlink swaps; fails_when=drift passes silently or reports wrong entry path; no_claim=spawning Vitest itself
test('prepareNodeTestLaunch prepares a vite-plus plan and refuses source or program drift truthfully', async (context) => {
  // Arrange
  const root = await makeFolder(context)
  await put(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'vp-launch',
      devDependencies: { 'vite-plus': '1.11.0' },
    }),
  )
  const { vitestReal } = await installPnpmVitePlus(root, root, {
    vitestVersion: '5.1.2',
  })
  const sourceText = 'export const add = (a: number, b: number) => a + b\n'
  const testText =
    "import { describe, it, expect } from 'vite-plus/test'\nimport { add } from './add'\ndescribe('add', () => { it('adds', () => { expect(add(1, 2)).toBe(3) }) })\n"
  const sourcePath = join(root, 'src/add.ts')
  const testPath = join(root, 'src/add.test.ts')
  await put(sourcePath, sourceText)
  await put(testPath, testText)
  const plan = await planNodeTestExecution({
    root,
    testFile: testPath,
    declaredTestFile: 'src/add.test.ts',
    listRootClaim: async () => ({ outcome: 'listed', files: [] }),
  })
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'b1', revision: 1, nodeId: 'n1', anchorIndex: 0 },
    testFile: 'src/add.test.ts',
    testHash: sha256(testText),
    testTitles: ['add', 'adds'],
    source: {
      path: 'src/add.ts',
      hash: sha256(sourceText),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'a', mode: 'value', required: true }],
  }

  // Act 1: happy path
  const prepared = await prepareNodeTestLaunch(
    root,
    configuration,
    async () => [{ file: testPath }],
    plan,
  )
  context.after(() => removeTestFolder(prepared.report.directory))

  // Act 2: swap vitest.mjs to another in-repo regular file -> must detect program drift
  const altProgram = join(root, 'src/alt-vitest.mjs')
  await put(altProgram, 'export {}\n')
  await rm(join(vitestReal, 'vitest.mjs'))
  await symlink(altProgram, join(vitestReal, 'vitest.mjs'))
  const programDrift = await expectStudyError(
    prepareNodeTestLaunch(
      root,
      configuration,
      async () => [{ file: testPath }],
      plan,
    ),
  )

  // Act 3: restore vitest.mjs, add direct node_modules/vitest pointing to same packageDirectory and remove vite-plus -> must detect source drift
  await rm(join(vitestReal, 'vitest.mjs'))
  await put(join(vitestReal, 'vitest.mjs'), 'export {}\n')
  await symlink(vitestReal, join(root, 'node_modules/vitest'))
  await rm(join(root, 'node_modules/vite-plus'))
  const sourceDrift = await expectStudyError(
    prepareNodeTestLaunch(
      root,
      configuration,
      async () => [{ file: testPath }],
      plan,
    ),
  )

  // Assert
  assert.equal(prepared.program, join(vitestReal, 'vitest.mjs'))
  assert.equal(programDrift.code, 'INVALID_CONFIGURATION')
  assert.ok(programDrift.message.includes('program'))
  assert.ok(programDrift.message.includes('./node_modules/vite-plus'))
  assert.equal(sourceDrift.code, 'INVALID_CONFIGURATION')
  assert.ok(sourceDrift.message.includes('./node_modules/vitest 5.1.2'))
  assert.ok(sourceDrift.message.includes('./node_modules/vite-plus 5.1.2'))
})

// Value: protects=readRootClaimBasis recognizes vite-plus bundled Vitest at a monorepo root and records vitestSource so source drift is detected; fails_when=root claim skips root vite-plus Vitest or drops vitestSource; no_claim=executing Vitest listing
test('readRootClaimBasis resolves vite-plus bundled Vitest at the repository root with vitestSource', async (context) => {
  // Arrange
  const root = await makeFolder(context)
  await put(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'vp-root',
      devDependencies: { 'vite-plus': '1.11.0' },
    }),
  )
  await put(join(root, 'vite.config.ts'), 'export default {}\n')
  const { vitestReal } = await installPnpmVitePlus(root, root, {
    vitestVersion: '5.1.2',
  })
  const testFile = join(root, 'packages/core/src/a.test.ts')
  await put(testFile, 'export {}\n')

  // Act
  const { basis, vitest } = await readRootClaimBasis(root, testFile)

  // Assert
  assert.equal(vitest?.source, 'vite-plus')
  assert.equal(vitest?.version, '5.1.2')
  assert.equal(basis.vitest, `${vitestReal} 5.1.2`)
  assert.equal(basis.vitestSource, 'vite-plus')
  assert.equal(basis.vitestProgram, undefined)
})

// Value: protects=assertTestFileFitsAdapter treats 'vite-plus/test' as a Vitest runner import so node-native refuses static/dynamic/require/re-export forms (while allowing erased types and conditional dual-runner files), vitest-node accepts it (while still refusing static bun:test beside it), and bun-test allows 'vite-plus/test' matching Bun 1.5.0's actual runtime behavior; fails_when='vite-plus/test' slips through node-native or breaks working Bun tests; no_claim=executing tests
test('assertTestFileFitsAdapter enforces vite-plus/test across vitest-node, bun-test, and node-native', () => {
  // Arrange
  const vitePlusEsm = "import { describe, it, expect } from 'vite-plus/test'\n"
  const vitePlusReexport = "export { it } from 'vite-plus/test'\n"
  const vitePlusDynamic = "const t = await import('vite-plus/test')\n"
  const vitePlusCjs = "const { it } = require('vite-plus/test')\n"
  const vitePlusTypeOnly = [
    "import type { TestAPI } from 'vite-plus/test'",
    "import type VP = require('vite-plus/test')",
    "type M = import('vite-plus/test').Mock",
  ].join('\n')
  const conditionalDualRunner =
    "const runner = typeof Bun !== 'undefined' ? require('bun:test') : require('vite-plus/test')\n"
  const conditionalNodeDualRunner =
    "const runner = process.env.VITEST ? require('vite-plus/test') : require('node:test')\n"
  const staticBunBesideVitePlus =
    "import { it } from 'bun:test'\nimport { expect } from 'vite-plus/test'\n"

  // Act / Assert
  assert.doesNotThrow(() =>
    assertTestFileFitsAdapter(
      { adapter: 'vitest-node', testFile: 'src/a.test.ts' },
      vitePlusEsm,
    ),
  )
  assert.doesNotThrow(() =>
    assertTestFileFitsAdapter(
      { adapter: 'vitest-node', testFile: 'src/a.test.ts' },
      conditionalDualRunner,
    ),
  )
  assert.throws(
    () =>
      assertTestFileFitsAdapter(
        { adapter: 'vitest-node', testFile: 'src/a.test.ts' },
        staticBunBesideVitePlus,
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      error.message.includes('bun:test'),
  )
  // Bun 1.5.0 runs static, dynamic, and CJS require('vite-plus/test') via its vitest re-export.
  for (const snippet of [
    vitePlusEsm,
    vitePlusDynamic,
    vitePlusCjs,
    conditionalDualRunner,
  ]) {
    assert.doesNotThrow(() =>
      assertTestFileFitsAdapter(
        { adapter: 'bun-test', testFile: 'src/a.test.ts' },
        snippet,
      ),
    )
  }
  assert.doesNotThrow(() =>
    assertTestFileFitsAdapter(
      { adapter: 'node-native', testFile: 'src/a.test.ts' },
      vitePlusTypeOnly,
    ),
  )
  assert.doesNotThrow(() =>
    assertTestFileFitsAdapter(
      { adapter: 'node-native', testFile: 'src/a.test.ts' },
      conditionalNodeDualRunner,
    ),
  )
  for (const snippet of [
    vitePlusEsm,
    vitePlusReexport,
    vitePlusDynamic,
    vitePlusCjs,
  ]) {
    assert.throws(
      () =>
        assertTestFileFitsAdapter(
          { adapter: 'node-native', testFile: 'src/a.test.ts' },
          snippet,
        ),
      (error: unknown) =>
        error instanceof StudyError &&
        error.code === 'INVALID_CONFIGURATION' &&
        error.message.includes('vite-plus/test'),
    )
  }
  assert.ok(
    nodeTestNativeHelp().refusals.some((r) =>
      r.message.includes('vite-plus/test'),
    ),
  )
})

// Value: protects=root vp dev stays strictly inside the repository (never resolving parent @voidzero-dev/vite-plus-core or masking Yarn PnP), rejects plain upstream vite via vite-plus, treats .pnpm as an exclusive boundary (never reading .pnpm/node_modules), bounds exports recursion, refuses ambiguous root vp dev monorepos without index.html, and prevents hoisted tooling-only vite-plus repos from triggering refuseViteMisroute; fails_when=any containment, .pnpm boundary, or readiness invariant breaks; no_claim=launching Vite
test('vp dev containment, exclusive .pnpm boundary, monorepo root refusal, deep exports cap, and hoisted refuseViteMisroute hold', async (context) => {
  // Arrange 1: parent holds @voidzero-dev/vite-plus-core while child repo has no vite-plus -> must not escape to parent
  const parentDir = await makeFolder(context)
  await installVitePackage(join(parentDir, 'node_modules/vite'), {
    name: VITE_PLUS_CORE_PACKAGE_NAME,
    version: '8.4.4000',
    bundledVersions: { vite: '8.4.4' },
  })
  const childRepo = join(parentDir, 'child-repo')
  await put(
    join(childRepo, 'package.json'),
    JSON.stringify({
      name: 'child',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await put(join(childRepo, 'index.html'), '<!doctype html><h1>Child</h1>')

  // Arrange 2: child PnP repo under parent holding plain vite -> must report yarn-pnp, not not-installed
  const pnpChild = join(parentDir, 'pnp-child')
  await put(join(pnpChild, '.pnp.cjs'), 'module.exports = {}\n')
  await put(
    join(pnpChild, 'package.json'),
    JSON.stringify({
      name: 'pnp-child',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev' },
    }),
  )

  // Arrange 3: vite-plus missing its own bundled vite while plain vite@7.3.8 is hoisted -> must refuse as not-vite
  const plainHoistRepo = await makeFolder(context)
  await put(
    join(plainHoistRepo, 'node_modules/vite-plus/package.json'),
    JSON.stringify({ name: 'vite-plus', version: '1.11.0' }),
  )
  await installVitePackage(join(plainHoistRepo, 'node_modules/vite'), {
    name: 'vite',
    version: '7.3.8',
  })

  // Arrange 4: pnpm install where vite-plus lacks its own sibling while .pnpm/node_modules holds unrelated vite & vitest -> must NOT escape into .pnpm/node_modules
  const pnpmLeakRepo = await makeFolder(context)
  const vpReal = join(
    pnpmLeakRepo,
    'node_modules/.pnpm/vite-plus@1.11.0/node_modules/vite-plus',
  )
  await put(
    join(vpReal, 'package.json'),
    JSON.stringify({ name: 'vite-plus', version: '1.11.0' }),
  )
  await mkdir(join(pnpmLeakRepo, 'node_modules'), { recursive: true })
  await symlink(vpReal, join(pnpmLeakRepo, 'node_modules/vite-plus'))
  await installVitePackage(
    join(pnpmLeakRepo, 'node_modules/.pnpm/node_modules/vite'),
    {
      name: VITE_PLUS_CORE_PACKAGE_NAME,
      version: '8.4.4000',
      bundledVersions: { vite: '8.4.4' },
    },
  )
  await installVitestPackage(
    join(pnpmLeakRepo, 'node_modules/.pnpm/node_modules/vitest'),
    { version: '5.1.2' },
  )

  // Arrange 5: deeply nested exports (5000 levels) must not crash with RangeError
  const deepExportsRepo = await makeFolder(context)
  let nestedExport: unknown = './index.mjs'
  for (let i = 0; i < 100; i += 1) nestedExport = { import: nestedExport }
  await put(
    join(deepExportsRepo, 'node_modules/vite/package.json'),
    JSON.stringify({
      name: VITE_PLUS_CORE_PACKAGE_NAME,
      version: '8.4.4000',
      bundledVersions: { vite: '8.4.4' },
      exports: { '.': nestedExport },
    }),
  )
  await put(
    join(deepExportsRepo, 'node_modules/vite/index.mjs'),
    'export const version = "8.4.4"\n',
  )

  // Arrange 6: monorepo root declaring only vite-plus with vp dev and no index.html -> ready: false + rootIsApp: false + assessViteWorkspace refuses
  const monorepoRoot = await makeFolder(context)
  await put(
    join(monorepoRoot, 'package.json'),
    JSON.stringify({
      name: 'vp-monorepo-root',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await installPnpmVitePlus(monorepoRoot, monorepoRoot, {
    coreVersion: '8.4.4000',
    bundledViteVersion: '8.4.4',
  })

  // Arrange 7: tooling-only vite-plus repo with npm/Yarn/Bun-hoisted top-level node_modules/vite -> refuseViteMisroute must stay silent
  const hoistedToolingRepo = await makeFolder(context)
  await put(
    join(hoistedToolingRepo, 'package.json'),
    JSON.stringify({
      name: 'tooling-hoisted',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { fmt: 'vp fmt', test: 'vp test run' },
    }),
  )
  await installVitePackage(join(hoistedToolingRepo, 'node_modules/vite'), {
    name: VITE_PLUS_CORE_PACKAGE_NAME,
    version: '8.4.4000',
    bundledVersions: { vite: '8.4.4' },
  })

  // Act
  const childLookup = await resolveViteInstallation(childRepo, undefined, true)
  const pnpLookup = await resolveViteInstallation(pnpChild, undefined, true)
  const plainHoistLookup = await resolveViteInstallation(
    plainHoistRepo,
    undefined,
    true,
  )
  const pnpmViteLeak = await resolveViteInstallation(
    pnpmLeakRepo,
    undefined,
    true,
  )
  const pnpmVitestLeak = await readVitestViaVitePlusPrerequisite(
    pnpmLeakRepo,
    pnpmLeakRepo,
  )
  const deepExportsError = await resolveViteInstallation(
    deepExportsRepo,
    undefined,
    true,
  ).catch((error: unknown) => error)
  const monorepoStatus = await readStatusAdapterReadiness(
    monorepoRoot,
    process.execPath,
    SIGNAL,
  )
  const monorepoRefusal = await expectStudyError(
    assessViteWorkspace(monorepoRoot, process.execPath, SIGNAL),
  )
  await assert.doesNotReject(() => refuseViteMisroute(hoistedToolingRepo))

  // Assert
  assert.deepEqual(childLookup, { found: false, reason: 'not-installed' })
  assert.deepEqual(pnpLookup, { found: false, reason: 'yarn-pnp' })
  assert.deepEqual(plainHoistLookup, { found: false, reason: 'not-vite' })
  assert.deepEqual(pnpmViteLeak, { found: false, reason: 'not-vite' })
  assert.deepEqual(pnpmVitestLeak, { state: 'program-missing' })
  assert.ok(
    deepExportsError instanceof Error &&
      deepExportsError.message.includes('no importable entry'),
  )
  assert.equal(monorepoStatus['vite-dev'].rootIsApp, false)
  assert.equal(monorepoStatus['vite-dev'].ready, false)
  assert.equal(monorepoRefusal.code, 'VITE_UNSUPPORTED')
  assert.ok(monorepoRefusal.message.includes('index.html'))
  assert.ok(monorepoRefusal.message.includes('packageRoot'))
})

// Value: protects=manifests declaring both vitest and vite-plus with scripts.test running vp test prefer bundled vite-plus Vitest across requireOwnedVitest and searchRepositoryVitest, searchRepositoryVitest never masks an unusable vite-plus behind an unrelated direct vitest, configless nested packages with local vite-plus plan and prepare cleanly while keeping vitestRoot at root, and prepareNodeTestLaunch catches root-claim vitestSource/vitestProgram and owned directory drift; fails_when=status and start disagree or drift slips past prepareNodeTestLaunch; no_claim=running Vitest itself
test('vp test precedence, searchRepositoryVitest alignment, configless nested package-local vite-plus, and root-claim drift hold', async (context) => {
  // Arrange 1: manifest declaring BOTH vitest@2.1.8 and vite-plus (5.1.2) with scripts.test = "vp test run"
  const dualRepo = await makeFolder(context)
  await put(
    join(dualRepo, 'package.json'),
    JSON.stringify({
      name: 'dual-vp-test',
      devDependencies: { vitest: '2.1.8', 'vite-plus': '1.11.0' },
      scripts: { test: 'vp test run' },
    }),
  )
  await installVitestPackage(join(dualRepo, 'node_modules/vitest'), {
    version: '2.1.8',
  })
  await installPnpmVitePlus(dualRepo, dualRepo, { vitestVersion: '5.1.2' })
  const dualTest = join(dualRepo, 'src/a.test.ts')
  await put(dualTest, 'export {}\n')

  // Arrange 2: vite-plus-only repo with a pnpm vite-plus missing its bundled sibling beside an unrelated top-level direct vitest -> searchRepositoryVitest must agree with requireOwnedVitest (unusable, naming vite-plus)
  const mismatchRepo = await makeFolder(context)
  await put(
    join(mismatchRepo, 'package.json'),
    JSON.stringify({
      name: 'vp-broken',
      devDependencies: { 'vite-plus': '1.11.0' },
    }),
  )
  await installVitestPackage(join(mismatchRepo, 'node_modules/vitest'), {
    version: '5.1.2',
  })
  const mismatchVpReal = join(
    mismatchRepo,
    'node_modules/.pnpm/vite-plus@1.11.0/node_modules/vite-plus',
  )
  await put(
    join(mismatchVpReal, 'package.json'),
    JSON.stringify({ name: 'vite-plus', version: '1.11.0' }),
  )
  await symlink(mismatchVpReal, join(mismatchRepo, 'node_modules/vite-plus'))

  // Arrange 3: configless monorepo where ONLY packages/app installs vite-plus
  const configlessRepo = await makeFolder(context)
  await put(
    join(configlessRepo, 'package.json'),
    JSON.stringify({ name: 'configless-root', private: true }),
  )
  const nestedPkg = join(configlessRepo, 'packages/app')
  await put(
    join(nestedPkg, 'package.json'),
    JSON.stringify({
      name: '@mono/app',
      devDependencies: { 'vite-plus': '1.11.0' },
    }),
  )
  const { vitestReal: nestedVitestReal } = await installPnpmVitePlus(
    configlessRepo,
    nestedPkg,
    { vitestVersion: '5.1.2' },
  )
  const srcText = 'export const double = (n: number) => n * 2\n'
  const testText =
    "import { describe, it, expect } from 'vite-plus/test'\nimport { double } from './double'\ndescribe('double', () => { it('works', () => { expect(double(2)).toBe(4) }) })\n"
  await put(join(nestedPkg, 'src/double.ts'), srcText)
  const nestedTestFile = join(nestedPkg, 'src/double.test.ts')
  await put(nestedTestFile, testText)

  // Arrange 4: root-claim vitestSource drift detection in prepareNodeTestLaunch
  const claimRepo = await makeFolder(context)
  await put(
    join(claimRepo, 'package.json'),
    JSON.stringify({
      name: 'claim-root',
      devDependencies: { 'vite-plus': '1.11.0' },
    }),
  )
  await put(join(claimRepo, 'vite.config.ts'), 'export default {}\n')
  const { vitestReal: claimVitestReal } = await installPnpmVitePlus(
    claimRepo,
    claimRepo,
    { vitestVersion: '5.1.2' },
  )
  const subPkg = join(claimRepo, 'packages/sub')
  await put(join(subPkg, 'vite.config.ts'), 'export default {}\n')
  await put(join(subPkg, 'src/x.ts'), srcText)
  const subTestFile = join(subPkg, 'src/x.test.ts')
  await put(subTestFile, testText)

  // Arrange 5: root declares old vitest@2.1.8 AND hosts vite-plus (5.1.2); nested configless package declares vitest@2.1.8 + scripts.test="vp test run" -> both searchRepositoryVitest and planNodeTestExecution select hoisted vite-plus 5.1.2
  const hoistedVpRepo = await makeFolder(context)
  await put(
    join(hoistedVpRepo, 'package.json'),
    JSON.stringify({
      name: 'hoisted-vp-root',
      devDependencies: { vitest: '2.1.8', 'vite-plus': '1.11.0' },
    }),
  )
  await installVitestPackage(join(hoistedVpRepo, 'node_modules/vitest'), {
    version: '2.1.8',
  })
  await installPnpmVitePlus(hoistedVpRepo, hoistedVpRepo, {
    vitestVersion: '5.1.2',
  })
  const hoistedNestedPkg = join(hoistedVpRepo, 'packages/ui')
  await put(
    join(hoistedNestedPkg, 'package.json'),
    JSON.stringify({
      name: '@mono/ui',
      devDependencies: { vitest: '2.1.8' },
      scripts: { test: 'vp test run' },
    }),
  )
  const hoistedNestedTest = join(hoistedNestedPkg, 'src/btn.test.ts')
  await put(hoistedNestedTest, testText)

  // Act
  const hoistedVpSearch = await searchRepositoryVitest(hoistedVpRepo)
  const hoistedVpPlan = await planNodeTestExecution({
    root: hoistedVpRepo,
    testFile: hoistedNestedTest,
    declaredTestFile: 'packages/ui/src/btn.test.ts',
    listRootClaim: async () => ({ outcome: 'listed', files: [] }),
  })
  const dualSearch = await searchRepositoryVitest(dualRepo)
  const dualOwned = await requireOwnedVitest(dualRepo, dualRepo, dualTest)
  const mismatchSearch = await searchRepositoryVitest(mismatchRepo)
  const configlessSearch = await searchRepositoryVitest(configlessRepo)
  const configlessPlan = await planNodeTestExecution({
    root: configlessRepo,
    testFile: nestedTestFile,
    declaredTestFile: 'packages/app/src/double.test.ts',
    listRootClaim: async () => ({ outcome: 'listed', files: [] }),
  })
  const configlessPrepared = await prepareNodeTestLaunch(
    configlessRepo,
    {
      version: 1,
      adapter: 'vitest-node',
      book: { bookId: 'b1', revision: 1, nodeId: 'n1', anchorIndex: 0 },
      testFile: 'packages/app/src/double.test.ts',
      testHash: sha256(testText),
      testTitles: ['double', 'works'],
      source: {
        path: 'packages/app/src/double.ts',
        hash: sha256(srcText),
        line: 1,
        column: 1,
      },
      inspections: [{ path: 'n', mode: 'value', required: true }],
    },
    async () => [{ file: nestedTestFile }],
    configlessPlan,
  )
  context.after(() => removeTestFolder(configlessPrepared.report.directory))

  // Plan with root claim returning not-selected (keeps rootClaimBasis), then flip root vite-plus -> direct vitest pointing at same packageDirectory
  const claimPlan = await planNodeTestExecution({
    root: claimRepo,
    testFile: subTestFile,
    declaredTestFile: 'packages/sub/src/x.test.ts',
    listRootClaim: async () => ({ outcome: 'listed', files: [] }),
  })
  await symlink(claimVitestReal, join(claimRepo, 'node_modules/vitest'))
  await rm(join(claimRepo, 'node_modules/vite-plus'))
  const claimSourceDrift = await expectStudyError(
    prepareNodeTestLaunch(
      claimRepo,
      {
        version: 1,
        adapter: 'vitest-node',
        book: { bookId: 'b2', revision: 1, nodeId: 'n1', anchorIndex: 0 },
        testFile: 'packages/sub/src/x.test.ts',
        testHash: sha256(testText),
        testTitles: ['double', 'works'],
        source: {
          path: 'packages/sub/src/x.ts',
          hash: sha256(srcText),
          line: 1,
          column: 1,
        },
        inspections: [{ path: 'n', mode: 'value', required: true }],
      },
      async () => [{ file: subTestFile }],
      claimPlan,
    ),
  )

  // Assert
  assert.deepEqual(hoistedVpSearch, { vitestSearch: 'usable' })
  assert.equal(hoistedVpPlan.vitest.source, 'vite-plus')
  assert.equal(hoistedVpPlan.vitest.version, '5.1.2')
  assert.equal(hoistedVpPlan.vitest.directory, hoistedVpRepo)
  assert.deepEqual(dualSearch, { vitestSearch: 'usable' })
  assert.equal(dualOwned.source, 'vite-plus')
  assert.equal(dualOwned.version, '5.1.2')
  assert.equal(mismatchSearch.vitestSearch, 'unusable')
  assert.ok(mismatchSearch.missing.includes('./node_modules/vite-plus'))
  assert.deepEqual(configlessSearch, { vitestSearch: 'usable' })
  assert.equal(configlessPlan.vitestRoot, configlessRepo)
  assert.equal(configlessPlan.summary.vitestRootReason, 'no-config')
  assert.equal(configlessPlan.vitest.directory, nestedPkg)
  assert.equal(configlessPlan.vitest.source, 'vite-plus')
  assert.equal(configlessPrepared.program, join(nestedVitestReal, 'vitest.mjs'))
  assert.equal(claimSourceDrift.code, 'INVALID_CONFIGURATION')
  assert.ok(
    claimSourceDrift.message.includes(
      'Vitest at the repository root changed after the root claim was decided',
    ),
  )
})

// Value: protects=skill, help, server instructions, error recovery, configuredProfile, and README stay aligned on Vite 6-8 and vite-plus support (minimum API 1.58); fails_when=any public doc, MCP instruction, help section, or version constant drifts; no_claim=runtime behavior // pregate-literal: API_VERSION=1.58 VITE_PLUS_MINIMUM_API stays 1.58
test('constants, help, MCP instructions, error recovery, README, and bundled skill document the supported Vite and vite-plus', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const help = viteHelp()
  const nodeTestHelpResource = await readResource(
    harness.service,
    'codebook://help/node-test/all',
  )
  const nodeTestHelpText =
    'text' in nodeTestHelpResource ? nodeTestHelpResource.text : ''
  const protocolSource = await readFile(PROTOCOL_SOURCE_PATH, 'utf8')
  const readme = await readFile(README_PATH, 'utf8')
  const browserRef = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const testRef = await readBundledSkillFile(
    'references/test-extension-script-runs.md',
  )

  // Act / Assert
  assert.equal(VITE_PLUS_MINIMUM_API, '1.58') // pregate-literal: API_VERSION=1.58 VITE_PLUS_MINIMUM_API stays 1.58
  assert.equal(VITE_SUPPORTED_MAJOR, 8)
  assert.deepEqual(VITE_SUPPORTED_MAJORS, [4, 5, 6, 7, 8])
  assert.ok(VITE_APP_SELECTION_RULE.includes('vite-plus'))
  assert.ok(VITE_APP_SELECTION_RULE.includes('node_modules/vite-plus'))
  assert.ok(
    protocolSource.includes('vite-dev supports Vite 4 to 8 and vite-plus'),
  )
  assert.ok(
    protocolSource.includes(
      "node_modules/vite-plus for vp test and 'vite-plus/test'",
    ),
  )
  assert.ok(nodeTestHelpText.includes('vite-plus'))
  assert.ok(nodeTestHelpText.includes("'vite-plus/test'"))
  assert.ok(CONFIGURED_PROFILE.scope.includes('Vite 4 to 8 and vite-plus'))
  assert.ok(ERROR_RECOVERY.VITE_UNSUPPORTED.includes('Vite 4 to 8'))
  assert.ok(ERROR_RECOVERY.VITE_UNSUPPORTED.includes('vp dev'))
  assert.ok(help.viteQuickStart.summary.includes('Vite (4 to 8)'))
  assert.ok(help.viteQuickStart.summary.includes('vite-plus'))
  assert.ok(help.viteSupport.supported.some((line) => line.includes('vp dev')))
  assert.ok(readme.includes('API 1.58 is additive:'))
  assert.ok(readme.includes('or `vp test`, since MCP API 1.58'))
  assert.ok(readme.includes('(or node_modules/vite-plus)'))
  assert.ok(browserRef.includes('Vite 4 to 8 and `vite-plus` (`vp dev`'))
  assert.ok(testRef.includes("'vite-plus/test'"))
})

// Value: protects=a vite-plus-only monorepo root lacking index.html is refused even when scripts.dev runs vite and direct node_modules/vite is hoisted on disk; fails_when=readRootVpAppGap skips checking index.html when preferVitePlus is false; no_claim=spawning Vite
test('refuses a vite-plus-only root without index.html even when scripts.dev runs vite with hoisted node_modules/vite', async (context) => {
  // Arrange
  const root = await makeFolder(context)
  await put(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'vp-monorepo-root-vite-script',
      private: true,
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vite' },
    }),
  )
  await installVitePackage(join(root, 'node_modules/vite'), {
    version: '7.3.8',
    enginesNode: '>=20.19.0',
  })

  // Act
  const reading = await readViteWorkspaceGaps(
    root,
    async () => 'v24.22.1',
    true,
  )

  // Assert
  assert.equal(reading.ready, false)
  assert.equal(reading.gaps[0]?.code, 'VITE_UNSUPPORTED')
  assert.match(reading.gaps[0]?.message ?? '', /has no index\.html/)
})

// Value: protects=codebook_status vitestSearch aligns with requireOwnedVitest when a manifest declares neither vitest nor vite-plus and holds both stale node_modules/vitest and usable node_modules/vite-plus; fails_when=searchRepositoryVitest reports usable while requireOwnedVitest refuses too-old; no_claim=spawning Vitest
test('searchRepositoryVitest reports unusable direct vitest instead of falling through to vite-plus when manifest declares neither', async (context) => {
  // Arrange
  const root = await makeFolder(context)
  await put(
    join(root, 'package.json'),
    JSON.stringify({ name: 'mixed-undeclared-vitest' }),
  )
  await put(
    join(root, 'node_modules/vitest/package.json'),
    JSON.stringify({ name: 'vitest', version: '2.1.8' }),
  )
  await put(join(root, 'node_modules/vitest/vitest.mjs'), 'export {}\n')
  await installPnpmVitePlus(root, root, { vitestVersion: '5.1.2' })
  const testFile = join(root, 'src/a.test.ts')
  await put(testFile, "import { test } from 'vitest'\ntest('x', () => {})\n")

  // Act
  const search = await searchRepositoryVitest(root)
  const refusal = await expectStudyError(
    requireOwnedVitest(root, root, testFile),
  )

  // Assert
  assert.equal(search.vitestSearch, 'unusable')
  assert.ok(
    search.vitestSearch === 'unusable' &&
      search.missing.includes('./node_modules/vitest, is 2.1.8'),
  )
  assert.equal(refusal.code, 'PREREQUISITE_MISSING')
  assert.match(refusal.message, /is 2\.1\.8/)
})
