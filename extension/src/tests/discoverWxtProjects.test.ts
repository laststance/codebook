import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { discoverWxtProjects } from '../utils/discoverWxtProjects'
import { readWxtProjectStatus } from '../utils/readWxtProjectStatus'

import { removeTestFolder } from './utils/removeTestFolder'

/**
 * Makes an empty repository folder by its real path, removed when the test ends.
 * @param context - Removes the folder when the test ends.
 * @returns The repository's real root.
 */
async function repository(context: TestContext): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wxt-projects-')),
  )
  context.after(() => removeTestFolder(root))
  return root
}

/**
 * Writes a file, making its folder first.
 * @param path - The absolute file path.
 * @param text - The file's text.
 */
async function put(path: string, text = ''): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

/**
 * Makes a folder a WXT project, with an installed `wxt` of the given version unless it is `undefined`.
 * @param folder - The project folder.
 * @param version - The installed WXT version, or `undefined` for none.
 * @param configName - The config file name.
 */
async function wxtProject(
  folder: string,
  version: string | undefined,
  configName = 'wxt.config.ts',
): Promise<void> {
  await put(join(folder, configName))
  if (version !== undefined)
    await put(
      join(folder, 'node_modules', 'wxt', 'package.json'),
      JSON.stringify({ name: 'wxt', version }),
    )
}

// protects=the status lists a WXT project at the root and at any depth, with its folder and resolved WXT version; fails_when=a project is missed for its depth or loses its version; no_claim=real WXT installs; the installed version is a stand-in package file
test('lists WXT projects at the root and at any depth below it, with the resolved WXT version', async (context) => {
  // Arrange
  const root = await repository(context)
  await wxtProject(root, '0.21.4')
  await wxtProject(join(root, 'clipper'), '0.21.4', 'wxt.config.mjs')
  await wxtProject(
    join(root, 'products', 'notes', 'clients', 'extension'),
    '0.21.0',
    'wxt.config.js',
  )
  // Act
  const discovery = await discoverWxtProjects(root)
  // Assert
  assert.deepEqual(discovery, {
    projects: [
      { folder: '.', wxtVersion: '0.21.4' },
      { folder: 'clipper', wxtVersion: '0.21.4' },
      {
        folder: 'products/notes/clients/extension',
        wxtVersion: '0.21.0',
      },
    ],
  })
})

// protects=node_modules, .git and dot-folders are never searched for a WXT config; fails_when=a config inside a dependency or a dot-folder is listed as a project; no_claim=symbolic links, which the walk does not follow
test('skips node_modules, .git and dot-folders when it looks for WXT projects', async (context) => {
  // Arrange
  const root = await repository(context)
  await wxtProject(join(root, 'node_modules', 'dependency'), '0.21.4')
  await wxtProject(join(root, '.git', 'hooks'), '0.21.4')
  await wxtProject(join(root, '.cache', 'tool'), '0.21.4')
  await wxtProject(join(root, 'real'), '0.21.4')
  // Act
  const { projects } = await discoverWxtProjects(root)
  // Assert
  assert.deepEqual(
    projects.map((project) => project.folder),
    ['real'],
  )
})

// protects=a list of WXT projects that was cut keeps those nearest to the root and says how to name a missing one; fails_when=a deep project displaces a shallow one, or the list is cut without a word; no_claim=the number itself
test('a cut list of WXT projects keeps the nearest and says how to name a missing one', async (context) => {
  // Arrange
  const root = await repository(context)
  for (let index = 0; index < 50; index += 1)
    await wxtProject(join(root, 'deep', `inner${index}`), undefined)
  await wxtProject(join(root, 'top'), undefined)
  // Act
  const status = await readWxtProjectStatus(root, async () => '24.0.0')
  // Assert
  assert.equal(status.wxtProjects.length, 50)
  assert.equal(status.wxtProjects[0]?.folder, 'top')
  assert.match(
    status.wxtProjectsNote ?? '',
    /^The list of WXT projects is incomplete: .* declare that folder as extensionRoot/,
  )
})

// protects=a project of any WXT line is listed with its version, and one without installed dependencies reads missing; fails_when=a line or a prerelease is left out, or a missing install reads as a version; no_claim=that the version builds, which the build checks
test('lists projects of every WXT line and says where WXT is not installed', async (context) => {
  // Arrange
  const root = await repository(context)
  await wxtProject(join(root, 'none'), undefined)
  await wxtProject(join(root, 'newer'), '0.22.0')
  await wxtProject(join(root, 'older'), '0.20.9')
  await wxtProject(join(root, 'pre'), '0.21.4-beta.1')
  // Act
  const { projects } = await discoverWxtProjects(root)
  // Assert
  assert.deepEqual(projects, [
    { folder: 'newer', wxtVersion: '0.22.0' },
    { folder: 'none', wxtVersion: 'missing' },
    { folder: 'older', wxtVersion: '0.20.9' },
    { folder: 'pre', wxtVersion: '0.21.4-beta.1' },
  ])
})

// protects=a WXT installed at the repository root counts for a project below it, as Node resolves a hoisted package; fails_when=a hoisted install reads missing; no_claim=workspaces managers' link layouts, which are not followed beyond plain node_modules folders
test('resolves a WXT hoisted to the repository root for a project below it', async (context) => {
  // Arrange
  const root = await repository(context)
  await put(join(root, 'hoisted', 'wxt.config.ts'))
  await put(
    join(root, 'node_modules', 'wxt', 'package.json'),
    JSON.stringify({ version: '0.21.2' }),
  )
  // Act
  const { projects } = await discoverWxtProjects(root)
  // Assert
  assert.deepEqual(projects, [{ folder: 'hoisted', wxtVersion: '0.21.2' }])
})

// protects=a WXT hoisted to a folder above the repository root counts for a project, as the build resolves it; fails_when=the status stops climbing at the repository root and reads missing while the build would start; no_claim=real WXT installs; the package file is a stand-in
test('resolves a WXT hoisted to a folder above the repository root', async (context) => {
  // Arrange
  const outer = await repository(context)
  const root = join(outer, 'repo')
  await put(join(root, 'app', 'wxt.config.ts'))
  await put(
    join(outer, 'node_modules', 'wxt', 'package.json'),
    JSON.stringify({ version: '0.21.3' }),
  )
  // Act
  const { projects } = await discoverWxtProjects(root)
  // Assert
  assert.deepEqual(projects, [{ folder: 'app', wxtVersion: '0.21.3' }])
})

// protects=an unreadable nearest wxt manifest does not hide a valid one further up, matching the build's lookup; fails_when=the status answers missing at the broken nearest manifest while the build would use the one above; no_claim=real WXT installs; the package files are stand-ins
test('reports the valid WXT further up when the nearest wxt manifest is broken', async (context) => {
  // Arrange
  const root = await repository(context)
  await put(join(root, 'app', 'wxt.config.ts'))
  await put(
    join(root, 'app', 'node_modules', 'wxt', 'package.json'),
    '{ not json',
  )
  await put(
    join(root, 'node_modules', 'wxt', 'package.json'),
    JSON.stringify({ version: '0.21.5' }),
  )
  // Act
  const { projects } = await discoverWxtProjects(root)
  // Assert
  assert.deepEqual(projects, [{ folder: 'app', wxtVersion: '0.21.5' }])
})
