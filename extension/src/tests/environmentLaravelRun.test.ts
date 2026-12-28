import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { LaravelRunParts } from '../configuredBrowserRun/laravelRunParts'
import type { ConfiguredDefinition } from '../configuredStudySchemas'
import { createLaravelRunParts } from '../createLaravelRunParts'
import type * as LoaderModule from '../loadLaravelRunParts'
import type { RuntimeDefinition } from '../runtime'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { LARAVEL_PROJECT, laravelDeclaration } from './utils/laravelProject'
import { createEnvironmentWith } from './utils/nodeServerEnvironment'
import { RUST_TEST_ENVIRONMENT_STUBS } from './utils/rustTestEnvironmentStubs'
import { standInPhp } from './utils/standInPhp'

/** What the window gave to the run it made. */
type GivenToRun = { laravel?: LaravelRunParts }

/** The real environment over an installed Laravel application with a stand-in PHP, whose runs only keep what they are made with. */
async function windowOnLaravel(context: TestContext) {
  const php = await standInPhp()
  context.after(() => php.dispose())
  const { PATH } = process.env
  process.env.PATH = php.path
  context.after(() => {
    process.env.PATH = PATH
  })
  const given: GivenToRun[] = []
  class KeepingRun {
    readonly id = `run-${given.length + 1}`
    constructor(options: GivenToRun) {
      given.push(options)
    }
    view() {
      return { status: 'ready', cleaned: true, snapshots: [] }
    }
  }
  const unused = (): never => assert.fail('no stop lies in PHP here')
  // The loader brings the editor's own debug session, which plain Node has not; everything else is the real side of a run.
  const loadLaravelRunParts: typeof LoaderModule.loadLaravelRunParts = async ({
    adapterHost: _adapterHost,
    ...window
  }) =>
    createLaravelRunParts({
      ...window,
      readCodeLines: unused,
      debuggerParts: {
        debugger: { launch: unused, continuePause: unused, stop: unused },
        createDebugger: unused,
        createReader: unused,
        readStop: unused,
      },
    })
  const { environment, questions, directory } = await createEnvironmentWith(
    context,
    {
      gaps: [],
      chromeVersionText: 'Google Chrome 159.0.7900.10',
      modalChoice: undefined,
      rustTestModules: {
        ...RUST_TEST_ENVIRONMENT_STUBS,
        './configuredBrowserRun': { ConfiguredBrowserRun: KeepingRun },
        './loadLaravelRunParts': { loadLaravelRunParts },
      },
    },
  )
  for (const [name, text] of Object.entries(LARAVEL_PROJECT)) {
    await mkdir(dirname(join(directory, name)), { recursive: true })
    await writeFile(join(directory, name), text)
  }
  return { environment, questions, directory, given }
}

/** A run's definition; its article and its sources are read by the run alone, which these tests do not start. */
function definitionOf(
  configuration: ConfiguredDefinition['configuration'],
): RuntimeDefinition {
  const { configurationHash, descriptor } = createConfiguredStudy()
  return { configuration, configurationHash, descriptor: descriptor! }
}

// Value: protects=the run of a Laravel page asks the learner in the window's own dialog, Cancel starts nothing, and no private folder of the window is shown; fails_when=the window makes such a run without its parts, answers for the learner, or keeps its folders to itself; no_claim=the servers behind the question, and PHP's debugger, which the loader brings
test('the window gives the run of a Laravel page its question, and Cancel ends it', async (context) => {
  // Arrange
  const { environment, questions, directory, given } =
    await windowOnLaravel(context)
  const configuration = laravelDeclaration([])
  const definition = definitionOf(configuration)
  const { signal } = context
  await environment.createRuntime(join(directory, 'run'), definition, {
    signal,
    deadlineAt: 600_000,
    preparationDeadlineAt: 90_000,
    privateRoots: { storage: ['/private/window-storage'] },
  })
  const parts = given[0]!.laravel!
  // Act
  const plan = await parts.plan({
    workspace: directory,
    node: process.execPath,
    package: await parts.resolvePackage(directory, undefined),
    configuration,
    descriptor: definition.descriptor,
    signal,
  })
  const refusal: unknown = await parts
    .confirm(plan, { id: 'run-1', signal })
    .catch((error) => error)
  // Assert
  assert.equal(parts.adapter.name, 'laravel-dev')
  assert.equal((refusal as { code?: string }).code, 'LARAVEL_NOT_CONFIRMED')
  assert.equal(questions.length, 1)
  assert.match(String(questions[0]?.[0]), /^Start .+ for this page run\?$/)
  assert.equal(
    parts.mask('kept in /private/window-storage/run'),
    'kept in <storage>/run',
  )
})

// Value: protects=a run of another adapter asks nothing about PHP and loads nothing of it; fails_when=every run gets Laravel's side; no_claim=what such a run does
test('the window gives a run of another adapter nothing of Laravel', async (context) => {
  // Arrange
  const { environment, directory, given } = await windowOnLaravel(context)
  // Act
  await environment.createRuntime(
    join(directory, 'run'),
    definitionOf(createConfiguredStudy().configuration),
  )
  // Assert
  assert.equal(given.length, 1)
  assert.equal(given[0]?.laravel, undefined)
})
