import assert from 'node:assert/strict'
import { cp } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'

import type { DevServerDeclaration } from '../devServerDeclarationSchema'
import { readRepositoryAdapterReadiness } from '../utils/readRepositoryAdapterReadiness'

import { createHarness } from './helpers'
import { createViteRepository } from './utils/createViteRepository'
import { createReactScriptsRepository } from './utils/reactScriptsFixture'

/**
 * Opens a repository whose root is the given app, in a window that reports the app's own readiness, as `codebook_status` and the start read it.
 * @param context - The test, which closes the window.
 * @param app - The app's folder, copied to the repository's root.
 * @param missing - What every start lacks, such as Chrome.
 * @returns A function that starts a run of the root app through the service and answers its refusal, if any, and how many runs reached their runtime.
 * @example const start = await openRootApp(context, repository.root)
 */
async function openRootApp(
  context: TestContext,
  app: string,
  missing: string[] = [],
) {
  const holder = { directory: '' }
  const harness = await createHarness({
    prerequisites: async () => ({
      ready: missing.length === 0,
      missing,
      profiles: {
        'repository-browser': {
          ready: false,
          missing: ['Install Next.'],
          adapters: await readRepositoryAdapterReadiness(
            holder.directory,
            process.execPath,
            new AbortController().signal,
          ),
        },
      },
    }),
  })
  holder.directory = harness.directory
  context.after(() => harness.close())
  await cp(app, harness.directory, { recursive: true })
  const { service, configuration, runtimes } = harness
  return async (
    adapter: 'vite-dev' | 'react-scripts-dev',
    devServer?: DevServerDeclaration,
  ) => {
    const receipt = service.start({
      instanceId: service.instanceId,
      profile: 'repository-browser',
      key: 'root-app',
      configuration: {
        version: 3,
        adapter,
        book: configuration.book,
        source: configuration.source,
        participant: 'browser',
        afterOperation: 1,
        before: configuration.action.before,
        after: configuration.action.after,
        operations: [{ kind: 'click', title: 'Toggle', selector: '#toggle' }],
        inspections: configuration.inspections,
        ...(devServer ? { devServer } : {}),
      },
    })
    const record = service.record(receipt)
    await record.preparation
    return { error: service.state(record).error, runs: runtimes.length }
  }
}

// Protects from: a Vite app at the repository root whose dev script wraps vite, refused by the root's readiness although its declaration names the command.
test('a root Vite app behind a wrapping dev script starts when devServer.command names its start', async (context) => {
  // Arrange
  const repository = await createViteRepository(context, {
    dev: 'node ./scripts/dev.mjs',
  })
  const undeclared = await openRootApp(context, repository.root)
  const declared = await openRootApp(context, repository.root)

  // Act
  const refused = await undeclared('vite-dev')
  const started = await declared('vite-dev', { command: 'vite' })

  // Assert
  assert.equal(refused.error?.code, 'PREREQUISITE_MISSING')
  assert.match(refused.error.message, /the command word node/)
  assert.equal(refused.runs, 0)
  assert.equal(started.error, undefined)
  assert.equal(started.runs, 1)
})

// Protects from: the same refusal for a Create React App project at the root, such as one started with concurrently.
test('a root react-scripts app behind concurrently starts when devServer.command names its start', async (context) => {
  // Arrange
  const repository = await createReactScriptsRepository(context, {
    appFolder: '.',
    startScript: () => "concurrently --restart-tries 20 'npm:watch-*'",
  })
  const undeclared = await openRootApp(context, repository.root)
  const declared = await openRootApp(context, repository.root)

  // Act
  const refused = await undeclared('react-scripts-dev')
  const started = await declared('react-scripts-dev', {
    command: 'react-scripts start',
  })

  // Assert
  assert.equal(refused.error?.code, 'PREREQUISITE_MISSING')
  assert.equal(refused.runs, 0)
  assert.equal(started.error, undefined)
  assert.equal(started.runs, 1)
})

// Protects from: the declaration waiving what every run needs.
test('a root app that declares devServer still waits for Chrome', async (context) => {
  // Arrange
  const repository = await createViteRepository(context, {
    dev: 'node ./scripts/dev.mjs',
  })
  const start = await openRootApp(context, repository.root, [
    'Chrome is missing.',
  ])

  // Act
  const refused = await start('vite-dev', { command: 'vite' })

  // Assert
  assert.equal(refused.error?.code, 'PREREQUISITE_MISSING')
  assert.equal(refused.error.message, 'Chrome is missing.')
  assert.equal(refused.runs, 0)
})
