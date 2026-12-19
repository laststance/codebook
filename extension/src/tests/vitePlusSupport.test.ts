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
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { CONFIGURED_PROFILE } from '../configuredProfile'
import {
  API_VERSION,
  VITE_PLUS_CORE_PACKAGE_NAME,
  VITE_PLUS_MINIMUM_API,
  VITE_SUPPORTED_MAJOR,
  VITE_SUPPORTED_MAJORS,
} from '../constants'
import { ERROR_RECOVERY, StudyError } from '../errors'
import { assertTestFileFitsAdapter } from '../utils/assertTestFileFitsAdapter'
import { assessViteWorkspace } from '../utils/assessViteWorkspace'
import { parseViteDevScript } from '../utils/parseViteDevScript'
import { planNodeTestExecution } from '../utils/planNodeTestExecution'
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
import { searchRepositoryVitest } from '../utils/searchRepositoryVitest'
import { isViteAppManifest } from '../utils/viteAppManifest'
import { viteHelp } from '../viteHelp'

import { readBundledSkillFile } from './utils/readBundledSkillFile'
import { removeTestFolder } from './utils/removeTestFolder'

const SIGNAL = new AbortController().signal
const README_PATH = join(__dirname, '../../README.md')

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

/** Installs a mock `vite` package at `folder`. */
async function installVitePackage(
  folder: string,
  options: {
    name?: string
    version: string
    bundledViteVersion?: string
    enginesNode?: string
    entryAsDirectory?: boolean
  },
): Promise<void> {
  const manifest: Record<string, unknown> = {
    name: options.name ?? 'vite',
    version: options.version,
    type: 'module',
    exports: {
      '.': { import: './index.mjs' },
      './package.json': './package.json',
    },
  }
  if (options.bundledViteVersion !== undefined)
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
    bundledViteVersion?: string
    vitestVersion?: string
    omitCore?: boolean
    omitVitest?: boolean
    vitestProgramMissing?: boolean
    coreEntryAsDirectory?: boolean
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
      bundledViteVersion: options.bundledViteVersion ?? '8.4.4',
      enginesNode: '^20.19.0 || >=22.12.0',
      entryAsDirectory: options.coreEntryAsDirectory,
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

// Value: protects=Vite 6 and Vite 7 apps (such as sveltejs/svelte playgrounds/sandbox on Vite 7.3.8) are accepted by vite-dev while Vite 5 and Vite 9 remain refused; fails_when=Vite 6 or 7 is rejected or Vite 5/9 passes; no_claim=running Vite itself
test('vite-dev accepts Vite 6 and Vite 7 apps and refuses Vite 5 and Vite 9', async (context) => {
  // Arrange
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
  const assessed6 = await assessViteWorkspace(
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
  assert.equal(assessed6.installation.major, 6)
  assert.equal(assessed6.installation.version, '6.4.6')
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

// Value: protects=parseViteDevScript accepts vp dev with allowed flags and rejects bare vp and vp serve (unsupported upstream in Vite+); fails_when=vp dev is rejected or bare vp / vp serve is accepted; no_claim=running vp
test('parseViteDevScript accepts vp dev and refuses bare vp and vp serve', () => {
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
  assert.equal(vpChained.accepted, false)
  assert.equal(vpOutsideConfig.accepted, false)
})

// Value: protects=@voidzero-dev/vite-plus-core uses bundledVersions.vite as its effective Vite version/major so core 1.6.0 (bundling Vite 8.3.7) and core 8.4.4000 (bundling Vite 8.4.4) report real Vite versions while an unsupported bundled major is refused; fails_when=core package version is treated as Vite major; no_claim=running Vite+
test('@voidzero-dev/vite-plus-core uses bundledVersions.vite for effective Vite version and major', async (context) => {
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

  // Act
  const assessed16 = await assessViteWorkspace(root16, process.execPath, SIGNAL)
  const refusalOld = await expectStudyError(
    assessViteWorkspace(rootOld, process.execPath, SIGNAL),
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
})

// Value: protects=command-aware Vite resolution prevents an unrelated local or hoisted vite from shadowing vite-plus for a vp dev app and vice versa for a plain vite app; fails_when=vp dev resolves unrelated vite@5 instead of hoisted vite-plus; no_claim=Vite launcher startup
test('vp dev prefers vite-plus across the ancestor chain while plain vite prefers direct vite', async (context) => {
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
  const plainAssessed = await assessViteWorkspace(
    plainApp,
    process.execPath,
    SIGNAL,
    rootPlain,
  )

  // Assert
  assert.equal(spaAssessed.installation.version, '8.4.4')
  assert.equal(spaAssessed.installation.packageVersion, '8.4.4000')
  assert.equal(plainAssessed.installation.version, '7.3.8')
})

// Value: protects=nested vite-plus containment rejects symlinks leaving the repository, spoofed vite-plus manifests, and non-file Vite entries; fails_when=outside symlink or spoofed package is accepted; no_claim=root app resolution
test('nested vite-plus resolution rejects outside symlinks, spoofed manifests, and directory entries', async (context) => {
  // Arrange: outside symlink for vite-plus
  const outside = await makeFolder(context)
  await put(
    join(outside, 'vite-plus/package.json'),
    JSON.stringify({ name: 'vite-plus', version: '1.11.0' }),
  )
  const repoOutside = await makeFolder(context)
  const appOutside = join(repoOutside, 'apps/spa')
  await mkdir(join(appOutside, 'node_modules'), { recursive: true })
  await symlink(
    join(outside, 'vite-plus'),
    join(appOutside, 'node_modules/vite-plus'),
  )

  // Arrange: spoofed vite-plus manifest (wrong package name)
  const repoSpoof = await makeFolder(context)
  const appSpoof = join(repoSpoof, 'apps/spa')
  await installPnpmVitePlus(repoSpoof, appSpoof, {
    vitePlusName: 'not-vite-plus',
  })

  // Arrange: core entry is a directory instead of a regular file
  const repoDirEntry = await makeFolder(context)
  const appDirEntry = join(repoDirEntry, 'apps/spa')
  await installPnpmVitePlus(repoDirEntry, appDirEntry, {
    coreEntryAsDirectory: true,
  })

  // Act
  const outsideLookup = await resolveViteInstallation(
    appOutside,
    repoOutside,
    true,
  )
  const spoofLookup = await resolveViteInstallation(appSpoof, repoSpoof, true)
  const dirEntryLookup = await resolveViteInstallation(
    appDirEntry,
    repoDirEntry,
    true,
  )

  // Assert
  assert.deepEqual(outsideLookup, {
    found: false,
    reason: 'outside-repository',
  })
  assert.deepEqual(spoofLookup, { found: false, reason: 'not-vite' })
  assert.deepEqual(dirEntryLookup, { found: false, reason: 'not-vite' })
})

// Value: protects=vite-plus-only apps require both an accepted dev script and index.html so tooling-only vite-plus repos stay static-page eligible and monorepo roots without index.html are not misclassified as Vite apps; fails_when=tooling-only repo is claimed by vite-dev or monorepo root reads as app; no_claim=vite-dev start itself
test('vite-plus-only app detection requires both accepted dev script and index.html while keeping tooling-only repos eligible for static-page', async (context) => {
  // Arrange: real vite-plus SPA with vp dev + index.html
  const spaDir = await makeFolder(context)
  const spaManifest = {
    name: 'spa',
    devDependencies: { 'vite-plus': '1.11.0' },
    scripts: { dev: 'vp dev' },
  }
  await put(join(spaDir, 'package.json'), JSON.stringify(spaManifest))
  await put(join(spaDir, 'index.html'), '<!doctype html><h1>SPA</h1>')

  // Arrange: monorepo root declaring vite-plus with vp dev but NO index.html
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

  // Arrange: vite-plus package with --config escaping its folder
  const escapingDir = await makeFolder(context)
  const escapingManifest = {
    name: 'escaping',
    devDependencies: { 'vite-plus': '1.11.0' },
    scripts: { dev: 'vp dev --config ../outside.ts' },
  }
  await put(join(escapingDir, 'package.json'), JSON.stringify(escapingManifest))
  await put(join(escapingDir, 'index.html'), '<!doctype html><h1>Esc</h1>')

  // Act
  const spaIsVite = await isViteAppManifest(spaManifest, spaDir)
  const monorepoIsVite = await isViteAppManifest(monorepoManifest, monorepoRoot)
  const staticIsVite = await isViteAppManifest(staticManifest, staticDir)
  const escapingIsVite = await isViteAppManifest(escapingManifest, escapingDir)
  const spaOtherAdapter = otherAdapterOfManifest(spaManifest, spaDir)
  const staticOtherAdapter = otherAdapterOfManifest(staticManifest, staticDir)
  const escapingOtherAdapter = otherAdapterOfManifest(
    escapingManifest,
    escapingDir,
  )
  const staticProblem = await judgeStaticPage(staticDir, '/')

  // Assert
  assert.equal(spaIsVite, true)
  assert.equal(monorepoIsVite, false)
  assert.equal(staticIsVite, false)
  assert.equal(escapingIsVite, false)
  assert.equal(spaOtherAdapter, 'vite-dev')
  assert.equal(staticOtherAdapter, undefined)
  assert.equal(escapingOtherAdapter, undefined)
  assert.equal(staticProblem, undefined)
})

// Value: protects=node-test resolves repository-owned Vitest bundled through vite-plus (both pnpm virtual store and npm/yarn layouts) while enforcing package-name, regular-file, and repository-containment checks; fails_when=spoofed package, directory vitest.mjs, or outside link passes, or valid vite-plus Vitest is missed; no_claim=running Vitest itself
test('readVitestPrerequisite and readVitestViaVitePlusPrerequisite enforce manifest identity, regular-file entry, and containment', async (context) => {
  // Arrange: valid pnpm vite-plus layout with vitest 5.1.2
  const repoValid = await makeFolder(context)
  const { vitestReal } = await installPnpmVitePlus(repoValid, repoValid, {
    vitestVersion: '5.1.2',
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
  const hoistedResult = await readVitestViaVitePlusPrerequisite(
    repoHoisted,
    hoistedApp,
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
  assert.equal(hoistedResult.state, 'usable')
  assert.equal(
    hoistedResult.state === 'usable' && hoistedResult.version,
    '5.0.8',
  )
  assert.deepEqual(spoofResult, { state: 'unreadable-version' })
  assert.deepEqual(dirProgramResult, { state: 'program-missing' })
  assert.deepEqual(escapeResult, { state: 'links-outside' })
})

// Value: protects=configless nested workspace regression and vite-plus Vitest preference over an unrelated hoisted vitest@3, plus truthful missing-program wording and searchRepositoryVitest discovery; fails_when=configless nested workspace fails to resolve root vite-plus or fabricated vitest.mjs path appears in error; no_claim=running Vitest itself
test('node-test resolves vite-plus bundled Vitest in a configless nested workspace and prefers vite-plus over unrelated hoisted vitest', async (context) => {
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
  assert.deepEqual(searchUsable, { vitestSearch: 'usable' })
  assert.equal(searchOld.vitestSearch, 'unusable')
  assert.ok(
    searchOld.vitestSearch === 'unusable' &&
      searchOld.missing.includes('./node_modules/vite-plus, is 3.2.4'),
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

// Value: protects=readRootClaimBasis recognizes vite-plus bundled Vitest at a monorepo root with a root config file; fails_when=root claim skips root vite-plus Vitest; no_claim=executing Vitest listing
test('readRootClaimBasis resolves vite-plus bundled Vitest at the repository root', async (context) => {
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
})

// Value: protects=assertTestFileFitsAdapter treats 'vite-plus/test' as a Vitest runner import so node-native refuses it, bun-test refuses require('vite-plus/test'), and vitest-node accepts it including in dual-runner files; fails_when='vite-plus/test' slips through node-native or breaks vitest-node dual-runner files; no_claim=executing tests
test('assertTestFileFitsAdapter recognizes vite-plus/test across node-native, bun-test, and vitest-node', () => {
  // Arrange
  const vitePlusEsm = "import { describe, it, expect } from 'vite-plus/test'\n"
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
  assert.throws(
    () =>
      assertTestFileFitsAdapter(
        { adapter: 'node-native', testFile: 'src/a.test.ts' },
        vitePlusEsm,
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
        vitePlusCjs,
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      error.message.includes('vite-plus/test'),
  )
})

// Value: protects=MCP API 1.58, skill 1.1.3, help, error recovery, configuredProfile, and README stay aligned on Vite 6-8 and vite-plus support; fails_when=any public doc or version constant drifts; no_claim=runtime behavior
test('API 1.58 constants, help, error recovery, README, and bundled skill 1.1.3 document Vite 6-8 and vite-plus', async () => {
  // Arrange
  const help = viteHelp()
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
  assert.ok(CONFIGURED_PROFILE.scope.includes('Vite 6, 7 or 8 and vite-plus'))
  assert.ok(ERROR_RECOVERY.VITE_UNSUPPORTED.includes('Vite 6, 7 or 8'))
  assert.ok(ERROR_RECOVERY.VITE_UNSUPPORTED.includes('vp dev'))
  assert.ok(help.viteQuickStart.summary.includes('6, 7, 8'))
  assert.ok(help.viteQuickStart.summary.includes('vite-plus'))
  assert.ok(help.viteSupport.supported.some((line) => line.includes('vp dev')))
  assert.ok(readme.includes('with **MCP API 1.58**'))
  assert.ok(readme.includes('API 1.58 is additive:'))
  assert.ok(readme.includes('updates to **1.1.3**'))
  assert.ok(skillEntry.includes('metadata:\n  version: "1.1.3"\n'))
  assert.ok(browserRef.includes('Vite 6, 7 or 8 and `vite-plus` (`vp dev`'))
  assert.ok(testRef.includes("'vite-plus/test'"))
})
