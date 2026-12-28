import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { z } from 'zod'

import { CONFIGURED_PROFILE } from '../configuredProfile'
import type * as EnvironmentModule from '../environment'
import { ERROR_RECOVERY } from '../errors'
import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { readResource } from '../resources'
import { startIntentSchema, startSchema } from '../schemas'
import { leanStatusOf } from '../utils/leanStatusOf'
import { isReadableStudyFormatOfConfiguration } from '../utils/studyFormatOfConfiguration'
import { validateConfiguredStudyEvidence } from '../utils/validateConfiguredStudyEvidence'

import { createHarness } from './helpers'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { RUST_TEST_ENVIRONMENT_STUBS } from './utils/rustTestEnvironmentStubs'

const INSTANCE = '11111111-1111-4111-8111-111111111111'

/** A start on a page of a Laravel application, or of the adapter given, with a stop in the page. */
function startWith(extra: Record<string, unknown> = {}): {
  instanceId: string
  profile: string
  key: string
  configuration: Record<string, unknown>
} {
  return {
    instanceId: INSTANCE,
    profile: 'repository-browser',
    key: 'laravel',
    configuration: {
      version: 3,
      adapter: 'laravel-dev',
      book: { bookId: 'orders', revision: 1, nodeId: 'save', anchorIndex: 0 },
      source: {
        path: 'resources/js/pages/orders/form.tsx',
        hash: 'a'.repeat(64),
        line: 30,
        column: 22,
      },
      participant: 'browser',
      afterOperation: 1,
      before: [{ kind: 'visible', selector: 'form' }],
      after: [{ kind: 'visible', selector: 'article' }],
      operations: [{ kind: 'click', title: 'Save', selector: '#save' }],
      inspections: [{ path: 'form.data.title', mode: 'value', required: true }],
      ...extra,
    },
  }
}

// Value: protects=a chat that follows the help starts a run on a page of a Laravel application; fails_when=the start's own check, the check of the service or the binding of the article refuses the adapter; no_claim=the run itself
test('a start under laravel-dev is accepted on its whole way to the run', () => {
  // Arrange
  const start = startWith({ phpServer: { env: { QUEUE_CONNECTION: 'sync' } } })
  // Act
  const answers = [
    startSchema.safeParse(start),
    startIntentSchema.safeParse(start),
    liveRepositoryConfigSchema.safeParse(start.configuration),
  ].map((answer) => answer.error?.message)
  // Assert
  assert.deepEqual(answers, [undefined, undefined, undefined])
})

// Value: protects=a chat corrects a wrong declaration in one try: the refusal names the field and says what to declare, and no field of another adapter stands beside it; fails_when=the sentence is buried in a list of every adapter's complaints, or the refusal of another adapter starts to speak of Laravel; no_claim=how an editor shows a refusal
test('a wrong Laravel declaration is refused at its own field alone, and another adapter hears nothing of it', () => {
  // Arrange
  const pageStop = startWith({
    additionalStops: [
      {
        participant: 'browser',
        source: {
          path: 'resources/views/home.blade.php',
          hash: 'b'.repeat(64),
          line: 3,
          column: 1,
        },
        anchorIndex: 1,
        inspections: [{ path: 'title', mode: 'value', required: true }],
        afterOperation: 1,
      },
    ],
  })
  const vite = startWith({ adapter: 'vite-dev', phpServer: { env: {} } })
  // Act
  const refused = startSchema.safeParse(pageStop).error?.issues ?? []
  const others = JSON.stringify(startSchema.safeParse(vite).error?.issues)
  // Assert
  assert.deepEqual(
    refused.map(({ path, message }) => [path.join('.'), message]),
    [
      [
        'configuration.additionalStops.0.source.path',
        'A browser stop of a laravel-dev run lies in a file of the page; resources/views/home.blade.php is declared at configuration.additionalStops.0.source.path. Declare participant "server" for a stop in PHP.',
      ],
    ],
  )
  assert.match(others, /phpServer/)
  assert.doesNotMatch(others, /laravel/i)
})

// Value: protects=every chat, whose editor carries the input of each tool in each conversation, and the browser help, which a chat of another adapter reads; fails_when=the schema of a Laravel page, as long as those of all other adapters together, is published in either; no_claim=the length of the rest
test('the schema of a Laravel page stands in its own help alone', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const schemaOf = async (help: string): Promise<string> => {
    const resource = await readResource(
      harness.service,
      `codebook://help/${help}/all`,
    )
    return JSON.stringify(
      'text' in resource ? JSON.parse(resource.text).configurationSchema : {},
    )
  }
  // Act
  const published = JSON.stringify(z.toJSONSchema(startSchema, { io: 'input' }))
  const [browser, laravel] = await Promise.all(
    ['repository-browser', 'laravel-dev'].map(schemaOf),
  )
  // Assert
  assert.doesNotMatch(published, /"phpServer"/)
  assert.match(published, /codebook:\/\/help\/laravel-dev/)
  assert.doesNotMatch(browser ?? '', /laravel-dev|phpServer/)
  assert.match(laravel ?? '', /"phpServer"/)
})

// Value: protects=a chat finds the way from the status to the run of a Laravel page: the profile lists the adapter, the browser help and the status send it to the help that holds its example, and each error leads back there; fails_when=one of these places does not name it; no_claim=how a chat model chooses
test('the profile, the browser help, the status and the errors lead to the help of a Laravel page', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service } = harness
  const read = async (uri: string) => {
    const resource = await readResource(service, uri)
    return JSON.parse('text' in resource ? resource.text : '{}')
  }
  const status = await service.status()
  const withApplication = {
    ...status,
    profiles: status.profiles.map((profile) =>
      profile.id === 'repository-browser'
        ? {
            ...profile,
            prerequisites: {
              ready: false,
              missing: [],
              adapters: { 'laravel-dev': { ready: true, missing: [] } },
            },
          }
        : profile,
    ),
  }
  // Act
  const page = await read('codebook://help/repository-browser')
  const errors = await read('codebook://help/errors/all')
  const lean = JSON.stringify(
    leanStatusOf(withApplication as typeof status, new Set()),
  )
  // Assert
  assert.equal(CONFIGURED_PROFILE.adapters.at(-1), 'laravel-dev')
  assert.match(CONFIGURED_PROFILE.scope, /^Six development runtimes/)
  assert.match(CONFIGURED_PROFILE.scope, /laravel-dev \(since API 1\.75\)/)
  assert.deepEqual(page.adapters['laravel-dev'], {
    when: 'a page of a Laravel app (a folder with artisan)',
    readAt: 'codebook://help/laravel-dev',
  })
  assert.match(
    lean,
    /"laravel-dev":\{"ready":true,"helpUri":"codebook:\/\/help\/laravel-dev"\}/,
  )
  assert.deepEqual(errors, ERROR_RECOVERY)
})

// Value: protects=a chat whose workspace is a Laravel application sees laravel-dev in the status, and Set Up Saved Session offers it; fails_when=the status or the setup reads the adapters without Laravel, or vite-dev still offers to start the folder; no_claim=PHP itself, which is not started here
test('the status and the sign-in setup name laravel-dev in a workspace with a Laravel application', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-laravel-status-'))
  context.after(() => removeTestFolder(directory))
  const chromeExecutable = join(directory, 'chrome')
  const files: Record<string, string> = {
    'product.json': JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
    'dist/build.json': JSON.stringify({
      revision: 'fixture',
      dirty: false,
      sourceHash: 'fixture',
    }),
    artisan: '#!/usr/bin/env php\n',
    '.env': 'APP_NAME=Order\n',
    'public/index.php': '<?php\n',
  }
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(join(directory, path, '..'), { recursive: true })
    await writeFile(join(directory, path), contents)
  }
  await writeFile(chromeExecutable, '#!/bin/sh\n', { mode: 0o755 })
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': { ConfiguredBrowserRun: class {} },
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      'node:util': {
        promisify: () => async () => ({ stdout: 'Google Chrome 140.0' }),
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: directory } }],
          getConfiguration: () => ({
            get: (key: string, fallback: string) =>
              key === 'chromeExecutable' ? chromeExecutable : fallback,
          }),
        },
        env: { appRoot: directory, appName: 'Visual Studio Code' },
        version: '1.140.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment({
    extensionPath: directory,
  })
  context.after(() => environment.dispose())
  // Act
  const status = await environment.prerequisites({ discoverPackages: true })
  const setup = await environment.savedSessionSetupInputs!()
  // Assert
  const listed = status.profiles?.['repository-browser']?.adapters
  const offered = setup.ready ? setup.adapters : undefined
  for (const adapters of [listed, offered]) {
    assert.equal(Object.keys(adapters ?? {}).at(-1), 'laravel-dev')
    assert.equal(adapters?.['laravel-dev']?.ready, false)
    assert.match(
      adapters?.['laravel-dev']?.missing.join(' ') ?? '',
      /composer install/,
    )
    assert.equal(adapters?.['vite-dev']?.ready, false)
  }
})

// Value: protects=a study file cannot pass a Laravel run off as one of a format that has no rules for it; fails_when=a format from 3 to 32 is readable for the adapter; no_claim=format 33 itself (studyFormat33.test.ts)
test('no study format before 33 holds a laravel-dev configuration', () => {
  // Arrange
  const study = createOperationsStudy()
  const { configuration: declared } = study
  assert.equal(declared.version, 3)
  const laravel = { ...declared, adapter: 'laravel-dev' as const }
  const formats = Array.from({ length: 30 }, (_, index) => index + 3)
  // Act
  const readable = formats.filter((format) =>
    isReadableStudyFormatOfConfiguration(format, laravel),
  )
  // Assert
  assert.deepEqual(formats.slice(0, 1).concat(formats.slice(-1)), [3, 32])
  assert.deepEqual(readable, [])
})

// Value: protects=a pause in PHP stands in no study of another run, whose readers show a module, its map and its script; fails_when=the wider source of an observation lets one through; no_claim=the rules of format 33
test('a study of another adapter with a pause in PHP is refused', () => {
  // Arrange
  const study = createOperationsStudy()
  const observations = study.observations.map((observation) =>
    observation.participant === 'server'
      ? {
          ...observation,
          source: {
            text: observation.source.text,
            hash: observation.source.hash,
            line: observation.source.line,
            column: observation.source.column,
            language: 'php' as const,
          },
        }
      : observation,
  )
  // Act
  const untouched = validateConfiguredStudyEvidence(study, study.workspaceKey)
  const withPhp = (): unknown =>
    validateConfiguredStudyEvidence(
      { ...study, observations },
      study.workspaceKey,
    )
  // Assert
  assert.equal(untouched, undefined)
  assert.throws(withPhp, /Only a study of format 33 keeps a PHP source\./)
})
