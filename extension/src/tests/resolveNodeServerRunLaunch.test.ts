import assert from 'node:assert/strict'
import { mkdtemp, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as NodeServerRunDependenciesModule from '../nodeServerRunDependencies'
import { createNodeServerRunUtilities } from '../utils/createNodeServerRunUtilities'
import { resolveNodeServerRunLaunch } from '../utils/resolveNodeServerRunLaunch'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

// Value: protects=a node-server run's node launch imports Codebook's compiled request-context preload (found beside its path module in dist), while a Bun launch adds none because its bootstrap keeps the context; fails_when=the node launch lacks the preload (every stop falls back to timing), points at a file the build does not emit, or a Bun launch gets a Node --import; why_new=Issue 388 task 1 (O1 step 2); seam=the real launch resolution over a real folder, the compiled file the preload URL names, and a stand-in Bun lookup; no_claim=that the learner's Bun or node loads the file (the real-process tests run them)
test('a node server launch imports the request-context preload and a Bun launch leaves the context to its bootstrap', async (t) => {
  // Arrange
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-run-launch-')),
  )
  t.after(() => removeTestFolder(workspace))
  await writeFile(join(workspace, 'server.js'), 'export {}\n')
  const learnersBun = async () => ({
    executable: '/opt/bun/bin/bun',
    version: '1.4.5',
  })
  // Act
  const nodeLaunch = await resolveNodeServerRunLaunch(workspace, {
    packageRoot: '.',
    entry: 'server.js',
    loader: 'node',
  })
  const bunLaunch = await resolveNodeServerRunLaunch(
    workspace,
    { packageRoot: '.', entry: 'server.js', loader: 'bun' },
    learnersBun,
  )
  // The file node would load for the URL; a URL of no emitted file finds none.
  const preloadFile =
    nodeLaunch.requestContextPreload === undefined
      ? undefined
      : await stat(fileURLToPath(nodeLaunch.requestContextPreload)).catch(
          () => undefined,
        )
  // Assert
  assert.equal(
    nodeLaunch.requestContextPreload,
    pathToFileURL(
      join(__dirname, '..', 'runtimeSupport', 'nodeRequestContext.js'),
    ).href,
  )
  assert.equal(
    preloadFile?.isFile(),
    true,
    `the build emits no file at ${nodeLaunch.requestContextPreload}`,
  )
  assert.equal(bunLaunch.requestContextPreload, undefined)
  assert.equal(bunLaunch.loader.kind, 'bun')
})

// Value: protects=the node-server runs the editor creates (createProductNodeServerRunDependencies) launch node with Codebook's request-context preload; fails_when=the product wiring resolves launches without the preload (as a script run's does) while the tests' copy keeps it, so each editor run reads timing; why_new=the real-process tests run realNodeServerDependencies, the tests' copy of this wiring, never the product's own; seam=none: the compiled product module, loaded with a stand-in for its editor-backed debugger module only; no_claim=the editor's debugger, or the order of the preload and a tsx loader (nodeServerLaunchCommand.test.ts)
test('the node-server run the editor creates launches a node server with the request-context preload', async (t) => {
  // Arrange
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-product-run-launch-')),
  )
  t.after(() => removeTestFolder(workspace))
  await writeFile(join(workspace, 'server.js'), 'export {}\n')
  // Only the editor-backed debugger module needs the editor; every other part of the product's wiring loads as it ships.
  const product = await loadModule<typeof NodeServerRunDependenciesModule>(
    resolve(__dirname, '../nodeServerRunDependencies.js'),
    {
      './vscodeNodeServerDebugger': {
        createVscodeNodeServerDebugger: () => {
          throw new Error('no editor debugger in this test')
        },
      },
    },
  )
  const dependencies = product.createProductNodeServerRunDependencies({
    node: { executable: process.execPath, version: process.versions.node },
    utilities: createNodeServerRunUtilities({
      get: () => undefined,
      update: async () => undefined,
    }),
  })
  // Act
  const launch = await dependencies.resolveLaunch(workspace, {
    packageRoot: '.',
    entry: 'server.js',
    loader: 'node',
  })
  // Assert
  assert.equal(
    launch.requestContextPreload,
    pathToFileURL(
      join(__dirname, '..', 'runtimeSupport', 'nodeRequestContext.js'),
    ).href,
  )
})
