import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import {
  type RetainedRepositoryConfiguration,
  operationsRepositoryConfigSchema,
} from '../repositoryConfigSchemas'
import type { NextBundler } from '../utils/devScriptBundlerOf'
import { FORMS_ON_WEBPACK } from '../utils/formsOnWebpack'
import { nextBundlerOf } from '../utils/nextBundlerOf'
import { rootNextPackage } from '../utils/resolveNextPackage'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { removeTestFolder } from './utils/removeTestFolder'

/** What an application's own start uses in these tests: Turbopack, chosen by Next. */
const OWN_START: NextBundler = {
  bundler: 'turbopack',
  reason:
    'The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself.',
}

/**
 * Creates an application that holds these empty files.
 * @returns The application, as a run settled it.
 */
async function appWith(
  context: TestContext,
  files: readonly string[],
  nextVersion = '16.5.3',
) {
  const root = await mkdtemp(join(tmpdir(), 'codebook-bundler-of-run-'))
  context.after(() => removeTestFolder(root))
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), '')
  }
  return { ...rootNextPackage(root), nextVersion }
}

/** One stop at line 12 of a file, reached by the run's one click. */
function runWith(
  path: string,
  {
    participant = 'server',
    afterOperation = 1,
    ...rest
  }: {
    participant?: 'browser' | 'server'
    afterOperation?: number
    page?: string
    runsIn?: 'proxy'
    entryPath?: string
    packageRoot?: string
    library?: { packageRoot: string }
  } = {},
): RetainedRepositoryConfiguration {
  const { book, source, inspections, before, after } = operationsParts()
  return operationsRepositoryConfigSchema.parse({
    version: 3,
    adapter: 'next-dev-webpack',
    book,
    source: { ...source, path, line: 12 },
    participant,
    afterOperation,
    before,
    after,
    inspections,
    operations: [{ kind: 'click', title: 'Save', selector: '#save' }],
    ...rest,
  })
}

/** The parts of a configuration that say nothing about its bundler. */
function operationsParts() {
  const { configuration } = createOperationsStudy()
  assert.ok(configuration.version === 3)
  return configuration
}

const APP_FILES = [
  'app/page.tsx',
  'app/orders/page.tsx',
  'app/api/items/route.ts',
  'pages/reports.tsx',
  'pages/api/export.ts',
  'proxy.ts',
]

// Value: protects=an ordinary question about an App Router page is followed on Turbopack, as the application is built; fails_when=a form of the table takes a run that has none of them, so that everything stays on webpack; no_claim=the start (settleNextPackage)
test('a page stop, a server render and a Server Action after an operation run with the bundler of the application', async (context) => {
  // Arrange
  const app = await appWith(context, APP_FILES)
  const runs = [
    runWith('app/orders/list.tsx', { participant: 'browser' }),
    runWith('app/orders/page.tsx', { page: '/orders' }),
    runWith('app/orders/actions.ts'),
  ]

  // Act
  const chosen = await Promise.all(
    runs.map((configuration) =>
      nextBundlerOf(OWN_START, app, { configuration, libraryStopFiles: [] }),
    ),
  )

  // Assert
  assert.deepEqual(chosen, [OWN_START, OWN_START, OWN_START])
})

// Value: protects=a question about what happens while a page first appears, also with a Next that has no webpack; fails_when=a stop at the entry load is a form of the table again, so the run goes back to webpack or is refused
test('a stop while the first page loads runs with the bundler of the application, also where Next takes no webpack', async (context) => {
  // Arrange
  const app = await appWith(context, APP_FILES)
  const appOfNext17 = await appWith(context, APP_FILES, '17.0.0')
  const run = {
    configuration: runWith('app/page.tsx', { afterOperation: 0 }),
    libraryStopFiles: [],
  }

  // Act
  const chosen = [
    await nextBundlerOf(OWN_START, app, run),
    await nextBundlerOf(OWN_START, appOfNext17, run),
  ]

  // Assert
  assert.deepEqual(chosen, [OWN_START, OWN_START])
})

for (const { form, configuration, libraryStopFiles = [], found, instead } of [
  {
    form: 'configuration-version',
    configuration: (): RetainedRepositoryConfiguration =>
      createConfiguredStudy().configuration,
    found: 'the configuration has version 1',
    instead:
      'Declare configuration version 3, whose operations take the place of action, and start once more.',
  },
  {
    form: 'library',
    configuration: (): RetainedRepositoryConfiguration =>
      runWith('examples/shop/app/page.tsx', {
        packageRoot: 'examples/shop',
        library: { packageRoot: 'packages/widgets' },
      }),
    found: 'the configuration declares library',
    instead:
      'Leave library out and start once more: the application then runs its installed copy of the library, so say that to the learner.',
  },
  {
    form: 'library-stop',
    configuration: (): RetainedRepositoryConfiguration =>
      runWith('packages/widgets/src/button.tsx'),
    libraryStopFiles: ['packages/widgets/src/button.tsx'],
    found:
      'the stop at packages/widgets/src/button.tsx:12 lies in a workspace library',
    instead:
      "Put the stop in the application's own folder, in the code that uses the library, and start once more.",
  },
  {
    form: 'proxy',
    configuration: (): RetainedRepositoryConfiguration =>
      runWith('proxy.ts', { page: '/orders' }),
    found: "the stop at proxy.ts:12 runs in the project's proxy or middleware",
    instead:
      'Put the stop in the page that the visit leads to and start once more, or explain the code from its source and say that it was not observed.',
  },
  {
    form: 'proxy',
    configuration: (): RetainedRepositoryConfiguration =>
      runWith('lib/session.ts', { page: '/orders', runsIn: 'proxy' }),
    found:
      "the stop at lib/session.ts:12 runs in the project's proxy or middleware",
    instead:
      'Put the stop in the page that the visit leads to and start once more, or explain the code from its source and say that it was not observed.',
  },
  {
    form: 'pages-router',
    configuration: (): RetainedRepositoryConfiguration =>
      runWith('pages/api/export.ts'),
    found: 'the stop at pages/api/export.ts:12 belongs to the Pages Router',
    instead:
      'Choose a page of the App Router when one serves the question and start once more, or explain the code from its source and say that it was not observed.',
  },
  {
    form: 'pages-router',
    configuration: (): RetainedRepositoryConfiguration =>
      runWith('components/chart.tsx', {
        participant: 'browser',
        entryPath: '/reports?invite=made-up',
      }),
    // What stands in a query can be a secret, and a chat reads the reason.
    found: 'the Pages Router serves /reports?invite=<redacted>',
    instead:
      'Choose a page of the App Router when one serves the question and start once more, or explain the code from its source and say that it was not observed.',
  },
]) {
  // Value: protects=a run that Codebook can follow on webpack alone still runs, and the learner reads which form keeps it there; fails_when=the form starts on Turbopack, where its stop is never proven, or another form is named
  test(`a run with the form ${form} keeps webpack where Next has it: ${found}`, async (context) => {
    // Arrange
    const app = await appWith(context, APP_FILES)

    // Act
    const chosen = await nextBundlerOf(OWN_START, app, {
      configuration: configuration(),
      libraryStopFiles,
    })

    // Assert
    assert.deepEqual(chosen, {
      bundler: 'webpack',
      option: '--webpack',
      reason: `The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself. Codebook still needs webpack here: ${found}.`,
      instead,
    })
  })

  // Value: protects=a chat hears before anything starts what to declare for an application whose Next has no webpack; fails_when=the run starts Next with an option it does not take, or on Turbopack without a proof
  test(`a run with the form ${form} is refused where Next takes no webpack: ${found}`, async (context) => {
    // Arrange
    const app = await appWith(context, APP_FILES, '17.0.0')

    // Act
    const refusal = await nextBundlerOf(OWN_START, app, {
      configuration: configuration(),
      libraryStopFiles,
    }).catch((error: unknown) => error)

    // Assert
    assert.ok(refusal instanceof StudyError, String(refusal))
    const { code, message, recovery, details } = refusal.describe()
    assert.equal(code, 'NEXT_UNSUPPORTED_SETTING')
    assert.equal(
      message,
      `Codebook still needs webpack here: ${found}. Next 17.0.0 takes no webpack any more.`,
    )
    assert.ok(recovery.startsWith(`${instead} Nothing was started:`), recovery)
    assert.deepEqual(details, {
      reason: 'needs-webpack',
      form,
      sideEffects: 'none',
    })
  })
}

// Value: protects=an application of Next 15.5 whose author starts Turbopack runs as its author runs it; fails_when=it is turned to webpack although every stop was met there on Turbopack; no_claim=what pauses in it
test('an application of Next 15.5 that starts Turbopack runs with it', async (context) => {
  // Arrange
  const app = await appWith(context, ['app/page.tsx'], '15.5.9')
  const own: NextBundler = {
    bundler: 'turbopack',
    option: '--turbopack',
    reason: 'The dev script runs `next dev --turbopack`.',
  }

  // Act
  const chosen = await nextBundlerOf(own, app)

  // Assert
  assert.deepEqual(chosen, own)
})

// Value: protects=an application of an older Next 15 whose author starts Turbopack runs as before, and the learner reads why; fails_when=it is started on a Turbopack that Codebook has no proof for, or with an option Next 15 does not know
test('an application of Next 15.4 that starts Turbopack runs on webpack, without an option Next 15 does not know', async (context) => {
  // Arrange
  const app = await appWith(context, ['app/page.tsx'], '15.4.8')

  // Act
  const chosen = await nextBundlerOf(
    {
      bundler: 'turbopack',
      option: '--turbo',
      reason: 'The dev script runs `next dev --turbo`.',
    },
    app,
  )

  // Assert
  assert.deepEqual(chosen, {
    bundler: 'webpack',
    reason:
      'The dev script runs `next dev --turbo`. Codebook still needs webpack here: Next 15.4.8 is installed, and Codebook follows Turbopack from Next 15.5 on.',
    instead:
      'Nothing in the configuration changes that: ask the learner whether to upgrade Next, or explain the code from its source and say that it was not observed.',
  })
})

// Value: protects=an application whose author asks for webpack is run and explained as before, with the option of its own script; fails_when=a form of the table changes its reason or its option
test('an application that starts webpack by itself keeps it, whatever the run declares', async (context) => {
  // Arrange
  const app = await appWith(context, APP_FILES)
  const own: NextBundler = {
    bundler: 'webpack',
    option: '--custom-webpack',
    reason: 'The dev script runs `next dev --custom-webpack`.',
  }

  // Act
  const chosen = await nextBundlerOf(own, app, {
    configuration: runWith('app/api/items/route.ts'),
    libraryStopFiles: [],
  })

  // Assert
  assert.equal(chosen, own)
})

// Value: protects=each part that carries a form to Turbopack takes one entry out and finds nothing else that knows it; fails_when=two entries share an id or a name, so that taking one out leaves the form behind
test('the table names each form that needs webpack once', () => {
  // Act
  const ids = FORMS_ON_WEBPACK.map(({ id }) => id)
  const names = new Set(FORMS_ON_WEBPACK.map(({ name }) => name))

  // Assert
  assert.deepEqual(ids, [
    'next-below-15-5',
    'configuration-version',
    'library',
    'library-stop',
    'proxy',
    'pages-router',
  ])
  assert.equal(names.size, 6)
})
