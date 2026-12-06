import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'

import { findStableNodePath } from '../utils/findStableNodePath'

import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }

/**
 * Prepares a versioned install and the link to it that a package manager keeps: `versions/24.1.0/bin/node` is the real file, `bin/node` the link.
 * @param context - The test, which removes the folder afterwards.
 * @returns The folders and the two paths.
 * @example const install = await versionedInstall(context)
 */
async function versionedInstall(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-stable-node-'))
  context.after(() => removeTestFolder(directory))
  const realNode = join(directory, 'versions', '24.1.0', 'bin', 'node')
  const linkFolder = join(directory, 'bin')
  await mkdir(join(directory, 'versions', '24.1.0', 'bin'), {
    recursive: true,
  })
  await mkdir(linkFolder)
  await writeFile(realNode, '#!/bin/sh\n')
  await chmod(realNode, 0o755)
  await symlink(realNode, join(linkFolder, 'node'))
  return { directory, realNode, linkFolder, linkPath: join(linkFolder, 'node') }
}

// Value: protects=a learner whose node is found on PATH through a link of a package manager: the entry keeps that link, which follows the next upgrade, instead of the versioned real path; fails_when=the real path is handed out, so the next upgrade breaks the pasted entry; no_claim=that the editor starts the server (native check)
test(
  'a bare node name on PATH gives the link the learner node was found at when it leads to the verified file',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const install = await versionedInstall(context)
    const searchPath = `/nonexistent-folder${delimiter}${install.linkFolder}`
    // Act
    const stable = await findStableNodePath(
      'node',
      install.realNode,
      searchPath,
    )
    // Assert
    assert.equal(stable, install.linkPath)
  },
)

// Value: protects=the configured absolute path of a learner: it is kept when it leads to the verified file, even through a link; fails_when=the setting's own path is replaced by the versioned real path; no_claim=a setting that names a program that is not a Node (the next tests)
test(
  'an absolute configured path is kept when it leads to the verified file',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const install = await versionedInstall(context)
    // Act
    const stable = await findStableNodePath(install.linkPath, install.realNode)
    // Assert
    assert.equal(stable, install.linkPath)
  },
)

// Value: protects=the entry running the Node that passed the version check: a configured node that is another file (a version manager's shim that starts some other Node) never replaces the verified real path; fails_when=the shim's path is handed out, so the entry could start a different Node than the one checked; no_claim=what the shim starts
test(
  'a configured node that is another file than the verified one gives the verified real path',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const install = await versionedInstall(context)
    const shimFolder = join(install.directory, 'shims')
    await mkdir(shimFolder)
    await writeFile(join(shimFolder, 'node'), '#!/bin/sh\n')
    await chmod(join(shimFolder, 'node'), 0o755)
    // Act
    const stable = await findStableNodePath(
      'node',
      install.realNode,
      `${shimFolder}${delimiter}${install.linkFolder}`,
    )
    // Assert
    assert.equal(stable, install.realNode)
  },
)

// Value: protects=a PATH that holds a folder named node, an unexecutable file or a link to nothing before the real program: those places are passed over as a start passes them, and the first startable place decides; fails_when=a folder or a dead link is handed out, or the lookup stops at a place no start would run; no_claim=the order PATH has in every shell
test(
  'PATH places that cannot be started are passed over and the first startable one decides',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const install = await versionedInstall(context)
    const folderNamedNode = join(install.directory, 'folder-named-node')
    const deadLinkFolder = join(install.directory, 'dead-link')
    const notExecutableFolder = join(install.directory, 'not-executable')
    await mkdir(join(folderNamedNode, 'node'), { recursive: true })
    await mkdir(deadLinkFolder)
    await symlink(join(install.directory, 'gone'), join(deadLinkFolder, 'node'))
    await mkdir(notExecutableFolder)
    await writeFile(join(notExecutableFolder, 'node'), '#!/bin/sh\n')
    await chmod(join(notExecutableFolder, 'node'), 0o644)
    const searchPath = [
      folderNamedNode,
      deadLinkFolder,
      notExecutableFolder,
      install.linkFolder,
    ].join(delimiter)
    // Act
    const stable = await findStableNodePath(
      'node',
      install.realNode,
      searchPath,
    )
    // Assert
    assert.equal(stable, install.linkPath)
  },
)

// Value: protects=a spelling that depends on the folder the editor was opened from: a relative PATH entry, a relative configured path and an empty PATH never name a stable place, so the verified real path is handed out; fails_when=a relative path ends up in the entry, which a different working folder would resolve elsewhere; no_claim=every spelling a shell accepts
test(
  'relative places and an empty PATH give the verified real path',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const install = await versionedInstall(context)
    // Act
    const answers = [
      await findStableNodePath('node', install.realNode, 'bin'),
      await findStableNodePath(
        './bin/node',
        install.realNode,
        install.directory,
      ),
      await findStableNodePath('node', install.realNode, ''),
    ]
    // Assert
    assert.deepEqual(answers, [
      install.realNode,
      install.realNode,
      install.realNode,
    ])
  },
)
