import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { resolveNodeServerRunLaunch } from '../utils/resolveNodeServerRunLaunch'

import { removeTestFolder } from './utils/removeTestFolder'

// Value: protects=a node-server run's node launch imports Codebook's compiled request-context preload (found beside its path module in dist), while a Bun launch adds none because its bootstrap keeps the context; fails_when=the node launch lacks the preload (every stop falls back to timing), points at a file the build does not emit, or a Bun launch gets a Node --import; why_new=Issue 388 task 1 (O1 step 2); seam=the real launch resolution over a real folder and a stand-in Bun lookup; no_claim=that the learner's Bun or node loads the file (the real-process tests run them)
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
  // Assert
  assert.equal(
    nodeLaunch.requestContextPreload,
    pathToFileURL(
      join(__dirname, '..', 'runtimeSupport', 'nodeRequestContext.js'),
    ).href,
  )
  assert.equal(bunLaunch.requestContextPreload, undefined)
  assert.equal(bunLaunch.loader.kind, 'bun')
})
