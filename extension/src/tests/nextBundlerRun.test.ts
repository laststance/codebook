import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { applicationFieldsOf } from '../utils/runResourceFields'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { libraryBrowserOptions } from './utils/libraryBrowserRunHarness'
import { LIBRARY_APP_FOLDER } from './utils/libraryBuildHarness'
import { stageLibrary } from './utils/libraryServerRunHarness'

// Value: protects=a learner and a chat read in the run which bundler builds the application and why, and that bundler is the one Next was started with; fails_when=the run resource lacks nextBundler, or the start chooses by itself; seam=the harness's stand-in launcher; no_claim=the choice (nextBundlerOf tests) and the journal (settleNextPackage tests)
test('a run names its bundler with the reason and starts Next with its option', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context)
  await writeFile(
    join(harness.directory, 'package.json'),
    JSON.stringify({ scripts: { dev: 'next dev --custom-webpack' } }),
  )
  // Act
  await harness.run.prepare()
  // Assert
  // The run lives in its own module realm, so its objects are compared by value.
  const { nextBundler } = JSON.parse(JSON.stringify(harness.run.view()))
  const [launch] = JSON.parse(
    JSON.stringify(harness.developmentServerLaunchArguments),
  )
  assert.deepEqual(nextBundler, {
    bundler: 'webpack',
    reason: 'The dev script runs `next dev --custom-webpack`.',
  })
  assert.equal(launch.at(-1).bundlerOption, '--custom-webpack')
})

// Value: protects=the chat that reads the run by its address can tell the learner on which bundler the application runs and why; fails_when=the view of the run knows the bundler and the resource leaves it out; no_claim=the text a chat makes of it
test('the resource of a run gives the bundler and the reason to the chat', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context)
  await writeFile(
    join(harness.directory, 'package.json'),
    JSON.stringify({ scripts: { dev: 'next dev --webpack' } }),
  )
  await harness.run.prepare()
  // Act
  const resource = JSON.parse(
    JSON.stringify(applicationFieldsOf(harness.run.view(), false)),
  )
  // Assert
  assert.deepEqual(resource.nextBundler, {
    bundler: 'webpack',
    reason: 'The dev script runs `next dev --webpack`.',
  })
})

// Value: protects=a stop in the source of a workspace library pauses in an application that starts Turbopack by itself, on the bundler where Codebook finds it, and the learner reads why; fails_when=the run does not tell the choice which of its stops lie in a library, so it starts on Turbopack without a sign; seam=the harness's stand-in launcher
test('a run with a stop in a workspace library starts on webpack and names that stop', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    libraryBrowserOptions(stageLibrary({ inBrowser: ['modern'] })),
  )
  const manifest = join(harness.directory, LIBRARY_APP_FOLDER, 'package.json')
  await writeFile(
    manifest,
    JSON.stringify({
      ...JSON.parse(await readFile(manifest, 'utf8')),
      scripts: { dev: 'next dev --turbopack' },
    }),
  )
  // Act
  await harness.run.prepare()
  // Assert
  const { nextBundler } = JSON.parse(JSON.stringify(harness.run.view()))
  assert.equal(nextBundler.bundler, 'webpack')
  assert.match(nextBundler.reason, /lies in a workspace library\.$/)
})
