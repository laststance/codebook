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
  API_VERSION,
  VITE_APP_SELECTION_RULE,
  VITE_PLUS_CORE_PACKAGE_NAME,
  VITE_PLUS_MINIMUM_API,
  VITE_SUPPORTED_MAJOR,
  VITE_SUPPORTED_MAJORS,
} from '../constants'
import { ERROR_RECOVERY, StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { readResource } from '../resources'
import { assertTestFileFitsAdapter } from '../utils/assertTestFileFitsAdapter'
import {
  assessViteWorkspace,
  refuseViteMisroute,
} from '../utils/assessViteWorkspace'
import {
  hasViteOrVpDevCommand,
  isVitePlusDevCommand,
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
import {
  readVitestPrerequisite,
  readVitestViaVitePlusPrerequisite,
} from '../utils/readVitestPrerequisite'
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

// Value: protects=Vite 6 and Vite 7 apps (such as sveltejs/svelte playgrounds/sandbox on Vite 7.3.8) are accepted by vite-dev while Vite 5 and Vite 9 remain refused; fails_when=Vite 6 or 7 is rejected or Vite 5 or 9 passes; no_claim=running Vite itself
test('vite-dev accepts Vite 6 and Vite 7 apps and refuses Vite 5 and Vite 9', async (context) => {
  // Arrange
  const vite5Root = await makeFolder(context)
  await put(
    join(vite5Root, 'package.json'),
    JSON.stringify({
      name: 'vite5-app',
      devDependencies: { vite: '^5.4.11' },
      scripts: { dev: 'vite' },
    }),
  )
  await installVitePackage(join(vite5Root, 'node_modules/vite'), {
    version: '5.4.11',
  })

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
      name: 'svelte-sandbox',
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
  const refusal5 = await expectStudyError(
    assessViteWorkspace(vite5Root, process.execPath, SIGNAL),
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
  assert.equal(refusal5.code, 'VITE_UNSUPPORTED')
  assert.equal(
    refusal5.message,
    'Vite 5.4.11 is installed; Codebook supports Vite 6, 7, 8 only.',
  )
  assert.equal(assessed6.installation.major, 6)
  assert.equal(assessed6.installation.version, '6.4.6')
  assert.equal(readiness6['vite-dev'].ready, true)
  assert.equal(readiness6['vite-dev'].supported, true)
  assert.deepEqual(readiness6['vite-dev'].supportedMajors, [6, 7, 8])
  assert.equal(assessed7.installation.major, 7)
  assert.equal(assessed7.installation.version, '7.3.8')
  assert.deepEqual(assessed7.script.assignments, {
    SVELTE_INSPECTOR_OPTIONS: 'false',
  })
  assert.equal(readiness7['vite-dev'].ready, true)
  assert.equal(readiness7['vite-dev'].supported, true)
  assert.equal(readiness7['vite-dev'].supportedMajor, 8)
  assert.deepEqual(readiness7['vite-dev'].supportedMajors, [6, 7, 8])
  assert.equal(refusal9.code, 'VITE_UNSUPPORTED')
  assert.equal(
    refusal9.message,
    'Vite 9.0.0 is installed; Codebook supports Vite 6, 7, 8 only.',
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
  assert.equal(isVitePlusDevCommand('vp serve'), true)
  assert.equal(isVitePlusDevCommand('vp\ndev'), false)
  assert.equal(isVitePlusDevCommand('vite --port 4173'), false)
  assert.equal(
    hasViteOrVpDevCommand('cross-env FOO=1 vp dev --strictPort'),
    true,
  )
  assert.equal(hasViteOrVpDevCommand('vp serve'), true)
  assert.equal(hasViteOrVpDevCommand('vp test run'), false)
  assert.equal(hasViteOrVpDevCommand('node server.js'), false)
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
  await installPnpmVitePlus(root16, root16, {
    coreVersion: '1.6.0',
    bundledViteVersion: '8.3.7',
  })

  // Arrange: core bundling unsupported Vite 5.4.0
  const rootOld = await makeFolder(context)
  await put(
    join(rootOld, 'package.json'),
    JSON.stringify({
      name: 'vp-old',
      devDependencies: { 'vite-plus': '0.9.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await installPnpmVitePlus(rootOld, rootOld, {
    coreVersion: '8.0.0',
    bundledViteVersion: '5.4.0',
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
    'Vite 5.4.0 is installed; Codebook supports Vite 6, 7, 8 only.',
  )
  assert.equal(refusalMalformed.code, 'VITE_UNSUPPORTED')
  assert.ok(refusalMalformed.message.includes('bundledVersions.vite'))
})

// Value: protects=command-aware Vite resolution prevents an unrelated local or hoisted vite from shadowing vite-plus for vp dev (including refused vp scripts and root apps) and keeps plain vite on direct node_modules/vite; fails_when=wrong source wins or refused vp script surfaces unrelated Vite 5 error; no_claim=Vite launcher startup
test('vp dev prefers vite-plus (even on refused vp flags and at root) while plain vite resolves direct vite only', async (context) => {
  // Arrange: monorepo with hoisted vite-plus (8.4.4) at root AND unrelated vite@5.4.0 inside nested spa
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
    version: '5.4.0',
  })

  // Arrange: refused vp script (`vp dev --strictPort`) alongside unrelated vite@5.4.0 must report --strictPort, not Vite 5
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
    version: '5.4.0',
  })

  // Arrange: root vp dev app with BOTH node_modules/vite@5.4.0 and node_modules/vite-plus (8.4.4)
  const rootVp = await makeFolder(context)
  await put(
    join(rootVp, 'package.json'),
    JSON.stringify({
      name: 'root-vp',
      devDependencies: { 'vite-plus': '1.11.0' },
      scripts: { dev: 'vp dev' },
    }),
  )
  await installVitePackage(join(rootVp, 'node_modules/vite'), {
    version: '5.4.0',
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
  assert.ok(!refusedVpError.message.includes('5.4.0'))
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
  const monorepoDemoProblem = await judgeStaticPage(monorepoRoot, '/demo.html')
  const staticProblem = await judgeStaticPage(staticDir, '/')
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

// Value: protects=configless nested workspace regression, vite-plus Vitest preference over unrelated hoisted vitest@3, containment of prefersVitePlusAt package.json reads, and truthful refusal/search wording; fails_when=configless nested workspace fails, outside package.json influences preference, or fabricated vitest.mjs path appears; no_claim=running Vitest itself
test('node-test resolves vite-plus bundled Vitest in a configless nested workspace, ignores outside-symlinked package.json, and words refusals truthfully', async (context) => {
  // Arrange: P13-shaped monorepo where root declares vite-plus (without vitest), has an unrelated old hoisted vitest@3, and packages/core has no config file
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
    version: '3.2.4',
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

  // Arrange: root with only old vite-plus bundled vitest@3.2.4 for searchRepositoryVitest
  const oldRoot = await makeFolder(context)
  await installPnpmVitePlus(oldRoot, oldRoot, { vitestVersion: '3.2.4' })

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
        './node_modules/vite-plus, bundles Vitest 3.2.4',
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

// Value: protects=assertTestFileFitsAdapter treats 'vite-plus/test' as a Vitest runner import so node-native and bun-test refuse static/dynamic/require forms (since Bun does not alias vite-plus/test), while vitest-node accepts it and dual-runner conditional files still work; fails_when='vite-plus/test' slips through node-native or bun-test; no_claim=executing tests
test('assertTestFileFitsAdapter enforces vite-plus/test across vitest-node, bun-test, and node-native', () => {
  // Arrange
  const vitePlusEsm = "import { describe, it, expect } from 'vite-plus/test'\n"
  const vitePlusDynamic = "const t = await import('vite-plus/test')\n"
  const vitePlusCjs = "const { it } = require('vite-plus/test')\n"
  const conditionalDualRunner =
    "const runner = typeof Bun !== 'undefined' ? require('bun:test') : require('vite-plus/test')\n"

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
  assert.doesNotThrow(() =>
    assertTestFileFitsAdapter(
      { adapter: 'bun-test', testFile: 'src/a.test.ts' },
      conditionalDualRunner,
    ),
  )
  for (const snippet of [vitePlusEsm, vitePlusDynamic, vitePlusCjs]) {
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
    assert.throws(
      () =>
        assertTestFileFitsAdapter(
          { adapter: 'bun-test', testFile: 'src/a.test.ts' },
          snippet,
        ),
      (error: unknown) =>
        error instanceof StudyError &&
        error.code === 'INVALID_CONFIGURATION' &&
        error.message.includes('vite-plus/test') &&
        error.message.includes('does not alias'),
    )
  }
})

// Value: protects=MCP API 1.58, skill 1.1.3, help, server instructions, error recovery, configuredProfile, and README stay aligned on Vite 6-8 and vite-plus support; fails_when=any public doc, MCP instruction, help section, or version constant drifts; no_claim=runtime behavior
test('API 1.58 constants, help, MCP instructions, error recovery, README, and bundled skill 1.1.3 document Vite 6-8 and vite-plus', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const help = viteHelp()
  const nodeTestHelpResource = await readResource(
    harness.service,
    'codebook://help/node-test',
  )
  const nodeTestHelpText =
    'text' in nodeTestHelpResource ? nodeTestHelpResource.text : ''
  const protocolSource = await readFile(PROTOCOL_SOURCE_PATH, 'utf8')
  const readme = await readFile(README_PATH, 'utf8')
  const skillEntry = await readBundledSkillFile('SKILL.md')
  const browserRef = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const testRef = await readBundledSkillFile(
    'references/test-extension-script-runs.md',
  )

  // Act / Assert
  assert.equal(API_VERSION, '1.58')
  assert.equal(VITE_PLUS_MINIMUM_API, '1.58')
  assert.equal(VITE_SUPPORTED_MAJOR, 8)
  assert.deepEqual(VITE_SUPPORTED_MAJORS, [6, 7, 8])
  assert.ok(VITE_APP_SELECTION_RULE.includes('vite-plus'))
  assert.ok(VITE_APP_SELECTION_RULE.includes('node_modules/vite-plus'))
  assert.ok(
    protocolSource.includes(
      'since API 1.58 vite-dev supports Vite 6, 7 or 8 and vite-plus',
    ),
  )
  assert.ok(
    protocolSource.includes(
      "node_modules/vite-plus for vp test and 'vite-plus/test'",
    ),
  )
  assert.ok(nodeTestHelpText.includes('vite-plus'))
  assert.ok(nodeTestHelpText.includes("'vite-plus/test'"))
  assert.ok(CONFIGURED_PROFILE.scope.includes('Vite 6, 7 or 8 and vite-plus'))
  assert.ok(ERROR_RECOVERY.VITE_UNSUPPORTED.includes('Vite 6, 7 or 8'))
  assert.ok(ERROR_RECOVERY.VITE_UNSUPPORTED.includes('vp dev'))
  assert.ok(help.viteQuickStart.summary.includes('6, 7, 8'))
  assert.ok(help.viteQuickStart.summary.includes('vite-plus'))
  assert.ok(help.viteSupport.supported.some((line) => line.includes('vp dev')))
  assert.ok(readme.includes('with **MCP API 1.58**'))
  assert.ok(readme.includes('API 1.58 is additive:'))
  assert.ok(readme.includes('updates to **1.1.3**'))
  assert.ok(readme.includes('or `vp test`, since MCP API 1.58'))
  assert.ok(readme.includes('(or node_modules/vite-plus)'))
  assert.ok(skillEntry.includes('metadata:\n  version: "1.1.3"\n'))
  assert.ok(browserRef.includes('Vite 6, 7 or 8 and `vite-plus` (`vp dev`'))
  assert.ok(testRef.includes("'vite-plus/test'"))
})
